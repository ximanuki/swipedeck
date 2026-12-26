// 押さえて確定 sheet: a swipe / keyboard pick onto an irreversible option must be confirmed with a
// 650 ms hold (pointer or Space / Enter) before delivery.

import { actionCopy } from "../action-copy";
import { bindBackdropDismiss } from "../backdrop";
import type { AnswerPick, Card, Direction } from "../../shared/types";
import { choiceForPick, HOLD_MS, isCommentPick, isMultiPick, multiSetOf, needsHold } from "../../shared/answer";
import { $ } from "../dom";
import { guardDoublePress } from "../double-press";
import { avatarImg, resolveAgentDisplayName } from "../avatars";
import type { Fx } from "../fx";
import { hideSheet, registerSheet, showSheet } from "./base";
import { t } from "../i18n";
import { snapshotOf, type TargetSnapshot } from "../target";

export interface HoldDeps {
  fx: Fx;
  noteOf: (card: Card) => string;
  deliver: (card: Card, picks: AnswerPick[], dir: Direction, inFs: boolean, held: boolean) => void;
}

let deps: HoldDeps | null = null;
let holdBackdrop: HTMLElement | null = null;
let holdCtx: { card: Card; picks: AnswerPick[]; dir: Direction } | null = null;
let holdStart = 0;
let holdRaf = 0;
let holdPointerId: number | null = null;

function resetHold(): void {
  deps?.fx.holdStop();
  cancelAnimationFrame(holdRaf);
  holdStart = 0;
  holdPointerId = null;
  $("holdFill").style.transform = "scaleX(0)";
  $("holdBtn").style.removeProperty("--charge");
  $("holdBtn").dataset.state = "idle";
  $("holdBtnText").textContent = t("hold.prompt", { seconds: (HOLD_MS / 1000).toFixed(2) });
}

/** The card the open 押さえて確定 sheet is about (null when closed). */
export function holdTarget(): TargetSnapshot | null {
  return holdCtx && holdBackdrop && !holdBackdrop.hidden ? snapshotOf(holdCtx.card) : null;
}

export function closeHold(): void {
  resetHold();
  holdCtx = null;
  if (holdBackdrop) hideSheet(holdBackdrop);
}

function startHold(): void {
  const d = deps;
  if (!d || !holdCtx || holdStart) return;
  holdStart = performance.now();
  const holdBtn = $("holdBtn");
  holdBtn.dataset.state = "holding";
  $("holdBtnText").textContent = t("hold.continue");
  d.fx.holdStart(HOLD_MS);
  d.fx.vibrate(10);
  const tick = () => {
    if (!holdStart || !holdCtx) return;
    const t = Math.min(1, (performance.now() - holdStart) / HOLD_MS);
    holdBtn.style.setProperty("--charge", String(t));
    $("holdFill").style.transform = `scaleX(${t})`;
    if (t >= 1) {
      const ctx = holdCtx;
      guardDoublePress(null, holdBtn);
      closeHold();
      d.fx.vibrate([20, 30, 40]);
      d.deliver(ctx.card, ctx.picks, ctx.dir, false, true);
      return;
    }
    holdRaf = requestAnimationFrame(tick);
  };
  holdRaf = requestAnimationFrame(tick);
}

function stopHold(): void {
  if (!holdStart) return;
  resetHold();
  $("holdBtnText").textContent = t("hold.complete");
}

export function openHold(card: Card, picks: AnswerPick[], dir: Direction): void {
  const d = deps;
  if (!d || !holdBackdrop) return;
  holdCtx = { card, picks, dir };
  const recipient = $("holdRecipient");
  recipient.hidden = card.source !== "live";
  recipient.replaceChildren();
  if (!recipient.hidden) {
    const name = document.createElement("b");
    name.textContent = resolveAgentDisplayName(card.botName);
    recipient.append(avatarImg(card.botName, "bot-av-sheet"), name, "#" + card.itemNumber);
  }
  const list = $("holdList");
  list.replaceChildren();
  for (const p of picks) {
    // A multi-select answer lists every checked option on its own row (irreversible ones marked).
    if (isMultiPick(p)) {
      const set = multiSetOf(card, p) ?? [];
      const prompt = card.questions[p.q]?.prompt;
      set.forEach((c, i) => {
        const li = document.createElement("li");
        li.className = `multi${needsHold(c) ? " hard" : ""}`;
        li.dataset.q = String(p.q);
        const b = document.createElement("b");
        b.textContent = c.label;
        li.appendChild(b);
        if (i === 0 && picks.length > 1 && prompt) {
          const sm = document.createElement("small");
          sm.textContent = prompt;
          li.prepend(sm);
        }
        if (needsHold(c)) {
          const w = document.createElement("span");
          w.className = "why";
          w.textContent = c.action && !c.plain?.why ? actionCopy(c.action.id).badge : t("hold.irreversibleWhy", { why: c.plain?.why ?? "" });
          li.appendChild(w);
        }
        list.appendChild(li);
      });
      continue;
    }
    const c = choiceForPick(card, p);
    if (!c) continue;
    const li = document.createElement("li");
    li.className = needsHold(c) ? "hard" : "";
    const prompt = card.questions[p.q]?.prompt;
    const b = document.createElement("b");
    b.textContent = isCommentPick(p) ? `[${t("card.commentTag")}] ${c.label}` : c.label;
    li.appendChild(b);
    if (picks.length > 1 && prompt) {
      const sm = document.createElement("small");
      sm.textContent = prompt;
      li.prepend(sm);
    }
    if (needsHold(c)) {
      const w = document.createElement("span");
      w.className = "why";
      w.textContent = c.action && !c.plain?.why ? actionCopy(c.action.id).badge : t("hold.irreversibleWhy", { why: c.plain?.why ?? "" });
      li.appendChild(w);
    }
    list.appendChild(li);
  }
  const note = d.noteOf(card);
  $("holdNote").hidden = !note;
  $("holdNote").textContent = note ? t("hold.note", { note }) : "";
  resetHold();
  // Review is a new sheet, not a failed action. Let the sheet play just one cue.
  showSheet(holdBackdrop);
}

export function initHoldSheet(d: HoldDeps): HTMLElement {
  deps = d;
  holdBackdrop = registerSheet($("holdBackdrop"), "modal", closeHold);
  const holdBtn = $("holdBtn");
  holdBtn.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
  holdBtn.addEventListener("selectstart", (e) => e.preventDefault());
  holdBtn.addEventListener("dragstart", (e) => e.preventDefault());
  holdBtn.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    holdPointerId = e.pointerId;
    try {
      holdBtn.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    startHold();
  });
  const release = (e: PointerEvent) => {
    if (holdPointerId !== null && e.pointerId !== holdPointerId) return;
    holdPointerId = null;
    stopHold();
  };
  holdBtn.addEventListener("pointerup", release);
  holdBtn.addEventListener("pointercancel", release);
  holdBtn.addEventListener("lostpointercapture", release);
  holdBtn.addEventListener("contextmenu", (e) => e.preventDefault());
  holdBtn.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) {
      e.preventDefault();
      startHold();
    }
  });
  holdBtn.addEventListener("keyup", (e) => {
    if (e.key === " " || e.key === "Enter") stopHold();
  });
  $("holdCancel").addEventListener("click", () => closeHold());
  bindBackdropDismiss(holdBackdrop, () => closeHold());
  return holdBackdrop;
}
