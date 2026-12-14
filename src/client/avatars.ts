// Bot pictures: Orca mascots, official AI agent logos (theme-aware via ?theme=light|dark),
// and fallback initial tiles, served same-origin by /api/bot-avatar/<name>.
// The server answers every valid name with an image (mascot, upload, emoji, official agent icon,
// or an initial tile), so an <img> here never shows a broken picture.

import type { BotAvatarInfo, BotAvatarKind, BotStatus } from "../shared/types";

export type AvatarTheme = "dark" | "light";

const known = new Map<string, BotAvatarInfo>();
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

/** Re-points mounted theme-aware agent avatars when the user toggles Light/Dark mode. */
export function refreshAgentAvatars(theme: AvatarTheme = currentAvatarTheme()): void {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  const imgs = document.querySelectorAll<HTMLImageElement>("img.bot-av[data-bot]");
  for (const img of imgs) {
    const kind = img.dataset.kind;
    if (kind && kind !== "agent") continue;
    const name = img.dataset.bot;
    if (!name) continue;
    const next = avatarUrl(name, theme);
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
  for (const img of document.querySelectorAll<HTMLImageElement>("img.bot-av[data-bot]")) {
    const name = img.dataset.bot;
    const info = name && known.get(name);
    if (!name || !info) continue; // a pending reply may already have left the queue
    img.dataset.kind = info.avatarKind;
    const next = avatarUrl(name);
    if (img.getAttribute("src") !== next) img.src = next;
  }
}

export function avatarUrl(name: string, theme: AvatarTheme = currentAvatarTheme()): string {
  const hit = known.get(name);
  const base = hit?.avatarUrl ?? `/api/bot-avatar/${encodeURIComponent(name)}`;
  const kind: BotAvatarKind | undefined = hit?.avatarKind;
  // Orca mascots, uploads, emojis, and pastel fallbacks are theme-independent; official agent icons adapt to Light/Dark.
  if (kind && kind !== "agent") return base;
  return appendTheme(base, theme);
}

/**
 * A decorative bot picture. `cls` sets the size (bot-av-rail / -card / -sheet / -mini / -hist / -qz).
 * `stacked` pictures overlap each other (ALL cluster) and carry no alt, only aria-hidden.
 */
export function avatarImg(name: string, cls: string, stacked = false): HTMLImageElement {
  bindThemeSync();
  const img = document.createElement("img");
  img.className = `bot-av ${cls}`;
  img.src = avatarUrl(name);
  if (!stacked) img.alt = "";
  img.setAttribute("aria-hidden", "true");
  img.decoding = "async";
  img.draggable = false;
  img.dataset.bot = name;
  const kind = known.get(name)?.avatarKind;
  if (kind) img.dataset.kind = kind;
  return img;
}

/** Puts (or replaces) the bot picture at the start of a sheet header. */
export function setSheetAvatar(header: Element | null, name: string | null | undefined): void {
  if (!header) return;
  header.querySelector(":scope > .bot-av")?.remove();
  if (name) header.prepend(avatarImg(name, "bot-av-sheet"));
}
