// 分からん (clarify) sheet: reason, unknown words, note -> hand-off to the bot through the undo window.
// Wave 3 adds dictation here through the shared SpeechController (src/client/speech.ts).

import { bindBackdropDismiss } from "../backdrop";
import type { Card, ClarifyPayload, ClarifyReason } from "../../shared/types";
import { CLARIFY_REASONS, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../../shared/types";
import { cleanWord, sameWord, termCandidates } from "../../shared/clarify";
import { setSheetAvatar } from "../avatars";
import { addCustomChip, CUSTOM_CHIP_MAX_LEN, CUSTOM_CHIPS_MAX, loadCustomChips, removeCustomChip } from "../custom-chips";
import { $ } from "../dom";
import { endDoublePress, guardDoublePress } from "../double-press";
import { icon } from "../icons";
import { hideSheet, registerSheet, showSheet } from "./base";
import { SpeechController } from "../speech";
import { speechLang, t } from "../i18n";
import { quickChips } from "../voice-drawer";
import { payloadTarget, snapshotOf, withQuestion, type TargetSnapshot, type TargetStatus } from "../target";
import { renderStaleNotice, renderTargetPill } from "../target-pill";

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

let deps: ClarifyDeps | null = null;
let clarifyBackdrop: HTMLElement | null = null;
let clarifyCard: Card | null = null;
/** Immutable destination captured on open: the send button is bound to it, never to "the current card". */
let clarifySnap: TargetSnapshot | null = null;
let clarifyStatus: TargetStatus = "live";
let clarifyReason: ClarifyReason | null = null;
let clarifyWords: string[] = [];
let clarifyPicked = new Set<string>();
let clarifySpeech: SpeechController | null = null;
let clarifyChipFormOpen = false;
let clarifyChipError: string | null = null;

function insertClarifyQuickPhrase(label: string): void {
  const inp = $("clarifyNote") as HTMLTextAreaElement;
  const cur = inp.value.trim();
  const next = cur ? `${cur} / ${label}` : label;
  inp.value = next.slice(0, NOTE_MAX);
  renderClarify();
}

function renderClarifyQuickChips(): void {
  const box = document.getElementById("clarifyQuickChips");
  if (!box) return;
  box.replaceChildren();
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
      box.querySelector<HTMLInputElement>("[data-testid=clarify-chip-input]")?.focus();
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
        box.querySelector<HTMLInputElement>("[data-testid=clarify-chip-input]")?.focus();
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
    box.appendChild(form);
  }

  if (clarifyChipError) {
    const msg = document.createElement("p");
    msg.className = "chip-add-msg";
    msg.setAttribute("role", "status");
    msg.textContent = clarifyChipError;
    box.appendChild(msg);
  }
}

export function closeClarifySheet(): void {
  clarifySpeech?.stop();
  clarifySpeech?.refreshIdle();
  if (clarifyBackdrop) hideSheet(clarifyBackdrop);
}

const marks = {term:"book", consequence:"split", context:"layers", visual:"images"} as const;
function renderClarify(): void {
  const show = document.documentElement.dataset.design === "onair";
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
    const title = document.createElement("b");
    title.textContent = show ? t(`show.${r}.title`) : t(`clarify.reason.${r}.title`);
    const h = document.createElement("small");
    h.textContent = show ? t(`show.${r}.hint`) : t(`clarify.reason.${r}.hint`);
    if (show) b.append(icon(marks[r]), icon("check"));
    b.append(title, h);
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
    p.textContent = t("clarify.noCandidates");
    chips.appendChild(p);
  }
  const note = ($("clarifyNote") as HTMLTextAreaElement).value.trim();
  const ok = clarifyReason !== null && (clarifyReason !== "term" || clarifyPicked.size > 0 || !!note);
  const send = $("clarifySend") as HTMLButtonElement;
  const action = show && clarifyReason ? t(`show.${clarifyReason}.action`) : "";
  send.textContent = action || t("clarify.send");
  send.setAttribute("aria-label", action || t("clarify.sendAria"));
  send.disabled = !ok || clarifyStatus !== "live";
}

