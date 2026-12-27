// 分からん (clarify) sheet: reasons (any number), how to show it, unknown words, note -> hand-off to the
// bot through the undo window. The reason buttons are built once; a press only changes their state.
// Wave 3 adds dictation here through the shared SpeechController (src/client/speech.ts).

import { clarifyHeadings, type ClarifyHeading } from "../clarify-heading";
import { bindBackdropDismiss } from "../backdrop";
import type { Card, ClarifyPayload, ClarifyReasonId, ClarifyVisualStyle } from "../../shared/types";
import { CLARIFY_GROUPS, CLARIFY_REASON_IDS, CLARIFY_ROWS, clarifyRow, type ClarifyPickId } from "../../shared/clarify-reasons";
import { CLARIFY_VISUAL_STYLES, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../../shared/types";
import { discussOnly, cleanWord, legacyReason, sameWord, shortTitle, termCandidates } from "../../shared/clarify";
import { setSheetAvatar } from "../avatars";
import { addCustomChip, CUSTOM_CHIP_MAX_LEN, CUSTOM_CHIPS_MAX, loadCustomChips, removeCustomChip } from "../custom-chips";
import { $ } from "../dom";
import { endDoublePress, guardDoublePress } from "../double-press";
import { icon } from "../icons";
import { hideSheet, registerSheet, showSheet } from "./base";
import { SpeechController } from "../speech";
import { getLocale, speechLang, t } from "../i18n";
import { watchHorizontalEdgeFade, type HorizontalEdgeFadeHandle } from "../scroll-edge-fade";
import { quickChips } from "../voice-drawer";
import { payloadTarget, snapshotOf, withQuestion, type TargetSnapshot, type TargetStatus } from "../target";
import { renderStaleNotice, renderTargetPill } from "../target-pill";

/** What the owner had filled in, as handed back after a refusal. */
export interface ClarifyDraft {
  note: string;
  reasons: ClarifyReasonId[];
  visualStyle: ClarifyVisualStyle;
  words: string[];
}

export interface ClarifyDeps {
  current: () => Card | undefined;
  isBusy: () => boolean;
  knownWords: () => string[];
  stepOf: (card: Card) => number;
  /** Closes the fullscreen viewer if open. */
  closeViewer: () => void;
  /** Where the snapshotted target stands against the latest deck (looked up by stable id). */
  status: (snap: TargetSnapshot) => TargetStatus;
  /**
   * Takes exactly the snapshotted card off the deck and schedules POST /api/clarify through the undo
   * pipeline. Returns false when that card can no longer be answered (nothing is sent anywhere).
   */
  send: (snap: TargetSnapshot, body: ClarifyPayload, reasonTitle: string) => boolean;
}

const headings = clarifyHeadings();
let heading: ClarifyHeading | undefined;

let deps: ClarifyDeps | null = null;
let clarifyBackdrop: HTMLElement | null = null;
let clarifyCard: Card | null = null;
/** Immutable destination captured on open: the send button is bound to it, never to "the current card". */
let clarifySnap: TargetSnapshot | null = null;
let clarifyStatus: TargetStatus = "live";
/** The picked reasons, always read in screen order through `picked()`. */
let clarifyReasons = new Set<ClarifyReasonId>();
let clarifyStyle: ClarifyVisualStyle = "auto";
let clarifyWords: string[] = [];
let clarifyPicked = new Set<string>();
let clarifySpeech: SpeechController | null = null;
let clarifyChipFormOpen = false;
let clarifyChipError: string | null = null;
let chipsFade: HorizontalEdgeFadeHandle | null = null;

const picked = (): ClarifyReasonId[] => CLARIFY_REASON_IDS.filter((id) => clarifyReasons.has(id));
const noteField = () => $("clarifyNote") as HTMLTextAreaElement;

function insertClarifyQuickPhrase(label: string): void {
  const inp = noteField();
  const cur = inp.value.trim();
  const next = cur ? `${cur} / ${label}` : label;
  inp.value = next.slice(0, NOTE_MAX);
  renderClarify();
}

function renderClarifyQuickChips(): void {
  const box = document.getElementById("clarifyQuickChips");
  // The chips scroll sideways on one row, so the form and its message sit outside that row.
  const formBox = document.getElementById("clarifyChipForm");
  if (!box || !formBox) return;
  box.replaceChildren();
  formBox.replaceChildren();
  const builtIn = quickChips();
  const custom = loadCustomChips();

  builtIn.forEach((label, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = label;
    b.setAttribute("data-testid", `clarify-quick-chip-${i}`);
    b.setAttribute("aria-label", t("drawer.chipAria", { label }));
    b.addEventListener("click", () => insertClarifyQuickPhrase(label));
    box.appendChild(b);
  });

  custom.forEach((label, i) => {
    const wrap = document.createElement("span");
    wrap.className = "chip-custom-wrap";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip chip-custom";
    b.textContent = label;
    b.setAttribute("data-testid", `clarify-custom-chip-${i}`);
    b.setAttribute("aria-label", t("drawer.chipAria", { label }));
    b.addEventListener("click", () => insertClarifyQuickPhrase(label));

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "chip-remove";
    rm.textContent = "×";
    rm.setAttribute("data-testid", `clarify-custom-chip-remove-${i}`);
    rm.setAttribute("aria-label", t("drawer.chipRemoveAria", { label }));
    rm.addEventListener("click", (e) => {
      e.stopPropagation();
      removeCustomChip(label);
      clarifyChipError = null;
      renderClarifyQuickChips();
      document.dispatchEvent(new CustomEvent("swipedeck:custom-chips"));
    });

    wrap.append(b, rm);
    box.appendChild(wrap);
  });

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "chip chip-add";
  addBtn.textContent = t("drawer.chipAdd");
  addBtn.setAttribute("data-testid", "clarify-chip-add");
  addBtn.setAttribute("aria-label", t("drawer.chipAddAria"));
  addBtn.setAttribute("aria-expanded", String(clarifyChipFormOpen));
  addBtn.disabled = !clarifyChipFormOpen && custom.length >= CUSTOM_CHIPS_MAX;
  addBtn.addEventListener("click", () => {
    clarifyChipFormOpen = !clarifyChipFormOpen;
    clarifyChipError = null;
    renderClarifyQuickChips();
    if (clarifyChipFormOpen) {
      formBox.querySelector<HTMLInputElement>("[data-testid=clarify-chip-input]")?.focus();
    }
  });
  box.appendChild(addBtn);

  if (clarifyChipFormOpen) {
    const form = document.createElement("div");
    form.className = "chip-add-form";
    form.setAttribute("data-testid", "clarify-chip-form");

    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "chip-add-input";
    inp.maxLength = CUSTOM_CHIP_MAX_LEN;
    inp.placeholder = t("drawer.chipAddPlaceholder");
    inp.setAttribute("aria-label", t("drawer.chipAddPlaceholder"));
    inp.setAttribute("data-testid", "clarify-chip-input");

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn ink sm";
    saveBtn.textContent = t("drawer.chipAddSave");
    saveBtn.setAttribute("data-testid", "clarify-chip-save");

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn paper sm";
    cancelBtn.textContent = t("drawer.chipAddCancel");
    cancelBtn.setAttribute("data-testid", "clarify-chip-cancel");

    const commit = () => {
      const res = addCustomChip(inp.value, { builtIn });
      if (!res.added) {
        if (res.reason === "limit") clarifyChipError = t("drawer.chipLimit", { max: CUSTOM_CHIPS_MAX });
        else if (res.reason === "duplicate") clarifyChipError = t("drawer.chipDuplicate");
        else clarifyChipError = null;
        renderClarifyQuickChips();
        formBox.querySelector<HTMLInputElement>("[data-testid=clarify-chip-input]")?.focus();
        return;
      }
      clarifyChipFormOpen = false;
      clarifyChipError = null;
      renderClarifyQuickChips();
      document.dispatchEvent(new CustomEvent("swipedeck:custom-chips"));
    };

    saveBtn.addEventListener("click", commit);
    cancelBtn.addEventListener("click", () => {
      clarifyChipFormOpen = false;
      clarifyChipError = null;
      renderClarifyQuickChips();
    });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.repeat && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        clarifyChipFormOpen = false;
        clarifyChipError = null;
        renderClarifyQuickChips();
      }
    });

    form.append(inp, saveBtn, cancelBtn);
    formBox.appendChild(form);
  }

  if (clarifyChipError) {
    const msg = document.createElement("p");
    msg.className = "chip-add-msg";
    msg.setAttribute("role", "status");
    msg.textContent = clarifyChipError;
    formBox.appendChild(msg);
  }
  chipsFade?.sync();
}

