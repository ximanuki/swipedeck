// SWIPEDECK client bootstrap / orchestrator: wires deck state, rendering, gestures (swipe, tap,
// 650 ms hold-to-confirm), fullscreen, FX, the 8 s undo pipeline, sheets and the diff-merge refresh.
// Feature modules: api, i18n, sse, speech, media-card, rail, drag-ui, confirm, pointer, toast, banner,
// sheets/{settings,lexicon,clarify,history,hold,original}.

import type { AnswerPick, Card, ClarifyPayload, CommentPayload, DecisionPayload, Direction, SummaryActiveWork } from "../shared/types";
import { NOTE_MAX } from "../shared/types";
import { annotateTerms } from "../shared/clarify";
import { choiceForPick, needsHold } from "../shared/answer";
import type {} from "./skin-init";
import { fetchQueue, fetchSummary, postAction } from "./api";
import { setAvatars, setSheetAvatar } from "./avatars";
import { bindBanner, showMessage } from "./banner";
import { activeChoices, fitCard, isSequence, newCardUi, renderCardContent, type CardUi } from "./card-view";
import { isCompareDragging } from "./compare-slider";
import { attachDirectConfirm, cancelActiveHold, initConfirm } from "./confirm";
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
import { initSheets, hideSheet, sheetOpen } from "./sheets/base";
import { closeClarifySheet, initClarifySheet } from "./sheets/clarify";
import { closeHold, initHoldSheet, openHold } from "./sheets/hold";
import { initLexiconSheet, lexiconEntries, lexOp, loadLexicon, openLexicon } from "./sheets/lexicon";
import { initOriginalSheet, openOriginal } from "./sheets/original";
import { initSettingsSheet, syncSettingsUi, updateLiveConnectionStatus } from "./sheets/settings";
import { initHistorySheet } from "./sheets/history";
import { renderLedBar, updateRailFade } from "./rail";
import { SnoozeStore } from "./snooze";
import { DeckState } from "./state";
import { updateToast, type Pending } from "./toast";
import { UndoQueue } from "./undo";
import { drawerElements, VoiceDrawer } from "./voice-drawer";
import { renderBotFilterBar, renderQueueZeroView, renderSnoozePills, syncDock } from "./deck-view";
import { bindDeckKeys } from "./keyboard";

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
const countdown = createCountdownTicker({ cardEl, currentCardId: () => state.current()?.id });

/** Sequence step, answers, selected option per step, ひとこと and drawer draft, per card (kept across undo / refresh). */
const uiByCard = new Map<string, CardUi>();
function uiOf(card: Card): CardUi {
  let ui = uiByCard.get(card.id);
  if (!ui) {
    ui = newCardUi();
    uiByCard.set(card.id, ui);
  }
  return ui;
}
const choicesOf = (card: Card | undefined) => (card ? activeChoices(card, uiOf(card).step) : null);
function edgesOf(card: Card | undefined): EdgeAvailability {
  const c = choicesOf(card);
  const vertical = axisLock !== "x";
  return { right: !!c?.right, left: !!c?.left, up: vertical && !!c?.up, down: vertical && !!c?.down };
}

const dragUi = new DragUi({ fs, fx, choicesOf, stepOf: (card) => uiOf(card).step });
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
  snoozeStore.snooze(card.id);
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
  deliver: async (p) => {
    try {
      const res = await postAction(p.path, p.body);
      if (p.kind === "clarify") void loadLexicon();
      if (res && !res.sandbox && res.sent) showMessage(res.message ?? t("send.ok", { bot: p.body.botName, n: p.body.itemNumber }), "ok", 3500);
    } catch (e) {
      state.restore(p.entry);
      showMessage(t("send.failed", { err: (e as Error).message }), "error");
      render();
      throw e;
    }
  },
  onChange: () => {
    updateToast(undoQ);
    syncDockControls();
  },
});

const drawer = new VoiceDrawer(
  drawerElements(),
  (s) => submitComment(s.text, s.chips),
  () => {},
  (noteText) => {
    const card = state.current();
    if (!card) return;
    uiOf(card).note = noteText.slice(0, NOTE_MAX).trim();
    render();
    if (uiOf(card).note) showMessage(t("note.saved"), "ok", 3000);
  },
  () => fx.sheetOpen(),
);

function openDrawer(): void {
  cancelActiveHold();
  fs.stopActiveMedia();
  stopInlineAudio();
  const card = state.current();
  drawer.open(card, card ? uiOf(card) : "");
  setSheetAvatar(document.querySelector("#drawer > .dr-head"), card?.botName);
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
  isBusy: () => busy,
  knownWords: () => lexiconEntries().filter((e) => e.known).map((e) => e.word),
  closeViewer: () => {
    if (fs.isOpen) fs.close();
  },
  send: sendClarify,
});
initConfirm({ fx, current: () => state.current(), isBusy: () => busy, uiOf, pickAnswer });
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
  const confirmBtn = cardEl.querySelector<HTMLButtonElement>("[data-hold-confirm='card']");
  if (confirmBtn) attachDirectConfirm(confirmBtn);
  syncDockControls();
  fitCard(cardEl);
  const key = `${card.id}|${uiOf(card).step}`;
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
  const botFilterBar = document.getElementById("botFilterBar");
  if (botFilterBar) renderBotFilterBar(botFilterBar, state, applyFilter);
  renderSnoozePills(state.snoozedCount());
  const card = state.current();
  dragUi.renderPills(card);
  if (!busy) renderCard(card);
  renderQueueZero();
  syncDockControls();
  updateAppBadge(state.unsnoozed().length);
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------
function commit(dir: Direction, inFs: boolean): void {
  const card = state.current();
  if (!card || busy || !choicesOf(card)?.[dir]) return;
  pickAnswer(card, { q: uiOf(card).step, dir }, dir, inFs, false);
}

