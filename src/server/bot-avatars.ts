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
// Lookup order for a name: 1. the Orca bot's own look (mascot / upload / emoji from bot.json), 2. a
// built-in monochrome icon when the name is a known AI agent (Claude, Claude Code, Codex, Cursor,
// OpenClaw, Hermes, OpenCode, Antigravity, Grok, Muse — generic geometric glyphs, not logos), 3. the
// pastel initial tile.
//   SWIPEDECK_ORCA_BOTS_DIR    default ~/.orca/bots
//   SWIPEDECK_ORCA_ASSETS_DIR  default /Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { isValidBotName } from "../shared/bot-name";
import type { BotAvatarInfo, BotAvatarKind } from "../shared/types";

export const MASCOT_CODES = ["A1", "B1", "D1", "E1", "F1", "G1", "H1", "H2", "I1", "J1", "K2", "L2", "M1", "N1", "O1", "P3", "Q1", "R3", "S2", "T1"] as const;
const MASCOT_SET = new Set<string>(MASCOT_CODES);
export const DEFAULT_AVATAR_BG = "#b3dbf4";
export const DEFAULT_ORCA_ASSETS_DIR = "/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets";
export const MAX_BOT_JSON_BYTES = 64 * 1024;
export const MAX_MASCOT_BYTES = 512 * 1024;
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
/** Luminance below this gets the white rim, like Orca's BotAvatar. */
export const DARK_LUMINANCE = 0.25;

export const AVATAR_SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'";
export const AVATAR_IMG_CSP = "default-src 'none'";
export const AVATAR_CACHE = "public, max-age=300";

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UPLOADS: Array<{ file: string; mime: string; magic: (b: Uint8Array) => boolean }> = [
  { file: "avatar.png", mime: "image/png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { file: "avatar.webp", mime: "image/webp", magic: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP" },
  { file: "avatar.jpg", mime: "image/jpeg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
];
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

// ---------------------------------------------------------------------------
// Built-in AI agent icons (128×128, #1B1B1E tile, #F0F0F0 glyph, one accent each)
// ---------------------------------------------------------------------------

export const AGENT_ICON_BG = "#1b1b1e";
const FG = "#F0F0F0";

const ray = (deg: number, r0: number, r1: number, cx = 64, cy = 64) => {
  const a = (deg * Math.PI) / 180;
  const p = (r: number) => `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
  return `M${p(r0)} L${p(r1)}`;
};
const star = (cx: number, cy: number, r0: number, r1: number) => [0, 45, 90, 135, 180, 225, 270, 315].map((d) => ray(d, r0, r1, cx, cy)).join(" ");

/** Agent key -> glyph markup (drawn on top of the dark tile). Generic shapes, never a vendor logo. */
const AGENT_GLYPHS: Record<string, string> = {
  // Eight-ray spark.
  claude: `<path d="${star(64, 64, 10, 38)}" stroke="#E08A66" stroke-width="9" stroke-linecap="round"/><circle cx="64" cy="64" r="7" fill="${FG}"/>`,
  // Terminal frame with a small spark and a cursor bar.
  "claude-code": `<rect x="20" y="28" width="88" height="72" rx="12" fill="none" stroke="${FG}" stroke-width="6"/><path d="${star(46, 64, 4, 15)}" stroke="#E08A66" stroke-width="6" stroke-linecap="round"/><path d="M68 80 H92" stroke="${FG}" stroke-width="7" stroke-linecap="round"/>`,
  // Hexagon with a prompt chevron.
  codex: `<path d="M64 18 L104 41 L104 87 L64 110 L24 87 L24 41 Z" fill="none" stroke="${FG}" stroke-width="7" stroke-linejoin="round"/><path d="M50 50 L66 64 L50 78" fill="none" stroke="#7FD1B9" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><path d="M70 80 H82" stroke="#7FD1B9" stroke-width="8" stroke-linecap="round"/>`,
  // Pointer arrow.
  cursor: `<path d="M40 26 L94 72 L69 76 L83 102 L71 108 L57 82 L40 98 Z" fill="${FG}" stroke="${FG}" stroke-width="4" stroke-linejoin="round"/><circle cx="96" cy="100" r="7" fill="#9AA7FF"/>`,
  // Three claw marks.
  openclaw: `<path d="M38 30 Q52 64 36 100 M62 26 Q78 64 62 104 M86 30 Q102 64 86 100" fill="none" stroke="#FF7A66" stroke-width="9" stroke-linecap="round"/>`,
  // Winged chevron.
  hermes: `<path d="M24 84 L64 44 L104 84" fill="none" stroke="${FG}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><path d="M38 96 L64 70 L90 96" fill="none" stroke="#F2C14E" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Square brackets around a block.
  opencode: `<path d="M48 28 H32 V100 H48 M80 28 H96 V100 H80" fill="none" stroke="${FG}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><rect x="54" y="54" width="20" height="20" rx="3" fill="#6FD3E0"/>`,
  // Upward arrow leaving an orbit.
  antigravity: `<ellipse cx="64" cy="88" rx="40" ry="12" fill="none" stroke="#8AB4F8" stroke-width="6"/><path d="M64 96 V26 M44 46 L64 26 L84 46" fill="none" stroke="${FG}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Ring crossed by a slash.
  grok: `<circle cx="64" cy="64" r="34" fill="none" stroke="${FG}" stroke-width="8"/><path d="M30 98 L98 30" stroke="#B8B8C8" stroke-width="9" stroke-linecap="round"/>`,
  // Wave with a dot.
  muse: `<path d="M20 70 Q36 40 52 64 T84 60 T108 52" fill="none" stroke="#C792EA" stroke-width="9" stroke-linecap="round"/><circle cx="64" cy="92" r="7" fill="${FG}"/>`,
};

/** Agent keys in match order (the more specific name first) with their accepted spellings. */
const AGENT_KEYS: Array<[string, string[]]> = [
  ["claude-code", ["claude-code", "claudecode"]],
  ["claude", ["claude"]],
  ["codex", ["codex"]],
  ["cursor", ["cursor"]],
  ["openclaw", ["openclaw", "open-claw"]],
  ["hermes", ["hermes"]],
  ["opencode", ["opencode", "open-code"]],
  ["antigravity", ["antigravity", "anti-gravity"]],
  ["grok", ["grok"]],
  ["muse", ["muse"]],
];

/** Lower-case slug: "Claude Code" -> "claude-code", "OpenCode Go" -> "opencode-go". */
export function agentSlug(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The built-in icon key for a known AI agent name (exact slug or slug prefix + "-"), else null. */
export function agentIconKey(name: string): string | null {
  const slug = agentSlug(name);
  if (!slug) return null;
  for (const [key, spellings] of AGENT_KEYS) {
    if (spellings.some((s) => slug === s || slug.startsWith(`${s}-`))) return key;
  }
  return null;
}

export function agentIconSvg(key: string): string | null {
  const glyph = AGENT_GLYPHS[key];
  if (!glyph) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#1B1B1E"/>${glyph}</svg>`;
}

/** Every built-in agent key (tests, doctor). */
export const AGENT_ICON_KEYS: readonly string[] = AGENT_KEYS.map(([k]) => k);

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
  /** How long a scan of bot.json files is reused (ms). */
  ttlMs?: number;
  now?: () => number;
}

