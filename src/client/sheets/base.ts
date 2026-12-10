// Shared bottom-sheet plumbing: every scrim opens through showSheet / closes through hideSheet,
// and backdrop taps go through the one bindBackdropDismiss helper (src/client/backdrop.ts).

import { markBackdropOpened } from "../backdrop";
import { $ } from "../dom";
import type { Fx } from "../fx";

let fx: Pick<Fx, "sheetOpen"> = { sheetOpen: () => {} };
let drawerOpen: () => boolean = () => false;
const modal = new Set<HTMLElement>();
let settingsBackdrop: HTMLElement | null = null;

export function initSheets(opts: { fx: Pick<Fx, "sheetOpen">; drawerOpen: () => boolean }): void {
  fx = opts.fx;
  drawerOpen = opts.drawerOpen;
}

/** Registers a backdrop; the settings sheet dims the deck instead of hiding it (body.settings-open). */
export function registerSheet(b: HTMLElement, kind: "modal" | "settings" = "modal"): HTMLElement {
  if (kind === "settings") settingsBackdrop = b;
  else modal.add(b);
  return b;
}

export function modalSheetOpen(): boolean {
  for (const b of modal) if (!b.hidden) return true;
  return false;
}

export function sheetOpen(): boolean {
  return (!!settingsBackdrop && !settingsBackdrop.hidden) || modalSheetOpen();
}

export function showSheet(b: HTMLElement): void {
  const wasHidden = b.hidden;
  b.hidden = false;
  if (wasHidden) fx.sheetOpen();
  markBackdropOpened(b);
  if (b === settingsBackdrop) document.body.classList.add("settings-open");
  else document.body.classList.add("sheet-open");
}

const hiddenListeners = new Set<() => void>();

/** Registers a callback that runs after any sheet hides (e.g. to surface deferred work once idle). */
export function onSheetHidden(cb: () => void): void {
  hiddenListeners.add(cb);
}

export function hideSheet(b: HTMLElement): void {
  b.hidden = true;
  for (const cb of hiddenListeners) cb();
  if (b === settingsBackdrop) {
    $("openSettings").setAttribute("aria-expanded", "false");
    $("openSettings").classList.remove("is-active");
    document.body.classList.remove("settings-open");
  }
  if (!modalSheetOpen() && !drawerOpen()) document.body.classList.remove("sheet-open");
}
