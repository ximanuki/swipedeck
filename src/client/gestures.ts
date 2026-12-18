// Pure gesture state machine (no DOM). Fed with pointer samples, it emits what the UI should do.
// Used for both the compact card (zoomable=false) and the fullscreen stage (zoomable=true).

import type { Direction } from "../shared/types";

export interface GestureConfig {
  /** Max travel (px) for a tap. Anything further is a drag. */
  tapTravel: number;
  /** Max duration (ms) for a tap. */
  tapMaxMs: number;
  /** Distance (px) along the main axis that locks / commits a decision. */
  commitDistance: number;
  /** A quick flick commits from this distance if velocity >= flickVelocity. */
  flickMinDistance: number;
  /** px per ms. */
  flickVelocity: number;
  /** Rubber-band clamp for a null (wall) edge. */
  wallMax: number;
  /** Raw pull toward a wall that triggers the bump indicator / thud. */
  wallBumpAt: number;
  minScale: number;
  maxScale: number;
  /** Above this scale, a 1-finger drag pans instead of swiping. */
  zoomEpsilon: number;
  doubleTapMs: number;
}

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  tapTravel: 8,
  tapMaxMs: 350,
  commitDistance: 80,
  flickMinDistance: 48,
  flickVelocity: 0.9,
  wallMax: 28,
  wallBumpAt: 24,
  minScale: 1,
  maxScale: 3.5,
  zoomEpsilon: 1.08,
  doubleTapMs: 300,
};

export type EdgeAvailability = Record<Direction, boolean>;