function renderClarifyTarget(): void {
  renderTargetPill($("clarifyTarget"), clarifySnap, clarifyStatus);
  renderStaleNotice(document.getElementById("clarifyStale"), clarifySnap ? clarifyStatus : "live", () => ($("clarifyNote") as HTMLTextAreaElement).value, "clarify-stale");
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
  clarifyReason = null;
  clarifyPicked = new Set();
  clarifyWords = termCandidates(card, d.knownWords(), undefined, clarifySnap.question?.index);
  clarifyChipFormOpen = false;
  clarifyChipError = null;
  ($("clarifyNote") as HTMLTextAreaElement).value = "";
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), card.botName);
  renderClarifyTarget();
  renderClarify();
  renderClarifyQuickChips();
  d.closeViewer();
  showSheet(clarifyBackdrop);
  $("clarifyBody").scrollTop = 0;
}

/**
 * Reopens the sheet locked on `snap` after the server refused its 分からん (409): the owner's note and
 * reason come back exactly, the stale notice explains why, 送る stays blocked and the note can be copied.
 * `card` is the queued card when it is still known (term candidates), else null.
 */
export function openClarifyRecovered(snap: TargetSnapshot, card: Card | null, draft: { note: string; reason: ClarifyReason | null; words: string[] }, status: TargetStatus): void {
  const d = deps;
  if (!d || !clarifyBackdrop) return;
  clarifyCard = card;
  clarifySnap = snap;
  clarifyStatus = status;
  clarifyReason = draft.reason;
  clarifyWords = card ? termCandidates(card, d.knownWords(), undefined, snap.question?.index) : [];
  for (const w of draft.words) if (!clarifyWords.some((x) => sameWord(x, w))) clarifyWords.push(w);
  clarifyPicked = new Set(draft.words.slice(0, UNKNOWN_TERMS_MAX));
  clarifyChipFormOpen = false;
  clarifyChipError = null;
  ($("clarifyNote") as HTMLTextAreaElement).value = draft.note;
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), snap.bot);
  renderClarifyTarget();
  renderClarify();
  renderClarifyQuickChips();
  d.closeViewer();
  showSheet(clarifyBackdrop);
  $("clarifyBody").scrollTop = 0;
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

export function initClarifySheet(d: ClarifyDeps): HTMLElement {
  deps = d;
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
  $("clarifyClose").addEventListener("click", closeClarifySheet);
  bindBackdropDismiss(clarifyBackdrop, closeClarifySheet);
  $("clarifyReasons").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-reason]");
    if (!b) return;
    clarifyReason = b.dataset.reason as ClarifyReason;
    const restoreFocus = document.activeElement === b;
    renderClarify();
    if (restoreFocus) $("clarifyReasons").querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({preventScroll:true});
    if (clarifyReason === "term") {
      // A compact phone may have the first suggestions below the scroll fold.
      const chips = $("termChips");
      const first = chips.firstElementChild ?? chips;
      const area = $("clarifyBody").getBoundingClientRect();
      const bottom = first.getBoundingClientRect().bottom;
      if (bottom > area.bottom - 10) {
        $("clarifyBody").scrollBy({
          top: bottom - area.bottom + 22,
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      }
    }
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
    if (!snap || !clarifyReason) return;
    // Bound to the snapshot taken on open; a refresh that slid another card into view changes nothing here.
    const status = d.status(snap);
    if (status !== "live") {
      clarifyStatus = status;
      renderClarifyTarget();
      renderClarify();
      return;
    }
    const reason = clarifyReason;
    const words = reason === "term" ? [...clarifyPicked] : [];
    const note = ($("clarifyNote") as HTMLTextAreaElement).value.trim().slice(0, NOTE_MAX);
    const body: ClarifyPayload = {
      ...payloadTarget(snap),
      mode: "live",
      confirmLive: true,
      reason,
      unknownTerms: words,
      ...(note ? { note } : {}),
    };
    guardDoublePress(e, $("clarifySend"));
    if (!d.send(snap, body, t(`clarify.reason.${reason}.title`))) {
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
    if (clarifySnap) renderClarifyTarget();
  });
  document.addEventListener("swipedeck:custom-chips", () => {
    if (clarifyBackdrop && !clarifyBackdrop.hidden) renderClarifyQuickChips();
  });
  return clarifyBackdrop;
}