/** Only the visible sheet owns a draft. A reason alone is a sendable answer. */
export function hasUnsavedClarify(): boolean {
  if (!clarifyTarget()) return false;
  return !!(clarifyReasons.size || clarifyPicked.size || clarifyStyle !== "auto" || noteField().value.trim() ||
    ($("termInput") as HTMLInputElement).value.trim() ||
    $("clarifyChipForm").querySelector<HTMLInputElement>("input")?.value.trim());
}

export function closeClarifySheet(): void {
  clarifySpeech?.stop();
  clarifySpeech?.refreshIdle();
  trackKeyboard(false);
  if (clarifyBackdrop) hideSheet(clarifyBackdrop);
}

/**
 * Keeps the send button above an on-screen keyboard. Android shrinks the page itself; iOS lays the
 * keyboard over it, so the covered height becomes space under the sheet.
 */
function fitKeyboard(): void {
  if (!clarifyBackdrop || clarifyBackdrop.hidden) return;
  const vp = window.visualViewport;
  const covered = vp && vp.scale === 1 ? Math.max(0, window.innerHeight - vp.height - vp.offsetTop) : 0;
  const room = window.innerHeight - covered;
  clarifyBackdrop.style.setProperty("--clarify-kb", `${covered}px`);
  clarifyBackdrop.dataset.room = room <= 260 ? "tiny" : room <= 420 ? "tight" : "full";
  const field = document.activeElement;
  if (room <= 420 && field && ["clarifyNote", "termInput"].includes(field.id)) field.scrollIntoView({ block: "nearest" });
}

