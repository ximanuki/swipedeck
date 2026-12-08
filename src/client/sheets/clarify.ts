// 分からん (clarify) sheet: reason, unknown words, note -> hand-off to the bot through the undo window.
// Wave 3 adds dictation here through the shared SpeechController (src/client/speech.ts).

import { bindBackdropDismiss } from "../backdrop";
import type { Card, ClarifyPayload, ClarifyReason } from "../../shared/types";
import { CLARIFY_REASONS, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../../shared/types";
import { cleanWord, sameWord, termCandidates } from "../../shared/clarify";
import { setSheetAvatar } from "../avatars";
import { addCustomChip, CUSTOM_CHIP_MAX_LEN, CUSTOM_CHIPS_MAX, loadCustomChips, removeCustomChip } from "../custom-chips";
import { $ } from "../dom";
import { hideSheet, registerSheet, showSheet } from "./base";
import { SpeechController } from "../speech";
import { speechLang, t } from "../i18n";
import { quickChips } from "../voice-drawer";

export interface ClarifyDeps {
  current: () => Card | undefined;
  isBusy: () => boolean;
  knownWords: () => string[];
  /** Closes the fullscreen viewer if open. */
  closeViewer: () => void;
  /** Takes the card off the deck and schedules POST /api/clarify through the undo pipeline. */
  send: (card: Card, body: ClarifyPayload, reasonTitle: string) => void;
}

let deps: ClarifyDeps | null = null;
let clarifyBackdrop: HTMLElement | null = null;
let clarifyCard: Card | null = null;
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
    const title = document.createElement("b");
    title.textContent = t(`clarify.reason.${r}.title`);
    const h = document.createElement("small");
    h.textContent = t(`clarify.reason.${r}.hint`);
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
  ($("clarifySend") as HTMLButtonElement).disabled = !ok;
}

export function openClarify(): void {
  const d = deps;
  if (!d || !clarifyBackdrop) return;
  const card = d.current();
  if (!card || d.isBusy()) return;
  clarifyCard = card;
  clarifyReason = null;
  clarifyPicked = new Set();
  clarifyWords = termCandidates(card, d.knownWords());
  clarifyChipFormOpen = false;
  clarifyChipError = null;
  ($("clarifyNote") as HTMLTextAreaElement).value = "";
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), card.botName);
  $("clarifyTarget").textContent = t("clarify.target", { bot: card.botName, n: card.itemNumber });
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
  clarifyBackdrop = registerSheet($("clarifyBackdrop"));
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
    renderClarify();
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
  $("clarifySend").addEventListener("click", () => {
    const card = clarifyCard;
    if (!card || !clarifyReason || d.current() !== card) {
      closeClarifySheet();
      return;
    }
    const reason = clarifyReason;
    const words = reason === "term" ? [...clarifyPicked] : [];
    const note = ($("clarifyNote") as HTMLTextAreaElement).value.trim().slice(0, NOTE_MAX);
    closeClarifySheet();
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
    d.send(card, body, t(`clarify.reason.${reason}.title`));
  });
  document.addEventListener("swipedeck:locale", () => {
    clarifySpeech?.refreshIdle();
    renderClarifyQuickChips();
  });
  document.addEventListener("swipedeck:custom-chips", () => {
    if (clarifyBackdrop && !clarifyBackdrop.hidden) renderClarifyQuickChips();
  });
  return clarifyBackdrop;
}
