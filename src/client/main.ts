// SWIPEDECK client bootstrap: wires state, multi-theme prefs, gestures, option tap + 650ms hold-to-confirm,
// fullscreen, FX, undo pipeline, settings sheet, glossary and clarify/comment drawers.

import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import type { AnswerPick, Card, ChoiceOption, ClarifyPayload, ClarifyReason, CommentPayload, DecisionPayload, Direction, LexiconEntry, LexiconOp, LexiconResponse, QueueResponse } from "../shared/types";
import { CLARIFY_REASONS, DIRECTIONS, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../shared/types";
import { annotateTerms, cleanWord, REASON_JA, sameWord, termCandidates } from "../shared/clarify";
import { choiceForPick, HOLD_MS, needsHold } from "../shared/answer";
import { cloneCustomStore, contrastRatio, CUSTOM_ADV_KEYS, DEFAULT_CUSTOM_THEME, DEFAULT_PREFS, getSchemeSpec, isPresetScheme, parseStrictHex, presetToCustomPalette, type ColorSchemeId, type CustomAdvKey, type CustomModePalette, type DensityMode, type ThemeMode, type ThemePrefs } from "../shared/themes";
import type {} from "./skin-init";
import { activeChoices, confirmModeFor, fitCard, isSequence, newCardUi, renderCardContent, renderOriginal, selectedOptionFor, type CardUi } from "./card-view";
import { FullscreenController, renderMedia } from "./fullscreen";
import { DIR_COLOR, Fx } from "./fx";
import { GestureTracker, type DragView, type EdgeAvailability, type GestureEvent } from "./gestures";
import { DeckState, type HistoryEntry } from "./state";
import { UNDO_WINDOW_MS, UndoQueue } from "./undo";
import { VoiceDrawer } from "./voice-drawer";
import { avatarImg, setAvatars, setSheetAvatar } from "./avatars";

const UNDO_SECS = Math.round(UNDO_WINDOW_MS / 1000);

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

const app = $("app");
const arena = $("arena");
const cardEl = $("card");
const cardUnder = $("cardUnder");
const cardBack1 = $("cardBack1");
const cardBack2 = $("cardBack2");
const ledbar = $("ledbar");
const qzEl = $("queueZero");
const arenaMsg = $("arenaMsg");
const pills: Record<Direction, HTMLElement> = { up: $("dtUp"), down: $("dtDown"), left: $("dtLeft"), right: $("dtRight") };
const glows: Record<Direction, HTMLElement> = { up: $("gUp"), down: $("gDown"), left: $("gLeft"), right: $("gRight") };
const spotlight = $("spotlight");
const wallBump = $("wallBump");
const toast = $("undoToast");

const ARROW: Record<Direction, string> = { right: "→", left: "←", up: "↑", down: "↓" };
const DIR_JA: Record<Direction, string> = { right: "右", left: "左", up: "上", down: "下" };

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
let token = document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "";

async function refreshToken(): Promise<void> {
  const html = await (await fetch("/", { cache: "no-store" })).text();
  const m = /name="swipedeck-token" content="([^"]+)"/.exec(html);
  if (m?.[1]) token = m[1];
}

async function post(path: string, body: unknown, retry = true): Promise<unknown> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
    body: JSON.stringify(body),
    keepalive: true,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; code?: string };
  if (res.status === 403 && data.code === "csrf" && retry) {
    await refreshToken();
    return post(path, body, false);
  }
  if (!res.ok || data.ok === false) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// State + services
// ---------------------------------------------------------------------------
const state = new DeckState();
const fx = new Fx($("fxLayer"), app);
if (window.swipedeckPrefs) {
  fx.soundOn = window.swipedeckPrefs.get().sound;
}
// Decode the tactile SFX bank lazily on the first gesture (AudioContext needs one anyway); idempotent.
const warmSfx = (): void => {
  if (fx.soundOn) void fx.preload();
};
window.addEventListener("pointerdown", warmSfx, { capture: true, passive: true });
window.addEventListener("keydown", warmSfx, { capture: true });

const fs = new FullscreenController({
  root: $("fs"),
  stage: $("fsStage"),
  zoom: $("fsZoom"),
  frame: $("fsFrame"),
  hudTop: $("fsHudTop"),
  hudBot: $("fsHudBot"),
  navRow: $("fsNavRow"),
  counter: $("fsCounter"),
  kindBadge: $("fsKind"),
  title: $("fsTitle"),
  closeBtn: $("fsClose") as HTMLButtonElement,
  prevBtn: $("fsPrev") as HTMLButtonElement,
  nextBtn: $("fsNext") as HTMLButtonElement,
  strip: $("fsStrip"),
  hint: $("fsHint"),
  rotateBtn: $("fsRotate") as HTMLButtonElement,
  zoomResetBtn: $("fsZoomReset") as HTMLButtonElement,
  zoomVal: $("fsZoomVal"),
});

function stopInlineAudio(except?: HTMLMediaElement | null): void {
  cardEl.querySelectorAll<HTMLAudioElement>("audio[data-inline-audio]").forEach((a) => {
    if (a === except) return;
    try {
      a.pause();
    } catch {
      /* ignore */
    }
  });
}

function openViewer(card: Card, startIndex = 0): void {
  cancelActiveHold?.();
  stopInlineAudio();
  fsTracker.resetZoom();
  fs.open(card, startIndex);
}

interface Pending {
  kind: "decide" | "comment" | "clarify";
  path: "/api/decide" | "/api/comment" | "/api/clarify";
  body: DecisionPayload | CommentPayload | ClarifyPayload;
  entry: HistoryEntry;
  label: string;
}

const undoQ = new UndoQueue<Pending>({
  deliver: async (p) => {
    try {
      const res = (await post(p.path, p.body)) as { message?: string; sent?: boolean; sandbox?: boolean };
      if (p.kind === "clarify") void loadLexicon();
      if (res && !res.sandbox && res.sent) showMessage(res.message ?? `${p.body.botName} #${p.body.itemNumber} へ送信しました`, "ok", 3500);
    } catch (e) {
      state.restore(p.entry);
      showMessage(`送信に失敗しました（${(e as Error).message}）。カードを戻しました`, "error");
      render();
      throw e;
    }
  },
  onChange: () => {
    updateToast();
    syncDockControls();
  },
});

function openDrawer(): void {
  cancelActiveHold?.();
  fs.stopActiveMedia();
  stopInlineAudio();
  const card = state.current();
  drawer.open(card, card ? uiOf(card).note : "");
  setSheetAvatar(document.querySelector("#drawer > .dr-head"), card?.botName);
}

const drawer = new VoiceDrawer(
  {
    backdrop: $("drawerBackdrop"),
    drawer: $("drawer"),
    target: $("drawerTarget"),
    chips: $("drawerChips"),
    input: $("commentInput") as HTMLTextAreaElement,
    voiceBtn: $("voiceBtn") as HTMLButtonElement,
    voiceText: $("voiceBtnText"),
    voiceStatus: $("voiceStatus"),
    noteSave: $("noteSave") as HTMLButtonElement,
    noteClear: $("noteClear") as HTMLButtonElement,
    send: $("commentSend") as HTMLButtonElement,
    close: $("drawerClose") as HTMLButtonElement,
  },
  (s) => submitComment(s.text, s.chips),
  () => {},
  (noteText) => {
    const card = state.current();
    if (!card) return;
    uiOf(card).note = noteText.slice(0, NOTE_MAX).trim();
    render();
    if (uiOf(card).note) showMessage("メモを保存しました（決定と一緒に送信されます）", "ok", 3000);
  },
  () => fx.sheetOpen(),
);

let busy = false; // true while a card is flying out

/** Sequence step, answers so far, selected option per step and ひとこと, per card (kept across undo). */
const uiByCard = new Map<string, CardUi>();
function uiOf(card: Card): CardUi {
  let ui = uiByCard.get(card.id);
  if (!ui) {
    ui = newCardUi();
    uiByCard.set(card.id, ui);
  }
  return ui;
}

function choicesOf(card: Card | undefined) {
  return card ? activeChoices(card, uiOf(card).step) : null;
}

function edgesOf(card: Card | undefined): EdgeAvailability {
  const c = choicesOf(card);
  return {
    right: !!c?.right,
    left: !!c?.left,
    up: !!c?.up,
    down: !!c?.down,
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
let msgTimer = 0;
/**
 * Arena banner. "info" is the quiet loading line; "error" / "ok" float above the card
 * (z-index in styles.css) and can be dismissed with a tap. autoClearMs > 0 hides it later.
 */
function showMessage(text: string | null, tone: "info" | "ok" | "error" = "info", autoClearMs = 0): void {
  if (msgTimer) {
    clearTimeout(msgTimer);
    msgTimer = 0;
  }
  arenaMsg.hidden = !text;
  arenaMsg.textContent = text ?? "";
  arenaMsg.dataset.tone = tone;
  arenaMsg.setAttribute("role", tone === "error" ? "alert" : "status");
  const dismissible = !!text && (tone === "error" || tone === "ok");
  if (dismissible) {
    arenaMsg.tabIndex = 0;
    arenaMsg.setAttribute("aria-label", `${tone === "error" ? "エラー" : "お知らせ"}: ${text}（Enter・Space・Esc で閉じる）`);
  } else {
    arenaMsg.removeAttribute("tabindex");
    arenaMsg.setAttribute("aria-label", "読み込み状態");
  }
  if (text && autoClearMs > 0) {
    msgTimer = window.setTimeout(() => {
      msgTimer = 0;
      showMessage(null);
    }, autoClearMs);
  }
}

function dismissArenaMsg(): boolean {
  const tone = arenaMsg.dataset.tone;
  if (arenaMsg.hidden || (tone !== "error" && tone !== "ok")) return false;
  showMessage(null);
  return true;
}
arenaMsg.addEventListener("click", () => void dismissArenaMsg());
arenaMsg.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " " && e.key !== "Escape") return;
  // Keep the key away from the global deck shortcuts (Space / Enter decide cards).
  e.preventDefault();
  e.stopPropagation();
  dismissArenaMsg();
});

