// Server-side persistence for bot rail order, visibility, and per-agent display/avatar overrides
// (~/.swipedeck/rail-prefs.json + ~/.swipedeck/rail-avatars/<24hex>.(png|jpg|webp)),
// plus inbox/MCP agent enrichment (first-contact ascending order at the tail of the rail).

import { envValue } from "./brand-env";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isValidBotName } from "../shared/bot-name";
import {
  cloneOverrides,
  cloneRailPrefs,
  collectRailBots,
  defaultRailPrefs,
  isValidRailAvatarId,
  normalizeAgentKey,
  RAIL_AVATAR_ID_RE,
  RAIL_AVATAR_MAX_BYTES,
  RAIL_PREFS_MAX_BYTES,
  RAIL_PREFS_VERSION,
  sanitizeRailPrefs,
  validateRailPrefsInput,
  type ExternalAgentSighting,
  type RailAgentOverride,
  type RailPrefs,
} from "../shared/rail-prefs";
import type { BotStatus, HistoryRecord } from "../shared/types";
import { DispatchError } from "./card-core";
import { writeFileAtomic, type InboxAskView } from "./inbox";
import { checkStatePath, resolveDataDir } from "./security";

export { RAIL_AVATAR_ID_RE, RAIL_AVATAR_MAX_BYTES, RAIL_PREFS_MAX_BYTES };

export interface DetectedAvatarImage {
  ext: "png" | "jpg" | "webp";
  mime: "image/png" | "image/jpeg" | "image/webp";
}

/**
 * Strict magic-byte image sniffing: PNG, JPEG, and WebP ONLY.
 * Rejects SVG, HTML, GIF, text, and spoofed extensions regardless of filename or Content-Type.
 */
