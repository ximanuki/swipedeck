import type { Card } from "../../shared/types";
import { bindBackdropDismiss } from "../backdrop";
import { $ } from "../dom";
import { releaseSheet } from "../choreography";
import { reduced } from "../motion";
import { hideSheet, registerSheet, showSheet } from "./base";

/** A phone opens supporting material without moving the decision controls.
 * Move the real evidence node instead of cloning live controls and their IDs. */
export function initEvidence(onAction: (button: HTMLElement) => void) {
  const narrow = matchMedia("(max-width: 899px)");
  const layer = registerSheet($("detailBackdrop"), "modal", close);
  const content = $("detailContent");
  let key: string | undefined;
  function close() {
    if (layer.hidden) return;
    const node = content.firstElementChild as HTMLElement | null;
    const toggle = $("card").querySelector<HTMLElement>('[data-act="evidence"]');
    if (toggle && node) {
      node.hidden = true;
      const question = $("card").querySelector(".l1");
      if (question) question.appendChild(node);
      else toggle.after(node);
      toggle.setAttribute("aria-expanded", "false");
    }
    content.replaceChildren();
    hideSheet(layer);
    key = undefined;
    toggle?.focus({ preventScroll: true });
  }
  function show(card: Card) {
    const src = $("card").querySelector<HTMLElement>("#askEvidence");
    const toggle = $("card").querySelector<HTMLElement>('[data-act="evidence"]');
    if (!narrow.matches || !src || !toggle) return false;
    key = JSON.stringify([card.id, card.eventId]);
    const offset = layer.hidden ? 0 : content.scrollTop;
    $("detailTitle").textContent = toggle.getAttribute("aria-label") || toggle.textContent;
    content.replaceChildren(src);
    src.hidden = false;
    content.scrollTop = offset;
    toggle.setAttribute("aria-expanded", "true");
    if (layer.hidden) showSheet(layer);
    return true;
  }
  function sync(card: Card | undefined) {
    if (layer.hidden) return;
    if (!card || key !== JSON.stringify([card.id, card.eventId]) || !show(card)) {
      content.replaceChildren();
      close();
    }
  }
  $("detailClose").addEventListener("click", close);
  bindBackdropDismiss(layer, close);
  narrow.addEventListener("change", close);
  content.addEventListener("click", (event) => {
    const b = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!b) return;
    if (b.dataset.act === "toggle-multi") close();
    onAction(b);
  });
  return { show, sync, close, get active() { return !layer.hidden; } };
}

export function shouldDismiss(distance: number, elapsed: number, height: number): boolean {
  return distance >= Math.min(124, Math.max(66, height * .23)) ||
    (distance > 42 && distance / Math.max(1, elapsed) > .6);
}

export type VerticalPullPhase = "pending" | "pull" | "scroll";
export const SCROLL_PULL_SLOP_PX = 8;
export const SCROLL_PULL_MAX_X_RATIO = 0.85;
export const SCROLL_TOP_TOLERANCE_PX = 1;
export const SHEET_PULL_END_EVENT = "swipedeck:pullend";

function isEventTarget(value: unknown): value is EventTarget {
  return Boolean(
    value &&
      typeof (value as EventTarget).addEventListener === "function" &&
      typeof (value as EventTarget).removeEventListener === "function",
  );
}

function closestFromTarget(target: EventTarget | null, selector: string): Element | null {
  if (!target) return null;
  if (typeof (target as Element).closest === "function") return (target as Element).closest(selector);
  const parent = (target as Node).parentElement;
  return parent && typeof parent.closest === "function" ? parent.closest(selector) : null;
}

function findTouchById(list: TouchList | undefined, id: number): Touch | null {
  if (!list) return null;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item && item.identifier === id) return item;
  }
  return null;
}

function clearTranslate(sheet: HTMLElement): void {
  if (typeof sheet.style.removeProperty === "function") sheet.style.removeProperty("translate");
  else sheet.style.translate = "";
}

