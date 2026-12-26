// Server-side chat unread management:
// - Atomic 0600 persistence of per-channel last-read watermarks (<dataDir>/chat-read-state.json)
// - Strict schema validation, size cap, symlink refusal, and corrupt-JSON safe fallback
// - Lightweight background Orca sync ONLY for channels with `status === "accepted"` owner rows
//   (deduped in-flight + short cooldown cache; zero wasted CLI calls on idle channels)
// - A short watch after a card answer (answer / comment / 分からん / multi-select), on its own timer:
//   the bot's report comes after Orca mail, with no owner message left waiting, so the sync above
//   never looks for it, and it may belong to no owner message sync can match at all. What the watch
//   last saw of each chat is kept in <dataDir>/chat-watch-looks.json (0600, hashes only) for a restart
// - Request handlers for GET /api/agent/unread and POST /api/agent/read

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import {
  arrivedAt,
  CHAT_READ_STATE_MAX_BYTES,
  CHAT_READ_STATE_MAX_ENTRIES,
  CHAT_READ_STATE_VERSION,
  chatUnreadSignature,
  computeChatUnread,
  isChannelUnread,
  isValidChannelKey,
  latestMessageAt,
  type ChatReadResponse,
  type ChatReadState,
  type ChatUnreadRow,
  type ChatUnreadSummary,
} from "../shared/chat-unread";
import { clipNotifyText } from "../shared/notify";
import { isValidBotName } from "../shared/bot-name";
import { AWAITING_REPLY_MS, saidPreviews } from "../shared/agent-chat";
import {
  AGENT_READ_LIMIT,
  newReplies,
  normChatText,
  type Destination,
  type JournalLook,
  type NewReply,
  type OrcaChats,
} from "./agent-channels";
import { DispatchError } from "./card-core";
import type { ChatLog } from "./chat-log";
import { writeFileAtomic } from "./inbox";
import { checkStatePath } from "./security";
import { notifyPlainText } from "./summary";

export const DEFAULT_UNREAD_SYNC_COOLDOWN_MS = 2_500;
/**
 * How often a chat is checked while it waits for a reply, by the age of the newest message still
 * waiting there: every poll in the first hour (AWAITING_REPLY_MS), then once a minute, and after a day
 * every 10 minutes. News Orca reports for the chat (`OrcaAdapter.chatMark`) is checked at once at any age.
 */
export const OLD_PENDING_AFTER_MS = 24 * 60 * 60_000;
export const LATE_PENDING_INTERVAL_MS = 60_000;
export const OLD_PENDING_INTERVAL_MS = 10 * 60_000;

/** A check that failed is tried again on the next polls this many times before the slower pace applies. */
export const PENDING_QUICK_RETRIES = 3;

/** What the last check of a waiting chat left: when, Orca's mark just before it, and how many failed in a row. */
interface PendingCheck {
  at: number;
  chatId?: string;
  mark?: string;
  fails: number;
}

/**
 * How long a bot's chats stay watched after a card answer was handed to it. The bot first has to pick
 * the answer up, which SWIPEDECK already allows 15 minutes for (SENT_TTL_MS, the double-display
 * guard), and then do the work it reports on; twice that covers both for the short tasks a card
 * answer usually starts. A report after the window still shows when the chat is opened (as before).
 */
export const ANSWER_WATCH_WINDOW_MS = 30 * 60_000;
/**
 * Gaps between checks, the last one repeating until the window ends. The first matches the live
 * stream's 10 s poll (SSE_POLL_MS), for the bot's quick "on it" reply; the gaps then double: 18 checks
 * in 30 minutes, failed ones included. Each check is one `orca bot chats` (and `orca bot list` when its
 * 8 s cache has run out); the journal (`orca agent read`) is read only when Orca's preview of a watched
 * chat changed, or while that chat works. So a watch makes at most 21 checks (18, and the late retries
 * below), each of at most 2 calls plus one journal read per watched chat. An open deck's fingerprint
 * poll makes 180 calls in the same 30 minutes.
 */
export const ANSWER_WATCH_INTERVALS_MS: readonly number[] = [10_000, 20_000, 40_000, 80_000, 120_000];
/** A check that failed (Orca unreachable) at the end of the window is tried again, gaps doubling, at most this many times. */
export const ANSWER_WATCH_LATE_RETRIES = 3;
/** How long a card answer waits for the look at the bot's chats taken just before it is sent. */
export const ANSWER_BASELINE_WAIT_MS = 2_000;

