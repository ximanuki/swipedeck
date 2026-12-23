// The second half of a double press. Some controls vanish the moment they are pressed (the undo bar's
// 「今すぐ送る」 / 「取り消す」) and the next card's own button slides in under the finger, so a quick
// second press would decide a card nobody has read. For a moment after such a press, a repeat at the
// same spot (or the same key, still held or pressed again) goes nowhere. Presses elsewhere, other keys
// and scripted `.click()` are never touched, and one second later everything answers as usual.

/** A repeat this soon after the press belongs to it. */
export const DOUBLE_PRESS_MS = 700;
/** Each swallowed repeat keeps the guard up a little longer, so a rapid series never gets through. */
const TAIL_MS = 400;
/** How far a finger wanders between the two halves of a double press, in CSS px. */
const NEAR_PX = 100;

let until = -Infinity;
let spot = { x: 0, y: 0 };
let allowed: Element | null = null;
let keysArmed = false;
/** The Enter / Space that is still down and must not act again; "any" for the press that armed the guard. */
let heldKey: string | null = null;
let dropClick = false;
let bound = false;

const isPressKey = (key: string): boolean => key === "Enter" || key === " ";
const active = (): boolean => performance.now() < until;
const isAllowed = (e: Event): boolean => !!allowed?.isConnected && allowed.contains(e.target as Node | null);
const isNear = (e: MouseEvent): boolean => Math.hypot(e.clientX - spot.x, e.clientY - spot.y) <= NEAR_PX;

function swallow(e: Event): void {
  e.preventDefault();
  e.stopImmediatePropagation();
  until = Math.max(until, performance.now() + TAIL_MS);
}

function onPointerDown(e: PointerEvent): void {
  dropClick = e.isTrusted && active() && isNear(e) && !isAllowed(e);
  if (dropClick) swallow(e);
}

function onClick(e: MouseEvent): void {
  if (!e.isTrusted) return;
  // The click of a swallowed press goes with it, however long the finger stayed down. A click that no
  // pointer started (a screen reader's double activation) counts as a key press.
  const drop = dropClick || (e.detail === 0 && keysArmed && active() && !isAllowed(e));
  dropClick = false;
  if (drop) swallow(e);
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
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
  }
  const byKey = e.detail === 0;
  const box = byKey ? (e.currentTarget as Element | null)?.getBoundingClientRect() : null;
  spot = box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: e.clientX, y: e.clientY };
  allowed = allow;
  keysArmed = true;
  heldKey = byKey ? "any" : null;
  until = performance.now() + DOUBLE_PRESS_MS;
}
