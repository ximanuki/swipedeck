// SWIPEDECK client bootstrap / orchestrator: wires deck state, rendering, gestures (swipe, tap,
// 650 ms hold-to-confirm), fullscreen, FX, the 8 s undo pipeline, sheets and the diff-merge refresh.
// Feature modules: api, i18n, sse, speech, media-card, rail, drag-ui, confirm, pointer, toast, banner,
// sheets/{settings,lexicon,clarify,history,hold,original}.

import { hasUnsavedInput as inputAtRisk } from "./unsaved-input";
import { installOverlayBack, overlays } from "./overlay-stack";
import type { AnswerPick, Card, ClarifyPayload, CommentPayload, DecisionPayload, Direction, MediaAsset, SummaryActiveWork, SummaryResponse } from "../shared/types";
import { NOTE_MAX } from "../shared/types";
import { annotateTerms, discussOnly } from "../shared/clarify";
import type { ChatAttachment } from "../shared/agent-chat";
import { choiceForPick, isCommentPick, isMultiPick, multiSetOf } from "../shared/answer";
import type {} from "./skin-init";
import { actionReceipt } from "./action-copy";
import { AmbiguousSendError, ApiError, fetchHistory, fetchOutcome, fetchQueue, fetchSummary, newRequestId, postAction } from "./api";
import { resolveAgentDisplayName, setAvatars, setSheetAvatar } from "./avatars";
import { bindBanner, dismissArenaMsg, showMessage } from "./banner";
import { LANDSCAPE_QUERY, activeChoices, answerHoldState, checkedOf, commentAnswerOf, completesAllWith, fitCard, isSequence, listStepOptions, multiActive, multiEdges, multiPickOf, multiRowsOf, newCardUi, nextUnansweredStep, offersAnswerComment, reconcileAskRound, renderCardContent, samePick, toggleChecked, toggleMultiMode, type CardUi } from "./card-view";
import { isCompareDragging } from "./compare-slider";
import {
  NOTIFY_CONFIRM_DELAY_MS,
  NOTIFY_URGENT_WINDOW_MS,
  computeClientOldestWaitingSec,
  isAgentMuted,
  isNotifyCardId,
} from "../shared/notify";
import { closeResolvedNotifications, createArrivalAnnouncer, createChatArrivalTracker, createWaitingConfirmer, resolvedNotifications, trackVisibleTab, withoutViewedChannel, type ArrivalItem, type ResolvedScope } from "./arrival";
import { isAndroidApp } from "./android-app";
import { createAndroidSeenReporter, pageNotificationsEnabled } from "./android-notify";
import { attachDirectConfirm, cancelActiveHold, confirmSettling, holdInProgress, initConfirm, noteActiveAsk } from "./confirm";
import { consumeTapMarker, createDeepLinkRouter, type OpenTarget } from "./deep-link";
import { activeRegistration } from "./web-push-client";
import { AssetVersionGuard } from "./asset-guard";
import { ASSET_VERSION } from "./build-meta";
import { $ } from "./dom";
import { endDoublePress, guardDoublePress } from "./double-press";
import { bindGuide } from "./guide";
import { CardHandoff } from "./handoff";
import { createHiddenRest, nothingToShowHidden } from "./hidden-rest";
import { DragUi } from "./drag-ui";
import type { FullscreenOpenOptions } from "./fullscreen";
import { bindFullscreenInput, createFullscreen } from "./fs-input";
import { Fx } from "./fx";
import { GestureTracker, type EdgeAvailability } from "./gestures";
import { applyI18n, getLocale, t } from "./i18n";
import { bindCardDelegates, bindDeckButtons, bindLifecycle, bindSfxWarmup, bindViewportSync, celebrateClear, createCountdownTicker, createLiveSync, stampForChoice, updateAppBadge } from "./live-runtime";
import { stopInlineAudio as stopInlineAudioIn, toggleInlineAudio } from "./media-card";
import { bindDownloadLinks, mediaWorkPending } from "./media-jobs";
import { attachDragScroll, bindPointer, SCROLL_EDGE_EPS, type PointerInfo } from "./pointer";
import { initSheets, onSheetHidden, sheetOpen } from "./sheets/base";
import { clarifyTarget, dropClarifyRound, hasUnsavedClarify, initClarifySheet, keepUndoneClarify, openClarifyRecovered, refreshClarifyTarget, releaseClarify, sweepClarifyDrafts, type ClarifyDraft } from "./sheets/clarify";
import { closeHold, holdTarget, initHoldSheet, openHold } from "./sheets/hold";
import { initLexiconSheet, lexiconEntries, lexOp, loadLexicon, openLexicon } from "./sheets/lexicon";
import { closeOriginal, initOriginalSheet, openOriginal, originalTarget } from "./sheets/original";
import { cardsVisible, updateSettingsOpened } from "./android-update";
import { closeSettings, initSettingsSheet, reconcileWebPush, serverDemoMode, syncSettingsUi, updateLiveConnectionStatus, updateServerDemoMode, webPushDelivering } from "./sheets/settings";
import { reduced, reveal } from "./motion";
import { commitMotion, enterCard, returningFrom, selectMotion, showProgress, touchOrigin } from "./choreography";
import { bindModalFocus } from "./modal-focus";
import { disconnectHorizontalEdgeFades } from "./scroll-edge-fade";
import { typesetCard } from "./typography";
import { mountIcons } from "./icons";
import { initThemeEditor } from "./theme-editor";
import { bindDesignMenu } from "./design-menu";
import { initReader } from "./reader";
import { bindSheetPull, initEvidence } from "./sheets/mobile";
import { initNavigator } from "./navigator";
import { showLatestReceipt } from "./codex-receipt";
import { initHistorySheet, openAgentHistoryDetail, openHistory, updateHistoryReceipts } from "./sheets/history";
import { latestUnreadChannelForAgent } from "../shared/chat-unread";
import {
  DOCK_CHAT_RECENT_STORAGE_KEY,
  hasDockChatUnread,
  parseRecentChatRecord,
  resolveDockChatTarget,
  serializeRecentChatRecord,
  type DockChatBotCandidate,
  type DockChatTarget,
  type RecentChatRecord,
} from "../shared/dock-chat";
import { createChatUnreadController } from "./chat-unread";
import { getDisplayedRailAgents, renderLedBar, updateRailFade } from "./rail";
import { closeRailPinMenu, railPinMenuOpen } from "./rail-pins";
import { initRailPrefsUi } from "./rail-prefs-ui";
import { syncQuickReplies } from "./quick-replies";
import { initQuestionGateUi } from "./question-gate-ui";
import { initNotifyPrefsUi } from "./notify-prefs-ui";
import { initAgentTokensUi } from "./agent-tokens-ui";
import { initAgentDialog } from "./agent-dialog";
import { SNOOZE_DURATION_MS, SnoozeStore, deadlineReturns, isSnoozedBy, snoozeDurationFor, snoozeKey } from "./snooze";
import { DeckState } from "./state";
import { updateToast, type Pending } from "./toast";
import { deadlineUndoWindow, realTimers, UndoQueue } from "./undo";
import { SentGuard } from "./sent-guard";
import { OutcomeVerifier, type VerifyEnd } from "./send-outcome";
import { askIdOf, createPeerTabMonitor, UnsentJournal } from "./unsent-journal";
import { initRecoveryUi } from "./unsent-ui";
import { drawerElements, mergeNote, VoiceDrawer } from "./voice-drawer";
import { renderQueueZeroView, renderSnoozePills, syncDock } from "./deck-view";
import { selectedCount } from "./queue-status";
import { bindDeckKeys } from "./keyboard";
import { expectationOf, payloadTarget, questionContextOf, snapshotOf, targetStatus, withQuestion, type TargetSnapshot, type TargetStatus } from "./target";

// ---------------------------------------------------------------------------
// DOM + services
// ---------------------------------------------------------------------------
const app = $("app");
const arena = $("arena");
const cardEl = $("card");
const handoff = new CardHandoff($("cardUnder"));
const cardBack1 = $("cardBack1");
const cardBack2 = $("cardBack2");
const qzEl = $("queueZero");

mountIcons();
bindModalFocus();
cardEl.addEventListener("pointerdown", (event) => {
  const key = (event.target as HTMLElement).closest<HTMLElement>(".opt,.card-confirm-bar");
  if (key) touchOrigin(key, event.clientX, event.clientY);
});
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
let queueFailure = "";
let awaitingBot = 0;
let refreshAfterLoad = false;
/** The list now on its way may be the poll's, read a few seconds ago (`reuse=1`). */
let loadingPolled = false;
let summaryMode: "live" | "demo" = "live";
let hasInbox = false;
let activeWork: SummaryActiveWork[] = [];
let summaryInFlight = false;
let refreshAfterSummary = false;
let latestCodex: SummaryResponse["latestCodex"];
let receiptPoll: number | undefined;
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
  // An early SSE handshake can precede the first load event. Wait until
  // the initial document and queue are settled before consuming the marker.
  if (document.readyState !== "complete" || busy || pointerPressed || loading) return false;
  return !overlays.hasLayer() && !hasUnsavedInput();
}

function hasUnsavedInput(): boolean {
  return inputAtRisk({
    drawer: drawer.hasUnsavedInput(),
    chat: conversations.hasUnsent(),
    clarify: hasUnsavedClarify(),
    pending: undoQ.activeCount() > 0 || deferredRejections.length > 0,
    saving: mediaWorkPending(),
    cards: uiByCard,
    changedSelection(id, ui) {
      // An automatically highlighted first choice is not user input.
      const card = state.byId(id);
      return !!card && ui.selected.some((pick, step) =>
        !!pick && !samePick(pick, listStepOptions(card, step)[0]?.pick));
    },
  });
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
window.addEventListener("load", () => window.setTimeout(() => assetGuard.check(), 0), { once:true });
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
  showMessage(t(n === 0 ? "multi.guideEmpty" : "multi.guideRightOnly"), "ok", 1600);
}
function edgesOf(card: Card | undefined): EdgeAvailability {
  const c = choicesOf(card);
  const vertical = axisLock !== "x";
  return { right: !!c?.right, left: !!c?.left, up: vertical && !!c?.up, down: vertical && !!c?.down };
}

const dragUi = new DragUi({ fs, fx, handoff, choicesOf, stepOf: (card) => uiOf(card).step, multiCountOf });
const stopInlineAudio = (except?: HTMLMediaElement | null): void => stopInlineAudioIn(cardEl, except);

function openViewer(card: Card, startIndex = 0, opts?: FullscreenOpenOptions): void {
  cancelActiveHold();
  countdown.stop();
  stopInlineAudio();
  fsTracker.resetZoom();
  fs.onAfterClose = undefined;
  $("fsComment").hidden = false;
  setSheetAvatar($("fsHudTop"), card.source === "live" ? card.botName : null);
  fs.open(card, startIndex, opts);
}

