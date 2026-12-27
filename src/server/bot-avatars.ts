// Read-only Orca bot mascots and fallback avatar tiles for SWIPEDECK.
//
// Read-only. Each bot's look lives in ~/.orca/bots/<slug>/bot.json (`avatar`, `avatarColor`);
// the mascot artwork ships inside Orca.app as self-contained 128×128 SVGs that take two
// variables, exactly like Orca's own BotAvatar does:
//   var(--avatar-bg,#b3dbf4)  -> the bot's avatarColor (validated #RRGGBB)
//   var(--avatar-rim,0)       -> 1 on a dark background (white outline around the silhouette)
//
// Boundary: only the bot's name, avatar and avatarColor are read from bot.json; no path,
// token or other metadata ever reaches the client. Directories and files are lstat'ed (no
// symlinks), sizes are capped, mascot codes come from an allowlist, and the SVG must sit
// under the assets directory after realpath. Anything missing or odd falls back to a
// generated initial tile, so the phone never shows a broken image.
//
// Kept copies (the one place this module writes): when SWIPEDECK runs with a data dir, an uploaded
// picture whose bytes match the `upload:<sha256 prefix>` in bot.json is copied once into
// <data dir>/orca-avatar-copies/<hash>.<ext>. If the file in the bot's folder later goes missing
// (an agent working in its own home once ran `cd <dir>; rm -f *.png` after the cd failed), the
// copy with the same hash is served instead of the initial tile, and the gap is logged. Copies
// are only ever read back when their own bytes still hash to the name, so a stale or swapped
// copy can never stand in for a different picture. A copy no bot.json refers to any more is
// removed only after COPY_GRACE_MS without a reference (copies in use get their mtime refreshed
// daily), and never after a rescan that could not read the bots folder or one of its bot.json files:
// "this bot changed its picture" and "this bot.json was unreadable just now" must not look alike.
//
// Lookup order for a name: 1. the Orca bot's own look (mascot / upload / emoji from bot.json), 2. a
// built-in official AI agent brand icon (26 product-native brand marks covering 27 supported tools
// in src/server/agent-icons.ts — self-contained sanitized 128×128 SVGs with Light/Dark contrast
// plates), 3. the pastel initial tile.
//   SWIPEDECK_ORCA_BOTS_DIR    default ~/.orca/bots
//   SWIPEDECK_ORCA_ASSETS_DIR  default /Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets

import { envValue } from "./brand-env";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { isValidBotName } from "../shared/bot-name";
import type { BotAvatarInfo, BotAvatarKind } from "../shared/types";
import {
  AGENT_ICON_BG,
  AGENT_ICON_KEYS,
  agentIconColor,
  agentIconKey,
  agentIconSvg,
  agentSlug,
  normalizeAvatarTheme,
  type AgentIconTheme,
} from "./agent-icons";

export {
  AGENT_ICON_BG,
  AGENT_ICON_KEYS,
  agentIconColor,
  agentIconKey,
  agentIconSvg,
  agentSlug,
  normalizeAvatarTheme,
  type AgentIconTheme,
};

export const MASCOT_CODES = ["A1", "B1", "D1", "E1", "F1", "G1", "H1", "H2", "I1", "J1", "K2", "L2", "M1", "N1", "O1", "P3", "Q1", "R3", "S2", "T1"] as const;
const MASCOT_SET = new Set<string>(MASCOT_CODES);
export const DEFAULT_AVATAR_BG = "#b3dbf4";
export const DEFAULT_ORCA_ASSETS_DIR = "/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets";
export const MAX_BOT_JSON_BYTES = 64 * 1024;
export const MAX_MASCOT_BYTES = 512 * 1024;
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
/** Luminance below this gets the white rim, like Orca's BotAvatar. */
export const DARK_LUMINANCE = 0.25;

