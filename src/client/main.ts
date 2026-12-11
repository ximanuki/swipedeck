// SWIPEDECK client bootstrap / orchestrator: wires deck state, rendering, gestures (swipe, tap,
// 650 ms hold-to-confirm), fullscreen, FX, the 8 s undo pipeline, sheets and the diff-merge refresh.
// Feature modules: api, i18n, sse, speech, media-card, rail, drag-ui, confirm, pointer, toast, banner,
// sheets/{settings,lexicon,clarify,history,hold,original}.

import type { AnswerPick, Card, ClarifyPayload, CommentPayload, DecisionPayload, Direction, SummaryActiveWork } from "../shared/types";
import { NOTE_MAX } from "../shared/types";
import { annotateTerms } from "../shared/clarify";
import { choiceForPick, isCommentPick, isMultiPick, multiSetOf, needsHold } from "../shared/answer";
import type {} from "./skin-init";
import { AmbiguousSendError, ApiError, fetchOutcome, fetchQueue, fetchSummary, newRequestId, postAction } from "./api";
import { setAvatars, setSheetAvatar } from "./avatars";
import { bindBanner, showMessage } from "./banner";
import { activeChoices, checkedOf, commentAnswerOf, completesAllWith, fitCard, isSequence, listStepOptions, multiActive, multiEdges, multiPickOf, newCardUi, nextUnansweredStep, offersAnswerComment, reconcileAskRound, renderCardContent, toggleChecked, toggleMultiMode, type CardUi } from "./card-view";
import { isCompareDragging } from "./compare-slider";
import { attachDirectConfirm, cancelActiveHold, confirmSettling, initConfirm, noteActiveAsk } from "./confirm";
import { AssetVersionGuard } from "./asset-guard";
import { ASSET_VERSION } from "./build-meta";
import { $ } from "./dom";
import { DragUi } from "./drag-ui";
import type { FullscreenOpenOptions } from "./fullscreen";
import { bindFullscreenInput, createFullscreen } from "./fs-input";
import { Fx } from "./fx";
import { GestureTracker, type EdgeAvailability } from "./gestures";
import { applyI18n, getLocale, t } from "./i18n";
import { bindCardDelegates, bindDeckButtons, bindLifecycle, bindSfxWarmup, bindViewportSync, celebrateClear, createCountdownTicker, createLiveSync, notifyArrival, stampForChoice, updateAppBadge } from "./live-runtime";
import { stopInlineAudio as stopInlineAudioIn, toggleInlineAudio } from "./media-card";
import { attachDragScroll, bindPointer, type PointerInfo } from "./pointer";
import { initSheets, hideSheet, onSheetHidden, sheetOpen } from "./sheets/base";
import { clarifyTarget, closeClarifySheet, initClarifySheet, openClarifyRecovered, refreshClarifyTarget } from "./sheets/clarify";
import { closeHold, holdTarget, initHoldSheet, openHold } from "./sheets/hold";
import { initLexiconSheet, lexiconEntries, lexOp, loadLexicon, openLexicon } from "./sheets/lexicon";
import { closeOriginal, initOriginalSheet, openOriginal, originalTarget } from "./sheets/original";
import { initSettingsSheet, syncSettingsUi, updateLiveConnectionStatus } from "./sheets/settings";
import { initHistorySheet } from "./sheets/history";
import { renderLedBar, updateRailFade } from "./rail";
import { SnoozeStore, snoozeKey } from "./snooze";
import { DeckState } from "./state";
import { updateToast, type Pending } from "./toast";
import { realTimers, UndoQueue } from "./undo";
import { OutcomeVerifier, type VerifyEnd } from "./send-outcome";
import { drawerElements, mergeNote, VoiceDrawer } from "./voice-drawer";
import { renderQueueZeroView, renderSnoozePills, syncDock } from "./deck-view";
import { bindDeckKeys } from "./keyboard";
import { expectationOf, payloadTarget, questionContextOf, snapshotOf, targetStatus, withQuestion, type TargetSnapshot, type TargetStatus } from "./target";

// ---------------------------------------------------------------------------
// DOM + services
// ---------------------------------------------------------------------------
const app = $("app");
const arena = $("arena");
const cardEl = $("card");
const cardUnder = $("cardUnder");
const cardBack1 = $("cardBack1");
const cardBack2 = $("cardBack2");
const qzEl = $("queueZero");

document.documentElement.lang = getLocale();
if (getLocale() !== "ja") applyI18n(document);

const state = new DeckState();
const snoozeStore = new SnoozeStore();
state.setSnoozedIds(snoozeStore.activeIds());
const fx = new Fx($("fxLayer"), app);
if (window.swipedeckPrefs) fx.soundOn = window.swipedeckPrefs.get().sound;
bindSfxWarmup(fx);

const fs = createFullscreen();

let busy = false; // true while a card is flying out
let loaded = false;
let loading = false;
let awaitingBot = 0;
let refreshAfterLoad = false;
let summaryMode: "live" | "demo" = "live";
let activeWork: SummaryActiveWork[] = [];
let summaryInFlight = false;
let lastSummaryFetchAt = 0;
let wasQueueZeroVisible = false;
let snoozeTimer: number | null = null;
/** "x" while a horizontally-arbitrated swipe runs inside the scrollable card body (no up/down edges). */
let axisLock: "x" | null = null;
/**
 * Stable id AND ask (eventId) of the card under the finger while a card pointer gesture is in
 * progress (swipe / tap guard). Set on pointerdown, cleared when the press ends, on browse and when
 * the viewed card changes outside a press. Keyboard commits never consult it.
 */
let gesture: { id: string; eventId: string } | null = null;

/** Why the press no longer matches the card in view: another card, or the same card with a new ask. */
function gestureMismatch(card: Card): "card" | "ask" | null {
  if (gesture === null) return null;
  if (gesture.id !== card.id) return "card";
  return gesture.eventId !== (card.eventId ?? "") ? "ask" : null;
}

function notifyAskUpdated(): void {
  fx.wallThud();
  showMessage(t("ask.updated"), "error", 3200);
}

/**
 * M4: true only when reloading loses nothing: no sheet / drawer / viewer, no press or fly-out, no
 * action inside the undo window, no refused draft waiting, and no unsent draft or memo on any card.
 */
function reloadSafe(): boolean {
  if (busy || pointerPressed || loading) return false;
  if (sheetOpen() || drawer.isOpen || fs.isOpen) return false;
  // Inside the undo window, being sent, or being verified after a lost response (never reload then).
  if (undoQ.activeCount() > 0 || deferredRejections.length > 0) return false;
  for (const ui of uiByCard.values()) {
    if (ui.draftNote?.trim() || ui.draftChips?.length || ui.note.trim()) return false;
    // Unsent multi-question progress: picked answers (incl. per-question comment answers) and drafts.
    if (ui.picks.some((p) => !!p) || ui.answerDrafts?.some((d) => !!d?.note?.trim() || !!d?.draftNote?.trim())) return false;
    // Unsent multi-select checks are owner input too (multi mode alone, with nothing checked, is not).
    if (ui.checked?.some((c) => !!c?.length)) return false;
  }
  return true;
}