function stampFor(c: ChoiceOption): { text: string; sub?: string } {
  if (c.kind === "go") return { text: "決裁 GO!" };
  if (c.kind === "reject") return { text: "ボツ!!" };
  if (c.kind === "god") return { text: "神テイク!!" };
  return { text: c.recommended ? "推奨で決裁" : "決裁", sub: c.label };
}

/** The quiet "working in the background" ring around a bot's avatar (SVG via createElementNS only). */
function orbitArc(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "orbit-arc");
  svg.setAttribute("width", "27");
  svg.setAttribute("height", "27");
  svg.setAttribute("viewBox", "0 0 28 28");
  svg.setAttribute("aria-hidden", "true");
  const ring = (stroke: string, width: string) => {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", "14");
    c.setAttribute("cy", "14");
    c.setAttribute("r", "12");
    c.setAttribute("fill", "none");
    c.setAttribute("stroke", stroke);
    c.setAttribute("stroke-width", width);
    return c;
  };
  const arc = ring("var(--orbit-stroke)", "1.9");
  arc.setAttribute("stroke-linecap", "round");
  arc.setAttribute("stroke-dasharray", "23 53");
  const rot = document.createElementNS(NS, "g");
  rot.setAttribute("class", "orbit-arc-rot");
  rot.appendChild(arc);
  svg.append(ring("var(--orbit-track)", "1.35"), rot);
  return svg;
}

function updateRailFade(): void {
  const max = ledbar.scrollWidth - ledbar.clientWidth;
  ledbar.classList.toggle("fade-l", ledbar.scrollLeft > 2);
  ledbar.classList.toggle("fade-r", ledbar.scrollLeft + ledbar.clientWidth < ledbar.scrollWidth - 2 && max > 2);
}
ledbar.addEventListener("scroll", updateRailFade, { passive: true });
window.addEventListener("resize", () => {
  updateRailFade();
  if (!cardEl.hidden) fitCard(cardEl);
});
void document.fonts?.ready.then(() => {
  updateRailFade();
  if (!cardEl.hidden) fitCard(cardEl);
});

function setToastHidden(hidden: boolean): void {
  toast.hidden = hidden;
  document.body.classList.toggle("undo-open", !hidden);
}

function renderLedBar(): void {
  const counts = state.countsByBot();
  ledbar.replaceChildren();
  const total = state.cards.length;
  const all = document.createElement("button");
  all.type = "button";
  all.className = "led led-all";
  all.dataset.led = total ? "needs-you" : "idle";
  all.setAttribute("data-testid", "bot-led-all");
  all.setAttribute("aria-pressed", String(state.filterBot === null));
  all.setAttribute("aria-label", `すべての Bot（判断待ち ${total} 件）`);
  const waiting = state.bots.filter((b) => (counts[b.name] ?? 0) > 0);
  const faces = (waiting.length ? waiting : state.bots).slice(0, 3);
  const cluster = document.createElement("span");
  cluster.className = "av-cluster";
  cluster.dataset.n = String(faces.length);
  for (const b of faces) cluster.appendChild(avatarImg(b.name, "bot-av-stack", true));
  const allName = document.createElement("span");
  allName.className = "name";
  allName.textContent = "ALL";
  all.append(cluster, allName);
  if (total) {
    const c = document.createElement("span");
    c.className = "cnt";
    c.textContent = String(total);
    all.appendChild(c);
  }
  all.addEventListener("click", () => {
    state.setFilter(null);
    render();
  });
  ledbar.appendChild(all);
  for (const bot of state.bots) {
    const n = counts[bot.name] ?? 0;
    const led = n > 0 ? "needs-you" : bot.paused ? "paused" : bot.inProgress > 0 ? "in-progress" : "idle";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "led";
    b.classList.toggle("quiet", n === 0);
    b.dataset.led = led;
    b.setAttribute("data-testid", `bot-led-${bot.name}`);
    b.setAttribute("aria-pressed", String(state.filterBot === bot.name));
    const ledJa = { "needs-you": "判断待ち", "in-progress": "作業中", idle: "待機", paused: "停止中" }[led];
    b.setAttribute("aria-label", `${bot.name}: ${ledJa}${n ? ` ${n} 件` : ""}（タップで絞り込み）`);
    const face = document.createElement("span");
    face.className = "led-face";
    const dot = document.createElement("span");
    dot.className = "dot";
    face.append(avatarImg(bot.name, "bot-av-rail"), dot);
    if (led === "in-progress") face.appendChild(orbitArc());
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = bot.name;
    b.append(face, name);
    if (n) {
      const c = document.createElement("span");
      c.className = "cnt";
      c.textContent = String(n);
      b.appendChild(c);
    }
    b.addEventListener("click", () => {
      state.setFilter(bot.name);
      render();
    });
    ledbar.appendChild(b);
  }
  updateRailFade();
}

function renderPills(card: Card | undefined): void {
  for (const dir of DIRECTIONS) {
    const p = pills[dir];
    const c = choicesOf(card)?.[dir] ?? null;
    p.classList.toggle("wall", !c);
    p.classList.toggle("rec", !!c?.recommended);
    p.classList.remove("lit");
    const ar = document.createElement("span");
    ar.className = "ar";
    ar.textContent = ARROW[dir];
    const tx = document.createElement("span");
    tx.className = "tx";
    tx.textContent = c ? c.label : "—";
    p.replaceChildren(ar, tx);
    p.setAttribute("aria-label", c ? `${DIR_JA[dir]}スワイプ: ${c.label}${c.recommended ? "（推奨）" : ""}` : `${DIR_JA[dir]}: 選択肢なし`);
    p.hidden = !card;
  }
}

/** The floating capsule dock: 戻す · 辞書 · 分からん · コメント (switching + confirm live inside #card). */
function syncDockControls(): void {
  const card = state.current();
  const dockUndo = $("dockUndo") as HTMLButtonElement;
  const dockComment = $("openNoteDock") as HTMLButtonElement;

  const canUndo = undoQ.pendingCount() > 0;
  dockUndo.disabled = !canUndo;
  dockUndo.setAttribute("aria-disabled", String(!canUndo));

  if (!card) {
    dockComment.disabled = true;
    dockComment.dataset.hasNote = "false";
    dockComment.setAttribute("aria-label", "コメント：決定にひとこと添える");
    return;
  }
  const hasNote = uiOf(card).note.trim().length > 0;
  dockComment.disabled = false;
  dockComment.dataset.hasNote = String(hasNote);
  dockComment.setAttribute("aria-label", hasNote ? "コメント（下書きあり）：決定にひとこと添える" : "コメント：決定にひとこと添える");
}

