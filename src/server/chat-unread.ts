// Server-side chat unread management:
// - Atomic 0600 persistence of per-channel last-read watermarks (<dataDir>/chat-read-state.json)
// - Strict schema validation, size cap, symlink refusal, and corrupt-JSON safe fallback
// - Lightweight background Orca sync ONLY for channels with `status === "accepted"` owner rows
//   (deduped in-flight + short cooldown cache; zero wasted CLI calls on idle channels)
// - A short watch after a card answer (answer / comment / 分からん / multi-select), on its own timer:
//   the bot's report comes after Orca mail, with no owner message left waiting, so the sync above
//   never looks for it, and it may belong to no owner message sync can match at all
// - Request handlers for GET /api/agent/unread and POST /api/agent/read

import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import {
  CHAT_READ_STATE_MAX_BYTES,
  CHAT_READ_STATE_MAX_ENTRIES,
  CHAT_READ_STATE_VERSION,
  chatUnreadSignature,
  computeChatUnread,
  isChannelUnread,
  isValidChannelKey,
  latestMessageAt,
  type ChatReadResponse,
  type ChatUnreadRow,
  type ChatUnreadSummary,
} from "../shared/chat-unread";
import { clipNotifyText } from "../shared/notify";
import { isValidBotName } from "../shared/bot-name";
import { saidPreviews } from "../shared/agent-chat";
import {
  AGENT_READ_LIMIT,
  journalKeys,
  journalMessages,
  newEntriesFrom,
  normChatText,
  type Destination,
  type JournalMessage,
  type OrcaChats,
} from "./agent-channels";
import { DispatchError } from "./card-core";
import type { ChatLog } from "./chat-log";
import { writeFileAtomic } from "./inbox";
import { checkStatePath } from "./security";
import { stripMarkdownToPlainText } from "./summary";

export const DEFAULT_UNREAD_SYNC_COOLDOWN_MS = 2_500;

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
 * in 30 minutes. Each check is one `orca bot chats` (and `orca bot list` when its 8 s cache has run
 * out: at most 36 calls a watch); the journal (`orca agent read`) is read only when Orca's preview of
 * a watched chat changed. An open deck's fingerprint poll makes 180 calls in the same 30 minutes.
 */
export const ANSWER_WATCH_INTERVALS_MS: readonly number[] = [10_000, 20_000, 40_000, 80_000, 120_000];
/** Failed checks (Orca unreachable) tried again after the first gap, at most this many past the window. */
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

/** What the watch last saw of one chat: Orca's preview, and the journal's messages when it was read. */
interface ChatLook {
  preview: string;
  keys: string[];
  /** False while the preview names a reply the journal does not hold yet (read again next time). */
  settled: boolean;
}

type CheckOutcome = "ok" | "failed" | "gone";

const defaultSetTimer = (fn: () => void, ms: number): unknown => {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return t;
};
const defaultClearTimer = (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>);
const previewOf = (route: Destination) => `${route.recent?.at ?? ""}\u0000${route.recent?.said ?? ""}`;
const MAX_FUTURE_READ_AT_SKEW_MS = 86_400_000;

function parseReadState(raw: string): Record<string, number> | null {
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
  const clean: Record<string, number> = {};
  for (const [key, val] of entries) {
    if (!isValidChannelKey(key)) return null;
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return null;
    clean[key] = Math.floor(val);
  }
  return pruneReadMap(clean);
}

function pruneReadMap(map: Record<string, number>): Record<string, number> {
  const keys = Object.keys(map);
  if (keys.length <= CHAT_READ_STATE_MAX_ENTRIES) return map;
  keys.sort((a, b) => (map[b]! - map[a]!) || a.localeCompare(b, "en"));
  const next: Record<string, number> = {};
  for (const k of keys.slice(0, CHAT_READ_STATE_MAX_ENTRIES)) next[k] = map[k]!;
  return next;
}

