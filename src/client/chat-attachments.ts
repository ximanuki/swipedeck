// Agent Chat media attachments UI: picker ("+"), clipboard paste, drag & drop,
// pre-send thumbnail/chip staging strip, message bubble rendering, fullscreen viewer
// handoff (images + PDF), and XSS-safe plain-text preview modal.

import { overlays } from "./overlay-stack";
import {
  CHAT_ATTACH_ACCEPT,
  CHAT_ATTACH_FORBIDDEN_MIMES,
  CHAT_ATTACH_FORMATS,
  CHAT_ATTACH_MAX_COUNT,
  isRasterImageAttachment,
  type ChatAttachment,
  type ChatAttachmentKind,
} from "../shared/agent-chat";
import type { MediaAsset } from "../shared/types";
import { pickerAccept } from "./android-app";
import { ApiError, getToken, newRequestId, refreshToken } from "./api";
import { $ } from "./dom";
import { t } from "./i18n";
import { icon } from "./icons";

export interface StagedAttachment {
  localId: string;
  name: string;
  size: number;
  kind: ChatAttachmentKind;
  status: "uploading" | "ready";
  attachment?: ChatAttachment;
  previewUrl?: string;
  objectUrl?: string;
}

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
  "text/csv": ".csv",
  "text/tab-separated-values": ".tsv",
  "application/yaml": ".yaml",
  "text/yaml": ".yaml",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/wav": ".wav",
  "application/postscript": ".ai",
  "application/vnd.adobe.illustrator": ".ai",
  "image/vnd.adobe.photoshop": ".psd",
  "application/vnd.adobe.photoshop": ".psd",
};

const KNOWN_BADGE_EXTS = new Set([
  "TXT",
  "MD",
  "JSON",
  "CSV",
  "TSV",
  "YAML",
  "YML",
  "DOCX",
  "XLSX",
  "PPTX",
  "SVG",
  "MP4",
  "MOV",
  "WEBM",
  "MP3",
  "M4A",
  "WAV",
  "AI",
  "PSD",
]);

export function formatAttachSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function extBadgeLabel(name: string, kind: ChatAttachmentKind): string {
  if (kind === "pdf") return "PDF";
  if (kind === "image") return "IMG";
  if (kind === "svg") return "SVG";
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toUpperCase() : "";
  if (KNOWN_BADGE_EXTS.has(ext)) return ext;
  switch (kind) {
    case "office":
      return "DOC";
    case "video":
      return "VID";
    case "audio":
      return "AUD";
    case "design":
      return "DES";
    case "text":
    default:
      return "TXT";
  }
}

export function resolveClientFile(file: File): { file: File; kind: ChatAttachmentKind; mime: string; maxBytes: number } | null {
  const rawMime = (file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (rawMime && CHAT_ATTACH_FORBIDDEN_MIMES.has(rawMime)) return null;

  const rawName = (file.name || "").trim();
  const dot = rawName.lastIndexOf(".");
  let ext = dot >= 0 ? rawName.slice(dot).toLowerCase() : "";
  let uploadFile = file;

  if (!ext && rawMime && MIME_TO_EXT[rawMime]) {
    ext = MIME_TO_EXT[rawMime]!;
    const base = rawName || "attachment";
    uploadFile = new File([file], `${base}${ext}`, { type: rawMime });
  }

  const spec = CHAT_ATTACH_FORMATS[ext];
  if (!spec) return null;
  if (rawMime && rawMime !== "application/octet-stream" && !spec.acceptedClientMimes.includes(rawMime)) {
    return null;
  }
  return { file: uploadFile, kind: spec.kind, mime: spec.mime, maxBytes: spec.maxBytes };
}

export async function uploadAttachment(file: File, endpoint: string, retry = true): Promise<ChatAttachment> {
  const form = new FormData();
  form.append("file", file, file.name || "attachment");
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "X-SwipeDeck-Token": getToken() },
    body: form,
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; attachment?: ChatAttachment; code?: string; error?: string } | null;
  if (res.status === 403 && data?.code === "csrf" && retry) {
    await refreshToken();
    return uploadAttachment(file, endpoint, false);
  }
  if (!res.ok || data?.ok !== true || !data.attachment) {
    throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, data?.code);
  }
  return data.attachment;
}

export function uploadChatAttachment(file: File, retry = true): Promise<ChatAttachment> {
  return uploadAttachment(file, "/api/agent/attachment", retry);
}

