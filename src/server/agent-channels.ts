import { createHash } from "node:crypto";
import type { AgentThread, ChatChannel } from "../shared/agent-chat";
import { CHAT_TEXT_MAX } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import { quoteBodyOffset } from "../shared/chat-quote";
import type { BotStatus, Card } from "../shared/types";
import { DispatchError } from "./card-core";
import { extractBotReplyAttachments, type BotReplyAttachmentRegistry } from "./bot-reply-attachments";
import {
  attachmentView,
  parseAttachmentIds,
  sameAttachmentIds,
  type ChatAttachmentStore,
  type ResolvedChatAttachment,
} from "./chat-attachments";
import { CHAT_WIRE_TEXT_MAX, ChatLog, messageView, type ChatRow } from "./chat-log";
import type { GenericInbox } from "./inbox";
import { chatReference, parseJson, type OrcaAdapter, type RunResult, type Runner } from "./orca-adapter";
import { checkRequestId } from "./providers/registry";

export interface Destination {
  channel: ChatChannel;
  matches?: boolean;
  chatId?: string;
  botId?: string;
  recent?: AgentThread["recent"];
}
function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function messageText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > CHAT_TEXT_MAX || /[\0-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)) {
    throw new DispatchError("bad_message", "invalid message text");
  }
  return value.trim();
}
export function optionalMessageText(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > CHAT_TEXT_MAX || /[\0-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)) {
    throw new DispatchError("bad_message", "invalid message text");
  }
  return value.trim();
}
const clean = (v: unknown, max = 120) => typeof v === "string" ? v.replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, max) : "";

export interface RawAgentReadEntry {
  kind?: string;
  role?: string;
  text?: string;
  name?: string;
  shortened?: boolean;
}

export interface RawAgentReadResult {
  orcaSessionId?: string;
  kind?: string;
  state?: string;
  limited?: boolean;
  entries?: RawAgentReadEntry[];
}

export interface AgentTurn {
  userIndex: number;
  userText: string;
  shortened: boolean;
  assistantTexts: string[];
  isLastTurn: boolean;
}

export const AGENT_READ_LIMIT = 100;

