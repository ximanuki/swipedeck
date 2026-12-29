import type { ChatAttachment } from "../shared/agent-chat";
// Undo toast over the dock: [avatar · "<bot> へ送信予定" · countdown | 取り消す 今すぐ送る] + progress bar.

import type { ClarifyPayload, CommentPayload, DecisionPayload } from "../shared/types";
import type { ActionPath } from "./api";
import { avatarImg } from "./avatars";
import { $ } from "./dom";
import { TOAST_TOUCH_GUARD_MS, undoBarOpened, undoBarReady } from "./double-press";
import type { HistoryEntry } from "./state";
import type { TargetSnapshot } from "./target";
import type { PendingState, UndoQueue } from "./undo";
import { t } from "./i18n";
import { reduced } from "./motion";
import { playTicket } from "./choreography";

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
  draft?: { text: string; chips: string[]; attachments?: ChatAttachment[] };
  /** 分からん note as typed, kept so a 409 refusal can hand it back on the original card. */
  clarifyDraft?: import("./sheets/clarify").ClarifyDraft;
  /** Decide: the chosen option(s) in plain words, for the "your answer did not arrive" notice. */
  answerText?: string;
}

let countdownTimer = 0;
let drain: Animation | undefined;
let guardTimer = 0;
/** Highest pending id the guard has armed for: revealing an OLDER action after an undo never re-arms. */
let guardedUpTo = 0;

export function remainingTouchGuard(released: number | undefined, now: number): number {
  return released === undefined ? 0 : Math.max(0, released + TOAST_TOUCH_GUARD_MS - now);
}

function armTouchGuard(toast: HTMLElement, id: number): void {
  if (id <= guardedUpTo) return;
  guardedUpTo = id;
  const released = undoBarOpened();
  const remaining = remainingTouchGuard(released, performance.now());
  // Keep the targets in hit testing. A swipe has no button press to repeat.
  const actions = [$("undoBtn"), $("sendNowBtn")] as HTMLButtonElement[];
  for (const button of actions) button.disabled = remaining > 0;
  toast.dataset.guard = "1";
  // The outbox shares the same 350ms accidental re-tap guard. A second
  // answer can appear before the outgoing card finishes its animation.
  const more = $("pendingMore") as HTMLButtonElement;
  more.disabled = true;
  window.clearTimeout(guardTimer);
  guardTimer = window.setTimeout(() => {
    delete toast.dataset.guard;
    more.disabled = false;
    for (const button of actions) button.disabled = false;
    undoBarReady();
  }, released === undefined ? TOAST_TOUCH_GUARD_MS : remaining);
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
  window.clearTimeout(countdownTimer);
  drain?.cancel();
  drain = undefined;
  if (!p) {
    delete toast.dataset.pendingId;
    setToastHidden(true);
    return;
  }
  setToastHidden(false);
  const fresh = toast.dataset.pendingId !== String(p.id);
  armTouchGuard(toast, p.id);
  toast.dataset.pendingId = String(p.id);
  toast.dataset.mode = p.payload.body.mode;
  toast.dataset.source = p.payload.entry.card.source;
  const cut = p.payload.label.lastIndexOf("→");
  const to = cut >= 0 ? p.payload.label.slice(cut + 1).trim() : p.payload.body.botName;
  const what = cut >= 0 ? p.payload.label.slice(0, cut).trim() : p.payload.label;
  const head = document.createElement("b");
  head.textContent = to;
  const sub = document.createElement("small");
  sub.textContent = what;
  $("undoLabel").replaceChildren(head, sub);
  $("undoLabel").setAttribute("aria-label", t("toast.inspect", { label: p.payload.label }));
  const who = p.payload.body.botName;
  const slot = $("undoAv");
  if (slot.dataset.bot !== who) {
    slot.dataset.bot = who;
    slot.replaceChildren(avatarImg(who, "bot-av-mini"));
  }
  if (fresh) playTicket(slot);
  const n = undoQ.pendingCount();
  toast.setAttribute("aria-label", t("toast.aria", { label: p.payload.label, more: n > 1 ? t("toast.more", { n: n - 1 }) : "" }));
  // The deadline remains wall-clock time. Composite the visual line on
  // the browser and touch text once per second instead of on every frame.
  const bar = $("undoBar");
  const seconds = $("undoSecs");
  const left = () => Math.max(0, p.deadline - Date.now());
  const place = (ms: number) => "scaleX(" + Math.min(1, ms / undoQ.delayMs) + ")";
  const duration = left();
  if (duration && !reduced() && bar.animate) {
    drain = bar.animate([{ transform: place(duration) }, { transform: "scaleX(0)" }],
      { duration, easing: "linear", fill: "forwards" });
  }
  const tick = () => {
    if (undoQ.latestPending()?.id !== p.id) return;
    const ms = left();
    const n = Math.ceil(ms / 1000);
    const secs = t("toast.seconds", { n });
    if (seconds.textContent !== secs) seconds.textContent = secs;
    seconds.dataset.short = t("toast.short", { n });
    if (!drain) bar.style.transform = place(ms);
    if (ms) countdownTimer = window.setTimeout(tick, ms - (n - 1) * 1000 + 5);
  };
  tick();
}