const SAFE_ATTACH_URL_RE = /^(?:\/api\/(?:agent|comment)\/attachment\/[0-9a-f]{32}|\/api\/sandbox-media\/[a-z0-9-]+)$/;

export function isServerAttachmentUrl(url: string): boolean {
  return SAFE_ATTACH_URL_RE.test(url);
}

const stagingFadeBound = new WeakSet<HTMLElement>();

function syncStagingFade(stagingEl: HTMLElement): void {
  const sw = stagingEl.scrollWidth ?? 0;
  const cw = stagingEl.clientWidth ?? 0;
  if (sw - cw <= 2) {
    stagingEl.dataset.fade = "none";
    return;
  }
  const sl = stagingEl.scrollLeft ?? 0;
  const atStart = sl <= 2;
  const atEnd = sl + cw >= sw - 2;
  stagingEl.dataset.fade = atStart ? "end" : atEnd ? "start" : "both";
}

export function renderStagedStrip(
  stagingEl: HTMLElement,
  list: readonly StagedAttachment[],
  onRemove: (localId: string) => void,
): void {
  if (!list.length) {
    stagingEl.hidden = true;
    stagingEl.dataset.fade = "none";
    stagingEl.replaceChildren();
    return;
  }
  if (!stagingFadeBound.has(stagingEl) && typeof stagingEl.addEventListener === "function") {
    stagingFadeBound.add(stagingEl);
    stagingEl.addEventListener("scroll", () => syncStagingFade(stagingEl), { passive: true });
  }
  const frag = document.createDocumentFragment();
  for (const item of list) {
    const card = document.createElement("div");
    card.className = `staged-item kind-${item.kind}`;
    card.setAttribute("role", "listitem");
    card.setAttribute("data-testid", `staged-item-${item.kind}`);
    if (item.status === "uploading") card.dataset.uploading = "true";

    if (item.kind === "image" && item.previewUrl && !/\.svg$/i.test(item.name)) {
      const thumb = document.createElement("img");
      thumb.className = "staged-thumb";
      thumb.src = item.previewUrl;
      thumb.alt = item.name;
      thumb.decoding = "async";
      thumb.draggable = false;
      card.appendChild(thumb);
    } else {
      const badge = document.createElement("span");
      badge.className = "staged-badge";
      badge.textContent = extBadgeLabel(item.name, item.kind);
      const meta = document.createElement("span");
      meta.className = "staged-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "staged-name";
      nameEl.textContent = item.name;
      const sizeEl = document.createElement("span");
      sizeEl.className = "staged-size";
      sizeEl.textContent = item.status === "uploading" ? t("chat.attachUploading") : formatAttachSize(item.size);
      meta.append(nameEl, sizeEl);
      card.append(badge, meta);
    }

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "staged-remove";
    removeBtn.setAttribute("data-testid", "staged-remove");
    removeBtn.setAttribute("aria-label", t("chat.attachRemove", { name: item.name }));
    removeBtn.appendChild(icon("close"));
    removeBtn.addEventListener("click", () => onRemove(item.localId));
    card.appendChild(removeBtn);
    frag.appendChild(card);
  }
  stagingEl.replaceChildren(frag);
  stagingEl.hidden = false;
  syncStagingFade(stagingEl);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => syncStagingFade(stagingEl));
  }
}

export interface PlainTextPreviewEls {
  previewEl: HTMLElement;
  badgeEl: HTMLElement;
  titleEl: HTMLElement;
  bodyEl: HTMLElement;
  downloadEl: HTMLAnchorElement;
  closeEl: HTMLButtonElement;
  getDemoText?: (id: string) => string | undefined;
}

export function previewErrorKey(status: number | null, code?: string | null): string {
  if (status === null) return "chat.attachPreviewNetwork";
  if (code === "access_denied" || code === "live_disabled" || status === 403) return "chat.attachPreviewForbidden";
  if (code === "file_missing" || code === "not_found" || status === 404) return "chat.attachPreviewNotFound";
  if (code === "too_large" || status === 413) return "chat.attachPreviewTooLarge";
  if (code === "invalid_content" || code === "unsupported_media" || status === 415 || status === 422) {
    return "chat.attachPreviewInvalid";
  }
  return "chat.attachPreviewError";
}

/** Shared XSS-safe plain-text modal controller (strictly textContent, never innerHTML). */
export class PlainTextPreviewController {
  private seq = 0;
  private activeObjectUrl: string | null = null;

