// Bot rail pinning UI: long-press (500ms, 10px move cancel) / right-click / keyboard menu on rail
// bots and pin glyph helper. DOM is built with createElement / textContent only.

import { overlays } from "./overlay-stack";
import { t } from "./i18n";
import { icon } from "./icons";

/** Android-standard long-press duration on the bot rail so slow taps still open the chat. */
export const RAIL_LONG_PRESS_MS = 500;
/** Finger movement beyond this radius cancels the long-press timer (lets the rail scroll cleanly). */
export const RAIL_LONG_PRESS_SLOP_PX = 10;

export function pinGlyph(className: string, off = false): SVGSVGElement {
  const svg = icon(off ? "pinOff" : "pin");
  svg.setAttribute("class", "line-icon " + className);
  return svg;
}

export interface RailPinMenuHooks {
  /** The rail must not be rebuilt while the menu is open (it is anchored to the pressed bot). */
  setOpen(open: boolean, pinChanged?: boolean): void;
  isPinned(bot: string): boolean;
  togglePin(bot: string): void;
  openChat(bot: string): void;
  displayName(bot: string): string;
}

let menuEls: {
  scrim: HTMLElement;
  spot: HTMLElement;
  card: HTMLElement;
  restore: HTMLElement | null;
  hostDialog: HTMLDialogElement | null;
} | null = null;
let activeHooks: RailPinMenuHooks | null = null;
const installedHooks = new WeakMap<HTMLElement, { hooks: RailPinMenuHooks; vibrate: () => void }>();

const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
let swallowUntil = 0;
let clickGuardInstalled = false;

/**
 * Suppresses the single synthetic click that mobile browsers emit on touchEnd after a scrim
 * pointerdown closes the menu (prevents tap-through to underlying buttons/rows). Automatically
 * disarms on the next pointerdown or after `ms` so platforms that emit no click never lose a tap.
 */
function ensureScrimClickGuard(): void {
  if (clickGuardInstalled) return;
  clickGuardInstalled = true;
  window.addEventListener("click", (e) => {
    if (nowMs() > swallowUntil) return;
    swallowUntil = 0;
    if (menuEls && e.target instanceof Node && menuEls.card.contains(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener("pointerdown", () => {
    if (swallowUntil > 0) swallowUntil = 0;
  }, true);
}

function swallowNextClick(ms = 800): void {
  ensureScrimClickGuard();
  swallowUntil = nowMs() + ms;
}

export function railPinMenuOpen(): boolean {
  return menuEls !== null;
}

function onHostDialogClose(): void {
  closeRailPinMenu(false);
}

function onHostDialogCancel(e: Event): void {
  if (!menuEls) return;
  // Close only the pin menu on the first Escape press while inside an open Top Layer <dialog>.
  e.preventDefault();
  closeRailPinMenu();
}

export function closeRailPinMenu(returnFocus = true, pinChanged = false): void {
  const els = menuEls;
  if (!els) return;
  menuEls = null;
  overlays.remove(els.card);
  if (els.hostDialog) {
    els.hostDialog.removeEventListener("close", onHostDialogClose);
    els.hostDialog.removeEventListener("cancel", onHostDialogCancel);
  }
  els.scrim.remove();
  els.spot.remove();
  els.card.remove();
  document.removeEventListener("keydown", onMenuKey, true);
  window.removeEventListener("resize", onViewportMove);
  if (returnFocus && els.restore?.isConnected) els.restore.focus({ preventScroll: true });
  activeHooks?.setOpen(false, pinChanged);
}

function onViewportMove(): void {
  closeRailPinMenu(false);
}

function onMenuKey(e: KeyboardEvent): void {
  if (!menuEls) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeRailPinMenu();
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const items = Array.from(menuEls.card.querySelectorAll<HTMLButtonElement>("button"));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
    e.preventDefault();
    e.stopImmediatePropagation();
    next?.focus();
    return;
  }
  if (e.key === "Tab") {
    const items = Array.from(menuEls.card.querySelectorAll<HTMLButtonElement>("button"));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    e.stopImmediatePropagation();
    items[(at + (e.shiftKey ? items.length - 1 : 1)) % items.length]?.focus();
    return;
  }
  const inMenu = e.target instanceof Node && menuEls.card.contains(e.target);
  if (inMenu && (e.key === "Enter" || e.key === " " || e.key === "Spacebar")) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat && e.target instanceof HTMLElement) e.target.click();
    return;
  }
  // Keep every other key (ArrowRight/Left, digits, '/', Cmd+K, Cmd+Z, etc.) from reaching the deck.
  e.stopImmediatePropagation();
  if (!e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
  } else if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "z")) {
    e.preventDefault();
  }
}