export function normChatText(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

export function isOrcaMailHeader(text: string): boolean {
  return text.trimStart().startsWith("──── From:");
}

export function matchesUserTurn(ownerText: string, turn: Pick<AgentTurn, "userText" | "shortened">): boolean {
  const target = normChatText(ownerText);
  const seen = normChatText(turn.userText);
  if (!target || !seen) return false;
  if (seen === target) return true;
  if (!turn.shortened) return false;
  const prefix = seen.replace(/(?:\u2026|\.{3})$/, "").trimEnd();
  // Replies quoting the same message share their whole quote block: a shortened turn must
  // reach into the owner's own words before it can count as a match (0 without a quote).
  const bodyAt = quoteBodyOffset(target);
  if (prefix.length < bodyAt + Math.min(20, target.length - bodyAt)) return false;
  return target.startsWith(prefix);
}

/**
 * Groups `orca agent read` entries into strict owner-message turns.
 * Inter-agent mail headers (`──── From: ...`) reset the active turn boundary and are ignored;
 * empty and `NO_REPLY` assistant entries are ignored. `isLastTurn` is true only when no
 * subsequent `user` entry (including inter-agent mail) appeared after that turn.
 */
export function extractAgentTurns(entries: readonly RawAgentReadEntry[] | undefined): AgentTurn[] {
  const turns: AgentTurn[] = [];
  let current: AgentTurn | null = null;
  let lastWasCandidate = false;
  let idx = 0;
  for (const entry of entries ?? []) {
    if (!entry || entry.kind !== "message" || typeof entry.text !== "string") continue;
    if (entry.role === "user") {
      const text = normChatText(entry.text);
      if (!text || isOrcaMailHeader(text)) {
        current = null;
        lastWasCandidate = false;
        continue;
      }
      current = {
        userIndex: idx++,
        userText: text,
        shortened: entry.shortened === true,
        assistantTexts: [],
        isLastTurn: false,
      };
      turns.push(current);
      lastWasCandidate = true;
    } else if (entry.role === "assistant" && current) {
      const text = normChatText(entry.text);
      if (!text || text === "NO_REPLY") continue;
      current.assistantTexts.push(text);
    }
  }
  if (lastWasCandidate && turns.length > 0) turns[turns.length - 1]!.isLastTurn = true;
  return turns;
}

export const CHATS_TTL_MS = 8_000;

export interface OrcaChatsOptions {
  chatsTtlMs?: number;
  now?: () => number;
}

interface CachedOrcaRoute {
  channel: ChatChannel;
  chatId: string;
  botId: string;
  recent?: AgentThread["recent"];
}

export class OrcaChats {
  private readonly chatsTtlMs: number;
  private readonly now: () => number;
  private chatsCache = new Map<string, { routes: CachedOrcaRoute[]; expiresAt: number }>();
  private chatsInFlight = new Map<string, { globalGen: number; agentGen: number; promise: Promise<CachedOrcaRoute[]> }>();
  private cacheGen = 0;
  private agentGen = new Map<string, number>();

  constructor(
    readonly adapter: OrcaAdapter,
    private readonly run: Runner,
    private readonly replyAttachments: BotReplyAttachmentRegistry | null = null,
    opts: OrcaChatsOptions = {},
  ) {
    this.chatsTtlMs = Math.max(0, opts.chatsTtlMs ?? CHATS_TTL_MS);
    this.now = opts.now ?? Date.now;
    this.adapter.onBotsInvalidated(() => this.invalidate());
  }

  /** Immediately drops cached routes for one agent or all agents (and detaches in-flight writes). */
  invalidate(agent?: string): void {
    if (agent) {
      this.agentGen.set(agent, (this.agentGen.get(agent) ?? 0) + 1);
      this.chatsCache.delete(agent);
      this.chatsInFlight.delete(agent);
      return;
    }
    this.cacheGen++;
    this.chatsCache.clear();
    this.chatsInFlight.clear();
  }

  /** True when a non-expired cached route list exists for `agent`. */
  hasFreshCache(agent: string): boolean {
    if (this.chatsTtlMs <= 0) return false;
    const entry = this.chatsCache.get(agent);
    if (!entry) return false;
    if (this.now() >= entry.expiresAt) {
      this.chatsCache.delete(agent);
      return false;
    }
    return true;
  }

  /** Synchronous non-blocking lookup of a cached destination (for fast send path). */
  peekCachedDestination(agent: string, channelKey: string): Destination | undefined {
    if (!this.hasFreshCache(agent)) return undefined;
    const entry = this.chatsCache.get(agent);
    const hit = entry?.routes.find((r) => r.channel.key === channelKey);
    if (!hit) return undefined;
    return {
      channel: { ...hit.channel },
      chatId: hit.chatId,
      botId: hit.botId,
      ...(hit.recent ? { recent: { ...hit.recent } } : {}),
    };
  }

  private materialize(routes: readonly CachedOrcaRoute[], agent: string, card?: Card): Destination[] {
    return routes.map((r) => ({
      channel: { ...r.channel },
      chatId: r.chatId,
      botId: r.botId,
      matches: !!card?.chatRef && card.chatRef === chatReference(agent, r.chatId),
      ...(r.recent ? { recent: { ...r.recent } } : {}),
    }));
  }

  async list(agent: string, card?: Card, opts: { bypassCache?: boolean } = {}): Promise<Destination[]> {
    // Discover only sessions belonging to the chosen bot. Neither titles nor user data go into argv.
    if (!isValidBotName(agent)) return [];
    const bypass = opts.bypassCache === true;
    if (!bypass && this.chatsTtlMs > 0) {
      const cached = this.chatsCache.get(agent);
      if (cached && this.now() < cached.expiresAt) {
        return this.materialize(cached.routes, agent, card);
      }
      if (cached) this.chatsCache.delete(agent);
    }

    const startGlobalGen = this.cacheGen;
    const startAgentGen = this.agentGen.get(agent) ?? 0;
    if (!bypass) {
      const existing = this.chatsInFlight.get(agent);
      if (existing && existing.globalGen === startGlobalGen && existing.agentGen === startAgentGen) {
        return this.materialize(await existing.promise, agent, card);
      }
    }

    const promise = (async (): Promise<CachedOrcaRoute[]> => {
      const cachedBots = !bypass ? this.adapter.peekCachedBots() : null;
      let allBots: BotStatus[];
      let result: RunResult;
      if (cachedBots !== null) {
        const matchedCached = cachedBots.filter(b => b.name === agent);
        if (!matchedCached.length) return [];
        if (matchedCached.length !== 1) throw new Error("ambiguous bot");
        allBots = cachedBots;
        result = await this.run(["bot", "chats", "--bot", agent, "--json"]);
      } else {
        // Parallelize independent `bot list` and `bot chats` CLI invocations on cold cache.
        const [botsSettled, chatsSettled] = await Promise.allSettled([
          this.adapter.fetchBots({ bypassCache: bypass }),
          this.run(["bot", "chats", "--bot", agent, "--json"]),
        ]);
        if (botsSettled.status === "rejected") throw botsSettled.reason;
        allBots = botsSettled.value;
        const matched = allBots.filter(b => b.name === agent);
        if (!matched.length) return [];
        if (matched.length !== 1) throw new Error("ambiguous bot");
        if (chatsSettled.status === "rejected") throw chatsSettled.reason;
        result = chatsSettled.value;
      }
      const bots = allBots.filter(b => b.name === agent);
      if (!bots.length) return [];
      if (bots.length !== 1) throw new Error("ambiguous bot");
      const bot = bots[0]!;
      if (result.code !== 0 || result.timedOut) throw new Error("unavailable");
      const { chats } = parseJson<{ chats: Array<{id: string; title?: string; home?: boolean; closed?: boolean; self?: boolean; lastActivityAt?: number; lastAsked?: string; lastSaid?: string}> }>(result.stdout);
      const routes: CachedOrcaRoute[] = chats.filter(c => !c.closed && !c.self && typeof c.id === "string" && c.id !== "new" &&
        c.id.length > 0 && c.id.length <= 256 && !/^-|[\s\x00-\x1F\x7F]/.test(c.id)).map(c => {
        const asked = clean(c.lastAsked, 800);
        const said = clean(c.lastSaid, 1000);
        return {
          channel: { key: digest("orca", bot.id, agent, c.id), source: "orca", title: clean(c.title), home: !!c.home, state: bot.paused ? "paused" : "open" },
          chatId: c.id, botId: bot.id,
          recent: (asked || said) && Number.isFinite(c.lastActivityAt) ? { asked, said, at: c.lastActivityAt! } : undefined,
        };
      });
      if (
        this.chatsTtlMs > 0 &&
        startGlobalGen === this.cacheGen &&
        startAgentGen === (this.agentGen.get(agent) ?? 0)
      ) {
        this.chatsCache.set(agent, { routes, expiresAt: this.now() + this.chatsTtlMs });
      }
      return routes;
    })().catch((err) => {
      this.invalidate(agent);
      throw err;
    }).finally(() => {
      const cur = this.chatsInFlight.get(agent);
      if (cur?.promise === promise) this.chatsInFlight.delete(agent);
    });

    if (startGlobalGen === this.cacheGen && startAgentGen === (this.agentGen.get(agent) ?? 0)) {
      this.chatsInFlight.set(agent, { globalGen: startGlobalGen, agentGen: startAgentGen, promise });
    }
    return this.materialize(await promise, agent, card);
  }

  /** Read-only journal page for one Orca chat session (never wakes or starts the bot). */
  async readChat(chatId: string, limit = AGENT_READ_LIMIT): Promise<RawAgentReadResult | null> {
    if (!chatId || /^-|[\s\x00-\x1F\x7F]/.test(chatId)) return null;
    const capped = Math.max(1, Math.min(AGENT_READ_LIMIT, Math.floor(limit)));
    const result = await this.run(["agent", "read", chatId, "--limit", String(capped), "--json"]);
    if (result.code !== 0 || result.timedOut) return null;
    try {
      return parseJson<RawAgentReadResult>(result.stdout);
    } catch {
      return null;
    }
  }

  /** Counts existing matching user turns right before sending, to disambiguate repeated texts. */
  async countPriorMatches(chatId: string, text: string): Promise<number | undefined> {
    try {
      const read = await this.readChat(chatId, AGENT_READ_LIMIT);
      if (!read) return undefined;
      return extractAgentTurns(read.entries).filter(turn => matchesUserTurn(text, turn)).length;
    } catch {
      return undefined;
    }
  }

  /**
   * Strictly sync replies only for turns sent from SWIPEDECK via `orca agent send`.
   * Never imports unrelated desktop turns or inter-agent mail, and never freezes an active turn.
   */
  async sync(agent: string, route: Destination, log: ChatLog): Promise<{ working: boolean }> {
    if (!route.chatId) return { working: false };
    const owners = log.forChannel(route.channel.key)
      .filter(r => r.role === "owner" && r.transport === "agent")
      .sort((a, b) => a.at - b.at);
    const pending = owners.filter(r => r.status === "accepted" || r.status === "unknown");
    if (!pending.length) return { working: false };
    const read = await this.readChat(route.chatId, AGENT_READ_LIMIT);
    if (!read) return { working: false };
    const turns = extractAgentTurns(read.entries);
    const claimed = new Set<number>();

    // Always reserve turns already consumed by received rows whose saved reply text matches
    // verbatim, so rapid consecutive sends or transient pre-send read failures never steal them.
    // On a limited window, skip an older received row only if a later pending row with the same
    // text explicitly measured 0 matches at send time (meaning that older turn had already scrolled off).
    const received = owners.filter(r => r.status === "received");
    for (const done of received) {
      const saved = log.find(digest("agent-reply", route.channel.key, done.id));
      if (!saved) continue;
      const doneWire = done.wireText ?? done.text;
      const doneKey = normChatText(doneWire);
      if (read.limited === true && pending.some(p => normChatText(p.wireText ?? p.text) === doneKey && p.priorMatches === 0 && done.at < p.at)) {
        continue;
      }
      const matching = turns.filter(t => matchesUserTurn(doneWire, t));
      const minOcc = done.priorMatches ?? 0;
      const matchesSaved = (t: AgentTurn) => {
        const joined = t.assistantTexts.join("\n\n");
        return saved.wireText !== undefined
          ? joined.slice(0, CHAT_WIRE_TEXT_MAX) === saved.wireText
          : joined.slice(0, CHAT_TEXT_MAX) === saved.text;
      };
      const match =
        matching.find((t, occ) => occ >= minOcc && !claimed.has(t.userIndex) && matchesSaved(t)) ??
        (read.limited === true ? matching.find(t => !claimed.has(t.userIndex) && matchesSaved(t)) : undefined);
      if (match) claimed.add(match.userIndex);
    }

    const updates = new Map<string, ChatRow>();
    let working = false;
    for (const parent of pending) {
      const parentWire = parent.wireText ?? parent.text;
      const matching = turns.filter(t => matchesUserTurn(parentWire, t));
      const minOcc = parent.priorMatches ?? 0;
      const matched = matching.find((t, occ) => occ >= minOcc && !claimed.has(t.userIndex));
      if (!matched) {
        if (parent.status === "accepted" && read.state === "working") working = true;
        continue;
      }
      claimed.add(matched.userIndex);
      if (matched.isLastTurn && read.state === "working") {
        working = true;
        continue;
      }
      if (!matched.assistantTexts.length) {
        if (matched.isLastTurn && read.state !== "done") working = true;
        continue;
      }
      const rawReply = matched.assistantTexts.join("\n\n");
      const extracted = extractBotReplyAttachments(rawReply, this.replyAttachments);
      const replyText = extracted.text;
      const replyAttachments = extracted.attachments.length ? extracted.attachments : undefined;
      const replyWireText = extracted.hadReplacements ? rawReply.slice(0, CHAT_WIRE_TEXT_MAX) : undefined;
      const replyId = digest("agent-reply", route.channel.key, parent.id);
      const existing = log.find(replyId);
      const at = existing?.at ?? Math.max(Date.now(), parent.at + 1);
      const nextIds = replyAttachments?.map((a) => a.id) ?? [];
      if (!existing || existing.text !== replyText || !sameAttachmentIds(existing.attachments, nextIds)) {
        updates.set(replyId, {
          id: replyId, role: "agent", agent, channel: parent.channel, title: parent.title,
          replyTo: parent.id, source: "orca", text: replyText, at, status: "received",
          ...(replyAttachments ? { attachments: replyAttachments } : {}),
          ...(replyWireText !== undefined ? { wireText: replyWireText } : {}),
        });
      }
      updates.set(parent.id, { ...parent, status: "received" });
    }
    log.save(...updates.values());
    return { working };
  }
}

// Inbox agents opt in by polling a named channel. Merely submitting an ask never
// gives another process permission to receive free-form messages addressed to it.
type ActiveChannel = { agent: string; title: string; expires: number; asks: Set<string> };
export class InboxChats {
  private active = new Map<string,ActiveChannel>();
  constructor(
    private inbox: GenericInbox,
    private log: ChatLog,
    private now = Date.now,
    private attachments: ChatAttachmentStore | null = null,
  ) {}
  private prune() {
    for (const [k,c] of this.active) if (c.expires <= this.now()) this.active.delete(k);
  }
  addBots(bots: BotStatus[]) {
    this.prune();
    const result = bots.slice();
    for (const {agent} of this.active.values()) if (!result.some(b => b.name === agent)) {
      result.push({id:"inbox:"+agent,name:agent,chats:1,paused:false,needsYou:0,inProgress:0,led:"idle",selfWorking:false,workerCount:0,workers:[]});
    }
    return result;
  }
  list(agent: string, card?: Card): Destination[] {
    this.prune();
    const out: Destination[] = [];
    for (const [key,c] of this.active) if (c.agent === agent) {
      out.push({channel:{key,source:"inbox",title:c.title,state:"open"},matches: !!card && c.asks.has(card.id)});
    }
    return out;
  }
  handle(input: unknown) {
    if (!input || typeof input !== "object") throw new DispatchError("bad_body","object required");
    const raw = input as Record<string,unknown>;
    const agent = raw.agent;
    if (!isValidBotName(agent)) throw new DispatchError("bad_agent","invalid agent");
    const id = checkRequestId(raw.channelId);
    const channel = digest("inbox", agent, id);
    if (raw.action === "poll") {
      this.prune();
      const old = this.active.get(channel);
      if (!old && this.active.size >= 128) throw new DispatchError("channel_limit", "too many channels",429);
      const title = clean(raw.session) || old?.title || agent;
      const asks = new Set(old?.asks);
      if (raw.askId !== undefined) {
        const ask = typeof raw.askId === "string" ? this.inbox.get(raw.askId) : null;
        if (!ask || ask.agent !== agent) throw new DispatchError("wrong_agent","ask does not belong to agent",409);
        asks.add(ask.cardId);
        if (asks.size > 100) asks.delete(asks.values().next().value!);
      }
      if (raw.ack !== undefined) {
        if (!Array.isArray(raw.ack) || raw.ack.length > 50) throw new DispatchError("bad_ack","invalid ack list");
        const ack = raw.ack.map(v => this.parent(channel, v));
        this.log.save(...ack.map(row => ({...row,status:"received" as const})));
      }
      this.active.set(channel,{agent,title,asks,expires:this.now()+90_000});
      const messages = this.log.forChannel(channel).filter(m => m.status === "queued").slice(0,50).map(messageView);
      return {ok:true, messages};
    }
    if (raw.action !== "reply") throw new DispatchError("bad_action","use poll or reply");
    const parent = this.parent(channel, raw.replyTo);
    const attachmentIds = parseAttachmentIds(raw.attachmentIds);
    const text = attachmentIds.length > 0 ? optionalMessageText(raw.text) : messageText(raw.text);
    const replyId = digest("reply",channel,checkRequestId(raw.requestId));
    const existing = this.log.find(replyId);
    if (existing && (existing.replyTo !== parent.id || existing.text !== text || !sameAttachmentIds(existing.attachments, attachmentIds))) {
      throw new DispatchError("request_id_conflict","reply already used",409);
    }
    if (!existing) {
      const resolvedAttachments: ResolvedChatAttachment[] = [];
      if (attachmentIds.length > 0) {
        if (!this.attachments) throw new DispatchError("attachments_unavailable", "attachments unavailable", 400);
        for (const attId of attachmentIds) {
          const resolved = this.attachments.resolve(attId);
          if (!resolved) throw new DispatchError("unknown_attachment", "attachment not found or expired", 400);
          resolvedAttachments.push(resolved);
        }
      }
      const publicAttachments = resolvedAttachments.length ? resolvedAttachments.map((a) => attachmentView(a)) : undefined;
      this.log.save({...parent,status:"received"},{
        id:replyId,replyTo:parent.id,text,agent,channel,role:"agent",source:"inbox",at:this.now(),title:parent.title,status:"received",
        ...(publicAttachments ? { attachments: publicAttachments } : {}),
      });
      if (attachmentIds.length > 0) this.attachments?.markReferenced(attachmentIds);
    }
    return {ok:true};
  }
  private parent(channel: string, id: unknown): ChatRow {
    const row = this.log.find(checkRequestId(id));
    if (!row || row.channel !== channel || row.role !== "owner") throw new DispatchError("unknown_message","no such message in channel",404);
    return row;
  }
}
