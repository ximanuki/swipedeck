// The second half of a double press. The undo bar's 「今すぐ送る」 / 「取り消す」 vanish the moment they
// are pressed and the next card's own button slides in under the finger, so a quick second press would
// decide a card nobody has read. A press at the same spot (or of the same key) goes nowhere when it comes
//   1. within 0.55 s of the bar's button working (its release: the next card comes in after that), or
//   2. within 0.4 s of the press ignored just before it (a series that is still going on).
// A press anywhere else ends the guard at once. A press counts from when the finger or the key went down.
// Every time is the `event.timeStamp`, never the moment the page got round to it, so a slow phone
// changes nothing.
// Only a tap is ignored: a swipe or a press-and-hold that starts at the same spot is meant.

export const DOUBLE_PRESS_MS = 550;
export const SERIES_MS = 400;
/** How far outside the pressed button still counts as the same spot, in CSS px. */
const NEAR_PX = 12;
/** Less travel than this is a tap (the same limit as the card gestures). */
const TAP_PX = 8;

interface Guard {
  /** When the button worked. */
  at: number;
  /** The key that worked it: null for a pointer, "" for a screen reader. */
  key: string | null;
  area: DOMRect;
  /** A control whose repeat is wanted. */
  allow: Element | null;
  lastIgnored: number;
}

let guard: Guard | null = null;
/** The Enter that worked the button, or an ignored Enter / Space, while it is still down. */
let heldKey: string | null = null;
/** A press that began as a possible second half; its release tells a tap from a swipe or a hold. */
let suspect: { id: number; x: number; y: number; at: number } | null = null;
let dropClick = false;
let bound = false;

const inTime = (g: Guard, at: number): boolean => at - g.at <= DOUBLE_PRESS_MS || at - g.lastIgnored <= SERIES_MS;
const isAllowed = (g: Guard, e: Event): boolean => !!g.allow?.isConnected && g.allow.contains(e.target as Node | null);
const isNear = ({ area }: Guard, { clientX: x, clientY: y }: MouseEvent): boolean =>
  x >= area.left - NEAR_PX && x <= area.right + NEAR_PX && y >= area.top - NEAR_PX && y <= area.bottom + NEAR_PX;

function ignore(e: Event, at: number): void {
  e.preventDefault();
  e.stopImmediatePropagation();
  if (guard) guard.lastIgnored = at;
}

function onPointerDown(e: PointerEvent): void {
  if (!e.isTrusted) return;
  suspect = null;
  dropClick = false;
  if (!guard || isAllowed(guard, e)) return;
  if (guard.key !== null || !isNear(guard, e) || !inTime(guard, e.timeStamp)) {
    guard = null;
    return;
  }
  suspect = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp };
  dropClick = true;
}

function onPointerUp(e: PointerEvent): void {
  if (!e.isTrusted || suspect?.id !== e.pointerId) return;
  const { x, y, at } = suspect;
  suspect = null;
  if (Math.hypot(e.clientX - x, e.clientY - y) >= TAP_PX) return;
  ignore(e, at);
  // The page saw the press begin, so it is told that the press was called off.
  const { pointerId, pointerType, isPrimary, clientX, clientY } = e;
  e.target?.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType, isPrimary, clientX, clientY }));
}

function onClick(e: MouseEvent): void {
  if (!e.isTrusted) return;
  // A screen reader's activation comes with neither a pointer nor a key.
  const spoken = e.detail === 0 && guard?.key === "" && !isAllowed(guard, e) && inTime(guard, e.timeStamp);
  if (spoken) ignore(e, e.timeStamp);
  else if (dropClick && e.detail > 0) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  dropClick = false;
}

function onKeyDown(e: KeyboardEvent): void {
  if (!e.isTrusted) return;
  // The key that is still down keeps repeating: never a new press.
  if (e.repeat && heldKey === e.key) {
    ignore(e, e.timeStamp);
    return;
  }
  if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
  heldKey = null;
  if (!guard || guard.key === null || isAllowed(guard, e)) return;
  if (guard.key !== e.key || !inTime(guard, e.timeStamp)) {
    guard = null;
    return;
  }
  heldKey = e.key;
  ignore(e, e.timeStamp);
}

function onKeyUp(e: KeyboardEvent): void {
  if (heldKey !== e.key) return;
  // Space activates a button on release: the release of an ignored press goes with it.
  e.preventDefault();
  heldKey = null;
}

/** A new answer was given after the press, so the next press on the undo bar is about that answer. */
export function endDoublePress(): void {
  guard = null;
}

/**
 * Call from the click handler of a control that gives way to another one when pressed. `key` is the key
 * behind the click, missing for a pointer or a screen reader. `allow` names a control whose repeat is
 * wanted (取り消す pressed again takes back the answer before it).
 */
export function guardDoublePress(e: MouseEvent, key?: string, allow: Element | null = null): void {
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
  const by = e.detail > 0 ? null : (key ?? "");
  guard = { at: e.timeStamp, key: by, allow, area: (e.currentTarget as Element).getBoundingClientRect(), lastIgnored: -Infinity };
  // Enter works a button on the way down, Space on the way up.
  heldKey = by === "Enter" ? by : null;
}