export interface AnswerWatchOptions {
  windowMs?: number;
  intervalsMs?: readonly number[];
  /** Clock of the watch schedule (tests). */
  now?: () => number;
  /** Timer hooks (tests); the default timer never keeps the process alive. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** One bot's watch: checked at `nextAt` (the `step`-th gap) until `until`; `since` is its first answer. */
interface AnswerWatch {
  since: number;
  until: number;
  step: number;
  nextAt: number;
  lateRetries: number;
}

/** What the watch last saw of one chat: Orca's preview (hashed), and the journal page when it was read. */
interface ChatLook extends JournalLook {
  preview: string;
  /** False while the preview names a reply the journal does not hold yet, or the chat works (read again next time). */
  settled: boolean;
}

type CheckOutcome = "ok" | "failed" | "gone";

const defaultSetTimer = (fn: () => void, ms: number): unknown => {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return t;
};
const defaultClearTimer = (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>);
const previewOf = (route: Destination) =>
  createHash("sha256").update(`${route.recent?.at ?? ""}\u0000${route.recent?.said ?? ""}`).digest("hex").slice(0, 32);
const MAX_FUTURE_READ_AT_SKEW_MS = 86_400_000;

function parseReadState(raw: string): { readAt: Record<string, number>; readSeq: Record<string, number> } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== CHAT_READ_STATE_VERSION) return null;
  const map = obj.readAt;
  if (!map || typeof map !== "object" || Array.isArray(map)) return null;
  const entries = Object.entries(map as Record<string, unknown>);
  if (entries.length > CHAT_READ_STATE_MAX_ENTRIES * 2) return null;
  const cleanAt: Record<string, number> = {};
  for (const [key, val] of entries) {
    if (!isValidChannelKey(key)) return null;
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return null;
    cleanAt[key] = Math.floor(val);
  }
  const cleanSeq: Record<string, number> = {};
  if (obj.readSeq !== undefined) {
    if (!obj.readSeq || typeof obj.readSeq !== "object" || Array.isArray(obj.readSeq)) return null;
    const seqEntries = Object.entries(obj.readSeq as Record<string, unknown>);
    if (seqEntries.length > CHAT_READ_STATE_MAX_ENTRIES * 2) return null;
    for (const [key, val] of seqEntries) {
      if (!isValidChannelKey(key)) return null;
      if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 0) return null;
      cleanSeq[key] = val;
    }
  }
  return pruneReadMaps(cleanAt, cleanSeq);
}

function pruneReadMap(map: Record<string, number>): Record<string, number> {
  const keys = Object.keys(map);
  if (keys.length <= CHAT_READ_STATE_MAX_ENTRIES) return map;
  keys.sort((a, b) => (map[b]! - map[a]!) || a.localeCompare(b, "en"));
  const next: Record<string, number> = {};
  for (const k of keys.slice(0, CHAT_READ_STATE_MAX_ENTRIES)) next[k] = map[k]!;
  return next;
}

function pruneReadMaps(
  readAt: Record<string, number>,
  readSeq: Record<string, number>,
): { readAt: Record<string, number>; readSeq: Record<string, number> } {
  const prunedAt = pruneReadMap(readAt);
  const prunedSeq: Record<string, number> = {};
  for (const k of Object.keys(prunedAt)) {
    if (readSeq[k] !== undefined) prunedSeq[k] = readSeq[k]!;
  }
  return { readAt: prunedAt, readSeq: prunedSeq };
}

export class ChatReadStore {
  readonly path: string | null;
  private readAt: Record<string, number> = {};
  private readSeq: Record<string, number> = {};
  private writeBlocked = false;

  constructor(path: string | null, private readonly log: (msg: string) => void = () => {}) {
    this.path = path;
    if (!path) return;
    try {
      checkStatePath(path, "chat read state");
      if (!existsSync(path)) return;
      if (lstatSync(path).isSymbolicLink()) {
        this.writeBlocked = true;
        this.log("[chat-unread] refusing symlink read state path");
        return;
      }
      const size = statSync(path).size;
      if (size > CHAT_READ_STATE_MAX_BYTES) {
        this.log("[chat-unread] read state file exceeds size limit; starting clean");
        return;
      }
      const parsed = parseReadState(readFileSync(path, "utf8"));
      if (!parsed) {
        this.log("[chat-unread] corrupt read state ignored; starting clean");
        return;
      }
      this.readAt = parsed.readAt;
      this.readSeq = parsed.readSeq;
    } catch {
      this.writeBlocked = true;
      this.log("[chat-unread] read state path unavailable; keeping state in memory");
    }
  }

  get(channelKey: string): number {
    return this.readAt[channelKey] ?? 0;
  }

  getSeq(channelKey: string): number | undefined {
    return this.readSeq[channelKey];
  }

  snapshot(): Readonly<Record<string, number>> {
    return { ...this.readAt };
  }

  seqSnapshot(): Readonly<Record<string, number>> {
    return { ...this.readSeq };
  }

  private persist(readAt: Record<string, number>, readSeq: Record<string, number>): void {
    if (!this.path || this.writeBlocked) return;
    const payload: ChatReadState = Object.keys(readSeq).length > 0
      ? { v: CHAT_READ_STATE_VERSION, readAt, readSeq }
      : { v: CHAT_READ_STATE_VERSION, readAt };
    try {
      writeFileAtomic(this.path, JSON.stringify(payload) + "\n");
    } catch {
      this.log("[chat-unread] failed to persist read state; keeping state in memory");
    }
  }