  constructor(private readonly els: PlainTextPreviewEls) {
    this.els.closeEl.addEventListener("click", (event) => {
      event.stopPropagation();
      this.close();
    });
    this.els.previewEl.addEventListener("click", (event) => {
      if (event.target === this.els.previewEl) {
        event.stopPropagation();
        this.close();
      }
    });
    document.addEventListener("swipedeck:locale", () => {
      if (this.isOpen) this.nameDownload();
    });
  }

  /** The link shows only a glyph, so its name carries the file it saves. */
  private nameDownload(): void {
    const { downloadEl } = this.els;
    downloadEl.setAttribute("aria-label", t("chat.attachDownloadFile", { name: downloadEl.getAttribute("download") ?? "" }));
    downloadEl.setAttribute("title", t("chat.attachDownload"));
  }

  private resetCardStyle(): void {
    const card = this.els.previewEl.querySelector?.<HTMLElement>(".chat-text-card");
    if (!card) return;
    card.style.removeProperty("translate");
    card.style.transform = "";
    card.style.transition = "";
    delete card.dataset.pulling;
  }

  get isOpen(): boolean {
    return !this.els.previewEl.hidden;
  }

  open(att: ChatAttachment): void {
    const seq = ++this.seq;
    this.resetCardStyle();
    this.els.bodyEl.scrollTop = 0;
    this.els.bodyEl.dataset.previewState = "loading";
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    this.els.badgeEl.textContent = extBadgeLabel(att.name, att.kind);
    this.els.titleEl.textContent = att.name;
    this.els.bodyEl.textContent = t("chat.attachPreviewLoading");
    this.els.downloadEl.setAttribute("download", att.name);
    this.nameDownload();

    overlays.open(this.els.previewEl, () => this.close(), () => this.isOpen);
    const demoText = this.els.getDemoText?.(att.id);
    if (demoText !== undefined) {
      const blob = new Blob([demoText], { type: "text/plain;charset=utf-8" });
      this.activeObjectUrl = URL.createObjectURL(blob);
      this.els.downloadEl.href = this.activeObjectUrl;
      this.els.bodyEl.dataset.previewState = "ready";
      this.els.bodyEl.textContent = demoText;
      this.els.previewEl.hidden = false;
      this.els.closeEl.focus?.({ preventScroll: true });
      return;
    }

    const rawUrl = att.url ?? `/api/agent/attachment/${att.id}`;
    const url = isServerAttachmentUrl(rawUrl) ? rawUrl : `/api/agent/attachment/${att.id}`;
    this.els.downloadEl.href = url;
    this.els.previewEl.hidden = false;
    this.els.closeEl.focus?.({ preventScroll: true });

    void fetch(url, { cache: "no-store", credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as { code?: unknown } | null;
          const code = typeof payload?.code === "string" ? payload.code : null;
          throw { status: res.status, code };
        }
        return res.text();
      })
      .then((content) => {
        if (seq !== this.seq || this.els.previewEl.hidden) return;
        // Strictly plain text via textContent — zero HTML parsing, zero XSS.
        this.els.bodyEl.dataset.previewState = "ready";
        this.els.bodyEl.textContent = content;
        this.els.bodyEl.scrollTop = 0;
      })
      .catch((err: unknown) => {
        if (seq !== this.seq || this.els.previewEl.hidden) return;
        const isHttp = typeof err === "object" && err !== null && "status" in err && typeof (err as { status: unknown }).status === "number";
        const status = isHttp ? (err as { status: number }).status : null;
        const code = isHttp && "code" in err && typeof (err as { code: unknown }).code === "string" ? (err as { code: string }).code : null;
        this.els.bodyEl.dataset.previewState = "error";
        this.els.bodyEl.textContent = t(previewErrorKey(status, code));
      });
  }

  close(): boolean {
    if (this.els.previewEl.hidden) return false;
    ++this.seq;
    this.resetCardStyle();
    this.els.previewEl.hidden = true;
    overlays.remove(this.els.previewEl);
    delete this.els.bodyEl.dataset.previewState;
    this.els.bodyEl.textContent = "";
    this.els.bodyEl.scrollTop = 0;
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    return true;
  }
}

