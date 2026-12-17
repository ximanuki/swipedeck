// Pointer plumbing between DOM pointer events and the pure GestureTracker, plus desktop
// drag-to-scroll for horizontal media strips.
//
// Axis & scroll arbitration (card body in data-overflow="true" mode):
// `.card-scroll` keeps `overflow-y: auto` (for mouse wheel / trackpad / keyboard scroll) while
// setting `touch-action: none` so Android Chrome / PWA never fires `pointercancel` or triggers
// native overscroll stretch on vertical card swipes.
// A touch press inside `.card-scroll` is held "pending" until travel >= tapTravel:
//   - |dx| > |dy| * AXIS_RATIO (and no horizontal scroll) -> horizontal card swipe (left/right).
//   - Vertical with remaining scroll room in that direction -> smooth JS vertical scroll + momentum.
//     If the user pulls past the top/bottom scroll boundary onto an active vertical edge (up/down),
//     the gesture seamlessly hands off into a vertical card swipe (requiring a full commitDistance
//     pull past the edge without flick commit, to prevent accidental commits while reading).
//   - Vertical at the scroll boundary (or <= SCROLL_EDGE_EPS subpixel overflow) -> immediate
//     vertical card swipe (up/down), with normal commit distance and flick support.
// A press that never leaves the dead zone stays a tap, so [data-tap] controls inside `.card-scroll`
// (single media, options, inline audio, Original, Multi-select) activate cleanly.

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

/** Subpixel tolerance (CSS px) for high-DPR scrollHeight / clientHeight / scrollTop rounding. */
export const SCROLL_EDGE_EPS = 2;

export type AxisDecision = "pending" | "x" | "y";

export type VerticalArbitration = "pending" | "swipe-x" | "swipe-y" | "scroll";

export interface ScrollBounds {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Pure axis decision for an arbitrated press. */
export function decideAxis(dx: number, dy: number, deadZone: number, canScrollX = false): AxisDecision {
  if (Math.hypot(dx, dy) < deadZone) return "pending";
  if (!canScrollX && Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) return "x";
  return "y";
}

/**
 * Remaining vertical scroll capacity (CSS px) in the direction of a finger drag.
 * Finger moving UP (`dy < 0`) scrolls content DOWN (`scrollTop` increases toward `maxScroll`).
 * Finger moving DOWN (`dy > 0`) scrolls content UP (`scrollTop` decreases toward `0`).
 * Returns `0` when at the boundary or when total overflow is within high-DPR subpixel tolerance.
 */
export function verticalScrollRoom(bounds: ScrollBounds, dy: number, eps = SCROLL_EDGE_EPS): number {
  const maxScroll = Math.max(0, bounds.scrollHeight - bounds.clientHeight);
  if (maxScroll <= eps) return 0;
  if (dy < 0) {
    const rem = maxScroll - bounds.scrollTop;
    return rem > eps ? rem : 0;
  }
  if (dy > 0) {
    return bounds.scrollTop > eps ? bounds.scrollTop : 0;
  }
  return 0;
}

/**
 * Pure arbitration for a touch press inside an overflowing `.card-scroll`:
 * picks horizontal swipe, vertical scroll, or immediate vertical swipe at scroll boundaries.
 */
export function decideCardGesture(
  dx: number,
  dy: number,
  deadZone: number,
  bounds: ScrollBounds,
  canScrollX = false,
  eps = SCROLL_EDGE_EPS,
): VerticalArbitration {
  const axis = decideAxis(dx, dy, deadZone, canScrollX);
  if (axis === "pending") return "pending";
  if (axis === "x") return "swipe-x";
  return verticalScrollRoom(bounds, dy, eps) > 0 ? "scroll" : "swipe-y";
}

export interface BindPointerOptions {
  /** Return true to ignore this press entirely (native handling: strips, links, own-handled buttons). */
  skip?: (target: HTMLElement, e: PointerEvent) => boolean;
  /** Scroll container for axis arbitration (or null when the press is not inside one). */
  arbitrate?: (target: HTMLElement, e: PointerEvent) => HTMLElement | null;
  /**
   * Native-click / nested-scroll-x controls inside an arbitrated scroller (e.g. inline links,
   * link pills, `<details><summary>`, non-vertically-overflowing `<pre>`): taps pass through to
   * native click while vertical drags scroll the container without starting a card swipe.
   */
  scrollOnly?: (target: HTMLElement, e: PointerEvent) => boolean;
  /** Whether a vertical direction has an active swipe choice (enables scroll-boundary handoff). */
  canSwipe?: (dir: "up" | "down") => boolean;
  /** Axis lock changes ("x" while a horizontally-arbitrated swipe runs, null otherwise). */
  onAxis?: (axis: "x" | null) => void;
  /** Runs after skip / button / multi-touch guards pass: e.g. mark pointer pressed and cancel holds. */
  onDown?: (target: HTMLElement) => void;
  /** Runs after a press ends (pointerup / pointercancel / scroll end). */
  onEnd?: () => void;
}

interface ArbState {
  x: number;
  y: number;
  prevY: number;
  scroller: HTMLElement;
  target: HTMLElement;
  mode: "pending" | "swipe-x" | "swipe-y" | "scroll" | "swipe-handoff";
  scrollOnly: boolean;
  suppressTap: boolean;
  scrolledPx: number;
  samples: Array<{ y: number; t: number }>;
  swipeDir: "up" | "down" | null;
  swipeOriginX: number;
  swipeOriginY: number;
}

interface LivePointer {
  x: number;
  y: number;
  t: number;
  max: number;
  target: HTMLElement;
  suppressTap: boolean;
}

function scrollVelocity(samples: Array<{ y: number; t: number }>, endY: number, endT: number): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1]!;
  if (endT - last.t > 80) return 0;
  let anchor = samples[0]!;
  for (let i = samples.length - 1; i >= 0; i--) {
    anchor = samples[i]!;
    if (endT - anchor.t >= 60) break;
  }
  const dt = endT - anchor.t;
  return dt > 0 ? (endY - anchor.y) / dt : 0;
}