function openChatMedia(agent: string, assets: MediaAsset[], startIndex: number, onClosed: () => void): void {
  cancelActiveHold();
  countdown.stop();
  stopInlineAudio();
  fsTracker.resetZoom();
  $("fsComment").hidden = true;
  setSheetAvatar($("fsHudTop"), agent);
  const chatCard: Card = {
    id: `chat-attach:${agent}`,
    source: "live",
    botName: agent,
    itemNumber: 0,
    title: agent,
    gist: "",
    body: "",
    doneMeans: "",
    mode: "fixed",
    question: "",
    choices: { right: null, left: null, up: null, down: null },
    media: assets,
    links: [],
    status: "open",
    kind: "review",
    layers: { plain: false, decide: agent, terms: [], original: "" },
    questions: [],
    risk: { irreversible: false, suspected: false },
  };
  fs.onAfterClose = () => {
    fs.onAfterClose = undefined;
    $("fsComment").hidden = false;
    onClosed();
  };
  fs.open(chatCard, startIndex);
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

/**
 * Re-reads the snoozes into the deck. Every path goes through here, so a snooze that runs out while
 * another card is snoozed or restored is never dropped without its notice. Returns the cards that came
 * back before their deadline (deadlineReturns).
 */
function applySnoozes(): Card[] {
  const before = state.snoozedIds;
  const after = snoozeStore.activeIds();
  state.setSnoozedIds(after);
  scheduleSnoozeExpiry();
  return loaded ? deadlineReturns(before, after, state.cards) : [];
}

function syncSnoozedState(): void {
  const expired = snoozeStore.pruneExpired();
  const returned = applySnoozes();
  if (!loaded) return;
  if ((expired.length > 0 || returned.length > 0) && !busy) render();
  noticeReturnedCards(returned);
}

/** "h:mm" in local time, as the snooze notices write it. */
function clockTime(ms: number): string {
  const at = new Date(ms);
  return `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
}

let returnNoticeTimer = 0;
/** Cards back from 後で that the owner has not been told about yet (kept across calls until shown). */
let pendingReturns: Card[] = [];
/** The cards the "戻りました" notice on screen is about, and its text (to know it is still the one shown). */
let shownReturns: Card[] = [];
let shownReturnText = "";

/** Still waiting in the queue as the same ask, with its deadline ahead. */
function stillReturned(c: Card, now = Date.now()): boolean {
  const queued = state.byId(c.id);
  return !!queued && queued.eventId === c.eventId && typeof c.expiresAt === "number" && c.expiresAt > now;
}

/** Union by card and ask, soonest deadline first. */
function mergeReturns(...lists: ReadonlyArray<readonly Card[]>): Card[] {
  const seen = new Map<string, Card>();
  for (const list of lists) for (const c of list) seen.set(`${c.id}|${c.eventId ?? ""}`, c);
  return [...seen.values()].sort((a, b) => (a.expiresAt as number) - (b.expiresAt as number));
}

/** True while the notice on screen is the "戻りました" notice this module showed. */
function returnNoticeOnScreen(): boolean {
  const msg = $("arenaMsg");
  return !msg.hidden && shownReturnText !== "" && msg.textContent === shownReturnText;
}

/**
 * A card that "後で" brought back before its deadline may land behind the card on screen. Say so, and
 * offer to show it, without replacing the card in use (EVAL_421_U2_R3 P2-2). Cards not told about yet
 * are kept and added to every later call, so a refresh while the notice waits never drops one, and a
 * second card coming back while the first notice is up joins it ("ほか 1 件") instead of replacing it
 * (R4 P2-1). Waits while a card is flying out or an error notice is up.
 */
function noticeReturnedCards(returned: readonly Card[]): void {
  if (returnNoticeTimer) {
    window.clearTimeout(returnNoticeTimer);
    returnNoticeTimer = 0;
  }
  const now = Date.now();
  const showing = returnNoticeOnScreen() ? shownReturns : [];
  pendingReturns = mergeReturns(pendingReturns, returned).filter((c) => stillReturned(c, now));
  if (pendingReturns.length === 0) return;
  const msg = $("arenaMsg");
  if (busy || (!msg.hidden && msg.dataset.tone === "error")) {
    returnNoticeTimer = window.setTimeout(() => {
      returnNoticeTimer = 0;
      noticeReturnedCards([]);
    }, 1000);
    return;
  }
  const live = mergeReturns(showing, pendingReturns).filter((c) => stillReturned(c, now));
  pendingReturns = [];
  fx.tone("undo");
  fx.vibrate(8);
  showReturnNotice(live, now);
}

/** Shows (or re-shows, with fewer cards) the "戻りました" notice for these cards; clears it when none are left. */
function showReturnNotice(live: readonly Card[], now = Date.now()): void {
  if (live.length === 0) {
    if (returnNoticeOnScreen()) showMessage(null);
    shownReturns = [];
    shownReturnText = "";
    return;
  }
  const first = live[0]!;
  const deadline = first.expiresAt as number;
  const chars = [...first.title.trim()];
  const title = chars.length > 24 ? `${chars.slice(0, 23).join("")}…` : chars.join("");
  const vars = { bot: resolveAgentDisplayName(first.botName), n: first.itemNumber, title, time: clockTime(deadline), more: live.length - 1 };
  const text = live.length > 1 ? t("snooze.backMany", vars) : t("snooze.back", vars);
  const onScreen = state.current()?.id === first.id;
  shownReturns = [...live];
  showMessage(text, "ok", Math.max(4000, deadline - now), onScreen ? undefined : {
    label: t("snooze.backShow"),
    run: () => {
      shownReturns = [];
      shownReturnText = "";
      if (!state.focusAsk(first.id, first.eventId)) {
        showMessage(t("snooze.backGone"), "ok", 2800);
        return;
      }
      cancelActiveHold();
      stopInlineAudio();
      fx.lockTick();
      render();
    },
  });
  shownReturnText = $("arenaMsg").textContent ?? "";
}

/**
 * After every render: a "戻りました" notice only names cards still waiting (R4 P2-2). A card withdrawn
 * by its agent, answered, or past its deadline drops out of it; the notice goes when none are left.
 */
function syncReturnNotice(): void {
  if (shownReturns.length === 0) return;
  if (!returnNoticeOnScreen()) {
    shownReturns = [];
    shownReturnText = "";
    return;
  }
  const live = shownReturns.filter((c) => stillReturned(c));
  if (live.length === shownReturns.length) return;
  showReturnNotice(live);
}

/** Returns false when the card stays. */
function snoozeCurrentCard(card: Card): boolean {
  if (busy) return false;
  cancelActiveHold();
  stopInlineAudio();
  // A card with a deadline default comes back a minute before its deadline when that is sooner than 30 minutes.
  const now = Date.now();
  const ms = snoozeDurationFor(card, now);
  if (ms <= 0) {
    showMessage(t("snooze.tooClose"), "info", 2800);
    return false;
  }
  const until = snoozeStore.snooze(snoozeKey(card), now, ms);
  const returned = applySnoozes();
  fx.shelve();
  fx.vibrate(8);
  const time = clockTime(until);
  showMessage(ms < SNOOZE_DURATION_MS ? t("snooze.hiddenUntilDeadline", { time }) : t("snooze.hidden"), "ok", 2800);
  render();
  noticeReturnedCards(returned);
  return true;
}

function restoreAllSnoozed(): void {
  const restored = snoozeStore.restoreAll();
  state.setSnoozedIds(new Set());
  scheduleSnoozeExpiry();
  if (restored.length > 0) {
    fx.tone("undo");
    fx.vibrate(6);
    showMessage(t("snooze.restored"), "ok", 2600);
  }
  render();
}

async function refreshSummary(force = false): Promise<void> {
  if (summaryInFlight) { if (force) refreshAfterSummary = true; return; }
  if (!force && Date.now() - lastSummaryFetchAt < 1500) return;
  summaryInFlight = true;
  try {
    const res = await fetchSummary(summaryMode);
    latestCodex = res.latestCodex;
    activeWork = Array.isArray(res.activeWork) ? res.activeWork : [];
    lastSummaryFetchAt = Date.now();
    if (!busy && !state.current() && loaded) renderQueueZero();
  } catch {
    /* keep Queue Zero calm if summary polling fails */
  } finally {
    summaryInFlight = false;
    window.clearTimeout(receiptPoll);
    if (refreshAfterSummary) {
      refreshAfterSummary = false;
      if (!state.current() && loaded) void refreshSummary(true);
    }
    // The event stream is only an optimization. A sleeping phone may have missed a transition.
    const r = latestCodex?.receipt;
    if (r && !r.completedAt && !r.issue && !state.current()) {
      receiptPoll = window.setTimeout(() => {
        if (document.visibilityState !== "hidden") {
          void refreshSummary(true);
          void updateHistoryReceipts();
        }
      }, 4000);
    }
  }
}

/** Answered cards a queue list that left before the send was confirmed must not bring back (#442). */
const sentGuard = new SentGuard();
const tabId = newRequestId();
const unsentJournal = new UnsentJournal({
  tabId,
  onStorageError: () => showMessage(t("recovery.storageUnavailable"), "info", 5000),
});
let firstReconcileDone = false;

const undoQ = new UndoQueue<Pending>({
  deliver: async (p, id) => {
    try {
      fx.sending(p.body.requestId);
      if (p.body.requestId) unsentJournal.markPhase(p.body.requestId, "sending");
      const res = await postAction(p.path, p.body);
      // The entry stops counting as pending when this returns: guard the card before that happens.
      sentGuard.answered(p.entry.card);
      if (p.body.requestId) unsentJournal.remove(p.body.requestId);
      unsentJournal.removeForTarget(p.entry.card.id, p.entry.card.eventId, askIdOf(p.entry.card.id));
      recoveryUi.syncFromStorage();
      fx.settled(p.body.requestId, res.sent === true || res.sandbox === true ? "sent" : "failed");
      releaseClarify(p.clarifyDraft);
      dropClarifyRound(p.target);
      if (p.kind === "clarify") void loadLexicon();
      if (res && !res.sandbox && res.sent && !p.entry.card.practice) {
        const message = res.actionOutcome ? actionReceipt(res.actionOutcome) : res.awaitingReceipt
          ? t("receipt.saved")
          : res.handling === "record_only"
            ? t(res.onSelect === "done" ? "send.recordedDone" : "send.recordedOnly", { bot: p.body.botName, n: p.body.itemNumber })
            : p.kind === "clarify" && discussOnly(p.body as ClarifyPayload)
              ? t("send.okTalk", { bot: p.body.botName, n: p.body.itemNumber })
              : res.message ?? t("send.ok", { bot: p.body.botName, n: p.body.itemNumber });
        showMessage(message, "ok", res.awaitingReceipt ? 1600 : 3500, undefined, { receipt: true, handoff: !!res.actionOutcome && res.actionOutcome.status !== "executed" });
      }
    } catch (e) {
      const verifying = e instanceof AmbiguousSendError && e.kind !== "send_unknown" && !!p.body.requestId;
      fx.settled(p.body.requestId, verifying ? "verifying" : "failed");
      if (isTargetRejection(e)) {
        // The server refused because the snapshotted card left the queue (or its ask changed): nothing
        // was sent anywhere. Do not resurrect the card; give the owner their words back on that target.
        sentGuard.answered(p.entry.card);
        if (p.body.requestId) unsentJournal.remove(p.body.requestId);
        handleTargetRejection(p, e);
        throw e;
      }
      if (e instanceof AmbiguousSendError) {
        if (e.kind === "send_unknown") {
          p.entry.deliveryIssue = "unknown";
          // Kept out until a fresh read: a list from before the send must not flash it back (#442).
          sentGuard.answered(p.entry.card);
          releaseClarify(p.clarifyDraft);
          if (p.body.requestId) unsentJournal.markPhase(p.body.requestId, "verifying");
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
      if (p.body.requestId) unsentJournal.remove(p.body.requestId);
      putBack(p);
      if (e instanceof ApiError && ["unknown_attachment", "bad_attachments"].includes(e.code ?? "") && p.draft) {
        const ui = uiOf(p.entry.card);
        ui.draftNote = p.draft.text;
        ui.draftChips = p.draft.chips.slice();
        drawer.restoreRejected(p.target, p.draft.attachments ?? []);
        showMessage(t("drawer.reselect"), "error");
      } else {
        showMessage(t("send.failed", { err: (e as Error).message }), "error");
      }
      render();
      throw e;
    }
  },
  onDelivered: () => {
    // A filter or a snooze can hide cards. Clear means the entire inbox is empty.
    if (!state.cards.length && !queueFailure && !state.errors.length &&
        !state.history.some((h) => h.deliveryIssue === "unknown") && document.visibilityState === "visible") celebrateClear(fx);
    if (!state.current() && loaded) void refreshSummary(true);
  },
  onChange: () => {
    updateToast(undoQ);
    navigation.drawPending();
    // Undo restores the card in the same task, after the queue changes.
    // Wait for that handoff so an undone reply never announces completion.
    queueMicrotask(() => {
      if (!busy && !state.current()) renderQueueZero();
      if (loaded) syncProgress();
      assetGuard.check();
    });
    // The toast reserves arena space while open (M7): re-fit the card to the new height.
    if (!busy && !cardEl.hidden) fitCard(cardEl);
    syncDockControls();
  },
});

/** Nothing was sent: the card returns to the deck, and a 分からん waits on it again. */
function putBack(p: Pending): void {
  // Before the card is back: after that, a newer round could no longer be told from this one.
  if (p.kind === "clarify") keepUndoneClarify(p.target, clarifyDraftOf(p), state.cards);
  state.restore(p.entry);
}

/** Outcome checks running for actions whose response was lost (poked when the page is visible / online). */
const verifiers = new Set<OutcomeVerifier>();

function startVerifying(p: Pending, id: number): void {
  if (p.body.requestId) unsentJournal.markPhase(p.body.requestId, "verifying");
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
  fx.settled(p.body.requestId, end.kind === "sent" ? "sent" : "failed");
  const who = { bot: p.body.botName, n: p.body.itemNumber };
  switch (end.kind) {
    case "sent":
      sentGuard.answered(p.entry.card);
      if (p.body.requestId) unsentJournal.remove(p.body.requestId);
      unsentJournal.removeForTarget(p.entry.card.id, p.entry.card.eventId, askIdOf(p.entry.card.id));
      recoveryUi.syncFromStorage();
      undoQ.settle(id, "sent");
      releaseClarify(p.clarifyDraft);
      dropClarifyRound(p.target);
      if (p.kind === "clarify") void loadLexicon();
      if (end.result?.actionOutcome) showMessage(actionReceipt(end.result.actionOutcome), "ok", 3500, undefined, { receipt: true, handoff: end.result.actionOutcome.status !== "executed" });
      else showMessage(t("send.confirmed", who), "ok", 3500);
      liveSync.schedule(0);
      return;
    case "rejected":
      if (p.body.requestId) unsentJournal.remove(p.body.requestId);
      undoQ.settle(id, "failed", end.error.message);
      if (isTargetRejection(end.error)) {
        sentGuard.answered(p.entry.card);
        handleTargetRejection(p, end.error);
        return;
      }
      putBack(p);
      showMessage(t("send.failed", { err: end.error.message }), "error");
      render();
      return;
    case "unknown_after_send":
    case "give_up_unreachable":
      // Possibly delivered: the card stays out; the next refresh shows it again if it is still waiting.
      p.entry.deliveryIssue = "unknown";
      sentGuard.answered(p.entry.card);
      if (p.body.requestId) unsentJournal.markPhase(p.body.requestId, "verifying");
      undoQ.settle(id, "failed", end.kind);
      releaseClarify(p.clarifyDraft);
      showMessage(t("send.unknown", who), "error");
      liveSync.schedule(0);
      return;
    case "failed":
    case "give_up_unknown":
      // Confirmed by the server: nothing was delivered.
      if (p.body.requestId) unsentJournal.remove(p.body.requestId);
      undoQ.settle(id, "failed", end.kind === "failed" ? end.message : "not received");
      putBack(p);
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
    (e.code === "stale_target" || e.code === "target_mismatch" || e.code === "unknown_card" || e.code === "already_resolved" || e.code === "already_sending" || isDeadlineRejection(e))
  );
}

/** 409 `expired_default` / `expired_stopped`: the card's deadline default settled it before the answer arrived. */
function isDeadlineRejection(e: unknown): e is ApiError {
  return e instanceof ApiError && e.status === 409 && (e.code === "expired_default" || e.code === "expired_stopped");
}

/**
 * The notice for an answer refused because the deadline default got there first: what the card did
 * instead (from the card the owner saw), that their answer did not arrive, and a way to tell the agent.
 */
function deadlineRejectionNotice(p: Pending, e: ApiError): void {
  const snap = p.target;
  const answer =
    p.kind === "decide"
      ? t("send.expiredAnswer", { label: p.answerText ?? "" })
      : p.kind === "comment"
        ? t("send.expiredComment")
        : t("send.expiredClarify");
  const labels = (p.entry.card.onTimeout?.labels ?? []).join(" / ");
  const text =
    e.code === "expired_default" && labels
      ? t("send.expiredDefault", { bot: snap.bot, n: snap.itemNumber, labels, answer })
      : t("send.expiredStopped", { bot: snap.bot, n: snap.itemNumber, answer });
  showMessage(text, "error", 0, {
    label: t("send.tellAgent", { bot: snap.bot }),
    run: () => {
      if (drawer.isOpen || fs.isOpen || sheetOpen()) return;
      cancelActiveHold();
      conversations.open(snap.bot);
    },
  });
}

/** A refused comment / 分からん waiting to be handed back once no drawer or sheet is open. */
type DeferredRejection =
  | { kind: "comment"; target: TargetSnapshot }
  | { kind: "clarify"; target: TargetSnapshot; draft: ClarifyDraft };

/** FIFO, one entry per card id (the latest refusal wins). */
const deferredRejections: DeferredRejection[] = [];

function enqueueRejection(r: DeferredRejection): void {
  const i = deferredRejections.findIndex((x) => x.target.cardId === r.target.cardId);
  const old = i >= 0 ? deferredRejections.splice(i, 1)[0] : undefined;
  if (old?.kind === "clarify") releaseClarify(old.draft);
  deferredRejections.push(r);
}

const sheetsIdle = (): boolean => !sheetOpen() && !railPinMenuOpen() && !drawer.isOpen && !navigation.isOpen();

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
    openClarifyRecovered(snap, state.byId(snap.cardId) ?? null, r.draft, status);
  }
}

const scheduleSurface = (): void =>
  queueMicrotask(() => {
    surfaceNextRejection();
    assetGuard.check();
  });

function handleTargetRejection(p: Pending, e?: unknown): void {
  // A deadline default that went ahead ("expired") and one that stopped the card ("stopped") read differently.
  p.entry.deliveryIssue = isDeadlineRejection(e) ? (e.code === "expired_stopped" ? "stopped" : "expired") : "changed";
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
    enqueueRejection({ kind: "clarify", target: snap, draft: clarifyDraftOf(p) });
  }
  const deferred = (p.kind === "comment" && !!p.draft) || p.kind === "clarify" || !!answerWords;
  if (isDeadlineRejection(e)) {
    // Say what really happened: the card's deadline default went ahead without this answer.
    deadlineRejectionNotice(p, e);
  } else if (deferred && !sheetsIdle()) {
    // Never disturb what the owner is typing right now; the refused draft surfaces once it closes.
    showMessage(t("send.staleDeferred", { bot: snap.bot, n: snap.itemNumber }), "error");
  } else {
    showMessage(t("send.staleRejected", { bot: snap.bot, n: snap.itemNumber }), "error");
  }
  render();
  scheduleSurface();
  // The rejection may have raced a second change while this id was still
  // in the pending set. Read a fresh snapshot after that set has settled.
  liveSync.schedule(350);
}

/** What the owner had filled in on a 分からん that is waiting or was refused. */
function clarifyDraftOf(p: Pending): ClarifyDraft {
  if (p.clarifyDraft) return p.clarifyDraft;
  const body = p.body as ClarifyPayload;
  return {
    note: body.note ?? "",
    reasons: body.reasons ?? [body.reason],
    visualStyle: body.visualStyle ?? "auto",
    words: (body.unknownTerms ?? []).slice(),
  };
}

/**
 * The free-comment answers of a refused decision, as one draft: the text alone for one comment,
 * `Q1/3: …` blocks when several questions were answered in the owner's words. "" when none.
 */
function commentAnswersDraft(body: DecisionPayload): string {
  const comments = (body.answers ?? []).filter(isCommentPick);
  const textOf = (c: AnswerPick & { comment: string }) =>
    c.comment.trim() ||
    (c.attachmentIds?.length
      ? t(c.attachmentIds.length === 1 ? "card.answerCommentAttachOnlyOne" : "card.answerCommentAttachOnly", { n: c.attachmentIds.length })
      : "");
  const nonEmpty = comments.filter((c) => textOf(c).length > 0);
  if (nonEmpty.length === 0) return "";
  if (nonEmpty.length === 1) return textOf(nonEmpty[0]!);
  const total = body.answers?.length ?? nonEmpty.length;
  return nonEmpty.map((c) => `${t("target.step", { step: c.q + 1, n: total })}: ${textOf(c)}`).join("\n\n");
}

const drawer = new VoiceDrawer(
  drawerElements(),
  (s) =>
    drawer.mode === "answer"
      ? submitAnswerComment(drawer.target, mergeNote(s.chips, s.text), s.attachmentIds, s.attachments)
      : submitComment(drawer.target, s.text, s.chips, s.attachments),
  () => {},
  (noteText) => {
    // The memo belongs to the snapshotted card, never to whatever card is in view now.
    const snap = drawer.target;
    const card = snap ? state.byId(snap.cardId) : undefined;
    if (!card) return;
    const had = !!uiOf(card).note.trim();
    uiOf(card).note = noteText.slice(0, NOTE_MAX).trim();
    render();
    if (uiOf(card).note) showMessage(t("note.saved"), "ok", 3000);
    else if (had) showMessage(t("note.cleared"), "ok", 3000);
  },
  () => fx.sheetOpen(),
);
drawer.onComposing = (active) => {
  const card = drawer.target && state.byId(drawer.target.cardId);
  if (!card) return;
  const ui = uiOf(card);
  if (!!ui.composingReply === active) return;
  ui.composingReply = active;
  if (state.current() === card && !busy) renderCard(card);
};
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
  slot.attachments = ui.answerAttachments?.[step]?.length ? ui.answerAttachments[step]!.map((a) => ({ ...a })) : undefined;
  drawer.open(withQuestion(snapshotOf(card), card, step), slot, { answer: { final: completesAllWith(card, ui, step) }, staleSink: ui });
  setSheetAvatar(document.querySelector("#drawer > .dr-head"), card.botName);
}

/**
 * Saves the drawer's words (and/or attachments) as the answer to its snapshotted question, then moves
 * to the next open question, or sends every answer as one message (8 s undo) when this was the last one.
 * Returns false (drawer stays open, words intact, Send blocked with the notice) when the target went stale.
 */
function submitAnswerComment(
  target: TargetSnapshot | null,
  text: string,
  attachmentIds: string[] = [],
  attachments: ChatAttachment[] = [],
): boolean {
  const q = target?.question;
  const trimmed = text.trim();
  if (!target || !q || (!trimmed && attachmentIds.length === 0)) return false;
  const status = statusOf(target);
  if (status !== "live") {
    drawer.setTargetStatus(status);
    fx.wallThud();
    return false;
  }
  const card = state.byId(target.cardId);
  if (!card || busy || card.questions.length !== q.total) return false;
  const ui = uiOf(card);
  const pick: AnswerPick = {
    q: q.index,
    comment: trimmed,
    ...(attachmentIds.length > 0 ? { attachmentIds: [...attachmentIds] } : {}),
  };
  ui.armedMore = null;
  ui.picks[q.index] = pick;
  ui.picks.length = card.questions.length;
  ui.selected[q.index] = pick;
  ui.answerAttachments ??= [];
  ui.answerAttachments[q.index] = attachments.length > 0 ? attachments.map((a) => ({ ...a })) : undefined;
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
const questionGateUi = initQuestionGateUi(fx);
const notifyPrefsUi = initNotifyPrefsUi({
  state,
  fx,
  displayName: resolveAgentDisplayName,
  onChange: () => arrivals.onSettingsChanged(),
});
const agentTokensUi = initAgentTokensUi({
  state,
  fx,
  displayName: resolveAgentDisplayName,
  isDemo: () => serverDemoMode,
});
const railPrefsUi = initRailPrefsUi({
  state,
  fx,
  isDemo: () => summaryMode === "demo",
  getLastAtByAgent: () => chatUnread?.getSummary().lastAtByAgent,
  onChange: () => {
    if (loaded) render();
  },
  onSaveError: (message) => {
    if (document.getElementById("settingsBackdrop")?.hidden !== false) {
      showMessage(message, "error", 4500);
    }
  },
});
const settingsBackdrop = initSettingsSheet({
  fx,
  lexCount: () => lexiconEntries().length || (state.current()?.layers.terms.length ?? 0),
  openLexicon,
  onDemoModeChange: (mode) => {
    if (mode !== null) summaryMode = mode ? "demo" : "live";
    agentTokensUi.render();
  },
  onLiveSettingsOpen: agentTokensUi.opened,
  onSettingsOpen: () => {
    updateSettingsOpened();
    railPrefsUi.render();
    notifyPrefsUi.render();
    agentTokensUi.render();
    void railPrefsUi.syncFromServer();
    void notifyPrefsUi.syncFromServer();
    void questionGateUi.sync();
  },
  onSettingsSync: () => {
    railPrefsUi.render();
    notifyPrefsUi.render();
    agentTokensUi.render();
  },
  onSettingsClose: () => {
    agentTokensUi.clearSecret();
  },
});
initHistorySheet({
  openMedia: openChatMedia,
  getFilterBot: () => state.filterBot,
});
initThemeEditor(fx);
let recentChat: RecentChatRecord | null = (() => {
  try {
    return parseRecentChatRecord(localStorage.getItem(DOCK_CHAT_RECENT_STORAGE_KEY));
  } catch {
    return null;
  }
})();

function recordRecentChat(agent: string): void {
  const trimmed = agent.trim();
  if (!trimmed) return;
  recentChat = { agent: trimmed, at: Date.now() };
  try {
    localStorage.setItem(DOCK_CHAT_RECENT_STORAGE_KEY, serializeRecentChatRecord(recentChat));
  } catch {
    /* private browsing / storage quota */
  }
  syncDockControls();
}

const conversations = initAgentDialog({
  state, demo: () => summaryMode === "demo",
  filter(name) {
    cancelActiveHold();
    if (state.filterBot !== name) state.setFilter(name);
    if (navigation.isOpen()) navigation.close();
    render();
  },
  sound: () => fx.sheetOpen(),
  haptic: () => fx.vibrate(8),
  openMedia: openChatMedia,
  openHistoryDetail: (record, onClosed) => void openAgentHistoryDetail(record, onClosed),
  getUnread: () => chatUnread.getSummary(),
  onViewedChannel: (channelKey) => chatUnread.noteChannelViewed(channelKey),
  onHistorySync: () => void chatUnread.refresh({ sync: false }),
  onMarkChannelRead: (channelKey, readAt) => void chatUnread.markChannelRead(channelKey, readAt),
  onChatActivity: recordRecentChat,
  onChannelsChanged: () => { void load({ background: true }); },
  getOrderedAgents: () => getDisplayedRailAgents(state, chatUnread.getSummary()),
  initialChannelForAgent: (agent) => latestUnreadChannelForAgent(chatUnread.getSummary(), agent),
});
const applyBotFilter = (bot: string | null) => {
  state.setFilter(bot);
  if (navigation.isOpen()) navigation.close();
  render();
};
const openAgentFromRail = (agent: string) => {
  if (busy || pointerPressed || drawer.isOpen || fs.isOpen || sheetOpen()) return;
  cancelActiveHold();
  conversations.open(agent, undefined, latestUnreadChannelForAgent(chatUnread.getSummary(), agent));
};
/** Web Push key from /api/health: null when the server has Web Push off, undefined until health answers. */
let webPushKey: string | null | undefined;
// Only a visible tab that has its queue (and so plays the arrival sound) holds the others back.
const visibleTab = trackVisibleTab(document, navigator.locks, () => loaded && !queueFailure);
/** A hidden page that cannot notify or badge puts live updates off until it is looked at again (#568). */
const hiddenRest = createHiddenRest({
  hidden: () => document.visibilityState === "hidden",
  nothingToShow: () => nothingToShowHidden({
    permission: typeof Notification === "undefined" ? "unsupported" : Notification.permission,
    appBadge: "setAppBadge" in navigator,
  }),
});
const cardFirstSeenAt = new Map<string, number>();
const renotifiedCards = new Set<string>();
const isClientCardUrgent = (c: Card, now: number): boolean =>
  c.priority === "high" ||
  c.risk?.irreversible === true ||
  (typeof c.expiresAt === "number" && Number.isFinite(c.expiresAt) && c.expiresAt - now <= NOTIFY_URGENT_WINDOW_MS);

document.documentElement.toggleAttribute("data-android-app", isAndroidApp());
const androidSeen = createAndroidSeenReporter();
const arrivals = createArrivalAnnouncer({
  playSound: () => {
    fx.tone("tick");
    document.dispatchEvent(new Event("swipedeck:arrival-sound"));
  },
  visible: () => document.visibilityState === "visible",
  otherTabVisible: visibleTab,
  enabled: () => pageNotificationsEnabled(),
  permission: () => (typeof Notification === "undefined" ? "unsupported" : Notification.permission),
  registration: async () => ("serviceWorker" in navigator ? activeRegistration(navigator.serviceWorker) : undefined),
  serverKey: () => webPushKey,
  pushDelivering: webPushDelivering,
  showPreview: () => notifyPrefsUi.current().showPreview,
  settings: () => notifyPrefsUi.current(),
  isCardPending: (id) => state.byId(id) !== undefined,
  locale: getLocale,
  totalPending: () => state.cards.filter((c) => c.priority !== "low" && !isAgentMuted(c.botName, notifyPrefsUi.current().mutedAgents)).length,
  oldestWaitingSec: () => computeClientOldestWaitingSec(state.cards, notifyPrefsUi.current().mutedAgents, cardFirstSeenAt, Date.now()),
  t,
  displayName: resolveAgentDisplayName,
  now: () => performance.now(),
});
void notifyPrefsUi.syncFromServer();
/**
 * Closes notifications about questions answered or replies read elsewhere (SPEC §7 #10). Each kind
 * is judged only after two complete lists in a row agree (see createWaitingConfirmer).
 */
const waitingCards = createWaitingConfirmer();
const unreadChannels = createWaitingConfirmer();
let confirmTimer: number | undefined;
/**
 * `latest` is the newest list alone, `confirmed` what two lists in a row agree on. Confirmed ones are
 * closed; if the newest list alone would close more, one more read is asked for a server poll later,
 * so a notification about something truly answered does not wait for the next unrelated event.
 */
function closeResolved(latest: ResolvedScope, confirmed: ResolvedScope | null): void {
  if (summaryMode === "demo" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.getRegistration("/")
    .then(async (registration) => {
      const closed = confirmed ? await closeResolvedNotifications(registration, confirmed) : 0;
      if ((await resolvedNotifications(registration, latest)).length > 0 && confirmTimer === undefined) {
        confirmTimer = window.setTimeout(() => {
          confirmTimer = undefined;
          liveSync.schedule(0);
        }, NOTIFY_CONFIRM_DELAY_MS);
      }
      return closed;
    })
    .catch(() => {});
}
const chatArrivals = createChatArrivalTracker();
const chatUnread = createChatUnreadController({
  isDemo: () => summaryMode === "demo",
  onChange: (unreadSummary, asOf, fetched) => {
    if (summaryMode === "demo") unreadChannels.reset();
    else {
      androidSeen.replies(unreadSummary);
      const ids = new Set(Object.keys(unreadSummary.byChannel).filter((k) => unreadSummary.byChannel[k]!.unreadCount > 0));
      const confirmed = unreadChannels.observe({ ids, asOf });
      closeResolved({ unreadChannels: ids, asOf }, confirmed && { unreadChannels: confirmed.ids, asOf: confirmed.asOf });
    }
    const muted = notifyPrefsUi.current().mutedAgents;
    const arrived = chatArrivals.observe(unreadSummary);
    const cameWhileHidden = fetched && hiddenRest.catchesUp("chats", asOf);
    if (!cameWhileHidden) void arrivals.announce(withoutViewedChannel(
      arrived.filter((item) => !isAgentMuted(item.agent, muted)),
      document.visibilityState === "visible",
      conversations.viewingChannel(),
    ));
    renderLedBar(state, applyBotFilter, openAgentFromRail, unreadSummary, railPrefsUi);
    if (!settingsBackdrop.hidden) railPrefsUi.render();
    conversations.syncUnread();
    syncDockControls();
  },
});
const navigation = initNavigator({
  state,
  pending: undoQ,
  blocked: () => busy || sheetOpen() || railPinMenuOpen() || drawer.isOpen || fs.isOpen,
  history: () => void openHistory(),
  undo: undoEntry,
  pick: (card, restore) => {
    if (busy || sheetOpen() || railPinMenuOpen() || drawer.isOpen || fs.isOpen) return false;
    const latest = state.byId(card.id);
    if (!latest || latest.eventId !== card.eventId) {
      notifyAskUpdated();
      return false;
    }
    if (restore) {
      snoozeStore.restore(card);
    }
    // The card picked here is the one the owner brought back; only others that ran out are announced.
    const returned = applySnoozes().filter((c) => c.id !== card.id);
    if (!state.focusAsk(card.id, card.eventId)) return false;
    cancelActiveHold();
    fx.lockTick();
    render();
    noticeReturnedCards(returned);
    return true;
  },
});
function activeRequestIds(): Set<string> {
  const ids = new Set<string>();
  for (const e of undoQ.all()) {
    if (e.state === "pending" || e.state === "sending" || e.state === "verifying") {
      if (e.payload.body.requestId) ids.add(e.payload.body.requestId);
    }
  }
  return ids;
}
const peerTabMonitor = createPeerTabMonitor({
  tabId,
  getActiveRequestIds: () => [...activeRequestIds()],
});
const recoveryUi = initRecoveryUi({
  journal: unsentJournal,
  peerMonitor: peerTabMonitor,
  getOwnActiveRequestIds: activeRequestIds,
  getQueueSnapshot: () => ({
    ok: !queueFailure,
    cards: state.cards,
    errors: state.errors,
    demoMode: summaryMode === "demo",
  }),
  fetchOutcome: (requestId) => fetchOutcome(requestId),
  fetchHistory: () => fetchHistory(100),
  reloadQueue: () => load(),
  openCard: (cardId, liveEventId) => {
    const targetCard = state.byId(cardId);
    if (!targetCard) return false;
    if (state.snoozedIds.has(targetCard.id)) {
      snoozeStore.restore(targetCard);
      applySnoozes();
    }
    if (state.filterBot && state.filterBot !== targetCard.botName) applyBotFilter(null);
    if (!state.focusAsk(targetCard.id, liveEventId ?? targetCard.eventId)) return false;
    cancelActiveHold();
    fx.lockTick();
    render();
    $("card").focus({ preventScroll: true });
    return true;
  },
  openHistory: (bot) => void openHistory(bot ? { bot } : undefined),
  showBanner: (text, tone, autoClearMs, action) => showMessage(text, tone, autoClearMs, action),
  dismissBanner: () => {
    dismissArenaMsg();
  },
  blocked: () => busy || sheetOpen() || railPinMenuOpen() || drawer.isOpen || fs.isOpen,
});
bindGuide(fx, () => busy || pointerPressed || sheetOpen() || railPinMenuOpen() || navigation.isOpen() || drawer.isOpen || fs.isOpen);
for (const trigger of ["showDesign", "openQueue", "pendingMore", "undoLabel", "headerRecoveryPill", "settingsGuide", "emptyGuide", "sampleTag", "keyGuide"]) {
  $(trigger).addEventListener("click", cancelActiveHold, { capture: true });
}
bindDesignMenu(() => {
  cancelActiveHold();
  navigation.mount();
  if (loaded) { render(); if (!cardEl.hidden) enterCard(cardEl); }
});
for (const id of ["designMenu", "queueDialog", "pendingDialog", "recoveryDialog", "themeEditor", "guideDialog", "agentDialog"]) {
  $(id).addEventListener("close", () => {
    surfaceNextRejection();
    assetGuard.check();
  });
}
/** Use the exact same validated row as the deck. Reject a stale source even
 * when an event has been replaced on a card whose id stayed constant. */
const sourceSelection = {
  ui: uiOf,
  choose(source: Card, step: number, index: number, many: boolean): boolean {
    const card = state.current();
    if (!card || busy || card.id !== source.id || card.eventId !== source.eventId ||
        statusOf(snapshotOf(source)) !== "live" || confirmSettling()) return false;
    const ui = uiOf(card);
    if (ui.step !== step || many !== multiActive(card, ui, step)) return false;
    const operation = many ? "toggle-check" : "select-opt";
    const row = cardEl.querySelectorAll<HTMLButtonElement>('.opts [data-act="' + operation + '"]')[index];
    if (!row || row.disabled) return false;
    // Do not let a refreshed/reordered option inherit an earlier click.
    const before = many ? multiRowsOf(source, step)[index] : listStepOptions(source, step)[index]?.choice;
    const now = many ? multiRowsOf(card, step)[index] : listStepOptions(card, step)[index]?.choice;
    if (!before || !now || before.label !== now.label || before.replyIndex !== now.replyIndex) return false;
    cancelActiveHold();
    cardAction(row);
    if (!origBackdrop.hidden && !many) closeOriginal();
    const next = cardEl.querySelectorAll<HTMLElement>('.opts [data-act="' + operation + '"]')[index];
    next?.scrollIntoView({ block: "nearest" });
    return true;
  },
};
const origBackdrop = initOriginalSheet(sourceSelection);
const evidence = initEvidence(cardAction);
const reader = initReader({
  current: () => state.current(),
  blocked: () => busy || pointerPressed || sheetOpen() || railPinMenuOpen() || fs.isOpen || drawer.isOpen || navigation.isOpen(),
  navigate: navigateCard,
  original: openOriginal,
  selection: sourceSelection,
});
bindSheetPull();
const shortScreen = matchMedia("(max-height: 650px) and (max-width: 899px)");
const widePhone = matchMedia(LANDSCAPE_QUERY);
let refitFrame = 0;
for (const breakpoint of [shortScreen, widePhone]) breakpoint.addEventListener("change", () => {
  cancelAnimationFrame(refitFrame);
  refitFrame = requestAnimationFrame(() => {
    if (!loaded || busy || !state.current()) return;
    render();
  });
});
const holdBackdrop = initHoldSheet({ fx, noteOf: (card) => uiOf(card).note, deliver });
initLexiconSheet({
  onChange: (entries) => {
    const current = state.current();
    const before = JSON.stringify(current?.layers.terms);
    for (const c of state.cards) annotateTerms(c, entries);
    syncSettingsUi();
    // The lexicon request trails the queue. Never detach a pressed control
    // or restart the hold animation if the visible annotations didn't change.
    if (!busy && current && before !== JSON.stringify(current.layers.terms)) render();
  },
  onOp: () => fx.lockTick(),
});
initClarifySheet({
  current: () => state.current(),
  status: statusOf,
  isBusy: () => busy,
  stepOf: (card) => uiOf(card).step,
  knownWords: () => lexiconEntries().filter((e) => e.known).map((e) => e.word),
  closeViewer: () => {
    if (fs.isOpen) fs.close();
  },
  send: sendClarify,
});
initConfirm({ fx, current: () => state.current(), isBusy: () => busy || navigation.isOpen() || sheetOpen() || drawer.isOpen, uiOf, pickAnswer, onAskChanged: notifyAskUpdated, onMultiEmpty: () => multiGuide(state.current()) });
bindBanner();

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
let liteMode = !!window.swipedeckPrefs?.get().lite;
bindViewportSync({
  ledbar: $("ledbar"),
  cardEl,
  updateRailFade,
  fitCard,
  onPrefs: () => {
    const lite = !!window.swipedeckPrefs?.get().lite;
    if (lite !== liteMode) {
      liteMode = lite;
      handoff.clear();
      const card = state.current();
      if (card) uiOf(card).liteExpanded = false;
      if (!busy && card) renderCard(card);
    }
    syncSettingsUi();
    syncDockControls();
  },
});

function dockChatCandidates(): DockChatBotCandidate[] {
  const entries = state.allRailEntries();
  const visible = entries.filter((e) => e.visibleInRail);
  const hidden = entries.filter((e) => !e.visibleInRail);
  return [...visible, ...hidden].map((e) => ({
    id: e.bot.id,
    name: e.bot.name,
    origin: e.origin,
    paused: e.bot.paused,
    offline: e.offline,
  }));
}

function currentDockChatTarget(): DockChatTarget | null {
  return resolveDockChatTarget({
    currentCard: state.current() ?? null,
    unread: chatUnread.getSummary(),
    recentChat,
    bots: dockChatCandidates(),
  });
}

function syncDockControls(): void {
  const card = state.current();
  const unreadSummary = chatUnread.getSummary();
  const target = currentDockChatTarget();
  const unreadCount = hasDockChatUnread(unreadSummary) ? unreadSummary.totalUnread : 0;
  syncDock(
    {
      target,
      unreadCount,
      displayName: target ? resolveAgentDisplayName(target.agent) : undefined,
    },
    card ? uiOf(card).note : null,
  );
}

function renderCard(card: Card | undefined): void {
  countdown.stop();
  cancelActiveHold();
  stopInlineAudio();
  cardEl.style.transition = "none";
  cardEl.style.transform = "";
  delete cardEl.dataset.dragX;
  delete cardEl.dataset.dragY;
  cardEl.classList.remove("has-portrait");
  const hasStack = state.remaining() >= 2;
  if (!card) {
    arena.classList.remove("text-card");
    cardEl.hidden = true;
    handoff.clear();
    cardBack1.hidden = true;
    cardBack2.hidden = true;
    syncDockControls();
    return;
  }
  cardEl.hidden = false;
  cardBack1.hidden = !hasStack;
  cardBack2.hidden = state.remaining() < 3;
  cardEl.dataset.cardId = card.id;
  cardEl.dataset.mode = card.mode;
  cardEl.setAttribute("aria-label", t("card.tapDecisionAria", { bot: resolveAgentDisplayName(card.botName), n: card.itemNumber, title: card.title }));
  const key = [card.id, card.eventId ?? "", uiOf(card).step].join("|");
  const sameView = cardEl.dataset.renderKey === key;
  const focused = sameView && cardEl.contains(document.activeElement)
    ? (document.activeElement as HTMLElement).dataset.testid : undefined;
  const scrollTop = sameView ? cardEl.querySelector(".card-scroll")?.scrollTop : 0;
  disconnectHorizontalEdgeFades(cardEl);
  cardEl.replaceChildren();
  const position = state.filteredPosition();
  if (!handoff.take(cardEl, card, uiOf(card), position)) {
    renderCardContent(cardEl, card, uiOf(card), position);
  }
  countdown.start(card);
  const strip = cardEl.querySelector<HTMLElement>(".card-media-strip");
  if (strip) attachDragScroll(strip);
  arena.classList.toggle("text-card", card.media.length === 0);
  noteActiveAsk(card);
  const confirmBtn = cardEl.querySelector<HTMLButtonElement>("[data-hold-confirm='card']");
  if (confirmBtn) attachDirectConfirm(confirmBtn);
  syncDockControls();
  typesetCard(cardEl, () => fitCard(cardEl));
  fitCard(cardEl);
  if (sameView) {
    const scroller = cardEl.querySelector<HTMLElement>(".card-scroll");
    if (scroller) scroller.scrollTop = scrollTop ?? 0;
    if (focused) {
      const next = cardEl.querySelector<HTMLElement>('[data-testid="' + CSS.escape(focused) + '"]');
      next?.focus({ preventScroll: true });
      if (next && scroller?.contains(next)) next.scrollIntoView({ block: "nearest" });
    }
    return;
  }
  cardEl.dataset.renderKey = key;
  cardEl.classList.remove("enter");
  void cardEl.offsetWidth;
  cardEl.classList.add("enter");
  enterCard(cardEl);
}

function renderQueueZero(): void {
  const visible = !state.current() && loaded;
  renderQueueZeroView(qzEl, state, {
    loaded, disconnected: !!queueFailure, demo: summaryMode === "demo", hasInbox, awaitingBot,
    working: activeWork.length, entries: undoQ.all(),
  }, activeWork, queueFailure);
  showLatestReceipt(qzEl, visible ? latestCodex : undefined, state.filterBot);
  if (visible && !wasQueueZeroVisible) {
    qzEl.scrollTop = 0;
    void refreshSummary(true);
  }
  wasQueueZeroVisible = visible;
}

function syncProgress(): void {
  const done = selectedCount(state);
  const left = state.cards.length;
  showProgress(done, left, t("motion.progress", { done, total: done + left }));
}

function render(keepActiveCard = false): void {
  if (!keepActiveCard) cancelActiveHold();
  app.dataset.mode = "live";
  $("qCount").textContent = String(state.remaining());
  const sample = $("sampleTag");
  sample.hidden = summaryMode !== "demo";
  $("ledbar").toggleAttribute("data-demo", !sample.hidden);
  sample.title = t("nav.demo");
  sample.setAttribute("aria-label", sample.title + " · " + t("queue.guide"));
  navigation.draw(lastRenderedCardId !== (state.current()?.id ?? null));
  syncProgress();
  syncSettingsUi();
  renderLedBar(state, applyBotFilter, openAgentFromRail, chatUnread.getSummary(), railPrefsUi);
  conversations.syncCount();
  renderSnoozePills(state.snoozedCount());
  const card = state.current();
  const cardId = card?.id ?? null;
  // Outside a press, a change of viewed card drops any leftover gesture card (mid-press it is kept, so
  // a drag that started on another card still snaps back instead of committing).
  if (cardId !== lastRenderedCardId && !pointerPressed) gesture = null;
  if (lastRenderedCardId && lastRenderedCardId !== cardId) {
    const previous = uiByCard.get(lastRenderedCardId);
    if (previous) previous.liteExpanded = false;
  }
  lastRenderedCardId = cardId;
  dragUi.renderPills(card);
  if (!busy) {
    if (!keepActiveCard) renderCard(card);
    evidence.sync(card);
    reader.sync(card);
    renderQueueZero();
  }
  syncDockControls();
  updateAppBadge(state.unsnoozed().length);
  syncReturnNotice();
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------
function commit(dir: Direction, inFs: boolean, source: "pointer" | "keyboard" = "pointer"): void {
  const card = state.current();
  if (!card || busy || navigation.isOpen() || sheetOpen() || drawer.isOpen) return;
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
    if (!isCommentPick(pick) && ui.answerAttachments) ui.answerAttachments[ui.step] = undefined;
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
  const hold = answerHoldState(card, picks, uiOf(card).note);
  if (hold.required && (!alreadyHeld || hold.earlier)) {
    dragUi.snapBack(inFs, false);
    if (inFs) fs.close();
    openHold(card, picks, flyDir);
    return;
  }
  deliver(card, picks, flyDir, inFs, hold.required && alreadyHeld);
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
    : stampForChoice(lastChoice, picks.map((p) => choiceForPick(card, p)));
  const multi = picks.length > 1 ? t("main.multiQuestion", { n: picks.length }) : null;
  const source = inFs ? $("fsFrame") : cardEl;
  fx.decision(dir, s.text, { combo: state.combo, ...(multi ?? s.sub ? { sub: (multi ?? s.sub)! } : {}) });
  const payload: DecisionPayload = { ...payloadTarget(snap), mode: "live", confirmLive: true, requestId: newRequestId() };
  if (picks.length === 1 && picks[0]!.q === 0 && picks[0]!.dir) payload.direction = picks[0]!.dir;
  else payload.answers = picks;
  if (held) payload.confirmIrreversible = true;
  const oneApproval = !multiSet && picks.length === 1 && (lastChoice.kind === "go" ||
    (lastChoice.kind === "reply" && /^(承認|承認する|Approve)$/i.test(lastChoice.label.trim())));
  fx.say("card", { decision: { id: payload.requestId!, approval: oneApproval } });
  if (ui.note.trim()) payload.note = ui.note.trim();
  const what = multi ?? (s.sub ? `「${s.sub}」` : "");
  // Reserve the outgoing card's current dimensions before the undo bar
  // reflows the arena. The next card gets the new height at handoff.
  if (!inFs) { dragUi.pinExit(source); commitMotion(source); }
  entry.pendingId = undoQ.schedule({
    kind: "decide",
    path: "/api/decide",
    body: payload,
    entry,
    target: snap,
    answerText: multiSet ? multiSet.map((o) => o.label).join(" / ") : (multi ?? lastChoice.label),
    label: `${s.text.replace(/!+$/, "")}${what ? ` ${what}` : ""}${payload.note ? ` ${t("main.noteTag")}` : ""} ${t("main.toArrow")} ${card.botName} #${card.itemNumber}`,
  }, { delayMs: deadlineUndoWindow(card) });
  {
    const scheduled = undoQ.get(entry.pendingId);
    if (scheduled && payload.requestId) {
      const hadFreeText =
        Boolean(payload.note?.trim()) ||
        Boolean(
          payload.answers?.some(
            (a) =>
              (typeof a.comment === "string" && a.comment.trim().length > 0) ||
              (Array.isArray(a.attachmentIds) && a.attachmentIds.length > 0),
          ),
        );
      const summaryLabel = multiSet
        ? multiSet.map((o) => o.label).join(" / ")
        : picks.length > 1
          ? t("main.multiQuestion", { n: picks.length })
          : isCommentPick(lastPick)
            ? ""
            : lastChoice.label;
      unsentJournal.recordPending({
        requestId: payload.requestId,
        card,
        kind: "decide",
        summaryLabel,
        createdAt: scheduled.createdAt,
        deadline: scheduled.deadline,
        hadFreeText,
        demoMode: summaryMode === "demo",
      });
    }
  }
  render();
  dragUi.flyOut(source, dir, inFs, () => {
    if (inFs) {
      fs.close();
      fs.setStage(0, 0, 0, false);
    }
    busy = false;
    render();
  }, () => {
    const next = state.current();
    if (next) handoff.prepare(cardEl, next, uiOf(next), state.filteredPosition());
  });
}

