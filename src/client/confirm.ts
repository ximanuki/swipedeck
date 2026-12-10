// In-card confirm pill ([data-hold-confirm="card"]): irreversible picks need a deliberate 650 ms
// hold (pointer or keyboard); reversible picks, sequence "next" and review confirm on a plain click.

import type { AnswerPick, Card, Direction } from "../shared/types";
import { HOLD_MS } from "../shared/answer";
import { confirmModeFor, selectedCommentPick, selectedOptionFor, type CardUi } from "./card-view";
import type { Fx } from "./fx";

export interface ConfirmDeps {
  fx: Fx;
  current: () => Card | undefined;
  isBusy: () => boolean;
  uiOf: (card: Card) => CardUi;
  pickAnswer: (card: Card, pick: AnswerPick, flyDir: Direction, inFs: boolean, alreadyHeld: boolean) => void;
}

let deps: ConfirmDeps | null = null;
let activeHoldBtn: HTMLElement | null = null;
let directHoldStart = 0;
let directHoldRaf = 0;
let activeCancel: (() => void) | null = null;

export function initConfirm(d: ConfirmDeps): void {
  deps = d;
}

/** Cancels an in-flight direct hold (sheet opens, re-render, card switch...). */
export function cancelActiveHold(): void {
  activeCancel?.();
}

function cancelDirectHold(): void {
  deps?.fx.holdStop();
  cancelAnimationFrame(directHoldRaf);
  directHoldRaf = 0;
  directHoldStart = 0;
  if (activeHoldBtn) {
    activeHoldBtn.classList.remove("is-holding");
    const sweep = activeHoldBtn.querySelector<HTMLElement>(".hold-sweep");
    if (sweep) sweep.style.transform = "scaleX(0)";
    activeHoldBtn = null;
  }
  activeCancel = null;
}

export function attachDirectConfirm(btn: HTMLButtonElement): void {
  const d = deps;
  if (!d) throw new Error("initConfirm() first");
  const { fx, uiOf } = d;
  let suppressNextPointerClick = false;
  let suppressNextKeyboardClick = false;
  let pointerDownCardId: string | null = null;
  let activePointerId: number | null = null;
  let keyClearTimer = 0;

  const startHoldGesture = (e: Event, source: "pointer" | "keyboard") => {
    const card = d.current();
    if (!card || d.isBusy() || !btn.isConnected) return;
    const ui = uiOf(card);
    const sel = selectedOptionFor(card, ui);
    if (!sel) return;
    if (confirmModeFor(card, ui) !== "direct-hold") return;

    e.preventDefault();
    cancelDirectHold();
    activeHoldBtn = btn;
    activeCancel = cancelDirectHold;
    directHoldStart = performance.now();
    btn.classList.add("is-holding");
    fx.holdStart(HOLD_MS);
    fx.vibrate(10);
    const sweep = btn.querySelector<HTMLElement>(".hold-sweep");
    const tick = () => {
      if (!directHoldStart || activeHoldBtn !== btn || !btn.isConnected) {
        cancelDirectHold();
        return;
      }
      const t = Math.min(1, (performance.now() - directHoldStart) / HOLD_MS);
      if (sweep) sweep.style.transform = `scaleX(${t})`;
      if (t >= 1) {
        if (!btn.isConnected) {
          cancelDirectHold();
          return;
        }
        // Source-scoped suppression of the synthetic click fired on release after hold completion.
        if (source === "pointer") {
          suppressNextPointerClick = true;
          pointerDownCardId = null;
          activePointerId = null;
        } else {
          suppressNextKeyboardClick = true;
          window.clearTimeout(keyClearTimer);
        }
        cancelDirectHold();
        fx.vibrate([18, 28, 36]);
        const cur = d.current();
        if (cur && cur.id === card.id) {
          d.pickAnswer(cur, sel.pick, sel.dir ?? "right", false, true);
        }
        return;
      }
      directHoldRaf = requestAnimationFrame(tick);
    };
    directHoldRaf = requestAnimationFrame(tick);
  };

  const stop = (pointerId?: number) => {
    if (pointerId !== undefined && activePointerId !== null && pointerId !== activePointerId) return;
    activePointerId = null;
    if (activeHoldBtn === btn) cancelDirectHold();
  };

  // Prevent touch text-selection / callout hijack ONLY during direct-hold mode (keep tap mode click intact).
  btn.addEventListener(
    "touchstart",
    (e) => {
      const card = d.current();
      if (card && !d.isBusy() && !btn.disabled && confirmModeFor(card, uiOf(card)) === "direct-hold") {
        e.preventDefault();
      }
    },
    { passive: false },
  );
  btn.addEventListener("selectstart", (e) => e.preventDefault());
  btn.addEventListener("dragstart", (e) => e.preventDefault());
  btn.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    suppressNextPointerClick = false;
    const card = d.current();
    if (!card || d.isBusy() || btn.disabled) {
      pointerDownCardId = null;
      activePointerId = null;
      return;
    }
    pointerDownCardId = card.id;
    if (confirmModeFor(card, uiOf(card)) !== "direct-hold") return;
    activePointerId = e.pointerId;
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    startHoldGesture(e, "pointer");
  });
  btn.addEventListener("pointerup", (e) => stop(e.pointerId));
  btn.addEventListener("pointercancel", (e) => {
    pointerDownCardId = null;
    stop(e.pointerId);
  });
  btn.addEventListener("lostpointercapture", (e) => {
    // Keep pointerDownCardId intact across Chrome touch's pointerup -> lostpointercapture -> click(detail=1).
    stop(e.pointerId);
  });
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
  btn.addEventListener("click", (e) => {
    if (e.detail === 0) {
      // Keyboard / AT activation: only swallow if a keyboard hold just completed.
      if (suppressNextKeyboardClick) {
        suppressNextKeyboardClick = false;
        window.clearTimeout(keyClearTimer);
        e.preventDefault();
        return;
      }
    } else {
      if (suppressNextPointerClick) {
        suppressNextPointerClick = false;
        pointerDownCardId = null;
        e.preventDefault();
        return;
      }
      const downId = pointerDownCardId;
      pointerDownCardId = null;
      const card = d.current();
      if (!card || downId === null || downId !== card.id) {
        e.preventDefault();
        return;
      }
    }
    const card = d.current();
    if (!card || d.isBusy() || !btn.isConnected) return;
    const ui = uiOf(card);
    // The 「コメントで答える」 row is selected: keep that saved comment answer and move on / send.
    const commentPick = selectedCommentPick(card, ui);
    if (commentPick) {
      d.pickAnswer(card, commentPick, "right", false, false);
      return;
    }
    const sel = selectedOptionFor(card, ui);
    if (!sel) return;
    if (confirmModeFor(card, ui) === "direct-hold") return;
    d.pickAnswer(card, sel.pick, sel.dir ?? "right", false, false);
  });
  btn.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    window.clearTimeout(keyClearTimer);
    suppressNextKeyboardClick = false;
    const card = d.current();
    if (card && !d.isBusy() && confirmModeFor(card, uiOf(card)) === "direct-hold") {
      startHoldGesture(e, "keyboard");
    }
  });
  btn.addEventListener("keyup", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    stop();
    if (suppressNextKeyboardClick) {
      window.clearTimeout(keyClearTimer);
      keyClearTimer = window.setTimeout(() => {
        suppressNextKeyboardClick = false;
      }, 0);
    }
  });
}
