// Server-side persistence for owner notification settings (U3 #421):
//   <dataDir>/notify-settings.json (dir 0700, file 0600, atomic temp + rename).
//
// Security & resilience invariants:
//   - Symlinks at the store path are refused on both load and save (never followed or overwritten).
//   - Corrupt JSON or oversized files fall back safely to defaults (showPreview: false, batchThreshold: 1,
//     batchMaxWaitMin: 30, mutedAgents: []); unreadable regular files are moved aside.
//   - No secrets live in this file; defaults are always safe (no lock-screen preview).

import { lstatSync, renameSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cloneNotifySettings,
  defaultNotifySettings,
  normalizeNotifyAgentKey,
  NOTIFY_MUTED_AGENTS_MAX,
  NOTIFY_SETTINGS_MAX_BYTES,
  NOTIFY_SETTINGS_VERSION,
  sanitizeNotifySettings,
  validateNotifySettingsInput,
  type NotifySettings,
} from "../../shared/notify";
import { DispatchError } from "../card-core";
import { writeFileAtomic } from "../inbox";
import { checkStatePath, resolveDataDir } from "../security";

export const NOTIFY_SETTINGS_FILE = "notify-settings.json";
/** Ignore small sub-second monotonic timestamp leads; shrink on real clock rollbacks (> 1 s). */
const CLOCK_ROLLBACK_TOLERANCE_MS = 1_000;

export function resolveNotifySettingsPath(
  opt: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (opt === null) return null;
  const p = opt ?? (env.SWIPEDECK_NOTIFY_SETTINGS_PATH?.trim() || join(resolveDataDir(env), NOTIFY_SETTINGS_FILE));
  return checkStatePath(p, "notify settings store");
}

export interface NotifySettingsStoreOptions {
  /** Store file path; null = memory only (demo mode / isolated tests). */
  path?: string | null;
  log?: (msg: string) => void;
  now?: () => number;
  /** Lookup for an agent's newest chat reply timestamp so unmuting suppresses replies sent while muted. */
  latestChatAt?: (agentKey: string) => number;
}

function sanitizeUnmutedAt(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeNotifyAgentKey(k);
    if (!key) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) continue;
    entries.push([key, Math.floor(v)]);
  }
  entries.sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], "en"));
  const out: Record<string, number> = {};
  for (const [key, at] of entries.slice(0, NOTIFY_MUTED_AGENTS_MAX)) {
    if (out[key] === undefined) out[key] = at;
  }
  return out;
}

export class NotifySettingsStore {
  readonly path: string | null;
  private settings: NotifySettings = defaultNotifySettings();
  /** Internal watermark per normalized agent key: replies at or before this timestamp arrived while muted. */
  private unmutedAt: Record<string, number> = {};
  /** Pre-rollback unmute watermark per normalized agent key, suppressing future replies sent while muted. */
  private unmutedFutureCap: Record<string, number> = {};
  /** True when the on-disk target was a symlink or an unreadable file that could not be moved aside. */
  readOnly = false;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private readonly latestChatAt?: (agentKey: string) => number;

  constructor(opts: NotifySettingsStoreOptions = {}) {
    this.path = resolveNotifySettingsPath(opts.path);
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? (() => Date.now());
    this.latestChatAt = opts.latestChatAt;
    this.load();
  }

