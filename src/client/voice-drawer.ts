// Unified comment & memo sheet: built-in + custom quick chips, textarea, memo save, and dictation
// through the shared SpeechController (language follows the UI locale). Per-card unsaved drafts
// survive close / backdrop tap and are cleared only by submit, memo save or 消す.

import { DraftAttachments, invalidAttachments, releaseItems, type AttachmentDraft } from "./draft-attachments";
import { hideLayer, showLayer } from "./overlay-stack";
import { CHAT_ATTACH_ACCEPT, CHAT_ATTACH_MAX_COUNT, isRasterImageAttachment, type ChatAttachment } from "../shared/agent-chat";
import type { Card } from "../shared/types";
import { pickerAccept } from "./android-app";
import { ApiError, newRequestId } from "./api";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import {
  renderStagedStrip,
  resolveClientFile,
  uploadAttachment,
  type StagedAttachment,
} from "./chat-attachments";
import { addCustomChip, CUSTOM_CHIP_MAX_LEN, CUSTOM_CHIPS_MAX, loadCustomChips, removeCustomChip } from "./custom-chips";
import { $ } from "./dom";
import { endDoublePress, guardDoublePress } from "./double-press";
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
  private readonly drafts = new DraftAttachments();
  private draft: AttachmentDraft = { items: [] };
  private get staged(): StagedAttachment[] { return this.draft.items; }
  private generation = 0;

  hasUnsavedInput(): boolean {
    return this.drafts.hasStaged() || !!(this.isOpen &&
      (this.els.input.value.trim() || this.selected.size || this.staged.length || this.submitting));
  }
  private dragDepth = 0;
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
    this.labels = quickChips();
    this.customLabels = loadCustomChips();
    this.renderChips();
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
      onTranscript: () => {
        this.fitInput();
        this.refreshSend();
      },
      ...(speechCtor !== undefined ? { ctor: speechCtor } : {}),
    });
    this.bindAttachments();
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

  private canAttach(): boolean {
    return this.isOpen && this.status === "live" && !this.submitting && !!this.els.attachInput;
  }

  private setAttachStatus(message: string): void {
    const el = this.els.attachStatus;
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
  }

  private clearDragState(): void {
    this.dragDepth = 0;
    delete this.els.drawer.dataset.dragOver;
  }

  private bindAttachments(): void {
    const input = this.els.attachInput;
    if (!input) return;
    input.accept = pickerAccept(CHAT_ATTACH_ACCEPT);

    const releaseAttachFocus = () => {
      if (typeof input.blur === "function") input.blur();
      // Native OS file pickers on macOS/Android can restore focus to <input type="file">
      // one frame after change/cancel; blur again on the next frame so no ring lingers.
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (typeof document !== "undefined" && document.activeElement === input && typeof input.blur === "function") {
            input.blur();
          }
        });
      }
    };

    input.addEventListener("change", () => {
      const files = input.files ? Array.from(input.files) : [];
      input.value = "";
      releaseAttachFocus();
      if (files.length > 0) void this.addFiles(files);
    });

    input.addEventListener("cancel", () => {
      releaseAttachFocus();
    });

    const onPaste = (event: ClipboardEvent) => {
      if (!this.canAttach()) return;
      const dt = event.clipboardData;
      if (!dt) return;
      const files: File[] = [];
      for (const item of Array.from(dt.items ?? [])) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (!files.length && dt.files?.length) {
        files.push(...Array.from(dt.files));
      }
      if (!files.length) return;
      const hasPlainText = Boolean(dt.getData("text/plain"));
      if (!hasPlainText) event.preventDefault();
      void this.addFiles(files);
    };
    this.els.input.addEventListener("paste", onPaste);
    this.els.drawer.addEventListener("paste", (event) => {
      if (event.target === this.els.input) return;
      onPaste(event as ClipboardEvent);
    });

    const hasDraggedFiles = (dt: DataTransfer | null): boolean =>
      !!dt && Array.from(dt.types ?? []).includes("Files");

    this.els.drawer.addEventListener("dragenter", (event) => {
      const de = event as DragEvent;
      if (!this.canAttach() || !hasDraggedFiles(de.dataTransfer)) return;
      de.preventDefault();
      this.dragDepth++;
      this.els.drawer.dataset.dragOver = "1";
    });
    this.els.drawer.addEventListener("dragover", (event) => {
      const de = event as DragEvent;
      if (!this.canAttach() || !hasDraggedFiles(de.dataTransfer)) return;
      de.preventDefault();
      if (de.dataTransfer) de.dataTransfer.dropEffect = "copy";
      this.els.drawer.dataset.dragOver = "1";
    });
    this.els.drawer.addEventListener("dragleave", (event) => {
      const de = event as DragEvent;
      if (!hasDraggedFiles(de.dataTransfer)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) delete this.els.drawer.dataset.dragOver;
    });
    this.els.drawer.addEventListener("drop", (event) => {
      const de = event as DragEvent;
      if (!hasDraggedFiles(de.dataTransfer)) return;
      de.preventDefault();
      this.clearDragState();
      if (!this.canAttach()) return;
      const files = de.dataTransfer?.files ? Array.from(de.dataTransfer.files) : [];
      if (files.length > 0) void this.addFiles(files);
    });
  }

  private readyAttachments(): ChatAttachment[] {
    return this.staged
      .filter((item): item is StagedAttachment & { attachment: NonNullable<StagedAttachment["attachment"]> } => item.status === "ready" && !!item.attachment)
      .map((item) => item.attachment);
  }

  private readyAttachmentIds(): string[] {
    return this.readyAttachments().map((a) => a.id);
  }

  private isUploadingAttachments(): boolean {
    return this.staged.some((item) => item.status === "uploading");
  }

  private clearAttachments(): void {
    this.generation++;
    releaseItems(this.staged);
    this.draft = { items: [] };
    this.clearDragState();
    this.setAttachStatus("");
    this.renderAttachments();
  }

  private removeAttachment(localId: string): void {
    const idx = this.staged.findIndex((i) => i.localId === localId);
    if (idx < 0) return;
    const [removed] = this.staged.splice(idx, 1);
    if (removed?.objectUrl) URL.revokeObjectURL(removed.objectUrl);
    this.setAttachStatus("");
    this.renderAttachments();
    this.refreshSend();
  }

  private renderAttachments(): void {
    const { noteSave, noteAttachmentHint } = this.els;
    const showHint = !this.answerMode && this.staged.length > 0;
    noteSave.disabled = !this.canSaveNote();
    noteSave.setAttribute("aria-disabled", String(noteSave.disabled));
    if (noteAttachmentHint) {
      noteAttachmentHint.hidden = !showHint;
      const hint = showHint ? t("drawer.noteAttachmentHint") : "";
      if (noteAttachmentHint.textContent !== hint) noteAttachmentHint.textContent = hint;
      if (showHint) noteSave.setAttribute("aria-describedby", noteAttachmentHint.id);
      else noteSave.removeAttribute("aria-describedby");
    }
    const btn = this.els.attachBtn;
    const input = this.els.attachInput;
    const staging = this.els.staging;
    if (!btn || !input || !staging) return;
    btn.hidden = false;
    const disabled = this.status !== "live" || this.submitting || this.staged.length >= CHAT_ATTACH_MAX_COUNT;
    input.disabled = disabled;
    input.setAttribute("aria-label", t("chat.attach"));
    btn.dataset.disabled = String(disabled);
    btn.setAttribute("aria-disabled", String(disabled));
    btn.title = t("chat.attach");
    renderStagedStrip(staging, this.staged, (localId) => this.removeAttachment(localId));
  }

  async addFiles(files: readonly File[]): Promise<void> {
    if (!this.canAttach()) return;
    const draft = this.draft;
    this.setAttachStatus("");
    draft.reselect = false;

    for (const rawFile of files) {
      if (this.staged.length >= CHAT_ATTACH_MAX_COUNT) {
        this.setAttachStatus(t("chat.attachLimit", { max: CHAT_ATTACH_MAX_COUNT }));
        break;
      }
      const checked = resolveClientFile(rawFile);
      if (!checked) {
        this.setAttachStatus(t("chat.attachUnsupported"));
        continue;
      }
      if (checked.file.size === 0) {
        this.setAttachStatus(t("chat.attachFailed"));
        continue;
      }
      if (checked.file.size > checked.maxBytes) {
        this.setAttachStatus(t("chat.attachTooLarge"));
        continue;
      }

      const localId = newRequestId();
      const objectUrl =
        checked.kind === "image" && typeof URL.createObjectURL === "function"
          ? URL.createObjectURL(checked.file)
          : undefined;
      const entry: StagedAttachment = {
        localId,
        name: checked.file.name || "attachment",
        size: checked.file.size,
        kind: checked.kind,
        status: "uploading",
        previewUrl: objectUrl,
        objectUrl,
      };
      this.staged.push(entry);
      this.renderAttachments();
      this.refreshSend();

      void uploadAttachment(checked.file, "/api/comment/attachment")
        .then((uploaded) => {
          const slot = draft.items.find((s) => s.localId === localId);
          if (!slot) return;
          slot.attachment = uploaded;
          slot.name = uploaded.name;
          slot.size = uploaded.size;
          slot.status = "ready";
          if (!slot.previewUrl && isRasterImageAttachment(uploaded)) {
            slot.previewUrl = uploaded.url ?? `/api/comment/attachment/${uploaded.id}`;
          }
          if (draft !== this.draft) return;
          this.renderAttachments();
          this.refreshSend();
        })
        .catch((err) => {
          if (!draft.items.includes(entry)) return;
          if (draft !== this.draft) {
            draft.items.splice(draft.items.indexOf(entry), 1);
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            draft.reselect = true;
            return;
          }
          this.removeAttachment(localId);
          if (err instanceof ApiError && err.status === 413) {
            this.setAttachStatus(t("chat.attachTooLarge"));
          } else if (err instanceof ApiError && err.status === 415) {
            this.setAttachStatus(t("chat.attachUnsupported"));
          } else {
            this.setAttachStatus(t("chat.attachFailed"));
          }
        });
    }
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
    this.renderAttachments();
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
    if (this.isOpen) this.close();
    this.snap = !card ? null : "cardId" in card ? card : snapshotOf(card);
    this.status = "live";
    this.submitting = false;
    // Answer mode needs a frozen question on the target; without one the drawer is a plain comment.
    this.answerMode = opts.answer && this.snap?.question ? { ...opts.answer } : null;
    this.staleSink = this.answerMode ? (opts.staleSink ?? null) : null;
    this.customLabels = loadCustomChips();
    this.addFormOpen = false;
    this.addError = null;
    this.clearAttachments();
    const st: DrawerCardState = typeof state === "string" ? { note: state } : state;
    this.cardState = typeof state === "string" ? null : state;
    const restored = this.snap && this.drafts.take(this.snap, this.mode);
    if (restored) this.draft = restored;
    else if (st.attachments?.length) {
      this.draft.items = this.savedItems(st.attachments);
    }
    const valid = this.allLabels();
    this.selected = new Set((st.draftChips ?? []).filter((c) => valid.includes(c)));
    this.renderChips();
    this.els.input.value = st.draftNote ?? st.note;
    this.els.noteClear.hidden = !st.note.trim() && !(st.draftNote ?? "").trim();
    this.applyMode();
    this.renderTarget();
    this.speech.refreshIdle();
    const wasHidden = this.els.backdrop.hidden;
    this.els.backdrop.hidden = false;
    showLayer(this.els.backdrop, () => this.close());
    if (this.draft.reselect) this.setAttachStatus(t("drawer.reselect"));
    if (this.staged.length) void this.checkAttachments();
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
    return !!this.snap && this.status === "live" && !this.answerMode && !this.submitting && !this.staged.length;
  }

  private saveNote(): void {
    if (!this.canSaveNote()) return;
    const text = mergeNote(this.selectedChips(), this.els.input.value);
    this.clearAttachments();
    this.clearDraft();
    this.hide();
    this.onSaveNote?.(text);
  }

  private clearNote(): void {
    if (this.status !== "live") return;
    this.els.input.value = "";
    this.selected.clear();
    this.clearAttachments();
    this.fitInput();
    this.saveNote();
  }

  /** Detach the live upload list before hiding. Callbacks only paint their own draft. */
  close(): void {
    if (!this.isOpen) return;
    if (this.snap && (this.staged.length || this.draft.reselect || this.cardState?.attachments?.length)) {
      this.drafts.keep(this.snap, this.mode, this.draft);
      this.draft = { items: [] };
    }
    this.clearAttachments();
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

  private toggleChip(label: string, btn: HTMLElement): void {
    if (this.selected.has(label)) this.selected.delete(label);
    else this.selected.add(label);
    btn.setAttribute("aria-pressed", String(this.selected.has(label)));
    this.fitInput();
    this.refreshSend();
  }

  private refreshSend(): void {
    const uploading = this.isUploadingAttachments();
    const readyCount = this.readyAttachmentIds().length;
    const empty = !this.els.input.value.trim() && this.selected.size === 0 && readyCount === 0;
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

  private savedItems(attachments: ChatAttachment[]): StagedAttachment[] {
    return attachments.slice(0, CHAT_ATTACH_MAX_COUNT).map((att) => ({
      localId: newRequestId(),
      name: att.name,
      size: att.size,
      kind: att.kind,
      status: "ready" as const,
      attachment: { ...att },
      previewUrl: isRasterImageAttachment(att) ? (att.url ?? `/api/comment/attachment/${att.id}`) : undefined,
    }));
  }

  /** A token may expire during the undo window. Check each reference when the owner reopens. */
  restoreRejected(target: TargetSnapshot, attachments: ChatAttachment[]): void {
    this.drafts.keep(target, "comment", { items: this.savedItems(attachments), reselect: true });
  }

  private async checkAttachments(): Promise<boolean> {
    const generation = this.generation;
    let networkError = false;
    const invalid = await invalidAttachments(this.staged, fetch, () => { networkError = true; });
    if (generation !== this.generation || !this.isOpen) return false;
    if (!invalid.length) {
      if (networkError) this.setAttachStatus(t("chat.attachPreviewNetwork"));
      return !networkError;
    }
    for (const item of invalid) this.removeAttachment(item.localId);
    this.draft.reselect = true;
    this.setAttachStatus(t("drawer.reselect"));
    return false;
  }

  private async submit(): Promise<boolean> {
    if (this.submitting || !this.isOpen || this.isUploadingAttachments()) return false;
    // Existing answer metadata is already part of a saved pick. Keep that edit path synchronous.
    if (this.staged.some((item) => !this.cardState?.attachments?.some((a) => a.id === item.attachment?.id))) {
      const generation = this.generation;
      const items = this.staged.slice();
      const typed = this.els.input.value;
      const selected = this.selectedChips();
      this.submitting = true;
      this.refreshSend();
      const valid = await this.checkAttachments();
      if (generation !== this.generation) return false;
      this.submitting = false;
      this.refreshSend();
      if (!valid || items.some((item) => !this.staged.includes(item))) return false;
      if (typed !== this.els.input.value || selected.length !== this.selected.size ||
          selected.some((chip) => !this.selected.has(chip))) return false;
    }
    const text = this.els.input.value.trim();
    const chips = this.selectedChips();
    const attachments = this.readyAttachments();
    const attachmentIds = attachments.map((a) => a.id);
    if (this.isUploadingAttachments()) return false;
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
    this.clearAttachments();
    this.clearDraft();
    this.els.input.value = "";
    this.fitInput();
    this.submitting = false;
    this.hide();
    return true;
  }
}
