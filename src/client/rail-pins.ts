// Bot rail pinning UI: long-press (500ms, 10px move cancel) / right-click / keyboard menu on rail
// bots and pin glyph helper. DOM is built with createElement / textContent only.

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

let menuEls: { scrim: HTMLElement; spot: HTMLElement; card: HTMLElement; restore: HTMLElement | null } | null = null;
let activeHooks: RailPinMenuHooks | null = null;
const installedHooks = new WeakMap<HTMLElement, { hooks: RailPinMenuHooks; vibrate: () => void }>();

export function railPinMenuOpen(): boolean {
  return menuEls !== null;
}

export function closeRailPinMenu(returnFocus = true, pinChanged = false): void {
  const els = menuEls;
  if (!els) return;
  menuEls = null;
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
    e.stopPropagation();
    closeRailPinMenu();
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const items = Array.from(menuEls.card.querySelectorAll<HTMLButtonElement>("button"));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length];
    e.preventDefault();
    next?.focus();
    return;
  }
  if (e.key === "Tab") {
    const items = Array.from(menuEls.card.querySelectorAll<HTMLButtonElement>("button"));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    items[(at + (e.shiftKey ? items.length - 1 : 1)) % items.length]?.focus();
  }
}

export function openRailPinMenu(btn: HTMLElement, bot: string, hooks: RailPinMenuHooks, viaKeyboard = false): void {
  closeRailPinMenu(false);
  activeHooks = hooks;
  hooks.setOpen(true);

  const r = btn.getBoundingClientRect();
  const pinned = hooks.isPinned(bot);

  const scrim = document.createElement("div");
  scrim.className = "rail-pin-scrim";
  scrim.setAttribute("data-testid", "rail-pin-scrim");

  const spot = document.createElement("div");
  spot.className = "rail-pin-spot";
  spot.setAttribute("aria-hidden", "true");
  Object.assign(spot.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });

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
    closeRailPinMenu(false);
  });
  scrim.addEventListener("contextmenu", (e) => e.preventDefault());
  card.addEventListener("contextmenu", (e) => e.preventDefault());
  document.body.append(scrim, spot, card);

  // Align menu below the pressed bot, clamped inside the viewport.
  const margin = 10;
  const cw = card.offsetWidth;
  const left = Math.max(margin, Math.min(r.left, window.innerWidth - margin - cw));
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(r.bottom + 8)}px`;
  card.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px -8px`;

  menuEls = { scrim, spot, card, restore: btn };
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
  const endPress = () => {
    cancelTimer();
    if (eatClick) {
      clearEatClickTimer();
      // Clear stale click suppression if no synthetic click follows a released long-press.
      eatClickTimer = setTimeout(() => {
        eatClickTimer = null;
        eatClick = false;
      }, 400);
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
    // Suppress native context menu (including Android long-press menu) anywhere on the rail.
    e.preventDefault();
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>("button.led[data-bot]") : null;
    if (!btn) return;
    if (railPinMenuOpen()) return;
    const current = installedHooks.get(ledbar);
    if (!current) return;
    cancelTimer();
    const viaKeyboard = e.button === 0 && (e as PointerEvent).pointerType === "";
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
