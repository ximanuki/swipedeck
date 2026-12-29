// Unified comment & memo sheet: quick replies (prompt-picker.ts), textarea, memo save, and dictation
// through the shared SpeechController (language follows the UI locale). Per-card unsaved drafts
// survive close / backdrop tap and are cleared only by submit, memo save or 消す.

import { SheetAttachments } from "./sheet-attachments";
import { hideLayer, showLayer } from "./overlay-stack";
import type { ChatAttachment } from "../shared/agent-chat";
import type { Card } from "../shared/types";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import { $ } from "./dom";
import { endDoublePress, guardDoublePress } from "./double-press";
import { speechLang, t } from "./i18n";
import { PromptPicker } from "./prompt-picker";
import { SpeechController, type SpeechCtor } from "./speech";
import { snapshotOf, type TargetSnapshot, type TargetStatus } from "./target";
import { renderStaleNotice, renderTargetPill } from "./target-pill";

export { getSpeechCtor } from "./speech";

/** Memo text = selected quick replies (each in full) first, then the typed text, joined with " / " (empty parts dropped). */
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
  noteAttachmentHint?: HTMLElement | null;
  noteClear: HTMLButtonElement;
  send: HTMLButtonElement;
  close: HTMLButtonElement;
  /** Inline stale-target notice host (optional for embedders / unit tests). */
  stale?: HTMLElement | null;
  /** Sheet heading and textarea label (retitled in per-question answer mode; optional for tests). */
  title?: HTMLElement | null;
  label?: HTMLElement | null;
  /** Comment attachment & composer controls (optional for embedders / unit tests). */
  composer?: HTMLElement | null;
  attachBtn?: HTMLElement | null;
  attachInput?: HTMLInputElement | null;
  staging?: HTMLElement | null;
  attachStatus?: HTMLElement | null;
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
    noteAttachmentHint: document.getElementById("noteAttachmentHint"),
    noteClear: $("noteClear") as HTMLButtonElement,
    send: $("commentSend") as HTMLButtonElement,
    close: $("drawerClose") as HTMLButtonElement,
    stale: document.getElementById("drawerStale"),
    title: document.getElementById("drawerTitle"),
    label: document.querySelector<HTMLElement>("#drawer .dr-label"),
    composer: document.getElementById("commentComposer"),
    attachBtn: document.getElementById("commentAttach"),
    attachInput: document.getElementById("commentAttachInput") as HTMLInputElement | null,
    staging: document.getElementById("commentStaging"),
    attachStatus: document.getElementById("commentAttachStatus"),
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
  attachmentIds?: string[];
  attachments?: ChatAttachment[];
}

/** The per-card slice of CardUi the drawer reads and writes (saved memo + unsaved draft). */
export interface DrawerCardState {
  note: string;
  draftNote?: string;
  draftChips?: string[];
  /** Previously saved attachments (restored into the staging strip when editing a per-question comment). */
  attachments?: ChatAttachment[];
}

export class VoiceDrawer {
  private readonly picker: PromptPicker;
  private speech: SpeechController;
  private cardState: DrawerCardState | null = null;
  /** Immutable destination captured on open; submissions are bound to it, never to "the current card". */
  private snap: TargetSnapshot | null = null;
  private status: TargetStatus = "live";
  private answerMode: DrawerAnswerMode | null = null;
  private staleSink: DrawerCardState | null = null;
  private readonly files: SheetAttachments;

  hasUnsavedInput(): boolean {
    return this.files.hasStaged() || this.picker.dirty || !!(this.isOpen &&
      (this.els.input.value.trim() || this.picker.size || this.files.staged.length || this.submitting));
  }
  private submitting = false;
  /** Called whenever the drawer hides (close, send, memo save, 消す). */
  onHidden: (() => void) | null = null;
  onComposing?: (active: boolean) => void;