/**
 * Sends the drawer's comment to its snapshotted target only. Returns false (drawer stays open, draft
 * intact, inline notice shown) when that card left the queue or now carries a different ask.
 */
function submitComment(target: TargetSnapshot | null, text: string, chips: string[], attachments: ChatAttachment[] = []): boolean {
  const attachmentIds = attachments.map((item) => item.id);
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
  const stampSub = chips[0] ?? (text.slice(0, 24) || (attachmentIds.length ? t("chat.attachList") : ""));
  fx.stamp(t("main.commentSent"), "var(--ink-primary)", stampSub);
  fx.tone("slam");
  fx.tone("combo", state.combo);
  fx.vibrate(24);
  fx.say("note");
  const body: CommentPayload = {
    ...payloadTarget(target),
    text,
    chips,
    ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    mode: "live",
    confirmLive: true,
    requestId: newRequestId(),
  };
  const questionContext = questionContextOf(target);
  if (questionContext) body.questionContext = questionContext;
  entry.pendingId = undoQ.schedule({
    kind: "comment",
    path: "/api/comment",
    body,
    entry,
    target,
    draft: { text, chips, attachments },
    label: t("main.commentPending", { bot: target.bot, n: target.itemNumber }),
  }, { delayMs: deadlineUndoWindow(entry.card) });
  {
    const scheduled = undoQ.get(entry.pendingId);
    if (scheduled && body.requestId) {
      unsentJournal.recordPending({
        requestId: body.requestId,
        card: entry.card,
        kind: "comment",
        summaryLabel: "",
        createdAt: scheduled.createdAt,
        deadline: scheduled.deadline,
        hadFreeText: Boolean(text.trim() || chips.length > 0 || attachmentIds.length > 0),
        demoMode: summaryMode === "demo",
      });
    }
  }
  if (inFs) fs.close();
  render();
  return true;
}

