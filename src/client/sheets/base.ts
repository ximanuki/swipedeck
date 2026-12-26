// Shared bottom-sheet plumbing: every scrim opens through showSheet / closes through hideSheet,
// and backdrop taps go through the one bindBackdropDismiss helper (src/client/backdrop.ts).

import { hideLayer, showLayer } from "../overlay-stack";
import { playSheet, revealParent } from "../choreography";
import { markBackdropOpened } from "../backdrop";
import { $ } from "../dom";
import { t } from "../i18n";
import type { Fx } from "../fx";

let fx: Pick<Fx, "sheetOpen"> = { sheetOpen: () => {} };
let drawerOpen: () => boolean = () => false;
const modal = new Set<HTMLElement>();
const dismiss = new WeakMap<HTMLElement, () => void>();
let settingsBackdrop: HTMLElement | null = null;

export function initSheets(opts: { fx: Pick<Fx, "sheetOpen">; drawerOpen: () => boolean }): void {
  fx = opts.fx;
  drawerOpen = opts.drawerOpen;
}

/** Registers a backdrop; the settings sheet dims the deck instead of hiding it (body.settings-open). */
export function registerSheet(b: HTMLElement, kind: "modal" | "settings" = "modal", close?: () => void): HTMLElement {
  if (close) dismiss.set(b, close);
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
  showLayer(b, dismiss.get(b) ?? (() => hideSheet(b)));
  if (wasHidden && b.firstElementChild) playSheet(b.firstElementChild as HTMLElement);
  if (settingsBackdrop && !settingsBackdrop.hidden && b !== settingsBackdrop) {
    const back = b.querySelector<HTMLButtonElement>(".dr-head [id$=Close]");
    if (back) {
      back.dataset.returnSettings = "true";
      back.dataset.closeLabel = back.textContent ?? "";
      back.textContent = t("detail.back");
      back.setAttribute("aria-label", t("detail.back"));
    }
  }
  if (b === settingsBackdrop) document.body.classList.add("settings-open");
  else document.body.classList.add("sheet-open");
}

const hiddenListeners = new Set<() => void>();

/** Registers a callback that runs after any sheet hides (e.g. to surface deferred work once idle). */
export function onSheetHidden(cb: () => void): void {
  hiddenListeners.add(cb);
}

export function hideSheet(b: HTMLElement): void {
  const leaving = !b.hidden;
  b.hidden = true;
  hideLayer(b);
  if (leaving && typeof document !== "undefined" && typeof document.querySelector === "function" && b.isConnected) revealParent();
  const back = b.querySelector?.<HTMLButtonElement>("[data-return-settings]");
  if (back) {
    back.textContent = back.dataset.closeLabel ?? t("drawer.close");
    back.setAttribute("aria-label", t(back.dataset.i18nAria ?? "drawer.close"));
    delete back.dataset.closeLabel;
    delete back.dataset.returnSettings;
  }
  for (const cb of hiddenListeners) cb();
  if (b === settingsBackdrop) {
    $("openSettings").setAttribute("aria-expanded", "false");
    $("openSettings").classList.remove("is-active");
    document.body.classList.remove("settings-open");
  }
  if (!modalSheetOpen() && !drawerOpen()) document.body.classList.remove("sheet-open");
}