function dispatchPullEnd(sheet: HTMLElement): void {
  if (typeof sheet.dispatchEvent !== "function") return;
  if (typeof CustomEvent === "function") {
    sheet.dispatchEvent(new CustomEvent(SHEET_PULL_END_EVENT));
  } else if (typeof Event === "function") {
    sheet.dispatchEvent(new Event(SHEET_PULL_END_EVENT));
  }
}

/** Classifies a vertical pull gesture started inside a scrollable sheet body. */
export function classifyScrollTopPull(dx: number, dy: number, scrollTop: number): VerticalPullPhase {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return "scroll";
  if (Math.hypot(dx, dy) < SCROLL_PULL_SLOP_PX) return "pending";
  if (dy <= 0 || Math.abs(dx) > dy * SCROLL_PULL_MAX_X_RATIO || scrollTop > SCROLL_TOP_TOLERANCE_PX) return "scroll";
  if (dy > SCROLL_PULL_SLOP_PX && dy > Math.abs(dx)) return "pull";
  return "pending";
}

interface SheetPullLifecycle {
  sheet: HTMLElement;
  isOpen: () => boolean;
  onDismiss: () => void;
  isBlocked?: () => boolean;
  resetTarget?: HTMLElement | null;
  nativeDialog?: HTMLDialogElement | null;
  stopPropagation?: boolean;
}

interface HandlePullOptions extends SheetPullLifecycle {
  handles: Iterable<HTMLElement>;
}

interface ScrollTopPullOptions extends SheetPullLifecycle {
  scroller: HTMLElement;
  excludeSelector: string;
  pointerExcludeSelector?: string;
}

function createPullResetter(
  sheet: HTMLElement,
  resetTarget?: HTMLElement | null,
  nativeDialog?: HTMLDialogElement | null,
  onExternalClose?: () => void,
) {
  let release: Animation | null = null;
  const reset = () => {
    const wasPulling = sheet.dataset.pulling === "1";
    release?.cancel();
    release = null;
    clearTranslate(sheet);
    sheet.style.transform = "";
    sheet.style.transition = "";
    delete sheet.dataset.pulling;
    if (wasPulling) dispatchPullEnd(sheet);
  };
  const handleExternalClose = () => {
    onExternalClose?.();
    reset();
  };
  if (nativeDialog) {
    nativeDialog.addEventListener("close", handleExternalClose);
  } else if (resetTarget && typeof MutationObserver === "function") {
    new MutationObserver(() => {
      if (resetTarget.hidden) handleExternalClose();
    }).observe(resetTarget, { attributes: true, attributeFilter: ["hidden"] });
  }
  const finishRelease = (distance: number, close: boolean, isOpen: () => boolean, onDismiss: () => void) => {
    const wasPulling = sheet.dataset.pulling === "1";
    delete sheet.dataset.pulling;
    clearTranslate(sheet);
    sheet.style.transform = "";
    sheet.style.transition = "";
    if (wasPulling && !close) dispatchPullEnd(sheet);
    if (!isOpen()) return;
    const sequence = (release = releaseSheet(sheet, distance, close));
    const settle = () => {
      if (sequence !== release) return;
      release = null;
      if (close && isOpen()) onDismiss();
      if (wasPulling && close && isOpen()) dispatchPullEnd(sheet);
    };
    if (sequence) void sequence.finished.then(settle, () => {});
    else settle();
  };
  return { reset, finishRelease };
}