function trackKeyboard(on: boolean): void {
  const vp = window.visualViewport;
  for (const target of [vp, window]) target?.removeEventListener("resize", fitKeyboard);
  vp?.removeEventListener("scroll", fitKeyboard);
  if (!on) return;
  for (const target of [vp, window]) target?.addEventListener("resize", fitKeyboard);
  vp?.addEventListener("scroll", fitKeyboard);
  fitKeyboard();
}

/** One line at rest, three at most; longer notes scroll inside. */
function fitNote(): void {
  const inp = noteField();
  const before = inp.offsetHeight;
  inp.style.height = "auto";
  inp.style.height = `${inp.scrollHeight + inp.offsetHeight - inp.clientHeight}px`;
  if (inp.offsetHeight > before && document.activeElement === inp) inp.scrollIntoView({ block: "nearest" });
}

const isShow = () => document.documentElement.dataset.design === "onair";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.className = cls;
  return node;
};

/** A tile: picture, a name on two lines, and a check in the corner that shows once it is picked. */
function reasonButton(id: ClarifyPickId): HTMLButtonElement {
  const b = el("button", "reason");
  b.type = "button";
  b.setAttribute("role", "checkbox");
  b.setAttribute("data-testid", `clarify-reason-${id}`);
  b.dataset.reason = id;
  const name = document.createElement("b");
  name.append(document.createElement("span"), document.createElement("span"));
  const dot = el("span", "reason-dot");
  dot.setAttribute("aria-hidden", "true");
  dot.append(icon("check"));
  b.append(icon(`clarify_${id}`), name, dot);
  return b;
}

/** The tiles in table order, grouped for a screen reader. Columns and sizes are the stylesheet's business. */
function buildReasons(): void {
  for (const g of CLARIFY_GROUPS) {
    const group = el("section", "cl-group");
    group.dataset.group = g.id;
    group.setAttribute("role", "group");
    for (const r of CLARIFY_ROWS) {
      if (r.group !== g.id) continue;
      group.append(reasonButton(r.id));
      // Tab goes from the two buttons that open the panel straight into it; the stylesheet draws it under their line.
      if (r.id === "visual") group.append($("clarifyPanel"));
    }
    $("clarifyReasons").append(group);
  }
  for (const v of CLARIFY_VISUAL_STYLES) {
    const c = el("button", "cl-way");
    c.type = "button";
    c.setAttribute("role", "radio");
    c.setAttribute("data-testid", `clarify-visual-${v}`);
    c.dataset.visual = v;
    c.append(icon(`show_${v}`), document.createElement("span"));
    $("visualChips").append(c);
  }
}

/** What the bot will be told, in a few words per reason. */
function previewText(ids: ClarifyReasonId[], show: boolean): string {
  const hints = ids.map((id) => {
    // On Air asks for "images" by default, which already covers comparing them.
    if (id === "visual" && clarifyStyle !== "auto" && !(show && clarifyStyle === "compare")) return t(`clarify.visual.${clarifyStyle}.hint`);
    const words = clarifyRow(id)[getLocale()];
    return show ? words.show.hint : words.hint;
  });
  if (hints.length > 3) hints.splice(3, hints.length, t("clarify.previewMore", { n: ids.length - 3 }));
  return hints.join(t("clarify.previewSep"));
}

