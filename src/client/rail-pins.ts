// Bot rail pinning UI: direct reorder / hold and release / right-click / keyboard menu on rail
// bots and pin glyph helper. DOM is built with createElement / textContent only.

import { overlays } from "./overlay-stack";
import { t } from "./i18n";
import { icon } from "./icons";

/** Android-standard long-press duration on the bot rail so slow taps still open the chat. */
export const RAIL_LONG_PRESS_MS = 420;
/** Finger movement beyond this radius cancels the long-press timer (lets the rail scroll cleanly). */
export const RAIL_LONG_PRESS_SLOP_PX = 8;
/** Vertical slide past this distance after arming cancels the stationary hold instead of opening the menu. */
export const RAIL_LONG_PRESS_VERTICAL_CANCEL_PX = 48;
const MOUSE_DRAG_PX = 6;
const DRAG_HOLD_HEARTBEAT_MS = 2000;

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
  reorder(from: string, to: string): void;
  openChat(bot: string): void;
  displayName(bot: string): string;
  /** Refreshes the rail hold timestamp so long drags (>8s) are never interrupted by a rebuild. */
  keepAlive?(): void;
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
const installedCancels = new WeakMap<HTMLElement, () => void>();

export function cancelRailPress(ledbar?: HTMLElement | null): void {
  const target = ledbar ?? (typeof document !== "undefined" ? document.getElementById("ledbar") : null);
  if (target) installedCancels.get(target)?.();
}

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
    if (e.detail === 0 || nowMs() > swallowUntil) return;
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

type RailPress = {
  id: number;
  mouse: boolean;
  btn: HTMLElement;
  x: number;
  y: number;
  ready: boolean;
  hostDialog: HTMLDialogElement | null;
  drag?: ReturnType<typeof startDrag>;
};

/** Keep the touched node attached. Only move its neighbours across it, so touch
 * delivery and focus survive a live preview, even inside the queue dialog. */
function startDrag(rail: HTMLElement, btn: HTMLElement) {
  const parent = btn.parentElement;
  if (!btn.isConnected || !parent) return undefined;
  const group = [...parent.querySelectorAll<HTMLElement>(":scope > button.led[data-bot]")];
  const from = group.indexOf(btn);
  if (from < 0) return undefined;
  let target = from;
  let frame = 0;
  const bounds = rail.getBoundingClientRect();
  const initialScroll = rail.scrollLeft;
  const slots = group.map(el => el.getBoundingClientRect());
  btn.dataset.railDrag = "moving";

  function preview(index: number) {
    if (!btn.isConnected) return;
    while (target < index) {
      const next = btn.nextElementSibling;
      if (!next) break;
      btn.before(next);
      target++;
    }
    while (target > index) {
      const prev = btn.previousElementSibling;
      if (!prev) break;
      btn.after(prev);
      target--;
    }
  }

  function move(x: number) {
    cancelAnimationFrame(frame);
    if (!btn.isConnected || !btn.parentElement) return;
    const local = x + rail.scrollLeft - initialScroll;
    const first = slots[0]!, last = slots[slots.length - 1]!;
    // A drop on ALL or the other group restores the original order.
    if (local < first.left || (btn.dataset.pinned && local > last.right)) {
      preview(from);
      return;
    }
    const index = slots.findIndex(slot => local < slot.right);
    preview(index < 0 ? slots.length - 1 : index);
    const edge = 32;
    const delta = Math.max(0, x - bounds.right + edge) - Math.max(0, bounds.left + edge - x);
    if (!delta) return;
    frame = requestAnimationFrame(() => {
      if (!btn.isConnected) return;
      const before = rail.scrollLeft;
      rail.scrollBy({ left: Math.sign(delta) * Math.min(6, Math.ceil(Math.abs(delta) / 5)), behavior: "instant" });
      if (before !== rail.scrollLeft) move(x);
    });
  }

  return {
    move,
    finish(commit: boolean) {
      cancelAnimationFrame(frame);
      if (!commit || target === from || !btn.isConnected) {
        preview(from);
        return;
      }
      return group[target]?.dataset.bot;
    },
  };
}