/** Reloads a stale PWA bundle once per server version, deferred until reloadSafe(). */
const assetGuard = new AssetVersionGuard({
  current: ASSET_VERSION,
  isIdle: reloadSafe,
  reload: () => location.reload(),
  onDeferred: () => {
    document.body.dataset.reloadPending = "1";
  },
});
let pointerPressed = false;
let lastRenderedCardId: string | null = null;
const countdown = createCountdownTicker({ cardEl, currentCardId: () => state.current()?.id });

/** Sequence step, answers, selected option per step, ひとこと and drawer draft, per card (kept across undo / refresh). */
const uiByCard = new Map<string, CardUi>();
function uiOf(card: Card): CardUi {
  let ui = uiByCard.get(card.id);
  if (!ui) {
    ui = newCardUi();
    uiByCard.set(card.id, ui);
  }
  // A newer ask on the same card id must not inherit an older round's step / picks.
  reconcileAskRound(ui, card);
  return ui;
}
/** The 4 edges of the step in view; in multi mode right commits the checked set and the rest are walls. */
const choicesOf = (card: Card | undefined) => {
  if (!card) return null;
  const ui = uiOf(card);
  return multiActive(card, ui, ui.step) ? multiEdges(card, ui) : activeChoices(card, ui.step);
};
/** Checked count of the step in view, or null when it is not in multi mode. */
const multiCountOf = (card: Card | undefined): number | null => {
  if (!card) return null;
  const ui = uiOf(card);
  return multiActive(card, ui, ui.step) ? checkedOf(card, ui, ui.step).length : null;
};
let lastMultiGuide = 0;
/** Multi mode: a wall / empty commit explains what to do (at most once a second). */
function multiGuide(card: Card | undefined): void {
  const n = multiCountOf(card);
  if (n === null) return;
  fx.wallThud();
  const now = performance.now();
  if (now - lastMultiGuide < 1000) return;
  lastMultiGuide = now;
  showMessage(t(n === 0 ? "multi.guideEmpty" : "multi.guideRightOnly"), "info", 1600);
}
function edgesOf(card: Card | undefined): EdgeAvailability {
  const c = choicesOf(card);
  const vertical = axisLock !== "x";
  return { right: !!c?.right, left: !!c?.left, up: vertical && !!c?.up, down: vertical && !!c?.down };
}

const dragUi = new DragUi({ fs, fx, choicesOf, stepOf: (card) => uiOf(card).step, multiCountOf });
const stopInlineAudio = (except?: HTMLMediaElement | null): void => stopInlineAudioIn(cardEl, except);

function openViewer(card: Card, startIndex = 0, opts?: FullscreenOpenOptions): void {
  cancelActiveHold();
  countdown.stop();
  stopInlineAudio();
  fsTracker.resetZoom();
  fs.open(card, startIndex, opts);
}

function scheduleSnoozeExpiry(): void {
  if (snoozeTimer !== null) {
    window.clearTimeout(snoozeTimer);
    snoozeTimer = null;
  }
  const next = snoozeStore.nextExpiry();
  if (next === null) return;
  const waitMs = Math.min(2_147_483_647, Math.max(50, next - Date.now() + 50));
  snoozeTimer = window.setTimeout(() => {
    snoozeTimer = null;
    syncSnoozedState();
  }, waitMs);
}

function syncSnoozedState(): void {
  const expired = snoozeStore.pruneExpired();
  state.setSnoozedIds(snoozeStore.activeIds());
  scheduleSnoozeExpiry();
  if (expired.length > 0 && loaded && !busy) render();
}

function snoozeCurrentCard(card: Card): void {
  if (busy) return;
  cancelActiveHold();
  stopInlineAudio();
  snoozeStore.snooze(snoozeKey(card));
  state.setSnoozedIds(snoozeStore.activeIds());
  scheduleSnoozeExpiry();
  fx.lockTick();
  fx.vibrate(8);
  showMessage(t("snooze.hidden"), "ok", 2800);
  render();
}

function restoreAllSnoozed(): void {
  const restored = snoozeStore.restoreAll();
  state.setSnoozedIds(new Set());
  scheduleSnoozeExpiry();
  if (restored.length > 0) {
    fx.lockTick();
    fx.vibrate(6);
    showMessage(t("snooze.restored"), "ok", 2600);
  }
  render();
}

async function refreshSummary(force = false): Promise<void> {
  if (summaryInFlight) return;
  if (!force && Date.now() - lastSummaryFetchAt < 1500) return;
  summaryInFlight = true;
  try {
    const res = await fetchSummary(summaryMode);
    activeWork = Array.isArray(res.activeWork) ? res.activeWork : [];
    lastSummaryFetchAt = Date.now();
    if (!state.current() && loaded) {
      renderQueueZeroView(qzEl, state, loaded, awaitingBot, activeWork);
    }
  } catch {
    /* keep Queue Zero calm if summary polling fails */
  } finally {
    summaryInFlight = false;
  }
}

const undoQ = new UndoQueue<Pending>({
  deliver: async (p, id) => {
    try {
      const res = await postAction(p.path, p.body);
      if (p.kind === "clarify") void loadLexicon();
      if (res && !res.sandbox && res.sent) showMessage(res.message ?? t("send.ok", { bot: p.body.botName, n: p.body.itemNumber }), "ok", 3500);
    } catch (e) {
      if (isTargetRejection(e)) {
        // The server refused because the snapshotted card left the queue (or its ask changed): nothing
        // was sent anywhere. Do not resurrect the card; give the owner their words back on that target.
        handleTargetRejection(p);
        throw e;
      }
      if (e instanceof AmbiguousSendError) {
        if (e.kind === "send_unknown") {
          // The server's send may have reached the bot: never restore (a re-answer could deliver twice).
          showMessage(t("send.unknown", { bot: p.body.botName, n: p.body.itemNumber }), "error");
          liveSync.schedule(0);
          throw e;
        }
        if (typeof p.body.requestId === "string") {
          // No usable response: the answer may well have been delivered. Confirm before deciding.
          startVerifying(p, id);
          return "verifying";
        }
      }
      state.restore(p.entry);
      showMessage(t("send.failed", { err: (e as Error).message }), "error");
      render();
      throw e;
    }
  },
  onChange: () => {
    updateToast(undoQ);
    // The toast reserves arena space while open (M7): re-fit the card to the new height.
    if (!cardEl.hidden) fitCard(cardEl);
    syncDockControls();
    queueMicrotask(() => assetGuard.check());
  },
});

