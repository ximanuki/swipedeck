// Server-side persistence for owner notification settings (U3 #421):
//   <dataDir>/notify-settings.json (dir 0700, file 0600, atomic temp + rename).
//
// Security & resilience invariants:
//   - Symlinks at the store path are refused on both load and save (never followed or overwritten).
//   - Corrupt JSON or oversized files fall back safely to defaults (showPreview: false, batchThreshold: 1,
//     batchMaxWaitMin: 30, mutedAgents: []); unreadable regular files are moved aside.
//   - No secrets live in this file; defaults are always safe (no lock-screen preview).

import { envValue } from "../brand-env";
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

export function resolveNotifySettingsPath(
  opt: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (opt === null) return null;
  const p = opt ?? (envValue("NOTIFY_SETTINGS_PATH", env)?.trim() || join(resolveDataDir(env), NOTIFY_SETTINGS_FILE));
  return checkStatePath(p, "notify settings store");
}

export interface NotifySettingsStoreOptions {
  /** Store file path; null = memory only (demo mode / isolated tests). */
  path?: string | null;
  log?: (msg: string) => void;
  now?: () => number;
  /** Current monotonic chat reply sequence number so unmuting suppresses replies sent while muted. */
  currentChatSeq?: () => number;
  /** True when the chat ledger is corrupt/unwritable; skips shrinking `unmutedSeq` on startup. */
  isChatLogCorrupt?: () => boolean;
}

function sanitizeUnmutedSeq(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeNotifyAgentKey(k);
    if (!key) continue;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) continue;
    entries.push([key, v]);
  }
  entries.sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], "en"));
  const out: Record<string, number> = {};
  for (const [key, seq] of entries.slice(0, NOTIFY_MUTED_AGENTS_MAX)) {
    if (out[key] === undefined) out[key] = seq;
  }
  return out;
}

export class NotifySettingsStore {
  readonly path: string | null;
  private settings: NotifySettings = defaultNotifySettings();
  /** Monotonic sequence watermark per normalized agent key: replies with `seq <= floor` arrived while muted. */
  private unmutedSeq: Record<string, number> = {};
  /** True when the on-disk target was a symlink or an unreadable file that could not be moved aside. */
  readOnly = false;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private readonly currentChatSeq?: () => number;
  private readonly isChatLogCorrupt?: () => boolean;

  constructor(opts: NotifySettingsStoreOptions = {}) {
    this.path = resolveNotifySettingsPath(opts.path);
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? (() => Date.now());
    this.currentChatSeq = opts.currentChatSeq;
    this.isChatLogCorrupt = opts.isChatLogCorrupt;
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
    let loaded = false;
    try {
      if (st.size > NOTIFY_SETTINGS_MAX_BYTES) {
        throw new Error(`notify settings file exceeds ${NOTIFY_SETTINGS_MAX_BYTES} bytes`);
      }
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      const clean = sanitizeNotifySettings(parsed);
      if (!clean.ok) throw new Error(clean.reason);
      this.settings = clean.settings;
      this.unmutedSeq = sanitizeUnmutedSeq((parsed as Record<string, unknown>).unmutedSeq);
      loaded = true;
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
    if (loaded) this.reconcileUnmutedSeq();
  }

  /**
   * Shrinks any persisted `unmutedSeq` higher than a healthy ledger's `currentChatSeq` (e.g. after
   * ledger deletion or v0.6.1 rotation) and persists atomically so new replies are never silenced.
   */
  private reconcileUnmutedSeq(): void {
    if (!this.currentChatSeq || this.isChatLogCorrupt?.()) return;
    const currentSeq = Math.max(0, Math.floor(this.currentChatSeq()));
    let changed = false;
    const next: Record<string, number> = { ...this.unmutedSeq };
    for (const [key, val] of Object.entries(next)) {
      if (val > currentSeq) {
        next[key] = currentSeq;
        changed = true;
      }
    }
    if (!changed) return;
    const serialized = JSON.stringify(this.buildPayload(this.settings, next), null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") <= NOTIFY_SETTINGS_MAX_BYTES) {
      try {
        this.persist(serialized);
      } catch {
        this.log("[notify-settings] could not persist reconciled unmutedSeq; using clamped values in memory");
      }
    }
    this.unmutedSeq = next;
  }

  get(): NotifySettings {
    return cloneNotifySettings(this.settings);
  }

  /** Monotonic sequence watermark recorded when `agent` was last unmuted, or undefined when never unmuted / currently muted. */
  unmutedSeqFor(agent: string): number | undefined {
    const key = normalizeNotifyAgentKey(agent);
    if (!key) return undefined;
    return this.unmutedSeq[key];
  }

  /** True when `agent` has an active unmute sequence watermark. */
  hasUnmuteWatermark(agent: string): boolean {
    return this.unmutedSeqFor(agent) !== undefined;
  }

  /** Returns true when a reply with `messageSeq` arrived at or before `agent` was unmuted (never shrinks on clock rollback). */
  isSuppressedByUnmute(agent: string, messageSeq: number): boolean {
    const floor = this.unmutedSeqFor(agent);
    return floor !== undefined && messageSeq <= floor;
  }

  private buildPayload(settings: NotifySettings, unmutedSeq: Record<string, number>): Record<string, unknown> {
    return {
      ...settings,
      ...(Object.keys(unmutedSeq).length ? { unmutedSeq } : {}),
    };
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
    let nextUnmutedSeq = this.unmutedSeq;
    if (patch.mutedAgents !== undefined) {
      const nextMutedKeys = new Set(nextMutedList.map(normalizeNotifyAgentKey));
      let changed = false;
      const copy: Record<string, number> = { ...this.unmutedSeq };
      // Drop stale watermarks when an agent is muted so settings never bloat past 32 KiB.
      for (const mutedKey of nextMutedKeys) {
        if (copy[mutedKey] !== undefined) {
          delete copy[mutedKey];
          changed = true;
        }
      }
      const unmuteFloor = this.isChatLogCorrupt?.()
        ? Number.MAX_SAFE_INTEGER
        : Math.max(0, Math.floor(this.currentChatSeq?.() ?? 0));
      for (const prevAgent of this.settings.mutedAgents) {
        const key = normalizeNotifyAgentKey(prevAgent);
        if (!key || nextMutedKeys.has(key)) continue;
        copy[key] = unmuteFloor;
        changed = true;
      }
      if (changed) nextUnmutedSeq = sanitizeUnmutedSeq(copy);
    }
    const serialized = JSON.stringify(this.buildPayload(next, nextUnmutedSeq), null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > NOTIFY_SETTINGS_MAX_BYTES) {
      throw new DispatchError("too_large", "notify settings payload is too large", 413);
    }
    this.persist(serialized);
    this.settings = next;
    this.unmutedSeq = nextUnmutedSeq;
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
