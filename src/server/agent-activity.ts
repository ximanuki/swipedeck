// Per-agent last-activity tracker for SWIPEDECK (Item #421 U5).
// Records agent activity in memory (ask create/read/list/wait/cancel, chat poll/reply) and flushes
// atomically to `<dataDir>/agent-activity.json` (0600, temp file + rename, symlink-refused) at most
// once per 60 seconds (throttled) and on `dispose()`. Corrupt JSON falls back safely without
// breaking server startup.

import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_ACTIVE_WINDOW_MS,
  classifyAgentLiveness,
  type AgentHealthEntry,
  type AgentLiveness,
} from "../shared/agent-liveness";
import { isValidBotName } from "../shared/bot-name";
import { normalizeAgentKey } from "../shared/rail-prefs";
import type { BotStatus } from "../shared/types";
import { writeFileAtomic } from "./inbox";
import { checkStatePath, resolveDataDir } from "./security";

export const AGENT_ACTIVITY_STORE_VERSION = 1 as const;
/** Minimum interval between automatic disk writes (60 seconds). */
export const AGENT_ACTIVITY_FLUSH_INTERVAL_MS = 60_000;
/** Hard cap on tracked agents stored in memory and on disk. */
export const AGENT_ACTIVITY_MAX_ENTRIES = 256;
/** Hard cap on readable/writable agent-activity.json size (256 KiB; fits 256 max-length UTF-8 names). */
export const AGENT_ACTIVITY_MAX_BYTES = 256 * 1024;
/** Maximum allowed forward clock skew before clamping future timestamps back to `now` (60 seconds). */
export const AGENT_ACTIVITY_FUTURE_SKEW_MS = 60_000;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface AgentActivityRecord {
  name: string;
  lastActiveAt: number;
}

export interface AgentActivityOptions {
  /** Store path (`null` = memory-only, `undefined` = `<dataDir>/agent-activity.json`). */
  path?: string | null;
  /** Throttle interval for automatic disk flushes in ms (default 60,000 ms). */
  flushIntervalMs?: number;
  /** Active liveness window in ms (default AGENT_ACTIVE_WINDOW_MS = 15 min). */
  activeWindowMs?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
  /** Safe logger (never logs paths, tokens, or message bodies). */
  log?: (msg: string) => void;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function resolveAgentActivityPath(
  opt: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (opt === null) return null;
  const p = opt ?? join(resolveDataDir(env), "agent-activity.json");
  return checkStatePath(p, "agent activity store");
}

export class AgentActivityTracker {
  readonly path: string | null;
  readonly flushIntervalMs: number;
  readonly activeWindowMs: number;
  /** True when the on-disk file was a symlink or unreadable and could not be replaced; stays memory-only. */
  readOnly = false;

  private records = new Map<string, AgentActivityRecord>();
  private dirty = false;
  private dirtySince: number | null = null;
  private lastFlushAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(opts: AgentActivityOptions = {}) {
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.flushIntervalMs =
      typeof opts.flushIntervalMs === "number" && Number.isFinite(opts.flushIntervalMs) && opts.flushIntervalMs >= 0
        ? Math.floor(opts.flushIntervalMs)
        : AGENT_ACTIVITY_FLUSH_INTERVAL_MS;
    this.activeWindowMs =
      typeof opts.activeWindowMs === "number" && Number.isFinite(opts.activeWindowMs) && opts.activeWindowMs >= 0
        ? Math.floor(opts.activeWindowMs)
        : AGENT_ACTIVE_WINDOW_MS;
    let resolved: string | null = null;
    try {
      resolved = resolveAgentActivityPath(opts.path);
    } catch (e) {
      this.log(`[agent-activity] ${(e as Error).message.slice(0, 120)}; keeping activity in memory`);
      resolved = null;
    }
    this.path = resolved;
    this.load();
  }

