// Pointer plumbing between DOM pointer events and the pure GestureTracker, plus desktop
// drag-to-scroll for horizontal media strips.
//
// Axis arbitration (card body in data-overflow="true" mode): a press inside the natively scrollable
// .card-scroll is held "undecided" until it travels past the tap dead zone. Then
//   |dx| > |dy| * AXIS_RATIO (and the body has no horizontal scroll) -> the card swipe owns it (left/right);
//   otherwise (|dy| >= |dx|)                                          -> yielded to native vertical scroll.
// A press that never leaves the dead zone stays a tap, so [data-tap] controls inside the scroll body
// (single media, options, inline audio) activate exactly as in normal mode.

import { isCompareDragging } from "./compare-slider";
import type { GestureEvent, GestureTracker } from "./gestures";

/** Per-gesture facts for tap recovery: travel high-water mark, duration and release point. */
export interface PointerInfo {
  maxTravel: number;
  durationMs: number;
  x: number;
  y: number;
}

/** Horizontal wins only when clearly dominant (|dx| > |dy| * 1.15). */
export const AXIS_RATIO = 1.15;

export type AxisDecision = "pending" | "x" | "y";

/** Pure axis decision for an arbitrated press. */
export function decideAxis(dx: number, dy: number, deadZone: number, canScrollX = false): AxisDecision {
  if (Math.hypot(dx, dy) < deadZone) return "pending";
  if (!canScrollX && Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) return "x";
  return "y";
}

export interface BindPointerOptions {
  /** Return true to ignore this press entirely (native handling: strips, links, own-handled buttons). */
  skip?: (target: HTMLElement, e: PointerEvent) => boolean;
  /** Scroll container for axis arbitration (or null when the press is not inside one). */
  arbitrate?: (target: HTMLElement) => HTMLElement | null;
  /** Axis lock changes ("x" while a horizontally-arbitrated swipe runs, null otherwise). */
  onAxis?: (axis: "x" | null) => void;
  /** Runs before skip(): e.g. cancel an in-flight hold when a nav control is pressed. */
  onDown?: (target: HTMLElement) => void;
  /** Runs after a press ends (pointerup / pointercancel / native vertical scroll took over). */
  onEnd?: () => void;
}

export function bindPointer(
  el: HTMLElement,
  tracker: GestureTracker,
  handle: (ev: GestureEvent, downTarget: HTMLElement | null, info: PointerInfo) => void,
  opts: BindPointerOptions = {},
): void {
  let downTarget: HTMLElement | null = null;
  const live = new Map<number, { x: number; y: number; t: number; max: number }>();
  /** Arbitrated presses: start point, scroller and decision so far. */
  const arb = new Map<number, { x: number; y: number; scroller: HTMLElement; axis: AxisDecision }>();
  const infoOf = (e: PointerEvent, end: boolean): PointerInfo => {
    const p = live.get(e.pointerId);
    if (p) p.max = Math.max(p.max, Math.hypot(e.clientX - p.x, e.clientY - p.y));
    const info = { maxTravel: p?.max ?? 0, durationMs: p ? e.timeStamp - p.t : 0, x: e.clientX, y: e.clientY };
    if (end) live.delete(e.pointerId);
    return info;
  };
  const capture = (id: number) => {
    try {
      el.setPointerCapture(id);
    } catch {
      /* synthetic pointer */
    }
  };
  const endArb = (id: number) => {
    const a = arb.get(id);
    arb.delete(id);
    if (a?.axis === "x") opts.onAxis?.(null);
    return a;
  };

  el.addEventListener("pointerdown", (e) => {
    if (isCompareDragging()) return;
    const target = e.target as HTMLElement;
    opts.onDown?.(target);
    // Native details toggling, horizontal code scrolling, and image comparison sliders own these gestures; never start a card swipe.
    if (target.closest(".card-code-block summary, .card-code-block .code-pre, [data-compare-surface], .cmp-slider, .cmp-pair-bar, .cm-mode-toggle")) return;
    if (opts.skip?.(target, e)) return;
    downTarget = target;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const scroller = opts.arbitrate?.(target) ?? null;
    if (scroller) arb.set(e.pointerId, { x: e.clientX, y: e.clientY, scroller, axis: "pending" });
    else capture(e.pointerId);
    live.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp, max: 0 });
    handle(tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp), downTarget, infoOf(e, false));
  });
  el.addEventListener("pointermove", (e) => {
    if (isCompareDragging()) return;
    const a = arb.get(e.pointerId);
    if (a) {
      if (a.axis === "y") return;
      if (a.axis === "pending") {
        const canScrollX = a.scroller.scrollWidth > a.scroller.clientWidth + 1;
        const axis = decideAxis(e.clientX - a.x, e.clientY - a.y, tracker.cfg.tapTravel, canScrollX);
        if (axis === "pending") {
          infoOf(e, false);
          return;
        }
        a.axis = axis;
        if (axis === "y") {
          // Native vertical scroll owns it: drop the press so it never becomes a tap or a swipe.
          live.delete(e.pointerId);
          handle(tracker.cancel(e.pointerId), downTarget, { maxTravel: Infinity, durationMs: 0, x: e.clientX, y: e.clientY });
          opts.onEnd?.();
          return;
        }
        capture(e.pointerId);
        opts.onAxis?.("x");
      }
    }
    const info = infoOf(e, false);
    handle(tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp), downTarget, info);
  });
  el.addEventListener("pointerup", (e) => {
    if (isCompareDragging() && !live.has(e.pointerId)) return;
    const a = endArb(e.pointerId);
    if (a?.axis === "y") {
      opts.onEnd?.();
      return;
    }
    const info = infoOf(e, true);
    handle(tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp), downTarget, info);
    opts.onEnd?.();
  });
  el.addEventListener("pointercancel", (e) => {
    const a = endArb(e.pointerId);
    if (a?.axis === "y") {
      opts.onEnd?.();
      return;
    }
    const info = infoOf(e, true);
    handle(tracker.cancel(e.pointerId), downTarget, { ...info, maxTravel: Infinity });
    opts.onEnd?.();
  });
}

/** Enables desktop mouse drag-to-scroll on horizontal media strips while suppressing click after >6px drag. */
export function attachDragScroll(container: HTMLElement): void {
  if (container.dataset.dragScrollBound === "1") return;
  container.dataset.dragScrollBound = "1";
  let down = false;
  let startX = 0;
  let startLeft = 0;
  let dragged = false;
  let suppressClick = false;
  let pid = -1;

  container.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button.cm-audio-play, button.cm-tile-open-audio, input")) return;
    down = true;
    dragged = false;
    suppressClick = false;
    startX = e.clientX;
    startLeft = container.scrollLeft;
    pid = e.pointerId;
  });
  container.addEventListener("pointermove", (e) => {
    if (!down || e.pointerId !== pid) return;
    const dx = e.clientX - startX;
    if (!dragged && Math.abs(dx) > 6) {
      dragged = true;
      container.classList.add("is-dragging");
      try {
        container.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (dragged) {
      e.preventDefault();
      container.scrollLeft = startLeft - dx;
    }
  });
  const end = (e: PointerEvent) => {
    if (!down || e.pointerId !== pid) return;
    down = false;
    container.classList.remove("is-dragging");
    if (dragged) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 60);
    }
    dragged = false;
  };
  container.addEventListener("pointerup", end);
  container.addEventListener("pointercancel", end);
  container.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
}
