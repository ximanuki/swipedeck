// Pure decision and math helpers for #agentDialog horizontal swipe switching (Item #446):
// - Feed body horizontal touch swipe -> adjacent bot in the snapshotted top rail order
// - Destination bar horizontal touch/pen swipe -> adjacent open conversation in switcher order
// Zero DOM dependencies so every guard, threshold, boundary, and scroll-room invariant is
// deterministically unit-tested.

import type { SessionSwitcherModel, SessionViewItem } from "./session-switcher-model";

export const FEED_EDGE_GUARD_PX = 28;
export const FEED_LOCK_X_PX = 14;
export const FEED_LOCK_RATIO = 1.6;
export const FEED_CANCEL_Y_PX = 10;
export const FEED_COMMIT_PX = 64;
export const FEED_FLICK_MIN_PX = 30;
export const FEED_FLICK_MIN_VELOCITY = 0.45; // px/ms
export const FEED_RUBBER_MAX_PX = 28;
export const FEED_DRAG_MAX_PX = 64;

export const DEST_TAP_SLOP_PX = 10;
export const DEST_LOCK_X_PX = 10;
export const DEST_LOCK_RATIO = 1.3;
export const DEST_CANCEL_Y_PX = 10;
export const DEST_COMMIT_PX = 28;
export const DEST_RUBBER_MAX_PX = 14;
export const DEST_DRAG_MAX_PX = 28;

export type HorizontalSwipePhase = "pending" | "horizontal" | "cancel";

export interface HorizontalLockOptions {
  lockX: number;
  lockRatio: number;
  cancelY: number;
}

export interface SwipeSample {
  x: number;
  time: number;
}

export interface ScrollableMetrics {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
  overflowX: string;
}

export interface SwipeNeighbor<T> {
  target: T;
  targetIndex: number;
  /** +1 when swiping left (moving to next item), -1 when swiping right (moving to previous item). */
  step: -1 | 1;
}

/**
 * Protects Android system edge-back gestures: any touch starting within `margin` px of the left
 * or right viewport edge is ignored.
 */
export function isEdgeGuarded(
  clientX: number,
  viewportWidth: number,
  margin = FEED_EDGE_GUARD_PX,
): boolean {
  if (!Number.isFinite(clientX) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return true;
  }
  return clientX < margin || clientX > viewportWidth - margin;
}

/**
 * Classifies pointer displacement from origin into pending, locked horizontal swipe, or cancelled
 * (vertical scroll / diagonal drift).
 */
export function classifyHorizontalSwipe(
  dx: number,
  dy: number,
  opts: HorizontalLockOptions,
): HorizontalSwipePhase {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX >= opts.lockX && absX > absY * opts.lockRatio) {
    return "horizontal";
  }
  if (absY >= opts.cancelY) {
    return "cancel";
  }
  return "pending";
}

/**
 * Freezes the visible top-rail bot order at the moment `#agentDialog` opens so background activity
 * reordering the rail never breaks left/right back-and-forth swiping within the same open session.
 */