export function detectAvatarImageType(bytes: Uint8Array): DetectedAvatarImage | null {
  if (bytes.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

function writeBytesAtomic(path: string, bytes: Uint8Array): void {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function resolveRailPrefsPath(opt: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (opt === null) return null;
  const p = opt ?? (envValue("RAIL_PREFS_PATH", env)?.trim() || join(resolveDataDir(env), "rail-prefs.json"));
  return checkStatePath(p, "rail prefs store");
}

export class RailPrefsStore {
  readonly path: string | null;
  readonly avatarsDir: string | null;
  private prefs: RailPrefs = defaultRailPrefs();
  /** Bounded in-memory avatar fallback when running memory-only (demo mode / isolated tests). */
  private memAvatars = new Map<string, { mime: DetectedAvatarImage["mime"]; bytes: Uint8Array }>();
  /** True when the on-disk file was unreadable and could not be moved aside; stays memory-only. */
  readOnly = false;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;

  constructor(opts: { path?: string | null; log?: (msg: string) => void; now?: () => number } = {}) {
    this.path = resolveRailPrefsPath(opts.path);
    this.avatarsDir = this.path ? checkStatePath(join(dirname(this.path), "rail-avatars"), "rail avatars dir") : null;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.load();
  }

  private load(): void {
    if (!this.path || !existsSync(this.path)) return;
    try {
      const st = lstatSync(this.path);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("rail prefs store must be a regular file");
      if (st.size > RAIL_PREFS_MAX_BYTES) throw new Error(`rail prefs file exceeds ${RAIL_PREFS_MAX_BYTES} bytes`);
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      const clean = sanitizeRailPrefs(parsed);
      if (!clean.ok) throw new Error(clean.reason);
      this.prefs = clean.prefs;
    } catch (e) {
      this.prefs = defaultRailPrefs();
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`);
        this.log(`[rail-prefs] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
      } catch {
        this.readOnly = true;
        this.log("[rail-prefs] store unreadable and could not be moved aside; staying in memory");
      }
    }
  }

  get(): RailPrefs {
    return cloneRailPrefs(this.prefs);
  }

  private avatarExists(avatarId: string): boolean {
    if (!isValidRailAvatarId(avatarId)) return false;
    if (!this.avatarsDir || this.readOnly) return this.memAvatars.has(avatarId);
    const full = join(this.avatarsDir, avatarId);
    try {
      const st = lstatSync(full);
      return st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= RAIL_AVATAR_MAX_BYTES;
    } catch {
      return false;
    }
  }

  private removeAvatarFileIfUnused(avatarId: string | undefined, overrides: Readonly<Record<string, RailAgentOverride>> | undefined): void {
    if (!avatarId || !isValidRailAvatarId(avatarId)) return;
    if (overrides) {
      for (const ov of Object.values(overrides)) {
        if (ov.avatarId === avatarId) return;
      }
    }
    this.memAvatars.delete(avatarId);
    if (!this.avatarsDir || this.readOnly) return;
    const full = join(this.avatarsDir, avatarId);
    try {
      if (existsSync(full) && !lstatSync(full).isSymbolicLink()) {
        rmSync(full, { force: true });
      }
    } catch {
      /* best-effort orphan cleanup */
    }
  }

  private nextTimestamp(): number {
    return Math.max(this.now(), this.prefs.updatedAt + 1);
  }

  set(raw: unknown): RailPrefs {
    const validated = validateRailPrefsInput(raw);
    if (!validated.ok) {
      throw new DispatchError("bad_rail_prefs", validated.error, 400);
    }

    const prevOverrides = cloneOverrides(this.prefs.overrides);
    const removedAvatarIds: string[] = [];
    let nextOverrides: Record<string, RailAgentOverride> | undefined = prevOverrides;

    if (validated.value.overrides !== undefined) {
      const merged: Record<string, RailAgentOverride> = {};
      for (const [key, patch] of Object.entries(validated.value.overrides)) {
        const prev = prevOverrides?.[key];
        if (patch === null) {
          if (prev?.avatarId) removedAvatarIds.push(prev.avatarId);
          continue;
        }
        const entry: RailAgentOverride = {};
        if (patch.displayName !== undefined) {
          if (patch.displayName) entry.displayName = patch.displayName;
        } else if (prev?.displayName) {
          entry.displayName = prev.displayName;
        }

        if (patch.avatarId !== undefined) {
          if (patch.avatarId === null) {
            if (prev?.avatarId) removedAvatarIds.push(prev.avatarId);
          } else {
            if (!this.avatarExists(patch.avatarId)) {
              throw new DispatchError("bad_rail_prefs", "referenced avatarId does not exist", 400);
            }
            if (prev?.avatarId && prev.avatarId !== patch.avatarId) removedAvatarIds.push(prev.avatarId);
            entry.avatarId = patch.avatarId;
            entry.avatarUpdatedAt = patch.avatarUpdatedAt ?? prev?.avatarUpdatedAt;
          }
        } else if (prev?.avatarId) {
          entry.avatarId = prev.avatarId;
          if (prev.avatarUpdatedAt) entry.avatarUpdatedAt = prev.avatarUpdatedAt;
        }

        if (entry.displayName || entry.avatarId) {
          merged[key] = entry;
        }
      }
      // Also detect any previously-overridden agent removed from the full overrides replacement map.
      if (prevOverrides) {
        for (const [oldKey, oldOv] of Object.entries(prevOverrides)) {
          if (!(oldKey in validated.value.overrides) && oldOv.avatarId) {
            removedAvatarIds.push(oldOv.avatarId);
          }
        }
      }
      nextOverrides = Object.keys(merged).length > 0 ? merged : undefined;
    }

    const nextPinned = validated.value.pinned !== undefined ? validated.value.pinned : this.prefs.pinned.slice();
    const nextIconOnly = validated.value.iconOnly !== undefined ? validated.value.iconOnly : this.prefs.iconOnly === true;
    const next: RailPrefs = {
      v: RAIL_PREFS_VERSION,
      order: validated.value.order,
      hidden: validated.value.hidden,
      pinned: nextPinned,
      iconOnly: nextIconOnly,
      ...(nextOverrides ? { overrides: nextOverrides } : {}),
      updatedAt: this.nextTimestamp(),
    };
    const serialized = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > RAIL_PREFS_MAX_BYTES) {
      throw new DispatchError("too_large", "rail prefs payload is too large", 413);
    }
    this.prefs = next;
    this.persist(serialized);
    for (const oldId of removedAvatarIds) {
      this.removeAvatarFileIfUnused(oldId, this.prefs.overrides);
    }
    return cloneRailPrefs(this.prefs);
  }

  /**
   * Validates magic bytes (PNG/JPEG/WebP, <= 2 MiB), persists atomically (0o600 in 0o700 dir, or memory-only in demo mode),
   * updates overrides[normalizedAgent], and cleans up the previous avatar file.
   */
  setAvatar(agentName: string, bytes: Uint8Array): { avatarId: string; prefs: RailPrefs } {
    const trimmed = typeof agentName === "string" ? agentName.trim() : "";
    if (!isValidBotName(trimmed)) {
      throw new DispatchError("bad_agent", "invalid agent name", 400);
    }
    if (!bytes || bytes.byteLength === 0) {
      throw new DispatchError("bad_image", "image file is empty", 400);
    }
    if (bytes.byteLength > RAIL_AVATAR_MAX_BYTES) {
      throw new DispatchError("too_large", `image exceeds ${RAIL_AVATAR_MAX_BYTES} bytes`, 413);
    }
    const detected = detectAvatarImageType(bytes);
    if (!detected) {
      throw new DispatchError("unsupported_media_type", "only PNG, JPEG, and WebP images are supported", 415);
    }

    const key = normalizeAgentKey(trimmed);
    const avatarId = `${randomBytes(12).toString("hex")}.${detected.ext}`;
    const prevOverrides = cloneOverrides(this.prefs.overrides) ?? {};
    const prevAvatarId = prevOverrides[key]?.avatarId;

    if (this.avatarsDir && !this.readOnly) {
      if (existsSync(this.avatarsDir) && lstatSync(this.avatarsDir).isSymbolicLink()) {
        throw new DispatchError("storage_error", "rail avatars directory is a symlink", 500);
      }
      writeBytesAtomic(join(this.avatarsDir, avatarId), bytes);
    } else {
      // Memory-only (demo mode or isolated test): keep bounded copy in memory.
      if (this.memAvatars.size >= 64) {
        const oldest = this.memAvatars.keys().next().value;
        if (oldest) this.memAvatars.delete(oldest);
      }
      this.memAvatars.set(avatarId, { mime: detected.mime, bytes: new Uint8Array(bytes) });
    }

    const nextOverrides: Record<string, RailAgentOverride> = {
      ...prevOverrides,
      [key]: {
        ...(prevOverrides[key] ?? {}),
        avatarId,
        avatarUpdatedAt: new Date(this.now()).toISOString(),
      },
    };
    const next: RailPrefs = {
      v: RAIL_PREFS_VERSION,
      order: this.prefs.order.slice(),
      hidden: this.prefs.hidden.slice(),
      pinned: this.prefs.pinned.slice(),
      iconOnly: this.prefs.iconOnly === true,
      overrides: nextOverrides,
      updatedAt: this.nextTimestamp(),
    };
    const serialized = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(serialized, "utf8") > RAIL_PREFS_MAX_BYTES) {
      this.removeAvatarFileIfUnused(avatarId, this.prefs.overrides);
      throw new DispatchError("too_large", "rail prefs payload is too large", 413);
    }
    this.prefs = next;
    this.persist(serialized);
    if (prevAvatarId && prevAvatarId !== avatarId) {
      this.removeAvatarFileIfUnused(prevAvatarId, this.prefs.overrides);
    }
    return { avatarId, prefs: cloneRailPrefs(this.prefs) };
  }

  /** Removes a custom avatar for `agentName` (keeping any custom displayName), cleaning up its stored file. */
  deleteAvatar(agentName: string): RailPrefs {
    const trimmed = typeof agentName === "string" ? agentName.trim() : "";
    if (!isValidBotName(trimmed)) {
      throw new DispatchError("bad_agent", "invalid agent name", 400);
    }
    const key = normalizeAgentKey(trimmed);
    const prevOverrides = cloneOverrides(this.prefs.overrides);
    const prev = prevOverrides?.[key];
    if (!prev?.avatarId) {
      return cloneRailPrefs(this.prefs);
    }
    const oldAvatarId = prev.avatarId;
    const nextOverrides: Record<string, RailAgentOverride> = { ...(prevOverrides ?? {}) };
    if (prev.displayName) {
      nextOverrides[key] = { displayName: prev.displayName };
    } else {
      delete nextOverrides[key];
    }
    const cleanedOverrides = Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined;
    const next: RailPrefs = {
      v: RAIL_PREFS_VERSION,
      order: this.prefs.order.slice(),
      hidden: this.prefs.hidden.slice(),
      pinned: this.prefs.pinned.slice(),
      iconOnly: this.prefs.iconOnly === true,
      ...(cleanedOverrides ? { overrides: cleanedOverrides } : {}),
      updatedAt: this.nextTimestamp(),
    };
    const serialized = JSON.stringify(next, null, 2) + "\n";
    this.prefs = next;
    this.persist(serialized);
    this.removeAvatarFileIfUnused(oldAvatarId, this.prefs.overrides);
    return cloneRailPrefs(this.prefs);
  }

  /** Reads a validated custom avatar by opaque id (strict allowlist + magic-byte Content-Type re-check). */
  readAvatar(avatarId: string): { mime: DetectedAvatarImage["mime"]; bytes: Uint8Array } | null {
    if (!isValidRailAvatarId(avatarId)) return null;
    if (!this.avatarsDir || this.readOnly) {
      const mem = this.memAvatars.get(avatarId);
      return mem ? { mime: mem.mime, bytes: mem.bytes } : null;
    }
    const full = join(this.avatarsDir, avatarId);
    try {
      const st = lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > RAIL_AVATAR_MAX_BYTES) return null;
      const bytes = new Uint8Array(readFileSync(full));
      const detected = detectAvatarImageType(bytes);
      if (!detected) return null;
      return { mime: detected.mime, bytes };
    } catch {
      return null;
    }
  }

  /** Resets order, hidden, pinned & iconOnly (preserving user's custom display names and avatar images). */
  reset(): RailPrefs {
    return this.set({ v: RAIL_PREFS_VERSION, order: [], hidden: [], pinned: [], iconOnly: false });
  }

  private persist(serialized: string): void {
    if (!this.path || this.readOnly) return;
    if (existsSync(this.path)) {
      try {
        if (lstatSync(this.path).isSymbolicLink()) {
          this.readOnly = true;
          this.log("[rail-prefs] refused to write over symlink; staying in memory");
          return;
        }
      } catch {
        /* ignore stat race; writeFileAtomic handles errors */
      }
    }
    try {
      writeFileAtomic(this.path, serialized);
    } catch (e) {
      this.log(`[rail-prefs] write failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }
}

/**
 * Enriches the server's rail bot list with all known inbox/MCP agents (from `history` `source: "inbox"`
 * and non-cancelled inbox asks), placed at the tail in ascending first-contact order.
 */
export function enrichRailBots(opts: {
  baseBots: readonly BotStatus[];
  historyItems: readonly HistoryRecord[];
  inboxAsks?: readonly InboxAskView[];
}): BotStatus[] {
  const sightings: ExternalAgentSighting[] = [];
  const skippedCards = new Set<string>();
  for (const a of opts.inboxAsks ?? []) {
    // Skip withdrawn/cancelled asks and settled built-in SWIPEDECK test cards.
    if (a.status === "cancelled" || (/^swipe(?:deck|duck)$/i.test(a.agent) && a.status !== "pending")) {
      skippedCards.add(a.cardId);
      continue;
    }
    const at = a.resolution?.answeredAt !== undefined ? Math.min(a.createdAt, a.resolution.answeredAt) : a.createdAt;
    sightings.push({ agent: a.agent, at });
  }
  for (const h of opts.historyItems) {
    if (h.source !== "inbox" || h.kind === "cancelled" || skippedCards.has(h.cardId)) continue;
    sightings.push({ agent: h.agent, at: h.answeredAt });
  }
  return collectRailBots({ baseBots: opts.baseBots, sightings });
}
