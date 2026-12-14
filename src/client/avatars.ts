// Bot pictures & display-name resolution: user-customized avatars/names (from rail-prefs overrides),
// Orca mascots, official AI agent logos (theme-aware via ?theme=light|dark), and fallback initial tiles.
// Never uses innerHTML; custom avatar load errors fall back safely to the built-in avatar.

import {
  cloneOverrides,
  normalizeAgentKey,
  resolveCustomAvatarUrl,
  resolveDisplayName,
  type RailAgentOverride,
} from "../shared/rail-prefs";
import type { BotAvatarInfo, BotAvatarKind, BotStatus } from "../shared/types";

export type AvatarTheme = "dark" | "light";

const known = new Map<string, BotAvatarInfo>();
let overridesMap: Record<string, RailAgentOverride> = {};
/** In-memory local avatar overrides used strictly in isolated demo mode (never touches server disk). */
const demoLocalAvatars = new Map<string, string>();
let themeListenerBound = false;

/** Active UI surface polarity for theme-aware official AI agent logos. */
export function currentAvatarTheme(): AvatarTheme {
  if (typeof document === "undefined") return "dark";
  const personal = document.body?.dataset;
  if (personal?.ownBg !== undefined) return personal.ownDark !== undefined ? "dark" : "light";
  const ds = document.documentElement?.dataset;
  if (ds?.surface === "dark" || ds?.surface === "light") return ds.surface;
  if (ds?.mode === "light") return "light";
  if (ds?.mode === "dark") return "dark";
  return "dark";
}

function appendTheme(url: string, theme: AvatarTheme): string {
  const cleaned = url.replace(/([?&])theme=(?:light|dark)(?:&|$)/, (_, sep: string) => (sep === "?" ? "?" : "&")).replace(/[?&]$/, "");
  const sep = cleaned.includes("?") ? "&" : "?";
  return `${cleaned}${sep}theme=${theme}`;
}