  private load(): void {
    if (!this.path || !existsSync(this.path)) return;
    let isSymlinkOrSpecial = false;
    try {
      const st = lstatSync(this.path);
      if (st.isSymbolicLink() || !st.isFile()) {
        isSymlinkOrSpecial = true;
        this.readOnly = true;
        this.log("[agent-activity] store is not a regular file; refusing disk access and staying in memory");
        return;
      }
      if (st.size > AGENT_ACTIVITY_MAX_BYTES) {
        throw new Error(`store exceeds ${AGENT_ACTIVITY_MAX_BYTES} bytes`);
      }
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      if (!isPlainObject(parsed)) throw new Error("root must be a JSON object");
      if (parsed.v !== AGENT_ACTIVITY_STORE_VERSION) throw new Error("unsupported schema version");
      if (!isPlainObject(parsed.agents)) throw new Error("agents must be an object");

      const nowMs = Math.floor(this.now());
      const loaded: Array<[string, AgentActivityRecord]> = [];
      for (const [rawKey, rawVal] of Object.entries(parsed.agents)) {
        if (!isPlainObject(rawVal)) continue;
        const rawName = typeof rawVal.name === "string" ? rawVal.name.trim() : rawKey.trim();
        if (!rawName || !isValidBotName(rawName)) continue;
        const key = normalizeAgentKey(rawName);
        if (!key || FORBIDDEN_KEYS.has(key)) continue;
        const ts = rawVal.lastActiveAt;
        if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) continue;
        const clamped = this.clampTimestamp(ts, nowMs);
        loaded.push([key, { name: rawName, lastActiveAt: clamped }]);
      }
      // Keep the newest entries if a hand-edited file had more than the cap.
      loaded.sort((a, b) => b[1].lastActiveAt - a[1].lastActiveAt);
      for (const [key, rec] of loaded.slice(0, AGENT_ACTIVITY_MAX_ENTRIES)) {
        const existing = this.records.get(key);
        if (!existing || rec.lastActiveAt >= existing.lastActiveAt) {
          this.records.set(key, rec);
        }
      }
    } catch (e) {
      if (isSymlinkOrSpecial) return;
      this.records.clear();
      try {
        // Double-check symlink before renaming aside so we never touch a symlink.
        if (existsSync(this.path) && !lstatSync(this.path).isSymbolicLink()) {
          renameSync(this.path, `${this.path}.unreadable-${Math.floor(this.now())}`);
          this.log(`[agent-activity] store unreadable (${(e as Error).message.slice(0, 100)}); moved aside`);
        } else {
          this.readOnly = true;
          this.log("[agent-activity] store unreadable; staying in memory");
        }
      } catch {
        this.readOnly = true;
        this.log("[agent-activity] store unreadable and could not be moved aside; staying in memory");
      }
    }
  }

  private clampTimestamp(ts: number, nowMs: number): number {
    const floored = Math.floor(ts);
    return floored > nowMs + AGENT_ACTIVITY_FUTURE_SKEW_MS ? Math.floor(nowMs) : floored;
  }

  /**
   * Records activity for `agent` in memory. Disk writes are throttled to at most once per
   * `flushIntervalMs` (default 60s) and flushed on `dispose()`.
   */
  touch(agent: unknown, at?: number): boolean {
    if (this.disposed) return false;
    if (typeof agent !== "string") return false;
    const trimmed = agent.trim();
    if (!trimmed || !isValidBotName(trimmed)) return false;
    const key = normalizeAgentKey(trimmed);
    if (!key || FORBIDDEN_KEYS.has(key)) return false;

    const nowMs = Math.floor(this.now());
    const rawTs = typeof at === "number" && Number.isFinite(at) && at > 0 ? at : nowMs;
    const ts = this.clampTimestamp(rawTs, nowMs);
    const prev = this.records.get(key);
    const prevClamped = prev ? this.clampTimestamp(prev.lastActiveAt, nowMs) : 0;
    const nextAt = prev ? Math.max(prevClamped, ts) : ts;
    this.records.set(key, { name: trimmed, lastActiveAt: nextAt });
    this.evictIfNeeded();

    this.dirty = true;
    if (this.dirtySince === null) this.dirtySince = ts;

    if (this.path && !this.readOnly && !this.disposed) {
      const anchor = this.lastFlushAt > 0 ? this.lastFlushAt : this.dirtySince;
      if (this.flushIntervalMs === 0 || ts - anchor >= this.flushIntervalMs) {
        this.flush(ts);
      } else {
        this.scheduleFlush();
      }
    }
    return true;
  }