/** Outcome checks running for actions whose response was lost (poked when the page is visible / online). */
const verifiers = new Set<OutcomeVerifier>();

function startVerifying(p: Pending, id: number): void {
  showMessage(t("send.verifying", { bot: p.body.botName, n: p.body.itemNumber }), "info");
  const v: OutcomeVerifier = new OutcomeVerifier({
    requestId: String(p.body.requestId),
    check: (requestId) => fetchOutcome(requestId),
    resend: () => postAction(p.path, p.body),
    timers: realTimers,
    onEnd: (end) => {
      verifiers.delete(v);
      finishVerifying(p, id, end);
    },
  });
  verifiers.add(v);
  v.start();
}

function pokeVerifiers(): void {
  for (const v of verifiers) v.poke();
}

function finishVerifying(p: Pending, id: number, end: VerifyEnd): void {
  const who = { bot: p.body.botName, n: p.body.itemNumber };
  switch (end.kind) {
    case "sent":
      undoQ.settle(id, "sent");
      if (p.kind === "clarify") void loadLexicon();
      showMessage(t("send.confirmed", who), "ok", 3500);
      liveSync.schedule(0);
      return;
    case "rejected":
      undoQ.settle(id, "failed", end.error.message);
      if (isTargetRejection(end.error)) {
        handleTargetRejection(p);
        return;
      }
      state.restore(p.entry);
      showMessage(t("send.failed", { err: end.error.message }), "error");
      render();
      return;
    case "unknown_after_send":
    case "give_up_unreachable":
      // Possibly delivered: the card stays out; the next refresh shows it again if it is still waiting.
      undoQ.settle(id, "failed", end.kind);
      showMessage(t("send.unknown", who), "error");
      liveSync.schedule(0);
      return;
    case "failed":
    case "give_up_unknown":
      // Confirmed by the server: nothing was delivered.
      undoQ.settle(id, "failed", end.kind === "failed" ? end.message : "not received");
      state.restore(p.entry);
      showMessage(t("send.failed", { err: end.kind === "failed" ? end.message : t("send.notReceived") }), "error");
      render();
      return;
  }
}

/** 409 `target_mismatch` / `stale_target` / `already_sending` (another send for that card in flight). */
function isTargetRejection(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    e.status === 409 &&
    (e.code === "stale_target" || e.code === "target_mismatch" || e.code === "unknown_card" || e.code === "already_resolved" || e.code === "already_sending")
  );
}

/** A refused comment / 分からん waiting to be handed back once no drawer or sheet is open. */
type DeferredRejection =
  | { kind: "comment"; target: TargetSnapshot }
  | { kind: "clarify"; target: TargetSnapshot; note: string; reason: ClarifyPayload["reason"] | null; words: string[] };

/** FIFO, one entry per card id (the latest refusal wins). */
const deferredRejections: DeferredRejection[] = [];

function enqueueRejection(r: DeferredRejection): void {
  const i = deferredRejections.findIndex((x) => x.target.cardId === r.target.cardId);
  if (i >= 0) deferredRejections.splice(i, 1);
  deferredRejections.push(r);
}

const sheetsIdle = (): boolean => !sheetOpen() && !drawer.isOpen;

/** Opens the next refused draft locked on its original target (stale state), only when nothing is open. */
function surfaceNextRejection(): void {
  if (!sheetsIdle()) return;
  const r = deferredRejections.shift();
  if (!r) return;
  const snap = r.target;
  const live = statusOf(snap);
  const status = live === "live" ? "gone" : live;
  if (r.kind === "comment") {
    const ui = uiByCard.get(snap.cardId) ?? newCardUi();
    uiByCard.set(snap.cardId, ui);
    drawer.open(snap, ui);
    setSheetAvatar(document.querySelector("#drawer > .dr-head"), snap.bot);
    drawer.setTargetStatus(status);
  } else {
    openClarifyRecovered(snap, state.byId(snap.cardId) ?? null, { note: r.note, reason: r.reason, words: r.words }, status);
  }
}

const scheduleSurface = (): void =>
  queueMicrotask(() => {
    surfaceNextRejection();
    assetGuard.check();
  });

function handleTargetRejection(p: Pending): void {
  const snap = p.target;
  const answerWords = p.kind === "decide" ? commentAnswersDraft(p.body as DecisionPayload) : "";
  if (p.kind === "comment" && p.draft) {
    // Hand the exact words back to the original card's draft (kept through sync pruning).
    const ui = uiByCard.get(snap.cardId) ?? newCardUi();
    ui.draftNote = p.draft.text;
    ui.draftChips = p.draft.chips.slice();
    uiByCard.set(snap.cardId, ui);
    enqueueRejection({ kind: "comment", target: snap });
  } else if (answerWords) {
    // A refused combined answer carried the owner's own words for some questions: surface them on
    // the original card's comment draft (stale notice + Copy), so nothing written is ever lost.
    const ui = uiByCard.get(snap.cardId) ?? newCardUi();
    ui.draftNote = ui.draftNote?.trim() ? `${ui.draftNote}\n\n${answerWords}` : answerWords;
    ui.draftChips = ui.draftChips ?? [];
    uiByCard.set(snap.cardId, ui);
    enqueueRejection({ kind: "comment", target: snap });
  } else if (p.kind === "clarify") {
    const body = p.body as ClarifyPayload;
    enqueueRejection({ kind: "clarify", target: snap, note: p.clarifyDraft ?? body.note ?? "", reason: body.reason ?? null, words: (body.unknownTerms ?? []).slice() });
  }
  const deferred = (p.kind === "comment" && !!p.draft) || p.kind === "clarify" || !!answerWords;
  if (deferred && !sheetsIdle()) {
    // Never disturb what the owner is typing right now; the refused draft surfaces once it closes.
    showMessage(t("send.staleDeferred", { bot: snap.bot, n: snap.itemNumber }), "error");
  } else {
    showMessage(t("send.staleRejected", { bot: snap.bot, n: snap.itemNumber }), "error");
  }
  render();
  scheduleSurface();
}

/**
 * The free-comment answers of a refused decision, as one draft: the text alone for one comment,
 * `Q1/3: …` blocks when several questions were answered in the owner's words. "" when none.
 */
function commentAnswersDraft(body: DecisionPayload): string {
  const comments = (body.answers ?? []).filter(isCommentPick);
  if (comments.length === 0) return "";
  if (comments.length === 1) return comments[0]!.comment.trim();
  const total = body.answers?.length ?? comments.length;
  return comments.map((c) => `${t("target.step", { step: c.q + 1, n: total })}: ${c.comment.trim()}`).join("\n\n");
}