/** Enables desktop mouse drag-to-scroll on horizontal media strips while suppressing click after >6px drag. */
function attachDragScroll(container: HTMLElement): void {
  if (container.dataset.dragScrollBound === "1") return;
  container.dataset.dragScrollBound = "1";
  let down = false;
  let startX = 0;
  let startLeft = 0;
  let dragged = false;
  let suppressClick = false;
  let pid = -1;

  container.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button.cm-audio-play, button.cm-tile-open-audio, input")) return;
    down = true;
    dragged = false;
    suppressClick = false;
    startX = e.clientX;
    startLeft = container.scrollLeft;
    pid = e.pointerId;
  });
  container.addEventListener("pointermove", (e) => {
    if (!down || e.pointerId !== pid) return;
    const dx = e.clientX - startX;
    if (!dragged && Math.abs(dx) > 6) {
      dragged = true;
      container.classList.add("is-dragging");
      try {
        container.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    if (dragged) {
      e.preventDefault();
      container.scrollLeft = startLeft - dx;
    }
  });
  const end = (e: PointerEvent) => {
    if (!down || e.pointerId !== pid) return;
    down = false;
    container.classList.remove("is-dragging");
    if (dragged) {
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 60);
    }
    dragged = false;
  };
  container.addEventListener("pointerup", end);
  container.addEventListener("pointercancel", end);
  container.addEventListener(
    "click",
    (e) => {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
}
attachDragScroll($("fsStrip"));
function renderCard(card: Card | undefined): void {
  cancelActiveHold?.();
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
  cardEl.setAttribute("aria-label", `${card.botName} #${card.itemNumber} ${card.title}。タップまたはスワイプで決裁`);
  cardEl.replaceChildren();
  const media = card.media[0];
  renderCardContent(cardEl, card, uiOf(card), card.media.length === 1 && media ? renderMedia(media) : null, state.filteredPosition());
  const strip = cardEl.querySelector<HTMLElement>(".card-media-strip");
  if (strip) attachDragScroll(strip);
  cardUnder.classList.toggle("text", card.media.length === 0);
  arena.classList.toggle("text-card", card.media.length === 0);
  bindInCardConfirm();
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
  const empty = !state.current();
  qzEl.hidden = !empty || !loaded;
  if (!empty) return;
  $("qzDone").textContent = String(state.processed);
  $("qzCombo").textContent = String(state.maxCombo);
  $("qzSub").textContent = state.filterBot
    ? `${state.filterBot} の判断待ちはゼロです。`
    : `Orca の判断待ちはすべて片付きました。${awaitingBot ? `（送った ${awaitingBot} 件は Bot の受け取り待ち）` : ""}`;
  const faces = (state.filterBot ? state.bots.filter((b) => b.name === state.filterBot) : state.bots).slice(0, 6);
  $("qzBots").replaceChildren(...faces.map((b) => avatarImg(b.name, "bot-av-qz")));
}

let loaded = false;
let awaitingBot = 0;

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
  cancelActiveHold?.();
  app.dataset.mode = "live";
  $("qCount").textContent = String(state.remaining());
  syncSettingsUi();
  renderLedBar();
  const card = state.current();
  renderPills(card);
  if (!busy) renderCard(card);
  renderQueueZero();
  syncDockControls();
}

// ---------------------------------------------------------------------------
// Drag visuals
// ---------------------------------------------------------------------------
function clearDragUi(): void {
  arena.classList.remove("dragging");
  for (const d of DIRECTIONS) {
    glows[d].style.opacity = "0";
    glows[d].classList.remove("wall");
    pills[d].classList.remove("lit");
  }
  spotlight.hidden = true;
}

function showSpotlight(dir: Direction, c: ChoiceOption, view: DragView, card: Card): void {
  const seq = isSequence(card) ? `問い ${uiOf(card).step + 1}/${card.questions.length} · ` : "";
  const hold = needsHold(c) ? " · 長押しで確定" : "";
  spotlight.hidden = false;
  spotlight.style.setProperty("--sp", DIR_COLOR[dir]);
  spotlight.classList.toggle("bottom", dir === "up");
  spotlight.classList.toggle("locked", view.locked);
  $("spArrow").textContent = ARROW[dir];
  $("spKind").textContent = seq + (c.kind === "reply" ? (c.recommended ? "推奨" : `選択肢 ${(c.replyIndex ?? 0) + 1}`) : "固定") + hold;
  const last = !isSequence(card) || uiOf(card).step >= card.questions.length - 1;
  $("spState").textContent = view.locked ? (last ? "離して決裁" : "離して次の問いへ") : "もう少し";
  $("spLabel").textContent = c.label;
  $("spDetail").textContent = c.detail ?? "";
  $("spDetail").hidden = !c.detail;
  ($("spMeter") as HTMLElement).style.transform = `scaleX(${view.progress})`;
  spotlight.setAttribute("aria-label", `${DIR_JA[dir]}: ${c.label}${view.locked ? "（離すと決裁）" : ""}`);
  spotlight.dataset.dir = dir;
  spotlight.dataset.cardId = card.id;
}

function showWallBump(dir: Direction, inFs: boolean): void {
  const r = inFs ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight } : arena.getBoundingClientRect();
  wallBump.hidden = false;
  wallBump.dataset.dir = dir;
  wallBump.style.left = "";
  wallBump.style.top = "";
  wallBump.style.transform = "";
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const pos: Record<Direction, [number, number]> = {
    up: [cx, r.top + 27],
    down: [cx, r.top + r.height - 27],
    left: [r.left + 16, cy],
    right: [r.left + r.width - 16, cy],
  };
  wallBump.classList.toggle("vert", dir === "left" || dir === "right");
  const [x, y] = pos[dir];
  wallBump.style.left = `${x}px`;
  wallBump.style.top = `${y}px`;
  wallBump.style.transform = "translate(-50%, -50%)";
  wallBump.setAttribute("aria-label", `${DIR_JA[dir]}は選択肢なし`);
  window.clearTimeout(bumpTimer);
}
let bumpTimer = 0;
function hideWallBumpSoon(): void {
  window.clearTimeout(bumpTimer);
  bumpTimer = window.setTimeout(() => (wallBump.hidden = true), 450);
}

function applyDrag(ev: Extract<GestureEvent, { kind: "drag" }>, card: Card, inFs: boolean): void {
  const { view } = ev;
  arena.classList.add("dragging");
  if (inFs) fs.setStage(view.x, view.y, view.wall ? 0 : view.x * 0.02, false);
  else {
    cardEl.style.transition = "none";
    cardEl.style.transform = `translate(${view.x}px, ${view.y}px) rotate(${view.wall ? 0 : view.x * 0.05}deg)`;
  }
  cardEl.dataset.dragX = view.x.toFixed(1);
  cardEl.dataset.dragY = view.y.toFixed(1);
  for (const d of DIRECTIONS) {
    const on = d === view.dir;
    glows[d].classList.toggle("wall", on && view.wall);
    glows[d].style.opacity = on ? (view.wall ? "0.8" : String(Math.min(1, view.progress * 1.1))) : "0";
    pills[d].classList.toggle("lit", on && view.locked);
  }
  const c = choicesOf(card)?.[view.dir] ?? null;
  if (c && !view.wall) showSpotlight(view.dir, c, view, card);
  else spotlight.hidden = true;
  if (!view.wall && !wallBump.hidden) hideWallBumpSoon();
  if (ev.lockChanged) fx.lockTick();
  if (ev.bump) {
    fx.wallThud();
    showWallBump(view.dir, inFs);
  }
}

function snapBack(inFs: boolean, wall: boolean): void {
  clearDragUi();
  hideWallBumpSoon();
  if (inFs) fs.setStage(0, 0, 0, true);
  else {
    cardEl.style.transition = wall ? "transform .36s cubic-bezier(.3,1.7,.45,1)" : "transform .22s cubic-bezier(.2,.8,.2,1)";
    cardEl.style.transform = "";
  }
  delete cardEl.dataset.dragX;
  delete cardEl.dataset.dragY;
}

// ---------------------------------------------------------------------------
// Decisions + Direct Confirm (650ms Hold for Irreversible, Instant Tap for Reversible)
// ---------------------------------------------------------------------------
function flyOut(el: HTMLElement, dir: Direction, inFs: boolean, done: () => void): void {
  const fxX = dir === "left" ? -1 : dir === "right" ? 1 : 0;
  const fxY = dir === "up" ? -1 : dir === "down" ? 1 : 0;
  const dist = Math.max(window.innerWidth, window.innerHeight) * 1.1;
  if (inFs) fs.setStage(fxX * dist, fxY * dist, fxX * 14, true);
  else {
    el.style.transition = "transform .24s cubic-bezier(.4,0,.8,.4), opacity .24s";
    el.style.transform = `translate(${fxX * dist}px, ${fxY * dist}px) rotate(${fxX * 22}deg)`;
  }
  window.setTimeout(done, 240);
}

function commit(dir: Direction, inFs: boolean): void {
  const card = state.current();
  if (!card || busy) return;
  const choice = choicesOf(card)?.[dir];
  if (!choice) return;
  const ui = uiOf(card);
  pickAnswer(card, { q: ui.step, dir }, dir, inFs, false);
}