/** Before arming, leave native panning and taps entirely to the browser. */
export function installRailLongPress(ledbar: HTMLElement, hooks: RailPinMenuHooks, vibrate: () => void): void {
  installedHooks.set(ledbar, { hooks, vibrate });
  if (ledbar.dataset.pinLongPress === "on") return;
  ledbar.dataset.pinLongPress = "on";

  let timer: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let press: RailPress | null = null;
  let swallowPointerId: number | null = null;
  const chip = (e: Event) => e.target instanceof Element ? e.target.closest<HTMLElement>("button.led[data-bot]") : null;
  const current = () => installedHooks.get(ledbar)!;

  function startHeartbeat(): void {
    if (heartbeat !== undefined) return;
    current().hooks.keepAlive?.();
    heartbeat = setInterval(() => {
      if (!press || !press.btn.isConnected) {
        finish(false);
        return;
      }
      current().hooks.keepAlive?.();
    }, DRAG_HOLD_HEARTBEAT_MS);
  }

  function onPressKeyDown(e: KeyboardEvent): void {
    if (!press || e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  }

  function onPressHostClose(): void {
    finish(false);
  }

  function onPressHostCancel(e: Event): void {
    if (!press) return;
    if (press.ready || press.drag) e.preventDefault();
    finish(false);
  }

  function finish(commit: boolean, fromCancel = false) {
    const p = press;
    if (!p) return;
    press = null;
    clearTimeout(timer);
    timer = undefined;
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    window.removeEventListener("keydown", onPressKeyDown, true);
    if (p.hostDialog) {
      p.hostDialog.removeEventListener("close", onPressHostClose);
      p.hostDialog.removeEventListener("cancel", onPressHostCancel);
    }
    delete p.btn.dataset.railDrag;
    const connected = p.btn.isConnected;
    const effectiveCommit = commit && connected;
    const to = p.drag?.finish(effectiveCommit);
    if (!p.ready && !p.drag) return;
    swallowNextClick();
    if (!effectiveCommit && !fromCancel) swallowPointerId = p.id;
    if (to) current().hooks.reorder(p.btn.dataset.bot!, to);
    else if (effectiveCommit && !p.drag && connected) openRailPinMenu(p.btn, p.btn.dataset.bot!, current().hooks);
  }

  installedCancels.set(ledbar, () => finish(false));

  ledbar.addEventListener("dragstart", e => e.preventDefault());
  ledbar.addEventListener("pointerdown", e => {
    swallowPointerId = null;
    finish(false);
    const btn = chip(e);
    if (!btn || !e.isPrimary || e.button !== 0) return;
    // macOS Ctrl+click delivers pointerdown(button=0, ctrlKey=true) before contextmenu.
    if (e.pointerType === "mouse" && e.ctrlKey) return;
    const hostDialog = btn.closest<HTMLDialogElement>("dialog[open]");
    press = { id: e.pointerId, mouse: e.pointerType === "mouse", x: e.clientX, y: e.clientY, btn, ready: false, hostDialog };
    window.addEventListener("keydown", onPressKeyDown, true);
    if (hostDialog) {
      hostDialog.addEventListener("close", onPressHostClose);
      hostDialog.addEventListener("cancel", onPressHostCancel);
    }
    if (press.mouse) return;
    timer = setTimeout(() => {
      if (!press || !btn.isConnected) {
        finish(false);
        return;
      }
      press.ready = true;
      btn.dataset.railDrag = "ready";
      startHeartbeat();
      current().vibrate();
    }, RAIL_LONG_PRESS_MS);
  }, { passive: true });

  // Changing touch-action after pointerdown cannot stop an Android pan. Cancel
  // the first native touchmove only after the hold has won this gesture.
  ledbar.addEventListener("touchmove", e => {
    if (e.touches.length > 1) finish(false);
    if (press?.ready && e.cancelable) e.preventDefault();
  }, { passive: false });

  window.addEventListener("pointermove", e => {
    const p = press;
    if (!p || p.id !== e.pointerId) return;
    if (!p.btn.isConnected) {
      finish(false);
      return;
    }
    const dx = Math.abs(e.clientX - p.x);
    const dy = Math.abs(e.clientY - p.y);
    const distance = Math.hypot(dx, dy);
    if (!p.mouse && !p.ready) {
      if (distance >= RAIL_LONG_PRESS_SLOP_PX) finish(false);
      return;
    }
    if (!p.drag) {
      if (!p.mouse && p.ready && dy > RAIL_LONG_PRESS_VERTICAL_CANCEL_PX) {
        finish(false);
        return;
      }
      if (p.mouse ? distance < MOUSE_DRAG_PX : dx < RAIL_LONG_PRESS_SLOP_PX) return;
      p.drag = startDrag(ledbar, p.btn);
      if (!p.drag) {
        finish(false);
        return;
      }
      startHeartbeat();
    }
    current().hooks.keepAlive?.();
    p.drag.move(e.clientX);
  }, { passive: true, capture: true });
  window.addEventListener("pointerup", e => {
    if (swallowPointerId === e.pointerId) {
      swallowPointerId = null;
      swallowNextClick();
    }
    if (press?.id === e.pointerId) finish(true);
  }, true);
  window.addEventListener("pointercancel", e => {
    if (swallowPointerId === e.pointerId) swallowPointerId = null;
    if (press?.id === e.pointerId) finish(false, true);
  }, true);
  window.addEventListener("blur", () => finish(false));
  ledbar.addEventListener("scroll", () => {
    if (!press?.drag) finish(false);
  }, { passive: true });

  ledbar.addEventListener("contextmenu", e => {
    e.preventDefault();
    const pt = (e as PointerEvent).pointerType;
    if (pt === "touch" || pt === "pen" || railPinMenuOpen()) return;
    if (press) {
      if (!press.mouse || press.drag) return;
      finish(false);
    }
    const btn = chip(e);
    if (btn) openRailPinMenu(btn, btn.dataset.bot!, current().hooks, true);
  });

  ledbar.addEventListener("keydown", e => {
    if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
    const btn = chip(e);
    if (!btn) return;
    e.preventDefault();
    openRailPinMenu(btn, btn.dataset.bot!, current().hooks, true);
  });
}