  private evictOldest(): boolean {
    let oldestKey: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [k, rec] of this.records) {
      if (rec.lastActiveAt < oldestAt) {
        oldestAt = rec.lastActiveAt;
        oldestKey = k;
      }
    }
    if (oldestKey === null) return false;
    this.records.delete(oldestKey);
    return true;
  }

  private evictIfNeeded(): void {
    while (this.records.size > AGENT_ACTIVITY_MAX_ENTRIES) {
      if (!this.evictOldest()) break;
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null || !this.path || this.readOnly || this.disposed) return;
    const elapsed = this.lastFlushAt > 0
      ? Math.max(0, this.now() - this.lastFlushAt)
      : this.dirtySince !== null
        ? Math.max(0, this.now() - this.dirtySince)
        : 0;
    const delay = Math.max(1, this.flushIntervalMs - elapsed);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, delay);
    (this.flushTimer as { unref?: () => void }).unref?.();
  }

  /** Atomically writes pending activity state to disk (0600, symlink-refused). Returns true if written. */
  flush(at: number = this.now()): boolean {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirty || !this.path || this.readOnly) return false;
    if (existsSync(this.path)) {
      try {
        if (lstatSync(this.path).isSymbolicLink()) {
          this.readOnly = true;
          this.dirty = false;
          this.dirtySince = null;
          this.log("[agent-activity] refused to write over symlink; staying in memory");
          return false;
        }
      } catch {
        /* ignore stat race; writeFileAtomic handles errors */
      }
    }
    const serializeRecords = (): string => {
      const agentsObj: Record<string, AgentActivityRecord> = {};
      const sortedKeys = [...this.records.keys()].sort();
      for (const k of sortedKeys) {
        const rec = this.records.get(k);
        if (rec) agentsObj[k] = { name: rec.name, lastActiveAt: rec.lastActiveAt };
      }
      return JSON.stringify({ v: AGENT_ACTIVITY_STORE_VERSION, agents: agentsObj }, null, 2) + "\n";
    };
    let serialized = serializeRecords();
    while (Buffer.byteLength(serialized, "utf8") > AGENT_ACTIVITY_MAX_BYTES && this.records.size > 0) {
      if (!this.evictOldest()) break;
      serialized = serializeRecords();
    }
    if (Buffer.byteLength(serialized, "utf8") > AGENT_ACTIVITY_MAX_BYTES) {
      this.lastFlushAt = Math.floor(at);
      this.log("[agent-activity] payload exceeds cap; skipping disk write");
      if (!this.disposed) this.scheduleFlush();
      return false;
    }
    try {
      writeFileAtomic(this.path, serialized);
      this.dirty = false;
      this.dirtySince = null;
      this.lastFlushAt = Math.floor(at);
      return true;
    } catch {
      // Preserve 60s throttle on disk errors so repeated touches never spin synchronously.
      this.lastFlushAt = Math.floor(at);
      this.log("[agent-activity] write failed; keeping state in memory");
      if (!this.disposed) this.scheduleFlush();
      return false;
    }
  }

  /** Stops pending throttle timer and flushes any dirty state atomically on shutdown. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush();
  }

  /** True when in-memory activity has unpersisted changes. */
  get hasPendingFlush(): boolean {
    return this.dirty;
  }

  /** Returns the recorded lastActiveAt epoch ms for `agent`, or undefined when unseen. */
  lastActiveAt(agent: string): number | undefined {
    const key = normalizeAgentKey(agent);
    if (!key || FORBIDDEN_KEYS.has(key)) return undefined;
    return this.records.get(key)?.lastActiveAt;
  }

  /** Returns the derived liveness classification for `agent`, or undefined when unseen. */
  liveness(agent: string, at: number = this.now()): AgentLiveness | undefined {
    return classifyAgentLiveness(this.lastActiveAt(agent), at, this.activeWindowMs);
  }

  /**
   * Returns a sorted, path-free, secret-free liveness list for `GET /api/inbox/health`.
   * Optional `fallbacks` supplies timestamps for agents present in persisted asks/channels that
   * have not yet recorded a direct `touch()` since upgrading to U5.
   */
  snapshot(
    at: number = this.now(),
    fallbacks?: ReadonlyArray<{ agent: string; lastActiveAt: number }>,
  ): AgentHealthEntry[] {
    const merged = new Map<string, AgentActivityRecord>();
    if (fallbacks) {
      for (const fb of fallbacks) {
        const trimmed = typeof fb.agent === "string" ? fb.agent.trim() : "";
        if (!trimmed || !isValidBotName(trimmed)) continue;
        const key = normalizeAgentKey(trimmed);
        if (!key || FORBIDDEN_KEYS.has(key)) continue;
        if (typeof fb.lastActiveAt !== "number" || !Number.isFinite(fb.lastActiveAt) || fb.lastActiveAt <= 0) continue;
        const prev = merged.get(key);
        const ts = Math.floor(fb.lastActiveAt);
        if (!prev || ts > prev.lastActiveAt) merged.set(key, { name: trimmed, lastActiveAt: ts });
      }
    }
    // Direct tracker entries take precedence so test clocks / explicit touches are authoritative.
    for (const [key, rec] of this.records) {
      merged.set(key, rec);
    }
    const safeNow = Math.floor(Number.isFinite(at) ? at : Date.now());
    const out: AgentHealthEntry[] = [];
    for (const rec of merged.values()) {
      const liveness = classifyAgentLiveness(rec.lastActiveAt, safeNow, this.activeWindowMs);
      if (!liveness) continue;
      out.push({
        agent: rec.name,
        lastActiveAt: rec.lastActiveAt,
        liveness,
        idleForMs: Math.max(0, safeNow - rec.lastActiveAt),
      });
    }
    out.sort((a, b) => {
      if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
      return a.agent.localeCompare(b.agent);
    });
    return out;
  }

  /**
   * Attaches optional `lastActiveAt` and `liveness` metadata onto `BotStatus[]` for `/api/queue`
   * and `/api/bots` without inventing new bots or removing existing fields.
   */
  enrichBots(
    bots: readonly BotStatus[],
    fallbacks?: ReadonlyMap<string, number>,
    at: number = this.now(),
  ): BotStatus[] {
    const safeNow = Math.floor(Number.isFinite(at) ? at : Date.now());
    return bots.map((bot) => {
      const key = normalizeAgentKey(bot.name);
      const tracked = key && !FORBIDDEN_KEYS.has(key) ? this.records.get(key)?.lastActiveAt : undefined;
      const fallback = tracked === undefined && key ? fallbacks?.get(key) : undefined;
      const existing = typeof bot.lastActiveAt === "number" && Number.isFinite(bot.lastActiveAt) && bot.lastActiveAt > 0
        ? Math.floor(bot.lastActiveAt)
        : undefined;
      let resolved: number | undefined;
      if (tracked !== undefined) resolved = existing !== undefined ? Math.max(tracked, existing) : tracked;
      else if (fallback !== undefined && Number.isFinite(fallback) && fallback > 0) {
        resolved = existing !== undefined ? Math.max(Math.floor(fallback), existing) : Math.floor(fallback);
      } else {
        resolved = existing;
      }
      if (resolved === undefined) return { ...bot };
      const liveness = classifyAgentLiveness(resolved, safeNow, this.activeWindowMs);
      return {
        ...bot,
        lastActiveAt: resolved,
        ...(liveness ? { liveness } : {}),
      };
    });
  }
}