function pickAnswer(card: Card, pick: AnswerPick, flyDir: Direction, inFs: boolean, alreadyHeld = false): void {
  const ui = uiOf(card);
  ui.armedMore = null;
  if (isSequence(card)) {
    ui.picks[ui.step] = pick;
    ui.picks.length = card.questions.length;
    if (ui.step < card.questions.length - 1) {
      ui.step += 1;
      snapBack(inFs, false);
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
    snapBack(inFs, false);
    if (inFs) fs.close();
    openHold(card, picks, flyDir);
    return;
  }
  deliver(card, picks, flyDir, inFs, hardPicks.length > 0 && alreadyHeld);
}

function deliver(card: Card, picks: AnswerPick[], dir: Direction, inFs: boolean, held: boolean): void {
  cancelActiveHold?.();
  if (busy || state.current() !== card || picks.length === 0) return;
  const entry = state.take("decide", dir);
  if (!entry) return;
  busy = true;
  clearDragUi();
  const ui = uiOf(card);
  const lastChoice = choiceForPick(card, picks[picks.length - 1]!)!;
  const s = stampFor(lastChoice);
  const multi = picks.length > 1 ? `${picks.length} 問まとめて` : null;
  const source = inFs ? $("fsFrame") : cardEl;
  fx.decision(dir, s.text, { combo: state.combo, source: dir === "left" ? source : null, ...(multi ?? s.sub ? { sub: (multi ?? s.sub)! } : {}) });
  if (dir === "left") source.style.opacity = "0";
  const payload: DecisionPayload = {
    cardId: card.id,
    botName: card.botName,
    itemNumber: card.itemNumber,
    mode: "live",
    confirmLive: true,
  };
  if (picks.length === 1 && picks[0]!.q === 0 && picks[0]!.dir) payload.direction = picks[0]!.dir;
  else payload.answers = picks;
  if (held) payload.confirmIrreversible = true;
  if (ui.note.trim()) payload.note = ui.note.trim();
  const what = multi ?? (s.sub ? `「${s.sub}」` : "");
  entry.pendingId = undoQ.schedule({ kind: "decide", path: "/api/decide", body: payload, entry, label: `${s.text.replace(/!+$/, "")}${what ? ` ${what}` : ""}${payload.note ? "＋ひとこと" : ""} → ${card.botName} #${card.itemNumber}` });
  render();
  flyOut(source, dir, inFs, () => {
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

// 650ms hold-to-confirm controller for the in-card .card-confirm-bar ([data-hold-confirm="card"]).
// Irreversible direct confirmation requires deliberate 650ms hold on pointerdown/keydown;
// reversible confirmation (and sequence step advance / summary-review) triggers strictly on click.
let activeHoldBtn: HTMLElement | null = null;
let directHoldStart = 0;
let directHoldRaf = 0;
let cancelActiveHold: (() => void) | null = null;

function cancelDirectHold(): void {
  fx.holdStop();
  cancelAnimationFrame(directHoldRaf);
  directHoldRaf = 0;
  directHoldStart = 0;
  if (activeHoldBtn) {
    activeHoldBtn.classList.remove("is-holding");
    const sweep = activeHoldBtn.querySelector<HTMLElement>(".hold-sweep");
    if (sweep) sweep.style.transform = "scaleX(0)";
    activeHoldBtn = null;
  }
  cancelActiveHold = null;
}

function attachDirectConfirm(btn: HTMLButtonElement): void {
  let suppressNextPointerClick = false;
  let suppressNextKeyboardClick = false;
  let pointerDownCardId: string | null = null;
  let activePointerId: number | null = null;
  let keyClearTimer = 0;

  const startHoldGesture = (e: Event, source: "pointer" | "keyboard") => {
    const card = state.current();
    if (!card || busy || !btn.isConnected) return;
    const ui = uiOf(card);
    const sel = selectedOptionFor(card, ui);
    if (!sel) return;
    if (confirmModeFor(card, ui) !== "direct-hold") return;

    e.preventDefault();
    cancelDirectHold();
    activeHoldBtn = btn;
    cancelActiveHold = cancelDirectHold;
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
        const cur = state.current();
        if (cur && cur.id === card.id) {
          pickAnswer(cur, sel.pick, sel.dir ?? "right", false, true);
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
      const card = state.current();
      if (card && !busy && !btn.disabled && confirmModeFor(card, uiOf(card)) === "direct-hold") {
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
    const card = state.current();
    if (!card || busy || btn.disabled) {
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
      const card = state.current();
      if (!card || downId === null || downId !== card.id) {
        e.preventDefault();
        return;
      }
    }
    const card = state.current();
    if (!card || busy || !btn.isConnected) return;
    const ui = uiOf(card);
    const sel = selectedOptionFor(card, ui);
    if (!sel) return;
    if (confirmModeFor(card, ui) === "direct-hold") return;
    pickAnswer(card, sel.pick, sel.dir ?? "right", false, false);
  });
  btn.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    window.clearTimeout(keyClearTimer);
    suppressNextKeyboardClick = false;
    const card = state.current();
    if (card && !busy && confirmModeFor(card, uiOf(card)) === "direct-hold") {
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

function bindInCardConfirm(): void {
  const btn = cardEl.querySelector<HTMLButtonElement>("[data-hold-confirm='card']");
  if (btn) attachDirectConfirm(btn);
}

function navigateCard(delta: -1 | 1): void {
  cancelActiveHold?.();
  stopInlineAudio();
  if (busy) return;
  if (!state.stepCard(delta)) return;
  fx.lockTick();
  fx.vibrate(6);
  render();
}

// ---------------------------------------------------------------------------
// Card buttons (routed from the gesture tracker's tap, or keyboard click)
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
      if (!(btn as HTMLButtonElement).disabled) navigateCard(-1);
      break;
    case "next-card":
      if (!(btn as HTMLButtonElement).disabled) navigateCard(1);
      break;
    case "open-media": {
      const idx = Number(btn.dataset.mediaIdx ?? "0");
      openViewer(card, Number.isFinite(idx) ? idx : 0);
      break;
    }
    case "inline-audio": {
      const tile = btn.closest<HTMLElement>(".cm-tile");
      const audio = tile?.querySelector<HTMLAudioElement>("audio[data-inline-audio]");
      if (!audio) break;
      if (audio.paused || audio.ended) {
        stopInlineAudio(audio);
        void audio.play().catch(() => {});
      } else {
        audio.pause();
      }
      break;
    }
    case "term-known": {
      const word = btn.dataset.word;
      if (word) void lexOp("known", word);
      break;
    }
    case "back":
      if (ui.step > 0) {
        ui.step -= 1;
        render();
      }
      break;
    case "select-opt": {
      const q = Number(btn.dataset.q ?? ui.step);
      const dir = btn.dataset.dir as Direction | undefined;
      const moreRaw = btn.dataset.more;
      const pick: AnswerPick = moreRaw !== undefined ? { q, more: Number(moreRaw) } : { q, dir: dir ?? "right" };
      ui.selected[ui.step] = pick;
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
  const stripBtn = target.closest<HTMLElement>(".card-media-strip [data-tap]");
  if (stripBtn) {
    cardAction(stripBtn);
    return;
  }
  if (cardEl.dataset.overflow === "true") {
    const scrollBtn = target.closest<HTMLElement>(".card-scroll [data-tap]");
    if (scrollBtn) {
      cardAction(scrollBtn);
      return;
    }
  }
  if (e.detail !== 0) return;
  const btn = target.closest<HTMLElement>("[data-tap]");
  if (btn) cardAction(btn);
});

// ---------------------------------------------------------------------------
// Sheets: Settings, 原文 (layer 3), 押さえて確定, 分からん, 用語辞書
// ---------------------------------------------------------------------------
const settingsBackdrop = $("settingsBackdrop");
const origBackdrop = $("origBackdrop");
const holdBackdrop = $("holdBackdrop");
const clarifyBackdrop = $("clarifyBackdrop");
const lexBackdrop = $("lexBackdrop");

function modalSheetOpen(): boolean {
  return !origBackdrop.hidden || !holdBackdrop.hidden || !clarifyBackdrop.hidden || !lexBackdrop.hidden;
}
function sheetOpen(): boolean {
  return !settingsBackdrop.hidden || modalSheetOpen();
}
function showSheet(b: HTMLElement): void {
  const wasHidden = b.hidden;
  b.hidden = false;
  if (wasHidden) fx.sheetOpen();
  markBackdropOpened(b);
  if (b === settingsBackdrop) document.body.classList.add("settings-open");
  else document.body.classList.add("sheet-open");
}
function hideSheet(b: HTMLElement): void {
  b.hidden = true;
  if (b === settingsBackdrop) {
    $("openSettings").setAttribute("aria-expanded", "false");
    $("openSettings").classList.remove("is-active");
    document.body.classList.remove("settings-open");
  }
  if (!modalSheetOpen() && !drawer.isOpen) document.body.classList.remove("sheet-open");
}

// ---- Settings Sheet: 5 color schemes + Custom (4 verbatim colors per polarity) · mode · density · sound ----
function currentPrefs(): ThemePrefs {
  return window.swipedeckPrefs?.get() ?? { ...DEFAULT_PREFS, custom: cloneCustomStore(DEFAULT_CUSTOM_THEME), customEdited: {} };
}

type CustomBaseKey = "canvas" | "card" | "text" | "accent";
const CUSTOM_BASE_KEYS: readonly CustomBaseKey[] = ["canvas", "card", "text", "accent"];
const capKey = (k: string) => k[0]!.toUpperCase() + k.slice(1);

/** Contrast pill copy: inkPrimary on card, e.g. "対比 16.4:1 AAA" / "対比 2.1:1 低め". */
function contrastBadge(ratio: number): { text: string; grade: "aaa" | "aa" | "low" } {
  const r = `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1`;
  if (ratio >= 7) return { text: `対比 ${r} AAA`, grade: "aaa" };
  if (ratio >= 4.5) return { text: `対比 ${r} AA`, grade: "aa" };
  return { text: `対比 ${r} 低め`, grade: "low" };
}

function setColorPair(colorEl: HTMLInputElement, hexEl: HTMLInputElement, hex: string): void {
  // Never fight the native picker or a half-typed code while the user is in it.
  if (document.activeElement !== colorEl) colorEl.value = hex.toLowerCase();
  if (document.activeElement !== hexEl) {
    hexEl.value = hex;
    hexEl.closest(".cs-field")?.classList.remove("is-invalid");
  }
  const swatch = colorEl.closest<HTMLElement>(".cs-color");
  swatch?.style.setProperty("--swatch", hex);
}

function syncCustomPanel(prefs: ThemePrefs): void {
  const panel = $("customSchemePanel");
  panel.hidden = prefs.scheme !== "custom";
  const c = prefs.custom[prefs.mode];
  for (const key of CUSTOM_BASE_KEYS) {
    setColorPair($(`custom${capKey(key)}Color`) as HTMLInputElement, $(`custom${capKey(key)}Hex`) as HTMLInputElement, c[key]);
  }
  $("customGuardToggle").setAttribute("aria-checked", String(c.autoGuard));
  const pal = window.swipedeckPrefs?.resolvePalette({ ...prefs, scheme: "custom" });
  if (pal) {
    const badge = contrastBadge(contrastRatio(pal.inkPrimary, pal.card));
    const el = $("customContrastBadge");
    el.textContent = badge.text;
    el.dataset.grade = badge.grade;
  }
  let overrides = 0;
  for (const key of CUSTOM_ADV_KEYS) {
    const own = c[key] ?? null;
    if (own) overrides++;
    const effective = own ?? pal?.[key] ?? "#808080";
    const item = panel.querySelector<HTMLElement>(`[data-adv-item="${key}"]`)!;
    item.dataset.auto = String(!own);
    const colorEl = panel.querySelector<HTMLInputElement>(`[data-adv-color="${key}"]`)!;
    const hexEl = panel.querySelector<HTMLInputElement>(`[data-adv-hex="${key}"]`)!;
    if (document.activeElement !== colorEl) colorEl.value = effective.toLowerCase();
    colorEl.closest<HTMLElement>(".cs-color")?.style.setProperty("--swatch", effective);
    if (document.activeElement !== hexEl) hexEl.value = effective;
    hexEl.placeholder = effective;
    const clear = panel.querySelector<HTMLButtonElement>(`[data-adv-clear="${key}"]`)!;
    clear.hidden = !own;
    clear.disabled = !own;
  }
  const count = $("customAdvCount");
  count.textContent = overrides ? `${overrides} 件` : "自動";
  count.dataset.active = String(overrides > 0);
}

function syncSettingsUi(): void {
  const prefs = currentPrefs();
  const modeLabel = prefs.mode.toUpperCase();
  $("settingsPresetMeta").textContent = isPresetScheme(prefs.scheme)
    ? `${getSchemeSpec(prefs.scheme).code} ${getSchemeSpec(prefs.scheme).label} · ${modeLabel}`
    : `Custom · ${modeLabel}`;

  document.querySelectorAll<HTMLElement>("[data-scheme-opt]").forEach((el) => {
    const on = el.dataset.schemeOpt === prefs.scheme;
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll<HTMLElement>("[data-mode-opt]").forEach((el) => {
    const on = el.dataset.modeOpt === prefs.mode;
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll<HTMLElement>("[data-density-opt]").forEach((el) => {
    const on = el.dataset.densityOpt === prefs.density;
    el.setAttribute("aria-checked", String(on));
    el.tabIndex = on ? 0 : -1;
  });
  syncCustomPanel(prefs);

  const soundBtn = $("settingsSound");
  soundBtn.setAttribute("aria-checked", String(prefs.sound));
  $("settingsSoundLabel").textContent = prefs.sound ? "ON" : "OFF";
  fx.soundOn = prefs.sound;
  if (!prefs.sound) fx.holdStop();

  const cardTerms = state.current()?.layers.terms.length ?? 0;
  const totalLex = lexEntries.length || cardTerms;
  $("settingsLexCount").textContent = `${totalLex}語`;
}

function selectScheme(id: ColorSchemeId): void {
  const prefs = currentPrefs();
  if (id === "custom" && prefs.scheme !== "custom" && isPresetScheme(prefs.scheme)) {
    // First trip into Custom: every polarity the user has not made their own starts from the preset
    // they are looking at, so switching into Custom keeps the current deck.
    const seed: { light?: CustomModePalette; dark?: CustomModePalette } = {};
    for (const m of ["light", "dark"] as const) if (!prefs.customEdited?.[m]) seed[m] = presetToCustomPalette(prefs.scheme, m);
    window.swipedeckPrefs?.set({ scheme: "custom", custom: seed });
  } else {
    window.swipedeckPrefs?.set({ scheme: id });
  }
}

/** Live customizer edit on the ACTIVE polarity: instant (no transition), persisted and marked as the user's own. */
function editCustom(patch: Partial<CustomModePalette>, animate = false): void {
  const mode = currentPrefs().mode;
  window.swipedeckPrefs?.set({ scheme: "custom", custom: { [mode]: patch }, customEdited: { [mode]: true } }, { animate });
}

function openSettings(): void {
  syncSettingsUi();
  $("openSettings").setAttribute("aria-expanded", "true");
  $("openSettings").classList.add("is-active");
  showSheet(settingsBackdrop);
}

$("openSettings").addEventListener("click", () => {
  if (!settingsBackdrop.hidden) hideSheet(settingsBackdrop);
  else openSettings();
});
$("settingsClose").addEventListener("click", () => hideSheet(settingsBackdrop));
bindBackdropDismiss(settingsBackdrop, () => hideSheet(settingsBackdrop));

$("schemeGrid").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-scheme-opt]");
  if (!btn?.dataset.schemeOpt) return;
  selectScheme(btn.dataset.schemeOpt as ColorSchemeId);
  fx.lockTick();
});
$("schemeGrid").addEventListener("keydown", (e) => {
  const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  const step = keys[e.key];
  if (!step) return;
  e.preventDefault();
  const opts = [...document.querySelectorAll<HTMLElement>("[data-scheme-opt]")];
  const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
  const next = opts[(at + step + opts.length) % opts.length]!;
  selectScheme(next.dataset.schemeOpt as ColorSchemeId);
  next.focus();
});

// Base colors: picker -> live; hex text -> live on a valid 6-hex match, normalized on change / blur,
// reverted to the stored hex when left invalid.
function wireHexInput(hexEl: HTMLInputElement, apply: (hex: string) => void, stored: () => string): void {
  const field = hexEl.closest(".cs-field") ?? hexEl.closest(".cs-adv-ctrl");
  hexEl.addEventListener("input", () => {
    const raw = hexEl.value.trim().replace(/^#/, "");
    const ok = /^[0-9a-fA-F]{6}$/.test(raw);
    field?.classList.toggle("is-invalid", raw.length >= 6 && !ok);
    if (ok) apply(`#${raw.toUpperCase()}`);
  });
  const commit = () => {
    const hex = parseStrictHex(hexEl.value);
    field?.classList.remove("is-invalid");
    if (hex && hex !== stored()) apply(hex);
    hexEl.value = hex ?? stored();
    syncSettingsUi();
  };
  hexEl.addEventListener("change", commit);
  hexEl.addEventListener("blur", commit);
  hexEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      hexEl.blur();
    }
  });
}

for (const key of CUSTOM_BASE_KEYS) {
  const colorEl = $(`custom${capKey(key)}Color`) as HTMLInputElement;
  const hexEl = $(`custom${capKey(key)}Hex`) as HTMLInputElement;
  const fromPicker = () => editCustom({ [key]: colorEl.value.toUpperCase() });
  colorEl.addEventListener("input", fromPicker);
  colorEl.addEventListener("change", fromPicker);
  wireHexInput(hexEl, (hex) => editCustom({ [key]: hex }), () => currentPrefs().custom[currentPrefs().mode][key]);
}

for (const key of CUSTOM_ADV_KEYS) {
  const colorEl = document.querySelector<HTMLInputElement>(`[data-adv-color="${key}"]`)!;
  const hexEl = document.querySelector<HTMLInputElement>(`[data-adv-hex="${key}"]`)!;
  const fromPicker = () => editCustom({ [key]: colorEl.value.toUpperCase() } as Partial<CustomModePalette>);
  colorEl.addEventListener("input", fromPicker);
  colorEl.addEventListener("change", fromPicker);
  wireHexInput(
    hexEl,
    (hex) => editCustom({ [key]: hex } as Partial<CustomModePalette>),
    () => {
      const prefs = currentPrefs();
      return prefs.custom[prefs.mode][key] ?? window.swipedeckPrefs?.resolvePalette(prefs)[key] ?? "#808080";
    },
  );
}

$("customSchemePanel").addEventListener("click", (e) => {
  const clear = (e.target as HTMLElement).closest<HTMLElement>("[data-adv-clear]");
  if (!clear?.dataset.advClear) return;
  editCustom({ [clear.dataset.advClear as CustomAdvKey]: null } as Partial<CustomModePalette>, true);
  fx.lockTick();
});

$("customGuardToggle").addEventListener("click", () => {
  const prefs = currentPrefs();
  editCustom({ autoGuard: !prefs.custom[prefs.mode].autoGuard }, true);
  fx.lockTick();
});

$("customCopyPreset").addEventListener("change", (e) => {
  const sel = e.target as HTMLSelectElement;
  const id = sel.value;
  sel.selectedIndex = 0;
  if (!isPresetScheme(id)) return;
  editCustom(presetToCustomPalette(id, currentPrefs().mode), true);
  fx.lockTick();
});

$("customSchemeReset").addEventListener("click", () => {
  const mode = currentPrefs().mode;
  const def = DEFAULT_CUSTOM_THEME[mode];
  window.swipedeckPrefs?.set({
    scheme: "custom",
    custom: { [mode]: { ...def, border: null, optionBg: null, optionSelectedBg: null, dockBg: null } },
    customEdited: { [mode]: false },
  });
  fx.lockTick();
});

$("modeSeg").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-mode-opt]");
  if (!btn?.dataset.modeOpt) return;
  window.swipedeckPrefs?.set({ mode: btn.dataset.modeOpt as ThemeMode });
  fx.lockTick();
});

$("densitySeg").addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-density-opt]");
  if (!btn?.dataset.densityOpt) return;
  window.swipedeckPrefs?.set({ density: btn.dataset.densityOpt as DensityMode });
  fx.lockTick();
});

