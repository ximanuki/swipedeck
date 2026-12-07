// SWIPEDECK client bootstrap / orchestrator: wires deck state, rendering, gestures (swipe, tap,
// 650 ms hold-to-confirm), fullscreen, FX, the 8 s undo pipeline, sheets and the diff-merge refresh.
// Feature modules: api, i18n, sse, speech, media-card, rail, drag-ui, confirm, pointer, toast, banner,
// sheets/{settings,lexicon,clarify,history,hold,original}.

import type { AnswerPick, Card, ClarifyPayload, CommentPayload, DecisionPayload, Direction } from "../shared/types";
import { NOTE_MAX } from "../shared/types";
import { annotateTerms } from "../shared/clarify";
import { choiceForPick, needsHold } from "../shared/answer";
import type { DensityMode } from "../shared/themes";
import type {} from "./skin-init";
import { postAction, fetchQueue, fetchHealth } from "./api";
import { avatarImg, setAvatars, setSheetAvatar } from "./avatars";
import { bindBanner, showMessage } from "./banner";
import { activeChoices, fitCard, isSequence, newCardUi, renderCardContent, updateCountdownBadge, type CardUi } from "./card-view";
import { attachDirectConfirm, cancelActiveHold, initConfirm } from "./confirm";
import { $ } from "./dom";
import { DragUi } from "./drag-ui";
import { bindFullscreenInput, createFullscreen } from "./fs-input";
import { Fx } from "./fx";
import { GestureTracker, type EdgeAvailability } from "./gestures";
import { applyI18n, getLocale, t } from "./i18n";
import { LiveEventClient } from "./sse";
import { stopInlineAudio as stopInlineAudioIn, toggleInlineAudio } from "./media-card";
import { attachDragScroll, bindPointer, type PointerInfo } from "./pointer";
import { initSheets, hideSheet, sheetOpen } from "./sheets/base";
import { closeClarifySheet, initClarifySheet } from "./sheets/clarify";
import { closeHold, initHoldSheet, openHold } from "./sheets/hold";
import { initLexiconSheet, lexiconEntries, lexOp, loadLexicon, openLexicon } from "./sheets/lexicon";
import { initOriginalSheet, openOriginal } from "./sheets/original";
import { initSettingsSheet, syncSettingsUi } from "./sheets/settings";
import { updateLiveConnectionStatus } from "./sheets/settings";
import { initHistorySheet } from "./sheets/history";
import { renderLedBar, updateRailFade } from "./rail";
import { DeckState } from "./state";
import { updateToast, type Pending } from "./toast";
import { UndoQueue } from "./undo";
import { drawerElements, VoiceDrawer } from "./voice-drawer";
import { renderQueueZeroView, syncDock } from "./deck-view";
import { bindDeckKeys } from "./keyboard";
import { getNotificationPreference } from "./feature-utils";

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
const fx = new Fx($("fxLayer"), app);
if (window.swipedeckPrefs) fx.soundOn = window.swipedeckPrefs.get().sound;
// Decode the tactile SFX bank lazily on the first gesture (AudioContext needs one anyway); idempotent.
const warmSfx = (): void => {
  if (fx.soundOn) void fx.preload();
};
window.addEventListener("pointerdown", warmSfx, { capture: true, passive: true });
window.addEventListener("keydown", warmSfx, { capture: true });

const fs = createFullscreen();

let busy = false; // true while a card is flying out
let loaded = false;
let loading = false;
let awaitingBot = 0;
let countdownTimer: number | null = null;
let refreshTimer: number | null = null;
let refreshAfterLoad = false;
let automaticRefreshAllowed = false;
/** "x" while a horizontally-arbitrated swipe runs inside the scrollable card body (no up/down edges). */
let axisLock: "x" | null = null;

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

