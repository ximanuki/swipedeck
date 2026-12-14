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
  const layer = registerSheet($("detailBackdrop"));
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

/** Only a dedicated grab area or the title accepts vertical gestures.
 * Never steal native body scroll, sliders, links, text selection or a hold. */
export function bindSheetPull(): void {
  const phone = matchMedia("(max-width: 899px)");
  function bind(sheet: HTMLElement, handles: NodeListOf<HTMLElement>, dismiss: HTMLElement) {
    let release: Animation | null = null;
    const layer = sheet.parentElement!;
    const native = sheet instanceof HTMLDialogElement;
    const reset = () => { release?.cancel(); release = null; sheet.style.removeProperty("translate"); };
    if (native) sheet.addEventListener("close", reset);
    else new MutationObserver(() => { if (layer.hidden) reset(); }).observe(layer, { attributes: true, attributeFilter: ["hidden"] });
    for (const handle of handles) {
      let start: { y: number; time: number; id: number } | null = null;
      let distance = 0;
      handle.addEventListener("pointerdown", (event) => {
        if (!phone.matches || !event.isPrimary || event.button !== 0 || start ||
          (event.target as Element).closest("button,a,input,textarea,select,[role=slider]")) return;
        reset();
        start = { id: event.pointerId, y: event.clientY, time: event.timeStamp };
        distance = 0;
        handle.setPointerCapture(event.pointerId);
      });
      handle.addEventListener("pointermove", (event) => {
        if (!start || event.pointerId !== start.id) return;
        distance = Math.max(0, event.clientY - start.y);
        if (!reduced()) sheet.style.translate = "0 " + distance + "px";
      });
      const end = (event: PointerEvent) => {
        if (!start || event.pointerId !== start.id) return;
        const close = event.type === "pointerup" && shouldDismiss(distance, event.timeStamp - start.time, sheet.clientHeight);
        start = null;
        sheet.style.removeProperty("translate");
        if (native ? !sheet.hasAttribute("open") : layer.hidden) return;
        const sequence = release = releaseSheet(sheet, distance, close);
        const settle = () => {
          if (sequence !== release) return;
          release = null;
          if (close && (native ? sheet.hasAttribute("open") : !layer.hidden)) dismiss.click();
        };
        if (sequence) void sequence.finished.then(settle, () => {});
        else settle();
      };
      handle.addEventListener("pointerup", end);
      handle.addEventListener("pointercancel", end);
      handle.addEventListener("lostpointercapture", end);
    }
  }
  for (const sheet of document.querySelectorAll<HTMLElement>(".sheet-backdrop > section:not(.hold-sheet)")) {
    const dismiss = sheet.querySelector<HTMLButtonElement>(".dr-head [id$=Close], .st-head [id$=Close]");
    if (dismiss) bind(sheet, sheet.querySelectorAll(":scope > .dr-grip, :scope > .dr-head, :scope > .st-head"), dismiss);
  }
  // Allow mobile downward pull-to-dismiss directly from #origBody when scrolled to top (scrollTop <= 1).
  // Preserves normal vertical scrolling inside #origBody and desktop (>= 900px) text selection.
  const origSheet = document.getElementById("origSheet");
  const origBody = document.getElementById("origBody");
  const origClose = document.getElementById("origClose");
  if (origSheet && origBody && origClose) {
    const EXCLUDE_BODY_PULL = "input, textarea, select, [role='slider']";
    const clearPullStyle = () => {
      origSheet.style.transform = "";
      origSheet.style.transition = "";
      origSheet.style.removeProperty("translate");
    };
    const origLayer = origSheet.parentElement;
    if (origLayer) {
      new MutationObserver(() => {
        if (origLayer.hidden) clearPullStyle();
      }).observe(origLayer, { attributes: true, attributeFilter: ["hidden"] });
    }

    type PullState = { x: number; y: number; time: number; mode: "pending" | "pull" | "scroll"; distance: number };
    let touchState: PullState | null = null;
    origBody.addEventListener(
      "touchstart",
      (event) => {
        if (!phone.matches || event.touches.length !== 1 || origBody.scrollTop > 1) return;
        if ((event.target as Element | null)?.closest(EXCLUDE_BODY_PULL)) return;
        const touch = event.touches[0]!;
        touchState = { x: touch.clientX, y: touch.clientY, time: event.timeStamp, mode: "pending", distance: 0 };
      },
      { passive: true },
    );
    origBody.addEventListener(
      "touchmove",
      (event) => {
        if (!touchState) return;
        if (event.touches.length !== 1) {
          if (touchState.mode === "pull") clearPullStyle();
          touchState = null;
          return;
        }
        const touch = event.touches[0]!;
        const dx = touch.clientX - touchState.x;
        const dy = touch.clientY - touchState.y;
        if (touchState.mode === "pending") {
          if (Math.hypot(dx, dy) < 8) return;
          if (dy <= 0 || Math.abs(dx) > dy * 0.85 || origBody.scrollTop > 1) {
            touchState.mode = "scroll";
            return;
          }
          if (dy > 8 && dy > Math.abs(dx)) {
            touchState.mode = "pull";
          } else {
            return;
          }
        }
        if (touchState.mode !== "pull") return;
        if (event.cancelable) event.preventDefault();
        touchState.distance = Math.max(0, dy);
        if (!reduced()) {
          origSheet.style.transition = "none";
          origSheet.style.transform = `translateY(${touchState.distance}px)`;
        }
      },
      { passive: false },
    );
    const finishTouch = (event: TouchEvent) => {
      if (!touchState) return;
      const st = touchState;
      touchState = null;
      if (st.mode !== "pull") return;
      const close =
        event.type === "touchend" &&
        shouldDismiss(st.distance, event.timeStamp - st.time, origSheet.offsetHeight || 400);
      clearPullStyle();
      if (close && (!origLayer || !origLayer.hidden)) origClose.click();
    };
    origBody.addEventListener("touchend", finishTouch);
    origBody.addEventListener("touchcancel", finishTouch);

    // Non-touch pointer fallback (e.g. Playwright mouse drag at mobile viewport <= 899px).
    let ptrState: (PullState & { id: number }) | null = null;
    origBody.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "touch") return;
      if (!phone.matches || !event.isPrimary || event.button !== 0 || ptrState || origBody.scrollTop > 1) return;
      if ((event.target as Element | null)?.closest(`${EXCLUDE_BODY_PULL}, a`)) return;
      ptrState = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, mode: "pending", distance: 0 };
    });
    origBody.addEventListener("pointermove", (event) => {
      if (!ptrState || event.pointerId !== ptrState.id) return;
      const dx = event.clientX - ptrState.x;
      const dy = event.clientY - ptrState.y;
      if (ptrState.mode === "pending") {
        if (Math.hypot(dx, dy) < 8) return;
        if (dy <= 0 || Math.abs(dx) > dy * 0.85 || origBody.scrollTop > 1) {
          ptrState.mode = "scroll";
          return;
        }
        if (dy > 8 && dy > Math.abs(dx)) {
          ptrState.mode = "pull";
          try {
            origBody.setPointerCapture(event.pointerId);
          } catch {
            /* ignore */
          }
        } else {
          return;
        }
      }
      if (ptrState.mode !== "pull") return;
      ptrState.distance = Math.max(0, dy);
      if (!reduced()) {
        origSheet.style.transition = "none";
        origSheet.style.transform = `translateY(${ptrState.distance}px)`;
      }
    });
    const finishPointer = (event: PointerEvent) => {
      if (!ptrState || event.pointerId !== ptrState.id) return;
      const st = ptrState;
      ptrState = null;
      if (st.mode !== "pull") return;
      const close =
        event.type === "pointerup" &&
        shouldDismiss(st.distance, event.timeStamp - st.time, origSheet.offsetHeight || 400);
      clearPullStyle();
      if (close && (!origLayer || !origLayer.hidden)) origClose.click();
    };
    origBody.addEventListener("pointerup", finishPointer);
    origBody.addEventListener("pointercancel", finishPointer);
    origBody.addEventListener("lostpointercapture", finishPointer);
  }
  // Native dialogs share this gesture only when dismissal cannot discard edits.
  bind($("queueDialog"), $("navigator").querySelectorAll(".nav-heading"), $("queueClose"));
  bind($("pendingDialog"), $("pendingDialog").querySelectorAll(".nav-heading"), $("pendingClose"));
  bind($("guideDialog"), $("guideDialog").querySelectorAll("header"), $("guideClose"));
  bind($("designMenu"), $("designMenu").querySelectorAll("header"), $("designMenu").querySelector("button")!);
}
