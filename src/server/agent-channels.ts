import { createHash } from "node:crypto";
import type { AgentThread, ChatChannel } from "../shared/agent-chat";
import { CHAT_TEXT_MAX, isOrcaResumePrompt, normPreview, ORCA_PREVIEW_CHARS, saidPreviews } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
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
  /**
   * The bot's replies after an Orca mail notice, up to the next real prompt. Orca delivers mail into
   * a running turn too (the bot may then send its answer again), so these are still the bot's words
   * to this chat, never the mail itself.
   */
  followUpTexts: string[];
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
  if (prefix.length < Math.min(20, target.length)) return false;
  return target.startsWith(prefix);
}

/**
 * Groups `orca agent read` entries into strict owner-message turns. `agent read` gives each entry
 * only its kind and role, so a `user` message is told apart by what Orca itself writes there:
 * - Orca mail notices (Orca's `──── From: …` header) are never a turn. They close the owner turn's
 *   main reply (so mail never stalls it), and the bot's replies after them, up to the next real
 *   prompt, are kept as that turn's `followUpTexts`.
 * - Orca's automatic resume after a usage limit (its exact prompt) continues the same turn.
 * Either rule yields to `ownerTexts`: a text the owner sent from SWIPEDECK (normalized with
 * `normChatText`) is always the owner's turn, even when it reads like a mail notice or the resume.
 * Empty and `NO_REPLY` assistant entries are ignored. `isLastTurn` is true only when no later `user`
 * entry other than a resume appeared after that turn.
 */
export function extractAgentTurns(
  entries: readonly RawAgentReadEntry[] | undefined,
  opts: { ownerTexts?: ReadonlySet<string> } = {},
): AgentTurn[] {
  const owned = opts.ownerTexts;
  const turns: AgentTurn[] = [];
  let current: AgentTurn | null = null;
  let lastWasCandidate = false;
  let afterMail = false;
  let idx = 0;
  for (const entry of entries ?? []) {
    if (!entry || entry.kind !== "message" || typeof entry.text !== "string") continue;
    if (entry.role === "user") {
      const text = normChatText(entry.text);
      if (!text) {
        current = null;
        lastWasCandidate = false;
        continue;
      }
      const ownerSent = owned?.has(text) === true;
      if (!ownerSent && isOrcaMailHeader(text)) {
        lastWasCandidate = false;
        afterMail = true;
        continue;
      }
      if (!ownerSent && isOrcaResumePrompt(text)) continue;
      current = {
        userIndex: idx++,
        userText: text,
        shortened: entry.shortened === true,
        assistantTexts: [],
        followUpTexts: [],
        isLastTurn: false,
      };
      turns.push(current);
      lastWasCandidate = true;
      afterMail = false;
    } else if (entry.role === "assistant" && current) {
      const text = normChatText(entry.text);
      if (!text || text === "NO_REPLY") continue;
      (afterMail ? current.followUpTexts : current.assistantTexts).push(text);
    }
  }
  if (lastWasCandidate && turns.length > 0) turns[turns.length - 1]!.isLastTurn = true;
  return turns;
}

/** Bot replies are joined into one bubble with a blank line between them. */
const REPLY_JOIN = "\n\n";

/**
 * How many of a turn's replies, from the first, a saved bubble already holds (0 when the bubble is
 * not this turn's). Compared the way the bubble was saved: its wire text when attachments were
 * swapped out, else its text, each cut at the length the ledger keeps.
 */
