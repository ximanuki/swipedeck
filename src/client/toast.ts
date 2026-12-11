// Undo toast over the dock: [avatar · "<bot> へ送信予定" · countdown | 取り消す 今すぐ送る] + progress bar.

import type { ClarifyPayload, CommentPayload, DecisionPayload } from "../shared/types";
import type { ActionPath } from "./api";
import { avatarImg } from "./avatars";
import { $ } from "./dom";
import type { HistoryEntry } from "./state";
import type { TargetSnapshot } from "./target";
import type { PendingState, UndoQueue } from "./undo";
import { t } from "./i18n";

/** One decision / comment / clarify held in the undo window. */
export interface Pending {
  kind: "decide" | "comment" | "clarify";
  path: ActionPath;
  body: DecisionPayload | CommentPayload | ClarifyPayload;
  entry: HistoryEntry;
  label: string;
  /** Immutable destination captured when the action started (the body's target fields come from it). */
  target: TargetSnapshot;
  /** Comment words, kept so a 409 stale-target refusal can hand them back to the owner. */
  draft?: { text: string; chips: string[] };
  /** 分からん note as typed, kept so a 409 refusal can hand it back on the original card. */
  clarifyDraft?: string;
}

let toastRaf = 0;
/** Toast action buttons ignore pointer input for this long after a new action appears. */
export const TOAST_TOUCH_GUARD_MS = 350;
let guardTimer = 0;
/** Highest pending id the guard has armed for: revealing an OLDER action after an undo never re-arms. */
let guardedUpTo = 0;

function armTouchGuard(toast: HTMLElement, id: number): void {
  if (id <= guardedUpTo) return;
  guardedUpTo = id;
  toast.dataset.guard = "1";
  window.clearTimeout(guardTimer);
  guardTimer = window.setTimeout(() => {
    delete toast.dataset.guard;
  }, TOAST_TOUCH_GUARD_MS);
}

function setToastHidden(hidden: boolean): void {
  $("undoToast").hidden = hidden;
  document.body.classList.toggle("undo-open", !hidden);
}

/**
 * The toast shows only actions still inside their undo window. "sending" and "verifying" (a lost
 * response being confirmed with GET /api/outcome) look the same: no toast, card out of the deck.
 */
export function toastShows(state: PendingState): boolean {
  return state === "pending";
}

export function updateToast(undoQ: UndoQueue<Pending>): void {
  const toast = $("undoToast");
  const p = undoQ.latestPending();
  if (!p) {
    setToastHidden(true);
    cancelAnimationFrame(toastRaf);
    return;
  }
  setToastHidden(false);
  armTouchGuard(toast, p.id);
  toast.dataset.pendingId = String(p.id);
  toast.dataset.mode = p.payload.body.mode;
  const cut = p.payload.label.lastIndexOf("→");
  const to = cut >= 0 ? p.payload.label.slice(cut + 1).trim() : p.payload.body.botName;
  const what = cut >= 0 ? p.payload.label.slice(0, cut).trim() : p.payload.label;
  const head = document.createElement("b");
  head.textContent = t("toast.scheduled", { bot: to });
  const sub = document.createElement("small");
  sub.textContent = what;
  $("undoLabel").replaceChildren(head, sub);
  const who = p.payload.body.botName;
  const slot = $("undoAv");
  if (slot.dataset.bot !== who) {
    slot.dataset.bot = who;
    slot.replaceChildren(avatarImg(who, "bot-av-mini"));
  }
  const n = undoQ.pendingCount();
  toast.setAttribute("aria-label", t("toast.aria", { label: p.payload.label, more: n > 1 ? t("toast.more", { n: n - 1 }) : "" }));
  cancelAnimationFrame(toastRaf);
  const tick = () => {
    const cur = undoQ.latestPending();
    if (!cur) {
      setToastHidden(true);
      return;
    }
    const left = Math.max(0, cur.deadline - Date.now());
    const secs = t("toast.seconds", { n: Math.ceil(left / 1000) });
    const el = $("undoSecs");
    if (el.textContent !== secs) el.textContent = secs;
    ($("undoBar") as HTMLElement).style.transform = `scaleX(${left / undoQ.delayMs})`;
    toastRaf = requestAnimationFrame(tick);
  };
  tick();
}