  /**
   * Shrinks any persisted `readSeq` higher than a healthy ledger's `currentSeq` (e.g. after ledger
   * deletion or v0.6.1 rotation) so new replies starting from `currentSeq + 1` are never silenced.
   */
  reconcileSeq(currentSeq: number): boolean {
    const ceiling = Math.max(0, Math.floor(currentSeq));
    let changed = false;
    const nextSeq: Record<string, number> = { ...this.readSeq };
    for (const [key, val] of Object.entries(nextSeq)) {
      if (val > ceiling) {
        nextSeq[key] = ceiling;
        changed = true;
      }
    }
    if (!changed) return false;
    this.persist(this.readAt, nextSeq);
    this.readSeq = nextSeq;
    return true;
  }

  markRead(channelKey: string, at: number, seq?: number): { changed: boolean; readAt: number } {
    if (!isValidChannelKey(channelKey)) throw new DispatchError("bad_channel", "invalid channelKey", 400);
    const normalizedAt = Math.max(0, Math.floor(at));
    const prevAt = this.readAt[channelKey];
    const nextAt = prevAt !== undefined ? Math.max(prevAt, normalizedAt) : normalizedAt;
    const prevSeq = this.readSeq[channelKey];
    const hasSeq = typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0;
    const nextSeq = hasSeq ? (prevSeq !== undefined ? Math.max(prevSeq, seq) : seq) : prevSeq;
    const atChanged = prevAt === undefined || prevAt !== nextAt;
    const seqChanged = hasSeq && (prevSeq === undefined || prevSeq !== nextSeq);
    if (!atChanged && !seqChanged) return { changed: false, readAt: nextAt };
    const nextSeqMap = nextSeq !== undefined ? { ...this.readSeq, [channelKey]: nextSeq } : { ...this.readSeq };
    const updated = pruneReadMaps({ ...this.readAt, [channelKey]: nextAt }, nextSeqMap);
    this.persist(updated.readAt, updated.readSeq);
    this.readAt = updated.readAt;
    this.readSeq = updated.readSeq;
    return { changed: true, readAt: nextAt };
  }
}

export const WATCH_LOOKS_VERSION = 1;
/** One look: up to AGENT_READ_LIMIT 16-hex keys (19 bytes each in JSON) and a few short fields. */
const WATCH_LOOK_MAX_BYTES = AGENT_READ_LIMIT * 19 + 256;
/** As many chats as the read state keeps (only watched bots' chats are ever kept). */
export const WATCH_LOOKS_MAX_BYTES = CHAT_READ_STATE_MAX_ENTRIES * WATCH_LOOK_MAX_BYTES;
const LOOK_KEY_RE = /^[0-9a-f]{16}$/;
const LOOK_PREVIEW_RE = /^[0-9a-f]{32}$/;
const REPLY_TO = new Set(["prompt", "mail", "unknown"]);

function parseLooks(raw: string): Map<string, ChatLook> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== WATCH_LOOKS_VERSION || !obj.looks || typeof obj.looks !== "object" || Array.isArray(obj.looks)) return null;
  const entries = Object.entries(obj.looks as Record<string, unknown>);
  if (entries.length > CHAT_READ_STATE_MAX_ENTRIES) return null;
  const looks = new Map<string, ChatLook>();
  for (const [key, val] of entries) {
    if (!isValidChannelKey(key) || !val || typeof val !== "object" || Array.isArray(val)) return null;
    const l = val as Record<string, unknown>;
    if (typeof l.preview !== "string" || !LOOK_PREVIEW_RE.test(l.preview)) return null;
    if (!Array.isArray(l.keys) || l.keys.length > AGENT_READ_LIMIT) return null;
    if (!l.keys.every((k) => typeof k === "string" && LOOK_KEY_RE.test(k))) return null;
    if (typeof l.tail !== "string" || !REPLY_TO.has(l.tail) || typeof l.settled !== "boolean") return null;
    looks.set(key, { preview: l.preview, keys: l.keys as string[], tail: l.tail as ChatLook["tail"], settled: l.settled });
  }
  return looks;
}

/**
 * What the answer watch last saw of each watched chat (<dataDir>/chat-watch-looks.json, 0600, written
 * atomically), so a restart within the window goes on from there instead of guessing again: no chat
 * text, only hashes of Orca's preview and of the journal page's entries. Same guards as the read state.
 */
export class WatchLookStore {
  readonly path: string | null;
  private looks = new Map<string, ChatLook>();
  private writeBlocked = false;

  constructor(path: string | null, private readonly log: (msg: string) => void = () => {}) {
    this.path = path;
    if (!path) return;
    try {
      checkStatePath(path, "chat watch state");
      if (!existsSync(path)) return;
      if (lstatSync(path).isSymbolicLink()) {
        this.writeBlocked = true;
        this.log("[chat-unread] refusing symlink watch state path");
        return;
      }
      if (statSync(path).size > WATCH_LOOKS_MAX_BYTES) {
        this.log("[chat-unread] watch state file exceeds size limit; starting clean");
        return;
      }
      const parsed = parseLooks(readFileSync(path, "utf8"));
      if (!parsed) {
        this.log("[chat-unread] corrupt watch state ignored; starting clean");
        return;
      }
      this.looks = parsed;
    } catch {
      this.writeBlocked = true;
      this.log("[chat-unread] watch state path unavailable; keeping state in memory");
    }
  }