  constructor(
    private els: DrawerEls,
    /** Return false to keep the drawer open with the draft intact (e.g. the target went stale). */
    private onSubmit: (s: DrawerSubmit) => boolean | void,
    private onClose: () => void,
    private onSaveNote?: (text: string) => void,
    private onOpen?: () => void,
    speechCtor?: SpeechCtor | null,
  ) {
    this.picker = new PromptPicker(els.chips, () => {
      this.fitInput();
      this.refreshSend();
    });
    els.close.addEventListener("click", () => this.close());
    bindBackdropDismiss(els.backdrop, () => this.close());
    els.noteSave.addEventListener("click", () => this.saveNote());
    els.noteClear.addEventListener("click", () => this.clearNote());
    els.send.addEventListener("click", async (e) => {
      if (this.submitting) return;
      guardDoublePress(e, els.send);
      let sent = false;
      try {
        sent = await this.submit();
      } finally {
        if (!sent) endDoublePress(); // A successful send transfers the guard to the undo bar.
      }
    });
    els.input.addEventListener("input", () => {
      this.fitInput();
      this.refreshSend();
    });
    els.input.addEventListener("paste", () => {
      queueMicrotask(() => this.fitInput());
    });
    els.input.addEventListener("keydown", (e) => this.handleShortcut(e));
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", () => {
        if (this.isOpen) this.fitInput();
      });
    }
    els.drawer.addEventListener("keydown", (e) => {
      if (!this.isOpen) return;
      const target = e.target as Element | null;
      if (target === els.input) return;
      if (target?.closest(".prompt-editor")) return;
      this.handleShortcut(e);
    });
    this.speech = new SpeechController({
      btn: els.voiceBtn,
      statusEl: els.voiceStatus,
      textEl: els.voiceText,
      inputEl: els.input,
      getLang: speechLang,
      onTranscript: () => {
        this.fitInput();
        this.refreshSend();
      },
      ...(speechCtor !== undefined ? { ctor: speechCtor } : {}),
    });
    this.files = new SheetAttachments(els, () => this.status === "live" && !this.submitting, () => {
      this.renderAttachments();
      this.refreshSend();
    });
  }

  /**
   * Auto-grows `#commentInput` cleanly from 1 line (44px) up to 4 lines (then scrolls inside).
   * Toggles `data-multiline="true"` on `#commentComposer` once content exceeds 1 line so the
   * composer switches from a vertically centered 1-line capsule to a bottom-aligned multi-line box.
   */
  fitInput(): void {
    const inp = this.els.input;
    const composer = this.els.composer ?? inp.closest?.<HTMLElement>(".dr-composer") ?? null;
    if (!inp.style) return;

    const cs = typeof getComputedStyle === "function" ? getComputedStyle(inp) : null;
    const lineH = Number.parseFloat(cs?.lineHeight ?? "") || 24;
    const padTop = Number.parseFloat(cs?.paddingTop ?? "") || 10;
    const padBot = Number.parseFloat(cs?.paddingBottom ?? "") || 10;
    const padY = padTop + padBot;
    const oneLine = Math.max(44, Math.round(lineH + padY));
    const max4Lines = Math.round(lineH * 4 + padY);

    if (!inp.value) {
      inp.style.height = `${oneLine}px`;
      inp.style.overflowY = "hidden";
      if (composer) composer.dataset.multiline = "false";
      return;
    }

    inp.style.height = "auto";
    const measured = typeof inp.scrollHeight === "number" && inp.scrollHeight > 0 ? inp.scrollHeight : oneLine;
    const clamped = Math.max(oneLine, Math.min(measured, max4Lines));
    const isMultiline = clamped > oneLine + 4 || inp.value.includes("\n");
    inp.style.height = `${clamped}px`;
    inp.style.overflowY = measured > max4Lines + 1 ? "auto" : "hidden";
    if (composer) composer.dataset.multiline = isMultiline ? "true" : "false";
  }

  private renderAttachments(): void {
    const { noteSave, noteAttachmentHint } = this.els;
    const showHint = !this.answerMode && this.files.staged.length > 0;
    noteSave.disabled = !this.canSaveNote();
    noteSave.setAttribute("aria-disabled", String(noteSave.disabled));
    if (noteAttachmentHint) {
      noteAttachmentHint.hidden = !showHint;
      const hint = showHint ? t("drawer.noteAttachmentHint") : "";
      if (noteAttachmentHint.textContent !== hint) noteAttachmentHint.textContent = hint;
      if (showHint) noteSave.setAttribute("aria-describedby", noteAttachmentHint.id);
      else noteSave.removeAttribute("aria-describedby");
    }
    this.files.renderAttachments();
  }

  addFiles(files: readonly File[]): Promise<void> {
    return this.files.addFiles(files);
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
    this.renderAttachments();
  }

  /**
   * Live refresh hook: "gone" / "changed" keeps the target locked, keeps every typed character, shows
   * the inline notice and blocks Send / memo save. "live" lifts the block again.
   */
  setTargetStatus(status: TargetStatus): void {
    if (!this.snap) return;
    this.status = status;
    this.renderTarget();
    this.renderAttachments();
    this.refreshSend();
  }

  private renderTarget(): void {
    renderTargetPill(this.els.target, this.snap, this.status);
    renderStaleNotice(this.els.stale, this.snap ? this.status : "live", () => mergeNote(this.selectedChips(), this.els.input.value), "comment-stale");
  }

  refreshLocale(): void {
    this.picker.render();
    this.renderTarget();
    this.renderAttachments();
    if (this.isOpen) this.applyMode();
    this.speech.refreshIdle();
  }

  /** The selected quick replies, each in full, in the order on screen. */
  selectedChips(): string[] {
    return this.picker.prompts();
  }

  /**
   * Opens for `card`. `state` is the card's CardUi (or just a saved memo string): an unsaved draft
   * (draftNote / draftChips) wins over the saved memo.
   */
  open(card: Card | TargetSnapshot | undefined, state: DrawerCardState | string = "", opts: DrawerOpenOptions = {}): void {
    if (this.isOpen) this.close();
    this.snap = !card ? null : "cardId" in card ? card : snapshotOf(card);
    this.status = "live";
    this.submitting = false;
    // Answer mode needs a frozen question on the target; without one the drawer is a plain comment.
    this.answerMode = opts.answer && this.snap?.question ? { ...opts.answer } : null;
    this.staleSink = this.answerMode ? (opts.staleSink ?? null) : null;
    const st: DrawerCardState = typeof state === "string" ? { note: state } : state;
    this.cardState = typeof state === "string" ? null : state;
    this.files.open(this.snap, this.mode, st.attachments);
    // One that was rewritten or deleted since then stays in the draft, as text.
    const lost = this.picker.opened(st.draftChips ?? []);
    this.els.input.value = lost.length ? mergeNote(lost, st.draftNote ?? st.note) : (st.draftNote ?? st.note);
    this.els.noteClear.hidden = !st.note.trim() && !(st.draftNote ?? "").trim();
    this.applyMode();
    this.renderTarget();
    this.speech.refreshIdle();
    const wasHidden = this.els.backdrop.hidden;
    this.els.backdrop.hidden = false;
    showLayer(this.els.backdrop, () => this.close());
    this.files.checkRestored();
    markBackdropOpened(this.els.backdrop);
    if (wasHidden) this.onOpen?.();
    document.body.classList.add("sheet-open");
    this.fitInput();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (this.isOpen) this.fitInput();
      });
    }
    this.refreshSend();
  }

  private hide(): void {
    this.speech.stop();
    this.els.backdrop.hidden = true;
    hideLayer(this.els.backdrop);
    document.body.classList.remove("sheet-open");
    this.onComposing?.(false);
    this.onHidden?.();
  }

  private clearDraft(): void {
    if (!this.cardState) return;
    delete this.cardState.draftNote;
    delete this.cardState.draftChips;
  }

  private canSaveNote(): boolean {
    return !!this.snap && this.status === "live" && !this.answerMode && !this.submitting && !this.files.staged.length;
  }

  private saveNote(): void {
    if (!this.canSaveNote()) return;
    const text = mergeNote(this.selectedChips(), this.els.input.value);
    this.files.clearAttachments();
    this.clearDraft();
    this.hide();
    this.onSaveNote?.(text);
  }

  private clearNote(): void {
    if (this.status !== "live") return;
    this.els.input.value = "";
    this.picker.clear();
    this.files.clearAttachments();
    this.fitInput();
    this.saveNote();
  }

  /** Detach the live upload list before hiding. Callbacks only paint their own draft. */
  close(): void {
    if (!this.isOpen) return;
    this.files.close(this.snap, this.mode, !!this.cardState?.attachments?.length);
    this.submitting = false;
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

  private refreshSend(): void {
    const uploading = this.files.isUploadingAttachments();
    const readyCount = this.files.readyAttachments().length;
    const empty = !this.els.input.value.trim() && this.picker.size === 0 && readyCount === 0;
    if (this.isOpen) this.onComposing?.(!empty || uploading || this.mode === "answer");
    const blocked = empty || uploading || this.submitting || this.status !== "live";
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

  /** A token may expire during the undo window. Check each reference when the owner reopens. */
  restoreRejected(target: TargetSnapshot, attachments: ChatAttachment[]): void {
    this.files.restoreRejected(target, attachments);
  }

  private async submit(): Promise<boolean> {
    if (this.submitting || !this.isOpen || this.files.isUploadingAttachments()) return false;
    // Existing answer metadata is already part of a saved pick. Keep that edit path synchronous.
    if (this.files.staged.some((item) => !this.cardState?.attachments?.some((a) => a.id === item.attachment?.id))) {
      const generation = this.files.generation;
      const items = this.files.staged.slice();
      const typed = this.els.input.value;
      const selected = this.selectedChips();
      this.submitting = true;
      this.refreshSend();
      const valid = await this.files.checkAttachments();
      if (generation !== this.files.generation) return false;
      this.submitting = false;
      this.refreshSend();
      if (!valid || items.some((item) => !this.files.staged.includes(item))) return false;
      if (typed !== this.els.input.value || selected.join("\0") !== this.selectedChips().join("\0")) return false;
    }
    const text = this.els.input.value.trim();
    const chips = this.selectedChips();
    const attachments = this.files.readyAttachments();
    const attachmentIds = attachments.map((a) => a.id);
    if (this.files.isUploadingAttachments()) return false;
    if (!text && chips.length === 0 && attachmentIds.length === 0) return false;
    if (this.status !== "live") {
      // Re-assert the block (and the notice) even if something re-enabled the button.
      this.setTargetStatus(this.status);
      return false;
    }
    this.submitting = true;
    this.renderAttachments();
    this.refreshSend();
    // The owner's words leave the drawer only once the bound target accepted them.
    const payload: DrawerSubmit =
      attachmentIds.length > 0 ? { text, chips, attachmentIds, attachments } : { text, chips };
    if (this.onSubmit(payload) === false) {
      this.submitting = false;
      this.renderAttachments();
      this.refreshSend();
      return false;
    }
    this.files.clearAttachments();
    this.clearDraft();
    this.els.input.value = "";
    this.fitInput();
    this.submitting = false;
    this.hide();
    return true;
  }
}