export function openRailPinMenu(btn: HTMLElement, bot: string, hooks: RailPinMenuHooks, viaKeyboard = false): void {
  closeRailPinMenu(false);
  activeHooks = hooks;
  hooks.setOpen(true);

  const r = btn.getBoundingClientRect();
  const pinned = hooks.isPinned(bot);
  const hostDialog = btn.closest<HTMLDialogElement>("dialog[open]");
  const host: HTMLElement = hostDialog ?? document.body;

  const scrim = document.createElement("div");
  scrim.className = "rail-pin-scrim";
  scrim.setAttribute("data-testid", "rail-pin-scrim");

  const spot = document.createElement("div");
  spot.className = "rail-pin-spot";
  spot.setAttribute("aria-hidden", "true");

  const card = document.createElement("div");
  card.className = "rail-pin-menu";
  card.setAttribute("role", "menu");
  card.setAttribute("aria-label", hooks.displayName(bot));
  card.setAttribute("data-testid", "rail-pin-menu");

  const makeItem = (label: string, glyph: SVGSVGElement, act: () => void, testid: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.setAttribute("data-testid", testid);
    const s = document.createElement("span");
    s.textContent = label;
    b.append(glyph, s);
    b.addEventListener("click", act);
    return b;
  };

  const head = document.createElement("div");
  head.className = "rail-pin-menu-head";
  head.setAttribute("aria-hidden", "true");
  head.textContent = hooks.displayName(bot);

  const chatGlyph = icon("message");
  chatGlyph.classList.add("rail-pin-menu-icon");

  card.append(
    head,
    makeItem(pinned ? t("rail.pin.unpin") : t("rail.pin.pin"), pinGlyph("rail-pin-menu-icon", pinned), () => {
      hooks.togglePin(bot);
      closeRailPinMenu(true, true);
    }, "rail-pin-toggle"),
    makeItem(t("rail.pin.openChat"), chatGlyph, () => {
      closeRailPinMenu(false);
      hooks.openChat(bot);
    }, "rail-pin-open"),
  );

  scrim.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeRailPinMenu(false);
    swallowNextClick();
  });
  scrim.addEventListener("contextmenu", (e) => e.preventDefault());
  card.addEventListener("contextmenu", (e) => e.preventDefault());
  host.append(scrim, spot, card);

  // Measure the fixed scrim rect so positioning stays exact even when a Top Layer <dialog>
  // establishes a fixed containing block (e.g. via backdrop-filter).
  const origin = scrim.getBoundingClientRect();
  const originWidth = origin.width || window.innerWidth;
  const originHeight = origin.height || window.innerHeight;
  const localLeft = r.left - origin.left;
  const localTop = r.top - origin.top;
  const localBottom = r.bottom - origin.top;

  Object.assign(spot.style, {
    left: `${localLeft}px`,
    top: `${localTop}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });

  // Align menu below the pressed bot (or above if needed), clamped inside the host bounds.
  const margin = 10;
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const left = Math.max(margin, Math.min(localLeft, originWidth - margin - cw));
  const belowTop = localBottom + 8;
  const top = belowTop + ch + margin <= originHeight
    ? belowTop
    : Math.max(margin, localTop - ch - 8);
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
  card.style.transformOrigin = `${Math.round(localLeft + r.width / 2 - left)}px ${top >= belowTop ? -8 : ch + 8}px`;

  menuEls = { scrim, spot, card, restore: btn, hostDialog };
  overlays.open(card, () => closeRailPinMenu());
  if (hostDialog) {
    hostDialog.addEventListener("close", onHostDialogClose);
    hostDialog.addEventListener("cancel", onHostDialogCancel);
  }
  document.addEventListener("keydown", onMenuKey, true);
  window.addEventListener("resize", onViewportMove);
  if (viaKeyboard) card.querySelector("button")?.focus({ preventScroll: true });
}

/**
 * Installs touch/pen long-press (500ms within 10px), mouse right-click, and keyboard context menu
 * handlers on `#ledbar`. Eats the post-long-press click and suppresses native contextmenu/callout.
 */
export function installRailLongPress(ledbar: HTMLElement, hooks: RailPinMenuHooks, vibrate: () => void): void {
  installedHooks.set(ledbar, { hooks, vibrate });
  if (ledbar.dataset.pinLongPress === "on") return;
  ledbar.dataset.pinLongPress = "on";

  let timer: ReturnType<typeof setTimeout> | null = null;
  let eatClickTimer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number; id: number } | null = null;
  let eatClick = false;

  const clearEatClickTimer = () => {
    if (eatClickTimer) clearTimeout(eatClickTimer);
    eatClickTimer = null;
  };
  const cancelTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    start = null;
  };
  const armEatClick = (autoReset = false) => {
    eatClick = true;
    clearEatClickTimer();
    if (autoReset) {
      eatClickTimer = setTimeout(() => {
        eatClickTimer = null;
        eatClick = false;
      }, 400);
    }
  };
  const endPress = () => {
    cancelTimer();
    if (eatClick) {
      // Clear stale click suppression if no synthetic click follows a released long-press.
      armEatClick(true);
    }
  };

  ledbar.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>("button.led[data-bot]") : null;
    if (!btn) return;
    cancelTimer();
    clearEatClickTimer();
    eatClick = false;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    timer = setTimeout(() => {
      timer = null;
      if (!start || !btn.isConnected) return;
      const current = installedHooks.get(ledbar);
      if (!current) return;
      eatClick = true;
      current.vibrate();
      openRailPinMenu(btn, btn.dataset.bot!, current.hooks);
    }, RAIL_LONG_PRESS_MS);
  }, { passive: true });

  ledbar.addEventListener("pointermove", (e) => {
    if (!start || e.pointerId !== start.id) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > RAIL_LONG_PRESS_SLOP_PX) cancelTimer();
  }, { passive: true });

  ledbar.addEventListener("pointerup", endPress, { passive: true });
  ledbar.addEventListener("pointercancel", endPress, { passive: true });
  ledbar.addEventListener("scroll", cancelTimer, { passive: true });

  // Capture: runs before the bot button's own click handler so long-press never opens the chat.
  ledbar.addEventListener("click", (e) => {
    if (!eatClick) return;
    eatClick = false;
    clearEatClickTimer();
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  ledbar.addEventListener("contextmenu", (e) => {
    // Suppress native context menu (including Android's 400ms long-press menu) anywhere on the rail.
    e.preventDefault();
    const pt = (e as PointerEvent).pointerType;
    // Touch and pen long-presses are handled solely by the 500ms timer so Android's 400ms OS
    // contextmenu cannot bypass RAIL_LONG_PRESS_MS or skip post-press click suppression.
    if (pt === "touch" || pt === "pen" || start !== null) return;
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>("button.led[data-bot]") : null;
    if (!btn) return;
    if (railPinMenuOpen()) return;
    const current = installedHooks.get(ledbar);
    if (!current) return;
    cancelTimer();
    armEatClick(true);
    const viaKeyboard = e.button === 0 && pt === "";
    openRailPinMenu(btn, btn.dataset.bot!, current.hooks, viaKeyboard || e.button === 2);
  });

  // Shift+F10 / ContextMenu key opens the pin menu for the focused rail bot.
  ledbar.addEventListener("keydown", (e) => {
    if (!(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) return;
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>("button.led[data-bot]") : null;
    if (!btn) return;
    const current = installedHooks.get(ledbar);
    if (!current) return;
    e.preventDefault();
    openRailPinMenu(btn, btn.dataset.bot!, current.hooks, true);
  });
}