export class ChatReadStore {
  readonly path: string | null;
  private readAt: Record<string, number> = {};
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
      this.readAt = parsed;
    } catch {
      this.writeBlocked = true;
      this.log("[chat-unread] read state path unavailable; keeping state in memory");
    }
  }

  get(channelKey: string): number {
    return this.readAt[channelKey] ?? 0;
  }

  snapshot(): Readonly<Record<string, number>> {
    return { ...this.readAt };
  }

  markRead(channelKey: string, at: number): { changed: boolean; readAt: number } {
    if (!isValidChannelKey(channelKey)) throw new DispatchError("bad_channel", "invalid channelKey", 400);
    const normalized = Math.max(0, Math.floor(at));
    const prev = this.readAt[channelKey];
    const next = prev !== undefined ? Math.max(prev, normalized) : normalized;
    if (prev !== undefined && prev === next) return { changed: false, readAt: prev };
    const updated = pruneReadMap({ ...this.readAt, [channelKey]: next });
    if (this.path && !this.writeBlocked) {
      try {
        writeFileAtomic(this.path, JSON.stringify({ v: CHAT_READ_STATE_VERSION, readAt: updated }) + "\n");
      } catch {
        this.log("[chat-unread] failed to persist read state; keeping state in memory");
      }
    }
    this.readAt = updated;
    return { changed: true, readAt: next };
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
  private readonly watches = new Map<string, AnswerWatch>();
  /** Per watched chat (channel key): what the last check saw. */
  private readonly looks = new Map<string, ChatLook>();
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
   * from what the chat held before. Never fails, and gives up after ANSWER_BASELINE_WAIT_MS (the
   * answer is not held up longer; the watch then falls back to the chat's latest replies).
   */
  async beforeAnswer(agent: string): Promise<void> {
    if (!this.orca || this.disposed || !isValidBotName(agent) || this.watchWindowMs <= 0) return;
    // While the bot is already watched, this is a check like any other: a report to the earlier answer
    // that came since the last check is placed, not taken as the starting point.
    const watch = this.watches.get(agent);
    const look = this.enqueue(() => this.lookAt(agent, watch ? { baselineOnly: false, since: watch.since } : { baselineOnly: true, since: 0 }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ANSWER_BASELINE_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
    });
    await Promise.race([look.then(() => {}, () => {}), cap]);
    if (timer) clearTimeout(timer);
  }

  /** Runs the checks that are due (the watch timer calls this). Resolves once they are done. */
  runWatches(): Promise<boolean> {
    return this.enqueue(() => this.checkDue());
  }

  /** The bots being watched after a card answer (diagnostics and tests). */
  watching(): Array<{ agent: string; until: number; nextAt: number }> {
    return [...this.watches].map(([agent, w]) => ({ agent, until: w.until, nextAt: w.nextAt }));
  }

  dispose(): void {
    this.disposed = true;
    this.watches.clear();
    this.looks.clear();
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
      let outcome: CheckOutcome;
      try {
        outcome = await this.lookAt(agent, { baselineOnly: false, since: w.since });
      } catch {
        outcome = "failed";
      }
      if (this.watches.get(agent) !== w) continue; // answered again meanwhile: that schedule stands
      const at = this.watchNow();
      const ended = at >= w.until;
      if (outcome === "gone" || (ended && outcome === "ok") || (ended && w.lateRetries >= ANSWER_WATCH_LATE_RETRIES)) {
        this.endWatch(agent);
        continue;
      }
      if (outcome === "failed") {
        // Orca did not answer: try again soon rather than wait the full gap (or end on a failure).
        if (ended) w.lateRetries += 1;
        w.nextAt = at + this.watchIntervalsMs[0]!;
        continue;
      }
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
    for (const key of this.ownerOrcaChannels(agent)) this.looks.delete(key);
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
   * One check of a watched bot. Only the chats where the owner spoke from SWIPEDECK are looked at (with
   * none, no CLI call at all), and a chat's journal is read only when Orca's preview of it changed.
   * Replies sync can place under an owner message go there (as when the chat is opened). The bot's
   * other new replies since the last look, except replies to a prompt typed in Orca itself, go into a
   * bubble of their own: the owner's message may have left the journal page (tool runs count toward its
   * 100 entries), or someone asked the bot from Orca's screen since.
   */
  private async lookAt(agent: string, opts: { baselineOnly: boolean; since: number }): Promise<CheckOutcome> {
    const orca = this.orca!;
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
      const key = route.channel.key;
      if (!route.chatId || !channels.has(key)) continue;
      const preview = previewOf(route);
      const prev = this.looks.get(key);
      if (prev && prev.settled && prev.preview === preview) continue;
      const read = await orca.readChat(route.chatId, AGENT_READ_LIMIT);
      if (!read) {
        outcome = "failed";
        continue;
      }
      const owners = this.log.forChannel(key).filter((r) => r.role === "owner" && r.transport === "agent");
      const ownerTexts = new Set(owners.map((r) => normChatText(r.wireText ?? r.text)).filter(Boolean));
      const messages = journalMessages(read, ownerTexts);
      const keys = journalKeys(read);
      const said = route.recent?.said ?? "";
      const settled = !said || messages.some((m) => m.role === "assistant" && saidPreviews(m.text, said));
      if (!opts.baselineOnly) {
        let owned = new Set<number>();
        try {
          ({ owned } = await orca.sync(agent, route, this.log, { journal: read, unseenSaid: said || undefined, saidAt: route.recent?.at }));
        } catch {
          outcome = "failed";
          continue;
        }
        const from = prev ? newEntriesFrom(prev.keys, keys) : 0;
        const fresh = prev ? messages.filter((m) => m.at >= from) : this.latestReplies(messages, route, opts.since);
        const shown = new Set(this.log.forChannel(key).map((r) => normChatText(r.wireText ?? r.text)));
        const report = fresh.filter((m) =>
          m.role === "assistant" && m.after !== "prompt" && !owned.has(m.at) && (prev || !shown.has(m.text)));
        if (report.length) orca.placeReport(agent, route, this.log, report.map((m) => m.text));
      }
      this.looks.set(key, { preview, keys, settled });
    }
    return outcome;
  }

  /**
   * With no earlier look at the chat (a watch picked up after a restart, or the look before the answer
   * failed), the report can only be told by time: the bot's last replies, after the last message it
   * was told, when Orca says the chat was active after the answer.
   */
  private latestReplies(messages: readonly JournalMessage[], route: Destination, since: number): JournalMessage[] {
    const at = route.recent?.at;
    if (typeof at !== "number" || !(at > since)) return [];
    let start = messages.length;
    while (start > 0 && messages[start - 1]!.role === "assistant") start--;
    return messages.slice(start);
  }

  summary(): ChatUnreadSummary {
    const rows = this.log.all();
    const summary = computeChatUnread(rows, this.readStore.snapshot());
    for (const row of rows) {
      const entry = summary.byChannel[row.channel];
      if (!entry || row.role !== "agent" || row.at !== entry.latestAt) continue;
      const excerpt = clipNotifyText(stripMarkdownToPlainText(row.text));
      if (excerpt) entry.excerpt = excerpt;
      else delete entry.excerpt;
    }
    return summary;
  }

  signature(): string {
    return chatUnreadSignature(this.summary());
  }

  /**
   * Lightweight background sync: checks ONLY Orca channels that currently hold an owner row
   * with `status === "accepted"`. Idle channels trigger zero CLI calls.
   * Concurrent calls share one in-flight promise and respect a short cooldown window.
   */
  async syncPendingOrca(opts: { force?: boolean } = {}): Promise<boolean> {
    if (!this.orca) return false;
    const pendingByAgent = this.pendingAcceptedOrcaChannels();
    if (pendingByAgent.size === 0) return false;
    if (this.inFlight) return this.inFlight;
    const currentNow = this.now();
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
            continue;
          }
          for (const route of routes) {
            if (!channelKeys.has(route.channel.key) || !route.chatId) continue;
            try {
              await this.orca!.sync(agent, route, this.log);
            } catch {
              /* Best-effort sync: unread check never fails on transient CLI error. */
            }
          }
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
    let targetAt: number;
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
    } else {
      targetAt = Math.max(nowTs, latestMessageAt(this.log.forChannel(channelKey)));
    }
    const beforeSig = chatUnreadSignature(this.summary());
    const saved = this.readStore.markRead(channelKey, targetAt);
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
    const saved = this.readStore.markRead(channelKey, targetAt);
    if (saved.changed) this.onChanged?.("read");
    return saved.changed;
  }

  private pendingAcceptedOrcaChannels(): Map<string, Set<string>> {
    const byAgent = new Map<string, Set<string>>();
    for (const row of this.log.all()) {
      if (row.source !== "orca" || row.role !== "owner" || row.status !== "accepted") continue;
      let set = byAgent.get(row.agent);
      if (!set) {
        set = new Set<string>();
        byAgent.set(row.agent, set);
      }
      set.add(row.channel);
    }
    return byAgent;
  }
}