  private load(): void {
    if (!this.path) return;
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(this.path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return;
      this.settings = defaultNotifySettings();
      this.readOnly = true;
      this.log(`[notify-settings] could not inspect store (${(e as Error).message.slice(0, 120)}); staying read-only`);
      return;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      // Never follow, move, or overwrite symlinks (including dangling symlinks) or non-regular files.
      this.settings = defaultNotifySettings();
      this.readOnly = true;
      this.log(
        st.isSymbolicLink()
          ? "[notify-settings] store is a symlink; refusing to follow or overwrite (using defaults)"
          : "[notify-settings] store is not a regular file; refusing to move or overwrite (using defaults)",
      );
      return;
    }
    try {
      if (st.size > NOTIFY_SETTINGS_MAX_BYTES) {
        throw new Error(`notify settings file exceeds ${NOTIFY_SETTINGS_MAX_BYTES} bytes`);
      }
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      const clean = sanitizeNotifySettings(parsed);
      if (!clean.ok) throw new Error(clean.reason);
      this.settings = clean.settings;
      this.unmutedAt = sanitizeUnmutedAt((parsed as Record<string, unknown>).unmutedAt);
      this.unmutedFutureCap = sanitizeUnmutedAt((parsed as Record<string, unknown>).unmutedFutureCap);
      this.clampFutureUnmutedAt();
    } catch (e) {
      this.settings = defaultNotifySettings();
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`);
        this.log(`[notify-settings] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
      } catch {
        this.readOnly = true;
        this.log("[notify-settings] store unreadable and could not be moved aside; staying in memory");
      }
    }
  }

  get(): NotifySettings {
    return cloneNotifySettings(this.settings);
  }

  /** Replies at or before this timestamp arrived while `agent` was muted (0 when never unmuted). */
  unmutedAtFor(agent: string, now = this.now()): number {
    const key = normalizeNotifyAgentKey(agent);
    if (!key) return 0;
    const stored = this.unmutedAt[key] ?? 0;
    if (stored > 0 && stored > now + CLOCK_ROLLBACK_TOLERANCE_MS) {
      this.clampFutureUnmutedAt(key, now);
      return this.unmutedAt[key] ?? 0;
    }
    return stored;
  }

  /** True when `agent` has any active unmute watermark (normal or pre-rollback future cap). */
  hasUnmuteWatermark(agent: string, now = this.now()): boolean {
    const key = normalizeNotifyAgentKey(agent);
    if (!key) return false;
    if (this.unmutedAtFor(agent, now) > 0) return true;
    return (this.unmutedFutureCap[key] ?? 0) > now;
  }

  /** Returns true when a reply at `messageAt` arrived while `agent` was muted (including pre-rollback future replies). */
  isSuppressedByUnmute(agent: string, messageAt: number, now = this.now()): boolean {
    const key = normalizeNotifyAgentKey(agent);
    if (!key) return false;
    const floor = this.unmutedAtFor(agent, now);
    if (floor > 0 && messageAt <= floor) return true;
    const futureCap = this.unmutedFutureCap[key] ?? 0;
    if (futureCap > now && messageAt > now && messageAt <= futureCap) return true;
    return false;
  }

  private buildPayload(
    settings: NotifySettings,
    unmutedAt: Record<string, number>,
    unmutedFutureCap: Record<string, number>,
  ): Record<string, unknown> {
    return {
      ...settings,
      ...(Object.keys(unmutedAt).length ? { unmutedAt } : {}),
      ...(Object.keys(unmutedFutureCap).length ? { unmutedFutureCap } : {}),
    };
  }

  /** Shrinks future-dated `unmutedAt` watermarks after a clock rollback, preserving pre-rollback caps best-effort. */
  private clampFutureUnmutedAt(onlyKey?: string, now = this.now()): void {
    const clampedNow = Math.max(0, Math.floor(now));
    let changed = false;
    const copy: Record<string, number> = { ...this.unmutedAt };
    const capCopy: Record<string, number> = { ...this.unmutedFutureCap };
    const keys = onlyKey !== undefined ? [onlyKey] : Object.keys(copy);
    for (const k of keys) {
      const v = copy[k];
      if (v !== undefined && v > clampedNow + CLOCK_ROLLBACK_TOLERANCE_MS) {
        capCopy[k] = Math.max(capCopy[k] ?? 0, v);
        if (clampedNow > 0) copy[k] = clampedNow;
        else delete copy[k];
        changed = true;
      }
    }
    if (!changed) return;
    this.unmutedAt = sanitizeUnmutedAt(copy);
    this.unmutedFutureCap = sanitizeUnmutedAt(capCopy);
    if (!this.path || this.readOnly) return;
    const serialized = JSON.stringify(this.buildPayload(this.settings, this.unmutedAt, this.unmutedFutureCap), null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > NOTIFY_SETTINGS_MAX_BYTES) return;
    try {
      this.persist(serialized);
    } catch {
      // Best-effort: never fail read paths like /api/summary if disk write fails.
    }
  }

  private nextTimestamp(): number {
    return Math.max(this.now(), this.settings.updatedAt + 1);
  }

  /** Validates and applies a full or partial settings update, persisting atomically with 0600. */
  update(raw: unknown): NotifySettings {
    const validated = validateNotifySettingsInput(raw);
    if (!validated.ok) {
      throw new DispatchError("bad_notify_settings", validated.error, 400);
    }
    const patch = validated.patch;
    const nextMutedList = patch.mutedAgents !== undefined ? patch.mutedAgents.slice() : this.settings.mutedAgents.slice();
    const next: NotifySettings = {
      v: NOTIFY_SETTINGS_VERSION,
      showPreview: patch.showPreview !== undefined ? patch.showPreview : this.settings.showPreview,
      batchThreshold: patch.batchThreshold !== undefined ? patch.batchThreshold : this.settings.batchThreshold,
      batchMaxWaitMin: patch.batchMaxWaitMin !== undefined ? patch.batchMaxWaitMin : this.settings.batchMaxWaitMin,
      mutedAgents: nextMutedList,
      updatedAt: this.nextTimestamp(),
    };
    let nextUnmutedAt = this.unmutedAt;
    let nextFutureCap = this.unmutedFutureCap;
    if (patch.mutedAgents !== undefined) {
      const nextMutedKeys = new Set(nextMutedList.map(normalizeNotifyAgentKey));
      let changed = false;
      let capChanged = false;
      const copy: Record<string, number> = { ...this.unmutedAt };
      const capCopy: Record<string, number> = { ...this.unmutedFutureCap };
      for (const prevAgent of this.settings.mutedAgents) {
        const key = normalizeNotifyAgentKey(prevAgent);
        if (!key || nextMutedKeys.has(key)) continue;
        const floor = Math.max(this.now(), this.latestChatAt?.(key) ?? 0);
        if (floor > (copy[key] ?? 0)) {
          copy[key] = floor;
          changed = true;
        }
        if (capCopy[key] !== undefined) {
          delete capCopy[key];
          capChanged = true;
        }
      }
      if (changed) nextUnmutedAt = sanitizeUnmutedAt(copy);
      if (capChanged) nextFutureCap = sanitizeUnmutedAt(capCopy);
    }
    const serialized = JSON.stringify(this.buildPayload(next, nextUnmutedAt, nextFutureCap), null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > NOTIFY_SETTINGS_MAX_BYTES) {
      throw new DispatchError("too_large", "notify settings payload is too large", 413);
    }
    this.persist(serialized);
    this.settings = next;
    this.unmutedAt = nextUnmutedAt;
    this.unmutedFutureCap = nextFutureCap;
    return this.get();
  }

  private persist(serialized: string): void {
    if (!this.path) return;
    if (this.readOnly) {
      throw new DispatchError("notify_settings_readonly", "notify settings store is read-only", 503);
    }
    try {
      const st = lstatSync(this.path);
      if (st.isSymbolicLink() || !st.isFile()) {
        this.readOnly = true;
        throw new DispatchError(
          "notify_settings_symlink",
          st.isSymbolicLink() ? "notify settings store must not be a symlink" : "notify settings store must be a regular file",
          503,
        );
      }
    } catch (e) {
      if (e instanceof DispatchError) throw e;
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
        this.readOnly = true;
        throw new DispatchError("notify_settings_write_failed", "could not inspect notify settings store", 503);
      }
    }
    try {
      writeFileAtomic(this.path, serialized);
    } catch (e) {
      this.log(`[notify-settings] write failed: ${(e as Error).message.slice(0, 120)}`);
      throw new DispatchError("notify_settings_write_failed", "could not save notify settings", 503);
    }
  }
}