/** Roving-tabIndex radiogroup arrows (same model as #schemeGrid): moves focus and selects. */
function wireRadioArrows(groupId: string, optSelector: string, select: (opt: HTMLElement) => void): void {
  $(groupId).addEventListener("keydown", (e) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const step = keys[e.key];
    if (!step) return;
    e.preventDefault();
    const opts = [...$(groupId).querySelectorAll<HTMLElement>(optSelector)];
    const at = Math.max(0, opts.findIndex((o) => o.getAttribute("aria-checked") === "true"));
    const next = opts[(at + step + opts.length) % opts.length]!;
    select(next);
    next.focus();
  });
}
wireRadioArrows("modeSeg", "[data-mode-opt]", (opt) => {
  window.swipedeckPrefs?.set({ mode: opt.dataset.modeOpt as ThemeMode });
  fx.lockTick();
});
wireRadioArrows("densitySeg", "[data-density-opt]", (opt) => {
  window.swipedeckPrefs?.set({ density: opt.dataset.densityOpt as DensityMode });
  fx.lockTick();
});

$("settingsSound").addEventListener("click", () => {
  const cur = window.swipedeckPrefs?.get().sound ?? fx.soundOn;
  const next = !cur;
  fx.soundOn = next;
  window.swipedeckPrefs?.set({ sound: next });
  if (next) {
    void fx.preload();
    fx.lockTick();
  } else {
    fx.holdStop();
  }
});

$("settingsOpenLexicon").addEventListener("click", () => {
  hideSheet(settingsBackdrop);
  openLexicon();
});