export function classifyDirection(dx: number, dy: number): Direction {
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

export function isTap(travel: number, durationMs: number, cfg: GestureConfig = DEFAULT_GESTURE_CONFIG): boolean {
  return travel < cfg.tapTravel && durationMs < cfg.tapMaxMs;
}

/** Smooth rubber band: grows quickly at first, never reaches `max`. */
export function rubberBand(d: number, max: number): number {
  const sign = d < 0 ? -1 : 1;
  const a = Math.abs(d);
  // 0.98 keeps the asymptote strictly below `max` even after float rounding.
  return sign * max * 0.98 * (1 - Math.exp(-a / (max * 1.6)));
}

export function clampScale(s: number, cfg: GestureConfig = DEFAULT_GESTURE_CONFIG): number {
  return Math.min(cfg.maxScale, Math.max(cfg.minScale, s));
}

export interface DragView {
  dir: Direction;
  /** Raw pointer delta. */
  rawX: number;
  rawY: number;
  /** Visual offset to apply (rubber-banded on walls). */
  x: number;
  y: number;
  /** 0..1 progress toward the commit distance. */
  progress: number;
  locked: boolean;
  /** The user pulled back from the commit line. */
  returning?: boolean;
  wall: boolean;
}

/** Visual + semantic interpretation of a drag delta given which edges are available. */
export function resolveDrag(dx: number, dy: number, edges: EdgeAvailability, cfg: GestureConfig = DEFAULT_GESTURE_CONFIG): DragView {
  const dir = classifyDirection(dx, dy);
  const main = dir === "left" || dir === "right" ? Math.abs(dx) : Math.abs(dy);
  const wall = !edges[dir];
  if (wall) {
    // Both axes are damped so the card can never leave the wall's ±28px envelope.
    return {
      dir,
      rawX: dx,
      rawY: dy,
      x: rubberBand(dx, cfg.wallMax),
      y: rubberBand(dy, cfg.wallMax),
      progress: 0,
      locked: false,
      wall: true,
    };
  }
  return {
    dir,
    rawX: dx,
    rawY: dy,
    x: dx,
    y: dy,
    progress: Math.min(1, main / cfg.commitDistance),
    locked: main >= cfg.commitDistance,
    wall: false,
  };
}

export type GestureEvent =
  | { kind: "none" }
  | { kind: "press" }
  | { kind: "drag"; view: DragView; lockChanged: boolean; bump: boolean }
  | { kind: "tap" }
  | { kind: "double-tap" }
  | { kind: "commit"; dir: Direction; view: DragView }
  | { kind: "wall-bounce"; dir: Direction }
  | { kind: "snap-back" }
  | { kind: "zoom"; scale: number; panX: number; panY: number; zoomed: boolean };

interface Pt {
  x: number;
  y: number;
  sx: number;
  sy: number;
  t0: number;
}

export interface TrackerOptions {
  edges: () => EdgeAvailability;
  zoomable: boolean;
  config?: Partial<GestureConfig>;
  /** Optional external drag guard (e.g. active image comparison slider drag). */
  isBlocked?: () => boolean;
}

/**
 * State machine:
 *   idle -> press (1 pointer) -> drag (travel >= 8px) -> commit | snap-back | wall-bounce
 *                              -> tap  (travel < 8px, < 350ms)
 *   press + 2nd pointer (zoomable) -> pinch -> pan (while scale > zoomEpsilon)
 * Once a gesture becomes pinch/pan it never turns into a swipe until all pointers lift.
 */
export class GestureTracker {
  readonly cfg: GestureConfig;
  private pts = new Map<number, Pt>();
  private phase: "idle" | "press" | "drag" | "pinch" | "pan" = "idle";
  private lastLocked: Direction | null = null;
  private crossed = false;
  private bumped = false;
  private allowFlick = true;
  private lastTapAt = -Infinity;
  private samples: Array<{ x: number; y: number; t: number }> = [];
  scale = 1;
  panX = 0;
  panY = 0;
  private pinchStart = { dist: 1, scale: 1, mx: 0, my: 0, panX: 0, panY: 0 };
  private panStart = { x: 0, y: 0, panX: 0, panY: 0 };

  constructor(private opts: TrackerOptions) {
    this.cfg = { ...DEFAULT_GESTURE_CONFIG, ...(opts.config ?? {}) };
  }

  get isZoomed(): boolean {
    return this.scale > this.cfg.zoomEpsilon;
  }

  get zoomable(): boolean {
    return this.opts.zoomable;
  }

  get active(): boolean {
    return this.pts.size > 0;
  }

  get currentPhase(): string {
    return this.phase;
  }

  resetZoom(): GestureEvent {
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    return { kind: "zoom", scale: 1, panX: 0, panY: 0, zoomed: false };
  }

  private zoomEvent(): GestureEvent {
    return { kind: "zoom", scale: this.scale, panX: this.panX, panY: this.panY, zoomed: this.isZoomed };
  }

  private twoPoints(): [Pt, Pt] | null {
    const v = [...this.pts.values()];
    return v.length >= 2 ? [v[0]!, v[1]!] : null;
  }

  down(id: number, x: number, y: number, t: number, opts?: { allowFlick?: boolean }): GestureEvent {
    if (this.opts.isBlocked?.()) return { kind: "none" };
    this.pts.set(id, { x, y, sx: x, sy: y, t0: t });
    if (this.pts.size === 1) {
      this.lastLocked = null;
      this.crossed = false;
      this.bumped = false;
      this.allowFlick = opts?.allowFlick ?? true;
      this.samples = [{ x, y, t }];
      if (this.opts.zoomable && this.isZoomed) {
        this.phase = "pan";
        this.panStart = { x, y, panX: this.panX, panY: this.panY };
      } else {
        this.phase = "press";
      }
      return { kind: "press" };
    }
    if (this.opts.zoomable && this.pts.size === 2) {
      const two = this.twoPoints()!;
      const wasDrag = this.phase === "drag";
      this.phase = "pinch";
      this.pinchStart = {
        dist: Math.max(1, Math.hypot(two[0].x - two[1].x, two[0].y - two[1].y)),
        scale: this.scale,
        mx: (two[0].x + two[1].x) / 2,
        my: (two[0].y + two[1].y) / 2,
        panX: this.panX,
        panY: this.panY,
      };
      return wasDrag ? { kind: "snap-back" } : this.zoomEvent();
    }
    return { kind: "none" };
  }

  move(id: number, x: number, y: number, t: number): GestureEvent {
    if (this.opts.isBlocked?.()) return this.cancel(id);
    const p = this.pts.get(id);
    if (!p) return { kind: "none" };
    p.x = x;
    p.y = y;
    if (this.phase === "pinch") {
      const two = this.twoPoints();
      if (!two) return { kind: "none" };
      const dist = Math.max(1, Math.hypot(two[0].x - two[1].x, two[0].y - two[1].y));
      this.scale = clampScale(this.pinchStart.scale * (dist / this.pinchStart.dist), this.cfg);
      const mx = (two[0].x + two[1].x) / 2;
      const my = (two[0].y + two[1].y) / 2;
      this.panX = this.pinchStart.panX + (mx - this.pinchStart.mx);
      this.panY = this.pinchStart.panY + (my - this.pinchStart.my);
      return this.zoomEvent();
    }
    if (this.phase === "pan") {
      if (this.pts.size !== 1) return { kind: "none" };
      this.panX = this.panStart.panX + (x - this.panStart.x);
      this.panY = this.panStart.panY + (y - this.panStart.y);
      return this.zoomEvent();
    }
    if (this.phase !== "press" && this.phase !== "drag") return { kind: "none" };
    const dx = x - p.sx;
    const dy = y - p.sy;
    this.samples.push({ x, y, t });
    if (this.samples.length > 6) this.samples.shift();
    if (this.phase === "press") {
      if (Math.hypot(dx, dy) < this.cfg.tapTravel) return { kind: "none" };
      this.phase = "drag";
    }
    const view = resolveDrag(dx, dy, this.opts.edges(), this.cfg);
    if (view.locked) this.crossed = true;
    view.returning = this.crossed && !view.locked;
    const lockedDir = view.locked ? view.dir : null;
    const lockChanged = lockedDir !== null && lockedDir !== this.lastLocked;
    this.lastLocked = lockedDir;
    let bump = false;
    if (view.wall) {
      const main = view.dir === "left" || view.dir === "right" ? Math.abs(dx) : Math.abs(dy);
      if (main >= this.cfg.wallBumpAt && !this.bumped) {
        this.bumped = true;
        bump = true;
      }
    } else {
      this.bumped = false;
    }
    return { kind: "drag", view, lockChanged, bump };
  }

  // Project velocity onto the final edge. A fast pull back is not
  // a flick. Include release time so resting on a short swipe cancels it.
  private velocity(dir: Direction, x: number, y: number, time: number): number {
    const s = this.samples;
    if (s.length < 2) return 0;
    const a = s[0]!;
    const projection = (px: number, py: number) =>
      dir === "left" ? -px : dir === "right" ? px : dir === "up" ? -py : py;
    const end = projection(x, y);
    if (s.some((p) => projection(p.x, p.y) - end > this.cfg.tapTravel)) return 0;
    return (end - projection(a.x, a.y)) / Math.max(1, time - a.t);
  }

  up(id: number, x: number, y: number, t: number): GestureEvent {
    const p = this.pts.get(id);
    if (!p) return { kind: "none" };
    p.x = x;
    p.y = y;
    const phase = this.phase;
    this.pts.delete(id);

    if (phase === "pinch") {
      if (this.pts.size === 1) {
        // Continue as a pan with the remaining finger; never a swipe.
        const rest = [...this.pts.values()][0]!;
        this.phase = "pan";
        this.panStart = { x: rest.x, y: rest.y, panX: this.panX, panY: this.panY };
        return this.zoomEvent();
      }
      this.phase = "idle";
      if (!this.isZoomed) return this.resetZoom();
      return this.zoomEvent();
    }
    if (phase === "pan") {
      if (this.pts.size === 0) {
        this.phase = "idle";
        if (!this.isZoomed) return this.resetZoom();
        const travel = Math.hypot(x - p.sx, y - p.sy);
        if (isTap(travel, t - p.t0, this.cfg)) {
          if (t - this.lastTapAt < this.cfg.doubleTapMs) {
            this.lastTapAt = -Infinity;
            this.resetZoom();
            return { kind: "double-tap" };
          }
          this.lastTapAt = t;
        }
      }
      return this.zoomEvent();
    }
    if (this.pts.size > 0) return { kind: "none" };
    this.phase = "idle";
    const dx = x - p.sx;
    const dy = y - p.sy;
    if (phase === "press") {
      if (isTap(Math.hypot(dx, dy), t - p.t0, this.cfg)) {
        const dbl = t - this.lastTapAt < this.cfg.doubleTapMs;
        this.lastTapAt = dbl ? -Infinity : t;
        return dbl && this.opts.zoomable ? { kind: "double-tap" } : { kind: "tap" };
      }
      return { kind: "snap-back" };
    }
    if (phase !== "drag") return { kind: "none" };
    const view = resolveDrag(dx, dy, this.opts.edges(), this.cfg);
    if (view.wall) {
      const main = view.dir === "left" || view.dir === "right" ? Math.abs(dx) : Math.abs(dy);
      return main >= this.cfg.wallBumpAt ? { kind: "wall-bounce", dir: view.dir } : { kind: "snap-back" };
    }
    const main = view.dir === "left" || view.dir === "right" ? Math.abs(dx) : Math.abs(dy);
    const flick = this.allowFlick && !this.crossed && main >= this.cfg.flickMinDistance && this.velocity(view.dir, x, y, t) >= this.cfg.flickVelocity;
    if (view.locked || flick) return { kind: "commit", dir: view.dir, view };
    return { kind: "snap-back" };
  }

  cancel(id: number): GestureEvent {
    const had = this.pts.delete(id);
    if (!had) return { kind: "none" };
    if (this.pts.size === 0) {
      const wasDrag = this.phase === "drag";
      this.phase = "idle";
      return wasDrag ? { kind: "snap-back" } : { kind: "none" };
    }
    return { kind: "none" };
  }
}