export function resolveBotsDir(env: Record<string, string | undefined> = process.env): string {
  return env.SWIPEDECK_ORCA_BOTS_DIR || join(homedir(), ".orca", "bots");
}

export function resolveAssetsDir(env: Record<string, string | undefined> = process.env): string {
  return env.SWIPEDECK_ORCA_ASSETS_DIR || DEFAULT_ORCA_ASSETS_DIR;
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

  constructor(opts: BotAvatarsOptions = {}) {
    this.botsDir = opts.botsDir ?? resolveBotsDir();
    this.assetsDir = opts.assetsDir ?? resolveAssetsDir();
    this.ttlMs = opts.ttlMs ?? 30_000;
    this.now = opts.now ?? Date.now;
  }

  /** Re-reads bot.json files and the mascot list when the cache is older than the TTL. */
  refresh(force = false): void {
    const t = this.now();
    if (!force && t - this.scannedAt < this.ttlMs) return;
    this.scannedAt = t;
    this.configs = this.scanBots();
    this.mascotFiles = this.scanMascots();
    this.assets.clear();
  }

  private scanBots(): Map<string, BotAvatarConfig> {
    const out = new Map<string, BotAvatarConfig>();
    const root = realDir(this.botsDir);
    if (!root) return out;
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      return out;
    }
    for (const slug of names.sort()) {
      if (slug.startsWith(".")) continue;
      const dir = join(root, slug);
      try {
        const st = lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
      } catch {
        continue;
      }
      const file = join(dir, "bot.json");
      if (!regularFile(file, MAX_BOT_JSON_BYTES)) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const name = typeof r.name === "string" && r.name.trim() && r.name.length <= 64 ? r.name.trim() : slug;
      const avatar = typeof r.avatar === "string" && r.avatar.length <= 200 ? r.avatar : null;
      const cfg: BotAvatarConfig = { name, avatar, avatarColor: validColor(r.avatarColor), dir };
      const key = name.toLowerCase();
      if (!out.has(key)) out.set(key, cfg);
      if (!out.has(slug.toLowerCase())) out.set(slug.toLowerCase(), cfg);
    }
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
  asset(name: string): AvatarAsset {
    this.refresh();
    const key = name.toLowerCase();
    const hit = this.assets.get(key);
    if (hit) return hit;
    const built = this.build(name);
    this.assets.set(key, built);
    return built;
  }

  /** Built-in icon for a known AI agent name, or null. */
  private agentAsset(name: string): AvatarAsset | null {
    const key = agentIconKey(name);
    const svg = key ? agentIconSvg(key) : null;
    return svg ? svgAsset("agent", AGENT_ICON_BG, svg) : null;
  }

  private build(name: string): AvatarAsset {
    const cfg = this.configs.get(name.toLowerCase());
    if (!cfg) return this.agentAsset(name) ?? svgAsset("fallback", DEFAULT_AVATAR_BG, fallbackSvg(name));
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
      for (const u of UPLOADS) {
        const path = join(cfg.dir, u.file);
        if (!regularFile(path, MAX_UPLOAD_BYTES)) continue;
        try {
          const body = new Uint8Array(readFileSync(path));
          if (body.byteLength <= MAX_UPLOAD_BYTES && u.magic(body)) return { kind: "upload", color: cfg.avatarColor, contentType: u.mime, body, hash: hashOf(body) };
        } catch {
          continue;
        }
      }
    }
    return this.agentAsset(cfg.name) ?? this.agentAsset(name) ?? svgAsset("fallback", cfg.avatarColor, fallbackSvg(cfg.name));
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
export function serveBotAvatar(rawParam: string, avatars: BotAvatars, baseHeaders: Record<string, string>): Response {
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
  const a = avatars.asset(name);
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