// ---- Original Sheet ----
function openOriginal(card: Card): void {
  $("origTitle").textContent = `${card.botName} #${card.itemNumber} の原文`;
  setSheetAvatar(document.querySelector("#origSheet > .dr-head"), card.botName);
  renderOriginal($("origBody"), card);
  ($("origBody") as HTMLElement).scrollTop = 0;
  showSheet(origBackdrop);
}
$("origClose").addEventListener("click", () => hideSheet(origBackdrop));
bindBackdropDismiss(origBackdrop, () => hideSheet(origBackdrop));

// ---- Hold-to-Confirm Sheet (for swipe / keyboard onto irreversible choice) ----
let holdCtx: { card: Card; picks: AnswerPick[]; dir: Direction } | null = null;
let holdStart = 0;
let holdRaf = 0;
let holdPointerId: number | null = null;
const holdBtn = $("holdBtn");
const holdFill = $("holdFill");

function openHold(card: Card, picks: AnswerPick[], dir: Direction): void {
  holdCtx = { card, picks, dir };
  const list = $("holdList");
  list.replaceChildren();
  for (const p of picks) {
    const c = choiceForPick(card, p);
    if (!c) continue;
    const li = document.createElement("li");
    li.className = needsHold(c) ? "hard" : "";
    const prompt = card.questions[p.q]?.prompt;
    const b = document.createElement("b");
    b.textContent = c.label;
    li.appendChild(b);
    if (picks.length > 1 && prompt) {
      const sm = document.createElement("small");
      sm.textContent = prompt;
      li.prepend(sm);
    }
    if (needsHold(c)) {
      const w = document.createElement("span");
      w.className = "why";
      w.textContent = `戻せない: ${c.plain!.why}`;
      li.appendChild(w);
    }
    list.appendChild(li);
  }
  const note = uiOf(card).note;
  $("holdNote").hidden = !note;
  $("holdNote").textContent = note ? `ひとこと: ${note}` : "";
  resetHold();
  fx.wallThud();
  showSheet(holdBackdrop);
}
function resetHold(): void {
  fx.holdStop();
  cancelAnimationFrame(holdRaf);
  holdStart = 0;
  holdPointerId = null;
  holdFill.style.transform = "scaleX(0)";
  holdBtn.dataset.state = "idle";
  $("holdBtnText").textContent = `長押しで確定（${(HOLD_MS / 1000).toFixed(2)} 秒）`;
}
function closeHold(): void {
  resetHold();
  holdCtx = null;
  hideSheet(holdBackdrop);
}
function startHold(): void {
  if (!holdCtx || holdStart) return;
  holdStart = performance.now();
  holdBtn.dataset.state = "holding";
  $("holdBtnText").textContent = "そのまま押さえて…";
  fx.holdStart(HOLD_MS);
  fx.vibrate(10);
  const tick = () => {
    if (!holdStart || !holdCtx) return;
    const t = Math.min(1, (performance.now() - holdStart) / HOLD_MS);
    holdFill.style.transform = `scaleX(${t})`;
    if (t >= 1) {
      const ctx = holdCtx;
      closeHold();
      fx.vibrate([20, 30, 40]);
      deliver(ctx.card, ctx.picks, ctx.dir, false, true);
      return;
    }
    holdRaf = requestAnimationFrame(tick);
  };
  holdRaf = requestAnimationFrame(tick);
}
function stopHold(): void {
  if (!holdStart) return;
  resetHold();
  $("holdBtnText").textContent = "最後まで押さえてください";
}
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
holdBtn.addEventListener("pointerup", (e) => {
  if (holdPointerId !== null && e.pointerId !== holdPointerId) return;
  holdPointerId = null;
  stopHold();
});
holdBtn.addEventListener("pointercancel", (e) => {
  if (holdPointerId !== null && e.pointerId !== holdPointerId) return;
  holdPointerId = null;
  stopHold();
});
holdBtn.addEventListener("lostpointercapture", (e) => {
  if (holdPointerId !== null && e.pointerId !== holdPointerId) return;
  holdPointerId = null;
  stopHold();
});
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

function submitComment(text: string, chips: string[]): void {
  const card = state.current();
  if (!card) return;
  const inFs = fs.isOpen;
  const entry = state.take("comment", null);
  if (!entry) return;
  fx.stamp("コメント送信", "var(--ink-primary)", chips[0] ?? text.slice(0, 24));
  fx.tone("slam");
  fx.tone("combo", state.combo);
  fx.vibrate(24);
  const body: CommentPayload = {
    cardId: card.id,
    botName: card.botName,
    itemNumber: card.itemNumber,
    text,
    chips,
    mode: "live",
    confirmLive: true,
  };
  entry.pendingId = undoQ.schedule({ kind: "comment", path: "/api/comment", body, entry, label: `コメント → ${card.botName} #${card.itemNumber}` });
  if (inFs) fs.close();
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

// ---------------------------------------------------------------------------
// Undo toast
// ---------------------------------------------------------------------------
let toastRaf = 0;
function updateToast(): void {
  const p = undoQ.latestPending();
  if (!p) {
    setToastHidden(true);
    cancelAnimationFrame(toastRaf);
    return;
  }
  setToastHidden(false);
  toast.dataset.pendingId = String(p.id);
  toast.dataset.mode = p.payload.body.mode;
  const cut = p.payload.label.lastIndexOf("→");
  const to = cut >= 0 ? p.payload.label.slice(cut + 1).trim() : p.payload.body.botName;
  const what = cut >= 0 ? p.payload.label.slice(0, cut).trim() : p.payload.label;
  const head = document.createElement("b");
  head.textContent = `${to} へ送信予定`;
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
  toast.setAttribute("aria-label", `送信待ち: ${p.payload.label}${n > 1 ? `（ほか ${n - 1} 件）` : ""}`);
  cancelAnimationFrame(toastRaf);
  const tick = () => {
    const cur = undoQ.latestPending();
    if (!cur) {
      setToastHidden(true);
      return;
    }
    const left = Math.max(0, cur.deadline - Date.now());
    const secs = `あと ${Math.ceil(left / 1000)} 秒`;
    const el = $("undoSecs");
    if (el.textContent !== secs) el.textContent = secs;
    ($("undoBar") as HTMLElement).style.transform = `scaleX(${left / undoQ.delayMs})`;
    toastRaf = requestAnimationFrame(tick);
  };
  tick();
}

// ---------------------------------------------------------------------------
// Pointer binding
// ---------------------------------------------------------------------------
/** Per-gesture facts for tap recovery: travel high-water mark, duration and release point. */
interface PointerInfo {
  maxTravel: number;
  durationMs: number;
  x: number;
  y: number;
}

function bindPointer(el: HTMLElement, tracker: GestureTracker, handle: (ev: GestureEvent, downTarget: HTMLElement | null, info: PointerInfo) => void): void {
  let downTarget: HTMLElement | null = null;
  const live = new Map<number, { x: number; y: number; t: number; max: number }>();
  const infoOf = (e: PointerEvent, end: boolean): PointerInfo => {
    const p = live.get(e.pointerId);
    if (p) p.max = Math.max(p.max, Math.hypot(e.clientX - p.x, e.clientY - p.y));
    const info = { maxTravel: p?.max ?? 0, durationMs: p ? e.timeStamp - p.t : 0, x: e.clientX, y: e.clientY };
    if (end) live.delete(e.pointerId);
    return info;
  };
  el.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-act='prev-card'], [data-act='next-card']")) cancelActiveHold?.();
    // Multi-media strip inside a card handles native horizontal scroll + tile taps without hijacking card swipe.
    if (el === cardEl && target.closest(".card-media-strip")) return;
    // Links (inline or the .card-links pills) open a new tab on tap and never start a swipe.
    if (el === cardEl && target.closest("a[href], .card-links")) return;
    // On constrained viewports (e.g. 320×568) when vertical scroll is active, let .card-scroll scroll natively.
    if (el === cardEl && cardEl.dataset.overflow === "true" && target.closest(".card-scroll")) return;
    // Interactive player controls inside fullscreen handle their own pointer/touch scrubbing cleanly (passive .au-panel areas still flick!).
    if (el === $("fsStage") && target.closest(".mv-controls, .au-wave, .au-seek, .au-transport, .au-aux, button, input, select, textarea, a")) return;
    // Card buttons without data-tap (including the in-card confirm pill bar) handle their own hold/click.
    if (target.closest("button:not([data-tap]), [data-hold-confirm]")) return;
    downTarget = target;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    live.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp, max: 0 });
    handle(tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp), downTarget, infoOf(e, false));
  });
  el.addEventListener("pointermove", (e) => {
    const info = infoOf(e, false);
    handle(tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp), downTarget, info);
  });
  el.addEventListener("pointerup", (e) => {
    const info = infoOf(e, true);
    handle(tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp), downTarget, info);
  });
  el.addEventListener("pointercancel", (e) => {
    const info = infoOf(e, true);
    handle(tracker.cancel(e.pointerId), downTarget, { ...info, maxTravel: Infinity });
  });
}

/** Tap recovery limits for [data-tap] card controls (DEFAULT_GESTURE_CONFIG itself stays 8 px / 350 ms). */
const TAP_RECOVER_TRAVEL = 16;
const TAP_RECOVER_MS = 800;
const TAP_RECOVER_PAD = 8;

const cardTracker = new GestureTracker({ edges: () => edgesOf(state.current()), zoomable: false });
bindPointer(cardEl, cardTracker, (ev, downTarget, info) => {
  const card = state.current();
  if (!card || busy) return;
  switch (ev.kind) {
    case "drag":
      applyDrag(ev, card, false);
      break;
    case "tap": {
      snapBack(false, false);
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
      snapBack(false, ev.kind === "wall-bounce" && !btn);
      if (btn) cardAction(btn);
      break;
    }
  }
});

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