function openViewer(card: Card, startIndex = 0): void {
  cancelActiveHold();
  stopCountdownTimer();
  stopInlineAudio();
  fsTracker.resetZoom();
  fs.open(card, startIndex);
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
$("ledbar").addEventListener("scroll", updateRailFade, { passive: true });
window.addEventListener("resize", () => {
  updateRailFade();
  if (!cardEl.hidden) fitCard(cardEl);
});
void document.fonts?.ready.then(() => {
  updateRailFade();
  if (!cardEl.hidden) fitCard(cardEl);
});

function syncDockControls(): void {
  const card = state.current();
  syncDock(undoQ.pendingCount() > 0, card ? uiOf(card).note : null);
}

function renderCard(card: Card | undefined): void {
  stopCountdownTimer();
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
  renderCardContent(cardEl, card, uiOf(card), state.filteredPosition());
  startCountdownTimer(card);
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

function stopCountdownTimer(): void {
  if (countdownTimer !== null) window.clearInterval(countdownTimer);
  countdownTimer = null;
}

function startCountdownTimer(card: Card | undefined): void {
  if (!card || !Number.isFinite(card.expiresAt) || document.visibilityState !== "visible") return;
  const expiresAt = card.expiresAt!;
  const tick = () => {
    const badge = cardEl.querySelector<HTMLElement>("[data-testid=card-countdown]");
    if (document.visibilityState !== "visible" || state.current()?.id !== card.id || !badge) {
      stopCountdownTimer();
      return;
    }
    updateCountdownBadge(badge, expiresAt);
  };
  tick();
  countdownTimer = window.setInterval(tick, 1000);
}

function renderQueueZero(): void {
  renderQueueZeroView(qzEl, state, loaded, awaitingBot);
}

// Only a density change re-fits the card; color-only prefs (picker / tint drag) skip the forced layout.
let lastDensity: DensityMode | null = window.swipedeckPrefs?.get().density ?? null;
window.addEventListener("swipedeck:prefs", () => {
  syncSettingsUi();
  syncDockControls();
  const density = window.swipedeckPrefs?.get().density ?? null;
  const densityChanged = density !== lastDensity;
  lastDensity = density;
  if (densityChanged && !cardEl.hidden) {
    fitCard(cardEl);
    requestAnimationFrame(() => {
      if (!cardEl.hidden) fitCard(cardEl);
    });
  }
});

function render(): void {
  cancelActiveHold();
  app.dataset.mode = "live";
  $("qCount").textContent = String(state.remaining());
  syncSettingsUi();
  renderLedBar(state, (bot) => {
    state.setFilter(bot);
    render();
  });
  const card = state.current();
  dragUi.renderPills(card);
  if (!busy) renderCard(card);
  renderQueueZero();
  syncDockControls();
  updateAppBadge(state.cards.length);
}

function updateAppBadge(count: number): void {
  try {
    const appBadge = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (count > 0) void appBadge.setAppBadge?.(count).catch(() => {});
    else void appBadge.clearAppBadge?.().catch(() => {});
  } catch {
    /* optional browser API */
  }
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------
function stampFor(c: NonNullable<ReturnType<typeof choiceForPick>>): { text: string; sub?: string } {
  if (c.kind === "go") return { text: t("main.stampGo") };
  if (c.kind === "reject") return { text: t("main.stampReject") };
  if (c.kind === "god") return { text: t("main.stampGod") };
  return { text: c.recommended ? t("main.stampRecommended") : t("main.stampDecision"), sub: c.label };
}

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
  const s = stampFor(lastChoice);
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
    if (!state.current()) celebrate();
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
  if (!state.current()) celebrate();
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
  if (!state.current()) celebrate();
}

function celebrate(): void {
  fx.tone("clear");
  fx.particles("var(--ink-primary)", 28);
  fx.vibrate([20, 40, 20, 40, 60]);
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

cardEl.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  // A link opens its own new tab; it is never a card action.
  if (target.closest("a[href]")) return;
  // The media strip keeps native horizontal scroll, so its tiles activate on click.
  const stripBtn = target.closest<HTMLElement>(".card-media-strip [data-tap]");
  if (stripBtn) {
    cardAction(stripBtn);
    return;
  }
  // Pointer taps are routed by the gesture tracker; only keyboard / AT clicks (detail 0) land here.
  if (e.detail !== 0) return;
  const btn = target.closest<HTMLElement>("[data-tap]");
  if (btn) cardAction(btn);
});
// Non-button [data-tap] targets (the single media preview) activate on Enter / Space like a button.
cardEl.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if ((e.key !== "Enter" && e.key !== " ") || target.tagName === "BUTTON" || !target.matches("[data-tap]")) return;
  e.preventDefault();
  cardAction(target);
});
cardEl.addEventListener("toggle", (e) => {
  const target = e.target as HTMLElement;
  if (!target.matches(".card-code-block")) return;
  requestAnimationFrame(() => {
    if (!cardEl.hidden) fitCard(cardEl);
  });
}, true);

// ---------------------------------------------------------------------------
// Pointer binding: card swipe / tap (with scroll-body axis arbitration) and the fullscreen stage
// ---------------------------------------------------------------------------
/** Tap recovery limits for [data-tap] card controls (DEFAULT_GESTURE_CONFIG itself stays 8 px / 350 ms). */
const TAP_RECOVER_TRAVEL = 16;
const TAP_RECOVER_MS = 800;
const TAP_RECOVER_PAD = 8;