const drawer = new VoiceDrawer(
  drawerElements(),
  (s) => (drawer.mode === "answer" ? submitAnswerComment(drawer.target, mergeNote(s.chips, s.text)) : submitComment(drawer.target, s.text, s.chips)),
  () => {},
  (noteText) => {
    // The memo belongs to the snapshotted card, never to whatever card is in view now.
    const snap = drawer.target;
    const card = snap ? state.byId(snap.cardId) : undefined;
    if (!card) return;
    uiOf(card).note = noteText.slice(0, NOTE_MAX).trim();
    render();
    if (uiOf(card).note) showMessage(t("note.saved"), "ok", 3000);
  },
  () => fx.sheetOpen(),
);
drawer.onHidden = scheduleSurface;
onSheetHidden(scheduleSurface);

function openDrawer(): void {
  cancelActiveHold();
  fs.stopActiveMedia();
  stopInlineAudio();
  const card = state.current();
  if (!card) {
    drawer.open(undefined, "");
    setSheetAvatar(document.querySelector("#drawer > .dr-head"), undefined);
    return;
  }
  // Multi-question cards: the snapshot also freezes the question on screen (`2/3 問目` + prompt),
  // which the comment carries as questionContext. Single-question cards stay exactly as before.
  const ui = uiOf(card);
  drawer.open(withQuestion(snapshotOf(card), card, ui.step), ui);
  setSheetAvatar(document.querySelector("#drawer > .dr-head"), card.botName);
}

/**
 * 「コメントで答える」: opens the drawer in per-question answer mode for `step`, locked on a snapshot of
 * the card + that question. A saved comment answer pre-fills it (unless an unsaved draft is newer).
 */
function openAnswerComment(card: Card, step: number): void {
  if (!offersAnswerComment(card) || !card.questions[step]) return;
  cancelActiveHold();
  fs.stopActiveMedia();
  stopInlineAudio();
  const ui = uiOf(card);
  ui.answerDrafts ??= [];
  const slot = (ui.answerDrafts[step] ??= { note: "" });
  slot.note = commentAnswerOf(ui, step)?.comment ?? "";
  drawer.open(withQuestion(snapshotOf(card), card, step), slot, { answer: { final: completesAllWith(card, ui, step) }, staleSink: ui });
  setSheetAvatar(document.querySelector("#drawer > .dr-head"), card.botName);
}

/**
 * Saves the drawer's words as the answer to its snapshotted question, then moves to the next open
 * question, or sends every answer as one message (8 s undo) when this was the last one. Returns false
 * (drawer stays open, words intact, Send blocked with the notice) when the target went stale.
 */
function submitAnswerComment(target: TargetSnapshot | null, text: string): boolean {
  const q = target?.question;
  if (!target || !q || !text.trim()) return false;
  const status = statusOf(target);
  if (status !== "live") {
    drawer.setTargetStatus(status);
    fx.wallThud();
    return false;
  }
  const card = state.byId(target.cardId);
  if (!card || busy || card.questions.length !== q.total) return false;
  const ui = uiOf(card);
  const pick: AnswerPick = { q: q.index, comment: text.trim() };
  ui.armedMore = null;
  ui.picks[q.index] = pick;
  ui.picks.length = card.questions.length;
  ui.selected[q.index] = pick;
  if (ui.answerDrafts) ui.answerDrafts[q.index] = undefined;
  const next = nextUnansweredStep(card, ui, q.index);
  if (next === null) {
    ui.step = card.questions.length - 1;
    const picks = ui.picks.filter((p): p is AnswerPick => !!p);
    const inFs = fs.isOpen;
    // Runs once the drawer has closed, so a 押さえて確定 review sheet (earlier irreversible pick)
    // never opens underneath it. deliver() re-checks the target before anything is queued.
    queueMicrotask(() => finalize(card, picks, "right", inFs));
    return true;
  }
  ui.step = next;
  fx.lockTick();
  fx.vibrate(8);
  render();
  return true;
}

/** Status of a snapshotted target against the full queue (snoozed / filtered-out cards still count). */
const statusOf = (snap: TargetSnapshot): TargetStatus => targetStatus(snap, state.cards);

