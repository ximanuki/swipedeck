// Unified comment & memo sheet: quick chips, textarea, memo save, and dictation through the shared
// SpeechController (language follows the UI locale). Per-card unsaved drafts survive close / backdrop
// tap and are cleared only by submit, memo save or 消す.

import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import type { Card } from "../shared/types";
import { $ } from "./dom";
import { speechLang, t } from "./i18n";
import { SpeechController, type SpeechCtor } from "./speech";

export { getSpeechCtor } from "./speech";

const CHIP_KEYS = ["chip.0", "chip.1", "chip.2", "chip.3", "chip.4"] as const;

/** Quick instruction chips in the active UI language. */
export function quickChips(): string[] {
  return CHIP_KEYS.map((k) => t(k));
}

/** Japanese quick chips (kept for callers that need the canonical list). */
export const QUICK_CHIPS = ["方向性OK・細部だけ直して", "もう一段詰めて", "別案を3つ", "一旦止めて相談", "急ぎで"] as const;

/** Memo text = selected chips first, then the typed text, joined with " / " (empty parts dropped). */
export function mergeNote(chips: readonly string[], text: string): string {
  return [...chips, text.trim()].filter(Boolean).join(" / ");
}

export interface DrawerEls {
  backdrop: HTMLElement;
  drawer: HTMLElement;
  target: HTMLElement;
  chips: HTMLElement;
  input: HTMLTextAreaElement;
  voiceBtn: HTMLButtonElement;
  voiceText: HTMLElement;
  voiceStatus: HTMLElement;
  noteSave: HTMLButtonElement;
  noteClear: HTMLButtonElement;
  send: HTMLButtonElement;
  close: HTMLButtonElement;
}

/** The drawer's elements from index.html. */
export function drawerElements(): DrawerEls {
  return {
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
  };
}

export interface DrawerSubmit {
  text: string;
  chips: string[];
}

/** The per-card slice of CardUi the drawer reads and writes (saved memo + unsaved draft). */
export interface DrawerCardState {
  note: string;
  draftNote?: string;
  draftChips?: string[];
}

export class VoiceDrawer {
  private selected = new Set<string>();
  private labels: string[];
  private speech: SpeechController;
  private cardState: DrawerCardState | null = null;
  private currentCard: Card | undefined;

  constructor(
    private els: DrawerEls,
    private onSubmit: (s: DrawerSubmit) => void,
    private onClose: () => void,
    private onSaveNote?: (text: string) => void,
    private onOpen?: () => void,
    speechCtor?: SpeechCtor | null,
  ) {
    this.labels = quickChips();
    this.labels.forEach((label, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = label;
      b.dataset.chip = label;
      b.setAttribute("data-testid", `quick-chip-${i}`);
      b.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-label", t("drawer.chipAria", { label }));
      b.addEventListener("click", () => this.toggleChip(label, b));
      els.chips.appendChild(b);
    });
    els.close.addEventListener("click", () => this.close());
    bindBackdropDismiss(els.backdrop, () => this.close());
    els.noteSave.addEventListener("click", () => this.saveNote());
    els.noteClear.addEventListener("click", () => this.clearNote());
    els.send.addEventListener("click", () => this.submit());
    els.input.addEventListener("input", () => this.refreshSend());
    this.speech = new SpeechController({
      btn: els.voiceBtn,
      statusEl: els.voiceStatus,
      textEl: els.voiceText,
      inputEl: els.input,
      getLang: speechLang,
      onTranscript: () => this.refreshSend(),
      ...(speechCtor !== undefined ? { ctor: speechCtor } : {}),
    });
  }

  get supported(): boolean {
    return this.speech.supported;
  }

  get isOpen(): boolean {
    return !this.els.backdrop.hidden;
  }

