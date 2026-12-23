// The second half of a double press. Some controls vanish the moment they are pressed (the undo bar's
// 「今すぐ送る」 / 「取り消す」) and the next card's own button slides in under the finger, so a quick
// second press would decide a card nobody has read. For a moment after such a press, a repeated tap
// where that button was (or the same key, still held or pressed again) goes nowhere. Only the tap is
// dropped: a swipe or a press-and-hold that starts there is meant, and so is a press on the button next
// to it, on another key, or by script. One second later everything answers as usual.

/** A repeat this soon after the press belongs to it. */
export const DOUBLE_PRESS_MS = 700;
/** Each swallowed repeat keeps the guard up a little longer, so a rapid series never gets through. */
const TAIL_MS = 400;
/** How far outside the pressed button the second half may land, in CSS px. */
const NEAR_PX = 12;
/** Less travel than this is a tap (the same limit as the card gestures). */
const TAP_PX = 8;
/** A press held longer than this is no longer part of a rapid series. */
const SERIES_MS = 500;

let until = -Infinity;
let area = { left: 0, top: 0, right: 0, bottom: 0 };
let allowed: Element | null = null;
let keysArmed = false;
/** The Enter / Space that is still down and must not act again; "any" for the press that armed the guard. */
let heldKey: string | null = null;
/** A press that began as a possible second half; its release tells a tap from a swipe or a hold. */
let suspect: { id: number; x: number; y: number; at: number } | null = null;
let dropClick = false;
let bound = false;

const isPressKey = (key: string): boolean => key === "Enter" || key === " ";
const active = (): boolean => performance.now() < until;
const isAllowed = (e: Event): boolean => !!allowed?.isConnected && allowed.contains(e.target as Node | null);
const isNear = ({ clientX: x, clientY: y }: MouseEvent): boolean =>
  x >= area.left - NEAR_PX && x <= area.right + NEAR_PX && y >= area.top - NEAR_PX && y <= area.bottom + NEAR_PX;

function stop(e: Event): void {
  e.preventDefault();
  e.stopImmediatePropagation();
}

function swallow(e: Event): void {
  stop(e);
  until = Math.max(until, performance.now() + TAIL_MS);
}

function onPointerDown(e: PointerEvent): void {
  if (!e.isTrusted) return;
  suspect = active() && isNear(e) && !isAllowed(e) ? { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() } : null;
  dropClick = suspect !== null;
}

function onPointerUp(e: PointerEvent): void {
  if (!e.isTrusted || suspect?.id !== e.pointerId) return;
  const { x, y, at } = suspect;
  suspect = null;
  if (Math.hypot(e.clientX - x, e.clientY - y) >= TAP_PX) return;
  if (performance.now() - at < SERIES_MS) swallow(e);
  else stop(e);
  // The page saw the press begin, so it is told that the press was called off.
  const { pointerId, pointerType, isPrimary, clientX, clientY } = e;
  e.target?.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType, isPrimary, clientX, clientY }));
}

function onClick(e: MouseEvent): void {
  if (!e.isTrusted) return;
  // A click that no pointer started (a screen reader's double activation) counts as a key press.
  if (e.detail === 0) {
    if (keysArmed && active() && !isAllowed(e)) swallow(e);
    return;
  }
  if (dropClick) stop(e);
  dropClick = false;
}

function onKeyDown(e: KeyboardEvent): void {
  if (!e.isTrusted) return;
  if (!isPressKey(e.key)) {
    // Tab, an arrow, a letter: the owner moved on, so the next Enter / Space is a press of its own.
    if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) keysArmed = false;
    return;
  }
  // Auto-repeat of the key that is still down is never a new press.
  if (e.repeat && (heldKey === "any" || heldKey === e.key)) {
    swallow(e);
    return;
  }
  heldKey = null;
  if (!keysArmed || !active() || isAllowed(e)) return;
  heldKey = e.key;
  swallow(e);
}

function onKeyUp(e: KeyboardEvent): void {
  if (!isPressKey(e.key) || !heldKey) return;
  // Space activates a button on release: the release of a swallowed press goes with it.
  if (heldKey === e.key) e.preventDefault();
  heldKey = null;
}

/** A new answer was given after the press, so the next press on the undo bar is about that answer. */
export function endDoublePress(): void {
  until = -Infinity;
}

/**
 * Call from the click handler of a control that gives way to another one when pressed. `allow` names a
 * control whose repeat is wanted (取り消す pressed again takes back the answer before it).
 */
export function guardDoublePress(e: MouseEvent, allow: Element | null = null): void {
  // A scripted click has no finger that could land twice.
  if (!e.isTrusted) return;
  if (!bound) {
    bound = true;
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
  }
  // A press by pointer is repeated by pointer, a press by key by key.
  const byKey = e.detail === 0;
  area = (e.currentTarget as Element).getBoundingClientRect();
  allowed = allow;
  keysArmed = byKey;
  heldKey = byKey ? "any" : null;
  until = performance.now() + DOUBLE_PRESS_MS;
}
