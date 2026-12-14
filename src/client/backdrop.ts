// Shared scrim (backdrop) dismissal for every sheet / modal / drawer.
//
// Mobile ghost-click guard: a sheet opened from a touch `pointerup` (e.g. the card's 原文 pill) is
// followed ~0-300 ms later by the browser's synthetic `click` at the same point. When the sheet is a
// bottom sheet, that point is the freshly unhidden scrim, and a naive `click -> close` handler closes
// the sheet the instant it opened. A scrim click therefore only dismisses when
//   1. the click target is the scrim itself (not the sheet content),
//   2. the press also STARTED on the scrim (pointerdown on the scrim, not cancelled), and
//   3. at least BACKDROP_OPEN_GUARD_MS passed since the sheet opened.
// Escape and explicit close buttons are separate paths and are never delayed.

export const BACKDROP_OPEN_GUARD_MS = 250;

const openedAt = new WeakMap<HTMLElement, number>();
const pressedInside = new WeakSet<HTMLElement>();

/** Call whenever a backdrop is unhidden (showSheet / drawer.open). */
export function markBackdropOpened(backdrop: HTMLElement, now: number = performance.now()): void {
  openedAt.set(backdrop, now);
  pressedInside.delete(backdrop);
}

/** Pure decision used by the click handler (exported for unit tests). */
export function shouldDismissBackdrop(input: { targetIsBackdrop: boolean; pressStartedOnBackdrop: boolean; sinceOpenMs: number }): boolean {
  return input.targetIsBackdrop && input.pressStartedOnBackdrop && input.sinceOpenMs >= BACKDROP_OPEN_GUARD_MS;
}

/** Wires the guarded scrim dismissal for one backdrop. */
export function bindBackdropDismiss(backdrop: HTMLElement, dismiss: () => void): void {
  // On compact screens a delayed touch click can land on a *button inside*
  // the new sheet. A genuine tap starts on this sheet, even if it is immediate.
  // Native keyboard/assistive activations have detail 0 and are always allowed.
  backdrop.addEventListener("pointerdown", () => pressedInside.add(backdrop), true);
  backdrop.addEventListener("pointercancel", () => pressedInside.delete(backdrop), true);
  backdrop.addEventListener("click", (event) => {
    const startedHere = pressedInside.delete(backdrop);
    if (startedHere || event.detail === 0 || event.target === backdrop) return;
    if (performance.now() - (openedAt.get(backdrop) ?? -Infinity) >= 350) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  let pressOnBackdrop = false;
  backdrop.addEventListener("pointerdown", (e) => {
    pressOnBackdrop = e.target === backdrop;
  });
  backdrop.addEventListener("pointercancel", () => {
    pressOnBackdrop = false;
  });
  backdrop.addEventListener("click", (e) => {
    const started = pressOnBackdrop;
    pressOnBackdrop = false;
    const since = performance.now() - (openedAt.get(backdrop) ?? -Infinity);
    if (shouldDismissBackdrop({ targetIsBackdrop: e.target === backdrop, pressStartedOnBackdrop: started, sinceOpenMs: since })) dismiss();
  });
}