function showAction(ids: ClarifyReasonId[]): string {
  if (ids.length > 1) return t("show.multi.action", { n: ids.length });
  if (ids[0] === "visual" && clarifyStyle !== "auto" && clarifyStyle !== "compare") return t("show.visual.actionOther");
  return clarifyRow(ids[0]!)[getLocale()].show.action;
}

/** Rebuilt only when the list itself changed, so a press keeps the focus on the pressed word. */
function renderTermChips(): void {
  const chips = $("termChips");
  const shown = [...chips.querySelectorAll<HTMLElement>("[data-word]")];
  if (!clarifyWords.length) {
    const p = el("p", "lex-empty");
    p.textContent = t("clarify.noCandidates");
    chips.replaceChildren(p);
  } else if (shown.length !== clarifyWords.length || shown.some((c, i) => c.dataset.word !== clarifyWords[i])) {
    chips.replaceChildren(...clarifyWords.map((w, i) => {
      const c = el("button", "chip");
      c.type = "button";
      c.textContent = c.dataset.word = w;
      c.setAttribute("data-testid", `term-chip-${i}`);
      return c;
    }));
  }
  for (const c of chips.querySelectorAll<HTMLElement>("[data-word]")) c.setAttribute("aria-pressed", String(clarifyPicked.has(c.dataset.word!)));
}

function renderClarify(): void {
  const show = isShow();
  const ids = picked();
  const lang = getLocale();
  for (const group of $("clarifyReasons").querySelectorAll<HTMLElement>("[data-group]")) {
    const g = CLARIFY_GROUPS.find(({ id }) => id === group.dataset.group)!;
    group.setAttribute("aria-label", show ? g[lang].show : g[lang].title);
  }
  for (const b of $("clarifyReasons").querySelectorAll<HTMLElement>("[data-reason]")) {
    const id = b.dataset.reason as ClarifyReasonId;
    const words = clarifyRow(id)[lang];
    const lines = show ? words.show.lines : words.lines;
    b.setAttribute("aria-checked", String(clarifyReasons.has(id)));
    b.querySelectorAll("b > span").forEach((line, i) => (line.textContent = lines[i]!));
    // Spelled out, so a name on two lines is still read as one.
    b.setAttribute("aria-label", lines.join(lang === "en" ? " " : ""));
  }
  const count = $("clarifyCount");
  count.hidden = !ids.length;
  count.textContent = t("clarify.count", { n: ids.length });

  // One panel for both, words first, whichever was pressed first.
  $("termPick").hidden = !clarifyReasons.has("term");
  $("visualPick").hidden = !clarifyReasons.has("visual");
  $("clarifyPanel").hidden = !clarifyReasons.has("term") && !clarifyReasons.has("visual");
  $("visualNote").textContent = t(`clarify.visual.${clarifyStyle}.note`);
  for (const c of $("visualChips").querySelectorAll<HTMLElement>("[data-visual]")) {
    const on = c.dataset.visual === clarifyStyle;
    c.setAttribute("aria-checked", String(on));
    c.tabIndex = on ? 0 : -1;
    c.querySelector("span")!.textContent = t(`clarify.visual.${c.dataset.visual}.name`);
  }

  noteField().placeholder = ids.map((id) => clarifyRow(id)[lang].noteExample).find(Boolean) ?? t("clarify.notePlaceholder");
  renderTermChips();
  const termOnly = ids.length === 1 && ids[0] === "term";
  const ok = ids.length > 0 && (!termOnly || clarifyPicked.size > 0 || !!noteField().value.trim());
  $("clarifyPreviewLabel").hidden = !ok;
  $("clarifyPreviewText").textContent = ok ? previewText(ids, show) : t(ids.length ? "clarify.previewTerm" : "clarify.previewNone");
  const send = $("clarifySend") as HTMLButtonElement;
  const discussion = discussOnly({ reason: "", reasons: ids });
  const action = ids.length && (show || discussion) ? showAction(ids) : "";
  send.textContent = action || t("clarify.send");
  send.setAttribute("aria-label", action || t("clarify.sendAria"));
  send.disabled = !ok || clarifyStatus !== "live";
  fitNote();
}