function sendClarify(target: TargetSnapshot, body: ClarifyPayload, reasonTitle: string, draft: ClarifyDraft): boolean {
  if (statusOf(target) !== "live") return false;
  const entry = state.take("comment", null, target.cardId);
  if (!entry) return false;
  fx.say("ask");
  fx.stamp(t("main.clarify"), "var(--ink-primary)", reasonTitle);
  fx.tone("slam");
  fx.vibrate(18);
  const clarifyBody: ClarifyPayload = { ...body, ...expectationOf(target), requestId: newRequestId() };
  entry.pendingId = undoQ.schedule({
    kind: "clarify",
    path: "/api/clarify",
    body: clarifyBody,
    entry,
    target,
    clarifyDraft: draft,
    label: t("main.clarifyPending", { reason: reasonTitle, bot: target.bot, n: target.itemNumber }),
  }, { delayMs: deadlineUndoWindow(entry.card) });
  {
    const scheduled = undoQ.get(entry.pendingId);
    if (scheduled && clarifyBody.requestId) {
      unsentJournal.recordPending({
        requestId: clarifyBody.requestId,
        card: entry.card,
        kind: "clarify",
        summaryLabel: reasonTitle,
        createdAt: scheduled.createdAt,
        deadline: scheduled.deadline,
        hadFreeText: Boolean(body.note?.trim() || body.attachmentIds?.length),
        demoMode: summaryMode === "demo",
      });
    }
  }
  render();
  return true;
}

