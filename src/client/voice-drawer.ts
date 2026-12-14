// Unified comment & memo sheet: built-in + custom quick chips, textarea, memo save, and dictation
// through the shared SpeechController (language follows the UI locale). Per-card unsaved drafts
// survive close / backdrop tap and are cleared only by submit, memo save or 消す.

import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import type { Card } from "../shared/types";
import { addCustomChip, CUSTOM_CHIP_MAX_LEN, CUSTOM_CHIPS_MAX, loadCustomChips, removeCustomChip } from "./custom-chips";
import { $ } from "./dom";
import { speechLang, t } from "./i18n";
import { SpeechController, type SpeechCtor } from "./speech";
import { snapshotOf, type TargetSnapshot, type TargetStatus } from "./target";
import { renderStaleNotice, renderTargetPill } from "./target-pill";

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
  /** Inline stale-target notice host (optional for embedders / unit tests). */
  stale?: HTMLElement | null;
  /** Sheet heading and textarea label (retitled in per-question answer mode; optional for tests). */
  title?: HTMLElement | null;
  label?: HTMLElement | null;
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
    stale: document.getElementById("drawerStale"),
    title: document.getElementById("drawerTitle"),
    label: document.querySelector<HTMLElement>("#drawer .dr-label"),
  };
}

/**
 * Per-question answer mode (「コメントで答える」 on a multi-question card): the words become the answer
 * to the snapshotted question (`target.question`) instead of a comment. `final` = saving it answers the
 * last open question, so the primary button reads 全問まとめて送信 instead of この問いに確定して次へ.
 */
export interface DrawerAnswerMode {
  final: boolean;
}

export interface DrawerOpenOptions {
  answer?: DrawerAnswerMode;
  /**
   * Answer mode: where the words go when the drawer is closed while its target is stale (the
   * question's own draft slot may belong to an older ask round by then), so nothing typed is lost.
   */
  staleSink?: DrawerCardState;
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
  private customLabels: string[];
  private addFormOpen = false;
  private addError: string | null = null;
  private speech: SpeechController;
  private cardState: DrawerCardState | null = null;
  /** Immutable destination captured on open; submissions are bound to it, never to "the current card". */
  private snap: TargetSnapshot | null = null;
  private status: TargetStatus = "live";
  private answerMode: DrawerAnswerMode | null = null;
  private staleSink: DrawerCardState | null = null;
  /** Called whenever the drawer hides (close, send, memo save, 消す). */
  onHidden: (() => void) | null = null;