export function heldReplyCount(saved: Pick<ChatRow, "text" | "wireText">, texts: readonly string[]): number {
  const want = saved.wireText ?? saved.text;
  const max = saved.wireText !== undefined ? CHAT_WIRE_TEXT_MAX : CHAT_TEXT_MAX;
  // Smallest first: once the first k replies already fill the kept length, every larger k cuts to the
  // same text, and only the smallest one says which replies the bubble really shows.
  for (let k = 1; k <= texts.length; k++) {
    if (texts.slice(0, k).join(REPLY_JOIN).slice(0, max) === want) return k;
  }
  return 0;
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
        // Orca keeps only the first ORCA_PREVIEW_CHARS of the reply, with no mark of the cut. A preview
        // this long may be cut; `saidWasCut` asks the journal before the "…" is shown.
        const saidCut = said && typeof c.lastSaid === "string" && c.lastSaid.length >= ORCA_PREVIEW_CHARS - 1;
        return {
          channel: { key: digest("orca", bot.id, agent, c.id), source: "orca", title: clean(c.title), home: !!c.home, state: bot.paused ? "paused" : "open" },
          chatId: c.id, botId: bot.id,
          recent: (asked || said) && Number.isFinite(c.lastActivityAt)
            ? { asked, said, at: c.lastActivityAt!, ...(saidCut ? { saidCut: true as const } : {}) }
            : undefined,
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

  /**
   * Whether the chat's latest prompt is Orca's automatic resume, decided from the journal: the last
   * `user` message that is not Orca mail is the resume when its text is exactly Orca's resume prompt
   * (Orca's own rule). `asked` is the latest real prompt before it. `latest` is "none" when the page
   * holds no such message, and the result is null when the journal is unreadable.
   */
  async resumeState(chatId: string): Promise<{ latest: "resume" | "real" | "none"; asked: string } | null> {
    const read = await this.readChat(chatId, AGENT_READ_LIMIT);
    if (!read) return null;
    const entries = read.entries ?? [];
    let latest: "resume" | "real" | "none" = "none";
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry || entry.kind !== "message" || entry.role !== "user" || typeof entry.text !== "string") continue;
      const text = normChatText(entry.text);
      if (!text || isOrcaMailHeader(text)) continue;
      if (isOrcaResumePrompt(text)) {
        if (latest === "none") latest = "resume";
        continue;
      }
      return { latest: latest === "none" ? "real" : latest, asked: clean(text, 800) };
    }
    return { latest, asked: "" };
  }

  /** The last preview per chat whose cut was decided from the journal (see `saidWasCut`). */
  private saidCutChecked = new Map<string, { said: string; at: number; cut: boolean | null }>();

  /**
   * Whether Orca's `lastSaid` preview is a cut of a longer reply. Orca leaves no mark of its cut, so
   * the journal decides: the latest bot reply that the preview starts is longer than the preview
   * (whitespace compared loosely, as Orca flattens it). Null when the journal is unreadable or holds
   * no such reply. Each chat's preview is looked up once (per activity time `at`, since a new reply
   * may start the same way).
   */
  async saidWasCut(chatId: string, said: string, at: number): Promise<boolean | null> {
    const seen = this.saidCutChecked.get(chatId);
    if (seen && seen.said === said && seen.at === at) return seen.cut;
    const read = await this.readChat(chatId, AGENT_READ_LIMIT);
    if (!read) return null;
    const needle = normPreview(said, Number.POSITIVE_INFINITY);
    let cut: boolean | null = null;
    const entries = read.entries ?? [];
    for (let i = entries.length - 1; i >= 0 && needle; i--) {
      const entry = entries[i];
      if (!entry || entry.kind !== "message" || entry.role !== "assistant" || typeof entry.text !== "string") continue;
      const hay = normPreview(entry.text, Number.POSITIVE_INFINITY);
      if (hay === needle) { cut = false; break; }
      if (hay.startsWith(needle)) { cut = true; break; }
    }
    this.saidCutChecked.set(chatId, { said, at, cut });
    return cut;
  }

  /** Counts existing matching user turns right before sending, to disambiguate repeated texts. */
  async countPriorMatches(chatId: string, text: string): Promise<number | undefined> {
    try {
      const read = await this.readChat(chatId, AGENT_READ_LIMIT);
      if (!read) return undefined;
      return extractAgentTurns(read.entries, { ownerTexts: new Set([normChatText(text)]) })
        .filter(turn => matchesUserTurn(text, turn)).length;
    } catch {
      return undefined;
    }
  }

  /** The last `lastSaid` (with its activity time) per channel looked up in the journal, read once. */
  private checkedSaid = new Map<string, string>();
  /**
   * Per channel, the journal's latest bot reply when sync found it in a bubble (the last reply of a
   * turn sent from here), with the chat's activity time when it was read.
   */
  private placedReply = new Map<string, { at: number; text: string }>();

  /**
   * Whether the chat's latest reply preview (`said`, at activity time `at`) is the very reply sync
   * last placed in a bubble: the same reply, not just the same words in an older bubble.
   */
  saidPlaced(channelKey: string, said: string, at: number): boolean {
    const placed = this.placedReply.get(channelKey);
    return !!placed && placed.at === at && saidPreviews(placed.text, said);
  }

  /**
   * Strictly sync replies only for turns sent from SWIPEDECK via `orca agent send`.
   * Never imports unrelated desktop turns or the text of inter-agent mail, and never freezes an
   * active turn. The bot's own replies after Orca mail (see `extractAgentTurns`) become more bubbles
   * under the same message. With nothing pending, the journal is read only when the chat's latest
   * bot reply (`unseenSaid`, Orca's `lastSaid`) is in no bubble yet, once per such reply.
   *
   * `orca agent read` gives no ID and no time per reply, so a reply is known by its place: the owner
   * message its turn was matched to, and its position among that turn's replies. Each bubble records
   * the replies it holds (`replySpan`) and a later sync, after a restart too, only places the replies
   * after them, never the same reply twice. A bubble is dated when the bot said its replies, as far
   * as Orca tells: Orca's last activity time (`saidAt`, with its preview `said`) for the journal's
   * latest reply, and never later than the owner's next message the journal shows after the turn
   * (see `replyTime`).
   */
  async sync(
    agent: string, route: Destination, log: ChatLog, opts: { unseenSaid?: string; said?: string; saidAt?: number } = {},
  ): Promise<{ working: boolean }> {
    if (!route.chatId) return { working: false };
    const channelKey = route.channel.key;
    const owners = log.forChannel(channelKey)
      .filter(r => r.role === "owner" && r.transport === "agent")
      .sort((a, b) => a.at - b.at);
    const pending = owners.filter(r => r.status === "accepted" || r.status === "unknown");
    const received = owners.filter(r => r.status === "received");
    const unseen = opts.unseenSaid ?? "";
    const seenKey = (opts.saidAt ?? "") + "\u0000" + unseen;
    const lookUp = !pending.length && !!unseen && received.length > 0 && this.checkedSaid.get(channelKey) !== seenKey;
    if (!pending.length && !lookUp) return { working: false };
    const read = await this.readChat(route.chatId, AGENT_READ_LIMIT);
    if (!read) return { working: false };
    if (lookUp) this.checkedSaid.set(channelKey, seenKey);
    const ownerTexts = new Set(owners.map(r => normChatText(r.wireText ?? r.text)).filter(Boolean));
    const turns = extractAgentTurns(read.entries, { ownerTexts });
    const allTexts = (t: AgentTurn) => [...t.assistantTexts, ...t.followUpTexts];
    const claimed = new Set<number>();
    // The owner message each journal turn was matched to: its send time bounds the turns before it.
    const turnOwner = new Map<number, ChatRow>();
    // Owner rows whose turn has a reply to place (or already placed), with that turn.
    const answered: Array<{ parent: ChatRow; turn: AgentTurn; primaryTexts?: string[] }> = [];

    // Always reserve turns already consumed by received rows whose saved reply matches (the whole
    // reply or its first replies), so rapid consecutive sends or transient pre-send read failures
    // never steal them. On a limited window, skip an older received row only if a later pending row
    // with the same text explicitly measured 0 matches at send time (meaning that older turn had
    // already scrolled off).
    for (const done of received) {
      const saved = log.find(digest("agent-reply", channelKey, done.id));
      if (!saved) continue;
      const doneWire = done.wireText ?? done.text;
      const doneKey = normChatText(doneWire);
      if (read.limited === true && pending.some(p => normChatText(p.wireText ?? p.text) === doneKey && p.priorMatches === 0 && done.at < p.at)) {
        continue;
      }
      const matching = turns.filter(t => matchesUserTurn(doneWire, t));
      const minOcc = done.priorMatches ?? 0;
      const matchesSaved = (t: AgentTurn) => heldReplyCount(saved, allTexts(t)) > 0;
      const match =
        matching.find((t, occ) => occ >= minOcc && !claimed.has(t.userIndex) && matchesSaved(t)) ??
        (read.limited === true ? matching.find(t => !claimed.has(t.userIndex) && matchesSaved(t)) : undefined);
      if (match) {
        claimed.add(match.userIndex);
        turnOwner.set(match.userIndex, done);
        answered.push({ parent: done, turn: match });
      }
    }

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
      turnOwner.set(matched.userIndex, parent);
      if (matched.isLastTurn && read.state === "working") {
        working = true;
        continue;
      }
      // Mail that cut in before any reply leaves the replies after it as this message's answer.
      if (!matched.assistantTexts.length && !matched.followUpTexts.length) {
        if (matched.isLastTurn && read.state !== "done") working = true;
        continue;
      }
      answered.push({
        parent, turn: matched,
        primaryTexts: matched.assistantTexts.length ? matched.assistantTexts : matched.followUpTexts,
      });
    }

    const now = this.now();
    const lastTurn = turns.at(-1);
    const lastReply = lastTurn ? allTexts(lastTurn).at(-1) : undefined;
    // Orca's last activity time dates the journal's latest reply, when its preview is that reply.
    const saidAt = opts.saidAt !== undefined && Number.isFinite(opts.saidAt) && !!opts.said && !!lastReply &&
      saidPreviews(lastReply, opts.said) ? Math.min(opts.saidAt, now) : undefined;
    const updates = new Map<string, ChatRow>();
    const current = (id: string) => updates.get(id) ?? log.find(id);
    // One bot bubble: attachments swapped for their cards, the raw text kept only when they were.
    const replyRow = (parent: ChatRow, id: string, texts: string[], from: number, at: number): ChatRow => {
      const shown = texts.slice(from);
      const rawReply = shown.join(REPLY_JOIN);
      const extracted = extractBotReplyAttachments(rawReply, this.replyAttachments);
      const replyAttachments = extracted.attachments.length ? extracted.attachments : undefined;
      return {
        id, role: "agent", agent, channel: parent.channel, title: parent.title,
        replyTo: parent.id, source: "orca", text: extracted.text, at, status: "received",
        replySpan: { from, count: shown.length },
        ...(replyAttachments ? { attachments: replyAttachments } : {}),
        ...(extracted.hadReplacements ? { wireText: rawReply.slice(0, CHAT_WIRE_TEXT_MAX) } : {}),
      };
    };
    /**
     * Which replies a saved bubble holds, from the `from`-th: its recorded span, or for a bubble saved
     * before spans were kept, the replies its saved text starts with (null when it cannot tell, and
     * then nothing more is placed for that message rather than risk a reply twice).
     */
    const spanOf = (row: ChatRow, texts: readonly string[], from: number): number | null => {
      if (row.replySpan) return row.replySpan.from === from ? row.replySpan.count : null;
      const count = heldReplyCount(row, texts.slice(from));
      if (!count) return null;
      updates.set(row.id, { ...row, replySpan: { from, count } });
      return count;
    };
    const placedTurns = new Set<AgentTurn>();
    for (const { parent, turn, primaryTexts } of answered) {
      const texts = allTexts(turn);
      // The owner's next message in the journal after this turn: the bot said these replies before it.
      let nextOwnerAt = Number.POSITIVE_INFINITY;
      for (const [index, owner] of turnOwner) if (index > turn.userIndex) nextOwnerAt = Math.min(nextOwnerAt, owner.at);
      const at = (after: number, holdsLatest: boolean) =>
        replyTime({ after, now, nextOwnerAt, saidAt: turn === lastTurn ? saidAt : undefined, holdsLatest });

      const primaryId = digest("agent-reply", channelKey, parent.id);
      let prev = current(primaryId);
      let from: number;
      if (!prev) {
        if (!primaryTexts) continue;
        const count = primaryTexts.length;
        prev = replyRow(parent, primaryId, texts.slice(0, count), 0, at(parent.at, count === texts.length));
        updates.set(primaryId, prev);
        from = count;
      } else {
        const count = spanOf(prev, texts, 0);
        if (count === null) continue;
        from = count;
      }
      if (parent.status !== "received") updates.set(parent.id, { ...parent, status: "received" });

      // Replies the bubbles do not hold yet (a reply sent again after Orca mail cut in, or the rest of
      // a turn after its first bubble was saved) go into one more bubble under the message. The first
      // keeps the id it always had; each later one is keyed by the position of its first reply.
      let id = digest("agent-reply-more", channelKey, parent.id);
      let known = true;
      for (let row = current(id); row; row = current(id)) {
        const count = spanOf(row, texts, from);
        if (count === null) { known = false; break; }
        from += count;
        prev = row;
        id = digest("agent-reply-more", channelKey, parent.id, String(from));
      }
      if (!known || from > texts.length) continue;
      if (from < texts.length) {
        updates.set(id, replyRow(parent, id, texts, from, at(prev.at, true)));
      }
      placedTurns.add(turn);
    }
    log.save(...updates.values());
    // The journal's latest bot reply is the last reply of its last turn; remember it when that turn
    // is one of ours, now in a bubble, so its preview is not shown twice.
    if (lastTurn && lastReply && opts.saidAt !== undefined && placedTurns.has(lastTurn)) {
      this.placedReply.set(channelKey, { at: opts.saidAt, text: lastReply });
    } else {
      this.placedReply.delete(channelKey);
    }
    return { working };
  }
}

/**
 * When a new reply bubble is dated. `orca agent read` gives no time per reply, so the bubble takes
 * the best time Orca does give, within what the journal proves:
 * - after `after` (its message, or the bubble before it under the same message);
 * - before the owner's next message the journal shows after this turn (`nextOwnerAt`): the bot said
 *   these replies before that message reached it;
 * - for the bubble that holds the journal's latest reply (`holdsLatest`), Orca's last activity time
 *   (`saidAt`, only when its preview is that reply); every other bubble of that turn is before it.
 * Otherwise it is the time the reply was read (`now`): for a turn still going on, about when it was
 * said, as the chat is read every few seconds while a reply is awaited.
 */
export function replyTime(o: { after: number; now: number; nextOwnerAt: number; saidAt?: number; holdsLatest: boolean }): number {
  let latest = o.nextOwnerAt - 1;
  if (o.saidAt !== undefined && !o.holdsLatest) latest = Math.min(latest, o.saidAt - 1);
  const guess = o.saidAt !== undefined && o.holdsLatest ? o.saidAt : o.now;
  return Math.max(o.after + 1, Math.min(guess, latest));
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