function undoLatest(): void {
  undoEntry();
}

function undoEntry(id?: number): void {
  const p = undoQ.undo(id);
  if (!p) return;
  if (p.body.requestId) unsentJournal.remove(p.body.requestId);
  putBack(p);
  // 取り消す gives the owner their words back: the comment drawer and the 分からん sheet open on them.
  if (p.kind === "comment" && p.draft) {
    const ui = uiOf(p.entry.card);
    ui.draftNote = p.draft.text;
    ui.draftChips = p.draft.chips.slice();
  }
  state.focusAsk(p.entry.card.id, p.entry.card.eventId);
  returningFrom(p.entry.dir);
  fx.tone("undo");
  fx.say("undo");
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
  fx.page(delta);
  fx.vibrate(6);
  render();
}

// ---------------------------------------------------------------------------
// Card controls ([data-tap]): routed from the gesture tracker's tap, keyboard click, or strip click
// ---------------------------------------------------------------------------
function cardAction(btn: HTMLElement): void {
  const card = state.current();
  if (!card || busy || navigation.isOpen()) return;
  const ui = uiOf(card);
  switch (btn.dataset.act) {
    case "agent-chat":
      if (btn.dataset.cardId !== card.id || btn.dataset.eventId !== (card.eventId ?? "") || btn.dataset.owner !== card.botName) {
        notifyAskUpdated(); return;
      }
      cancelActiveHold();
      conversations.open(card.botName, card);
      break;
    case "lite-details":
      ui.liteExpanded = !ui.liteExpanded;
      renderCard(card);
      break;
    case "original":
      // A real touch tap is routed before pointerup clears its guard.
      if (matchMedia("(min-width: 1200px)").matches) queueMicrotask(() => reader.toggle());
      else openOriginal(card);
      break;
    case "snooze":
      // The card's gesture tracker hands over the button that was tapped, not the event.
      guardDoublePress(window.event, btn);
      if (!snoozeCurrentCard(card)) endDoublePress();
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
    case "explanation":
      if (card.erabo) {
        ui.showFullExplanation = btn.dataset.mode==="full";
        fx.lockTick();
        render();
        const options=cardEl.querySelector<HTMLElement>(".erabo-choices");
        if(options) reveal(options);
      }
      break;
    case "evidence": {
      if (evidence.show(card)) break;
      ui.evidenceOpen = !ui.evidenceOpen;
      render();
      if (ui.evidenceOpen) reveal(cardEl.querySelector(".evidence-tools"));
      break;
    }
    case "terms": {
      ui.termsOpen = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(ui.termsOpen));
      $("activeTerms").hidden = !ui.termsOpen;
      if (ui.termsOpen) reveal($("activeTerms"));
      fitCard(cardEl);
      break;
    }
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
      const origin: [string,string] = [btn.style.getPropertyValue("--touch-x"),btn.style.getPropertyValue("--touch-y")];
      toggleChecked(card, ui, ui.step, reply);
      fx.lockTick();
      render();
      const check = cardEl.querySelector<HTMLElement>('.opt.multi[data-reply="' + reply + '"]');
      if (check) selectMotion(check, undefined, origin);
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
      queueMicrotask(() => assetGuard.check());
      if (btn.classList.contains("is-selected")) { selectMotion(btn); return; }
      const previous = cardEl.querySelector<HTMLElement>(".opts .is-selected")?.getBoundingClientRect();
      const origin: [string,string] = [btn.style.getPropertyValue("--touch-x"),btn.style.getPropertyValue("--touch-y")];
      const q = Number(btn.dataset.q ?? ui.step);
      const moreRaw = btn.dataset.more;
      ui.selected[ui.step] = moreRaw !== undefined ? { q, more: Number(moreRaw) } : { q, dir: (btn.dataset.dir as Direction | undefined) ?? "right" };
      fx.lockTick();
      render();
      const selected = cardEl.querySelector<HTMLElement>(".opts .is-selected");
      if (selected) selectMotion(selected, previous, origin);
      reveal(cardEl.querySelector(".consequence, .is-selected .opt-details, .is-selected .opt-why"), "select");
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
    skip: (target) => !!target.closest(".card-media-strip, .cmp-slider, .cmp-pair-bar, [data-compare-surface], a[href], .card-links, button:not([data-tap]), [data-hold-confirm], .card-code-block summary, .card-code-block .code-pre"),
    arbitrate: (target) => (cardEl.dataset.overflow === "true" ? target.closest<HTMLElement>(".card-scroll") : null),
    scrollOnly: (target) => {
      if (target.closest(".card-media-strip, .cmp-slider, .cmp-pair-bar, [data-compare-surface], button:not([data-tap]), [data-hold-confirm]")) return false;
      if (target.closest("a[href], .card-links, .card-code-block summary")) return true;
      const pre = target.closest<HTMLElement>(".card-code-block .code-pre");
      return !!pre && pre.scrollHeight <= pre.clientHeight + SCROLL_EDGE_EPS;
    },
    canSwipe: (dir) => !!edgesOf(state.current())[dir],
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
bindDownloadLinks();
bindDeckButtons({
  onFsComment: openDrawer,
  onDockChat: () => {
    if (busy || pointerPressed || drawer.isOpen || fs.isOpen || sheetOpen()) return;
    const target = currentDockChatTarget();
    if (!target) return;
    cancelActiveHold();
    conversations.open(target.agent, target.card, target.channelKey);
  },
  onDockComment: () => { if (state.current() && !busy) openDrawer(); },
  onUndo: undoEntry,
  onSendNow: (id) => void undoQ.flush(id),
  onQzRefresh: () => refreshBtn.click(),
});
$("queueRetry").addEventListener("click", () => refreshBtn.click());
$("emptyAll").addEventListener("click", () => {
  state.setFilter(null);
  render();
  if (!cardEl.hidden) cardEl.focus({ preventScroll: true });
});
const refreshBtn = $("refreshQueue") as HTMLButtonElement;
let turnStarted = 0;
// Stop at the seam, including fast cache/local responses that settle before
// the first paint. A second press near the end gets another uninterrupted turn.
refreshBtn.addEventListener("animationiteration", (event) => {
  if (event.animationName === "spin" && !refreshBtn.disabled && performance.now() - turnStarted > 250) {
    delete refreshBtn.dataset.turn;
  }
});
refreshBtn.addEventListener("animationcancel", (event) => {
  if (event.animationName === "spin" && reduced()) delete refreshBtn.dataset.turn;
});
$("refreshQueue").addEventListener("click", () => {
  if (!reduced()) {
    refreshBtn.dataset.turn = "";
    turnStarted = performance.now();
  }
  cancelActiveHold();
  stopInlineAudio();
  fx.lockTick();
  void railPrefsUi.syncFromServer();
  void load();
});
document.getElementById("headerSnoozePill")?.addEventListener("click", () => restoreAllSnoozed());
document.getElementById("queueZeroSnoozePill")?.addEventListener("click", () => restoreAllSnoozed());

Object.defineProperty(window, "__swipedeckHasUnsavedInput", { value: hasUnsavedInput });
installOverlayBack();
bindDeckKeys({
  sheetOpen: () => sheetOpen() || railPinMenuOpen() || navigation.isOpen(),
  closeTopSheet: () => { overlays.back(); },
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
  selectRow: (index) => {
    if (busy || pointerPressed || !state.current() || cardEl.hidden || cardEl.dataset.exiting) return false;
    const row = cardEl.querySelectorAll<HTMLButtonElement>('.opts [data-act="select-opt"]')[index];
    if (!row || row.disabled || !row.getClientRects().length) return false;
    cancelActiveHold();
    cardAction(row);
    cardEl.querySelector<HTMLElement>(".opts .is-selected")?.scrollIntoView({ block: "nearest" });
    return true;
  },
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
  return multiRowsOf(card, ui.step);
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
  toggleChecked(card, ui, ui.step, row.replyIndex!);
  fx.lockTick();
  render();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    if (latestCodex && loaded && !state.current()) void refreshSummary(true);
    void updateHistoryReceipts();
  }
});

