import { DraftAttachments, invalidAttachments, releaseItems, type AttachmentDraft } from "./draft-attachments";
import { CHAT_ATTACH_ACCEPT, CHAT_ATTACH_MAX_COUNT, isRasterImageAttachment, type ChatAttachment } from "../shared/agent-chat";
import type { TargetSnapshot } from "./target";
import { isMarkdownAttachment } from "../shared/question-gate";
import { pickerAccept } from "./android-app";
import { ApiError, newRequestId } from "./api";
import { t } from "./i18n";
import {
  renderStagedStrip,
  resolveClientFile,
  uploadAttachment,
  type StagedAttachment,
} from "./chat-attachments";

interface SheetElements {
  backdrop: HTMLElement;
  drawer: HTMLElement;
  input: HTMLTextAreaElement;
  attachBtn?: HTMLElement | null;
  attachInput?: HTMLInputElement | null;
  staging?: HTMLElement | null;
  attachStatus?: HTMLElement | null;
}

/** One staging area per sheet. Uploads finish against the draft that started them. */
export class SheetAttachments {
  private readonly drafts = new DraftAttachments();
  private draft: AttachmentDraft = { items: [] };
  private dragDepth = 0;
  generation = 0;

  constructor(
    private els: SheetElements,
    private enabled: () => boolean,
    private changed: () => void,
    private clarify = false,
  ) {
    this.bindAttachments();
  }

  get staged(): StagedAttachment[] { return this.draft.items; }
  hasStaged(): boolean { return this.drafts.hasStaged(); }

  open(target: TargetSnapshot | null, mode: string, attachments?: ChatAttachment[]): void {
    this.place((target && this.drafts.take(target, mode)) || undefined, attachments);
  }

  /** Shows these files and takes them over: from here on this sheet releases them, or hands them on with `lift`. */
  place(draft?: AttachmentDraft, attachments?: ChatAttachment[]): void {
    this.clearAttachments();
    if (draft) this.draft = draft;
    else if (attachments?.length) this.draft.items = this.savedItems(attachments);
    this.renderAttachments();
  }

  /** Gives the files to another owner. Nothing is released, and an upload under way still ends in them. */
  lift(): AttachmentDraft {
    const draft = this.draft;
    this.draft = { items: [] };
    this.clearAttachments();
    return draft;
  }

  checkRestored(): void {
    if (this.draft.reselect) this.setAttachStatus(t("drawer.reselect"));
    if (this.staged.length) void this.checkAttachments();
  }

  close(target: TargetSnapshot | null, mode: string, saved = false): void {
    if (target && (this.staged.length || this.draft.reselect || saved)) {
      this.drafts.keep(target, mode, this.draft);
      this.draft = { items: [] };
    }
    this.clearAttachments();
  }

  restoreRejected(target: TargetSnapshot, attachments: ChatAttachment[]): void {
    this.drafts.keep(target, "comment", { items: this.savedItems(attachments), reselect: true });
  }

  private canAttach(): boolean {
    return !this.els.backdrop.hidden && this.enabled() && !!this.els.attachInput;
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
    input.accept = pickerAccept(this.clarify ? CHAT_ATTACH_ACCEPT.replace(",.md,", ",") : CHAT_ATTACH_ACCEPT);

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

  readyAttachments(): ChatAttachment[] {
    return this.staged
      .filter((item): item is StagedAttachment & { attachment: NonNullable<StagedAttachment["attachment"]> } => item.status === "ready" && !!item.attachment)
      .map((item) => item.attachment);
  }

  isUploadingAttachments(): boolean {
    return this.staged.some((item) => item.status === "uploading");
  }

  clearAttachments(): void {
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
    this.changed();
  }

  renderAttachments(): void {
    const btn = this.els.attachBtn;
    const input = this.els.attachInput;
    const staging = this.els.staging;
    if (!btn || !input || !staging) return;
    btn.hidden = false;
    const disabled = !this.enabled() || this.staged.length >= CHAT_ATTACH_MAX_COUNT;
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
      const markdown = this.clarify && isMarkdownAttachment({ path: rawFile.name, mime: rawFile.type });
      const checked = markdown ? null : resolveClientFile(rawFile);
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
      this.changed();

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
          this.changed();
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

  async checkAttachments(): Promise<boolean> {
    const generation = this.generation;
    let networkError = false;
    const invalid = await invalidAttachments(this.staged, fetch, () => { networkError = true; });
    if (generation !== this.generation || this.els.backdrop.hidden) return false;
    if (!invalid.length) {
      if (networkError) this.setAttachStatus(t("chat.attachPreviewNetwork"));
      return !networkError;
    }
    for (const item of invalid) this.removeAttachment(item.localId);
    this.draft.reselect = true;
    this.setAttachStatus(t("drawer.reselect"));
    return false;
  }

}