/** Binds downward pull-to-dismiss on dedicated grab bars / headers (mobile <= 899px). */
export function bindHandlePull(opts: HandlePullOptions): void {
  const phone = matchMedia("(max-width: 899px)");
  const { sheet, handles, isOpen, onDismiss, isBlocked, resetTarget, nativeDialog, stopPropagation } = opts;
  const cancelCallbacks: Array<() => void> = [];
  const { reset, finishRelease } = createPullResetter(sheet, resetTarget ?? sheet.parentElement, nativeDialog, () => {
    for (const cancel of cancelCallbacks) cancel();
  });

  for (const handle of handles) {
    let start: { y: number; time: number; id: number } | null = null;
    let distance = 0;
    let winBound = false;

    const detachWindow = () => {
      if (!winBound) return;
      winBound = false;
      window.removeEventListener("pointerdown", onWindowPointerDown, true);
      window.removeEventListener("touchstart", onWindowTouchStart, true);
      window.removeEventListener("blur", onWindowAbort);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };

    const cancelHandlePull = (runReset = true) => {
      if (!start) {
        detachWindow();
        return;
      }
      const activeId = start.id;
      start = null;
      distance = 0;
      detachWindow();
      try {
        if (typeof handle.hasPointerCapture === "function" && handle.hasPointerCapture(activeId)) {
          handle.releasePointerCapture(activeId);
        }
      } catch {
        /* ignore */
      }
      if (runReset) reset();
    };

    const onWindowPointerDown = (event: PointerEvent) => {
      if (start && event.pointerId !== start.id) cancelHandlePull();
    };
    const onWindowTouchStart = (event: TouchEvent) => {
      if (start && event.touches.length > 1) cancelHandlePull();
    };
    const onWindowAbort = () => {
      if (start) cancelHandlePull();
    };
    const onVisibilityChange = () => {
      if (document.hidden && start) cancelHandlePull();
    };

    const attachWindow = () => {
      if (winBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
      winBound = true;
      window.addEventListener("pointerdown", onWindowPointerDown, true);
      window.addEventListener("touchstart", onWindowTouchStart, { passive: true, capture: true });
      window.addEventListener("blur", onWindowAbort);
      document.addEventListener("visibilitychange", onVisibilityChange);
    };

    cancelCallbacks.push(() => cancelHandlePull(false));

    handle.addEventListener("pointerdown", (event) => {
      if (start && event.pointerId !== start.id) {
        cancelHandlePull();
        return;
      }
      if (
        !phone.matches ||
        !isOpen() ||
        isBlocked?.() ||
        !event.isPrimary ||
        event.button !== 0 ||
        start ||
        closestFromTarget(event.target, "button,a,input,textarea,select,[role=slider]")
      ) {
        return;
      }
      if (stopPropagation) event.stopPropagation();
      reset();
      start = { id: event.pointerId, y: event.clientY, time: event.timeStamp };
      distance = 0;
      attachWindow();
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        /* synthetic pointer or already released */
      }
    });
    handle.addEventListener("pointermove", (event) => {
      if (!start || event.pointerId !== start.id) return;
      if (isBlocked?.() || !isOpen() || (event.pointerType === "mouse" && (event.buttons & 1) === 0)) {
        cancelHandlePull();
        return;
      }
      if (stopPropagation) event.stopPropagation();
      distance = Math.max(0, event.clientY - start.y);
      if (distance > 0) sheet.dataset.pulling = "1";
      if (!reduced()) sheet.style.translate = "0 " + distance + "px";
    });
    const end = (event: PointerEvent) => {
      if (event.type === "lostpointercapture" && event.target !== handle) return;
      if (!start || event.pointerId !== start.id) return;
      if (stopPropagation) event.stopPropagation();
      const close =
        event.type === "pointerup" &&
        !isBlocked?.() &&
        shouldDismiss(distance, event.timeStamp - start.time, sheet.clientHeight || sheet.offsetHeight || 400);
      start = null;
      detachWindow();
      finishRelease(distance, close, isOpen, onDismiss);
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
  }
}

/** Binds downward pull-to-dismiss from a scrollable body only when scrolled to top (scrollTop <= 1). */
export function bindScrollTopPull(opts: ScrollTopPullOptions): void {
  const phone = matchMedia("(max-width: 899px)");
  const {
    sheet,
    scroller,
    isOpen,
    onDismiss,
    isBlocked,
    excludeSelector,
    pointerExcludeSelector = excludeSelector,
    resetTarget,
    nativeDialog,
    stopPropagation,
  } = opts;
  let suppressClickUntil = 0;

  type PullState = { id: number; x: number; y: number; time: number; mode: VerticalPullPhase; distance: number };
  let touchState: PullState | null = null;
  let boundTouchTarget: EventTarget | null = null;
  let touchWinBound = false;
  let lastHandledTouchEvent: Event | null = null;
  let ptrState: PullState | null = null;

  const detachTouchListeners = () => {
    if (boundTouchTarget) {
      boundTouchTarget.removeEventListener("touchmove", onTouchMove as EventListener);
      boundTouchTarget.removeEventListener("touchend", finishTouch as EventListener);
      boundTouchTarget.removeEventListener("touchcancel", finishTouch as EventListener);
      boundTouchTarget = null;
    }
    if (touchWinBound) {
      touchWinBound = false;
      window.removeEventListener("touchstart", onWindowTouchStart as EventListener, true);
      window.removeEventListener("blur", onWindowAbort);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };

  const cancelActiveTouch = (runReset = true) => {
    const wasPulling = touchState?.mode === "pull";
    touchState = null;
    detachTouchListeners();
    if (runReset && wasPulling) reset();
  };

  const cancelActivePointer = (runReset = true) => {
    const wasPulling = ptrState?.mode === "pull";
    ptrState = null;
    if (runReset && wasPulling) reset();
  };

  const { reset, finishRelease } = createPullResetter(sheet, resetTarget ?? sheet.parentElement, nativeDialog, () => {
    cancelActiveTouch(false);
    cancelActivePointer(false);
    suppressClickUntil = 0;
  });

  const onWindowTouchStart = (event: TouchEvent) => {
    if (touchState && event.touches.length > 1) cancelActiveTouch();
  };
  const onWindowAbort = () => {
    cancelActiveTouch();
    cancelActivePointer();
  };
  const onVisibilityChange = () => {
    if (document.hidden) {
      cancelActiveTouch();
      cancelActivePointer();
    }
  };

  const attachTouchListeners = (startTarget: EventTarget | null) => {
    detachTouchListeners();
    if (startTarget && startTarget !== scroller && isEventTarget(startTarget)) {
      boundTouchTarget = startTarget;
      startTarget.addEventListener("touchmove", onTouchMove as EventListener, { passive: false });
      startTarget.addEventListener("touchend", finishTouch as EventListener);
      startTarget.addEventListener("touchcancel", finishTouch as EventListener);
    }
    if (!touchWinBound && typeof window !== "undefined" && typeof window.addEventListener === "function") {
      touchWinBound = true;
      window.addEventListener("touchstart", onWindowTouchStart as EventListener, { passive: true, capture: true });
      window.addEventListener("blur", onWindowAbort);
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
  };

  scroller.addEventListener(
    "click",
    (event) => {
      if (event.detail !== 0 && performance.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  scroller.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length === 1) suppressClickUntil = 0;
      if (event.touches.length > 1) {
        cancelActiveTouch();
        return;
      }
      if (!phone.matches || !isOpen() || isBlocked?.() || event.touches.length !== 1 || scroller.scrollTop > SCROLL_TOP_TOLERANCE_PX) {
        return;
      }
      if (closestFromTarget(event.target, excludeSelector)) return;
      lastHandledTouchEvent = null;
      const touch = event.touches[0]!;
      touchState = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        time: event.timeStamp,
        mode: "pending",
        distance: 0,
      };
      attachTouchListeners(event.target);
    },
    { passive: true },
  );

  const onTouchMove = (event: TouchEvent) => {
    if (event === lastHandledTouchEvent) return;
    lastHandledTouchEvent = event;
    if (!touchState) return;
    if (event.touches.length !== 1 || !isOpen() || isBlocked?.()) {
      cancelActiveTouch();
      return;
    }
    const touch = findTouchById(event.touches, touchState.id);
    if (!touch) {
      cancelActiveTouch();
      return;
    }
    const dx = touch.clientX - touchState.x;
    const dy = touch.clientY - touchState.y;
    if (touchState.mode === "pending") {
      const next = classifyScrollTopPull(dx, dy, scroller.scrollTop);
      if (next === "pending") return;
      if (next === "scroll") {
        touchState.mode = "scroll";
        return;
      }
      reset();
      touchState.mode = "pull";
      sheet.dataset.pulling = "1";
    }
    if (touchState.mode !== "pull") return;
    if (event.cancelable) event.preventDefault();
    if (stopPropagation) event.stopPropagation();
    touchState.distance = Math.max(0, dy);
    if (!reduced()) sheet.style.translate = "0 " + touchState.distance + "px";
  };
  scroller.addEventListener("touchmove", onTouchMove, { passive: false });

  const finishTouch = (event: TouchEvent) => {
    if (event === lastHandledTouchEvent) return;
    lastHandledTouchEvent = event;
    if (!touchState) return;
    if (event.changedTouches && event.changedTouches.length > 0 && !findTouchById(event.changedTouches, touchState.id)) {
      if (event.touches && event.touches.length > 0) cancelActiveTouch();
      return;
    }
    if (event.touches && event.touches.length > 0) {
      cancelActiveTouch();
      return;
    }
    const st = touchState;
    touchState = null;
    detachTouchListeners();
    if (st.mode !== "pull") return;
    if (stopPropagation) event.stopPropagation();
    suppressClickUntil = performance.now() + 400;
    const close =
      event.type === "touchend" &&
      !isBlocked?.() &&
      shouldDismiss(st.distance, event.timeStamp - st.time, sheet.clientHeight || sheet.offsetHeight || 400);
    finishRelease(st.distance, close, isOpen, onDismiss);
  };
  scroller.addEventListener("touchend", finishTouch);
  scroller.addEventListener("touchcancel", finishTouch);

  // Non-touch pointer fallback (e.g. mouse drag at mobile viewport <= 899px).
  scroller.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") return;
    suppressClickUntil = 0;
    if (ptrState && event.pointerId !== ptrState.id) {
      cancelActivePointer();
      return;
    }
    if (
      !phone.matches ||
      !isOpen() ||
      isBlocked?.() ||
      !event.isPrimary ||
      event.button !== 0 ||
      ptrState ||
      scroller.scrollTop > SCROLL_TOP_TOLERANCE_PX
    ) {
      return;
    }
    if (closestFromTarget(event.target, pointerExcludeSelector)) return;
    ptrState = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, mode: "pending", distance: 0 };
  });

  scroller.addEventListener("pointermove", (event) => {
    if (!ptrState || event.pointerId !== ptrState.id) return;
    if (!isOpen() || isBlocked?.() || (event.pointerType === "mouse" && (event.buttons & 1) === 0)) {
      cancelActivePointer();
      return;
    }
    const dx = event.clientX - ptrState.x;
    const dy = event.clientY - ptrState.y;
    if (ptrState.mode === "pending") {
      const next = classifyScrollTopPull(dx, dy, scroller.scrollTop);
      if (next === "pending") return;
      if (next === "scroll") {
        ptrState.mode = "scroll";
        return;
      }
      reset();
      ptrState.mode = "pull";
      sheet.dataset.pulling = "1";
      try {
        scroller.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (ptrState.mode !== "pull") return;
    if (stopPropagation) event.stopPropagation();
    ptrState.distance = Math.max(0, dy);
    if (!reduced()) sheet.style.translate = "0 " + ptrState.distance + "px";
  });

  const finishPointer = (event: PointerEvent) => {
    if (event.type === "lostpointercapture" && event.target !== scroller) return;
    if (!ptrState || event.pointerId !== ptrState.id) return;
    const st = ptrState;
    ptrState = null;
    if (st.mode !== "pull") return;
    if (stopPropagation) event.stopPropagation();
    suppressClickUntil = performance.now() + 400;
    const close =
      event.type === "pointerup" &&
      !isBlocked?.() &&
      shouldDismiss(st.distance, event.timeStamp - st.time, sheet.clientHeight || sheet.offsetHeight || 400);
    finishRelease(st.distance, close, isOpen, onDismiss);
  };
  scroller.addEventListener("pointerup", finishPointer);
  scroller.addEventListener("pointercancel", finishPointer);
  scroller.addEventListener("lostpointercapture", finishPointer);
}

/** Only a dedicated grab area or the title accepts vertical gestures (plus scroll-top body pull where appropriate).
 * Never steal native body scroll, sliders, links, text selection or a hold. */
export function bindSheetPull(): void {
  const bindDialog = (dialog: HTMLDialogElement, handles: NodeListOf<HTMLElement>, dismiss: HTMLElement) => {
    bindHandlePull({
      sheet: dialog,
      handles,
      isOpen: () => dialog.open,
      onDismiss: () => dismiss.click(),
      nativeDialog: dialog,
    });
  };

  for (const sheet of document.querySelectorAll<HTMLElement>(".sheet-backdrop > section:not(.hold-sheet):not(#historySheet)")) {
    const dismiss = sheet.querySelector<HTMLButtonElement>(".dr-head [id$=Close], .st-head [id$=Close]");
    const layer = sheet.parentElement;
    if (dismiss && layer) {
      bindHandlePull({
        sheet,
        handles: sheet.querySelectorAll(":scope > .dr-grip, :scope > .dr-head, :scope > .st-head"),
        isOpen: () => !layer.hidden,
        onDismiss: () => dismiss.click(),
        resetTarget: layer,
      });
    }
  }

  // Allow mobile downward pull-to-dismiss directly from #origBody when scrolled to top (scrollTop <= 1).
  // Preserves normal vertical scrolling inside #origBody and desktop (>= 900px) text selection.
  const origSheet = document.getElementById("origSheet");
  const origBody = document.getElementById("origBody");
  const origClose = document.getElementById("origClose");
  if (origSheet && origBody && origClose) {
    const origLayer = origSheet.parentElement;
    bindScrollTopPull({
      sheet: origSheet,
      scroller: origBody,
      isOpen: () => !origLayer || !origLayer.hidden,
      onDismiss: () => origClose.click(),
      excludeSelector: "input, textarea, select, [role='slider']",
      pointerExcludeSelector: "input, textarea, select, [role='slider'], a",
      resetTarget: origLayer,
    });
  }

  // 1. #historySheet (both list view & detail view): grip, headers, and scroll-top body pull.
  const historyBackdrop = document.getElementById("historyBackdrop");
  const historySheet = document.getElementById("historySheet");
  const historyListView = document.getElementById("historyListView");
  const historyDetailView = document.getElementById("historyDetailView");
  const historyListBody = document.getElementById("historyListBody") ?? document.getElementById("historyList")?.parentElement ?? null;
  const historyDetailBody = document.getElementById("historyDetailBody");
  const historyClose = document.getElementById("historyClose");
  const historyDetailClose = document.getElementById("historyDetailClose");
  const historyTextPreview = document.getElementById("historyTextPreview");
  if (historyBackdrop && historySheet && historyClose) {
    const isHistoryBlocked = () => Boolean(historyTextPreview && !historyTextPreview.hidden);
    const dismissHistory = () => {
      const btn = historyDetailView && !historyDetailView.hidden && historyDetailClose ? historyDetailClose : historyClose;
      btn.click();
    };
    bindHandlePull({
      sheet: historySheet,
      handles: historySheet.querySelectorAll<HTMLElement>(":scope > .dr-grip, #historyListView > .dr-head, #historyDetailView > .hd-head"),
      isOpen: () => !historyBackdrop.hidden,
      isBlocked: isHistoryBlocked,
      onDismiss: dismissHistory,
      resetTarget: historyBackdrop,
    });
    if (historyListBody && historyListView) {
      bindScrollTopPull({
        sheet: historySheet,
        scroller: historyListBody,
        isOpen: () => !historyBackdrop.hidden && !historyListView.hidden,
        isBlocked: isHistoryBlocked,
        onDismiss: dismissHistory,
        excludeSelector: "a, input, textarea, select, [role='slider'], button:not(.hist-row-btn)",
        resetTarget: historyBackdrop,
      });
    }
    if (historyDetailBody && historyDetailView) {
      bindScrollTopPull({
        sheet: historySheet,
        scroller: historyDetailBody,
        isOpen: () => !historyBackdrop.hidden && !historyDetailView.hidden,
        isBlocked: isHistoryBlocked,
        onDismiss: dismissHistory,
        excludeSelector: "button, a, input, textarea, select, [role='slider']",
        resetTarget: historyBackdrop,
      });
    }
  }

  // 2. Chat conversation switcher sheet (#agentSessionSheet): grab bar, header, and scroll-top list pull.
  const sessionSheet = document.getElementById("agentSessionSheet") as HTMLDialogElement | null;
  const sessionClose = document.getElementById("agentSessionSheetClose");
  const sessionList = document.getElementById("agentSessionList");
  if (sessionSheet && sessionClose) {
    const isSessionBlocked = () => Boolean(sessionSheet.querySelector(".cs-pop"));
    const dismissSession = () => sessionClose.click();
    bindHandlePull({
      sheet: sessionSheet,
      handles: sessionSheet.querySelectorAll<HTMLElement>(":scope > .cs-grab, :scope > .cs-head"),
      isOpen: () => sessionSheet.open,
      isBlocked: isSessionBlocked,
      onDismiss: dismissSession,
      nativeDialog: sessionSheet,
    });
    if (sessionList) {
      bindScrollTopPull({
        sheet: sessionSheet,
        scroller: sessionList,
        isOpen: () => sessionSheet.open,
        isBlocked: isSessionBlocked,
        onDismiss: dismissSession,
        excludeSelector: "a, input, textarea, select, [role='slider']",
        nativeDialog: sessionSheet,
      });
    }
  }

  // 3. Plain-text attachment preview modals (#chatTextPreview & #historyTextPreview): dismiss preview only.
  for (const [previewId, closeId] of [
    ["chatTextPreview", "chatTextClose"],
    ["historyTextPreview", "historyTextClose"],
  ] as const) {
    const preview = document.getElementById(previewId);
    const closeBtn = document.getElementById(closeId);
    const card = preview?.querySelector<HTMLElement>(".chat-text-card");
    const handles = preview?.querySelectorAll<HTMLElement>(".chat-text-grip, .chat-text-head");
    const body = preview?.querySelector<HTMLElement>(".chat-text-body");
    if (!preview || !closeBtn || !card) continue;
    const isPreviewOpen = () => !preview.hidden;
    const dismissPreview = () => closeBtn.click();
    if (handles && handles.length > 0) {
      bindHandlePull({
        sheet: card,
        handles,
        isOpen: isPreviewOpen,
        onDismiss: dismissPreview,
        resetTarget: preview,
        stopPropagation: true,
      });
    }
    if (body) {
      bindScrollTopPull({
        sheet: card,
        scroller: body,
        isOpen: isPreviewOpen,
        onDismiss: dismissPreview,
        excludeSelector: "button, a, input, textarea, select, [role='slider']",
        resetTarget: preview,
        stopPropagation: true,
      });
    }
  }

  // Native dialogs share this gesture only when dismissal cannot discard edits (#themeEditor stays excluded).
  bindDialog($("queueDialog") as HTMLDialogElement, $("navigator").querySelectorAll(".nav-heading"), $("queueClose"));
  bindDialog($("pendingDialog") as HTMLDialogElement, $("pendingDialog").querySelectorAll(".nav-heading"), $("pendingClose"));
  bindDialog($("recoveryDialog") as HTMLDialogElement, $("recoveryDialog").querySelectorAll(".nav-heading"), $("recoveryClose"));
  bindDialog($("guideDialog") as HTMLDialogElement, $("guideDialog").querySelectorAll("header"), $("guideClose"));
  bindDialog($("designMenu") as HTMLDialogElement, $("designMenu").querySelectorAll("header"), $("designMenu").querySelector("button")!);
}