const liveSync = createLiveSync({
  onRefresh: (polled) => { if (!hiddenRest.putOff("cards")) void load({ background: true, polled }); },
  onStatus: updateLiveConnectionStatus,
  isLoaded: () => loaded,
  onHealth: (health) => {
    webPushKey = typeof health.webPushKey === "string" && health.webPushKey ? health.webPushKey : null;
    reconcileWebPush(health);
    hasInbox = (health.providers as { inbox?: boolean } | undefined)?.inbox === true;
    $("settingsTestCard").hidden = !hasInbox || serverDemoMode !== false;
    if (loaded && !busy && !state.current()) renderQueueZero();
    if (!state.current() && loaded && !hiddenRest.resting()) void refreshSummary(true);
  },
  onSummaryEvent: () => {
    // Coming back reads the summary and the receipts again (see visibilitychange and onVisible).
    if (hiddenRest.resting()) return;
    void updateHistoryReceipts();
    if (!state.current() && loaded) void refreshSummary(true);
  },
  onChatUnreadEvent: reason => {
    if (reason === "inbox_reply" && !document.hidden) conversations.refreshChat();
    if (!hiddenRest.putOff("chats")) void chatUnread.refresh({ sync: false });
  },
  onQuickRepliesEvent: () => void syncQuickReplies(),
  onRenotifyEvent: (raw) => {
    if (summaryMode === "demo" || !raw || typeof raw !== "object") return;
    const ev = raw as { cardId?: unknown; agent?: unknown; title?: unknown; priority?: unknown };
    if (typeof ev.cardId !== "string" || !isNotifyCardId(ev.cardId)) return;
    if (renotifiedCards.has(ev.cardId)) return;
    const existing = state.byId(ev.cardId);
    const agent = existing?.botName ?? (typeof ev.agent === "string" ? ev.agent : "");
    const title = existing?.title ?? (typeof ev.title === "string" ? ev.title : "");
    const priority =
      existing?.priority ?? (ev.priority === "high" || ev.priority === "normal" || ev.priority === "low" ? ev.priority : undefined);
    if (!agent || priority === "low") return;
    if (isAgentMuted(agent, notifyPrefsUi.current().mutedAgents)) return;
    renotifiedCards.add(ev.cardId);
    void arrivals.announce([
      {
        kind: "card",
        cardId: ev.cardId,
        agent,
        title,
        urgent: true,
        reminder: true,
        ...(existing?.expiresAt !== undefined ? { expiresAt: existing.expiresAt } : {}),
        ...(priority ? { priority } : {}),
      },
    ]);
  },
  onAssetVersion: (v) => assetGuard.observe(v),
});