const fsTracker = new GestureTracker({
  edges: () => fs.gestureEdges(),
  zoomable: true,
  config: { zoomEpsilon: 1.05 },
});
let fsTapCloseTimer = 0;
function clearFsTapClose(): void {
  window.clearTimeout(fsTapCloseTimer);
  fsTapCloseTimer = 0;
}
fs.onSlideChange = () => {
  clearFsTapClose();
  fsTracker.resetZoom();
};
fs.onClose = () => {
  clearFsTapClose();
};
bindPointer($("fsStage"), fsTracker, (ev, downTarget) => {
  if (!fs.isOpen || busy) return;
  switch (ev.kind) {
    case "press":
      // Cancel pending single-tap close immediately when a 2nd tap starts (enables touch double-tap zoom).
      clearFsTapClose();
      break;
    case "drag":
      clearFsTapClose();
      // Safe viewer-only drag feedback: NEVER show decision spotlight or glows.
      fs.setStage(ev.view.x, ev.view.y, 0, false);
      break;
    case "tap":
      fs.setStage(0, 0, 0, true);
      if (!downTarget?.closest(".fs-video-shell, .fs-audio-shell, .mv-controls, .au-wave, .au-seek, .au-transport, .au-aux, button, input")) {
        clearFsTapClose();
        if (fs.isZoomableMedia) {
          fsTapCloseTimer = window.setTimeout(() => {
            fsTapCloseTimer = 0;
            if (fs.isOpen && Number($("fs").dataset.scale ?? "1") <= 1.05) fs.close();
          }, 260);
        } else {
          fs.close();
        }
      }
      break;
    case "double-tap": {
      clearFsTapClose();
      if (!fs.isZoomableMedia) break;
      const currentlyZoomed = Number($("fs").dataset.scale ?? "1") > 1.05;
      if (currentlyZoomed) {
        fsTracker.resetZoom();
        fs.setZoom(1, 0, 0);
      } else {
        fsTracker.scale = 2;
        fsTracker.panX = 0;
        fsTracker.panY = 0;
        fs.setZoom(2, 0, 0);
      }
      break;
    }
    case "zoom":
      clearFsTapClose();
      if (fs.isZoomableMedia) fs.setZoom(ev.scale, ev.panX, ev.panY);
      break;
    case "commit":
      clearFsTapClose();
      // Safe viewer-only navigation & dismiss: NEVER decides the underlying card!
      if (ev.dir === "left") {
        if (fs.next()) fx.lockTick();
        fs.setStage(0, 0, 0, true);
      } else if (ev.dir === "right") {
        if (fs.prev()) fx.lockTick();
        fs.setStage(0, 0, 0, true);
      } else if (ev.dir === "down") {
        fs.close();
        fs.setStage(0, 0, 0, false);
      } else {
        fs.setStage(0, 0, 0, true);
      }
      break;
    case "wall-bounce":
    case "snap-back":
      clearFsTapClose();
      fs.setStage(0, 0, 0, true);
      break;
  }
});

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
$("fsRotate").addEventListener("click", (e) => {
  e.stopPropagation();
  fs.toggleRotate();
});
$("fsZoomReset").addEventListener("click", (e) => {
  e.stopPropagation();
  fsTracker.resetZoom();
  fs.setZoom(1, 0, 0);
});
$("fsComment").addEventListener("click", (e) => {
  e.stopPropagation();
  openDrawer();
});
$("openNoteDock").addEventListener("click", () => {
  const card = state.current();
  if (card && !busy) openDrawer();
});
$("dockUndo").addEventListener("click", () => undoLatest());
$("undoBtn").addEventListener("click", () => undoLatest());
$("sendNowBtn").addEventListener("click", () => void undoQ.flush());

$("qzRefresh").addEventListener("click", () => void load());
$("refreshQueue").addEventListener("click", () => {
  cancelActiveHold?.();
  stopInlineAudio();
  fx.lockTick();
  void load();
});

document.addEventListener("keydown", (e) => {
  if (sheetOpen()) {
    if (e.key === "Escape") {
      if (!settingsBackdrop.hidden) hideSheet(settingsBackdrop);
      else if (!holdBackdrop.hidden) closeHold();
      else if (!clarifyBackdrop.hidden) hideSheet(clarifyBackdrop);
      else if (!lexBackdrop.hidden) hideSheet(lexBackdrop);
      else hideSheet(origBackdrop);
    }
    return;
  }
  if (drawer.isOpen) {
    if (e.key === "Escape") drawer.close();
    return;
  }
  if (fs.isOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      fs.close();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (fs.next()) fx.lockTick();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (fs.prev()) fx.lockTick();
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
    }
    return;
  }
  // Enter / Space on a focused control is that control's own action, never "open the viewer".
  if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement | null)?.closest?.("a[href], button, input, textarea, select, [data-tap], [data-hold-confirm]")) return;
  const map: Record<string, Direction> = { ArrowRight: "right", ArrowLeft: "left", ArrowUp: "up", ArrowDown: "down" };
  const dir = map[e.key];
  if (dir) {
    e.preventDefault();
    const card = state.current();
    if (choicesOf(card)?.[dir]) commit(dir, false);
  } else if ((e.key === "Enter" || e.key === " ") && state.current()) {
    e.preventDefault();
    openViewer(state.current()!, 0);
  } else if (e.key === "[") {
    e.preventDefault();
    navigateCard(-1);
  } else if (e.key === "]") {
    e.preventDefault();
    navigateCard(1);
  } else if ((e.key === "z" || e.key === "u") && (e.metaKey || e.ctrlKey || e.key === "u")) undoLatest();
});

window.addEventListener("pagehide", () => void undoQ.flushAll());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void undoQ.flushAll();
});

// ---------------------------------------------------------------------------
// Lexicon (~/.agents/owner-lexicon/LEXICON.md; the optional demo preview keeps it in server memory)
// ---------------------------------------------------------------------------
let lexEntries: LexiconEntry[] = [];
let lexPersistent = false;
let lexEditing: string | null = null;
let lexArmedRemove: string | null = null;

function reannotate(): void {
  for (const c of state.cards) annotateTerms(c, lexEntries);
}

function setLexicon(r: LexiconResponse): void {
  lexEntries = r.entries;
  lexPersistent = r.persistent;
  reannotate();
  syncSettingsUi();
  if (!busy) render();
  if (!lexBackdrop.hidden) renderLexicon();
}

async function loadLexicon(): Promise<void> {
  try {
    const res = await fetch("/api/lexicon?mode=live", { cache: "no-store", credentials: "same-origin" });
    const data = (await res.json()) as LexiconResponse & { error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    setLexicon(data);
  } catch (e) {
    lexMessage(`辞書を読めませんでした（${(e as Error).message}）`);
  }
}

function lexMessage(text: string | null): void {
  const m = $("lexMsg");
  m.hidden = !text;
  m.textContent = text ?? "";
}

async function lexOp(op: LexiconOp, word: string, note?: string): Promise<boolean> {
  try {
    const r = (await post("/api/lexicon", { mode: "live", confirmLive: true, op, word, ...(note !== undefined ? { note } : {}) })) as LexiconResponse;
    lexMessage(null);
    setLexicon(r);
    fx.lockTick();
    return true;
  } catch (e) {
    lexMessage(`辞書を直せませんでした（${(e as Error).message}）`);
    return false;
  }
}

function lexRow(e: LexiconEntry, i: number): HTMLElement {
  const li = document.createElement("li");
  li.className = "lex-row";
  li.setAttribute("data-testid", `lex-${e.known ? "known" : "unknown"}-${i}`);
  li.dataset.word = e.word;
  const head = document.createElement("div");
  head.className = "lex-head";
  const w = document.createElement("b");
  w.className = "lex-word";
  w.textContent = e.word;
  const meta = document.createElement("small");
  meta.className = "lex-meta";
  meta.textContent = `${e.count} 回 · ${e.source} · ${e.added}`;
  head.append(w, meta);
  li.appendChild(head);
  if (lexEditing && sameWord(lexEditing, e.word)) {
    const row = document.createElement("div");
    row.className = "lex-edit";
    const inp = document.createElement("input");
    inp.type = "text";
    inp.maxLength = 200;
    inp.value = e.note;
    inp.placeholder = "平易な説明";
    inp.setAttribute("aria-label", `${e.word} の説明`);
    inp.setAttribute("data-testid", "lex-note-input");
    const save = document.createElement("button");
    save.type = "button";
    save.className = "btn ink sm";
    save.textContent = "保存";
    save.dataset.lexAct = "save";
    save.setAttribute("data-testid", "lex-note-save");
    row.append(inp, save);
    li.appendChild(row);
  } else {
    const n = document.createElement("p");
    n.className = `lex-note${e.note ? "" : " pending"}`;
    n.textContent = e.note || "説明なし（言い直し待ち）";
    li.appendChild(n);
  }
  const acts = document.createElement("div");
  acts.className = "lex-acts";
  const btn = (act: string, text: string, label: string, cls = "") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `lex-act ${cls}`.trim();
    b.textContent = text;
    b.dataset.lexAct = act;
    b.setAttribute("aria-label", label);
    b.setAttribute("data-testid", `lex-${act}-${e.known ? "k" : "u"}${i}`);
    acts.appendChild(b);
  };
  if (e.known) btn("unknown", "知らないに戻す", `${e.word} を知らない言葉に戻す`);
  else btn("known", "分かった", `${e.word} を、もう知っている言葉に移す`, "primary");
  btn("edit", "説明を直す", `${e.word} の説明を直す`);
  const armed = lexArmedRemove !== null && sameWord(lexArmedRemove, e.word);
  btn("remove", armed ? "もう一度で削除" : "削除", `${e.word} を辞書から消す`, armed ? "danger" : "");
  li.appendChild(acts);
  return li;
}

