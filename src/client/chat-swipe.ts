// Horizontal touch swipe controller for #agentFeed bot switching (Item #446).
// Strictly DOM-only (zero innerHTML). Touch-only so desktop mouse text selection is untouched.

import { avatarImg, resolveAgentDisplayName } from "./avatars";
import {
  classifyHorizontalSwipe,
  dampedDragOffset,
  FEED_CANCEL_Y_PX,
  FEED_COMMIT_PX,
  FEED_DRAG_MAX_PX,
  FEED_EDGE_GUARD_PX,
  FEED_LOCK_RATIO,
  FEED_LOCK_X_PX,
  FEED_RUBBER_MAX_PX,
  hasHorizontalScrollRoom,
  isEdgeGuarded,
  recentHorizontalVelocity,
  resolveSwipeNeighbor,
  shouldCommitFeedSwipe,
  type HorizontalSwipePhase,
  type ScrollableMetrics,
  type SwipeSample,
} from "./chat-swipe-model";
import { t } from "./i18n";
import { icon } from "./icons";
import { reduced } from "./motion";

export interface FeedBotSwipeOptions {
  dialog: HTMLDialogElement;
  feed: HTMLElement;
  hint: HTMLElement;
  getAgents: () => readonly string[];
  getCurrentAgent: () => string | null;
  getUnreadCount: (agent: string) => number;
  isBlocked: (event?: Event) => boolean;
  onLock?: () => void;
  onSwitch: (nextAgent: string, step: -1 | 1) => void;
  haptic?: () => void;
}

export interface FeedBotSwipeController {
  reset: () => void;
  animateIn: (step: -1 | 1) => void;
}

interface TrackedScroller {
  el: HTMLElement;
  initial: ScrollableMetrics;
}

interface ActiveFeedSwipe {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  lastDx: number;
  mode: HorizontalSwipePhase;
  readyHapticFired: boolean;
  samples: SwipeSample[];
  scrollers: TrackedScroller[];
}

const SCROLLABLE_X = new Set(["auto", "scroll", "overlay"]);

function collectHorizontalScrollers(target: EventTarget | null, stopAt: HTMLElement): TrackedScroller[] {
  const out: TrackedScroller[] = [];
  let node = target instanceof Element ? target : null;
  while (node && node !== stopAt) {
    if (node instanceof HTMLElement) {
      const overflowX = getComputedStyle(node).overflowX;
      if (SCROLLABLE_X.has(overflowX) && node.scrollWidth > node.clientWidth + 2) {
        out.push({
          el: node,
          initial: {
            scrollWidth: node.scrollWidth,
            clientWidth: node.clientWidth,
            scrollLeft: node.scrollLeft,
            overflowX,
          },
        });
      }
    }
    node = node.parentElement;
  }
  return out;
}

function liveMetrics(scrollers: readonly TrackedScroller[]): ScrollableMetrics[] {
  return scrollers.map(({ el, initial }) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    scrollLeft: el.scrollLeft,
    overflowX: initial.overflowX,
  }));
}

function anyScrollerMoved(scrollers: readonly TrackedScroller[]): boolean {
  return scrollers.some(({ el, initial }) => Math.abs(el.scrollLeft - initial.scrollLeft) >= 2);
}

