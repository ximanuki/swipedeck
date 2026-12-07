// 分からん (clarify) sheet: reason, unknown words, note -> hand-off to the bot through the undo window.
// Wave 3 adds dictation here through the shared SpeechController (src/client/speech.ts).

import { bindBackdropDismiss } from "../backdrop";
import type { Card, ClarifyPayload, ClarifyReason } from "../../shared/types";
import { CLARIFY_REASONS, NOTE_MAX, UNKNOWN_TERMS_MAX } from "../../shared/types";
import { cleanWord, REASON_JA, sameWord, termCandidates } from "../../shared/clarify";
import { setSheetAvatar } from "../avatars";
import { $ } from "../dom";
import { hideSheet, registerSheet, showSheet } from "./base";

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

export function openClarify(): void {
  const d = deps;
  if (!d || !clarifyBackdrop) return;
  const card = d.current();
  if (!card || d.isBusy()) return;
  clarifyCard = card;
  clarifyReason = null;
  clarifyPicked = new Set();
  clarifyWords = termCandidates(card, d.knownWords());
  ($("clarifyNote") as HTMLTextAreaElement).value = "";
  ($("termInput") as HTMLInputElement).value = "";
  setSheetAvatar(document.querySelector("#clarifySheet > .dr-head"), card.botName);
  $("clarifyTarget").textContent = `${card.botName} #${card.itemNumber} に言い直しを頼みます`;
  renderClarify();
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
  $("clarifyClose").addEventListener("click", () => hideSheet(clarifyBackdrop!));
  bindBackdropDismiss(clarifyBackdrop, () => hideSheet(clarifyBackdrop!));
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
      hideSheet(clarifyBackdrop!);
      return;
    }
    const reason = clarifyReason;
    const words = reason === "term" ? [...clarifyPicked] : [];
    const note = ($("clarifyNote") as HTMLTextAreaElement).value.trim().slice(0, NOTE_MAX);
    hideSheet(clarifyBackdrop!);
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
    d.send(card, body, REASON_JA[reason].title);
  });
  return clarifyBackdrop;
}