export function attachmentsToMediaAssets(attachments: readonly ChatAttachment[]): MediaAsset[] {
  const assets: MediaAsset[] = [];
  for (const att of attachments) {
    const isRaster = isRasterImageAttachment(att);
    if (!isRaster && att.kind !== "pdf") continue;
    const url = att.url ?? `/api/agent/attachment/${att.id}`;
    assets.push({
      id: att.id,
      kind: att.kind === "pdf" ? "pdf" : "image",
      name: att.name,
      aspect: att.kind === "pdf" ? 0.707 : 1,
      mime: att.mime,
      url,
      bytes: att.size,
    });
  }
  return assets;
}

export interface BubbleAttachmentHandlers {
  onOpenMedia: (assets: MediaAsset[], startIndex: number) => void;
  onOpenText: (attachment: ChatAttachment) => void;
}

/** Pictures in bubbles that did not load, each with what to do to ask for it once more. */
const failedImages = new WeakMap<Element, () => void>();

/**
 * Shows `img` in `slot`. When it does not load, `slot` is marked and `onFail` runs; `retryFailedImages`
 * then asks again with a new element, which takes the place of what is shown only once it has loaded.
 */
function showBubbleImage(slot: HTMLElement, img: HTMLImageElement, onFail?: () => void): void {
  const watch = (el: HTMLImageElement) => el.addEventListener("error", () => {
    slot.dataset.imgFailed = "1";
    failedImages.set(slot, () => {
      delete slot.dataset.imgFailed;
      const again = img.cloneNode() as HTMLImageElement;
      // It is outside the page until it has loaded: a lazy one would wait for ever.
      again.loading = "eager";
      again.addEventListener("load", () => {
        slot.classList.remove("is-fallback");
        slot.replaceChildren(again);
      });
      watch(again);
      again.src = img.src;
    });
    onFail?.();
  });
  watch(img);
  slot.appendChild(img);
}

/** Asks again for every picture under `root` that did not load. Everything else in the bubble stays as it is. */
export function retryFailedImages(root: ParentNode): void {
  for (const slot of Array.from(root.querySelectorAll("[data-img-failed]"))) failedImages.get(slot)?.();
}