export function bindFeedBotSwipe(opts: FeedBotSwipeOptions): FeedBotSwipeController {
  const { dialog, feed, hint } = opts;
  const activeTouchIds = new Set<number>();
  let active: ActiveFeedSwipe | null = null;
  let winBound = false;
  let suppressClickUntil = 0;
  let renderedHintSig = "";
  let currentAnim: Animation | null = null;

  const hideHint = () => {
    hint.hidden = true;
    delete hint.dataset.side;
    delete hint.dataset.ready;
    hint.style.removeProperty("--swipe-p");
    hint.style.removeProperty("--swipe-hint-y");
    hint.removeAttribute("aria-label");
    renderedHintSig = "";
  };

  const clearFeedTransform = () => {
    feed.style.transform = "";
    feed.style.transition = "";
    delete dialog.dataset.swiping;
    delete dialog.dataset.swipeEdge;
  };

  const snapBackFeed = (fromOffset: number) => {
    delete dialog.dataset.swiping;
    delete dialog.dataset.swipeEdge;
    hideHint();
    if (reduced() || Math.abs(fromOffset) < 1 || typeof feed.animate !== "function") {
      clearFeedTransform();
      return;
    }
    currentAnim?.cancel();
    feed.style.transform = "";
    const anim = (currentAnim = feed.animate(
      [{ transform: `translateX(${fromOffset}px)` }, { transform: "translateX(0px)" }],
      { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    ));
    void anim.finished.then(
      () => {
        if (currentAnim === anim) currentAnim = null;
      },
      () => {
        if (currentAnim === anim) currentAnim = null;
      },
    );
  };

  const detachWindow = () => {
    if (!winBound) return;
    winBound = false;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("blur", onWindowBlur);
  };

  const attachWindow = () => {
    if (winBound) return;
    winBound = true;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onWindowBlur);
  };

  const reset = () => {
    active = null;
    activeTouchIds.clear();
    detachWindow();
    currentAnim?.cancel();
    currentAnim = null;
    suppressClickUntil = 0;
    hideHint();
    clearFeedTransform();
  };

  const positionHintY = () => {
    const dlgRect = dialog.getBoundingClientRect();
    const feedRect = feed.getBoundingClientRect();
    if (dlgRect.height > 0 && feedRect.height > 0) {
      const midY = Math.round(feedRect.top - dlgRect.top + feedRect.height * 0.46);
      hint.style.setProperty("--swipe-hint-y", `${midY}px`);
    }
  };

  const renderHint = (targetAgent: string, step: -1 | 1, absDx: number, ready: boolean) => {
    const side = step > 0 ? "right" : "left";
    const unread = opts.getUnreadCount(targetAgent);
    const displayName = resolveAgentDisplayName(targetAgent);
    const sig = `${side}|${targetAgent}|${displayName}|${unread}`;

    if (sig !== renderedHintSig) {
      renderedHintSig = sig;
      const chev = icon(step > 0 ? "swipeRight" : "swipeLeft");
      chev.classList.add("chat-swipe-chev");
      chev.setAttribute("aria-hidden", "true");

      const av = avatarImg(targetAgent, "chat-swipe-av", true);

      const name = document.createElement("span");
      name.className = "chat-swipe-name";
      name.setAttribute("data-testid", "agent-swipe-hint-name");
      name.textContent = displayName;

      const frag = document.createDocumentFragment();
      if (side === "left") {
        frag.append(chev, av, name);
      } else {
        frag.append(av, name);
      }
      if (unread > 0) {
        const badge = document.createElement("span");
        badge.className = "chat-swipe-unread";
        badge.setAttribute("data-testid", "agent-swipe-hint-unread");
        badge.textContent = String(unread);
        badge.setAttribute("aria-label", t("chat.swipe.unread", { n: unread }));
        frag.append(badge);
      }
      if (side === "right") {
        frag.append(chev);
      }
      hint.replaceChildren(frag);
      positionHintY();
    }

    const progress = Math.min(1, Math.max(0.08, (absDx - FEED_LOCK_X_PX) / (FEED_COMMIT_PX - FEED_LOCK_X_PX)));
    hint.hidden = false;
    hint.dataset.side = side;
    hint.dataset.ready = String(ready);
    hint.dataset.targetAgent = targetAgent;
    hint.style.setProperty("--swipe-p", progress.toFixed(3));
    hint.setAttribute(
      "aria-label",
      t(step > 0 ? "chat.swipe.nextBot" : "chat.swipe.prevBot", { agent: displayName }),
    );
  };

  const resolveCurrentNeighbor = (dx: number) => {
    const agents = opts.getAgents();
    const current = opts.getCurrentAgent();
    if (!current || agents.length < 2) return null;
    const idx = agents.indexOf(current);
    return resolveSwipeNeighbor(agents, idx, dx);
  };

  const cancelActive = (snap = true) => {
    const prev = active;
    active = null;
    detachWindow();
    if (!prev) return;
    if (prev.mode === "horizontal") {
      const neighbor = resolveCurrentNeighbor(prev.lastDx);
      const offset = dampedDragOffset(prev.lastDx, Boolean(neighbor), {
        maxDrag: FEED_DRAG_MAX_PX,
        maxRubber: FEED_RUBBER_MAX_PX,
      });
      if (snap) snapBackFeed(offset);
      else {
        hideHint();
        clearFeedTransform();
      }
    }
  };

  const finish = (event: PointerEvent | null, allowCommit: boolean) => {
    if (!active) return;
    if (event && event.pointerId !== active.pointerId) return;
    const st = active;
    active = null;
    detachWindow();
    if (st.mode !== "horizontal") return;

    suppressClickUntil = performance.now() + 350;
    const endX = event ? event.clientX : st.startX + st.lastDx;
    const endTime = event ? event.timeStamp : performance.now();
    const dx = endX - st.startX;
    const neighbor = resolveCurrentNeighbor(dx);
    const vx = recentHorizontalVelocity(st.samples, endX, endTime);
    const commit =
      allowCommit &&
      event !== null &&
      !opts.isBlocked() &&
      neighbor !== null &&
      shouldCommitFeedSwipe({
        dx,
        elapsedMs: endTime - st.startTime,
        velocityPxPerMs: vx,
        hasNeighbor: true,
      });

    if (commit && neighbor) {
      if (!st.readyHapticFired) opts.haptic?.();
      hideHint();
      clearFeedTransform();
      opts.onSwitch(neighbor.target, neighbor.step);
      return;
    }

    const offset = dampedDragOffset(dx, Boolean(neighbor), {
      maxDrag: FEED_DRAG_MAX_PX,
      maxRubber: FEED_RUBBER_MAX_PX,
    });
    snapBackFeed(offset);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    if (opts.isBlocked() || activeTouchIds.size > 1) {
      cancelActive(true);
      return;
    }

    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    active.lastDx = dx;

    if (active.mode === "pending") {
      const phase = classifyHorizontalSwipe(dx, dy, {
        lockX: FEED_LOCK_X_PX,
        lockRatio: FEED_LOCK_RATIO,
        cancelY: FEED_CANCEL_Y_PX,
      });
      if (phase === "pending") return;
      if (phase === "cancel") {
        active = null;
        detachWindow();
        return;
      }
      // Protect horizontally scrollable elements (<pre>, <code>, <table>, .md-scroll) that still have
      // room to scroll in the finger's drag direction (or have already begun scrolling).
      if (
        active.scrollers.length > 0 &&
        (anyScrollerMoved(active.scrollers) ||
          hasHorizontalScrollRoom(
            active.scrollers.map((s) => s.initial),
            dx,
          ) ||
          hasHorizontalScrollRoom(liveMetrics(active.scrollers), dx))
      ) {
        active = null;
        detachWindow();
        return;
      }
      active.mode = "horizontal";
      dialog.dataset.swiping = "bot";
      opts.onLock?.();
      currentAnim?.cancel();
      currentAnim = null;
    }

    if (active.mode !== "horizontal") return;

    active.samples.push({ x: event.clientX, time: event.timeStamp });
    if (active.samples.length > 8) active.samples.shift();

    const neighbor = resolveCurrentNeighbor(dx);
    const hasNeighbor = neighbor !== null;
    const offset = dampedDragOffset(dx, hasNeighbor, {
      maxDrag: FEED_DRAG_MAX_PX,
      maxRubber: FEED_RUBBER_MAX_PX,
    });
    if (!reduced()) {
      feed.style.transform = `translateX(${offset}px)`;
    }

    if (neighbor) {
      delete dialog.dataset.swipeEdge;
      const ready = Math.abs(dx) >= FEED_COMMIT_PX;
      if (ready && !active.readyHapticFired) {
        active.readyHapticFired = true;
        opts.haptic?.();
      } else if (!ready && active.readyHapticFired) {
        active.readyHapticFired = false;
      }
      renderHint(neighbor.target, neighbor.step, Math.abs(dx), ready);
    } else {
      active.readyHapticFired = false;
      hideHint();
      dialog.dataset.swipeEdge = dx > 0 ? "start" : "end";
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    activeTouchIds.delete(event.pointerId);
    finish(event, true);
  };
  const onPointerCancel = (event: PointerEvent) => {
    activeTouchIds.delete(event.pointerId);
    finish(event, false);
  };
  const onWindowBlur = () => {
    activeTouchIds.clear();
    finish(null, false);
  };

  feed.addEventListener(
    "click",
    (event) => {
      if (event.detail !== 0 && performance.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  feed.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length > 1) cancelActive(true);
    },
    { passive: true },
  );

  feed.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) {
        cancelActive(true);
        return;
      }
      if (active?.mode === "horizontal" && event.cancelable) {
        event.preventDefault();
      }
    },
    { passive: false },
  );

  feed.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    activeTouchIds.add(event.pointerId);
    if (activeTouchIds.size > 1 || !event.isPrimary) {
      cancelActive(true);
      return;
    }
    suppressClickUntil = 0;
    if (event.button !== 0 || opts.isBlocked(event) || active) return;
    if (isEdgeGuarded(event.clientX, window.innerWidth, FEED_EDGE_GUARD_PX)) return;

    const agents = opts.getAgents();
    const current = opts.getCurrentAgent();
    if (agents.length < 2 || !current || !agents.includes(current)) return;

    active = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: event.timeStamp,
      lastDx: 0,
      mode: "pending",
      readyHapticFired: false,
      samples: [{ x: event.clientX, time: event.timeStamp }],
      scrollers: collectHorizontalScrollers(event.target, feed),
    };
    attachWindow();
  });

  // Always clean up stale touch pointer ids even when released outside feed.
  window.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerType === "touch") activeTouchIds.delete(event.pointerId);
    },
    { passive: true },
  );
  window.addEventListener(
    "pointercancel",
    (event) => {
      if (event.pointerType === "touch") activeTouchIds.delete(event.pointerId);
    },
    { passive: true },
  );

  dialog.addEventListener("close", reset);
  dialog.addEventListener("cancel", reset);

  const animateIn = (step: -1 | 1) => {
    if (reduced() || typeof feed.animate !== "function") return;
    currentAnim?.cancel();
    const anim = (currentAnim = feed.animate(
      [
        { transform: `translateX(${step * 28}px)`, opacity: 0.62 },
        { transform: "translateX(0px)", opacity: 1 },
      ],
      { duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    ));
    void anim.finished.then(
      () => {
        if (currentAnim === anim) currentAnim = null;
      },
      () => {
        if (currentAnim === anim) currentAnim = null;
      },
    );
  };

  return { reset, animateIn };
}
