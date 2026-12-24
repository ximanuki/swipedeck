// In-card confirm pill ([data-hold-confirm="card"]): irreversible picks need a deliberate 650 ms
// hold (pointer or keyboard); reversible picks, sequence "next" and review confirm on a plain click.

import type { AnswerPick, Card, Direction } from "../shared/types";
import { endDoublePress, guardDoublePress } from "./double-press";
import { t as translate } from "./i18n";
import { HOLD_MS } from "../shared/answer";
import { answeredByOwner, confirmModeFor, multiActive, multiPickOf, selectedCommentPick, selectedOptionFor, type CardUi } from "./card-view";
import type { Fx } from "./fx";

export interface ConfirmDeps {
  fx: Fx;
  current: () => Card | undefined;
  isBusy: () => boolean;
  uiOf: (card: Card) => CardUi;
  pickAnswer: (card: Card, pick: AnswerPick, flyDir: Direction, inFs: boolean, alreadyHeld: boolean) => void;
  /** The card in view kept its id but now carries a different ask: the press was dropped. */
  onAskChanged?: () => void;
  /** Multi-select with nothing checked: the press only explains what to do. */
  onMultiEmpty?: () => void;
}

/** After the card in view swaps its ask, the confirm pill ignores presses for this long. */
export const CONFIRM_SETTLE_MS = 600;
const askKey = (card: Card): string => card.eventId ?? "";
let seenAsk: { id: string; eventId: string } | null = null;
let askChangedAt = -Infinity;

/**
 * Called on every card render: when the same card id now shows a different ask (eventId), a press
 * that lands within CONFIRM_SETTLE_MS is ignored so a stale tap never confirms the new question.
 */
export function noteActiveAsk(card: Card | undefined, now = performance.now()): void {
  if (!card) return;
  const eventId = askKey(card);
  if (seenAsk && seenAsk.id === card.id && seenAsk.eventId !== eventId) askChangedAt = now;
  seenAsk = { id: card.id, eventId };
}

/** True while the confirm pill is still settling after an ask swap. */
export function confirmSettling(now = performance.now()): boolean {
  return now - askChangedAt < CONFIRM_SETTLE_MS;
}

let deps: ConfirmDeps | null = null;
let activeHoldBtn: HTMLElement | null = null;
let directHoldStart = 0;
let directHoldRaf = 0;
let activeCancel: (() => void) | null = null;

export function initConfirm(d: ConfirmDeps): void {
  deps = d;
}

/** True while the owner is holding a confirm button down. */
export function holdInProgress(): boolean {
  return activeHoldBtn !== null;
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
    activeHoldBtn.style?.removeProperty?.("--charge");
    const sweep = activeHoldBtn.querySelector<HTMLElement>(".hold-sweep");
    if (sweep) sweep.style.transform = "scaleX(0)";
    activeHoldBtn = null;
  }
  activeCancel = null;
}

/** `e` is the click, or null when a hold ran its full time. */
function answer(d: ConfirmDeps, e: MouseEvent | null, btn: HTMLElement, card: Card, pick: AnswerPick, dir: Direction = "right"): void {
  const { step } = d.uiOf(card);
  guardDoublePress(e, btn);
  d.pickAnswer(card, pick, dir, false, !e);
  const ui = d.uiOf(card);
  // Stepping on through questions that are answered already is what quick presses are for.
  if (d.current() === card && ui.step !== step && answeredByOwner(ui) && confirmModeFor(card, ui) === "next") endDoublePress();
}

export function attachDirectConfirm(btn: HTMLButtonElement): void {
  const d = deps;
  if (!d) throw new Error("initConfirm() first");
  const { fx, uiOf } = d;
  let suppressNextPointerClick = false;
  let suppressNextKeyboardClick = false;
  let pointerDownCardId: string | null = null;
  let pointerDownEventId: string | null = null;
  let activePointerId: number | null = null;
  let keyClearTimer = 0;
  let feedbackTimer = 0;
  const label = btn.querySelector<HTMLElement>(".cc-label");
  const original = label?.textContent;
  const resetLabel = () => {
    window.clearTimeout(feedbackTimer);
    if (label && original && btn.dataset.interrupted) label.textContent = original;
    delete btn.dataset.interrupted;
  };

  const startHoldGesture = (e: Event, source: "pointer" | "keyboard") => {
    const card = d.current();
    if (!card || d.isBusy() || !btn.isConnected) return;
    if (confirmSettling()) return;
    const ui = uiOf(card);
    const sel = selectedOptionFor(card, ui);
    if (!sel) return;
    if (confirmModeFor(card, ui) !== "direct-hold") return;

    e.preventDefault();
    cancelDirectHold();
    resetLabel();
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
      btn.style?.setProperty?.("--charge", String(t));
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
        if (cur && cur.id === card.id && askKey(cur) === askKey(card)) {
          answer(d, null, btn, cur, sel.pick, sel.dir);
        } else if (cur && cur.id === card.id) {
          d.onAskChanged?.();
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
    if (activeHoldBtn === btn) {
      cancelDirectHold();
      if (label && btn.isConnected) {
        btn.dataset.interrupted = "true";
        label.textContent = translate("detail.partial");
        feedbackTimer = window.setTimeout(resetLabel, 1300);
      }
    }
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
    if (!card || d.isBusy() || btn.disabled || confirmSettling()) {
      pointerDownCardId = null;
      pointerDownEventId = null;
      activePointerId = null;
      return;
    }
    pointerDownCardId = card.id;
    pointerDownEventId = askKey(card);
    if (confirmModeFor(card, uiOf(card)) !== "direct-hold") return;
    activePointerId = e.pointerId;
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    startHoldGesture(e, "pointer");
  });
  btn.addEventListener("pointermove", (event) => {
    if (activeHoldBtn !== btn || activePointerId !== event.pointerId) return;
    const r = btn.getBoundingClientRect();
    if (event.clientX < r.left - 12 || event.clientX > r.right + 12 ||
        event.clientY < r.top - 12 || event.clientY > r.bottom + 12) {
      pointerDownCardId = null;
      stop(event.pointerId);
    }
  });
  btn.addEventListener("blur", () => stop());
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
      const downEventId = pointerDownEventId;
      pointerDownCardId = null;
      pointerDownEventId = null;
      const card = d.current();
      if (!card || downId === null || downId !== card.id) {
        e.preventDefault();
        return;
      }
      if (downEventId !== askKey(card)) {
        // Same card, new question: the press began on the old ask. Never confirm the new one.
        e.preventDefault();
        d.onAskChanged?.();
        return;
      }
    }
    if (confirmSettling()) {
      e.preventDefault();
      return;
    }
    const card = d.current();
    if (!card || d.isBusy() || !btn.isConnected) return;
    const ui = uiOf(card);
    // The 「コメントで答える」 row is selected: keep that saved comment answer and move on / send.
    const commentPick = selectedCommentPick(card, ui);
    if (commentPick) {
      answer(d, e, btn, card, commentPick);
      return;
    }
    // Multi-select: every checked option of the step goes as one answer (an irreversible one routes
    // through the 押さえて確定 sheet in finalize); nothing checked never sends.
    if (multiActive(card, ui, ui.step)) {
      const pick = multiPickOf(card, ui, ui.step);
      if (!pick) d.onMultiEmpty?.();
      else answer(d, e, btn, card, pick);
      return;
    }
    const sel = selectedOptionFor(card, ui);
    if (!sel) return;
    if (confirmModeFor(card, ui) === "direct-hold") return;
    answer(d, e, btn, card, sel.pick, sel.dir);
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