export const AVATAR_SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
export const AVATAR_IMG_CSP = "default-src 'none'";
export const AVATAR_CACHE = "public, max-age=300";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UPLOADS: Array<{ file: string; ext: "png" | "webp" | "jpg"; mime: string; magic: (b: Uint8Array) => boolean }> = [
  { file: "avatar.png", ext: "png", mime: "image/png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { file: "avatar.webp", ext: "webp", mime: "image/webp", magic: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP" },
  { file: "avatar.jpg", ext: "jpg", mime: "image/jpeg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];
/** Orca writes `upload:<first hex digits of the picture's sha256>` (16 today); only such values can be checked against bytes. */
const UPLOAD_HASH_RE = /^[0-9a-f]{8,64}$/;
/** Folder (under the data dir) that holds the kept copies of Orca uploads. */
export const AVATAR_COPIES_DIRNAME = "orca-avatar-copies";
/** An unreferenced copy is removed only after this long without any bot.json naming its hash. */
export const COPY_GRACE_MS = 30 * 24 * 3600_000;
/** A copy in use gets its mtime refreshed when it is older than this, so the grace clock survives restarts. */
const COPY_TOUCH_MS = 24 * 3600_000;
/** A leftover temp file (crash mid-write) older than this is removed. */
const COPY_TMP_MAX_AGE_MS = 10 * 60_000;

type UploadState = "ok" | "copy" | "copy-over-mismatch" | "mismatch" | "none";

/** Bot names and bot.json values go into the server log: no control characters (no forged lines), bounded. */
function logSafe(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 80);
}

/** The hex hash in `upload:<hash>`, or null when the value is not a checkable hash. */
export function uploadHashOf(avatar: string | null): string | null {
  if (!avatar?.startsWith("upload:")) return null;
  const h = avatar.slice("upload:".length).trim().toLowerCase();
  return UPLOAD_HASH_RE.test(h) ? h : null;
}

function bytesMatchHash(body: Uint8Array, hash: string): boolean {
  return createHash("sha256").update(body).digest("hex").startsWith(hash);
}
/** Soft pastel tiles for bots Orca does not know (or when Orca is not installed). */
const PASTELS: Array<[string, string]> = [
  ["#FFE3D8", "#9A3B2C"],
  ["#DDF3EA", "#15634D"],
  ["#E3E8FF", "#33479E"],
  ["#FFF0C9", "#7A5100"],
  ["#F3E1F7", "#6E3381"],
  ["#DDF0FA", "#1E5E80"],
];

function ascii(b: Uint8Array, from: number, to: number): string {
  return String.fromCharCode(...b.subarray(from, to));
}

export interface BotAvatarConfig {
  name: string;
  /** e.g. "mascot:T1", "emoji:🐳", "upload:…"; null when bot.json has none. */
  avatar: string | null;
  /** Validated #RRGGBB (default #b3dbf4). */
  avatarColor: string;
  /** The bot's own directory (server side only; never sent to the client). */
  dir: string;
}

export interface AvatarAsset {
  kind: BotAvatarKind;
  color: string;
  contentType: string;
  body: Uint8Array;
  /** Short content hash, used as ?v= so the browser refetches when the look changes. */
  hash: string;
}

export function validColor(v: unknown): string {
  return typeof v === "string" && COLOR_RE.test(v) ? v.toLowerCase() : DEFAULT_AVATAR_BG;
}

/** sRGB relative luminance (WCAG), 0..1. */
export function relativeLuminance(hex: string): number {
  const c = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

export function isDarkColor(hex: string): boolean {
  return relativeLuminance(hex) < DARK_LUMINANCE;
}

/** `:bot` path segment (already percent-decoded). */
/** Same rule as every other bot-name check (src/shared/bot-name.ts): Unicode names pass; "-x", quotes, <>, "/", "..", controls do not. */
export function isValidBotParam(s: string): boolean {
  return isValidBotName(s);
}

function xml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Orca's artwork is plain vector art; refuse anything that could script, fetch or embed. */
export function isSafeMascotSvg(svg: string): boolean {
  if (!/^\s*<svg[\s>]/.test(svg) || !/<\/svg>\s*$/.test(svg)) return false;
  if (/<script|<foreignObject|<iframe|<object|<embed|<image|<use\b|<!ENTITY|<!DOCTYPE/i.test(svg)) return false;
  if (/\son[a-z]+\s*=/i.test(svg)) return false;
  if (/href\s*=/i.test(svg)) return false;
  if (/url\(\s*['"]?(?!#)/i.test(svg)) return false;
  if (/@import|javascript:/i.test(svg)) return false;
  return svg.includes("var(--avatar-bg");
}

/** Same substitution as Orca's BotAvatar: background colour always, rim only on dark colours. */
export function renderMascot(svg: string, color: string): string {
  const bg = validColor(color);
  const rim = isDarkColor(bg) ? "1" : "0";
  return svg.replace(/var\(--avatar-bg,\s*#[0-9a-fA-F]{3,8}\)/g, bg).replace(/var\(--avatar-rim,\s*[0-9.]+\)/g, rim);
}

export function emojiSvg(emoji: string, color: string): string {
  const bg = validColor(color);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="${bg}"/>` +
    `<text x="64" y="66" font-size="72" text-anchor="middle" dominant-baseline="central" font-family="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif">${xml(emoji)}</text></svg>`
  );
}

/** Cross-platform sans-serif first (Windows, Android, Linux), then Japanese faces. Attribute-safe (single quotes). */
export const FALLBACK_FONT_STACK = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans JP', 'Hiragino Sans', sans-serif";

/** A cute initial tile: pastel background picked from the name, never a broken image. */
export function fallbackSvg(name: string): string {
  const h = createHash("sha256").update(name).digest();
  const [bg, fg] = PASTELS[h[0]! % PASTELS.length]!;
  const letters = [...name.replace(/[^\p{L}\p{N}]/gu, "")].slice(0, 2).join("") || "?";
  const initial = letters.length > 1 && /^[A-Za-z]/.test(letters) ? letters[0]!.toUpperCase() + letters[1]!.toLowerCase() : letters.toUpperCase();
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="${bg}"/>` +
    `<circle cx="100" cy="28" r="10" fill="#FFFFFF" fill-opacity=".55"/><circle cx="24" cy="104" r="6" fill="#FFFFFF" fill-opacity=".45"/>` +
    `<text x="64" y="67" font-size="${initial.length > 1 ? 52 : 64}" font-weight="800" text-anchor="middle" dominant-baseline="central" fill="${fg}" font-family="${FALLBACK_FONT_STACK}">${xml(initial)}</text></svg>`
  );
}

function hashOf(body: Uint8Array | string): string {
  return createHash("sha256").update(body).digest("hex").slice(0, 10);
}

function svgAsset(kind: BotAvatarKind, color: string, svg: string): AvatarAsset {
  const body = new TextEncoder().encode(svg);
  return { kind, color, contentType: "image/svg+xml; charset=utf-8", body, hash: hashOf(body) };
}

/** lstat-based: a real, non-symlink regular file no larger than `max`. */
function regularFile(path: string, max: number): boolean {
  try {
    const st = lstatSync(path);
    return st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= max;
  } catch {
    return false;
  }
}

function realDir(path: string): string | null {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory() && !st.isSymbolicLink()) return null;
    const real = realpathSync(path);
    return lstatSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

export interface BotAvatarsOptions {
  botsDir?: string;
  assetsDir?: string;
  /**
   * Where to keep copies of Orca uploads (see the header). null or omitted: no copies are kept
   * (demo, tests and tools that build their own BotAvatars).
   */
  copiesDir?: string | null;
  log?: (msg: string) => void;
  /** How long a scan of bot.json files is reused (ms). */
  ttlMs?: number;
  now?: () => number;
}

export function resolveBotsDir(env: Record<string, string | undefined> = process.env): string {
  return envValue("ORCA_BOTS_DIR", env) || join(homedir(), ".orca", "bots");
}

export function resolveAssetsDir(env: Record<string, string | undefined> = process.env): string {
  return envValue("ORCA_ASSETS_DIR", env) || DEFAULT_ORCA_ASSETS_DIR;
}

export class BotAvatars {
  readonly botsDir: string;
  readonly assetsDir: string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private scannedAt = -Infinity;
  private configs = new Map<string, BotAvatarConfig>();
  private mascotFiles = new Map<string, string>();
  private assets = new Map<string, AvatarAsset>();
  readonly copiesDir: string | null;
  private readonly log: (msg: string) => void;
  /** Last logged state per `<name>::<avatar>`, so each change (lost, copy shown, copy gone) is logged once. */
  private uploadState = new Map<string, UploadState>();
  /** Kept copies whose bytes were checked, keyed by path, valued `<size>:<mtimeMs>` at the time. */
  private verifiedCopies = new Map<string, string>();
  /** Hashes whose copy could not be written; logged once per hash, retried quietly. */
  private keepFailedLogged = new Set<string>();
  /** False when the last scan could not read the bots folder or one of its bot.json files. */
  private scanComplete = false;
  private copiesDirChecked = false;

  constructor(opts: BotAvatarsOptions = {}) {
    this.botsDir = opts.botsDir ?? resolveBotsDir();
    this.assetsDir = opts.assetsDir ?? resolveAssetsDir();
    this.ttlMs = opts.ttlMs ?? 30_000;
    this.now = opts.now ?? Date.now;
    this.copiesDir = opts.copiesDir ?? null;
    this.log = opts.log ?? (() => {});
  }

  /** Re-reads bot.json files and the mascot list when the cache is older than the TTL. */
  refresh(force = false): void {
    const t = this.now();
    if (!force && t - this.scannedAt < this.ttlMs) return;
    this.scannedAt = t;
    this.configs = this.scanBots();
    this.mascotFiles = this.scanMascots();
    this.assets.clear();
    this.pruneCopies();
  }

  /** Real, non-symlink copies dir (tightened to 0700 once if it was looser), or null. */
  private copiesRoot(create: boolean): string | null {
    if (!this.copiesDir) return null;
    try {
      if (!existsSync(this.copiesDir)) {
        if (!create) return null;
        mkdirSync(this.copiesDir, { recursive: true, mode: 0o700 });
      }
      const st = lstatSync(this.copiesDir);
      if (!st.isDirectory() || st.isSymbolicLink()) return null;
      if (!this.copiesDirChecked) {
        this.copiesDirChecked = true;
        if ((st.mode & 0o077) !== 0) chmodSync(this.copiesDir, 0o700);
      }
      return this.copiesDir;
    } catch {
      return null;
    }
  }

  /** True when the copy at `path` is a regular file whose bytes hash to `hash` (cached by size and mtime). */
  private copyIsGood(path: string, hash: string): boolean {
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_UPLOAD_BYTES) return false;
      const key = `${st.size}:${st.mtimeMs}`;
      if (this.verifiedCopies.get(path) === key) return true;
      const ok = bytesMatchHash(new Uint8Array(readFileSync(path)), hash);
      if (ok) this.verifiedCopies.set(path, key);
      else this.verifiedCopies.delete(path);
      return ok;
    } catch {
      return false;
    }
  }

  /** Keeps one good copy per verified hash; a damaged copy is rewritten (atomic rename, 0600 in a 0700 dir). Never throws. */
  private keepCopy(hash: string, ext: string, body: Uint8Array): void {
    const root = this.copiesRoot(true);
    if (!root) return;
    const path = join(root, `${hash}.${ext}`);
    if (this.copyIsGood(path, hash)) return;
    const tmp = join(root, `.${hash}.${process.pid}.tmp`);
    try {
      writeFileSync(tmp, body, { mode: 0o600, flag: "w" });
      chmodSync(tmp, 0o600);
      renameSync(tmp, path);
      this.keepFailedLogged.delete(hash);
    } catch (e) {
      rmSync(tmp, { force: true });
      if (!this.keepFailedLogged.has(hash)) {
        this.keepFailedLogged.add(hash);
        this.log(`[bot-avatars] could not keep a copy of an Orca upload (${(e as NodeJS.ErrnoException).code ?? "error"})`);
      }
    }
  }

  /** The kept copy for `hash`, only if its bytes still hash to that name and look like an image. */
  private readCopy(hash: string): { mime: string; body: Uint8Array } | null {
    const root = this.copiesRoot(false);
    if (!root) return null;
    for (const u of UPLOADS) {
      const path = join(root, `${hash}.${u.ext}`);
      if (!regularFile(path, MAX_UPLOAD_BYTES)) continue;
      try {
        const body = new Uint8Array(readFileSync(path));
        if (u.magic(body) && bytesMatchHash(body, hash)) return { mime: u.mime, body };
      } catch {
        continue;
      }
    }
    return null;
  }

  /**
   * Copies in use: mtime refreshed daily. Unreferenced copies: removed after COPY_GRACE_MS, and only
   * after a complete scan. Temp files left by a crash: removed after COPY_TMP_MAX_AGE_MS.
   */
  private pruneCopies(): void {
    const root = this.copiesRoot(false);
    if (!root) return;
    const wanted = new Set<string>();
    for (const cfg of this.configs.values()) {
      const h = uploadHashOf(cfg.avatar);
      if (h) wanted.add(h);
    }
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return;
    }
    const now = this.now();
    for (const f of names) {
      const copy = /^([0-9a-f]{8,64})\.(?:png|webp|jpg)$/.exec(f);
      const tmp = copy ? null : /^\.([0-9a-f]{8,64})\.\d+\.tmp$/.exec(f);
      if (!copy && !tmp) continue;
      const path = join(root, f);
      try {
        const st = lstatSync(path);
        if (st.isSymbolicLink()) continue;
        const age = now - st.mtimeMs;
        if (tmp) {
          if (age > COPY_TMP_MAX_AGE_MS) rmSync(path, { force: true });
        } else if (wanted.has(copy![1]!)) {
          if (age > COPY_TOUCH_MS) utimesSync(path, now / 1000, now / 1000);
        } else if (this.scanComplete && age > COPY_GRACE_MS) {
          rmSync(path, { force: true });
          this.verifiedCopies.delete(path);
        }
      } catch {
        /* best effort */
      }
    }
  }

  private scanBots(): Map<string, BotAvatarConfig> {
    const out = new Map<string, BotAvatarConfig>();
    this.scanComplete = false;
    const root = realDir(this.botsDir);
    if (!root) return out;
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return out;
    }
    let complete = true;
    for (const slug of names.sort()) {
      if (slug.startsWith(".")) continue;
      const dir = join(root, slug);
      try {
        const st = lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
      } catch {
        continue;
      }
      // From here on a skipped bot counts as "could not read": its bot.json may be mid-rewrite.
      const file = join(dir, "bot.json");
      if (!regularFile(file, MAX_BOT_JSON_BYTES)) {
        // Orca's bot groups live next to the bots as group-<name>/ and never have a bot.json.
        if (!(slug.startsWith("group-") && !existsSync(file))) complete = false;
        continue;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        complete = false;
        continue;
      }
      if (!raw || typeof raw !== "object") {
        complete = false;
        continue;
      }
      const r = raw as Record<string, unknown>;
      const name = typeof r.name === "string" && r.name.trim() && r.name.length <= 64 ? r.name.trim() : slug;
      const avatar = typeof r.avatar === "string" && r.avatar.length <= 200 ? r.avatar : null;
      const cfg: BotAvatarConfig = { name, avatar, avatarColor: validColor(r.avatarColor), dir };
      const key = name.toLowerCase();
      if (!out.has(key)) out.set(key, cfg);
      if (!out.has(slug.toLowerCase())) out.set(slug.toLowerCase(), cfg);
    }
    this.scanComplete = complete;
    return out;
  }

  private scanMascots(): Map<string, string> {
    const out = new Map<string, string>();
    const root = realDir(this.assetsDir);
    if (!root) return out;
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return out;
    }
    for (const f of names.sort()) {
      const m = /^([A-Z][0-9])-[A-Za-z0-9_-]+\.svg$/.exec(f);
      if (!m || !MASCOT_SET.has(m[1]!) || out.has(m[1]!)) continue;
      const path = join(root, f);
      if (!regularFile(path, MAX_MASCOT_BYTES)) continue;
      try {
        const real = realpathSync(path);
        if (!real.startsWith(root + sep)) continue;
        out.set(m[1]!, real);
      } catch {
        continue;
      }
    }
    return out;
  }

  /** Mascot codes whose artwork was found (for tests and the self-check). */
  availableMascots(): string[] {
    this.refresh();
    return [...this.mascotFiles.keys()].sort();
  }

  config(name: string): BotAvatarConfig | null {
    this.refresh();
    return this.configs.get(name.toLowerCase()) ?? null;
  }

  /** Builds (and caches) the image for a bot. Never throws; unknown bots get the initial tile. */
  asset(name: string, theme: AgentIconTheme = "dark"): AvatarAsset {
    this.refresh();
    const key = `${name.toLowerCase()}::${theme}`;
    const hit = this.assets.get(key);
    if (hit) return hit;
    const built = this.build(name, theme);
    this.assets.set(key, built);
    return built;
  }

  /** Built-in official brand icon for a known AI agent name, or null. */
  private agentAsset(name: string, theme: AgentIconTheme): AvatarAsset | null {
    const key = agentIconKey(name);
    if (!key) return null;
    const svg = agentIconSvg(key, theme);
    if (!svg) return null;
    // Hash both Light and Dark SVG payloads together so ?v= invalidates whenever either theme variant changes.
    const lightSvg = theme === "light" ? svg : agentIconSvg(key, "light")!;
    const darkSvg = theme === "dark" ? svg : agentIconSvg(key, "dark")!;
    const body = new TextEncoder().encode(svg);
    return {
      kind: "agent",
      color: agentIconColor(key, theme),
      contentType: "image/svg+xml; charset=utf-8",
      body,
      hash: hashOf(`${lightSvg}\0${darkSvg}`),
    };
  }

  private build(name: string, theme: AgentIconTheme): AvatarAsset {
    const cfg = this.configs.get(name.toLowerCase());
    if (!cfg) return this.agentAsset(name, theme) ?? svgAsset("fallback", DEFAULT_AVATAR_BG, fallbackSvg(name));
    const avatar = cfg.avatar ?? "";
    if (avatar.startsWith("mascot:")) {
      const code = avatar.slice("mascot:".length);
      const file = MASCOT_SET.has(code) ? this.mascotFiles.get(code) : undefined;
      if (file && regularFile(file, MAX_MASCOT_BYTES)) {
        try {
          const svg = readFileSync(file, "utf8");
          if (isSafeMascotSvg(svg)) return svgAsset("mascot", cfg.avatarColor, renderMascot(svg, cfg.avatarColor));
        } catch {
          /* fall through to the initial tile */
        }
      }
    } else if (avatar.startsWith("emoji:")) {
      const emoji = [...avatar.slice("emoji:".length).trim()].slice(0, 8).join("");
      if (emoji) return svgAsset("emoji", cfg.avatarColor, emojiSvg(emoji, cfg.avatarColor));
    } else if (avatar.startsWith("upload:")) {
      const want = uploadHashOf(avatar);
      let unverified: { mime: string; body: Uint8Array } | null = null;
      for (const u of UPLOADS) {
        const path = join(cfg.dir, u.file);
        if (!regularFile(path, MAX_UPLOAD_BYTES)) continue;
        try {
          const body = new Uint8Array(readFileSync(path));
          if (body.byteLength > MAX_UPLOAD_BYTES || !u.magic(body)) continue;
          if (want && bytesMatchHash(body, want)) {
            this.keepCopy(want, u.ext, body);
            this.noteUpload(cfg, avatar, "ok");
            return { kind: "upload", color: cfg.avatarColor, contentType: u.mime, body, hash: hashOf(body) };
          }
          unverified ??= { mime: u.mime, body };
        } catch {
          continue;
        }
      }
      // No file in the bot's folder matches bot.json: prefer the kept copy of the named picture over
      // a leftover file of another picture (e.g. an old avatar.jpg after avatar.png was deleted).
      const copy = want ? this.readCopy(want) : null;
      if (copy) {
        this.noteUpload(cfg, avatar, unverified ? "copy-over-mismatch" : "copy");
        return { kind: "upload", color: cfg.avatarColor, contentType: copy.mime, body: copy.body, hash: hashOf(copy.body) };
      }
      if (unverified) {
        // As before, the file is shown: bot.json's value is not a checkable hash, or the file does not
        // match it (Orca still replacing it, or replaced by hand) and there is no copy to prefer.
        this.noteUpload(cfg, avatar, want ? "mismatch" : "ok");
        return { kind: "upload", color: cfg.avatarColor, contentType: unverified.mime, body: unverified.body, hash: hashOf(unverified.body) };
      }
      this.noteUpload(cfg, avatar, "none");
    }
    return this.agentAsset(cfg.name, theme) ?? this.agentAsset(name, theme) ?? svgAsset("fallback", cfg.avatarColor, fallbackSvg(cfg.name));
  }

  /** Logs each change in how an uploaded picture is shown (once per change, not on every poll). */
  private noteUpload(cfg: BotAvatarConfig, avatar: string, state: UploadState): void {
    const key = `${cfg.name}::${avatar}`;
    const prev = this.uploadState.get(key) ?? "ok";
    this.uploadState.set(key, state);
    if (state === prev || state === "ok") return;
    const who = `[bot-avatars] ${logSafe(cfg.name)}:`;
    const what = `(${logSafe(avatar)})`;
    if (state === "copy") this.log(`${who} the uploaded picture is missing from the Orca bot folder; showing the kept copy ${what}`);
    else if (state === "copy-over-mismatch") this.log(`${who} the picture in the Orca bot folder does not match bot.json; showing the kept copy ${what}`);
    else if (state === "mismatch") this.log(`${who} the picture in the Orca bot folder does not match bot.json and no copy was kept; showing that picture ${what}`);
    else this.log(`${who} the uploaded picture is missing from the Orca bot folder and no copy was kept; showing the fallback ${what}`);
  }

  /** What the client gets: a same-origin URL (with ?v=hash), the colour and the kind. */
  info(name: string): BotAvatarInfo {
    const a = this.asset(name);
    return { avatarUrl: `/api/bot-avatar/${encodeURIComponent(name)}?v=${a.hash}`, avatarColor: a.color, avatarKind: a.kind };
  }

  /** Adds avatarUrl / avatarColor / avatarKind to each bot. */
  decorate<T extends { name: string }>(bots: T[]): Array<T & BotAvatarInfo> {
    return bots.map((b) => ({ ...b, ...this.info(b.name) }));
  }

  /** Avatar info for every bot name the page will draw (bots + card owners). */
  infoMap(names: Iterable<string>): Record<string, BotAvatarInfo> {
    const out: Record<string, BotAvatarInfo> = {};
    for (const n of names) if (n && isValidBotParam(n) && !(n in out)) out[n] = this.info(n);
    return out;
  }
}

/** GET /api/bot-avatar/:bot — `rawParam` is the still percent-encoded path segment. */
export function serveBotAvatar(
  rawParam: string,
  avatars: BotAvatars,
  baseHeaders: Record<string, string>,
  theme: AgentIconTheme = "dark",
): Response {
  let name: string;
  try {
    name = decodeURIComponent(rawParam);
  } catch {
    name = "";
  }
  if (!isValidBotParam(name)) {
    return new Response(JSON.stringify({ error: "bad bot name", code: "bad_bot" }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...baseHeaders, "X-Content-Type-Options": "nosniff" },
    });
  }
  const a = avatars.asset(name, theme);
  const bytes = a.body.buffer.slice(a.body.byteOffset, a.body.byteOffset + a.body.byteLength) as ArrayBuffer;
  return new Response(bytes, {
    headers: {
      ...baseHeaders,
      "Content-Type": a.contentType,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": a.contentType.startsWith("image/svg") ? AVATAR_SVG_CSP : AVATAR_IMG_CSP,
      "Cache-Control": AVATAR_CACHE,
      "Content-Length": String(a.body.byteLength),
    },
  });
}