  get(channelKey: string): ChatLook | undefined {
    return this.looks.get(channelKey);
  }

  keys(): string[] {
    return [...this.looks.keys()];
  }

  set(channelKey: string, look: ChatLook): void {
    const prev = this.looks.get(channelKey);
    if (prev && JSON.stringify(prev) === JSON.stringify(look)) return;
    this.looks.delete(channelKey);
    this.looks.set(channelKey, look);
    while (this.looks.size > CHAT_READ_STATE_MAX_ENTRIES) this.looks.delete(this.looks.keys().next().value!);
    this.save();
  }

  delete(channelKeys: Iterable<string>): void {
    let changed = false;
    for (const key of channelKeys) changed = this.looks.delete(key) || changed;
    if (changed) this.save();
  }

  private save(): void {
    if (!this.path || this.writeBlocked) return;
    try {
      writeFileAtomic(this.path, JSON.stringify({ v: WATCH_LOOKS_VERSION, looks: Object.fromEntries(this.looks) }) + "\n");
    } catch {
      this.log("[chat-unread] failed to persist watch state; keeping state in memory");
    }
  }
}

export interface ChatUnreadServiceOptions {
  log: ChatLog;
  readStore: ChatReadStore;
  orca: OrcaChats | null;
  onChanged?: (reason: "read" | "sync") => void;
  syncCooldownMs?: number;
  now?: () => number;
  answerWatch?: AnswerWatchOptions;
  /** Where the answer watch keeps what it last saw of each chat (default: memory only). */
  watchLooks?: WatchLookStore;
}

export class ChatUnreadService {
  private readonly log: ChatLog;
  readonly readStore: ChatReadStore;
  private readonly orca: OrcaChats | null;
  private readonly onChanged?: (reason: "read" | "sync") => void;
  private readonly syncCooldownMs: number;
  private readonly now: () => number;
  private inFlight: Promise<boolean> | null = null;
  private lastSyncAt = 0;
  /** Chats waiting for a reply (channel key). Memory only: after a restart each is checked once, then by its age. */
  private readonly pendingChecks = new Map<string, PendingCheck>();
  private readonly watches = new Map<string, AnswerWatch>();
  /** Per watched chat (channel key): what the last check saw (kept across a restart). */
  private readonly looks: WatchLookStore;
  /**
   * Per watched chat: the latest-reply line (Orca's preview) the owner saw when they last opened it, and
   * Orca's activity time then (a later reply may start with the same words).
   */
  private readonly shownSaid = new Map<string, { said: string; at: number }>();
  private readonly watchWindowMs: number;
  private readonly watchIntervalsMs: readonly number[];
  private readonly watchNow: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private watchTimer: unknown = null;
  /** Watch checks and pre-send looks run one at a time, apart from the deck's requests. */
  private watchQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(opts: ChatUnreadServiceOptions) {
    this.log = opts.log;
    this.readStore = opts.readStore;
    this.orca = opts.orca;
    this.onChanged = opts.onChanged;
    this.syncCooldownMs = Math.max(0, opts.syncCooldownMs ?? DEFAULT_UNREAD_SYNC_COOLDOWN_MS);
    this.now = opts.now ?? Date.now;
    const w = opts.answerWatch ?? {};
    this.watchWindowMs = Math.max(0, w.windowMs ?? ANSWER_WATCH_WINDOW_MS);
    const gaps = (w.intervalsMs ?? ANSWER_WATCH_INTERVALS_MS).filter((ms) => Number.isFinite(ms) && ms > 0);
    this.watchIntervalsMs = gaps.length ? gaps : ANSWER_WATCH_INTERVALS_MS;
    this.watchNow = w.now ?? this.now;
    this.setTimer = w.setTimer ?? defaultSetTimer;
    this.clearTimer = w.clearTimer ?? defaultClearTimer;
    this.looks = opts.watchLooks ?? new WatchLookStore(null);
    if (!this.log.isCorrupt()) {
      this.readStore.reconcileSeq(this.log.currentSeq());
    }
  }

  /**
   * Watches `agent`'s chats after a card answer handed to it at `at` (default now). Answers to the same
   * bot share one watch: the window runs from the latest answer and the gaps start over. A watch whose
   * window has already passed (an old answer, after a restart) is ignored.
   */
  watchAgent(agent: string, at?: number): boolean {
    if (!this.orca || this.disposed || !isValidBotName(agent) || this.watchWindowMs <= 0) return false;
    const now = this.watchNow();
    const from = typeof at === "number" && Number.isFinite(at) ? Math.min(at, now) : now;
    const until = from + this.watchWindowMs;
    if (until <= now) return false;
    // A watch picked up again after a restart checks at once: the report may have come meanwhile.
    const nextAt = Math.min(Math.max(from + this.watchIntervalsMs[0]!, now), until);
    const prev = this.watches.get(agent);
    this.watches.set(agent, prev
      ? { since: Math.min(prev.since, from), until: Math.max(prev.until, until), step: 0, nextAt: Math.min(prev.nextAt, nextAt), lateRetries: 0 }
      : { since: from, until, step: 0, nextAt, lateRetries: 0 });
    this.armWatchTimer();
    return true;
  }