/** Renders clean, path-free thumbnails and file chips inside a chat message bubble. */
export function renderBubbleAttachments(
  attachments: readonly ChatAttachment[],
  handlers: BubbleAttachmentHandlers,
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "thread-attachments";
  wrap.setAttribute("data-testid", "thread-attachments");

  const viewerAssets = attachmentsToMediaAssets(attachments);
  const viewerIndexById = new Map<string, number>();
  viewerAssets.forEach((asset, idx) => viewerIndexById.set(asset.id, idx));

  const images = attachments.filter((a) => isRasterImageAttachment(a));
  const files = attachments.filter((a) => !isRasterImageAttachment(a));

  if (images.length > 0) {
    const grid = document.createElement("div");
    grid.className = "chat-att-images";
    grid.dataset.count = images.length === 1 ? "1" : images.length === 2 ? "2" : "many";
    for (const att of images) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chat-att-img-btn";
      btn.setAttribute("data-testid", "chat-att-image");
      btn.setAttribute("aria-label", t("chat.attachOpenImage", { name: att.name }));
      btn.title = att.name;
      const img = document.createElement("img");
      img.src = att.url ?? `/api/agent/attachment/${att.id}`;
      img.alt = att.name;
      img.loading = "lazy";
      img.decoding = "async";
      img.draggable = false;
      showBubbleImage(btn, img);
      const startIdx = viewerIndexById.get(att.id) ?? 0;
      btn.addEventListener("click", () => handlers.onOpenMedia(viewerAssets, startIdx));
      grid.appendChild(btn);
    }
    wrap.appendChild(grid);
  }

  if (files.length > 0) {
    const list = document.createElement("div");
    list.className = "chat-att-chips";
    for (const att of files) {
      const isPdf = att.kind === "pdf";
      const isText = att.kind === "text";

      if (isPdf || isText) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `chat-att-chip kind-${att.kind}`;
        btn.setAttribute("data-testid", isPdf ? "chat-att-pdf" : "chat-att-text");
        btn.setAttribute("aria-label", t(isPdf ? "chat.attachOpenPdf" : "chat.attachOpenText", { name: att.name }));
        btn.title = att.name;

        if (isPdf) {
          const thumb = document.createElement("span");
          thumb.className = "chat-att-pdf-thumb";
          thumb.setAttribute("aria-hidden", "true");
          const url = att.url ?? `/api/agent/attachment/${att.id}`;
          if (isServerAttachmentUrl(url)) {
            const img = document.createElement("img");
            img.src = `${url}/pdf/page/1?thumb=1`;
            img.alt = "";
            img.loading = "lazy";
            img.decoding = "async";
            img.draggable = false;
            showBubbleImage(thumb, img, () => {
              thumb.classList.add("is-fallback");
              thumb.replaceChildren(document.createTextNode("PDF"));
            });
          } else {
            thumb.classList.add("is-fallback");
            thumb.textContent = "PDF";
          }
          btn.appendChild(thumb);
        } else {
          const badge = document.createElement("span");
          badge.className = "chat-att-badge";
          badge.setAttribute("aria-hidden", "true");
          badge.textContent = extBadgeLabel(att.name, att.kind);
          btn.appendChild(badge);
        }

        const info = document.createElement("span");
        info.className = "chat-att-info";
        const nameEl = document.createElement("span");
        nameEl.className = "chat-att-name";
        nameEl.textContent = att.name;
        const metaEl = document.createElement("span");
        metaEl.className = "chat-att-size";
        // PDF shows a page-1 visual thumbnail, so include the "PDF ·" prefix; badge chips already display the extension.
        metaEl.textContent = isPdf ? `PDF · ${formatAttachSize(att.size)}` : formatAttachSize(att.size);
        info.append(nameEl, metaEl);
        btn.appendChild(info);

        if (!isPdf) {
          const cue = document.createElement("span");
          cue.className = "chat-att-cue is-preview";
          cue.setAttribute("aria-hidden", "true");
          cue.appendChild(icon("eye"));
          btn.appendChild(cue);
        }

        if (isPdf) {
          const startIdx = viewerIndexById.get(att.id) ?? 0;
          btn.addEventListener("click", () => handlers.onOpenMedia(viewerAssets, startIdx));
        } else {
          btn.addEventListener("click", () => handlers.onOpenText(att));
        }
        list.appendChild(btn);
        continue;
      }

      // Non-inline downloadable file chip (SVG, Office OpenXML, Video, Audio, Design).
      // CRITICAL: NEVER render <img>, <object>, <embed>, <iframe>, or innerHTML for these kinds.
      const link = document.createElement("a");
      link.className = `chat-att-chip kind-${att.kind}`;
      link.setAttribute("data-testid", "chat-att-file");
      link.setAttribute("data-att-kind", att.kind);
      link.setAttribute("aria-label", t("chat.attachDownloadFile", { name: att.name }));
      link.title = att.name;
      const rawUrl = att.url ?? `/api/agent/attachment/${att.id}`;
      if (isServerAttachmentUrl(rawUrl) || rawUrl.startsWith("blob:")) {
        link.href = rawUrl;
        link.setAttribute("download", att.name);
        link.rel = "noopener noreferrer";
      }

      const badge = document.createElement("span");
      badge.className = "chat-att-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.textContent = extBadgeLabel(att.name, att.kind);
      const info = document.createElement("span");
      info.className = "chat-att-info";
      const nameEl = document.createElement("span");
      nameEl.className = "chat-att-name";
      nameEl.textContent = att.name;
      const metaEl = document.createElement("span");
      metaEl.className = "chat-att-size";
      metaEl.textContent = formatAttachSize(att.size);
      info.append(nameEl, metaEl);
      const cue = document.createElement("span");
      cue.className = "chat-att-cue is-download";
      cue.setAttribute("aria-hidden", "true");
      cue.appendChild(icon("download"));
      link.append(badge, info, cue);
      list.appendChild(link);
    }
    wrap.appendChild(list);
  }

  return wrap;
}

export interface ChatAttachmentsOptions {
  dialog: HTMLDialogElement;
  draft: HTMLTextAreaElement;
  status: HTMLElement;
  getKey: () => string | undefined;
  isDemo: () => boolean;
  isOpenAndWritable: () => boolean;
  onChange: () => void;
}

export class ChatAttachmentsController {
  private readonly attachBtn: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly stagingEl: HTMLElement;
  private readonly textPreview: PlainTextPreviewController;

  private readonly staged = new Map<string, StagedAttachment[]>();
  private readonly demoTextContent = new Map<string, string>();
  private dragDepth = 0;
  private pointerAttachPending = false;
  private pointerFocusTimer: number | null = null;
  private statusTimer: number | null = null;
  private lastAttachStatus: string | null = null;