function renderClarifyTarget(): void {
  renderTargetPill($("clarifyTarget"), clarifySnap, clarifyStatus);
  renderStaleNotice(document.getElementById("clarifyStale"), clarifySnap ? clarifyStatus : "live", () => noteField().value, "clarify-stale");
}

/** The snapshotted target of the open 分からん sheet (null when closed / never opened). */
export function clarifyTarget(): TargetSnapshot | null {
  return clarifyBackdrop && !clarifyBackdrop.hidden ? clarifySnap : null;
}

/**
 * Live refresh hook: re-checks the open sheet's snapshotted card. When it left the queue (or its ask
 * changed) the sheet stays open, the target stays locked, the typed note is untouched, an inline
 * notice explains why and 送る is blocked.
 */
export function refreshClarifyTarget(): void {
  const d = deps;
  if (!d || !clarifySnap || !clarifyBackdrop || clarifyBackdrop.hidden) return;
  const next = d.status(clarifySnap);
  if (next === clarifyStatus) return;
  clarifyStatus = next;
  renderClarifyTarget();
  renderClarify();
}

export function openClarify(): void {
  const d = deps;
  if (!d || !clarifyBackdrop) return;
  const card = d.current();
  if (!card || d.isBusy()) return;
  clarifyCard = card;
  clarifySnap = withQuestion(snapshotOf(card), card, d.stepOf(card));
  clarifyStatus = "live";
  clarifyReasons = new Set();
  clarifyStyle = "auto";
  clarifyPicked = new Set();
  clarifyWords = termCandidates(card, d.knownWords(), undefined, clarifySnap.question?.index);
  clarifyChipFormOpen = false;
  clarifyChipError = null;
  noteField().value = "";
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), card.botName);
  presentClarify(d, clarifyBackdrop);
}

function presentClarify(d: ClarifyDeps, backdrop: HTMLElement): void {
  renderClarifyTarget();
  d.closeViewer();
  if (backdrop.hidden || !heading) heading = headings.next().value;
  $("clarifyTitle").textContent = heading[getLocale()];
  showSheet(backdrop);
  // The note's height and the row's fade can only be measured once the sheet is on screen.
  renderClarify();
  renderClarifyQuickChips();
  $("clarifyQuickChips").scrollLeft = 0;
  trackKeyboard(true);
  $("clarifyBody").scrollTop = 0;
}

/**
 * Reopens the sheet locked on `snap` after the server refused its 分からん (409): the owner's note,
 * reasons, words and way to show it come back exactly, the stale notice explains why, 送る stays blocked and the note can be copied.
 * `card` is the queued card when it is still known (term candidates), else null.
 */
export function openClarifyRecovered(snap: TargetSnapshot, card: Card | null, draft: ClarifyDraft, status: TargetStatus): void {
  const d = deps;
  if (!d || !clarifyBackdrop) return;
  clarifyCard = card;
  clarifySnap = snap;
  clarifyStatus = status;
  clarifyReasons = new Set(draft.reasons);
  clarifyStyle = draft.visualStyle;
  clarifyWords = card ? termCandidates(card, d.knownWords(), undefined, snap.question?.index) : [];
  for (const w of draft.words) if (!clarifyWords.some((x) => sameWord(x, w))) clarifyWords.push(w);
  clarifyPicked = new Set(draft.words.slice(0, UNKNOWN_TERMS_MAX));
  clarifyChipFormOpen = false;
  clarifyChipError = null;
  noteField().value = draft.note;
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), snap.bot);
  presentClarify(d, clarifyBackdrop);
}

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

