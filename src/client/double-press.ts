// The second half of a double press. The buttons that answer a card or put it off (決定, 次へ, 後で, the send
// of a comment and of the 分からん sheet, and the undo bar's own two) give way to something else the moment
// they work: the next card, the next question or the undo bar comes up right under the finger. A quick
// second press would decide a card nobody has read, or take back the answer just given. A press at the
// same spot (or of the same key) goes nowhere when it comes
//   1. within 0.55 s of the button working (its release: the next thing comes in after that),
//   2. on the undo bar this press opened, until that bar has taken presses for 0.55 s, or
//   3. within 0.4 s of the press ignored just before it (a series that is still going on).
// Anything else the owner does (a press elsewhere, another key, a swipe) ends the guard at once. A press
// counts from when the finger or the key went down.
// A queued tap cannot have aimed at a bar that hadn't painted yet, even after a swipe or a press elsewhere.
// A primary touch can use an enabled action on a new bar 350 ms after release, provided the bar
// was already open when the finger went down and the touch is outside any ignored series.
// Touch Undo guards the restored card for only 280 ms.
// Only a tap is ignored: a swipe or a press-and-hold that starts at the same spot is meant.

export const DOUBLE_PRESS_MS = 550;
export const TOAST_TOUCH_GUARD_MS = 350;
export const SERIES_MS = 400;
/** How far outside the pressed button still counts as the same spot, in CSS px. */
const NEAR_PX = 12;
/**
 * On the undo bar the same spot is this close to where the finger was: 決定 is as wide as the screen, and
 * 今すぐ送る at the other end of the bar is a press of its own.
 */
const SPOT_PX = 48;
/** Less travel than this is a tap (the same limit as the card gestures). */
const TAP_PX = 8;

interface Guard {
  /** When the button worked. */
  at: number;
  duration: number;
  /** The key that worked it: null for a pointer, "" for a screen reader. */
  key: string | null;
  area: DOMRect;
  /** Where the pointer was. */
  spot: { x: number; y: number };
  /** A control whose repeat is wanted. */
  allow: Element | null;
  /** The button is one of the undo bar's own. */
  onBar: boolean;
  /** Both times are on the same clock as event.timeStamp. */
  bar: { openedAt: number; readyAt: number; seq: number } | null;
  lastIgnored: number;
}

const BAR = "#undoToast";

let guard: Guard | null = null;
/** Enter or Space while it is down, and until the click it makes is over (Space clicks on the way up). */
let activeKey: string | null = null;
/** Where the latest press went down. */
let lastDown = { x: 0, y: 0 };
/** A click is stamped at release. Its down may have preceded the bar. */
let lastDownAt = Infinity;
let lastPointerId: number | undefined;
/** The Enter that worked the button, or an ignored Enter / Space, while it is still down. */
let heldKey: string | null = null;
/** A press that began as a possible second half; its release tells a tap from a swipe or a hold. */
let suspect: { id: number; x: number; y: number; at: number } | null = null;
let dropClick = false;

// The bar can outlive a button guard or open without one (a swipe).
let barOpenSeq = 0;
let barOpenedAt = -Infinity;
let barLastIgnored = -Infinity;
let barLastIgnoredSpot = lastDown;

const onBar = (e: Event): boolean => e.target instanceof Element && !!e.target.closest(BAR);
const beforeBar = (e: Event): boolean =>
  (e.timeStamp < barOpenedAt || (e.type === "click" && lastDownAt < barOpenedAt)) && onBar(e);
const onNewBar = (g: Guard, e: Event): boolean => g.bar !== null && onBar(e);
const nearSpot = (e: MouseEvent, spot: Guard["spot"]): boolean =>
  Math.hypot(e.clientX - spot.x, e.clientY - spot.y) <= SPOT_PX;
const inTime = (g: Guard, e: Event): boolean =>
  e.timeStamp - g.at <= g.duration || e.timeStamp - g.lastIgnored <= SERIES_MS ||
  (onNewBar(g, e) && e.timeStamp - g.bar!.readyAt <= DOUBLE_PRESS_MS);