  refreshLocale(): void {
    const selectedIndexes = this.labels.flatMap((label, i) => this.selected.has(label) ? [i] : []);
    this.labels = quickChips();
    this.selected = new Set(selectedIndexes.map((i) => this.labels[i]).filter((v): v is string => !!v));
    this.els.chips.replaceChildren();
    this.labels.forEach((label, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = label;
      b.dataset.chip = label;
      b.setAttribute("data-testid", `quick-chip-${i}`);
      b.setAttribute("aria-pressed", String(this.selected.has(label)));
      b.setAttribute("aria-label", t("drawer.chipAria", { label }));
      b.addEventListener("click", () => this.toggleChip(label, b));
      this.els.chips.appendChild(b);
    });
    if (this.currentCard) {
      this.els.target.textContent = t("drawer.target", {
        bot: this.currentCard.botName,
        n: this.currentCard.itemNumber,
        title: this.currentCard.title,
      });
    }
    this.speech.refreshIdle();
  }

  /** Selected chip labels in display order. */
  selectedChips(): string[] {
    return this.labels.filter((c) => this.selected.has(c));
  }

  /**
   * Opens for `card`. `state` is the card's CardUi (or just a saved memo string): an unsaved draft
   * (draftNote / draftChips) wins over the saved memo.
   */
  open(card: Card | undefined, state: DrawerCardState | string = ""): void {
    this.currentCard = card;
    const st: DrawerCardState = typeof state === "string" ? { note: state } : state;
    this.cardState = typeof state === "string" ? null : state;
    this.selected = new Set((st.draftChips ?? []).filter((c) => this.labels.includes(c)));
    this.els.chips.querySelectorAll<HTMLElement>("button[data-chip]").forEach((b) => b.setAttribute("aria-pressed", String(this.selected.has(b.dataset.chip ?? ""))));
    this.els.input.value = st.draftNote ?? st.note;
    this.els.noteClear.hidden = !st.note.trim() && !(st.draftNote ?? "").trim();
    this.els.noteSave.disabled = !card;
    this.els.target.textContent = card ? t("drawer.target", { bot: card.botName, n: card.itemNumber, title: card.title }) : t("drawer.noTarget");
    this.speech.refreshIdle();
    const wasHidden = this.els.backdrop.hidden;
    this.els.backdrop.hidden = false;
    markBackdropOpened(this.els.backdrop);
    if (wasHidden) this.onOpen?.();
    document.body.classList.add("sheet-open");
    this.refreshSend();
  }

  private hide(): void {
    this.speech.stop();
    this.els.backdrop.hidden = true;
    document.body.classList.remove("sheet-open");
  }

  private clearDraft(): void {
    if (!this.cardState) return;
    delete this.cardState.draftNote;
    delete this.cardState.draftChips;
  }

  private saveNote(): void {
    const text = mergeNote(this.selectedChips(), this.els.input.value);
    this.clearDraft();
    this.hide();
    this.onSaveNote?.(text);
  }

  private clearNote(): void {
    this.els.input.value = "";
    this.selected.clear();
    this.saveNote();
  }

  /** Closes without sending; keeps what was typed / picked as this card's draft. */
  close(): void {
    if (this.cardState) {
      const value = this.els.input.value;
      const chips = this.selectedChips();
      if (value !== this.cardState.note || chips.length) {
        this.cardState.draftNote = value;
        this.cardState.draftChips = chips;
      } else {
        this.clearDraft();
      }
    }
    this.hide();
    this.onClose();
  }

  private toggleChip(label: string, btn: HTMLElement): void {
    if (this.selected.has(label)) this.selected.delete(label);
    else this.selected.add(label);
    btn.setAttribute("aria-pressed", String(this.selected.has(label)));
    this.refreshSend();
  }

  private refreshSend(): void {
    const empty = !this.els.input.value.trim() && this.selected.size === 0;
    this.els.send.disabled = empty;
    this.els.send.setAttribute("aria-disabled", String(empty));
  }

  private submit(): void {
    const text = this.els.input.value.trim();
    const chips = this.selectedChips();
    if (!text && chips.length === 0) return;
    this.clearDraft();
    this.hide();
    this.onSubmit({ text, chips });
  }
}