/** Scrolls the sheet just enough to show `section`, and never past its first line. */
function revealInBody(section: Element): void {
  const area = $("clarifyBody").getBoundingClientRect();
  const { top, bottom } = section.getBoundingClientRect();
  if (bottom <= area.bottom - 10) return;
  $("clarifyBody").scrollBy({
    top: Math.min(bottom - area.bottom + 22, top - area.top - 10),
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
}

export function initClarifySheet(d: ClarifyDeps): HTMLElement {
  deps = d;
  buildReasons();
  chipsFade = watchHorizontalEdgeFade($("clarifyChipsFrame"), $("clarifyQuickChips"), $("clarifyQuickChips"));
  clarifyBackdrop = registerSheet($("clarifyBackdrop"), "modal", closeClarifySheet);
  $("openClarify").addEventListener("click", () => openClarify());
  clarifySpeech = new SpeechController({
    btn: $("clarifyVoiceBtn") as HTMLButtonElement,
    statusEl: $("clarifyVoiceStatus"),
    textEl: $("clarifyVoiceBtnText"),
    inputEl: $("clarifyNote") as HTMLTextAreaElement,
    getLang: speechLang,
    onTranscript: () => renderClarify(),
  });
  $("clarifyVoiceBtn").hidden = $("clarifyVoiceStatus").hidden = !clarifySpeech.supported;
  $("clarifyClose").addEventListener("click", closeClarifySheet);
  bindBackdropDismiss(clarifyBackdrop, closeClarifySheet);
  $("clarifyReasons").addEventListener("click", (e) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-reason]")?.dataset.reason as ClarifyReasonId | undefined;
    if (!id) return;
    if (!clarifyReasons.delete(id)) clarifyReasons.add(id);
    renderClarify();
    if (!clarifyReasons.has(id)) return;
    // A compact phone may have what just opened below the scroll fold.
    if (id === "term") revealInBody($("termPick"));
    if (id === "visual") revealInBody($("visualPick"));
  });
  $("visualChips").addEventListener("click", (e) => {
    const style = (e.target as HTMLElement).closest<HTMLElement>("[data-visual]")?.dataset.visual as ClarifyVisualStyle | undefined;
    if (!style) return;
    clarifyStyle = style;
    renderClarify();
  });
  $("visualChips").addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[(e as KeyboardEvent).key];
    if (!step) return;
    e.preventDefault();
    const n = CLARIFY_VISUAL_STYLES.length;
    clarifyStyle = CLARIFY_VISUAL_STYLES[(CLARIFY_VISUAL_STYLES.indexOf(clarifyStyle) + step + n) % n]!;
    renderClarify();
    $("visualChips").querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  });
  $("termChips").addEventListener("click", (e) => {
    const w = (e.target as HTMLElement).closest<HTMLElement>("[data-word]")?.dataset.word;
    if (!w) return;
    if (clarifyPicked.has(w)) clarifyPicked.delete(w);
    else if (clarifyPicked.size < UNKNOWN_TERMS_MAX) clarifyPicked.add(w);
    renderClarify();
  });
  $("termAdd").addEventListener("click", addTypedTerm);
  $("termInput").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      e.preventDefault();
      addTypedTerm();
    }
  });
  $("clarifyNote").addEventListener("input", () => renderClarify());
  $("clarifyNote").addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === "Enter" && (ke.metaKey || ke.ctrlKey) && !ke.isComposing && ke.keyCode !== 229 && !ke.repeat) {
      ke.preventDefault();
      ke.stopPropagation();
      const sendBtn = $("clarifySend") as HTMLButtonElement;
      if (!sendBtn.disabled) sendBtn.click();
    }
  });
  $("clarifySend").addEventListener("click", (e) => {
    const snap = clarifySnap;
    const reasons = picked();
    if (!snap || !reasons.length) return;
    // Bound to the snapshot taken on open; a refresh that slid another card into view changes nothing here.
    const status = d.status(snap);
    if (status !== "live") {
      clarifyStatus = status;
      renderClarifyTarget();
      renderClarify();
      return;
    }
    const words = clarifyReasons.has("term") ? [...clarifyPicked] : [];
    const note = noteField().value.trim().slice(0, NOTE_MAX);
    const body: ClarifyPayload = {
      ...payloadTarget(snap),
      mode: "live",
      confirmLive: true,
      reason: legacyReason(reasons, words.length > 0 || !!note),
      reasons,
      ...(clarifyReasons.has("visual") ? { visualStyle: clarifyStyle } : {}),
      lang: getLocale(),
      unknownTerms: words,
      ...(note ? { note } : {}),
    };
    guardDoublePress(e, $("clarifySend"));
    if (!d.send(snap, body, shortTitle(reasons, getLocale()))) {
      endDoublePress();
      clarifyStatus = d.status(snap) === "live" ? "gone" : d.status(snap);
      renderClarifyTarget();
      renderClarify();
      return;
    }
    closeClarifySheet();
  });
  document.addEventListener("swipedeck:locale", () => {
    clarifySpeech?.refreshIdle();
    renderClarifyQuickChips();
    if (!clarifySnap || !heading) return;
    $("clarifyTitle").textContent = heading[getLocale()];
    renderClarifyTarget();
    renderClarify();
  });
  document.addEventListener("swipedeck:custom-chips", () => {
    if (clarifyBackdrop && !clarifyBackdrop.hidden) renderClarifyQuickChips();
  });
  return clarifyBackdrop;
}