const isAllowed = (g: Guard, e: Event): boolean => !!g.allow?.isConnected && g.allow.contains(e.target as Node | null);
const isNear = (g: Guard, e: MouseEvent): boolean =>
  onNewBar(g, e) ? nearSpot(e, g.spot) : isOver(g, e);
const isOver = ({ area }: Guard, { clientX: x, clientY: y }: MouseEvent): boolean =>
  x >= area.left - NEAR_PX && x <= area.right + NEAR_PX && y >= area.top - NEAR_PX && y <= area.bottom + NEAR_PX;

function ignore(e: Event, at: number): void {
  e.preventDefault();
  e.stopImmediatePropagation();
  if (guard) guard.lastIgnored = at;
}

// Check both downs and clicks: a queued down may have reached the page before the bar opened.
// A tap on an unavailable action moves the series to that action's position.
function guardBarPress(e: MouseEvent, spot: Guard["spot"]): boolean {
  const continuing = !guard && e.timeStamp - barLastIgnored <= SERIES_MS && onBar(e) && nearSpot(e, barLastIgnoredSpot);
  const unready = guard && onNewBar(guard, e) && e.timeStamp - guard.at < TOAST_TOUCH_GUARD_MS;
  if (beforeBar(e) || continuing) {
    barLastIgnored = e.timeStamp;
    barLastIgnoredSpot = spot;
  } else if (!unready) {
    return false;
  }
  if (guard) {
    guard.spot = spot;
    guard.lastIgnored = e.timeStamp;
  }
  return true;
}

function watchTap(e: PointerEvent): void {
  suspect = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp };
  dropClick = true;
}

function onPointerDown(e: PointerEvent): void {
  if (!e.isTrusted) return;
  suspect = null;
  dropClick = false;
  activeKey = null;
  lastDown = { x: e.clientX, y: e.clientY };
  lastDownAt = e.timeStamp;
  lastPointerId = e.pointerId;
  if (guardBarPress(e, lastDown)) return watchTap(e);
  if (!guard || isAllowed(guard, e)) return;
  if (e.pointerType === "touch" && e.isPrimary && onNewBar(guard, e) &&
      e.timeStamp >= guard.bar!.openedAt && e.timeStamp - guard.at >= TOAST_TOUCH_GUARD_MS &&
      e.timeStamp - guard.lastIgnored > SERIES_MS &&
      e.target instanceof Element && e.target.closest("#undoBtn:enabled, #sendNowBtn:enabled")) {
    endDoublePress();
    return;
  }
  if (guard.key !== null || !isNear(guard, e) || !inTime(guard, e)) {
    guard = null;
    return;
  }
  watchTap(e);
}

function onPointerUp(e: PointerEvent): void {
  if (!e.isTrusted || suspect?.id !== e.pointerId) return;
  const { x, y, at } = suspect;
  suspect = null;
  if (Math.hypot(e.clientX - x, e.clientY - y) >= TAP_PX) {
    guard = null;
    return;
  }
  ignore(e, at);
  // The page saw the press begin, so it is told that the press was called off.
  const { pointerId, pointerType, isPrimary, clientX, clientY } = e;
  e.target?.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId, pointerType, isPrimary, clientX, clientY }));
}

function clearPress(): void {
  lastDownAt = Infinity;
  lastPointerId = undefined;
  dropClick = false;
}

function onPointerCancel(e: PointerEvent): void {
  // Our own synthetic cancellation still needs to suppress the following click.
  if (!e.isTrusted || e.pointerId !== lastPointerId) return;
  suspect = null;
  clearPress();
}