  private setAttachStatus(message: string): void {
    this.clearAttachStatus();
    delete this.opts.status.dataset.hasRetry;
    delete this.opts.status.dataset.inboxOffline;
    this.opts.status.textContent = message;
    this.lastAttachStatus = message;
    this.statusTimer = window.setTimeout(() => this.clearAttachStatus(), 5000);
  }

  hasActiveError(): boolean {
    return this.lastAttachStatus !== null && this.opts.status.textContent === this.lastAttachStatus;
  }

  clearAttachStatus(): void {
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    if (this.hasActiveError()) {
      this.opts.status.textContent = "";
    }
    this.lastAttachStatus = null;
  }

  constructor(private readonly opts: ChatAttachmentsOptions) {
    this.attachBtn = $("agentAttach");
    this.fileInput = $("agentAttachInput") as HTMLInputElement;
    this.fileInput.accept = pickerAccept(CHAT_ATTACH_ACCEPT);
    this.stagingEl = $("agentStaging");
    this.textPreview = new PlainTextPreviewController({
      previewEl: $("chatTextPreview"),
      badgeEl: $("chatTextBadge"),
      titleEl: $("chatTextTitle"),
      bodyEl: $("chatTextBody"),
      downloadEl: $("chatTextDownload") as HTMLAnchorElement,
      closeEl: $("chatTextClose") as HTMLButtonElement,
      getDemoText: (id) => this.demoTextContent.get(id),
    });

    const clearPointerAttachTimer = () => {
      if (this.pointerFocusTimer !== null) {
        window.clearTimeout(this.pointerFocusTimer);
        this.pointerFocusTimer = null;
      }
    };

    const blurPointerFileInput = () => {
      if (document.activeElement === this.fileInput) {
        this.fileInput.blur();
      }
    };

    const finishPointerAttach = () => {
      if (!this.pointerAttachPending) return;
      clearPointerAttachTimer();
      this.pointerAttachPending = false;
      blurPointerFileInput();
    };

    this.attachBtn.addEventListener("pointerdown", () => {
      clearPointerAttachTimer();
      this.pointerAttachPending = true;
    });

    this.fileInput.addEventListener("keydown", () => {
      clearPointerAttachTimer();
      this.pointerAttachPending = false;
    });

    this.opts.dialog.addEventListener("keydown", (event) => {
      if (event.key === "Tab") {
        clearPointerAttachTimer();
        this.pointerAttachPending = false;
      }
    });

    window.addEventListener("focus", () => {
      if (!this.pointerAttachPending) return;
      blurPointerFileInput();
      clearPointerAttachTimer();
      // Native pickers (macOS Chrome/Safari, Android WebView) can restore focus to
      // <input type="file"> on window resume before firing `change`/`cancel` (or without
      // firing `cancel` at all). Keep the flag briefly so `change`/`cancel` or the settle
      // timer clears any residual focus ring without affecting keyboard Tab navigation.
      this.pointerFocusTimer = window.setTimeout(() => {
        this.pointerFocusTimer = null;
        if (!this.pointerAttachPending) return;
        this.pointerAttachPending = false;
        blurPointerFileInput();
      }, 250);
    });

    this.fileInput.addEventListener("change", () => {
      const files = this.fileInput.files ? Array.from(this.fileInput.files) : [];
      this.fileInput.value = "";
      finishPointerAttach();
      if (files.length > 0) void this.addFiles(files);
    });

    this.fileInput.addEventListener("cancel", () => {
      finishPointerAttach();
    });

    const onPaste = (event: ClipboardEvent) => {
      if (!this.opts.isOpenAndWritable()) return;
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
    this.opts.draft.addEventListener("paste", onPaste);
    this.opts.dialog.addEventListener("paste", (event) => {
      if (event.target === this.opts.draft) return;
      onPaste(event);
    });

    const hasDraggedFiles = (dt: DataTransfer | null): boolean =>
      !!dt && Array.from(dt.types ?? []).includes("Files");

    this.opts.dialog.addEventListener("dragenter", (event) => {
      if (!this.opts.isOpenAndWritable() || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      this.dragDepth++;
      this.opts.dialog.dataset.dragOver = "1";
    });
    this.opts.dialog.addEventListener("dragover", (event) => {
      if (!this.opts.isOpenAndWritable() || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      this.opts.dialog.dataset.dragOver = "1";
    });
    this.opts.dialog.addEventListener("dragleave", (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) delete this.opts.dialog.dataset.dragOver;
    });
    this.opts.dialog.addEventListener("drop", (event) => {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      this.dragDepth = 0;
      delete this.opts.dialog.dataset.dragOver;
      if (!this.opts.isOpenAndWritable()) return;
      const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
      if (files.length > 0) void this.addFiles(files);
    });

    this.opts.dialog.addEventListener("cancel", (event) => {
      if (this.textPreview.isOpen) {
        event.preventDefault();
        this.closeTextPreview();
      }
    });
  }

  private listFor(key: string): StagedAttachment[] {
    let list = this.staged.get(key);
    if (!list) {
      list = [];
      this.staged.set(key, list);
    }
    return list;
  }

  isUploading(key: string | undefined): boolean {
    if (!key) return false;
    return (this.staged.get(key) ?? []).some((item) => item.status === "uploading");
  }

  readyAttachments(key: string | undefined): ChatAttachment[] {
    if (!key) return [];
    return (this.staged.get(key) ?? [])
      .filter((item): item is StagedAttachment & { attachment: ChatAttachment } => item.status === "ready" && !!item.attachment)
      .map((item) => item.attachment);
  }

  readyIds(key: string | undefined): string[] {
    return this.readyAttachments(key).map((a) => a.id);
  }

  hasAnyStaged(): boolean {
    for (const list of this.staged.values()) {
      if (list.length > 0) return true;
    }
    return false;
  }

  clearDragState(): void {
    this.dragDepth = 0;
    delete this.opts.dialog.dataset.dragOver;
  }

  clearChannel(key: string): void {
    const list = this.staged.get(key);
    if (list) {
      for (const item of list) {
        if (item.objectUrl && item.attachment?.url !== item.objectUrl) {
          URL.revokeObjectURL(item.objectUrl);
        }
      }
      this.staged.delete(key);
    }
    this.render();
    this.opts.onChange();
  }

  /**
   * Detaches ready attachments for an immediate optimistic bubble and transfers ObjectURL
   * ownership to the caller (so local image previews render at 0ms without premature revoke).
   */
  takeReadyForOptimistic(key: string): {
    attachments: ChatAttachment[];
    optimisticAttachments: ChatAttachment[];
    ownedObjectUrls: string[];
  } {
    const list = this.staged.get(key);
    if (!list || !list.length) {
      return { attachments: [], optimisticAttachments: [], ownedObjectUrls: [] };
    }
    const attachments: ChatAttachment[] = [];
    const optimisticAttachments: ChatAttachment[] = [];
    const ownedObjectUrls: string[] = [];
    const remaining: StagedAttachment[] = [];
    const demo = this.opts.isDemo();

    for (const item of list) {
      if (item.status === "ready" && item.attachment) {
        attachments.push({ ...item.attachment });
        const previewUrl = item.kind === "image" && item.objectUrl ? item.objectUrl : item.attachment.url;
        optimisticAttachments.push({ ...item.attachment, ...(previewUrl ? { url: previewUrl } : {}) });
        // In live mode, transfer the local blob URL so OptimisticChatStore revokes it on settle.
        // In demo mode, the demo message itself retains the blob URL for the tab session.
        if (!demo && item.objectUrl && item.attachment.url !== item.objectUrl) {
          ownedObjectUrls.push(item.objectUrl);
        }
      } else {
        remaining.push(item);
      }
    }

    if (remaining.length > 0) this.staged.set(key, remaining);
    else this.staged.delete(key);
    this.render();
    this.opts.onChange();
    return { attachments, optimisticAttachments, ownedObjectUrls };
  }

  /** Restores already-uploaded attachments into an empty staging strip after a clear send failure. */
  restoreReadyAttachments(key: string, atts: readonly ChatAttachment[]): void {
    if (!atts.length) return;
    const existing = this.staged.get(key);
    if (existing && existing.length > 0) return;
    const restored: StagedAttachment[] = atts.slice(0, CHAT_ATTACH_MAX_COUNT).map((att) => ({
      localId: newRequestId(),
      name: att.name,
      size: att.size,
      kind: att.kind,
      status: "ready",
      attachment: { ...att },
      previewUrl: isRasterImageAttachment(att) ? (att.url ?? `/api/agent/attachment/${att.id}`) : undefined,
    }));
    this.staged.set(key, restored);
    this.render();
    this.opts.onChange();
  }

  removeItem(key: string, localId: string): void {
    const list = this.staged.get(key);
    if (!list) return;
    const idx = list.findIndex((i) => i.localId === localId);
    if (idx < 0) return;
    const [removed] = list.splice(idx, 1);
    if (removed?.objectUrl) URL.revokeObjectURL(removed.objectUrl);
    if (list.length === 0) this.staged.delete(key);
    this.render();
    this.opts.onChange();
  }

  async addFiles(files: readonly File[]): Promise<void> {
    const key = this.opts.getKey();
    if (!key || !this.opts.isOpenAndWritable()) return;
    const demo = this.opts.isDemo();
    const list = this.listFor(key);

    let hadError = false;

    for (const rawFile of files) {
      if (list.length >= CHAT_ATTACH_MAX_COUNT) {
        this.setAttachStatus(t("chat.attachLimit", { max: CHAT_ATTACH_MAX_COUNT }));
        hadError = true;
        break;
      }
      const checked = resolveClientFile(rawFile);
      if (!checked) {
        this.setAttachStatus(t("chat.attachUnsupported"));
        hadError = true;
        continue;
      }
      if (checked.file.size === 0) {
        this.setAttachStatus(t("chat.attachFailed"));
        hadError = true;
        continue;
      }
      if (checked.file.size > checked.maxBytes) {
        this.setAttachStatus(t("chat.attachTooLarge"));
        hadError = true;
        continue;
      }

      if (!hadError) this.clearAttachStatus();

      const localId = newRequestId();
      const isRaster = checked.kind === "image";
      const objectUrl = isRaster || (demo && checked.kind !== "text") ? URL.createObjectURL(checked.file) : undefined;
      const entry: StagedAttachment = {
        localId,
        name: checked.file.name || "attachment",
        size: checked.file.size,
        kind: checked.kind,
        status: "uploading",
        previewUrl: isRaster ? objectUrl : undefined,
        objectUrl,
      };
      list.push(entry);
      this.render();
      this.opts.onChange();

      if (demo) {
        try {
          const demoId = localId.replace(/[^0-9a-f]/g, "0").padEnd(32, "0").slice(0, 32);
          if (checked.kind === "text") {
            const content = await checked.file.text();
            this.demoTextContent.set(demoId, content);
          }
          entry.attachment = {
            id: demoId,
            name: entry.name,
            mime: checked.mime,
            kind: checked.kind,
            size: checked.file.size,
            url: objectUrl,
          };
          entry.status = "ready";
        } catch {
          this.removeItem(key, localId);
          if (this.opts.getKey() === key) {
            this.setAttachStatus(t("chat.attachFailed"));
          }
        }
        this.render();
        this.opts.onChange();
        continue;
      }

      void uploadChatAttachment(checked.file)
        .then((uploaded) => {
          const cur = this.staged.get(key);
          const slot = cur?.find((s) => s.localId === localId);
          if (!slot) {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            return;
          }
          slot.attachment = uploaded;
          slot.name = uploaded.name;
          slot.size = uploaded.size;
          slot.status = "ready";
          if (!slot.previewUrl && isRasterImageAttachment(uploaded)) {
            slot.previewUrl = uploaded.url ?? `/api/agent/attachment/${uploaded.id}`;
          }
          this.render();
          this.opts.onChange();
        })
        .catch((err) => {
          this.removeItem(key, localId);
          if (this.opts.getKey() !== key) return;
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

  render(locked = false): void {
    const key = this.opts.getKey();
    const list = key ? (this.staged.get(key) ?? []) : [];
    const writable = this.opts.isOpenAndWritable();
    const disabled = locked || !writable || list.length >= CHAT_ATTACH_MAX_COUNT;
    this.fileInput.disabled = disabled;
    this.fileInput.setAttribute("aria-label", t("chat.attach"));
    this.attachBtn.dataset.disabled = String(disabled);
    this.attachBtn.setAttribute("aria-disabled", String(disabled));
    this.attachBtn.title = t("chat.attach");

    if (!list.length || !writable) {
      this.stagingEl.hidden = true;
      this.stagingEl.replaceChildren();
      return;
    }

    renderStagedStrip(this.stagingEl, list, (localId) => {
      if (key) this.removeItem(key, localId);
    });
  }

  openTextPreview(att: ChatAttachment): void {
    this.textPreview.open(att);
  }

  closeTextPreview(): void {
    this.textPreview.close();
  }
}