function pickAnswer(card: Card, pick: AnswerPick, flyDir: Direction, inFs: boolean, alreadyHeld = false): void {
  const ui = uiOf(card);
  ui.armedMore = null;
  if (isSequence(card)) {
    ui.picks[ui.step] = pick;
    ui.picks.length = card.questions.length;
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
  if (busy || state.current() !== card || picks.length === 0) return;
  const entry = state.take("decide", dir);
  if (!entry) return;
  busy = true;
  dragUi.clear();
  const ui = uiOf(card);
  const lastChoice = choiceForPick(card, picks[picks.length - 1]!)!;
  const s = stampForChoice(lastChoice);
  const multi = picks.length > 1 ? t("main.multiQuestion", { n: picks.length }) : null;
  const source = inFs ? $("fsFrame") : cardEl;
  fx.decision(dir, s.text, { combo: state.combo, source: dir === "left" ? source : null, ...(multi ?? s.sub ? { sub: (multi ?? s.sub)! } : {}) });
  if (dir === "left") source.style.opacity = "0";
  const payload: DecisionPayload = { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true };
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

function submitComment(text: string, chips: string[]): void {
  const card = state.current();
  if (!card) return;
  const inFs = fs.isOpen;
  const entry = state.take("comment", null);
  if (!entry) return;
  fx.stamp(t("main.commentSent"), "var(--ink-primary)", chips[0] ?? text.slice(0, 24));
  fx.tone("slam");
  fx.tone("combo", state.combo);
  fx.vibrate(24);
  const body: CommentPayload = { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, text, chips, mode: "live", confirmLive: true };
  entry.pendingId = undoQ.schedule({
    kind: "comment",
    path: "/api/comment",
    body,
    entry,
    label: t("main.commentPending", { bot: card.botName, n: card.itemNumber }),
  });
  if (inFs) fs.close();
  render();
  if (!state.current()) celebrateClear(fx);
}

function sendClarify(card: Card, body: ClarifyPayload, reasonTitle: string): void {
  const entry = state.take("comment", null);
  if (!entry) return;
  fx.stamp(t("main.clarify"), "var(--ink-primary)", reasonTitle);
  fx.tone("slam");
  fx.vibrate(18);
  entry.pendingId = undoQ.schedule({
    kind: "clarify",
    path: "/api/clarify",
    body,
    entry,
    label: t("main.clarifyPending", { reason: reasonTitle, bot: card.botName, n: card.itemNumber }),
  });
  render();
  if (!state.current()) celebrateClear(fx);
}

function undoLatest(): void {
  const p = undoQ.undo();
  if (!p) return;
  state.restore(p.entry);
  fx.tone("undo");
  fx.vibrate(10);
  showMessage(null);
  render();
}

function navigateCard(delta: -1 | 1): void {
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
        const btn = recoverableTap(downTarget, info);
        dragUi.snapBack(false, ev.kind === "wall-bounce" && !btn);
        if (btn) cardAction(btn);
        break;
      }
    }
  },
  {
    onDown: (target) => {
      if (target.closest("[data-act='prev-card'], [data-act='next-card']")) cancelActiveHold();
    },
    skip: (target) => !!target.closest(".card-media-strip, .cmp-slider, .cmp-pair-bar, .cm-mode-toggle, [data-compare-surface], a[href], .card-links, button:not([data-tap]), [data-hold-confirm], .card-code-block summary, .card-code-block .code-pre"),
    arbitrate: (target) => (cardEl.dataset.overflow === "true" ? target.closest<HTMLElement>(".card-scroll") : null),
    onAxis: (axis) => {
      axisLock = axis;
    },
  },
);

const fsTracker = bindFullscreenInput(fs, fx, () => busy);
const priorFsClose = fs.onClose;
fs.onClose = () => {
  priorFsClose?.();
  countdown.start(state.current());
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
  commit: (dir) => commit(dir, false),
  openViewer: () => {
    const card = state.current();
    if (!card) return false;
    openViewer(card, 0);
    return true;
  },
  navigate: navigateCard,
  undo: undoLatest,
});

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
});

bindLifecycle({
  onPageHide: () => void undoQ.flushAll(),
  onVisible: () => {
    void undoQ.reconcileNow();
    syncSnoozedState();
    liveSync.schedule(1500);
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
      for (const id of [...uiByCard.keys()]) if (!pending.has(id) && !state.cards.some((c) => c.id === id)) uiByCard.delete(id);
      if (fs.isOpen && state.current()?.id !== viewing) fs.close();
    }
    loaded = true;
    state.setSnoozedIds(snoozeStore.activeIds());
    scheduleSnoozeExpiry();
    void loadLexicon();
    if (data.errors.length) showMessage(t("load.partial", { err: data.errors[0]! }), "error");
    else if (!background) showMessage(null);
    render();
    if (!state.current()) void refreshSummary(true);
    if (background && added.length) notifyArrival(fx, added);
    document.body.dataset.ready = "1";
    document.body.dataset.mode = "live";
  } catch (e) {
    if (!background) {
      showMessage(t("load.failed", { err: (e as Error).message }), "error");
      render();
      qzEl.hidden = true;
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