function renderLexicon(): void {
  $("lexWhere").textContent = lexPersistent
    ? "~/.agents/owner-lexicon/LEXICON.md に保存（Bot も読みます）"
    : "デモ表示: サーバーのメモリだけに保存（ファイルには書きません）";
  const fill = (id: string, list: LexiconEntry[], empty: string) => {
    const ul = $(id);
    ul.replaceChildren();
    if (!list.length) {
      const li = document.createElement("li");
      li.className = "lex-empty";
      li.textContent = empty;
      ul.appendChild(li);
    }
    list.forEach((e, i) => ul.appendChild(lexRow(e, i)));
  };
  fill("lexUnknown", lexEntries.filter((e) => !e.known), "まだありません。「分からん」で選んだ言葉がここに入ります");
  fill("lexKnown", lexEntries.filter((e) => e.known), "まだありません");
}

function openLexicon(): void {
  lexEditing = null;
  lexArmedRemove = null;
  lexMessage(null);
  renderLexicon();
  showSheet(lexBackdrop);
  void loadLexicon();
}
$("openLexicon").addEventListener("click", () => openLexicon());
$("lexClose").addEventListener("click", () => hideSheet(lexBackdrop));
bindBackdropDismiss(lexBackdrop, () => hideSheet(lexBackdrop));
$("lexBody").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-lex-act]");
  const row = b?.closest<HTMLElement>(".lex-row");
  const word = row?.dataset.word;
  if (!b || !word) return;
  const act = b.dataset.lexAct;
  if (act !== "remove") lexArmedRemove = null;
  if (act === "known" || act === "unknown") void lexOp(act, word);
  else if (act === "edit") {
    lexEditing = word;
    renderLexicon();
    row!.parentElement?.querySelector<HTMLInputElement>("[data-testid=lex-note-input]")?.focus();
  } else if (act === "save") {
    const v = row!.querySelector<HTMLInputElement>("[data-testid=lex-note-input]")?.value ?? "";
    lexEditing = null;
    void lexOp("note", word, v);
  } else if (act === "remove") {
    if (lexArmedRemove && sameWord(lexArmedRemove, word)) {
      lexArmedRemove = null;
      void lexOp("remove", word);
    } else {
      lexArmedRemove = word;
      renderLexicon();
    }
  }
});
$("lexAdd").addEventListener("click", async () => {
  const w = cleanWord(($("lexWord") as HTMLInputElement).value);
  if (!w) return;
  if (await lexOp("add", w, ($("lexNoteIn") as HTMLInputElement).value)) {
    ($("lexWord") as HTMLInputElement).value = "";
    ($("lexNoteIn") as HTMLInputElement).value = "";
  }
});

// ---------------------------------------------------------------------------
// 分からん (clarify): reason, unknown words, note -> hand-off to the bot
// ---------------------------------------------------------------------------
let clarifyCard: Card | null = null;
let clarifyReason: ClarifyReason | null = null;
let clarifyWords: string[] = [];
let clarifyPicked = new Set<string>();

function renderClarify(): void {
  const box = $("clarifyReasons");
  box.replaceChildren();
  for (const r of CLARIFY_REASONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "reason";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(clarifyReason === r));
    b.setAttribute("data-testid", `clarify-reason-${r}`);
    b.dataset.reason = r;
    const t = document.createElement("b");
    t.textContent = REASON_JA[r].title;
    const h = document.createElement("small");
    h.textContent = REASON_JA[r].hint;
    b.append(t, h);
    box.appendChild(b);
  }
  $("termPick").hidden = clarifyReason !== "term";
  const chips = $("termChips");
  chips.replaceChildren();
  clarifyWords.forEach((w, i) => {
    const c = document.createElement("button");
    c.type = "button";
    c.className = "chip";
    c.textContent = w;
    c.dataset.word = w;
    c.setAttribute("aria-pressed", String(clarifyPicked.has(w)));
    c.setAttribute("data-testid", `term-chip-${i}`);
    chips.appendChild(c);
  });
  if (!clarifyWords.length) {
    const p = document.createElement("p");
    p.className = "lex-empty";
    p.textContent = "候補が見つかりません。下に入れてください";
    chips.appendChild(p);
  }
  const note = ($("clarifyNote") as HTMLTextAreaElement).value.trim();
  const ok = clarifyReason !== null && (clarifyReason !== "term" || clarifyPicked.size > 0 || !!note);
  ($("clarifySend") as HTMLButtonElement).disabled = !ok;
}

function openClarify(): void {
  const card = state.current();
  if (!card || busy) return;
  clarifyCard = card;
  clarifyReason = null;
  clarifyPicked = new Set();
  clarifyWords = termCandidates(card, lexEntries.filter((e) => e.known).map((e) => e.word));
  ($("clarifyNote") as HTMLTextAreaElement).value = "";
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), card.botName);
  $("clarifyTarget").textContent = `${card.botName} #${card.itemNumber} に言い直しを頼みます`;
  renderClarify();
  if (fs.isOpen) fs.close();
  showSheet(clarifyBackdrop);
  ($("clarifyBody") as HTMLElement).scrollTop = 0;
}
$("openClarify").addEventListener("click", () => openClarify());
$("clarifyClose").addEventListener("click", () => hideSheet(clarifyBackdrop));
bindBackdropDismiss(clarifyBackdrop, () => hideSheet(clarifyBackdrop));
$("clarifyReasons").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-reason]");
  if (!b) return;
  clarifyReason = b.dataset.reason as ClarifyReason;
  renderClarify();
});
$("termChips").addEventListener("click", (e) => {
  const w = (e.target as HTMLElement).closest<HTMLElement>("[data-word]")?.dataset.word;
  if (!w) return;
  if (clarifyPicked.has(w)) clarifyPicked.delete(w);
  else if (clarifyPicked.size < UNKNOWN_TERMS_MAX) clarifyPicked.add(w);
  renderClarify();
});
function addTypedTerm(): void {
  const inp = $("termInput") as HTMLInputElement;
  const w = cleanWord(inp.value);
  if (!w) return;
  const existing = clarifyWords.find((x) => sameWord(x, w));
  if (!existing) clarifyWords.push(w);
  if (clarifyPicked.size < UNKNOWN_TERMS_MAX) clarifyPicked.add(existing ?? w);
  inp.value = "";
  renderClarify();
}
$("termAdd").addEventListener("click", addTypedTerm);
$("termInput").addEventListener("keydown", (e) => {
  if ((e as KeyboardEvent).key === "Enter") {
    e.preventDefault();
    addTypedTerm();
  }
});
$("clarifyNote").addEventListener("input", () => renderClarify());
$("clarifySend").addEventListener("click", () => {
  const card = clarifyCard;
  if (!card || !clarifyReason || state.current() !== card) {
    hideSheet(clarifyBackdrop);
    return;
  }
  const reason = clarifyReason;
  const words = reason === "term" ? [...clarifyPicked] : [];
  const note = ($("clarifyNote") as HTMLTextAreaElement).value.trim().slice(0, NOTE_MAX);
  hideSheet(clarifyBackdrop);
  const entry = state.take("comment", null);
  if (!entry) return;
  fx.stamp("分からん", "var(--ink-primary)", REASON_JA[reason].title);
  fx.tone("slam");
  fx.vibrate(18);
  const body: ClarifyPayload = {
    cardId: card.id,
    botName: card.botName,
    itemNumber: card.itemNumber,
    mode: "live",
    confirmLive: true,
    reason,
    unknownTerms: words,
    ...(note ? { note } : {}),
  };
  entry.pendingId = undoQ.schedule({ kind: "clarify", path: "/api/clarify", body, entry, label: `分からん（${REASON_JA[reason].title}）→ ${card.botName} #${card.itemNumber}` });
  render();
  if (!state.current()) celebrate();
});

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------
let loading = false;
const refreshBtn = $("refreshQueue") as HTMLButtonElement;

/** Fetches the LIVE queue. A failure shows an error banner; there is no offline fallback deck. */
async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  refreshBtn.classList.add("is-spinning");
  refreshBtn.disabled = true;
  refreshBtn.setAttribute("aria-busy", "true");
  showMessage("Orca から判断待ちを取得しています…");
  qzEl.hidden = true;
  try {
    const res = await fetch("/api/queue?mode=live", { cache: "no-store", credentials: "same-origin" });
    const data = (await res.json()) as QueueResponse & { ok?: false; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    if (fs.isOpen) fs.close();
    uiByCard.clear();
    awaitingBot = data.awaitingBot ?? 0;
    setAvatars(data.bots, data.botAvatars);
    state.load(data.cards, data.bots, "live", data.errors);
    loaded = true;
    void loadLexicon();
    if (data.errors.length) showMessage(`一部取得できませんでした: ${data.errors[0]}`, "error");
    else showMessage(null);
    render();
    document.body.dataset.ready = "1";
    document.body.dataset.mode = "live";
  } catch (e) {
    showMessage(`読み込めませんでした（${(e as Error).message}）`, "error");
    render();
    qzEl.hidden = true;
  } finally {
    loading = false;
    refreshBtn.classList.remove("is-spinning");
    refreshBtn.disabled = false;
    refreshBtn.removeAttribute("aria-busy");
  }
}

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

void load();