// Back online: confirm lost-response answers right away instead of waiting for the next backoff step.
window.addEventListener("online", pokeVerifiers);
window.addEventListener("online", () => {
  if (queueFailure && !loading && !hiddenRest.putOff("cards")) void load({ background: true });
  if (!hiddenRest.putOff("chats")) void chatUnread.refresh();
});

// ---------------------------------------------------------------------------
// Notification deep links: `/?open=…` on a cold start, or a path from the service worker on a tap.
// Opening only moves the view. It never answers or sends anything.
// ---------------------------------------------------------------------------
function deepLinkHardBlocked(): boolean {
  if (busy || pointerPressed || holdInProgress() || drawer.isOpen || fs.isOpen || sheetOpen() || railPinMenuOpen()) return true;
  // Every modal <dialog> (queue, pending, design, theme, guide, session sheets…) blocks, except #agentDialog
  // which switches/closes cleanly unless the owner has unsent chat work (checked by conversations.isBusy()).
  for (const dlg of document.querySelectorAll("dialog[open]")) {
    if (dlg.id !== "agentDialog") return true;
  }
  return false;
}

function deepLinkBlocked(target?: OpenTarget): boolean {
  if (deepLinkHardBlocked()) return true;
  if (target?.kind === "chat" && conversations.viewingChannel() === target.channel) return false;
  if (conversations.isBusy()) return true;
  const card = state.current();
  const ui = card ? uiByCard.get(card.id) : undefined;
  if (!ui) return false;
  return !!(ui.draftNote?.trim() || ui.draftChips?.length || ui.note.trim() ||
    ui.answerDrafts?.some((d) => d?.note?.trim() || d?.draftNote?.trim()) ||
    ui.answerAttachments?.some((a) => !!a?.length));
}

const deepLinks = createDeepLinkRouter({
  isBlocked: deepLinkBlocked,
  isHardBlocked: deepLinkHardBlocked,
  refresh: () => void load({ background: true }),
  showCard(cardId, trusted) {
    const card = state.byId(cardId);
    if (!card) return false;
    let returned: Card[] = [];
    if (!state.focusAsk(card.id, card.eventId)) {
      // A link from anywhere only moves the view: a snoozed card stays snoozed (the owner is told).
      if (!trusted) return isSnoozedBy(snoozeStore.activeIds(), card) ? "snoozed" : false;
      // The owner asked for this card by tapping its notification: a local snooze does not hide it.
      snoozeStore.restore(card);
      // Through applySnoozes like every other path: another dated card whose 後で ran out in the same
      // moment still gets its 「戻りました」 notice (EVAL_421_U2_R7 P2-1). The tapped card is on screen.
      returned = applySnoozes().filter((c) => c.id !== card.id);
      if (!state.focusAsk(card.id, card.eventId)) {
        noticeReturnedCards(returned);
        return false;
      }
    }
    conversations.close();
    cancelActiveHold();
    render();
    noticeReturnedCards(returned);
    return true;
  },
  showCards(alreadyFresh) {
    if (navigation.isOpen()) navigation.close();
    conversations.close();
    if (state.filterBot) applyBotFilter(null);
    cancelActiveHold();
    render();
    if (!alreadyFresh) void load({ background: true });
  },
  async openChats(trusted, forced) {
    const unread = await chatUnread.refresh();
    if (forced ? deepLinkHardBlocked() : deepLinkBlocked({ kind: "chats" })) return "busy";
    const currentChannel = conversations.viewingChannel();
    let best: { agent: string; channelKey: string; at: number } | null = null;
    for (const [agent, entry] of Object.entries(unread.byAgent)) {
      if (!agent || entry.unreadCount <= 0) continue;
      for (const ch of entry.unreadChannels) {
        if (ch === currentChannel) continue;
        const at = unread.byChannel[ch]?.latestAt ?? entry.latestAt;
        if (!best || at > best.at || (at === best.at && agent.localeCompare(best.agent, "en") < 0)) {
          best = { agent, channelKey: ch, at };
        }
      }
    }
    if (best) {
      if (navigation.isOpen()) navigation.close();
      cancelActiveHold();
      conversations.open(best.agent, undefined, best.channelKey, { peek: !trusted });
      return true;
    }
    if (!currentChannel) {
      const fallback = resolveDockChatTarget({
        currentCard: null,
        unread,
        recentChat,
        bots: dockChatCandidates(),
      });
      if (fallback) {
        if (navigation.isOpen()) navigation.close();
        cancelActiveHold();
        conversations.open(fallback.agent, fallback.card, fallback.channelKey, { peek: !trusted });
        return true;
      }
    } else {
      conversations.close();
      cancelActiveHold();
      render();
    }
    return true;
  },
  async openChat(agent, channel, trusted, forced) {
    if (conversations.viewingChannel() === channel) {
      return deepLinkHardBlocked() ? "busy" : true;
    }
    const listed = () => state.bots.some((bot) => bot.name === agent) ||
      dockChatCandidates().some((bot) => bot.name === agent);
    if (!listed() && !Object.hasOwn((await chatUnread.refresh()).byAgent, agent)) return false;
    // The owner may have started typing while the unread request was in flight.
    if (forced ? deepLinkHardBlocked() : deepLinkBlocked({ kind: "chat", agent, channel })) return "busy";
    // A link shows the conversation without marking it read until the owner interacts with it.
    conversations.open(agent, undefined, channel, { peek: !trusted });
    return true;
  },
  notice: (key, deferred) => {
    if (key === "deeplink.busy" && deferred) {
      showMessage(t("deeplink.busy"), "ok", 0, { label: t("deeplink.openDeferred"), run: deferred.open });
      return;
    }
    showMessage(t(key), key === "deeplink.busy" || key === "deeplink.snoozed" ? "info" : "error", 4500);
  },
});
// Android WebView hands a validated notification tap (`/?open=…`) to the already loaded page here.
(window as Window & { __swipedeckOpen?: (path: unknown, trusted?: boolean) => boolean }).__swipedeckOpen = (path, trusted = true) => deepLinks.open(path, { trusted: trusted !== false });
deepLinks.takeFromLocation(window.location, window.history, (path) => consumeTapMarker(path));

