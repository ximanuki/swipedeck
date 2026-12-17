// Server-side chat unread management:
// - Atomic 0600 persistence of per-channel last-read watermarks (<dataDir>/chat-read-state.json)
// - Strict schema validation, size cap, symlink refusal, and corrupt-JSON safe fallback
// - Lightweight background Orca sync ONLY for channels with `status === "accepted"` owner rows
//   (deduped in-flight + short cooldown cache; zero wasted CLI calls on idle channels)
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
import type { OrcaChats } from "./agent-channels";
import { DispatchError } from "./card-core";
import type { ChatLog } from "./chat-log";
import { writeFileAtomic } from "./inbox";
import { checkStatePath } from "./security";
import { notifyPlainText } from "./summary";

export const DEFAULT_UNREAD_SYNC_COOLDOWN_MS = 2_500;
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

  constructor(opts: ChatUnreadServiceOptions) {
    this.log = opts.log;
    this.readStore = opts.readStore;
    this.orca = opts.orca;
    this.onChanged = opts.onChanged;
    this.syncCooldownMs = Math.max(0, opts.syncCooldownMs ?? DEFAULT_UNREAD_SYNC_COOLDOWN_MS);
    this.now = opts.now ?? Date.now;
  }

  summary(): ChatUnreadSummary {
    const rows = this.log.all();
    const summary = computeChatUnread(rows, this.readStore.snapshot());
    for (const row of rows) {
      const entry = summary.byChannel[row.channel];
      if (!entry || row.role !== "agent" || row.at !== entry.latestAt) continue;
      // Lock-screen text (#411): code and images become placeholders, invisible characters go.
      const excerpt = clipNotifyText(notifyPlainText(row.text));
      if (excerpt) entry.excerpt = excerpt;
      else delete entry.excerpt;
    }
    return summary;
  }

  /** Change detector: counts and times only, so the excerpt formatting is skipped. */
  signature(): string {
    return chatUnreadSignature(computeChatUnread(this.log.all(), this.readStore.snapshot()));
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
