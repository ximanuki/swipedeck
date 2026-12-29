import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import type { AgentThread, ChatAttachment, ChatChannel, ChatMessage } from "../shared/agent-chat";
import { isValidReactionEmoji, REACTION_EVENT_PREFIX, CHAT_TEXT_MAX, isMailHeaderPreview, isOrcaResumePrompt, normPreview, ORCA_PREVIEW_MIN_CUT, RECENT_SAID_FULL_MAX, saidPreviews, saidShownIn } from "../shared/agent-chat";
import { agentIdentityKey, isValidBotName } from "../shared/bot-name";
import { quoteBodyOffset, stripWireQuoteBlock } from "../shared/chat-quote";
import { REQUEST_ID_RE, type BotStatus, type Card } from "../shared/types";
import { DispatchError } from "./card-core";
import { dropCutLinkTail, extractBotReplyAttachments, localMediaToWords, type BotReplyAttachmentRegistry } from "./bot-reply-attachments";
import {
  attachmentView,
  parseAttachmentIds,
  resolveAttachmentIds,
  sameAttachmentIds,
  stripWireAttachmentBlock,
  type ChatAttachmentStore,
} from "./chat-attachments";
import { CHAT_WIRE_TEXT_MAX, ChatLog, messageView, type ChatRow } from "./chat-log";
import { INBOX_WAIT_MAX_MS, writeFileAtomic, type GenericInbox } from "./inbox";
import { chatReference, parseJson, type OrcaAdapter, type RunResult, type Runner } from "./orca-adapter";
import { datesBefore } from "./chat-reply-repair";
import { checkRequestId } from "./providers/registry";
import { checkStatePath } from "./security";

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
/** The sample text and uploads stay client-side. Only fixture identities and badges live here. */
export function demoReactionRows(log: ChatLog, agent: string, session: string) {
  const channel = digest("demo", agent, session);
  const messages = (["owner", "agent"] as const).map(role => {
    const id = digest(channel, role);
    if (!log.find(id)) log.save({ id, agent, channel, title: agent, source: "demo", role, status: "demo",
      at: Date.now() - (role === "owner" ? 90_000 : 45_000), text: "" });
    return messageView(log.find(id)!);
  });
  return { ok: true, channel, messages };
}

/** The id of the first follow-up bubble under an owner message (the one every version knows). */
export function followUpBubbleId(channel: string, parentId: string): string {
  return digest("agent-reply-more", channel, parentId);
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
/**
 * How long a lookup of the recent reply that found nothing final (an unreadable journal, no such
 * reply yet, or a turn still being written) is left alone before the journal is read again.
 */
const SAID_RETRY_MS = 30_000;
/** Extra characters scanned past RECENT_SAID_FULL_MAX, so a link across the cut still reads whole. */
const RECENT_SCAN_SLACK = 2048;

/** The journal's whole reply behind a chat's `lastSaid` preview (see `OrcaChats.saidReply`). */
export interface SaidReply {
  /** The preview is shorter than the reply. */
  cut: boolean;
  /** The reply as the bot wrote it, lines kept, local file paths taken out. */
  full: string;
  /** `full` stops at RECENT_SAID_FULL_MAX. */
  fullCut: boolean;
}

/** A bot reply ready for the recent-conversation view: lines and Markdown kept, no local path shown. */
function wholeReply(text: string): { full: string; fullCut: boolean } {
  // Cut well past the limit before the path scan, so a huge reply never costs a long scan. Such a
  // reply is cut whatever its length once its paths are out (many long paths may shrink it under the
  // limit), and a link the early cut splits keeps only its label.
  const early = text.length > RECENT_SAID_FULL_MAX + RECENT_SCAN_SLACK;
  const head = early ? dropCutLinkTail(sliceWhole(text, RECENT_SAID_FULL_MAX + RECENT_SCAN_SLACK)) : text;
  const lines = localMediaToWords(
    head.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ""),
  ).trim();
  if (lines.length <= RECENT_SAID_FULL_MAX) return { full: lines, fullCut: early };
  return { full: dropCutLinkTail(sliceWhole(lines, RECENT_SAID_FULL_MAX)).trimEnd(), fullCut: true };
}

/** The first `max` characters, one fewer rather than split a surrogate pair. */
function sliceWhole(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** The journal's latest bot reply that `said` previews (see `OrcaChats.saidReply`), or null. */
function findSaidReply(read: RawAgentReadResult, said: string, mayBeCut: boolean): SaidReply | null {
  const needle = normPreview(said, Number.POSITIVE_INFINITY);
  if (!needle) return null;
  const entries = read.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry || entry.kind !== "message" || entry.role !== "assistant" || typeof entry.text !== "string") continue;
    const hay = normPreview(entry.text, Number.POSITIVE_INFINITY);
    if (hay !== needle && !(mayBeCut && hay.startsWith(needle))) continue;
    return { cut: hay !== needle, ...wholeReply(entry.text) };
  }
  return null;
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
  /** An explicit silent completion can settle a reaction without creating a bubble. */
  silent?: true;
  /**
   * The bot's replies after an Orca mail notice, up to the next real prompt. Orca delivers mail into
   * a running turn too (the bot may then send its answer again), so these are still the bot's words
   * to this chat, never the mail itself.
   */
  followUpTexts: string[];
  /** Where each of `assistantTexts` / `followUpTexts` sits in the read's `entries`. */
  assistantAt: number[];
  followUpAt: number[];
  isLastTurn: boolean;
}

export const AGENT_READ_LIMIT = 100;