let livenessTicker: number | null = null;
function tickLivenessUi(): void {
  if (document.visibilityState !== "visible") {
    stopLivenessTicker();
    return;
  }
  if (!loaded || !state.bots.some((b) => typeof b.lastActiveAt === "number" && b.lastActiveAt > 0)) return;
  renderLedBar(state, applyBotFilter, openAgentFromRail, chatUnread.getSummary(), railPrefsUi);
  conversations.syncCount();
  if (!settingsBackdrop.hidden) railPrefsUi.render();
}
function startLivenessTicker(): void {
  if (livenessTicker !== null || document.visibilityState !== "visible") return;
  livenessTicker = window.setInterval(tickLivenessUi, 60_000);
}
function stopLivenessTicker(): void {
  if (livenessTicker === null) return;
  window.clearInterval(livenessTicker);
  livenessTicker = null;
}

function refreshDeck(): void {
  liveSync.schedule(0);
  void chatUnread.refresh({ sync: false });
}
Object.defineProperty(window, "__swipedeckRefresh", { value: refreshDeck });

bindLifecycle({
  onPageHide: () => { stopLivenessTicker(); fx.silenceVoice(); void undoQ.flushAll(); },
  onOpenPath: (path) => void deepLinks.open(path),
  // The page's own arrival rules (sound, blink) run on the refreshed queue and unread summary.
  onArrival: refreshDeck,
  onOpenInbox: () => {
    // Leave editors, pending confirmations and drafts on their current target.
    // A notification carries no action and no trusted card or bot identity.
    if (busy || pointerPressed || drawer.isOpen || fs.isOpen || document.querySelector("dialog[open]")) return;
    if (!settingsBackdrop.hidden && !document.body.classList.contains("sheet-open")) closeSettings();
    if (sheetOpen()) return;
    if (railPinMenuOpen()) closeRailPinMenu(false);
    if (navigation.isOpen()) navigation.close();
    if (state.filterBot) applyBotFilter(null);
  },
  onVisible: () => {
    arrivals.clearBatch();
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
    void chatUnread.refresh();
    startLivenessTicker();
  },
  onHidden: () => {
    stopLivenessTicker();
    fx.silenceVoice();
    cancelActiveHold();
    if (!holdBackdrop.hidden) closeHold();
    countdown.stop();
  },
});
if (document.visibilityState === "visible") startLivenessTicker();

// ---------------------------------------------------------------------------
// Load: first fetch initializes the deck; later refreshes diff-merge (DeckState.sync)
// ---------------------------------------------------------------------------
/**
 * Fetches the LIVE queue. A failure shows an error banner; there is no offline fallback deck.
 * `polled`: only the server's poll asked for it, so the lists that poll has just read will do.
 */
async function load(opts: { background?: boolean; polled?: boolean } = {}): Promise<void> {
  if (loading) {
    // If the owner taps during an automatic fetch, join that request.
    if (!opts.background) {
      refreshBtn.disabled = true;
      refreshBtn.setAttribute("aria-busy", "true");
    }
    // A refresh by hand shows what is true now: a poll's list is older than the tap, so read once more.
    if (opts.background || loadingPolled) refreshAfterLoad = true;
    return;
  }
  loading = true;
  loadingPolled = !!opts.polled;
  const deepLinkLoad = deepLinks.loadStarted();
  const background = !!opts.background && loaded;
  if (!background) {
    refreshBtn.classList.add("is-spinning");
    refreshBtn.disabled = true;
    refreshBtn.setAttribute("aria-busy", "true");
    if (!loaded && !queueFailure) renderQueueZero();
    for (const id of ["qzRefresh", "queueRetry"]) {
      $(id).setAttribute("aria-busy", "true");
      ($(id) as HTMLButtonElement).disabled = true;
    }
  }
  try {
    const read = sentGuard.beginRead();
    const queueAsOf = Date.now();
    const data = await fetchQueue({ reuse: loadingPolled });
    queueFailure = "";
    const previous = state.current();
    const priorView = previous ? JSON.stringify([previous, state.filteredPosition()]) : "";
    for (const incoming of data.cards) annotateTerms(incoming, lexiconEntries());
    // Live queues omit demoMode. Only an explicit field can supersede health.
    if ("demoMode" in data) updateServerDemoMode(data);
    awaitingBot = data.awaitingBot ?? 0;
    if (data.railPrefs) railPrefsUi.applyQueuePrefs(data.railPrefs);
    setAvatars(data.bots, data.botAvatars);
    let added: Card[] = [];
    if (!loaded) {
      // Give card text and controls priority over optional, silent decoding.
      const warm = () => {
        if (document.hidden || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
        void fx.warmTimbres();
      };
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(warm, { timeout: 1500 });
      else window.setTimeout(warm, 350);
      uiByCard.clear();
      state.load(data.cards, data.bots, "live", data.errors, data.fetchedAt);
    } else {
      const viewing = fs.isOpen ? state.current()?.id : undefined;
      const pending = undoQ.pendingCardIds();
      // A list that left before an answer was confirmed may still carry that card: never resurrect it.
      const hidden = new Set([...pending, ...sentGuard.hiddenFor(read, data.cards)]);
      const delta = state.sync(data.cards, data.bots, "live", data.errors, hidden, data.fetchedAt);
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
      if (fs.isOpen && !fs.currentCard?.id.startsWith("chat-attach:") && state.current()?.id !== viewing) fs.close();
      // A refresh may slide another card into view; open sheets stay locked on their own target.
      if (delta.activeLeft) cancelActiveHold();
    }
    loaded = true;
    // Track first-observed timestamps for Orca cards (which lack createdAt) and prune resolved entries.
    const liveCardIds = new Set(state.cards.map((c) => c.id));
    for (const c of state.cards) {
      if (!cardFirstSeenAt.has(c.id)) {
        cardFirstSeenAt.set(c.id, typeof c.createdAt === "number" && Number.isFinite(c.createdAt) ? c.createdAt : queueAsOf);
      }
    }
    for (const id of [...cardFirstSeenAt.keys()]) {
      if (!liveCardIds.has(id)) cardFirstSeenAt.delete(id);
    }
    for (const id of [...renotifiedCards]) {
      if (!liveCardIds.has(id)) renotifiedCards.delete(id);
    }
    arrivals.syncPendingCards(liveCardIds);
    sentGuard.applied(read);
    // A source that failed to answer leaves its cards out of the list: that list proves nothing.
    let waiting: ReadonlySet<string> | null = null;
    if (data.errors?.length || summaryMode === "demo") waitingCards.reset();
    else {
      const ids = new Set(data.cards.map((c) => c.id));
      const confirmed = waitingCards.observe({ ids, asOf: queueAsOf });
      closeResolved({ cards: ids, asOf: queueAsOf }, confirmed && { cards: confirmed.ids, asOf: confirmed.asOf });
      waiting = confirmed?.ids ?? null;
    }
    sweepClarifyDrafts(data.cards, waiting, undoQ.pendingCardIds());
    // A snooze that ran out while the timer could not fire (a frozen tab) still says the card is back.
    const returned = applySnoozes();
    void loadLexicon();
    void chatUnread.refresh();
    const current = state.current();
    const same = !!current && previous?.id === current.id && cardEl.dataset.cardId === current.id &&
      priorView === JSON.stringify([current, state.filteredPosition()]);
    render(same);
    if (summaryMode !== "demo") androidSeen.cards(data.cards, !data.errors?.length);
    syncOpenTargets();
    // A sync may drop the UI state of delivered cards (unsent checks / picks): a deferred reload can run now.
    queueMicrotask(() => assetGuard.check());
    if (!state.current()) void refreshSummary(true);
    const cameWhileHidden = hiddenRest.catchesUp("cards", queueAsOf);
    if (background && added.length && !cameWhileHidden) {
      const muted = notifyPrefsUi.current().mutedAgents;
      const audible = added.filter((c) => c.priority !== "low" && !isAgentMuted(c.botName, muted));
      if (audible.length) {
        const now = Date.now();
        void arrivals.announce(
          audible.map(
            (c): ArrivalItem => ({
              kind: "card",
              cardId: c.id,
              agent: c.botName,
              title: c.title,
              urgent: isClientCardUrgent(c, now),
              ...(c.expiresAt !== undefined ? { expiresAt: c.expiresAt } : {}),
              ...(c.priority ? { priority: c.priority } : {}),
            }),
          ),
        );
      }
    }
    noticeReturnedCards(returned);
    if (!document.body.dataset.ready) requestAnimationFrame(cardsVisible);
    document.body.dataset.ready = "1";
    document.body.dataset.mode = "live";
    deepLinks.loadSucceeded(deepLinkLoad);
    if (!firstReconcileDone) {
      firstReconcileDone = true;
      void recoveryUi.reconcile({ announceBanner: true });
    } else if (recoveryUi.hasItems()) {
      void recoveryUi.reconcile({ announceBanner: false });
    }
  } catch (e) {
    waitingCards.reset();
    queueFailure = (e as Error).message || t("queue.offline");
    // A refresh failure never discards a selection or an unsent draft.
    if (!busy) {
      renderQueueZero();
      if (!cardEl.hidden) fitCard(cardEl);
    }
    if (!firstReconcileDone) {
      firstReconcileDone = true;
      void recoveryUi.reconcile({ announceBanner: true });
    }
  } finally {
    loading = false;
    visibleTab.sync();
    refreshBtn.classList.remove("is-spinning");
    refreshBtn.disabled = false;
    refreshBtn.removeAttribute("aria-busy");
    for (const id of ["qzRefresh", "queueRetry"]) {
      $(id).removeAttribute("aria-busy");
      ($(id) as HTMLButtonElement).disabled = false;
    }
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
  navigation.drawPending();
  recoveryUi.refreshLocale();
  drawer.refreshLocale?.();
  fs.refreshLocale();
  syncSettingsUi();
});

void railPrefsUi.syncFromServer();
void syncQuickReplies();
void load();
