// Top-header downward swipe-to-dismiss gesture for #agentDialog (Item #382 Round 4).
// Works across the full `.thread-top` row (including starting over avatar, title, or buttons)
// without breaking normal taps or native <select> interactions, and prevents Android Chrome /
// WebView pull-to-refresh hijack while keeping #agentFeed vertical scrolling untouched.

import { releaseSheet } from "./choreography";

export const HEADER_PULL_SLOP_PX = 10;
export const HEADER_PULL_DIRECTION_RATIO = 1.25;
export const HEADER_PULL_DISMISS_MIN_PX = 88;
export const HEADER_PULL_DISMISS_HEIGHT_RATIO = 0.18;
export const HEADER_PULL_FLICK_MIN_PX = 36;
export const HEADER_PULL_FLICK_MIN_VELOCITY = 0.45; // px/ms

export type HeaderPullPhase = "pending" | "drag" | "cancel";

/** Classifies pointer delta from origin into pending, active downward drag, or cancelled gesture. */
export function classifyHeaderPullMove(dx: number, dy: number): HeaderPullPhase {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (Math.hypot(absX, absY) <= HEADER_PULL_SLOP_PX) return "pending";
  if (dy > HEADER_PULL_SLOP_PX && dy > absX * HEADER_PULL_DIRECTION_RATIO) return "drag";
  return "cancel";
}

/** Clamps sheet vertical offset during drag (1:1 downward, 0 upward). */
export function clampHeaderPullOffset(dy: number): number {
  return dy > 0 ? Math.round(dy * 10) / 10 : 0;
}

/** Decides whether releasing a downward header pull dismisses the dialog or snaps it back. */
export function shouldDismissHeaderPull(input: {
  distance: number;
  elapsedMs: number;
  dialogHeight: number;
  velocityPxPerMs?: number;
}): boolean {
  const { distance, elapsedMs, dialogHeight } = input;
  if (!Number.isFinite(distance) || distance <= 0) return false;
  const height = Number.isFinite(dialogHeight) && dialogHeight > 0 ? dialogHeight : 600;
  const distanceThreshold = Math.min(
    HEADER_PULL_DISMISS_MIN_PX,
    Math.max(56, height * HEADER_PULL_DISMISS_HEIGHT_RATIO),
  );
  if (distance >= distanceThreshold) return true;
  const vy = input.velocityPxPerMs ?? distance / Math.max(1, elapsedMs);
  return distance >= HEADER_PULL_FLICK_MIN_PX && vy >= HEADER_PULL_FLICK_MIN_VELOCITY;
}

export interface AgentHeaderPullOptions {
  dialog: HTMLDialogElement;
  header: HTMLElement;
  onDismiss: () => void;
  isBlocked?: () => boolean;
}

interface Sample {
  y: number;
  time: number;
}

interface ActivePull {
  id: number;
  x: number;
  y: number;
  time: number;
  mode: HeaderPullPhase;
  distance: number;
  samples: Sample[];
}

export function bindAgentHeaderPull(opts: AgentHeaderPullOptions): { reset: () => void } {
  const { dialog, header, onDismiss, isBlocked } = opts;
  let active: ActivePull | null = null;
  let release: Animation | null = null;
  let suppressClickUntil = 0;

  const clearStyles = () => {
    dialog.style.removeProperty("translate");
    dialog.style.transform = "";
    dialog.style.transition = "";
    delete dialog.dataset.pulling;
  };

  const reset = () => {
    active = null;
    release?.cancel();
    release = null;
    suppressClickUntil = 0;
    clearStyles();
  };

  const recentVelocity = (samples: readonly Sample[], endY: number, endTime: number): number => {
    if (samples.length === 0) return 0;
    const cutoff = endTime - 120;
    let anchor = samples[0]!;
    for (let i = samples.length - 1; i >= 0; i--) {
      anchor = samples[i]!;
      if (anchor.time <= cutoff) break;
    }
    const dt = endTime - anchor.time;
    if (dt <= 0) return 0;
    const dy = endY - anchor.y;
    return dy > 0 ? dy / dt : 0;
  };

  header.addEventListener(
    "click",
    (event) => {
      if (performance.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  header.addEventListener(
    "touchmove",
    (event) => {
      if (active?.mode === "drag" && event.cancelable) event.preventDefault();
    },
    { passive: false },
  );

  header.addEventListener("pointerdown", (event) => {
    suppressClickUntil = 0;
    if (!dialog.open || isBlocked?.() || !event.isPrimary || event.button !== 0 || active) return;
    release?.cancel();
    release = null;
    active = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      mode: "pending",
      distance: 0,
      samples: [{ y: event.clientY, time: event.timeStamp }],
    };
  });

  header.addEventListener("pointermove", (event) => {
    if (!active || event.pointerId !== active.id) return;
    const dx = event.clientX - active.x;
    const dy = event.clientY - active.y;
    if (active.mode === "pending") {
      const next = classifyHeaderPullMove(dx, dy);
      if (next === "pending") return;
      if (next === "cancel") {
        active.mode = "cancel";
        return;
      }
      active.mode = "drag";
      dialog.dataset.pulling = "1";
      try {
        header.setPointerCapture(event.pointerId);
      } catch {
        /* pointer may be synthetic or already released */
      }
    }
    if (active.mode !== "drag") return;
    const offset = clampHeaderPullOffset(dy);
    active.distance = offset;
    active.samples.push({ y: event.clientY, time: event.timeStamp });
    if (active.samples.length > 8) active.samples.shift();
    dialog.style.translate = `0 ${offset}px`;
  });

  const finish = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.id) return;
    const st = active;
    active = null;
    if (st.mode !== "drag") return;
    suppressClickUntil = performance.now() + 400;
    const vy = recentVelocity(st.samples, event.clientY, event.timeStamp);
    const willDismiss =
      event.type === "pointerup" &&
      shouldDismissHeaderPull({
        distance: st.distance,
        elapsedMs: event.timeStamp - st.time,
        dialogHeight: dialog.clientHeight || 600,
        velocityPxPerMs: vy,
      });
    delete dialog.dataset.pulling;
    dialog.style.removeProperty("translate");
    if (!dialog.open) {
      clearStyles();
      return;
    }
    const seq = (release = releaseSheet(dialog, st.distance, willDismiss));
    const settle = () => {
      if (seq !== release) return;
      release = null;
      clearStyles();
      if (willDismiss && dialog.open) onDismiss();
    };
    if (seq) {
      void seq.finished.then(settle, () => {
        if (seq === release) {
          release = null;
          clearStyles();
        }
      });
    } else {
      settle();
    }
  };

  header.addEventListener("pointerup", finish);
  header.addEventListener("pointercancel", finish);
  header.addEventListener("lostpointercapture", finish);
  dialog.addEventListener("close", reset);
  dialog.addEventListener("cancel", reset);

  return { reset };
}