function onClick(e: MouseEvent): void {
  if (!e.isTrusted) return;
  // A screen reader's activation comes with neither a pointer nor a key.
  const spoken = e.detail === 0 && guard?.key === "" && !isAllowed(guard, e) && inTime(guard, e);
  if (spoken) ignore(e, e.timeStamp);
  else if (e.detail > 0 && (dropClick || guardBarPress(e, { x: e.clientX, y: e.clientY }))) {
    e.preventDefault();
    e.stopImmediatePropagation();
  } else if (e.detail > 0 && guard?.key === null && !isAllowed(guard, e) && isNear(guard, e) && inTime(guard, e)) {
    // Several pointerdowns may already have arrived before the first click armed the guard.
    ignore(e, e.timeStamp);
  }
  clearPress();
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
  activeKey = e.key === "Enter" || e.key === " " ? e.key : null;
  if (!guard || isAllowed(guard, e)) return;
  if (guard.key !== e.key || !inTime(guard, e)) {
    guard = null;
    return;
  }
  heldKey = e.key;
  ignore(e, e.timeStamp);
}

function onKeyUp(e: KeyboardEvent): void {
  const key = activeKey;
  if (key === e.key) setTimeout(() => { if (activeKey === key) activeKey = null; });
  if (heldKey !== e.key) return;
  // Space activates a button on release: the release of an ignored press goes with it.
  e.preventDefault();
  heldKey = null;
}

/** Ends the guard: the press did nothing, or a repeat of it is wanted. */
export function endDoublePress(): void {
  guard = null;
}

/**
 * The undo bar opened for a new answer. When the guarded press gave that answer, the bar's buttons are what
 * came up under the finger. After a press on the bar itself, the next one is about this new answer.
 */
export function undoBarOpened(): number | undefined {
  const seq = ++barOpenSeq;
  barOpenedAt = Infinity;
  barLastIgnored = -Infinity;
  if (guard?.onBar) guard = null;
  else if (guard) guard.bar = { openedAt: Infinity, readyAt: Infinity, seq };

  // A mutation observer or even a later callback in this frame can delay first paint.
  // Take the timestamp in a task after the frame, on the same clock as the queued input.
  const painted = () => {
    if (seq !== barOpenSeq) return;
    const paintedAt = performance.now();
    barOpenedAt = paintedAt;
    if (guard?.bar?.seq === seq) guard.bar.openedAt = paintedAt;
  };
  if (typeof requestAnimationFrame !== "function") painted();
  else requestAnimationFrame(() => {
    if (typeof MessageChannel !== "function") {
      setTimeout(painted, 0);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      painted();
    };
    port2.postMessage(null);
  });
  return guard?.key === null ? guard.at : undefined;
}

/** The bar's buttons take presses from now on. */
export function undoBarReady(): void {
  if (guard?.bar?.readyAt === Infinity) guard.bar.readyAt = performance.now();
}

/** Keep the physical release time intact, including when input was queued. */
export function shortenDoublePress(ms: number): void {
  if (guard) guard.duration = Math.min(guard.duration, ms);
}

/** Watches presses from the start: the key behind the very first click is needed too. */
export function bindDoublePress(): void {
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("pointercancel", onPointerCancel, true);
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
}

/**
 * Call when `button` works, before the screen changes. `e` is the event that worked it, or null when a
 * press-and-hold ran its full time. `allow` names a control whose repeat is wanted (取り消す pressed again
 * takes back the answer before it).
 */
export function guardDoublePress(e: Event | null | undefined, button: Element, allow: Element | null = null): void {
  // A scripted click has no finger that could land twice.
  if (e !== null && !e?.isTrusted) return;
  const byPointer = e ? e instanceof MouseEvent && (e.type !== "click" || e.detail > 0) : activeKey === null;
  // No key either: a screen reader.
  const key = byPointer ? null : (activeKey ?? "");
  guard = {
    at: e?.timeStamp ?? performance.now(), key, allow, area: button.getBoundingClientRect(), spot: lastDown,
    duration: DOUBLE_PRESS_MS, onBar: !!button.closest(BAR), bar: null, lastIgnored: -Infinity,
  };
  // Enter works a button on the way down, Space on the way up. A hold ends with the key still down.
  heldKey = key === "Enter" || !e ? key : null;
}
