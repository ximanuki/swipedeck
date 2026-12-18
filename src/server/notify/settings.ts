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
  const p = opt ?? (env.SWIPEDECK_NOTIFY_SETTINGS_PATH?.trim() || join(resolveDataDir(env), NOTIFY_SETTINGS_FILE));
  return checkStatePath(p, "notify settings store");
}

export interface NotifySettingsStoreOptions {
  /** Store file path; null = memory only (demo mode / isolated tests). */
  path?: string | null;
  log?: (msg: string) => void;
  now?: () => number;
}

export class NotifySettingsStore {
  readonly path: string | null;
  private settings: NotifySettings = defaultNotifySettings();
  /** True when the on-disk target was a symlink or an unreadable file that could not be moved aside. */
  readOnly = false;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;

  constructor(opts: NotifySettingsStoreOptions = {}) {
    this.path = resolveNotifySettingsPath(opts.path);
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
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
    const next: NotifySettings = {
      v: NOTIFY_SETTINGS_VERSION,
      showPreview: patch.showPreview !== undefined ? patch.showPreview : this.settings.showPreview,
      batchThreshold: patch.batchThreshold !== undefined ? patch.batchThreshold : this.settings.batchThreshold,
      batchMaxWaitMin: patch.batchMaxWaitMin !== undefined ? patch.batchMaxWaitMin : this.settings.batchMaxWaitMin,
      mutedAgents: patch.mutedAgents !== undefined ? patch.mutedAgents.slice() : this.settings.mutedAgents.slice(),
      updatedAt: this.nextTimestamp(),
    };
    const serialized = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > NOTIFY_SETTINGS_MAX_BYTES) {
      throw new DispatchError("too_large", "notify settings payload is too large", 413);
    }
    this.persist(serialized);
    this.settings = next;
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