/** A [data-tap] control the gesture should still activate (micro-movement only; real drags never). */
function recoverableTap(downTarget: HTMLElement | null, info: PointerInfo): HTMLElement | null {
  const btn = downTarget?.closest<HTMLElement>("[data-tap]");
  if (!btn || !cardEl.contains(btn) || !(info.maxTravel <= TAP_RECOVER_TRAVEL)) return null;
  if (info.durationMs <= TAP_RECOVER_MS) return btn;
  const r = btn.getBoundingClientRect();
  const pad = TAP_RECOVER_PAD;
  const inside = info.x >= r.left - pad && info.x <= r.right + pad && info.y >= r.top - pad && info.y <= r.bottom + pad;
  return inside ? btn : null;
}

const cardTracker = new GestureTracker({ edges: () => edgesOf(state.current()), zoomable: false });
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
        // Mobile thumb taps on a [data-tap] control (原文 etc.) often roll a few px or linger past the
        // strict 8 px / 350 ms tap rule: recover them as taps while the finger barely moved.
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
    // Native handling: the media strip (horizontal scroll + tile clicks), links, and buttons that own
    // their gestures (the in-card confirm pill and any button without data-tap).
    skip: (target) => !!target.closest(".card-media-strip, a[href], .card-links, button:not([data-tap]), [data-hold-confirm], .card-code-block summary, .card-code-block .code-pre"),
    // Constrained viewports: .card-scroll scrolls natively; horizontal drags still swipe the card.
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
  startCountdownTimer(state.current());
};

// ---------------------------------------------------------------------------
// Controls, keyboard, lifecycle
// ---------------------------------------------------------------------------
$("fsComment").addEventListener("click", (e) => {
  e.stopPropagation();
  openDrawer();
});
$("openNoteDock").addEventListener("click", () => {
  if (state.current() && !busy) openDrawer();
});
$("dockUndo").addEventListener("click", () => undoLatest());
$("undoBtn").addEventListener("click", () => undoLatest());
$("sendNowBtn").addEventListener("click", () => void undoQ.flush());
$("qzRefresh").addEventListener("click", () => void load());
$("refreshQueue").addEventListener("click", () => {
  cancelActiveHold();
  stopInlineAudio();
  fx.lockTick();
  void load();
});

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

// A real tab close / unload delivers what is still pending. Switching apps (hidden) must NOT bypass the
// 8 s undo window; when the page is visible again, timers throttled in the background are re-synced.
window.addEventListener("pagehide", () => void undoQ.flushAll());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    void undoQ.reconcileNow();
    if (automaticRefreshAllowed) scheduleBackgroundRefresh(1500);
    startCountdownTimer(state.current());
  } else {
    stopCountdownTimer();
  }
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
      // Keep per-card UI (step, picks, note, draft) for cards still queued or inside the undo window.
      for (const id of [...uiByCard.keys()]) if (!pending.has(id) && !state.cards.some((c) => c.id === id)) uiByCard.delete(id);
      if (fs.isOpen && state.current()?.id !== viewing) fs.close();
    }
    loaded = true;
    void loadLexicon();
    if (data.errors.length) showMessage(t("load.partial", { err: data.errors[0]! }), "error");
    else if (!background) showMessage(null);
    render();
    if (background && added.length) notifyArrival(added);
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
      scheduleBackgroundRefresh(0);
    }
  }
}

function notifyArrival(added: Card[]): void {
  fx.tone("tick");
  if (!getNotificationPreference() || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    new Notification(t("arrival.title"), { body: `${added[0]!.botName}: ${added[0]!.title}`, tag: `swipedeck-${added[0]!.id}` });
  } catch {
    /* notification APIs may be unavailable despite the global existing */
  }
}

function scheduleBackgroundRefresh(delay = 350): void {
  if (!automaticRefreshAllowed) return;
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    void load({ background: true });
  }, delay);
}

const liveEvents = new LiveEventClient({
  onEvent: (ev) => {
    if (automaticRefreshAllowed && (ev.type === "queue_changed" || ev.type === "ask_created" || ev.type === "ask_resolved")) scheduleBackgroundRefresh();
  },
  onStatus: updateLiveConnectionStatus,
});
liveEvents.start();
void fetchHealth().then((health) => {
  automaticRefreshAllowed = health.demoMode !== true;
  if (automaticRefreshAllowed && loaded) scheduleBackgroundRefresh(0);
}).catch(() => {
  automaticRefreshAllowed = false;
});

window.addEventListener("swipedeck:queue-refresh", () => scheduleBackgroundRefresh(0));
document.addEventListener("swipedeck:locale", () => {
  render();
  updateToast(undoQ);
  drawer.refreshLocale?.();
  syncSettingsUi();
});

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

void load();