/** After every live refresh: open sheets keep their locked target and only learn whether it is still live. */
function syncOpenTargets(): void {
  const dSnap = drawer.isOpen ? drawer.target : null;
  if (dSnap) drawer.setTargetStatus(statusOf(dSnap));
  refreshClarifyTarget();
  const hSnap = holdTarget();
  if (hSnap && statusOf(hSnap) !== "live") {
    closeHold();
    showMessage(t("decide.stale", { bot: hSnap.bot, n: hSnap.itemNumber }), "error");
  }
  // 原文 shows one ask's words: once that ask is gone or replaced it would mislead, so close it.
  const oSnap = originalTarget();
  if (oSnap && statusOf(oSnap) !== "live") {
    closeOriginal();
    showMessage(t("original.stale", { bot: oSnap.bot, n: oSnap.itemNumber }), "error");
  }
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------
initSheets({ fx, drawerOpen: () => drawer.isOpen });
const settingsBackdrop = initSettingsSheet({ fx, lexCount: () => lexiconEntries().length || (state.current()?.layers.terms.length ?? 0), openLexicon });
const historyBackdrop = initHistorySheet();
const origBackdrop = initOriginalSheet();
const holdBackdrop = initHoldSheet({ fx, noteOf: (card) => uiOf(card).note, deliver });
const lexBackdrop = initLexiconSheet({
  onChange: (entries) => {
    for (const c of state.cards) annotateTerms(c, entries);
    syncSettingsUi();
    if (!busy) render();
  },
  onOp: () => fx.lockTick(),
});
const clarifyBackdrop = initClarifySheet({
  current: () => state.current(),
  status: statusOf,
  isBusy: () => busy,
  knownWords: () => lexiconEntries().filter((e) => e.known).map((e) => e.word),
  closeViewer: () => {
    if (fs.isOpen) fs.close();
  },
  send: sendClarify,
});
initConfirm({ fx, current: () => state.current(), isBusy: () => busy, uiOf, pickAnswer, onAskChanged: notifyAskUpdated, onMultiEmpty: () => multiGuide(state.current()) });
bindBanner();

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
bindViewportSync({
  ledbar: $("ledbar"),
  cardEl,
  updateRailFade,
  fitCard,
  onPrefs: () => {
    syncSettingsUi();
    syncDockControls();
  },
});

function syncDockControls(): void {
  const card = state.current();
  syncDock(undoQ.pendingCount() > 0, card ? uiOf(card).note : null);
}

function renderCard(card: Card | undefined): void {
  countdown.stop();
  cancelActiveHold();
  stopInlineAudio();
  cardEl.style.transition = "none";
  cardEl.style.transform = "";
  cardEl.classList.remove("has-portrait");
  const hasStack = state.remaining() >= 2;
  if (!card) {
    arena.classList.remove("text-card");
    cardEl.hidden = true;
    cardUnder.hidden = true;
    cardBack1.hidden = true;
    cardBack2.hidden = true;
    syncDockControls();
    return;
  }
  cardEl.hidden = false;
  cardUnder.hidden = !hasStack;
  cardBack1.hidden = !hasStack;
  cardBack2.hidden = state.remaining() < 3;
  cardEl.dataset.cardId = card.id;
  cardEl.dataset.mode = card.mode;
  cardEl.setAttribute("aria-label", t("card.tapDecisionAria", { bot: card.botName, n: card.itemNumber, title: card.title }));
  cardEl.replaceChildren();
  renderCardContent(cardEl, card, uiOf(card), state.filteredPosition(), {
    onMediaChange: () => {
      if (!busy) renderCard(state.current());
    },
  });
  countdown.start(card);
  const strip = cardEl.querySelector<HTMLElement>(".card-media-strip");
  if (strip) attachDragScroll(strip);
  cardUnder.classList.toggle("text", card.media.length === 0);
  arena.classList.toggle("text-card", card.media.length === 0);
  noteActiveAsk(card);
  const confirmBtn = cardEl.querySelector<HTMLButtonElement>("[data-hold-confirm='card']");
  if (confirmBtn) attachDirectConfirm(confirmBtn);
  syncDockControls();
  fitCard(cardEl);
  const key = `${card.id}|${card.eventId ?? ""}|${uiOf(card).step}`;
  if (cardEl.dataset.renderKey === key) return;
  cardEl.dataset.renderKey = key;
  cardEl.classList.remove("enter");
  void cardEl.offsetWidth;
  cardEl.classList.add("enter");
}

function renderQueueZero(): void {
  const qzVisible = !state.current() && loaded;
  renderQueueZeroView(qzEl, state, loaded, awaitingBot, activeWork);
  if (qzVisible && !wasQueueZeroVisible) {
    qzEl.scrollTop = 0;
    void refreshSummary(true);
  }
  wasQueueZeroVisible = qzVisible;
}

function render(): void {
  cancelActiveHold();
  app.dataset.mode = "live";
  $("qCount").textContent = String(state.remaining());
  syncSettingsUi();
  const applyFilter = (bot: string | null) => {
    state.setFilter(bot);
    render();
  };
  renderLedBar(state, applyFilter);
  renderSnoozePills(state.snoozedCount());
  const card = state.current();
  const cardId = card?.id ?? null;
  // Outside a press, a change of viewed card drops any leftover gesture card (mid-press it is kept, so
  // a drag that started on another card still snaps back instead of committing).
  if (cardId !== lastRenderedCardId && !pointerPressed) gesture = null;
  lastRenderedCardId = cardId;
  dragUi.renderPills(card);
  if (!busy) renderCard(card);
  renderQueueZero();
  syncDockControls();
  updateAppBadge(state.unsnoozed().length);
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------
function commit(dir: Direction, inFs: boolean, source: "pointer" | "keyboard" = "pointer"): void {
  const card = state.current();
  if (!card || busy) return;
  const multi = multiActive(card, uiOf(card), uiOf(card).step);
  if (!multi && !choicesOf(card)?.[dir]) return;
  // A swipe started on one card never lands on another that a live refresh slid into its place.
  // Keyboard commits act on the card in view and never consult the pointer gesture's card.
  // The same holds for the same card when its ask was replaced mid-press (eventId changed).
  // A key pressed right after the card in view swapped its ask (same id, new eventId) was meant for
  // the old question: inside the confirm settle window it never decides the new one.
  if (source === "keyboard" && confirmSettling()) {
    notifyAskUpdated();
    return;
  }
  const mismatch = source === "pointer" && !inFs ? gestureMismatch(card) : null;
  if (mismatch) {
    dragUi.snapBack(false, true);
    if (mismatch === "ask") notifyAskUpdated();
    return;
  }
  if (multi) {
    // Multi mode: only a right commit with 1+ checked decides; anything else keeps every check.
    const pick = dir === "right" ? multiPickOf(card, uiOf(card), uiOf(card).step) : null;
    if (!pick) {
      dragUi.snapBack(inFs, true);
      multiGuide(card);
      return;
    }
    pickAnswer(card, pick, "right", inFs, false);
    return;
  }
  pickAnswer(card, { q: uiOf(card).step, dir }, dir, inFs, false);
}

function pickAnswer(card: Card, pick: AnswerPick, flyDir: Direction, inFs: boolean, alreadyHeld = false): void {
  const ui = uiOf(card);
  ui.armedMore = null;
  if (isSequence(card)) {
    // An option (swipe / tap / arrow key) replaces a saved comment answer for this question cleanly.
    ui.picks[ui.step] = pick;
    ui.picks.length = card.questions.length;
    ui.selected[ui.step] = pick;
    if (ui.step < card.questions.length - 1) {
      ui.step += 1;
      dragUi.snapBack(inFs, false);
      if (inFs) fs.close();
      fx.lockTick();
      fx.vibrate(8);
      render();
      return;
    }
    finalize(card, ui.picks.filter((p): p is AnswerPick => !!p), flyDir, inFs, alreadyHeld);
    return;
  }
  finalize(card, [pick], flyDir, inFs, alreadyHeld);
}

function finalize(card: Card, picks: AnswerPick[], flyDir: Direction, inFs: boolean, alreadyHeld = false): void {
  const hardPicks = picks.filter((p) => needsHold(choiceForPick(card, p)));
  const hasEarlierHard = picks.length > 1 && picks.slice(0, -1).some((p) => needsHold(choiceForPick(card, p)));
  if (hardPicks.length > 0 && (!alreadyHeld || hasEarlierHard)) {
    dragUi.snapBack(inFs, false);
    if (inFs) fs.close();
    openHold(card, picks, flyDir);
    return;
  }
  deliver(card, picks, flyDir, inFs, hardPicks.length > 0 && alreadyHeld);
}

function deliver(card: Card, picks: AnswerPick[], dir: Direction, inFs: boolean, held: boolean): void {
  cancelActiveHold();
  if (busy || picks.length === 0) return;
  // Bound to the card the gesture / hold started on, looked up by stable id (never by position).
  const snap = snapshotOf(card);
  if (statusOf(snap) !== "live") {
    dragUi.snapBack(inFs, false);
    showMessage(t("decide.stale", { bot: snap.bot, n: snap.itemNumber }), "error");
    render();
    return;
  }
  const entry = state.take("decide", dir, snap.cardId);
  if (!entry) return;
  busy = true;
  dragUi.clear();
  const ui = uiOf(card);
  const lastPick = picks[picks.length - 1]!;
  const lastChoice = choiceForPick(card, lastPick)!;
  const multiSet = picks.length === 1 && isMultiPick(lastPick) ? (multiSetOf(card, lastPick) ?? []) : null;
  const s = multiSet
    ? {
        text: t("main.stampMulti", { n: multiSet.length }),
        sub: multiSet.length > 1 ? t("main.stampMultiSub", { first: multiSet[0]!.label, rest: multiSet.length - 1 }) : `✓ ${multiSet[0]?.label ?? ""}`,
      }
    : stampForChoice(lastChoice);
  const multi = picks.length > 1 ? t("main.multiQuestion", { n: picks.length }) : null;
  const source = inFs ? $("fsFrame") : cardEl;
  fx.decision(dir, s.text, { combo: state.combo, source: dir === "left" ? source : null, ...(multi ?? s.sub ? { sub: (multi ?? s.sub)! } : {}) });
  if (dir === "left") source.style.opacity = "0";
  const payload: DecisionPayload = { ...payloadTarget(snap), mode: "live", confirmLive: true, requestId: newRequestId() };
  if (picks.length === 1 && picks[0]!.q === 0 && picks[0]!.dir) payload.direction = picks[0]!.dir;
  else payload.answers = picks;
  if (held) payload.confirmIrreversible = true;
  if (ui.note.trim()) payload.note = ui.note.trim();
  const what = multi ?? (s.sub ? `「${s.sub}」` : "");
  entry.pendingId = undoQ.schedule({
    kind: "decide",
    path: "/api/decide",
    body: payload,
    entry,
    target: snap,
    label: `${s.text.replace(/!+$/, "")}${what ? ` ${what}` : ""}${payload.note ? ` ${t("main.noteTag")}` : ""} ${t("main.toArrow")} ${card.botName} #${card.itemNumber}`,
  });
  render();
  dragUi.flyOut(source, dir, inFs, () => {
    source.style.opacity = "";
    if (inFs) {
      fs.close();
      fs.setStage(0, 0, 0, false);
    }
    busy = false;
    render();
    if (!state.current()) celebrateClear(fx);
  });
}

/**
 * Sends the drawer's comment to its snapshotted target only. Returns false (drawer stays open, draft
 * intact, inline notice shown) when that card left the queue or now carries a different ask.
 */
function submitComment(target: TargetSnapshot | null, text: string, chips: string[]): boolean {
  if (!target) return false;
  const status = statusOf(target);
  if (status !== "live") {
    drawer.setTargetStatus(status);
    fx.wallThud();
    return false;
  }
  const inFs = fs.isOpen;
  const entry = state.take("comment", null, target.cardId);
  if (!entry) return false;
  fx.stamp(t("main.commentSent"), "var(--ink-primary)", chips[0] ?? text.slice(0, 24));
  fx.tone("slam");
  fx.tone("combo", state.combo);
  fx.vibrate(24);
  const body: CommentPayload = { ...payloadTarget(target), text, chips, mode: "live", confirmLive: true, requestId: newRequestId() };
  const questionContext = questionContextOf(target);
  if (questionContext) body.questionContext = questionContext;
  entry.pendingId = undoQ.schedule({
    kind: "comment",
    path: "/api/comment",
    body,
    entry,
    target,
    draft: { text, chips },
    label: t("main.commentPending", { bot: target.bot, n: target.itemNumber }),
  });
  if (inFs) fs.close();
  render();
  if (!state.current()) celebrateClear(fx);
  return true;
}

function sendClarify(target: TargetSnapshot, body: ClarifyPayload, reasonTitle: string): boolean {
  if (statusOf(target) !== "live") return false;
  const entry = state.take("comment", null, target.cardId);
  if (!entry) return false;
  fx.stamp(t("main.clarify"), "var(--ink-primary)", reasonTitle);
  fx.tone("slam");
  fx.vibrate(18);
  entry.pendingId = undoQ.schedule({
    kind: "clarify",
    path: "/api/clarify",
    body: { ...body, ...expectationOf(target), requestId: newRequestId() },
    entry,
    target,
    clarifyDraft: body.note ?? "",
    label: t("main.clarifyPending", { reason: reasonTitle, bot: target.bot, n: target.itemNumber }),
  });
  render();
  if (!state.current()) celebrateClear(fx);
  return true;
}

function undoLatest(): void {
  const p = undoQ.undo();
  if (!p) return;
  state.restore(p.entry);
  fx.tone("undo");
  fx.vibrate(10);
  showMessage(null);
  render();
  // The restored card may have moved on server-side while it sat in the undo window: re-check now.
  liveSync.schedule(0);
}

function navigateCard(delta: -1 | 1): void {
  if (!pointerPressed) gesture = null;
  cancelActiveHold();
  stopInlineAudio();
  if (busy || !state.stepCard(delta)) return;
  fx.lockTick();
  fx.vibrate(6);
  render();
}

// ---------------------------------------------------------------------------
// Card controls ([data-tap]): routed from the gesture tracker's tap, keyboard click, or strip click
// ---------------------------------------------------------------------------
function cardAction(btn: HTMLElement): void {
  const card = state.current();
  if (!card || busy) return;
  const ui = uiOf(card);
  switch (btn.dataset.act) {
    case "original":
      openOriginal(card);
      break;
    case "snooze":
      snoozeCurrentCard(card);
      break;
    case "media-view-strip":
      ui.mediaView = "strip";
      render();
      break;
    case "media-view-compare":
      ui.mediaView = "compare";
      render();
      break;
    case "open-media-compare":
      openViewer(card, 0, {
        compare: true,
        compareA: ui.compareA,
        compareB: ui.compareB,
        comparePct: ui.comparePct,
      });
      break;
    case "note":
      openDrawer();
      break;
    case "answer-comment":
      openAnswerComment(card, ui.step);
      break;
    case "prev-card":
    case "next-card":
      if (!(btn as HTMLButtonElement).disabled) navigateCard(btn.dataset.act === "prev-card" ? -1 : 1);
      break;
    case "open-media": {
      const idx = Number(btn.dataset.mediaIdx ?? "0");
      openViewer(card, Number.isFinite(idx) ? idx : 0);
      break;
    }
    case "inline-audio":
      toggleInlineAudio(btn, cardEl);
      break;
    case "term-known":
      if (btn.dataset.word) void lexOp("known", btn.dataset.word);
      break;
    case "back":
      if (ui.step > 0) {
        ui.step -= 1;
        render();
      }
      break;
    case "toggle-check": {
      // M1: a tap meant for the question that was just replaced never checks the new one.
      if (confirmSettling()) {
        notifyAskUpdated();
        break;
      }
      const reply = Number(btn.dataset.reply);
      if (!Number.isInteger(reply) || !multiActive(card, ui, ui.step)) break;
      ui.focus ??= [];
      ui.focus[ui.step] = Number(btn.dataset.idx ?? "0");
      toggleChecked(card, ui, ui.step, reply);
      fx.lockTick();
      render();
      break;
    }
    case "toggle-multi":
      if (confirmSettling()) {
        notifyAskUpdated();
        break;
      }
      if (toggleMultiMode(card, ui, ui.step)) {
        fx.lockTick();
        render();
      }
      break;
    case "select-opt": {
      const q = Number(btn.dataset.q ?? ui.step);
      const moreRaw = btn.dataset.more;
      ui.selected[ui.step] = moreRaw !== undefined ? { q, more: Number(moreRaw) } : { q, dir: (btn.dataset.dir as Direction | undefined) ?? "right" };
      fx.lockTick();
      render();
      break;
    }
  }
}

bindCardDelegates({
  cardEl,
  onAction: cardAction,
  onCodeToggle: (idx, open) => {
    const card = state.current();
    if (!card) return;
    const ui = uiOf(card);
    ui.codeOpen ??= {};
    ui.codeOpen[idx] = open;
  },
  fitCard,
});

// ---------------------------------------------------------------------------
// Pointer binding: card swipe / tap (with scroll-body axis arbitration) and the fullscreen stage
// ---------------------------------------------------------------------------
const TAP_RECOVER_TRAVEL = 16;
const TAP_RECOVER_MS = 800;
const TAP_RECOVER_PAD = 8;

function recoverableTap(downTarget: HTMLElement | null, info: PointerInfo): HTMLElement | null {
  const btn = downTarget?.closest<HTMLElement>("[data-tap]");
  if (!btn || !cardEl.contains(btn) || !(info.maxTravel <= TAP_RECOVER_TRAVEL)) return null;
  if (info.durationMs <= TAP_RECOVER_MS) return btn;
  const r = btn.getBoundingClientRect();
  return info.x >= r.left - TAP_RECOVER_PAD && info.x <= r.right + TAP_RECOVER_PAD && info.y >= r.top - TAP_RECOVER_PAD && info.y <= r.bottom + TAP_RECOVER_PAD ? btn : null;
}

const cardTracker = new GestureTracker({
  edges: () => edgesOf(state.current()),
  zoomable: false,
  isBlocked: isCompareDragging,
});
bindPointer(
  cardEl,
  cardTracker,
  (ev, downTarget, info) => {
    const card = state.current();
    if (!card || busy) return;
    switch (ev.kind) {
      case "drag":
        dragUi.apply(ev, card, false);
        break;
      case "tap": {
        dragUi.snapBack(false, false);
        const why = gestureMismatch(card);
        if (why) {
          if (why === "ask") notifyAskUpdated();
          break;
        }
        const btn = downTarget?.closest<HTMLElement>("[data-tap]");
        if (btn && cardEl.contains(btn)) cardAction(btn);
        else if (card.media.length > 0 && downTarget?.closest("[data-testid=card-media]")) openViewer(card, 0);
        break;
      }
      case "commit":
        commit(ev.dir, false);
        break;
      case "wall-bounce":
      case "snap-back": {
        const why = gestureMismatch(card);
        const btn = why ? null : recoverableTap(downTarget, info);
        dragUi.snapBack(false, ev.kind === "wall-bounce" && !btn);
        if (btn) cardAction(btn);
        else if (why === "ask") notifyAskUpdated();
        else if (ev.kind === "wall-bounce") multiGuide(card);
        break;
      }
    }
  },
  {
    onDown: (target) => {
      pointerPressed = true;
      const down = state.current();
      gesture = down ? { id: down.id, eventId: down.eventId ?? "" } : null;
      if (target.closest("[data-act='prev-card'], [data-act='next-card']")) cancelActiveHold();
    },
    skip: (target) => !!target.closest(".card-media-strip, .cmp-slider, .cmp-pair-bar, .cm-mode-toggle, [data-compare-surface], a[href], .card-links, button:not([data-tap]), [data-hold-confirm], .card-code-block summary, .card-code-block .code-pre"),
    arbitrate: (target) => (cardEl.dataset.overflow === "true" ? target.closest<HTMLElement>(".card-scroll") : null),
    onAxis: (axis) => {
      axisLock = axis;
    },
    onEnd: () => {
      pointerPressed = false;
      gesture = null;
    },
  },
);

const fsTracker = bindFullscreenInput(fs, fx, () => busy);
const priorFsClose = fs.onClose;
fs.onClose = () => {
  priorFsClose?.();
  countdown.start(state.current());
  queueMicrotask(() => assetGuard.check());
};

// ---------------------------------------------------------------------------
// Controls, keyboard, lifecycle
// ---------------------------------------------------------------------------
bindDeckButtons({
  onFsComment: openDrawer,
  onDockComment: () => { if (state.current() && !busy) openDrawer(); },
  onUndo: undoLatest,
  onSendNow: () => void undoQ.flush(),
  onQzRefresh: () => void load(),
});
$("refreshQueue").addEventListener("click", () => {
  cancelActiveHold();
  stopInlineAudio();
  fx.lockTick();
  void load();
});
document.getElementById("headerSnoozePill")?.addEventListener("click", () => restoreAllSnoozed());
document.getElementById("queueZeroSnoozePill")?.addEventListener("click", () => restoreAllSnoozed());

bindDeckKeys({
  sheetOpen,
  closeTopSheet: () => {
    if (!settingsBackdrop.hidden) hideSheet(settingsBackdrop);
    else if (!holdBackdrop.hidden) closeHold();
    else if (!clarifyBackdrop.hidden) closeClarifySheet();
    else if (!lexBackdrop.hidden) hideSheet(lexBackdrop);
    else if (!historyBackdrop.hidden) hideSheet(historyBackdrop);
    else hideSheet(origBackdrop);
  },
  drawer,
  fs,
  fx,
  hasChoice: (dir) => !!choicesOf(state.current())?.[dir],
  commit: (dir) => commit(dir, false, "keyboard"),
  openViewer: () => {
    const card = state.current();
    if (!card) return false;
    openViewer(card, 0);
    return true;
  },
  navigate: navigateCard,
  undo: undoLatest,
  multi: {
    active: () => {
      const card = state.current();
      return !!card && !busy && multiActive(card, uiOf(card), uiOf(card).step);
    },
    settling: () => confirmSettling(),
    onSettling: notifyAskUpdated,
    toggleOption: (idx) => toggleMultiRow(idx),
    toggleFocused: () => {
      const card = state.current();
      if (card) toggleMultiRow(uiOf(card).focus?.[uiOf(card).step] ?? 0);
    },
    moveFocus: (delta) => {
      const card = state.current();
      if (!card || busy) return;
      const ui = uiOf(card);
      const n = multiRows(card, ui).length;
      if (!n) return;
      ui.focus ??= [];
      const cur = ui.focus[ui.step];
      ui.focus[ui.step] = cur === undefined ? (delta > 0 ? 0 : n - 1) : Math.min(n - 1, Math.max(0, cur + delta));
      fx.lockTick();
      render();
    },
    toggleMode: () => {
      const card = state.current();
      if (!card || busy) return false;
      const ok = toggleMultiMode(card, uiOf(card), uiOf(card).step);
      if (ok) {
        fx.lockTick();
        render();
      }
      return ok;
    },
    guide: () => multiGuide(state.current()),
  },
});

/** The multi-select rows of the step in view, display order (the agent's reply options only). */
function multiRows(card: Card, ui: CardUi) {
  return listStepOptions(card, ui.step).filter((it) => typeof it.choice.replyIndex === "number");
}

/** Keyboard: toggles the n-th multi-select row (display order) and focuses it. */
function toggleMultiRow(idx: number): void {
  const card = state.current();
  if (!card || busy) return;
  const ui = uiOf(card);
  if (!multiActive(card, ui, ui.step)) return;
  const row = multiRows(card, ui)[idx];
  if (!row) return;
  ui.focus ??= [];
  ui.focus[ui.step] = idx;
  toggleChecked(card, ui, ui.step, row.choice.replyIndex!);
  fx.lockTick();
  render();
}

(window as Window & { __swipedeckAndroidCanClose?: () => boolean }).__swipedeckAndroidCanClose = () =>
  sheetOpen() || drawer.isOpen || fs.isOpen;

const liveSync = createLiveSync({
  onRefresh: () => void load({ background: true }),
  onStatus: updateLiveConnectionStatus,
  isLoaded: () => loaded,
  onHealth: (health) => {
    summaryMode = health.demoMode === true ? "demo" : "live";
    if (!state.current() && loaded) void refreshSummary(true);
  },
  onSummaryEvent: () => {
    if (!state.current() && loaded) void refreshSummary(true);
  },
  onAssetVersion: (v) => assetGuard.observe(v),
});

// Back online: confirm lost-response answers right away instead of waiting for the next backoff step.
window.addEventListener("online", pokeVerifiers);

bindLifecycle({
  onPageHide: () => void undoQ.flushAll(),
  onVisible: () => {
    pokeVerifiers();
    // Refresh the queue FIRST so an action whose undo window ran out while hidden is reconciled
    // against what is waiting now (the server re-checks the item live before any send as well).
    void load({ background: true }).finally(() => {
      void undoQ.reconcileNow();
    });
    syncSnoozedState();
    assetGuard.check();
    countdown.start(state.current());
    if (!state.current() && loaded) void refreshSummary(true);
  },
  onHidden: () => countdown.stop(),
});

// ---------------------------------------------------------------------------
// Load: first fetch initializes the deck; later refreshes diff-merge (DeckState.sync)
// ---------------------------------------------------------------------------
const refreshBtn = $("refreshQueue") as HTMLButtonElement;

/** Fetches the LIVE queue. A failure shows an error banner; there is no offline fallback deck. */
async function load(opts: { background?: boolean } = {}): Promise<void> {
  if (loading) {
    if (opts.background) refreshAfterLoad = true;
    return;
  }
  loading = true;
  const background = !!opts.background && loaded;
  if (!background) {
    refreshBtn.classList.add("is-spinning");
    refreshBtn.disabled = true;
    refreshBtn.setAttribute("aria-busy", "true");
    showMessage(t("load.queue"));
    qzEl.hidden = true;
    arena.classList.remove("is-queue-zero");
  }
  try {
    const data = await fetchQueue();
    awaitingBot = data.awaitingBot ?? 0;
    setAvatars(data.bots, data.botAvatars);
    let added: Card[] = [];
    if (!loaded) {
      uiByCard.clear();
      state.load(data.cards, data.bots, "live", data.errors);
    } else {
      const viewing = fs.isOpen ? state.current()?.id : undefined;
      const pending = undoQ.pendingCardIds();
      const delta = state.sync(data.cards, data.bots, "live", data.errors, pending);
      added = delta.added;
      // Keep per-card UI (step, picks, note, draft, codeOpen) for cards still queued or inside the undo window.
      // Never drop the owner's words: a card locked in an open sheet, or one holding an unsent draft,
      // keeps its per-card UI even while it is out of "Needs you" (it may come back).
      const locked = new Set([drawer.isOpen ? drawer.target?.cardId : undefined, clarifyTarget()?.cardId].filter((v): v is string => !!v));
      for (const [id, ui] of [...uiByCard]) {
        if (pending.has(id) || locked.has(id) || state.cards.some((c) => c.id === id)) continue;
        if (ui.draftNote?.trim() || ui.draftChips?.length) continue;
        if (deferredRejections.some((r) => r.target.cardId === id)) continue;
        uiByCard.delete(id);
      }
      for (const c of state.cards) {
        const ui = uiByCard.get(c.id);
        if (ui) reconcileAskRound(ui, c);
      }
      if (fs.isOpen && state.current()?.id !== viewing) fs.close();
      // A refresh may slide another card into view; open sheets stay locked on their own target.
      if (delta.activeLeft) cancelActiveHold();
    }
    loaded = true;
    state.setSnoozedIds(snoozeStore.activeIds());
    scheduleSnoozeExpiry();
    void loadLexicon();
    if (data.errors.length) showMessage(t("load.partial", { err: data.errors[0]! }), "error");
    else if (!background) showMessage(null);
    render();
    syncOpenTargets();
    // A sync may drop the UI state of delivered cards (unsent checks / picks): a deferred reload can run now.
    queueMicrotask(() => assetGuard.check());
    if (!state.current()) void refreshSummary(true);
    if (background && added.length) notifyArrival(fx, added);
    document.body.dataset.ready = "1";
    document.body.dataset.mode = "live";
  } catch (e) {
    if (!background) {
      showMessage(t("load.failed", { err: (e as Error).message }), "error");
      render();
      qzEl.hidden = true;
      arena.classList.remove("is-queue-zero");
    }
  } finally {
    loading = false;
    refreshBtn.classList.remove("is-spinning");
    refreshBtn.disabled = false;
    refreshBtn.removeAttribute("aria-busy");
    if (refreshAfterLoad) {
      refreshAfterLoad = false;
      liveSync.schedule(0);
    }
  }
}

liveSync.start();
document.addEventListener("swipedeck:locale", () => {
  render();
  updateToast(undoQ);
  drawer.refreshLocale?.();
  syncSettingsUi();
});

void load();