/** Minimum velocity (px/ms) to launch momentum coasting and to suppress a stopping tap. */
export const COAST_TAP_SUPPRESS_VELOCITY = 0.15;

export function bindPointer(
  el: HTMLElement,
  tracker: GestureTracker,
  handle: (ev: GestureEvent, downTarget: HTMLElement | null, info: PointerInfo) => void,
  opts: BindPointerOptions = {},
): () => void {
  const live = new Map<number, LivePointer>();
  /** Arbitrated presses: start point, scroller and active gesture mode. */
  const arb = new Map<number, ArbState>();
  let coastRaf = 0;
  let coastScroller: HTMLElement | null = null;
  let coastVelocity = 0;
  let coastExpectedTop = 0;
  let suppressClickUntil = 0;

  const armClickSuppression = () => {
    suppressClickUntil = performance.now() + 400;
  };

  const clearCoastState = () => {
    coastRaf = 0;
    coastScroller = null;
    coastVelocity = 0;
    coastExpectedTop = 0;
  };

  const stopCoast = () => {
    if (coastRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(coastRaf);
    }
    clearCoastState();
  };

  const startCoast = (scroller: HTMLElement, velocityY: number) => {
    stopCoast();
    if (typeof requestAnimationFrame !== "function" || Math.abs(velocityY) < COAST_TAP_SUPPRESS_VELOCITY) return;
    if (!scroller.isConnected) return;
    const initialMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (velocityY < 0 ? initialMax - scroller.scrollTop < 0.1 : scroller.scrollTop < 0.1) return;
    let v = Math.max(-3.5, Math.min(3.5, velocityY));
    let prevT = performance.now();
    coastScroller = scroller;
    coastVelocity = v;
    coastExpectedTop = scroller.scrollTop;
    const step = (now: number) => {
      if (!scroller.isConnected || Math.abs(scroller.scrollTop - coastExpectedTop) > 1) {
        clearCoastState();
        return;
      }
      const dt = Math.min(32, Math.max(1, now - prevT));
      prevT = now;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const before = scroller.scrollTop;
      scroller.scrollTop = Math.max(0, Math.min(maxScroll, before - v * dt));
      coastExpectedTop = scroller.scrollTop;
      v *= Math.pow(0.94, dt / 16);
      coastVelocity = v;
      if (Math.abs(scroller.scrollTop - before) < 0.1 || Math.abs(v) < 0.04) {
        clearCoastState();
        return;
      }
      coastRaf = requestAnimationFrame(step);
    };
    coastRaf = requestAnimationFrame(step);
  };

  const isDisconnected = (node: HTMLElement | null | undefined): boolean => node?.isConnected === false;

  const resolvePendingScroller = (a: ArbState): HTMLElement | null => {
    if (!isDisconnected(a.scroller)) return a.scroller;
    if (isDisconnected(el) || typeof el.querySelector !== "function") return null;
    const next = el.querySelector<HTMLElement>(".card-scroll");
    if (next && !isDisconnected(next)) {
      a.scroller = next;
      return next;
    }
    return null;
  };

  const isEventTargetInsideEl = (target: EventTarget | null): boolean => {
    if (!target) return false;
    if (target === el) return true;
    if (typeof el.contains !== "function") return false;
    if (typeof Node !== "undefined" && !(target instanceof Node)) return false;
    return el.contains(target as Node);
  };

  const targetOf = (id: number): HTMLElement | null => arb.get(id)?.target ?? live.get(id)?.target ?? null;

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
    if (a?.mode === "swipe-x") opts.onAxis?.(null);
    return a;
  };
  const notifyEndIfIdle = () => {
    if (live.size === 0 && arb.size === 0) opts.onEnd?.();
  };

  const cancelPointer = (id: number, x = 0, y = 0, timeStamp = 0): void => {
    if (!arb.has(id) && !live.has(id)) return;
    const target = targetOf(id);
    const a = endArb(id);
    if (a?.scrollOnly || a?.mode === "scroll") {
      live.delete(id);
      tracker.cancel(id);
      notifyEndIfIdle();
      return;
    }
    const p = live.get(id);
    live.delete(id);
    const info: PointerInfo = {
      maxTravel: Infinity,
      durationMs: p && timeStamp ? Math.max(0, timeStamp - p.t) : 0,
      x,
      y,
    };
    handle(tracker.cancel(id), target, info);
    notifyEndIfIdle();
  };

  const pruneDisconnected = (): void => {
    const staleIds = new Set<number>();
    for (const [id, a] of arb) {
      if (isDisconnected(a.target) || isDisconnected(a.scroller)) staleIds.add(id);
    }
    for (const [id, p] of live) {
      if (isDisconnected(p.target)) staleIds.add(id);
    }
    for (const id of staleIds) cancelPointer(id);
  };

  const cancelAll = (): void => {
    stopCoast();
    const ids = new Set<number>([...arb.keys(), ...live.keys()]);
    for (const id of ids) cancelPointer(id);
  };

  const applyScrollDelta = (a: ArbState, e: PointerEvent, deltaY: number): void => {
    if (!a.scroller.isConnected) return;
    a.prevY = e.clientY;
    a.samples.push({ y: e.clientY, t: e.timeStamp });
    if (a.samples.length > 6) a.samples.shift();
    const maxScroll = Math.max(0, a.scroller.scrollHeight - a.scroller.clientHeight);
    const before = a.scroller.scrollTop;
    a.scroller.scrollTop = Math.max(0, Math.min(maxScroll, before - deltaY));
    const consumed = before - a.scroller.scrollTop;
    a.scrolledPx += Math.abs(consumed);
    if (a.scrollOnly) return;
    const leftover = deltaY - consumed;
    const dir: "up" | "down" | null = leftover < -0.5 ? "up" : leftover > 0.5 ? "down" : null;
    if (!dir) return;
    const atLimit = verticalScrollRoom(a.scroller, leftover) === 0 || (Math.abs(deltaY) >= 1 && Math.abs(consumed) < 0.1);
    if (!atLimit) return;
    if (!(opts.canSwipe?.(dir) ?? true)) return;
    // Seamless handoff from scroll boundary into a vertical card swipe.
    const fromBoundary = a.scrolledPx < 4;
    a.mode = "swipe-handoff";
    a.swipeDir = dir;
    a.swipeOriginX = e.clientX;
    a.swipeOriginY = e.clientY - leftover;
    a.samples.length = 0;
    tracker.down(e.pointerId, a.swipeOriginX, a.swipeOriginY, e.timeStamp, { allowFlick: fromBoundary });
    const swipeX = a.swipeOriginX + (e.clientX - a.swipeOriginX) * 0.35;
    handle(
      tracker.move(e.pointerId, swipeX, e.clientY, e.timeStamp),
      a.target,
      { maxTravel: Infinity, durationMs: 0, x: swipeX, y: e.clientY },
    );
  };

  const onKeyDown = () => {
    suppressClickUntil = 0;
  };
  const onClick = (e: MouseEvent) => {
    if (suppressClickUntil && performance.now() <= suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onPointerDown = (e: PointerEvent) => {
    if (isCompareDragging()) return;
    pruneDisconnected();
    // On non-zoomable surfaces (decision cards), ignore secondary fingers before touching any state.
    if (!tracker.zoomable && (arb.size > 0 || live.size > 0)) return;
    suppressClickUntil = 0;
    const wasCoasting =
      coastRaf !== 0 &&
      !!coastScroller?.isConnected &&
      Math.abs(coastVelocity) >= COAST_TAP_SUPPRESS_VELOCITY &&
      Math.abs(coastScroller.scrollTop - coastExpectedTop) <= 1;
    const coastingEl = wasCoasting ? coastScroller : null;
    stopCoast();
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const target = e.target as HTMLElement;
    // Image comparison sliders always own their gestures.
    if (target.closest("[data-compare-surface], .cmp-slider, .cmp-pair-bar")) return;
    // Desktop mouse uses wheel / trackpad for vertical scroll; dragging the card with a mouse swipes in all 4 directions.
    const scroller = e.pointerType === "mouse" ? null : (opts.arbitrate?.(target, e) ?? null);
    const scrollOnly = !!scroller && (opts.scrollOnly?.(target, e) ?? false);
    if (!scrollOnly) {
      // Native details toggling, code scrolling, and caller-skipped controls never start a card swipe.
      if (target.closest(".card-code-block summary, .card-code-block .code-pre") || opts.skip?.(target, e)) {
        if (wasCoasting && coastingEl && (coastingEl.contains?.(target) ?? scroller === coastingEl)) {
          armClickSuppression();
        }
        return;
      }
    }
    opts.onDown?.(target);
    const suppressTap = wasCoasting && scroller === coastingEl;
    if (scrollOnly && scroller) {
      arb.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        prevY: e.clientY,
        scroller,
        target,
        mode: "pending",
        scrollOnly: true,
        suppressTap,
        scrolledPx: 0,
        samples: [{ y: e.clientY, t: e.timeStamp }],
        swipeDir: null,
        swipeOriginX: e.clientX,
        swipeOriginY: e.clientY,
      });
      return;
    }
    if (scroller) {
      arb.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        prevY: e.clientY,
        scroller,
        target,
        mode: "pending",
        scrollOnly: false,
        suppressTap,
        scrolledPx: 0,
        samples: [{ y: e.clientY, t: e.timeStamp }],
        swipeDir: null,
        swipeOriginX: e.clientX,
        swipeOriginY: e.clientY,
      });
    } else {
      capture(e.pointerId);
    }
    live.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp, max: 0, target, suppressTap });
    handle(tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp), target, infoOf(e, false));
  };
  const onPointerMove = (e: PointerEvent) => {
    if (isCompareDragging()) return;
    const a = arb.get(e.pointerId);
    if (!a && !live.has(e.pointerId)) return;
    if (isDisconnected(el)) {
      cancelPointer(e.pointerId, e.clientX, e.clientY, e.timeStamp);
      return;
    }
    if (a) {
      if (a.scrollOnly) {
        if (a.mode === "pending") {
          const dx = e.clientX - a.x;
          const dy = e.clientY - a.y;
          if (Math.hypot(dx, dy) < tracker.cfg.tapTravel) {
            a.prevY = e.clientY;
            return;
          }
          if (Math.abs(dx) > Math.abs(dy)) {
            // Horizontal gesture belongs to native horizontal scroll (.card-links / wide .code-pre).
            endArb(e.pointerId);
            notifyEndIfIdle();
            return;
          }
          if (!resolvePendingScroller(a)) {
            endArb(e.pointerId);
            notifyEndIfIdle();
            return;
          }
          capture(e.pointerId);
          a.mode = "scroll";
          applyScrollDelta(a, e, dy);
          return;
        }
        if (a.mode === "scroll") {
          applyScrollDelta(a, e, e.clientY - a.prevY);
        }
        return;
      }
      if (a.mode === "pending") {
        const scroller = resolvePendingScroller(a);
        const canScrollX = !!scroller && scroller.scrollWidth > scroller.clientWidth + SCROLL_EDGE_EPS;
        const dx = e.clientX - a.x;
        const dy = e.clientY - a.y;
        const bounds: ScrollBounds = scroller ?? { scrollTop: 0, scrollHeight: 0, clientHeight: 0 };
        const decision = decideCardGesture(dx, dy, tracker.cfg.tapTravel, bounds, canScrollX);
        if (decision === "pending") {
          infoOf(e, false);
          a.prevY = e.clientY;
          return;
        }
        capture(e.pointerId);
        if (decision === "swipe-x") {
          a.mode = "swipe-x";
          opts.onAxis?.("x");
        } else if (decision === "swipe-y") {
          a.mode = "swipe-y";
          a.swipeDir = dy < 0 ? "up" : "down";
          a.swipeOriginX = a.x;
          a.swipeOriginY = a.y;
        } else {
          a.mode = "scroll";
          // Cancel the initial press so scrolling never becomes a tap or tap-recovered press.
          live.delete(e.pointerId);
          tracker.cancel(e.pointerId);
          applyScrollDelta(a, e, dy);
          return;
        }
      } else if (a.mode === "swipe-y") {
        const delta = e.clientY - a.swipeOriginY;
        const reversed = (a.swipeDir === "up" && delta > 0) || (a.swipeDir === "down" && delta < 0);
        if (reversed && !isDisconnected(a.scroller) && verticalScrollRoom(a.scroller, delta) > 0) {
          handle(
            tracker.cancel(e.pointerId),
            a.target,
            { maxTravel: Infinity, durationMs: 0, x: e.clientX, y: e.clientY },
          );
          live.delete(e.pointerId);
          a.mode = "scroll";
          a.swipeDir = null;
          a.scrolledPx = 0;
          a.prevY = a.swipeOriginY;
          a.samples.length = 0;
          a.samples.push({ y: a.swipeOriginY, t: e.timeStamp });
          applyScrollDelta(a, e, delta);
          return;
        }
      } else if (a.mode === "scroll") {
        applyScrollDelta(a, e, e.clientY - a.prevY);
        return;
      } else if (a.mode === "swipe-handoff") {
        const reversed = (a.swipeDir === "up" && e.clientY > a.swipeOriginY) || (a.swipeDir === "down" && e.clientY < a.swipeOriginY);
        if (reversed && !isDisconnected(a.scroller)) {
          handle(tracker.cancel(e.pointerId), a.target, { maxTravel: Infinity, durationMs: 0, x: e.clientX, y: e.clientY });
          a.mode = "scroll";
          a.swipeDir = null;
          const delta = e.clientY - a.swipeOriginY;
          a.prevY = a.swipeOriginY;
          applyScrollDelta(a, e, delta);
          return;
        }
        const swipeX = a.swipeOriginX + (e.clientX - a.swipeOriginX) * 0.35;
        handle(
          tracker.move(e.pointerId, swipeX, e.clientY, e.timeStamp),
          a.target,
          { maxTravel: Infinity, durationMs: 0, x: swipeX, y: e.clientY },
        );
        return;
      }
    }
    const target = targetOf(e.pointerId);
    const info = infoOf(e, false);
    handle(tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp), target, info);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!arb.has(e.pointerId) && !live.has(e.pointerId)) return;
    if (isDisconnected(el)) {
      cancelPointer(e.pointerId, e.clientX, e.clientY, e.timeStamp);
      return;
    }
    const target = targetOf(e.pointerId);
    const suppressTap = arb.get(e.pointerId)?.suppressTap ?? live.get(e.pointerId)?.suppressTap ?? false;
    const a = endArb(e.pointerId);
    if (a?.scrollOnly) {
      if (a.mode === "scroll") {
        armClickSuppression();
        const vy = scrollVelocity(a.samples, e.clientY, e.timeStamp);
        startCoast(a.scroller, vy);
      } else if (a.suppressTap) {
        armClickSuppression();
      }
      notifyEndIfIdle();
      return;
    }
    if (a?.mode === "scroll") {
      armClickSuppression();
      const vy = scrollVelocity(a.samples, e.clientY, e.timeStamp);
      startCoast(a.scroller, vy);
      notifyEndIfIdle();
      return;
    }
    if (a?.mode === "swipe-handoff") {
      const swipeX = a.swipeOriginX + (e.clientX - a.swipeOriginX) * 0.35;
      const ev = tracker.up(e.pointerId, swipeX, e.clientY, e.timeStamp);
      handle(
        ev.kind === "tap" ? { kind: "snap-back" } : ev,
        target,
        { maxTravel: Infinity, durationMs: 0, x: swipeX, y: e.clientY },
      );
      notifyEndIfIdle();
      return;
    }
    const info = infoOf(e, true);
    const ev = tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (suppressTap && (ev.kind === "tap" || ev.kind === "snap-back" || ev.kind === "wall-bounce")) {
      armClickSuppression();
      handle(ev.kind === "tap" ? { kind: "snap-back" } : ev, target, { ...info, maxTravel: Infinity });
    } else {
      handle(ev, target, info);
    }
    notifyEndIfIdle();
  };
  const onPointerCancel = (e: PointerEvent) => {
    if (!arb.has(e.pointerId) && !live.has(e.pointerId)) return;
    cancelPointer(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  };
  const onWindowPointerUp = (e: PointerEvent) => {
    if (!arb.has(e.pointerId) && !live.has(e.pointerId)) return;
    if (isDisconnected(el) || !isEventTargetInsideEl(e.target)) {
      cancelPointer(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    }
  };
  const onWindowPointerCancel = (e: PointerEvent) => {
    if (!arb.has(e.pointerId) && !live.has(e.pointerId)) return;
    cancelPointer(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  };
  const onWindowBlur = () => {
    cancelAll();
  };

  el.addEventListener("wheel", stopCoast, { passive: true });
  el.addEventListener("keydown", onKeyDown, true);
  el.addEventListener("click", onClick, true);
  el.addEventListener("pointerdown", onPointerDown);
  el.addEventListener("pointermove", onPointerMove);
  el.addEventListener("pointerup", onPointerUp);
  el.addEventListener("pointercancel", onPointerCancel);

  const win = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  if (win) {
    win.addEventListener("pointerup", onWindowPointerUp, true);
    win.addEventListener("pointercancel", onWindowPointerCancel, true);
    win.addEventListener("blur", onWindowBlur);
  }

  return () => {
    cancelAll();
    el.removeEventListener("wheel", stopCoast);
    el.removeEventListener("keydown", onKeyDown, true);
    el.removeEventListener("click", onClick, true);
    el.removeEventListener("pointerdown", onPointerDown);
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerup", onPointerUp);
    el.removeEventListener("pointercancel", onPointerCancel);
    if (win) {
      win.removeEventListener("pointerup", onWindowPointerUp, true);
      win.removeEventListener("pointercancel", onWindowPointerCancel, true);
      win.removeEventListener("blur", onWindowBlur);
    }
  };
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