  constructor(
    private els: DrawerEls,
    /** Return false to keep the drawer open with the draft intact (e.g. the target went stale). */
    private onSubmit: (s: DrawerSubmit) => boolean | void,
    private onClose: () => void,
    private onSaveNote?: (text: string) => void,
    private onOpen?: () => void,
    speechCtor?: SpeechCtor | null,
  ) {
    this.labels = quickChips();
    this.customLabels = loadCustomChips();
    this.renderChips();
    els.close.addEventListener("click", () => this.close());
    bindBackdropDismiss(els.backdrop, () => this.close());
    els.noteSave.addEventListener("click", () => this.saveNote());
    els.noteClear.addEventListener("click", () => this.clearNote());
    els.send.addEventListener("click", () => this.submit());
    els.input.addEventListener("input", () => this.refreshSend());
    els.input.addEventListener("keydown", (e) => this.handleShortcut(e));
    els.drawer.addEventListener("keydown", (e) => {
      if (!this.isOpen) return;
      const target = e.target as Element | null;
      if (target === els.input) return;
      if (target?.closest('[data-testid="custom-chip-input"], .chip-add-input, .chip-add-form')) return;
      this.handleShortcut(e);
    });
    document.addEventListener("swipedeck:custom-chips", () => {
      this.customLabels = loadCustomChips();
      const valid = new Set(this.allLabels());
      for (const s of [...this.selected]) if (!valid.has(s)) this.selected.delete(s);
      this.renderChips();
      this.refreshSend();
    });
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

  /** The snapshotted destination of the open (or last opened) drawer. */
  get target(): TargetSnapshot | null {
    return this.snap;
  }

  get targetStatus(): TargetStatus {
    return this.status;
  }

  /** "answer" while open for a per-question free-comment answer, else "comment". */
  get mode(): "comment" | "answer" {
    return this.answerMode ? "answer" : "comment";
  }

  /** Retitles the sheet for the current mode (comment & memo vs per-question answer). */
  private applyMode(): void {
    const a = this.answerMode;
    const e = this.els;
    e.drawer.dataset.mode = a ? "answer" : "comment";
    if (e.title) e.title.textContent = t(a ? "drawer.answerTitle" : "drawer.title");
    if (e.label) e.label.textContent = t(a ? "drawer.answerLabel" : "drawer.label");
    e.input.placeholder = t(a ? "drawer.answerPlaceholder" : "drawer.placeholder");
    const sendText = a ? t(a.final ? "drawer.answerSendAll" : "drawer.answerNext") : t("drawer.send");
    e.send.textContent = sendText;
    e.send.setAttribute("aria-label", sendText);
    e.send.dataset.final = a ? String(a.final) : "";
    // The memo (ひとこと) belongs to the whole decision, not to one question's answer.
    e.noteSave.hidden = !!a;
    if (a) e.noteClear.hidden = true;
  }

  /**
   * Live refresh hook: "gone" / "changed" keeps the target locked, keeps every typed character, shows
   * the inline notice and blocks Send / memo save. "live" lifts the block again.
   */
  setTargetStatus(status: TargetStatus): void {
    if (!this.snap) return;
    this.status = status;
    this.renderTarget();
    this.els.noteSave.disabled = status !== "live";
    this.refreshSend();
  }

  private renderTarget(): void {
    renderTargetPill(this.els.target, this.snap, this.status);
    renderStaleNotice(this.els.stale, this.snap ? this.status : "live", () => mergeNote(this.selectedChips(), this.els.input.value), "comment-stale");
  }

  private allLabels(): string[] {
    return [...this.labels, ...this.customLabels];
  }

  private renderChips(): void {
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

    this.customLabels.forEach((label, i) => {
      const wrap = document.createElement("span");
      wrap.className = "chip-custom-wrap";
      wrap.setAttribute("data-testid", `custom-chip-wrap-${i}`);

      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip chip-custom";
      b.textContent = label;
      b.dataset.chip = label;
      b.dataset.customChip = "true";
      b.setAttribute("data-testid", `custom-chip-${i}`);
      b.setAttribute("aria-pressed", String(this.selected.has(label)));
      b.setAttribute("aria-label", t("drawer.chipAria", { label }));
      b.addEventListener("click", () => this.toggleChip(label, b));

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "chip-remove";
      rm.textContent = "×";
      rm.setAttribute("data-testid", `custom-chip-remove-${i}`);
      rm.setAttribute("aria-label", t("drawer.chipRemoveAria", { label }));
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selected.delete(label);
        this.customLabels = removeCustomChip(label);
        this.addError = null;
        this.renderChips();
        this.refreshSend();
        document.dispatchEvent(new CustomEvent("swipedeck:custom-chips"));
      });

      wrap.append(b, rm);
      this.els.chips.appendChild(wrap);
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "chip chip-add";
    addBtn.textContent = t("drawer.chipAdd");
    addBtn.setAttribute("data-testid", "quick-chip-add");
    addBtn.setAttribute("aria-label", t("drawer.chipAddAria"));
    addBtn.setAttribute("aria-expanded", String(this.addFormOpen));
    addBtn.disabled = !this.addFormOpen && this.customLabels.length >= CUSTOM_CHIPS_MAX;
    addBtn.addEventListener("click", () => {
      this.addFormOpen = !this.addFormOpen;
      this.addError = null;
      this.renderChips();
      if (this.addFormOpen) {
        this.els.chips.querySelector<HTMLInputElement>("[data-testid=custom-chip-input]")?.focus();
      }
    });
    this.els.chips.appendChild(addBtn);

    if (this.addFormOpen) {
      const form = document.createElement("div");
      form.className = "chip-add-form";
      form.setAttribute("data-testid", "custom-chip-form");

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "chip-add-input";
      inp.maxLength = CUSTOM_CHIP_MAX_LEN;
      inp.placeholder = t("drawer.chipAddPlaceholder");
      inp.setAttribute("aria-label", t("drawer.chipAddPlaceholder"));
      inp.setAttribute("data-testid", "custom-chip-input");

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn ink sm";
      saveBtn.textContent = t("drawer.chipAddSave");
      saveBtn.setAttribute("data-testid", "custom-chip-save");

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn paper sm";
      cancelBtn.textContent = t("drawer.chipAddCancel");
      cancelBtn.setAttribute("data-testid", "custom-chip-cancel");

      const commitAdd = () => {
        const res = addCustomChip(inp.value, { builtIn: this.labels });
        this.customLabels = res.chips;
        if (!res.added) {
          if (res.reason === "limit") this.addError = t("drawer.chipLimit", { max: CUSTOM_CHIPS_MAX });
          else if (res.reason === "duplicate") this.addError = t("drawer.chipDuplicate");
          else this.addError = null;
          this.renderChips();
          this.els.chips.querySelector<HTMLInputElement>("[data-testid=custom-chip-input]")?.focus();
          return;
        }
        this.addFormOpen = false;
        this.addError = null;
        this.renderChips();
        document.dispatchEvent(new CustomEvent("swipedeck:custom-chips"));
      };

      saveBtn.addEventListener("click", commitAdd);
      cancelBtn.addEventListener("click", () => {
        this.addFormOpen = false;
        this.addError = null;
        this.renderChips();
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.repeat && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          commitAdd();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          this.addFormOpen = false;
          this.addError = null;
          this.renderChips();
        }
      });

      form.append(inp, saveBtn, cancelBtn);
      this.els.chips.appendChild(form);
    }

    if (this.addError) {
      const msg = document.createElement("p");
      msg.className = "chip-add-msg";
      msg.setAttribute("role", "status");
      msg.setAttribute("data-testid", "custom-chip-msg");
      msg.textContent = this.addError;
      this.els.chips.appendChild(msg);
    }
  }

