// Bot pictures: Orca mascots and fallback initial tiles, served same-origin by /api/bot-avatar/<name>.
// The server answers every valid name with an image (mascot, upload, emoji or an initial
// tile), so an <img> here never shows a broken picture.

import type { BotAvatarInfo, BotStatus } from "../shared/types";

const known = new Map<string, BotAvatarInfo>();

export function setAvatars(bots: BotStatus[], extra: Record<string, BotAvatarInfo> | undefined): void {
  known.clear();
  for (const [name, info] of Object.entries(extra ?? {})) known.set(name, info);
  for (const b of bots) if (b.avatarUrl) known.set(b.name, { avatarUrl: b.avatarUrl, avatarColor: b.avatarColor ?? "#b3dbf4", avatarKind: b.avatarKind ?? "fallback" });
}

export function avatarUrl(name: string): string {
  return known.get(name)?.avatarUrl ?? `/api/bot-avatar/${encodeURIComponent(name)}`;
}

/**
 * A decorative bot picture. `cls` sets the size (bot-av-rail / -card / -sheet / -mini).
 * `stacked` pictures overlap each other (ALL cluster) and carry no alt, only aria-hidden.
 */
export function avatarImg(name: string, cls: string, stacked = false): HTMLImageElement {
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