  /**
   * Looks at `agent`'s chats just before a card answer goes out, so the watch can tell the bot's report
   * from what the chat held before. Never fails, and gives up after ANSWER_BASELINE_WAIT_MS: the answer
   * is not held up longer, and a look that finishes later is thrown away (it may already hold the
   * report); the watch then goes by the chat's latest replies instead.
   */
  async beforeAnswer(agent: string): Promise<void> {
    if (!this.orca || this.disposed || !isValidBotName(agent) || this.watchWindowMs <= 0) return;
    // While the bot is already watched, this is a check like any other: a report to the earlier answer
    // that came since the last check is placed, not taken as the starting point.
    const watch = this.watches.get(agent);
    const baseline = watch ? undefined : { late: false };
    // A new watch starts from this look or none, never from one left over by an earlier watch.
    if (baseline) this.looks.delete(this.ownerOrcaChannels(agent));
    const look = this.enqueue(async () => {
      // A report placed here is news like one a watch check places: tell open pages and the notifier.
      const beforeSig = baseline ? "" : this.signature();
      const outcome = await this.lookAt(agent, { baseline, since: watch?.since ?? 0 });
      if (!baseline && !this.disposed && this.signature() !== beforeSig) this.onChanged?.("sync");
      return outcome;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ANSWER_BASELINE_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    await Promise.race([look.then(() => {}, () => {}), cap]);
    if (timer) clearTimeout(timer);
    if (baseline) baseline.late = true;
  }

  /** Runs the checks that are due (the watch timer calls this). Resolves once they are done. */
  runWatches(): Promise<boolean> {
    return this.enqueue(() => this.checkDue());
  }

  /** The bots being watched after a card answer (diagnostics and tests). */
  watching(): Array<{ agent: string; until: number; nextAt: number }> {
    return [...this.watches].map(([agent, w]) => ({ agent, until: w.until, nextAt: w.nextAt }));
  }

  /** Forgets what was kept of chats no watch needs any more (after the watches are picked up again on start). */
  pruneLooks(): void {
    const keep = new Set<string>();
    for (const agent of this.watches.keys()) for (const key of this.ownerOrcaChannels(agent)) keep.add(key);
    this.looks.delete(this.looks.keys().filter((key) => !keep.has(key)));
  }

  /**
   * The owner opened a chat of `agent` and saw `said`, Orca's preview of the bot's latest reply, as the
   * chat's latest-reply line (it is in no bubble yet). When the watch places that reply later, it is
   * not new to them, as long as the chat's activity time `at` is still the one they saw.
   */
  noteShownSaid(agent: string, channelKey: string, said: string | undefined, at: number | undefined): void {
    if (!this.watches.has(agent) || !isValidChannelKey(channelKey)) return;
    if (said && typeof at === "number" && Number.isFinite(at)) this.shownSaid.set(channelKey, { said, at });
    else this.shownSaid.delete(channelKey);
  }

  /** Stops the watch for good; what it kept of the chats stays on disk for the next start. */
  dispose(): void {
    this.disposed = true;
    this.watches.clear();
    this.shownSaid.clear();
    if (this.watchTimer !== null) this.clearTimer(this.watchTimer);
    this.watchTimer = null;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.watchQueue.then(job, job);
    this.watchQueue = run.catch(() => {});
    return run;
  }

  private armWatchTimer(): void {
    if (this.watchTimer !== null) this.clearTimer(this.watchTimer);
    this.watchTimer = null;
    if (this.disposed || this.watches.size === 0) return;
    let next = Number.POSITIVE_INFINITY;
    for (const w of this.watches.values()) next = Math.min(next, w.nextAt);
    this.watchTimer = this.setTimer(() => {
      this.watchTimer = null;
      void this.runWatches().catch(() => false).finally(() => this.armWatchTimer());
    }, Math.max(0, next - this.watchNow()));
  }

  private async checkDue(): Promise<boolean> {
    if (!this.orca || this.disposed) return false;
    const now = this.watchNow();
    const due = [...this.watches].filter(([, w]) => w.nextAt <= now);
    if (!due.length) return false;
    const beforeSig = chatUnreadSignature(this.summary());
    for (const [agent, w] of due) {
      if (this.disposed) return false;
      let outcome: CheckOutcome;
      try {
        outcome = await this.lookAt(agent, { since: w.since });
      } catch {
        outcome = "failed";
      }
      if (this.disposed) return false;
      if (this.watches.get(agent) !== w) continue; // answered again meanwhile: that schedule stands
      const at = this.watchNow();
      if (outcome === "gone") {
        this.endWatch(agent);
        continue;
      }
      if (at >= w.until) {
        // The window is over. A failed last check is tried again a few times (gaps doubling), so a
        // report that came while Orca was unreachable is not lost; otherwise the watch ends.
        if (outcome === "ok" || w.lateRetries >= ANSWER_WATCH_LATE_RETRIES) {
          this.endWatch(agent);
          continue;
        }
        w.nextAt = at + this.watchIntervalsMs[Math.min(w.lateRetries, this.watchIntervalsMs.length - 1)]!;
        w.lateRetries += 1;
        continue;
      }
      // Within the window a failed check waits the same widening gap as one that worked.
      w.step += 1;
      const gap = this.watchIntervalsMs[Math.min(w.step, this.watchIntervalsMs.length - 1)]!;
      w.nextAt = Math.min(at + gap, w.until);
    }
    this.armWatchTimer();
    const changed = chatUnreadSignature(this.summary()) !== beforeSig;
    if (changed) this.onChanged?.("sync");
    return changed;
  }

  private endWatch(agent: string): void {
    this.watches.delete(agent);
    const keys = this.ownerOrcaChannels(agent);
    this.looks.delete(keys);
    for (const key of keys) this.shownSaid.delete(key);
  }

  /** Orca channels of `agent` where the owner spoke from SWIPEDECK: only there does a reply count as new. */
  private ownerOrcaChannels(agent: string): Set<string> {
    const keys = new Set<string>();
    for (const row of this.log.forAgent(agent)) {
      if (row.source === "orca" && row.role === "owner" && row.transport === "agent") keys.add(row.channel);
    }
    return keys;
  }

  /**
   * One check of a watched bot (or, with `baseline`, the look just before a card answer, which places
   * nothing). Only the chats where the owner spoke from SWIPEDECK are looked at (with none, no CLI call
   * at all), and a chat's journal is read only when Orca's preview of it changed or the chat works.
   * Replies sync can place under an owner message go there (as when the chat is opened). Of the bot's
   * other new replies, those that answer Orca mail (a card answer reaches the bot as mail) go into
   * bubbles of their own; what a reply answers is decided in one place, `newReplies`, and a reply whose
   * prompt cannot be told (a request typed in Orca's own screen looks the same once it left the page)
   * is left alone.
   */
  private async lookAt(agent: string, opts: { baseline?: { late: boolean }; since: number }): Promise<CheckOutcome> {
    const orca = this.orca!;
    const stopped = () => this.disposed || opts.baseline?.late === true;
    if (stopped()) return "ok";
    const channels = this.ownerOrcaChannels(agent);
    if (!channels.size) return "ok";
    let routes: Destination[];
    try {
      routes = await orca.list(agent);
    } catch {
      return "failed";
    }
    if (!routes.length) return "gone";
    let outcome: CheckOutcome = "ok";
    for (const route of routes) {
      if (stopped()) return outcome;
      const key = route.channel.key;
      if (!route.chatId || !channels.has(key)) continue;
      const preview = previewOf(route);
      const prev = this.looks.get(key);
      if (prev && prev.settled && prev.preview === preview) continue;
      const read = await orca.readChat(route.chatId, AGENT_READ_LIMIT);
      if (stopped()) return outcome;
      if (!read) {
        outcome = "failed";
        continue;
      }
      const owners = this.log.forChannel(key).filter((r) => r.role === "owner" && r.transport === "agent");
      const ownerTexts = new Set(owners.map((r) => normChatText(r.wireText ?? r.text)).filter(Boolean));
      const { look, replies } = newReplies(read, prev ?? null, { ownerTexts, lastAsked: route.recent?.asked });
      const said = route.recent?.said ?? "";
      const settled = read.state !== "working" && (!said || (read.entries ?? []).some((e) =>
        e.kind === "message" && e.role === "assistant" && typeof e.text === "string" && saidPreviews(e.text, said)));
      if (!opts.baseline) {
        let owned = new Set<number>();
        try {
          ({ owned } = await orca.sync(agent, route, this.log, { journal: read, unseenSaid: said || undefined, saidAt: route.recent?.at }));
        } catch {
          outcome = "failed";
          continue;
        }
        if (stopped()) return outcome;
        let report = replies.filter((r) => r.replyTo === "mail" && !owned.has(r.at));
        if (!prev) report = this.notPlacedSince(key, report, route, opts.since);
        if (report.length) this.placeReports(agent, route, report);
      }
      this.looks.set(key, { ...look, preview, settled });
    }
    return outcome;
  }

  /**
   * With no earlier look at the chat (the look before the answer failed or came too late, or what was
   * kept was lost), only Orca's activity time tells the report from what came before: nothing counts
   * unless the chat was active after the answer, and replies already placed since then (the same words
   * once each) are not placed again.
   */
  private notPlacedSince(channelKey: string, replies: readonly NewReply[], route: Destination, since: number): NewReply[] {
    const at = route.recent?.at;
    if (typeof at !== "number" || !(at > since)) return [];
    const placed = new Map<string, number>();
    for (const row of this.log.forChannel(channelKey)) {
      if (row.role !== "agent" || row.at < since) continue;
      const text = normChatText(row.wireText ?? row.text);
      placed.set(text, (placed.get(text) ?? 0) + 1);
    }
    return replies.filter((r) => {
      const n = placed.get(r.text) ?? 0;
      if (n > 0) placed.set(r.text, n - 1);
      return n === 0;
    });
  }

  /**
   * Places the bot's reports; one the owner already saw in the chat's latest-reply line (the same words,
   * with no activity in the chat since) is not new.
   */
  private placeReports(agent: string, route: Destination, replies: readonly NewReply[]): void {
    const key = route.channel.key;
    const wasUnread = isChannelUnread(this.summary(), key);
    const rows = this.orca!.placeReport(agent, route, this.log, replies.map((r) => r.text));
    const shown = this.shownSaid.get(key);
    this.shownSaid.delete(key);
    const only = rows.length === 1 ? rows[0]! : null;
    const seen = !!shown && route.recent?.at === shown.at && saidPreviews(only?.wireText ?? only?.text ?? "", shown.said);
    if (only && seen && !wasUnread) {
      const targetSeq = this.log.isCorrupt() ? undefined : (only.seq ?? this.log.currentSeq());
      this.readStore.markRead(key, only.at, targetSeq);
    }
  }

  summary(): ChatUnreadSummary {
    const rows = this.log.all();
    const summary = computeChatUnread(rows, this.readStore.snapshot(), this.readStore.seqSnapshot());
    if (!this.log.isCorrupt()) {
      summary.serverSeq = this.log.currentSeq();
    }
    for (const row of rows) {
      const entry = summary.byChannel[row.channel];
      if (!entry || row.role !== "agent" || row.at !== entry.latestAt) continue;
      // Lock-screen text: code and images become placeholders, invisible characters go.
      const excerpt = clipNotifyText(notifyPlainText(row.text));
      if (excerpt) entry.excerpt = excerpt;
      else delete entry.excerpt;
    }
    return summary;
  }

  /** Change detector: counts and times only, so the excerpt formatting is skipped. */
  signature(): string {
    return chatUnreadSignature(computeChatUnread(this.log.all(), this.readStore.snapshot(), this.readStore.seqSnapshot()));
  }

  /**
   * Lightweight background sync: checks ONLY Orca channels that currently hold an owner row
   * with `status === "accepted"`. Idle channels trigger zero CLI calls, and one that has waited for
   * over an hour is only checked when it is due (`OLD_PENDING_AFTER_MS`) or Orca reports news in it.
   * Concurrent calls share one in-flight promise and respect a short cooldown window.
   */
  async syncPendingOrca(opts: { force?: boolean } = {}): Promise<boolean> {
    if (!this.orca) return false;
    const pending = this.pendingAcceptedOrcaChannels();
    for (const key of [...this.pendingChecks.keys()]) if (!pending.has(key)) this.pendingChecks.delete(key);
    if (pending.size === 0) return false;
    if (this.inFlight) return this.inFlight;
    const currentNow = this.now();
    const pendingByAgent = new Map<string, Set<string>>();
    for (const [key, { agent, sentAt }] of pending) {
      if (!opts.force && !this.pendingCheckDue(key, currentNow - sentAt, currentNow)) continue;
      const set = pendingByAgent.get(agent);
      if (set) set.add(key);
      else pendingByAgent.set(agent, new Set([key]));
    }
    if (pendingByAgent.size === 0) return false;
    if (!opts.force && this.syncCooldownMs > 0 && currentNow - this.lastSyncAt < this.syncCooldownMs) {
      return false;
    }

    const run = async (): Promise<boolean> => {
      const beforeSig = chatUnreadSignature(this.summary());
      try {
        for (const [agent, channelKeys] of pendingByAgent) {
          let routes;
          try {
            routes = await this.orca!.list(agent);
          } catch {
            for (const key of channelKeys) this.notePendingCheck(key, true);
            continue;
          }
          const unlisted = new Set(channelKeys);
          for (const route of routes) {
            const key = route.channel.key;
            if (!channelKeys.has(key) || !route.chatId) continue;
            unlisted.delete(key);
            // Taken before the journal is read: news that comes meanwhile is still news the next time.
            const mark = this.orca!.adapter.chatMark(route.chatId);
            let failed = false;
            try {
              failed = (await this.orca!.sync(agent, route, this.log)).read === null;
            } catch {
              /* Best-effort sync: unread check never fails on transient CLI error. */
              failed = true;
            }
            this.notePendingCheck(key, failed, { chatId: route.chatId, mark });
          }
          // A closed chat has nothing to read; it may be opened again.
          for (const key of unlisted) this.notePendingCheck(key, false);
        }
      } finally {
        this.lastSyncAt = this.now();
      }
      const afterSig = chatUnreadSignature(this.summary());
      const changed = afterSig !== beforeSig;
      if (changed) this.onChanged?.("sync");
      return changed;
    };

    const promise = run().finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  async getUnread(opts: { sync?: boolean } = {}): Promise<ChatUnreadSummary> {
    if (opts.sync !== false) {
      await this.syncPendingOrca().catch(() => false);
    }
    return this.summary();
  }

  markRead(raw: unknown): ChatReadResponse {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new DispatchError("bad_body", "expected a JSON object", 400);
    }
    const body = raw as Record<string, unknown>;
    if (!isValidChannelKey(body.channelKey)) {
      throw new DispatchError("bad_channel", "invalid channelKey", 400);
    }
    const channelKey = body.channelKey;
    const nowTs = this.now();
    const channelRows = this.log.forChannel(channelKey);
    const channelLatestAt = latestMessageAt(channelRows);
    let targetAt: number;
    let targetSeq: number | undefined;
    if (body.readAt !== undefined) {
      if (
        typeof body.readAt !== "number" ||
        !Number.isFinite(body.readAt) ||
        body.readAt < 0 ||
        body.readAt > nowTs + MAX_FUTURE_READ_AT_SKEW_MS
      ) {
        throw new DispatchError("bad_read_at", "invalid readAt timestamp", 400);
      }
      targetAt = Math.floor(body.readAt);
      if (!this.log.isCorrupt()) {
        if (targetAt >= channelLatestAt) {
          targetSeq = this.log.currentSeq();
        } else {
          // Explicit past watermark: cover only agent rows at or before targetAt so concurrently
          // arrived newer replies stay unread (and leave readSeq unset if an unread legacy row remains).
          let hasUnreadLegacy = false;
          let maxSeq = 0;
          for (const r of channelRows) {
            if (r.role !== "agent") continue;
            if (arrivedAt(r) <= targetAt) {
              if (typeof r.seq === "number" && r.seq > maxSeq) maxSeq = r.seq;
            } else if (typeof r.seq !== "number" || r.seq < 1) {
              hasUnreadLegacy = true;
            }
          }
          if (!hasUnreadLegacy) targetSeq = maxSeq;
        }
      }
    } else {
      targetAt = Math.max(nowTs, channelLatestAt);
      if (!this.log.isCorrupt()) targetSeq = this.log.currentSeq();
    }
    const beforeSig = chatUnreadSignature(this.summary());
    const saved = this.readStore.markRead(channelKey, targetAt, targetSeq);
    const unread = this.summary();
    if (saved.changed || chatUnreadSignature(unread) !== beforeSig) {
      this.onChanged?.("read");
    }
    return { ok: true, channelKey, readAt: saved.readAt, unread };
  }

  /** Marks a channel read when viewed via POST /api/agent/thread (only writes when currently unread). */
  markChannelViewed(channelKey: string, messages: readonly Pick<ChatUnreadRow, "at">[]): boolean {
    if (!isValidChannelKey(channelKey)) return false;
    if (!isChannelUnread(this.summary(), channelKey)) return false;
    const targetAt = Math.max(this.now(), latestMessageAt(messages), latestMessageAt(this.log.forChannel(channelKey)));
    const targetSeq = this.log.isCorrupt() ? undefined : this.log.currentSeq();
    const saved = this.readStore.markRead(channelKey, targetAt, targetSeq);
    if (saved.changed) this.onChanged?.("read");
    return saved.changed;
  }

  /** Whether a chat whose newest waiting message is `age` old is checked now. */
  private pendingCheckDue(key: string, age: number, now: number): boolean {
    if (age <= AWAITING_REPLY_MS) return true;
    const last = this.pendingChecks.get(key);
    if (!last) return true;
    const mark = last.chatId === undefined ? undefined : this.orca!.adapter.chatMark(last.chatId);
    if (mark !== undefined && mark !== last.mark) return true;
    if (last.fails > 0 && last.fails <= PENDING_QUICK_RETRIES) return true;
    const gap = age <= OLD_PENDING_AFTER_MS || last.fails ? LATE_PENDING_INTERVAL_MS : OLD_PENDING_INTERVAL_MS;
    return now - last.at >= gap;
  }

  private notePendingCheck(key: string, failed: boolean, seen: Pick<PendingCheck, "chatId" | "mark"> = {}): void {
    const last = this.pendingChecks.get(key);
    this.pendingChecks.set(key, { ...last, ...seen, at: this.now(), fails: failed ? (last?.fails ?? 0) + 1 : 0 });
  }

  /** Channels with an owner message still waiting for its reply, with the send time of the newest one. */
  private pendingAcceptedOrcaChannels(): Map<string, { agent: string; sentAt: number }> {
    const byChannel = new Map<string, { agent: string; sentAt: number }>();
    for (const row of this.log.all()) {
      if (row.source !== "orca" || row.role !== "owner" || row.status !== "accepted") continue;
      byChannel.set(row.channel, { agent: row.agent, sentAt: Math.max(row.at, byChannel.get(row.channel)?.sentAt ?? 0) });
    }
    return byChannel;
  }
}