function bindThemeSync(): void {
  if (themeListenerBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  themeListenerBound = true;
  window.addEventListener("swipedeck:prefs", () => {
    refreshAgentAvatars();
  });
}

/** Returns user-customized display name for `name` if set, else the original `name` (plain text only). */
export function resolveAgentDisplayName(name: string): string {
  return resolveDisplayName(name, overridesMap);
}

/** Returns true when a custom avatar image (server or demo-local) is currently active for `name`. */
export function hasCustomAgentAvatar(name: string): boolean {
  const key = normalizeAgentKey(name);
  if (demoLocalAvatars.has(key)) return true;
  return resolveCustomAvatarUrl(name, overridesMap) !== null;
}

/** Built-in default avatar URL for `name` (ignoring user custom avatar overrides; used as onerror fallback). */
export function defaultAvatarUrl(name: string, theme: AvatarTheme = currentAvatarTheme()): string {
  const hit = known.get(name);
  const base = hit?.avatarUrl ?? `/api/bot-avatar/${encodeURIComponent(name)}`;
  const kind: BotAvatarKind | undefined = hit?.avatarKind;
  if (kind && kind !== "agent") return base;
  return appendTheme(base, theme);
}

export function avatarUrl(name: string, theme: AvatarTheme = currentAvatarTheme()): string {
  const key = normalizeAgentKey(name);
  const demoUrl = demoLocalAvatars.get(key);
  if (demoUrl) return demoUrl;
  const custom = resolveCustomAvatarUrl(name, overridesMap);
  if (custom) return custom;
  return defaultAvatarUrl(name, theme);
}

function syncMountedAvatars(): void {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const theme = currentAvatarTheme();
  for (const img of document.querySelectorAll<HTMLImageElement>("img.bot-av[data-bot]")) {
    const name = img.dataset.bot;
    if (!name) continue;
    const isCustom = hasCustomAgentAvatar(name);
    delete img.dataset.customFallback;
    if (isCustom) {
      img.dataset.kind = "custom";
    } else {
      const info = known.get(name);
      if (info) img.dataset.kind = info.avatarKind;
      else delete img.dataset.kind;
    }
    const next = avatarUrl(name, theme);
    if (img.getAttribute("src") !== next) img.src = next;
  }
}

/** Applies persisted or local per-agent displayName / avatarId overrides and updates mounted avatars in place. */
export function setAgentOverrides(overrides: Readonly<Record<string, RailAgentOverride>> | undefined): void {
  overridesMap = cloneOverrides(overrides) ?? {};
  syncMountedAvatars();
}

/** Demo-mode only: binds or clears a local data URL avatar without touching the server. */
export function setDemoLocalAvatar(name: string, dataUrl: string | null): void {
  const key = normalizeAgentKey(name);
  if (!key) return;
  if (dataUrl) demoLocalAvatars.set(key, dataUrl);
  else demoLocalAvatars.delete(key);
  syncMountedAvatars();
}

/** Re-points mounted theme-aware agent avatars when the user toggles Light/Dark mode. */
export function refreshAgentAvatars(theme: AvatarTheme = currentAvatarTheme()): void {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const imgs = document.querySelectorAll<HTMLImageElement>("img.bot-av[data-bot]");
  for (const img of imgs) {
    const kind = img.dataset.kind;
    if (kind && kind !== "agent") continue;
    const name = img.dataset.bot;
    if (!name) continue;
    const next = img.dataset.customFallback === "1" ? defaultAvatarUrl(name, theme) : avatarUrl(name, theme);
    if (img.getAttribute("src") !== next) img.src = next;
  }
}

export function setAvatars(bots: BotStatus[], extra: Record<string, BotAvatarInfo> | undefined): void {
  known.clear();
  for (const [name, info] of Object.entries(extra ?? {})) known.set(name, info);
  for (const b of bots) if (b.avatarUrl) known.set(b.name, { avatarUrl: b.avatarUrl, avatarColor: b.avatarColor ?? "#b3dbf4", avatarKind: b.avatarKind ?? "fallback" });

  // A user may change an avatar without editing their question. Update
  // existing images in place so a queue refresh never cancels a hold.
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const theme = currentAvatarTheme();
  for (const img of document.querySelectorAll<HTMLImageElement>("img.bot-av[data-bot]")) {
    const name = img.dataset.bot;
    if (!name) continue;
    if (hasCustomAgentAvatar(name) && img.dataset.customFallback !== "1") {
      img.dataset.kind = "custom";
      const nextCustom = avatarUrl(name, theme);
      if (img.getAttribute("src") !== nextCustom) img.src = nextCustom;
      continue;
    }
    const info = known.get(name);
    if (!info) continue; // a pending reply may already have left the queue
    img.dataset.kind = info.avatarKind;
    const next = defaultAvatarUrl(name, theme);
    if (img.getAttribute("src") !== next) img.src = next;
  }
}

/**
 * A decorative bot picture. `cls` sets the size (bot-av-rail / -card / -sheet / -mini / -hist / -qz).
 * `stacked` pictures overlap each other (ALL cluster) and carry no alt, only aria-hidden.
 * If a custom avatar image fails to load, falls back cleanly to the built-in default avatar.
 */
export function avatarImg(name: string, cls: string, stacked = false): HTMLImageElement {
  bindThemeSync();
  const img = document.createElement("img");
  img.className = `bot-av ${cls}`;
  const isCustom = hasCustomAgentAvatar(name);
  img.src = avatarUrl(name);
  if (!stacked) img.alt = "";
  img.setAttribute("aria-hidden", "true");
  img.decoding = "async";
  img.draggable = false;
  img.dataset.bot = name;
  const kind = isCustom ? "custom" : known.get(name)?.avatarKind;
  if (kind) img.dataset.kind = kind;
  img.addEventListener("error", () => {
    if (img.dataset.kind !== "custom" || img.dataset.customFallback === "1") return;
    img.dataset.customFallback = "1";
    const fallbackKind = known.get(name)?.avatarKind;
    if (fallbackKind) img.dataset.kind = fallbackKind;
    else delete img.dataset.kind;
    img.src = defaultAvatarUrl(name);
  });
  return img;
}

/** Puts (or replaces) the bot picture at the start of a sheet header. */
export function setSheetAvatar(header: Element | null, name: string | null | undefined): void {
  if (!header) return;
  header.querySelector(":scope > .bot-av")?.remove();
  if (name) header.prepend(avatarImg(name, "bot-av-sheet"));
}