export function normChatText(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

export function isOrcaMailHeader(text: string): boolean {
  return /^──── From:/i.test(text.trimStart());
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
function isSystemMessage(entry: RawAgentReadEntry | undefined): boolean {
  return entry?.kind === "message" && entry.role === "system";
}

function assistantReplyText(entry: RawAgentReadEntry | undefined): string | null {
  if (!entry || entry.kind !== "message" || entry.role !== "assistant" || typeof entry.text !== "string") return null;
  const text = normChatText(entry.text);
  return text && text !== "NO_REPLY" ? text : null;
}

/**
 * Truncates the active tail `[tailStart, end)` while `state === "working"`: keeps entries up to the
 * last `tool` in that tail (if any), otherwise drops the whole tail so uncommitted replies wait.
 */
function workingTailEnd(entries: readonly RawAgentReadEntry[], tailStart: number, end: number): number {
  for (let i = end - 1; i >= tailStart; i--) {
    if (entries[i]?.kind === "tool") return i + 1;
  }
  return tailStart;
}

/**
 * Keeps only the final assistant replies of one boundary-free segment `[start, end)`.
 * Any assistant message followed by a `tool` entry, or by a `system` message that is followed by a
 * `tool` or another valid (non-empty, non-`NO_REPLY`) assistant message, is intermediate chatter
 * and is suppressed. Trailing `system` (or `system` + `NO_REPLY`) does not erase the reply before
 * it, and consecutive final assistant messages with no `tool`/`system` between them are all kept.
 */
function finalSegmentReplies(
  entries: readonly RawAgentReadEntry[],
  start: number,
  end: number,
): Array<{ at: number; text: string }> {
  const kept: Array<{ at: number; text: string }> = [];
  let seenValidAssistant = false;
  for (let at = end - 1; at >= start; at--) {
    const entry = entries[at];
    if (!entry) continue;
    if (entry.kind === "tool") break;
    if (isSystemMessage(entry)) {
      if (seenValidAssistant) break;
      continue;
    }
    const text = assistantReplyText(entry);
    if (text === null) continue;
    kept.push({ at, text });
    seenValidAssistant = true;
  }
  kept.reverse();
  return kept;
}

export function extractAgentTurns(
  entries: readonly RawAgentReadEntry[] | undefined,
  opts: { ownerTexts?: ReadonlySet<string>; holdOpenLast?: boolean } = {},
): AgentTurn[] {
  const owned = opts.ownerTexts;
  const turns: AgentTurn[] = [];
  let current: AgentTurn | null = null;
  let lastWasCandidate = false;
  let afterMail = false;
  let idx = 0;
  const list = entries ?? [];
  let segStart = 0;
  const flush = (segEnd: number, holdOpen: boolean) => {
    if (!current || segStart >= segEnd) return;
    const effectiveEnd = holdOpen ? workingTailEnd(list, segStart, segEnd) : segEnd;
    if (segStart >= effectiveEnd) return;
    const last = list[effectiveEnd - 1];
    if (!afterMail && last?.kind === "message" && last.role === "assistant" && last.text?.trim() === "NO_REPLY") {
      current.silent = true;
    }
    const texts = afterMail ? current.followUpTexts : current.assistantTexts;
    const positions = afterMail ? current.followUpAt : current.assistantAt;
    for (const { at, text } of finalSegmentReplies(list, segStart, effectiveEnd)) {
      texts.push(text);
      positions.push(at);
    }
  };
  for (let at = 0; at < list.length; at++) {
    const entry = list[at];
    if (!entry || entry.kind !== "message" || entry.role !== "user" || typeof entry.text !== "string") continue;
    flush(at, false);
    const text = normChatText(entry.text);
    if (!text) {
      current = null;
      lastWasCandidate = false;
      segStart = at + 1;
      continue;
    }
    const ownerSent = owned?.has(text) === true;
    if (!ownerSent && isOrcaMailHeader(text)) {
      lastWasCandidate = false;
      afterMail = true;
      segStart = at + 1;
      continue;
    }
    if (!ownerSent && isOrcaResumePrompt(text)) {
      segStart = at + 1;
      continue;
    }
    current = {
      userIndex: idx++,
      userText: text,
      shortened: entry.shortened === true,
      assistantTexts: [],
      followUpTexts: [],
      assistantAt: [],
      followUpAt: [],
      isLastTurn: false,
    };
    turns.push(current);
    lastWasCandidate = true;
    afterMail = false;
    segStart = at + 1;
  }
  flush(list.length, opts.holdOpenLast === true);
  if (lastWasCandidate && turns.length > 0) turns[turns.length - 1]!.isLastTurn = true;
  return turns;
}

/**
 * What a reply of the bot answers: "prompt" (a real prompt: the owner's from SWIPEDECK, or one typed in
 * Orca), "mail" (Orca mail; a card answer reaches the bot as mail), or "unknown" (it cannot be told).
 */
export type ReplyTo = "prompt" | "mail" | "unknown";

/** What one look at a chat's journal keeps for the next look (small enough to be saved). */
export interface JournalLook {
  /** A short hash per entry of the page, tool runs included (they tell apart pages that read the same). */
  keys: string[];
  /** What the bot had last been told at the end of the page. */
  tail: ReplyTo;
}

export interface NewReply {
  /** Index in the read's `entries`. */
  at: number;
  text: string;
  replyTo: ReplyTo;
}

/** What Orca's `lastAsked` preview (the latest message the bot was given, flattened) says a reply answers. */
export function replyToOfAsked(asked: string | undefined, ownerTexts: ReadonlySet<string>): ReplyTo {
  const text = typeof asked === "string" ? asked.trim() : "";
  if (!text || isOrcaResumePrompt(text)) return "unknown";
  if (ownerTexts.has(normChatText(text))) return "prompt";
  return isOrcaMailHeader(text) ? "mail" : "prompt";
}

const entryKey = (e: RawAgentReadEntry | undefined) =>
  createHash("sha256")
    .update(JSON.stringify([e?.kind ?? "", e?.role ?? "", e?.name ?? "", typeof e?.text === "string" ? normChatText(e.text) : ""]))
    .digest("hex")
    .slice(0, 16);

/**
 * The one place that decides, for a page of `orca agent read`, which of the bot's replies are new and
 * what each one answers.
 *
 * - New: the page holds only the latest entries, so it slides. The longest end of the previous look's
 *   page that this page starts with is what both saw; the rest is new. With no previous look, only the
 *   replies after the last message the bot was told on the page are taken (older ones are not news).
 * - What a reply answers: the last message the bot was told before it. When nothing new on the page
 *   was told to the bot, that is Orca's `lastAsked` (the latest message it was given), which wins when it
 *   says: tool runs look alike, so pages may seem to overlap when they do not. Otherwise (and before the
 *   first message told on the page) the previous look's tail says when the pages overlap. Otherwise it
 *   is "unknown".
 * - While the chat works, its very last reply may still be being written: it is left for a later look.
 */
export function newReplies(
  read: RawAgentReadResult,
  prev: JournalLook | null,
  opts: { ownerTexts: ReadonlySet<string>; lastAsked?: string },
): { look: JournalLook; replies: NewReply[] } {
  const toldAt = (e: RawAgentReadEntry | undefined): ReplyTo | null => {
    if (!e || e.kind !== "message" || e.role !== "user" || typeof e.text !== "string") return null;
    const text = normChatText(e.text);
    if (!text) return null;
    if (opts.ownerTexts.has(text)) return "prompt";
    if (isOrcaResumePrompt(text)) return null; // Orca's resume continues the same turn
    return isOrcaMailHeader(text) ? "mail" : "prompt";
  };
  const isResumeEntry = (e: RawAgentReadEntry | undefined): boolean => {
    if (!e || e.kind !== "message" || e.role !== "user" || typeof e.text !== "string") return false;
    const text = normChatText(e.text);
    return !!text && !opts.ownerTexts.has(text) && isOrcaResumePrompt(text);
  };
  let entries = (read.entries ?? []).slice();
  let keys = entries.map(entryKey);
  let from = prev ? newEntriesFrom(prev.keys, keys) : 0;
  if (read.state === "working") {
    let lastBoundaryAt = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (toldAt(entries[i]) !== null || isResumeEntry(entries[i])) { lastBoundaryAt = i; break; }
    }
    const cut = workingTailEnd(entries, lastBoundaryAt + 1, entries.length);
    if (prev && cut <= from) return { look: prev, replies: [] };
    entries = entries.slice(0, cut);
    keys = keys.slice(0, cut);
  }
  if (!prev) {
    for (let i = entries.length - 1; i >= 0; i--) if (toldAt(entries[i])) { from = i; break; }
  }
  let toldInWalk = false;
  for (let i = from; i < entries.length && !toldInWalk; i++) toldInWalk = toldAt(entries[i]) !== null;
  const asked = replyToOfAsked(opts.lastAsked, opts.ownerTexts);
  const carried: ReplyTo = prev && from > 0 ? prev.tail : "unknown";
  let state: ReplyTo = !toldInWalk && asked !== "unknown" ? asked : carried !== "unknown" ? carried : toldInWalk ? "unknown" : asked;
  const replies: NewReply[] = [];
  let segStart = from;
  const flush = (segEnd: number) => {
    if (segStart >= segEnd) return;
    for (const { at, text } of finalSegmentReplies(entries, segStart, segEnd)) {
      replies.push({ at, text, replyTo: state });
    }
  };
  for (let at = from; at < entries.length; at++) {
    const told = toldAt(entries[at]);
    if (told) {
      flush(at);
      state = told;
      segStart = at + 1;
    } else if (isResumeEntry(entries[at])) {
      flush(at);
      segStart = at + 1;
    }
  }
  flush(entries.length);
  return { look: { keys, tail: state }, replies };
}

/**
 * Where the entries new since an earlier look at the same chat start in `next`: after the longest end
 * of `prev` that `next` starts with. With no overlap at all (more than a page happened), all of it.
 */
export function newEntriesFrom(prev: readonly string[], next: readonly string[]): number {
  for (let k = Math.min(prev.length, next.length); k > 0; k--) {
    let match = true;
    for (let i = 0; i < k && match; i++) match = prev[prev.length - k + i] === next[i];
    if (match) return k;
  }
  return 0;
}

/** Bot replies are joined into one bubble with a blank line between them. */
const REPLY_JOIN = "\n\n";

// Logs written before the 10,000-unit limit do not record which cap was used.
const LEGACY_CHAT_TEXT_MAX = 2000;
const LEGACY_CHAT_WIRE_TEXT_MAX = LEGACY_CHAT_TEXT_MAX + 4096;

/**
 * How many of a turn's replies, from the first, a saved bubble already holds (0 when the bubble is
 * not this turn's). Compared the way the bubble was saved: its wire text when attachments were
 * swapped out, else its text, each cut at the length the ledger keeps.
 */
export function heldReplyCount(saved: Pick<ChatRow, "text" | "wireText">, texts: readonly string[]): number {
  const want = saved.wireText ?? saved.text;
  const wire = saved.wireText !== undefined;
  const max = wire ? CHAT_WIRE_TEXT_MAX : CHAT_TEXT_MAX;
  const legacyMax = wire ? LEGACY_CHAT_WIRE_TEXT_MAX : LEGACY_CHAT_TEXT_MAX;
  // Smallest first: once the first k replies already fill the kept length, every larger k cuts to the
  // same text, and only the smallest one says which replies the bubble really shows.
  for (let k = 1; k <= texts.length; k++) {
    const joined = texts.slice(0, k).join(REPLY_JOIN);
    if (joined.slice(0, max) === want || (want.length === legacyMax && joined.slice(0, legacyMax) === want)) return k;
  }
  return 0;
}

/**
 * The chat's latest bot reply (Orca's `lastSaid`) when no bubble of the channel shows it yet: sync
 * may then look for it in the journal (a reply after Orca mail, which no pending message waits for).
 */
export function unseenSaidOf(log: ChatLog, route: Pick<Destination, "channel" | "recent">): string | undefined {
  const said = route.recent?.said ?? "";
  if (!said) return undefined;
  const known = log.forChannel(route.channel.key);
  return !saidShownIn(known.map((r) => ({ text: r.wireText ?? r.text })), said) && !saidShownIn(known, said) ? said : undefined;
}

export interface SyncOptions {
  unseenSaid?: string;
  saidAt?: number;
  /** A journal page already read for this chat: used instead of reading it again (and always looked at). */
  journal?: RawAgentReadResult;
}

export interface SyncResult {
  working: boolean;
  /** Entries (indices into the journal page) in turns matched to an owner message: sync's to place. */
  owned: Set<number>;
  /**
   * The journal page it read (or was given), for the same request's other lookups: null when the
   * read failed (so they do not read again), absent when it read nothing.
   */
  read?: RawAgentReadResult | null;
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
      const { chats } = parseJson<{ chats: Array<{id: string; title?: string; home?: boolean; closed?: boolean; self?: boolean; state?: string; working?: boolean; lastActivityAt?: number; lastAsked?: string; lastSaid?: string}> }>(result.stdout);
      const routes: CachedOrcaRoute[] = chats.filter(c => !c.closed && !c.self && typeof c.id === "string" && c.id !== "new" &&
        c.id.length > 0 && c.id.length <= 256 && !/^-|[\s\x00-\x1F\x7F]/.test(c.id)).map(c => {
        const asked = clean(c.lastAsked, 800);
        const said = clean(c.lastSaid, 1000);
        // Orca keeps only the first ORCA_PREVIEW_CHARS of the reply, with no mark of the cut. A preview
        // this long may be cut; `saidReply` asks the journal before the "…" is shown.
        const saidCut = said && typeof c.lastSaid === "string" && c.lastSaid.length >= ORCA_PREVIEW_MIN_CUT - 1;
        const snippetFromSaid = said ? normPreview(localMediaToWords(saidCut ? dropCutLinkTail(said) : said), 140) : "";
        const snippetFromAsked = !snippetFromSaid && asked && !isOrcaResumePrompt(asked) && !isMailHeaderPreview(asked) && !asked.startsWith(REACTION_EVENT_PREFIX)
          ? normPreview(stripWireAttachmentBlock(stripWireQuoteBlock(asked)), 140)
          : "";
        const lastSnippet = snippetFromSaid || snippetFromAsked;
        const lastActivityAt = typeof c.lastActivityAt === "number" && Number.isFinite(c.lastActivityAt) && c.lastActivityAt > 0
          ? c.lastActivityAt
          : undefined;
        if (lastActivityAt !== undefined) this.adapter.noteChatActivity(agent, bot.id, lastActivityAt);
        const isWorking = c.working === true || c.state === "working";
        return {
          channel: {
            key: digest("orca", bot.id, agent, c.id),
            source: "orca",
            title: clean(c.title),
            home: !!c.home,
            state: bot.paused ? "paused" : "open",
            ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
            ...(lastSnippet ? { lastSnippet } : {}),
            ...(isWorking ? { working: true } : {}),
          },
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
   * holds no such message, and the result is null when the journal is unreadable. `given` is the
   * page this same request already read (see `sync`), null when it could not: never read again.
   */
  async resumeState(
    chatId: string, given?: RawAgentReadResult | null,
  ): Promise<{ latest: "resume" | "real" | "none"; asked: string } | null> {
    const read = given !== undefined ? given : await this.readChat(chatId, AGENT_READ_LIMIT);
    if (!read) return null;
    const entries = read.entries ?? [];
    let latest: "resume" | "real" | "none" = "none";
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry || entry.kind !== "message" || entry.role !== "user" || typeof entry.text !== "string") continue;
      const text = normChatText(entry.text);
      // A reaction event is not the owner's prompt, even when its hidden ledger row has left the ledger.
      if (!text || isOrcaMailHeader(text) || text.startsWith(REACTION_EVENT_PREFIX)) continue;
      if (isOrcaResumePrompt(text)) {
        if (latest === "none") latest = "resume";
        continue;
      }
      return { latest: latest === "none" ? "real" : latest, asked: clean(text, 800) };
    }
    return { latest, asked: "" };
  }

  /** The last preview per chat looked up in the journal (see `saidReply`). */
  private saidChecked = new Map<string, { said: string; at: number; found: SaidReply | null; retryAt?: number }>();
  /** Lookups still reading the journal, per chat and preview: concurrent requests share one read. */
  private saidInFlight = new Map<string, Promise<SaidReply | null>>();

  /**
   * The whole reply behind Orca's `lastSaid` preview, from the chat's journal: the latest bot reply
   * the preview starts (whitespace compared loosely, as Orca flattens it; Orca's own "NO_REPLY" and
   * other replies the preview does not start are passed over). Only a preview that may be Orca's cut
   * (`mayBeCut`, from its length) matches by its start; a shorter one has to be the whole reply, so
   * an older reply that merely starts the same way is never taken for it. `cut` says whether the
   * preview is shorter than that reply. Null when the journal is unreadable or holds no such reply.
   *
   * Each chat's preview is looked up once (per activity time `at`, since a new reply may start the
   * same way); a lookup that found nothing, or found a reply still being written, is read again after
   * SAID_RETRY_MS (at once when `read` is a page already read); a read again that fails or finds
   * nothing keeps the reply found before (it is the same reply: same preview, same activity time).
   * `read` is the journal page this same request already read (see `sync`), null when it could not,
   * or its read still going: used instead of reading again.
   */
  saidReply(
    chatId: string, said: string, at: number,
    opts: { mayBeCut?: boolean; read?: RawAgentReadResult | null | Promise<RawAgentReadResult | null> } = {},
  ): Promise<SaidReply | null> {
    const seen = this.saidChecked.get(chatId);
    // The wait before reading again saves reads; a page this request already read costs none.
    const page = opts.read && !(opts.read instanceof Promise);
    if (seen && seen.said === said && seen.at === at && (seen.retryAt === undefined || (!page && this.now() < seen.retryAt))) {
      return Promise.resolve(seen.found);
    }
    const key = JSON.stringify([chatId, said, at, opts.mayBeCut === true]);
    const running = this.saidInFlight.get(key);
    if (running) return running;
    const lookup = (async () => {
      let read: RawAgentReadResult | null;
      try { read = opts.read !== undefined ? await opts.read : await this.readChat(chatId, AGENT_READ_LIMIT); }
      catch { read = null; }
      const found = read ? findSaidReply(read, said, opts.mayBeCut === true) : null;
      const settled = !!found && read?.state !== "working";
      const kept = found ?? this.saidKnown(chatId, said, at);
      this.saidChecked.set(chatId, { said, at, found: kept, ...(settled ? {} : { retryAt: this.now() + SAID_RETRY_MS }) });
      return kept;
    })().finally(() => this.saidInFlight.delete(key));
    this.saidInFlight.set(key, lookup);
    return lookup;
  }

  /** The reply `saidReply` last found for this very preview, without reading; null when none. */
  saidKnown(chatId: string, said: string, at: number): SaidReply | null {
    const seen = this.saidChecked.get(chatId);
    return seen && seen.said === said && seen.at === at ? seen.found : null;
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
   * after them, never the same reply twice. A new bubble is dated when it arrived, at the end of the
   * chat, unless the journal proves it older than a reply already shown here (see below).
   */
  async sync(agent: string, route: Destination, log: ChatLog, opts: SyncOptions = {}): Promise<SyncResult> {
    // One sync per chat at a time (the chat view, the unread check and the watch after a card answer
    // may all look at once): each one reads the ledger the one before it left.
    const key = route.channel.key;
    const before = this.syncChain.get(key) ?? Promise.resolve();
    const run = before.then(() => this.syncOnce(agent, route, log, opts));
    const tail = run.then(() => {}, () => {});
    this.syncChain.set(key, tail);
    void tail.then(() => {
      if (this.syncChain.get(key) === tail) this.syncChain.delete(key);
    });
    return run;
  }

  private syncChain = new Map<string, Promise<void>>();

  private async syncOnce(agent: string, route: Destination, log: ChatLog, opts: SyncOptions): Promise<SyncResult> {
    const owned = new Set<number>();
    if (!route.chatId) return { working: false, owned };
    const channelKey = route.channel.key;
    const owners = log.forChannel(channelKey)
      .filter(r => r.role === "owner" && r.transport === "agent")
      .sort((a, b) => a.at - b.at);
    const pending = owners.filter(r => r.status === "accepted" || r.status === "unknown");
    const received = owners.filter(r => r.status === "received");
    const unseen = opts.unseenSaid ?? "";
    const seenKey = (opts.saidAt ?? "") + "\u0000" + unseen;
    const lookUp = !pending.length && !!unseen && received.length > 0 && this.checkedSaid.get(channelKey) !== seenKey;
    if (!pending.length && !lookUp && !opts.journal) return { working: false, owned };
    const read = opts.journal ?? await this.readChat(route.chatId, AGENT_READ_LIMIT);
    if (!read) return { working: false, owned, read: null };
    // Given up on only once the journal has that reply: Orca's preview may run ahead of its journal.
    if (lookUp && (read.entries ?? []).some((e) => e?.kind === "message" && e.role === "assistant" &&
      typeof e.text === "string" && saidPreviews(e.text, unseen))) {
      this.checkedSaid.set(channelKey, seenKey);
    }
    const ownerTexts = new Set(owners.map(r => normChatText(r.wireText ?? r.text)).filter(Boolean));
    // A reply still being written is placed once it is whole (never half of it in a bubble).
    const turns = extractAgentTurns(read.entries, { ownerTexts, holdOpenLast: read.state === "working" });
    const allTexts = (t: AgentTurn) => [...t.assistantTexts, ...t.followUpTexts];
    const claimed = new Set<number>();
    // The owner message each journal turn was matched to: its send time bounds the turns before it.
    const turnOwner = new Map<number, ChatRow>();
    // Owner rows whose turn has a reply to place (or already placed), with that turn.
    const updates = new Map<string, ChatRow>();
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
        if (parent.hidden && matched.silent && read.state === "done") {
          updates.set(parent.id, { ...parent, status: "received" });
        } else if (matched.isLastTurn && read.state !== "done") working = true;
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
    const current = (id: string) => updates.get(id) ?? log.find(id);
    // One bot bubble: attachments swapped for their cards, the raw text kept only when they were.
    const replyRow = (parent: ChatRow, id: string, texts: string[], from: number): ChatRow => {
      const shown = texts.slice(from);
      const rawReply = shown.join(REPLY_JOIN);
      const extracted = extractBotReplyAttachments(rawReply, this.replyAttachments);
      const replyAttachments = extracted.attachments.length ? extracted.attachments : undefined;
      return {
        id, role: "agent", agent, channel: parent.channel, title: parent.title,
        replyTo: parent.id, source: "orca", text: extracted.text, at: now, status: "received",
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
    // New bubbles that reached the end of the chat are dated in the journal's order from now on.
    let freshAt = now;
    for (const { parent, turn, primaryTexts } of [...answered].sort((x, y) => x.turn.userIndex - y.turn.userIndex)) {
      const texts = allTexts(turn);
      const fresh: ChatRow[] = [];
      let anchorAt = parent.at;

      const primaryId = digest("agent-reply", channelKey, parent.id);
      let prev = current(primaryId);
      let from: number;
      if (!prev) {
        if (!primaryTexts) continue;
        const count = primaryTexts.length;
        prev = replyRow(parent, primaryId, texts.slice(0, count), 0);
        fresh.push(prev);
        from = count;
      } else {
        const count = spanOf(prev, texts, 0);
        if (count === null) continue;
        from = count;
        anchorAt = prev.at;
      }

      // Replies the bubbles do not hold yet (a reply sent again after Orca mail cut in, or the rest of
      // a turn after its first bubble was saved) go into one more bubble under the message. The first
      // keeps the id it always had; each later one is keyed by the position of its first reply.
      let id = digest("agent-reply-more", channelKey, parent.id);
      let known = true;
      for (let row = current(id); row; row = current(id)) {
        const count = spanOf(row, texts, from);
        if (count === null) { known = false; break; }
        from += count;
        anchorAt = row.at;
        id = digest("agent-reply-more", channelKey, parent.id, String(from));
      }
      if (known && from < texts.length) fresh.push(replyRow(parent, id, texts, from));
      if (known && from <= texts.length) placedTurns.add(turn);
      if (parent.status !== "received") updates.set(parent.id, { ...parent, status: "received" });
      if (!fresh.length) continue;

      // A reply found only after a later message of the owner's was already answered here belongs
      // before that message: the journal shows the bot said it first. It is dated back (still new to
      // the owner, see `placedAt`). Any other new reply is dated when it arrived, at the end.
      let laterOwnerAt = Number.POSITIVE_INFINITY;
      let laterAnswered = false;
      for (const [index, owner] of turnOwner) {
        if (index <= turn.userIndex) continue;
        laterOwnerAt = Math.min(laterOwnerAt, owner.at);
        if (log.find(digest("agent-reply", channelKey, owner.id))) laterAnswered = true;
      }
      const dates = laterAnswered && Number.isFinite(laterOwnerAt)
        ? datesBefore(anchorAt, laterOwnerAt, fresh.length)
        : fresh.map((_, i) => Math.max(anchorAt + 1 + i, freshAt + i));
      fresh.forEach((row, i) => {
        const at = dates[i]!;
        updates.set(row.id, { ...row, at, ...(at < now ? { placedAt: now } : {}) });
      });
      if (!laterAnswered) freshAt = dates.at(-1)! + 1;
    }
    log.save(...updates.values());
    // Every reply in a turn matched to an owner message is this sync's to place (now or later).
    for (const turn of turnOwner.keys()) {
      const t = turns.find((x) => x.userIndex === turn);
      if (t) for (const at of [...t.assistantAt, ...t.followUpAt]) owned.add(at);
    }
    // The journal's latest bot reply is the last reply of its last turn; remember it when that turn
    // is one of ours, now in a bubble, so its preview is not shown twice.
    if (lastTurn && lastReply && opts.saidAt !== undefined && placedTurns.has(lastTurn)) {
      this.placedReply.set(channelKey, { at: opts.saidAt, text: lastReply });
    } else {
      this.placedReply.delete(channelKey);
    }
    return { working, owned, read };
  }

  /**
   * Bot replies that belong to no owner message sync could match (the owner's message left the journal
   * page, or someone asked the bot from Orca's own screen since): the bot's report after a card answer.
   * Each goes into a bubble of its own at the end of the chat, dated now, so it counts as new; one
   * bubble per reply keeps each one findable by its own words later (see ChatUnreadService).
   */
  placeReport(agent: string, route: Destination, log: ChatLog, texts: readonly string[]): ChatRow[] {
    const channelKey = route.channel.key;
    const rows = log.forChannel(channelKey);
    let at = Math.max(this.now(), rows.reduce((m, r) => Math.max(m, r.at), 0) + 1);
    const placed: ChatRow[] = [];
    for (const rawReply of texts) {
      if (!rawReply) continue;
      const extracted = extractBotReplyAttachments(rawReply, this.replyAttachments);
      const row: ChatRow = {
        id: digest("agent-report", channelKey, String(at), rawReply),
        role: "agent", agent, channel: channelKey, title: route.channel.title || rows.at(-1)?.title || agent,
        source: "orca", text: extracted.text.slice(0, CHAT_TEXT_MAX), at, status: "received",
        ...(extracted.attachments.length ? { attachments: extracted.attachments } : {}),
        ...(extracted.hadReplacements ? { wireText: rawReply.slice(0, CHAT_WIRE_TEXT_MAX) } : {}),
      };
      log.save(row);
      placed.push(row);
      at += 1;
    }
    return placed;
  }
}

// Inbox agents opt in by polling a named channel. Merely submitting an ask never
// gives another process permission to receive free-form messages addressed to it.
// Registrations persist to `<dataDir>/inbox-channels.json` (0600, atomic rename) so the owner can
// message registered channels even while the agent is offline or after a server restart.
export const INBOX_CHANNELS_MAX = 128;
export const INBOX_CHANNEL_LIVE_MS = 90_000;
export const INBOX_CHANNEL_ASKS_MAX = 100;
export const INBOX_POLL_BATCH_MAX = 50;
export const INBOX_CHANNELS_STORE_VERSION = 1;
export const INBOX_CHANNELS_MAX_BYTES = 256 * 1024;
const CURSOR_MAX_LEN = 256;
const CHANNEL_KEY_RE = /^[0-9a-f]{32}$/;

export interface InboxPollCursor {
  at: number;
  id: string;
}

export function encodeInboxCursor(channelKey: string, at: number, id: string): string {
  const payload = JSON.stringify({ v: 1, c: channelKey.slice(0, 12), at, id });
  return "v1." + Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeInboxCursor(raw: unknown, channelKey: string): InboxPollCursor {
  if (typeof raw !== "string" || !raw.startsWith("v1.") || raw.length > CURSOR_MAX_LEN) {
    throw new DispatchError("bad_cursor", "invalid since cursor", 400);
  }
  let parsed: unknown;
  try {
    const text = Buffer.from(raw.slice(3), "base64url").toString("utf8");
    parsed = JSON.parse(text);
  } catch {
    throw new DispatchError("bad_cursor", "invalid since cursor", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new DispatchError("bad_cursor", "invalid since cursor", 400);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1 || obj.c !== channelKey.slice(0, 12)) {
    throw new DispatchError("bad_cursor", "invalid since cursor", 400);
  }
  const { at, id } = obj;
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || !Number.isInteger(at)) {
    throw new DispatchError("bad_cursor", "invalid since cursor", 400);
  }
  if (typeof id !== "string" || (id !== "" && !REQUEST_ID_RE.test(id))) {
    throw new DispatchError("bad_cursor", "invalid since cursor", 400);
  }
  return { at, id };
}

export function parseInboxPollWaitMs(raw: unknown, maxMs = INBOX_WAIT_MAX_MS): number {
  if (raw === undefined) return 0;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    throw new DispatchError("bad_wait_ms", "waitMs must be a non-negative finite number", 400);
  }
  return Math.min(Math.floor(raw), maxMs);
}

function compareInboxRows(a: Pick<ChatRow, "at" | "id">, b: Pick<ChatRow, "at" | "id">): number {
  if (a.at !== b.at) return a.at - b.at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function isAfterInboxCursor(row: Pick<ChatRow, "at" | "id">, cursor: InboxPollCursor): boolean {
  if (row.at !== cursor.at) return row.at > cursor.at;
  return row.id > cursor.id;
}

interface PersistentChannel {
  channelKey: string;
  agent: string;
  channelId: string;
  title: string;
  asks: Set<string>;
  lastPollAt: number;
  registeredAt: number;
  /** In-memory liveness watermark (0 after restart until the agent polls again). */
  liveUntil: number;
}

/** Server-only view of a persisted channel registration (never exposed directly to browsers). */
export interface InboxChannelInfo {
  channelKey: string;
  agent: string;
  channelId: string;
  title: string;
  lastPollAt: number;
  registeredAt: number;
  connected: boolean;
}

/** Minimal pointer event emitted after an owner message is durably saved as `queued` (extension point for U1 webhooks). */
export interface InboxOwnerMessageEvent {
  messageId: string;
  agent: string;
  channelKey: string;
  channelId: string;
  at: number;
}

export interface InboxPollResult {
  /** Acknowledge event ids with the same ack list and cursor as queued messages. */
  events?: { id: string; type: "reaction"; messageId: string; emoji: string; excerpt: string; at: number }[];
  ok: true;
  messages: ChatMessage[];
  nextCursor: string;
}

export interface InboxChatsOptions {
  /** Persistent JSON store path (default null = memory only). */
  storePath?: string | null;
  log?: (msg: string) => void;
  waitMaxMs?: number;
  /** Optional listener invoked after an owner message is durably queued for an inbox channel. */
  onOwnerMessage?: (event: InboxOwnerMessageEvent) => void;
  /** Optional listener invoked when a channel transitions into connected state or is deleted. */
  onChannelChange?: (reason: "channel_connected" | "channel_deleted") => void;
  /** Optional listener invoked whenever an agent successfully polls or replies on a channel. */
  onAgentActivity?: (agent: string) => void;
}

interface PollWaiter {
  wake: () => void;
}

export class InboxChats {
  readonly storePath: string | null;
  private channels = new Map<string, PersistentChannel>();
  private waiters = new Map<string, Set<PollWaiter>>();
  private ownerListeners = new Set<(event: InboxOwnerMessageEvent) => void>();
  private blocked = false;
  private disposed = false;
  private readonly waitMaxMs: number;
  private readonly logFn: (msg: string) => void;
  private readonly onChannelChange?: (reason: "channel_connected" | "channel_deleted") => void;
  private readonly onAgentActivity?: (agent: string) => void;

  constructor(
    private inbox: GenericInbox,
    private log: ChatLog,
    private now = Date.now,
    private attachments: ChatAttachmentStore | null = null,
    opts: InboxChatsOptions = {},
  ) {
    this.storePath = opts.storePath ?? null;
    this.logFn = opts.log ?? (() => {});
    this.waitMaxMs = Math.max(0, Math.min(INBOX_WAIT_MAX_MS, opts.waitMaxMs ?? INBOX_WAIT_MAX_MS));
    this.onChannelChange = opts.onChannelChange;
    this.onAgentActivity = opts.onAgentActivity;
    if (opts.onOwnerMessage) this.ownerListeners.add(opts.onOwnerMessage);
    this.loadStore();
  }

  private loadStore(): void {
    if (!this.storePath) return;
    try {
      checkStatePath(this.storePath, "inbox channels");
      if (!existsSync(this.storePath)) return;
      const st = lstatSync(this.storePath);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("not a regular file");
      if (statSync(this.storePath).size > INBOX_CHANNELS_MAX_BYTES) throw new Error("file too large");
      const parsed: unknown = JSON.parse(readFileSync(this.storePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid root");
      const obj = parsed as Record<string, unknown>;
      if (obj.v !== INBOX_CHANNELS_STORE_VERSION || !Array.isArray(obj.channels)) throw new Error("invalid schema");
      if (obj.channels.length > INBOX_CHANNELS_MAX) throw new Error("too many channels");
      for (const item of obj.channels) {
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("invalid channel row");
        const rec = item as Record<string, unknown>;
        const agent = rec.agent;
        const channelId = rec.channelId;
        const channelKey = rec.channelKey;
        if (!isValidBotName(agent) || typeof channelId !== "string" || !REQUEST_ID_RE.test(channelId)) {
          throw new Error("invalid agent/channelId");
        }
        const expectedKey = digest("inbox", agent, channelId);
        if (channelKey !== expectedKey) throw new Error("channelKey mismatch");
        if (typeof rec.title !== "string") throw new Error("invalid title");
        const title = clean(rec.title) || agent;
        if (!Array.isArray(rec.asks) || rec.asks.length > INBOX_CHANNEL_ASKS_MAX || !rec.asks.every((a) => typeof a === "string" && a.length > 0 && a.length <= 128)) {
          throw new Error("invalid asks");
        }
        if (typeof rec.lastPollAt !== "number" || !Number.isFinite(rec.lastPollAt) || rec.lastPollAt < 0) {
          throw new Error("invalid lastPollAt");
        }
        const registeredAt =
          typeof rec.registeredAt === "number" && Number.isFinite(rec.registeredAt) && rec.registeredAt >= 0
            ? rec.registeredAt
            : rec.lastPollAt;
        // Restored channels start offline (`liveUntil = 0`) until the agent polls the new process.
        this.channels.set(expectedKey, {
          channelKey: expectedKey,
          agent,
          channelId,
          title,
          asks: new Set(rec.asks as string[]),
          lastPollAt: Math.floor(rec.lastPollAt),
          registeredAt: Math.floor(registeredAt),
          liveUntil: 0,
        });
      }
    } catch {
      this.channels.clear();
      this.blocked = true;
      this.logFn("[inbox-channels] channel store unreadable; keeping registrations blocked");
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    if (this.blocked) throw new DispatchError("channel_storage", "channel storage unavailable", 503);
    try {
      if (existsSync(this.storePath) && lstatSync(this.storePath).isSymbolicLink()) {
        this.blocked = true;
        throw new Error("symlink");
      }
      const data = {
        v: INBOX_CHANNELS_STORE_VERSION,
        channels: Array.from(this.channels.values(), (c) => ({
          channelKey: c.channelKey,
          agent: c.agent,
          channelId: c.channelId,
          title: c.title,
          asks: Array.from(c.asks),
          lastPollAt: c.lastPollAt,
          registeredAt: c.registeredAt,
        })),
      };
      writeFileAtomic(this.storePath, JSON.stringify(data, null, 2) + "\n");
    } catch (e) {
      if (e instanceof DispatchError) throw e;
      throw new DispatchError("channel_storage", "channel storage unavailable", 503);
    }
  }

  private isChannelConnected(c: PersistentChannel): boolean {
    return c.liveUntil > this.now() || (this.waiters.get(c.channelKey)?.size ?? 0) > 0;
  }

  /** Number of active long-poll waiters currently registered (exposed for tests and lifecycle checks). */
  get activeWaiterCount(): number {
    let total = 0;
    for (const set of this.waiters.values()) total += set.size;
    return total;
  }

  /** Subscribes to owner messages durably saved as `queued` on inbox channels (returns an unsubscribe function). */
  onOwnerMessage(listener: (event: InboxOwnerMessageEvent) => void): () => void {
    this.ownerListeners.add(listener);
    return () => this.ownerListeners.delete(listener);
  }

  /** Server-internal lookup of persisted `(channelKey -> agent, channelId)` metadata. */
  lookup(channelKey: string): InboxChannelInfo | null {
    const c = this.channels.get(channelKey);
    if (!c) return null;
    return {
      channelKey: c.channelKey,
      agent: c.agent,
      channelId: c.channelId,
      title: c.title,
      lastPollAt: c.lastPollAt,
      registeredAt: c.registeredAt,
      connected: this.isChannelConnected(c),
    };
  }

  /** Called after `ChatLog.save(row)` succeeds for an inbox owner message (`status: "queued"`). */
  notifyOwnerMessage(row: ChatRow): void {
    this.wakeChannel(row.channel);
    const info = this.channels.get(row.channel);
    if (!info || !this.ownerListeners.size) return;
    const event: InboxOwnerMessageEvent = {
      messageId: row.id,
      agent: row.agent,
      channelKey: row.channel,
      channelId: info.channelId,
      at: row.at,
    };
    for (const listener of this.ownerListeners) {
      try {
        listener(event);
      } catch {
        /* A subscriber failure never breaks message persistence. */
      }
    }
  }

  wakeChannel(channelKey: string): void {
    const set = this.waiters.get(channelKey);
    if (!set || !set.size) return;
    for (const waiter of Array.from(set)) waiter.wake();
  }

  private waitForChannel(channelKey: string, waitMs: number, signal?: AbortSignal): Promise<void> {
    if (waitMs <= 0 || this.disposed || signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      let set = this.waiters.get(channelKey);
      if (!set) {
        set = new Set<PollWaiter>();
        this.waiters.set(channelKey, set);
      }
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", finish);
        const cur = this.waiters.get(channelKey);
        if (cur) {
          cur.delete(waiter);
          if (cur.size === 0) this.waiters.delete(channelKey);
        }
        resolve();
      };
      const waiter: PollWaiter = { wake: finish };
      set.add(waiter);
      const timer = setTimeout(finish, waitMs);
      (timer as { unref?: () => void }).unref?.();
      if (signal) {
        if (signal.aborted) {
          finish();
          return;
        }
        signal.addEventListener("abort", finish, { once: true });
      }
    });
  }

  /** Returns the latest recorded poll timestamp per agent (fallback seed for activity liveness). */
  latestPollByAgent(): Array<{ agent: string; lastPollAt: number }> {
    const byAgent = new Map<string, { agent: string; lastPollAt: number }>();
    for (const c of this.channels.values()) {
      if (c.lastPollAt <= 0) continue;
      const prev = byAgent.get(c.agent);
      if (!prev || c.lastPollAt > prev.lastPollAt) {
        byAgent.set(c.agent, { agent: c.agent, lastPollAt: c.lastPollAt });
      }
    }
    return [...byAgent.values()];
  }

  /** Releases all active long-poll waiters and timers (called on server stop / dispose). */
  dispose(): void {
    this.disposed = true;
    for (const set of Array.from(this.waiters.values())) {
      for (const waiter of Array.from(set)) waiter.wake();
    }
    this.waiters.clear();
  }

  /** Unregisters a persistent inbox channel on owner request, freeing its slot and dropping undelivered queued rows. */
  deleteChannel(agent: string, channelKey: string): boolean {
    if (!isValidBotName(agent) || !CHANNEL_KEY_RE.test(channelKey)) return false;
    const existing = this.channels.get(channelKey);
    if (!existing || existing.agent !== agent) return false;
    this.channels.delete(channelKey);
    try {
      this.persist();
    } catch (e) {
      this.channels.set(channelKey, existing);
      throw e;
    }
    try {
      this.log.removeQueuedForChannel(channelKey);
    } catch {
      /* Registration removal already succeeded; queued rows will remain inert if chat log is read-only. */
    }
    this.wakeChannel(channelKey);
    this.onChannelChange?.("channel_deleted");
    return true;
  }

  addBots(bots: BotStatus[]): BotStatus[] {
    const result = bots.map((b) => ({ ...b }));
    const countsByAgent = new Map<string, { live: number }>();
    for (const c of this.channels.values()) {
      const entry = countsByAgent.get(c.agent) ?? { live: 0 };
      if (this.isChannelConnected(c)) entry.live += 1;
      countsByAgent.set(c.agent, entry);
    }
    for (const [agent, { live }] of countsByAgent) {
      const existing = result.find((b) => b.name === agent);
      if (existing) {
        if (live > 0 && existing.chats < live) existing.chats = live;
      } else {
        result.push({
          id: "inbox:" + agent,
          name: agent,
          chats: live,
          paused: false,
          needsYou: 0,
          inProgress: 0,
          led: "idle",
          selfWorking: false,
          workerCount: 0,
          workers: [],
          origin: "external",
          offline: live === 0,
        });
      }
    }
    return result;
  }

  list(agent: string, card?: Card): Destination[] {
    const out: Destination[] = [];
    for (const c of this.channels.values()) {
      if (c.agent !== agent) continue;
      const connected = this.isChannelConnected(c);
      out.push({
        channel: {
          key: c.channelKey,
          source: "inbox",
          title: c.title,
          state: "open",
          connected,
          ...(c.lastPollAt > 0 ? { lastPollAt: c.lastPollAt } : {}),
          removable: true,
        },
        matches: !!card && c.asks.has(card.id),
      });
    }
    return out;
  }

  private collectPollMessages(channelKey: string, since: InboxPollCursor | null): Omit<InboxPollResult, "ok"> {
    const ownerRows = this.log
      .forChannel(channelKey)
      .filter((m) => m.role === "owner")
      .sort(compareInboxRows);
    const queued = ownerRows.filter((m) => m.status === "queued");
    const filtered = since ? queued.filter((m) => isAfterInboxCursor(m, since)) : queued;
    const batch = filtered.slice(0, INBOX_POLL_BATCH_MAX);
    let cursorAt: number;
    let cursorId: string;
    if (batch.length > 0) {
      const last = batch[batch.length - 1]!;
      cursorAt = last.at;
      cursorId = last.id;
    } else if (since) {
      cursorAt = since.at;
      cursorId = since.id;
    } else if (ownerRows.length > 0) {
      const latest = ownerRows[ownerRows.length - 1]!;
      cursorAt = latest.at;
      cursorId = latest.id;
    } else {
      cursorAt = 0;
      cursorId = "";
    }
    return {
      messages: batch.filter(r => !r.hidden).map(messageView),
      ...(batch.some(r => r.eventEmoji) ? { events: batch.filter(r => r.eventEmoji).map(r => ({
        id: r.id, type: "reaction" as const, messageId: r.replyTo!, emoji: r.eventEmoji!, excerpt: r.text, at: r.at,
      })) } : {}),
      nextCursor: encodeInboxCursor(channelKey, cursorAt, cursorId),
    };
  }

  /**
   * Whether a per-agent token may use an uploaded file: it uploaded the file itself, or the owner sent
   * the file to it (chat message, clarification, comment, or per-question comment). Rows written by agents never count:
   * naming an id in a reply is a claim, not a grant.
   */
  mayReadAttachment(attId: string, agentKey: string): boolean {
    const stored = this.attachments?.resolve(attId);
    if (!stored) return false;
    if (stored.ownerAgentKey === agentKey) return true;
    const has = (list?: readonly ChatAttachment[]) => !!list?.some((a) => a.id === attId);
    const own = (agent: string) => agentIdentityKey(agent) === agentKey;
    return (
      this.log.all().some((row) => row.role === "owner" && own(row.agent) && has(row.attachments)) ||
      this.inbox
        .query({ status: "all", exactAgent: agentKey })
        .some((ask) => has(ask.resolution?.comment?.attachments) || has(ask.resolution?.clarify?.attachments) || !!ask.resolution?.answers?.some((a) => has(a.attachments)))
    );
  }

  resolveChatAgent(
    rawAgent: unknown,
    auth?: { authenticatedAgent?: string | null; strictAgentBinding?: boolean },
  ): string {
    if (auth?.authenticatedAgent) {
      const bound = auth.authenticatedAgent;
      if (rawAgent === undefined || rawAgent === null || (typeof rawAgent === "string" && rawAgent.trim() === "")) {
        return bound;
      }
      if (typeof rawAgent !== "string") throw new DispatchError("bad_agent", "invalid agent");
      // Any spelling of the token's own name is fine; the channel always carries the token's spelling.
      if (agentIdentityKey(rawAgent) === agentIdentityKey(bound)) return bound;
      if (!isValidBotName(rawAgent)) throw new DispatchError("bad_agent", "invalid agent");
      if (auth.strictAgentBinding !== false) {
        throw new DispatchError("agent_mismatch", "agent does not match token", 403);
      }
      return bound;
    }
    if (!isValidBotName(rawAgent)) throw new DispatchError("bad_agent", "invalid agent");
    return rawAgent;
  }

  private executePoll(
    raw: Record<string, unknown>,
    auth?: { authenticatedAgent?: string | null; strictAgentBinding?: boolean },
  ): {
    channelKey: string;
    since: InboxPollCursor | null;
    waitMs: number;
    result: InboxPollResult;
  } {
    const agent = this.resolveChatAgent(raw.agent, auth);
    const id = checkRequestId(raw.channelId);
    const channelKey = digest("inbox", agent, id);
    const since = raw.since === undefined ? null : decodeInboxCursor(raw.since, channelKey);
    const waitMs = parseInboxPollWaitMs(raw.waitMs, this.waitMaxMs);

    const old = this.channels.get(channelKey);
    if (!old && this.channels.size >= INBOX_CHANNELS_MAX) {
      throw new DispatchError("channel_limit", "too many channels", 429);
    }
    const wasConnected = old ? this.isChannelConnected(old) : false;
    const title = clean(raw.session) || old?.title || agent;
    const asks = new Set(old?.asks);
    if (raw.askId !== undefined) {
      const ask = typeof raw.askId === "string" ? this.inbox.get(raw.askId) : null;
      if (!ask || agentIdentityKey(ask.agent) !== agentIdentityKey(agent)) {
        if (auth?.authenticatedAgent && ask) {
          throw new DispatchError("agent_mismatch", "ask does not belong to authenticated agent", 403);
        }
        throw new DispatchError("wrong_agent", "ask does not belong to agent", 409);
      }
      asks.add(ask.cardId);
      if (asks.size > INBOX_CHANNEL_ASKS_MAX) asks.delete(asks.values().next().value!);
    }
    if (raw.ack !== undefined) {
      if (!Array.isArray(raw.ack) || raw.ack.length > INBOX_POLL_BATCH_MAX) {
        throw new DispatchError("bad_ack", "invalid ack list");
      }
      const ack = raw.ack.map((v) => this.parent(channelKey, v));
      this.log.save(...ack.map((row) => ({ ...row, status: "received" as const })));
    }
    const now = this.now();
    const prevSnapshot = old ? { ...old, asks: new Set(old.asks) } : undefined;
    this.channels.set(channelKey, {
      channelKey,
      agent,
      channelId: id,
      title,
      asks,
      lastPollAt: now,
      registeredAt: old?.registeredAt ?? now,
      liveUntil: now + INBOX_CHANNEL_LIVE_MS,
    });
    try {
      this.persist();
    } catch (e) {
      if (prevSnapshot) this.channels.set(channelKey, prevSnapshot);
      else this.channels.delete(channelKey);
      throw e;
    }
    if (!wasConnected) this.onChannelChange?.("channel_connected");
    this.onAgentActivity?.(agent);
    return { channelKey, since, waitMs, result: { ok: true, ...this.collectPollMessages(channelKey, since) } };
  }

  /** Synchronous handler for immediate poll & reply (kept compatible with synchronous callers). */
  handle(input: unknown): InboxPollResult | { ok: true } {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new DispatchError("bad_body", "object required");
    }
    const raw = input as Record<string, unknown>;
    if (raw.action === "poll") {
      return this.executePoll(raw).result;
    }
    return this.executeReply(raw);
  }

  /** Async handler supporting bounded long-polling (`waitMs`) with abort/shutdown cleanup. */
  async handleAsync(
    input: unknown,
    opts: {
      signal?: AbortSignal;
      onWait?: (waitMs: number) => void;
      authenticatedAgent?: string | null;
      strictAgentBinding?: boolean;
    } = {},
  ): Promise<InboxPollResult | { ok: true }> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new DispatchError("bad_body", "object required");
    }
    const raw = input as Record<string, unknown>;
    const auth = opts.authenticatedAgent
      ? { authenticatedAgent: opts.authenticatedAgent, strictAgentBinding: opts.strictAgentBinding }
      : undefined;
    if (raw.action !== "poll") {
      return this.executeReply(raw, auth);
    }
    const { channelKey, since, waitMs, result } = this.executePoll(raw, auth);
    if (result.messages.length > 0 || result.events?.length || waitMs <= 0 || this.disposed || opts.signal?.aborted) {
      return result;
    }
    opts.onWait?.(waitMs);
    await this.waitForChannel(channelKey, waitMs, opts.signal);
    const ch = this.channels.get(channelKey);
    if (ch && !this.disposed && !opts.signal?.aborted) {
      const doneAt = this.now();
      ch.lastPollAt = Math.max(ch.lastPollAt, doneAt);
      ch.liveUntil = Math.max(ch.liveUntil, doneAt + INBOX_CHANNEL_LIVE_MS);
    }
    const after = this.collectPollMessages(channelKey, since);
    return { ok: true, ...after };
  }

  private executeReply(
    raw: Record<string, unknown>,
    auth?: { authenticatedAgent?: string | null; strictAgentBinding?: boolean },
  ): { ok: true } {
    const agent = this.resolveChatAgent(raw.agent, auth);
    const id = checkRequestId(raw.channelId);
    const channel = digest("inbox", agent, id);
    if (raw.action === "react") {
      if (!this.channels.has(channel)) throw new DispatchError("unknown_channel", "no such channel", 404);
      return this.react(agent, channel, raw);
    }
    if (raw.action !== "reply") throw new DispatchError("bad_action", "use poll, reply or react");
    const parent = this.parent(channel, raw.replyTo);
    const attachmentIds = parseAttachmentIds(raw.attachmentIds);
    const text = attachmentIds.length > 0 ? optionalMessageText(raw.text) : messageText(raw.text);
    const replyId = digest("reply", channel, checkRequestId(raw.requestId));
    const existing = this.log.find(replyId);
    if (existing && (existing.replyTo !== parent.id || existing.text !== text || !sameAttachmentIds(existing.attachments, attachmentIds))) {
      throw new DispatchError("request_id_conflict", "reply already used", 409);
    }
    if (!existing) {
      const resolvedAttachments = resolveAttachmentIds(attachmentIds, this.attachments);
      // Sending a file on needs the same right as reading it, or an id alone would be enough to take it.
      const bound = auth?.authenticatedAgent;
      if (bound && !attachmentIds.every((attId) => this.mayReadAttachment(attId, agentIdentityKey(bound)))) {
        throw new DispatchError("agent_mismatch", "attachment does not belong to authenticated agent", 403);
      }
      const publicAttachments = resolvedAttachments.length ? resolvedAttachments.map((a) => attachmentView(a)) : undefined;
      const maxAt = this.log.forChannel(channel).reduce((m, r) => Math.max(m, r.at), 0);
      const replyAt = Math.max(this.now(), maxAt + 1);
      this.log.save({ ...parent, status: "received" }, {
        id: replyId, replyTo: parent.id, text, agent, channel, role: "agent", source: "inbox", at: replyAt, title: parent.title, status: "received",
        ...(publicAttachments ? { attachments: publicAttachments } : {}),
      });
      if (attachmentIds.length > 0) this.attachments?.markReferenced(attachmentIds);
    }
    this.onAgentActivity?.(agent);
    return { ok: true };
  }

  react(agent: string, channel: string, raw: Record<string, unknown>): { ok: true } {
    if (!isValidReactionEmoji(raw.emoji) || (raw.remove !== undefined && typeof raw.remove !== "boolean")) {
      throw new DispatchError("bad_reaction", "expected one emoji and an optional boolean remove", 400);
    }
    const row = this.log.reactionTarget(agent, channel, checkRequestId(raw.messageId));
    this.log.react(row, { by: "agent", emoji: raw.emoji, at: this.now() }, raw.remove === true);
    return { ok: true };
  }

  private parent(channel: string, id: unknown): ChatRow {
    const row = this.log.find(checkRequestId(id));
    if (!row || row.channel !== channel || row.role !== "owner") throw new DispatchError("unknown_message", "no such message in channel", 404);
    return row;
  }
}