  refreshLocale(): void {
    const selectedBuiltIn = this.labels.flatMap((label, i) => (this.selected.has(label) ? [i] : []));
    const selectedCustom = this.customLabels.filter((label) => this.selected.has(label));
    this.labels = quickChips();
    this.customLabels = loadCustomChips();
    this.selected = new Set([
      ...selectedBuiltIn.map((i) => this.labels[i]).filter((v): v is string => !!v),
      ...selectedCustom.filter((v) => this.customLabels.includes(v)),
    ]);
    this.renderChips();
    this.renderTarget();
    if (this.isOpen) this.applyMode();
    this.speech.refreshIdle();
  }

  /** Selected chip labels in display order (built-in first, then custom). */
  selectedChips(): string[] {
    return this.allLabels().filter((c) => this.selected.has(c));
  }

  /**
   * Opens for `card`. `state` is the card's CardUi (or just a saved memo string): an unsaved draft
   * (draftNote / draftChips) wins over the saved memo.
   */
  open(card: Card | TargetSnapshot | undefined, state: DrawerCardState | string = "", opts: DrawerOpenOptions = {}): void {
    this.snap = !card ? null : "cardId" in card ? card : snapshotOf(card);
    this.status = "live";
    // Answer mode needs a frozen question on the target; without one the drawer is a plain comment.
    this.answerMode = opts.answer && this.snap?.question ? { ...opts.answer } : null;
    this.staleSink = this.answerMode ? (opts.staleSink ?? null) : null;
    this.customLabels = loadCustomChips();
    this.addFormOpen = false;
    this.addError = null;
    const st: DrawerCardState = typeof state === "string" ? { note: state } : state;
    this.cardState = typeof state === "string" ? null : state;
    const valid = this.allLabels();
    this.selected = new Set((st.draftChips ?? []).filter((c) => valid.includes(c)));
    this.renderChips();
    this.els.input.value = st.draftNote ?? st.note;
    this.els.noteClear.hidden = !st.note.trim() && !(st.draftNote ?? "").trim();
    this.els.noteSave.disabled = !card;
    this.applyMode();
    this.renderTarget();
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
    this.onHidden?.();
  }

  private clearDraft(): void {
    if (!this.cardState) return;
    delete this.cardState.draftNote;
    delete this.cardState.draftChips;
  }

  private saveNote(): void {
    if (this.status !== "live") return;
    const text = mergeNote(this.selectedChips(), this.els.input.value);
    this.clearDraft();
    this.hide();
    this.onSaveNote?.(text);
  }

  private clearNote(): void {
    if (this.status !== "live") return;
    this.els.input.value = "";
    this.selected.clear();
    this.saveNote();
  }

  /** Closes without sending; keeps what was typed / picked as this card's draft. */
  close(): void {
    if (this.answerMode && this.status !== "live" && this.staleSink) {
      // The question's own slot may already belong to a newer ask: park the words on the card's
      // comment draft instead (shown with the stale notice + Copy when the drawer opens again).
      const value = mergeNote(this.selectedChips(), this.els.input.value);
      if (value.trim()) {
        this.staleSink.draftNote = value;
        this.staleSink.draftChips = [];
      }
      this.clearDraft();
    } else if (this.cardState) {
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
    const blocked = empty || this.status !== "live";
    this.els.send.disabled = blocked;
    this.els.send.setAttribute("aria-disabled", String(blocked));
  }

  private handleShortcut(e: KeyboardEvent): void {
    if (!this.isOpen || e.repeat || this.els.send.disabled) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      e.stopPropagation();
      this.submit();
    }
  }

  private submit(): void {
    const text = this.els.input.value.trim();
    const chips = this.selectedChips();
    if (!text && chips.length === 0) return;
    if (this.status !== "live") {
      // Re-assert the block (and the notice) even if something re-enabled the button.
      this.setTargetStatus(this.status);
      return;
    }
    // The owner's words leave the drawer only once the bound target accepted them.
    if (this.onSubmit({ text, chips }) === false) return;
    this.clearDraft();
    this.hide();
  }
}