export function snapshotAgentOrder(orderedAgents: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of orderedAgents) {
    const name = raw.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/**
 * Resolves the target channel key when swiping to `agent` inside an open `#agentDialog`:
 * - If this dialog session already visited or selected a channel for `agent`, keep it.
 * - Otherwise (first visit in this session), fall back to `initialChannelForAgent` (unread-first)
 *   in live mode.
 */
export function resolveTargetChannelForAgentSwitch(input: {
  agent: string;
  sessionChannels: ReadonlyMap<string, string>;
  initialChannelForAgent?: (agent: string) => string | undefined;
  isLive: boolean;
}): string | undefined {
  const remembered = input.sessionChannels.get(input.agent);
  if (remembered) return remembered;
  return input.isLive ? input.initialChannelForAgent?.(input.agent) : undefined;
}

/**
 * Returns true when history view should block horizontal bot swiping on `#agentFeed`.
 * Explicit user-toggled history (when the bot has channels to return to) blocks bot swipes;
 * automatic read-only history fallback (0 open/closed channels, e.g. offline external bots)
 * permits swiping out to adjacent bots so the user is never trapped.
 */
export function isHistoryBlockingBotSwipe(history: boolean, channelCount: number): boolean {
  return history && channelCount > 0;
}

/**
 * Resolves the swipe neighbor without wrap-around:
 * - Swiping left (`dx < 0`) moves to the next item (`currentIndex + 1`).
 * - Swiping right (`dx > 0`) moves to the previous item (`currentIndex - 1`).
 * Returns `null` at boundaries or when fewer than 2 items exist.
 */
export function resolveSwipeNeighbor<T>(
  items: readonly T[],
  currentIndex: number,
  dx: number,
): SwipeNeighbor<T> | null {
  if (items.length < 2 || currentIndex < 0 || currentIndex >= items.length || dx === 0 || !Number.isFinite(dx)) {
    return null;
  }
  const step: -1 | 1 = dx < 0 ? 1 : -1;
  const targetIndex = currentIndex + step;
  if (targetIndex < 0 || targetIndex >= items.length) return null;
  return {
    target: items[targetIndex]!,
    targetIndex,
    step,
  };
}

/**
 * Returns the swipeable open conversations in the exact switcher sheet order:
 * Home first, then remaining open conversations newest-first.
 * Closed, offline, and paused conversations are excluded to prevent mis-sends.
 */
export function resolveOpenSessionOrder(model: SessionSwitcherModel | null): SessionViewItem[] {
  if (!model) return [];
  const ordered: SessionViewItem[] = [];
  if (model.home) ordered.push(model.home);
  ordered.push(...model.recent);
  return ordered.filter((item) => item.channel.state === "open" && !item.isClosed);
}

/**
 * Computes damped horizontal drag translation:
 * - When a neighbor exists: smooth capped follow.
 * - At boundaries (no neighbor): asymptotic rubber-band resistance capped at `maxRubber`.
 */
export function dampedDragOffset(
  dx: number,
  hasNeighbor: boolean,
  opts: { maxDrag: number; maxRubber: number; followFactor?: number },
): number {
  if (!Number.isFinite(dx) || dx === 0) return 0;
  const sign = dx < 0 ? -1 : 1;
  const abs = Math.abs(dx);
  if (!hasNeighbor) {
    const val = opts.maxRubber * (1 - Math.exp(-abs / 72));
    return Math.round(sign * Math.min(opts.maxRubber, val) * 10) / 10;
  }
  const factor = opts.followFactor ?? 0.48;
  const linear = abs * factor;
  const val =
    linear <= opts.maxDrag * 0.65
      ? linear
      : opts.maxDrag * 0.65 +
        opts.maxDrag * 0.35 * (1 - Math.exp(-(linear - opts.maxDrag * 0.65) / (opts.maxDrag * 0.6)));
  return Math.round(sign * Math.min(opts.maxDrag, val) * 10) / 10;
}

/**
 * Computes recent horizontal velocity (px/ms, signed) over the last ~120ms of pointer samples.
 */
export function recentHorizontalVelocity(
  samples: readonly SwipeSample[],
  endX: number,
  endTime: number,
): number {
  if (samples.length === 0) return 0;
  const cutoff = endTime - 120;
  let anchor = samples[samples.length - 1]!;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!;
    if (s.time < cutoff) {
      // Only fall back to an older sample if no sample sits inside the 120ms window with dt > 0.
      if (anchor.time >= endTime) anchor = s;
      break;
    }
    anchor = s;
  }
  const dt = endTime - anchor.time;
  if (dt <= 0) return 0;
  return (endX - anchor.x) / dt;
}

/**
 * Decides whether releasing a feed swipe commits a bot switch (distance threshold or brisk flick).
 */
export function shouldCommitFeedSwipe(input: {
  dx: number;
  elapsedMs: number;
  velocityPxPerMs?: number;
  hasNeighbor: boolean;
}): boolean {
  if (!input.hasNeighbor || !Number.isFinite(input.dx) || input.dx === 0) return false;
  const absX = Math.abs(input.dx);
  if (absX >= FEED_COMMIT_PX) return true;
  const rawV =
    input.velocityPxPerMs !== undefined
      ? input.velocityPxPerMs
      : input.dx / Math.max(1, input.elapsedMs);
  // Flick velocity must agree with the overall displacement direction.
  if (Math.sign(rawV) !== Math.sign(input.dx)) return false;
  return absX >= FEED_FLICK_MIN_PX && Math.abs(rawV) >= FEED_FLICK_MIN_VELOCITY;
}

/**
 * Decides whether releasing a destination-bar swipe commits a conversation switch.
 */
export function shouldCommitDestSwipe(input: { dx: number; hasNeighbor: boolean }): boolean {
  if (!input.hasNeighbor || !Number.isFinite(input.dx)) return false;
  return Math.abs(input.dx) >= DEST_COMMIT_PX;
}

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

/**
 * Returns true when any ancestor between the touch target and `#agentFeed` can still scroll
 * horizontally in the direction the finger is dragging:
 * - Dragging left (`dx < 0`) scrolls content right (`scrollLeft` increases toward `scrollWidth - clientWidth`).
 * - Dragging right (`dx > 0`) scrolls content left (`scrollLeft` decreases toward `0`).
 */
export function hasHorizontalScrollRoom(
  ancestors: readonly ScrollableMetrics[],
  dx: number,
): boolean {
  if (!Number.isFinite(dx) || dx === 0) return false;
  for (const el of ancestors) {
    if (!SCROLLABLE_OVERFLOW.has(el.overflowX)) continue;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 2) continue;
    if (dx < 0 && el.scrollLeft < maxScroll - 2) return true;
    if (dx > 0 && el.scrollLeft > 2) return true;
  }
  return false;
}
