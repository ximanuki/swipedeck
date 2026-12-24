// Real-completion media save & share actions for the fullscreen media viewer.
// - Save priority: Android SAF bridge (window.SwipedeckMedia) -> File System Access API
//   (showSaveFilePicker called synchronously inside click gesture before fetch) -> verified Blob fallback
// - Share priority: Android FileProvider bridge -> Web Share API Level 2 (files) ->
//   desktop raster image clipboard PNG copy (Promise passed to ClipboardItem to preserve gesture)
// - Silent on user cancellation (AbortError / Android cancelled); explicit error with a short reason on failures.
// - Inside the Android app only the native bridge is used: a WebView drops blob: downloads and image
//   clipboard writes without an error, so those paths would report a save that never happened.

import { isAndroidApp } from "./android-app";
import {
  DOWNLOAD_LENGTH_HEADER,
  mimeToExtension,
  parseContentDispositionFilename,
  type ResolvedDownloadTarget,
  safeDownloadFilename,
} from "../shared/media-download";
import type { MediaAsset } from "../shared/types";

export interface SwipedeckMediaBridge {
  saveMedia(requestId: string, url: string, suggestedName: string, mime: string): void;
  shareMedia(requestId: string, url: string, suggestedName: string, mime: string): void;
}

export type AndroidMediaStatus = "saved" | "shared" | "cancelled" | "error";

export interface AndroidMediaCallbackPayload {
  status: AndroidMediaStatus;
  detail: string;
}

export interface SaveFilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

export interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: SaveFilePickerAcceptType[];
  excludeAcceptAllOption?: boolean;
}

export interface FileSystemWritableLike {
  write(data: Blob | ArrayBuffer | ArrayBufferView | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface FileSystemFileHandleLike {
  name?: string;
  createWritable(): Promise<FileSystemWritableLike>;
  getFile?(): Promise<{ size: number; lastModified: number }>;
  /** Chromium only. */
  remove?(): Promise<void>;
}

type ShowSaveFilePickerFn = (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandleLike>;

interface MediaActionWindow {
  SwipedeckMedia?: Partial<SwipedeckMediaBridge>;
  __swipedeckMediaCallback?: (requestId: string, status: string, detail?: string) => void;
  showSaveFilePicker?: ShowSaveFilePickerFn;
  location?: { origin?: string };
}

/** Why a save or a share failed, in the few kinds worth telling apart on screen (never a URL or a path). */
export type ShareFailReason =
  | "network"
  | "noSpace"
  | "unsupported"
  | "tooLarge"
  | "missing"
  /** The viewer closed before a browser's share sheet could open. */
  | "closed"
  | "other";
export type MediaFailReason =
  | ShareFailReason
  // The rest is about where a file is saved: a share has no such place.
  | "destination"
  /** The save failed and the file it was replacing could not be put back. */
  | "restore"
  /** The screen for choosing where to save is already open. */
  | "pickerBusy";

export type SaveMediaOutcome =
  | { status: "saved"; filename: string }
  | { status: "saved-fallback"; filename: string }
  | { status: "cancelled" }
  /** Android app v0.5.0 or earlier: it cannot save or share at all. */
  | { status: "update-app" }
  | { status: "error"; reason: MediaFailReason };

export type ShareMediaOutcome =
  | { status: "shared" }
  | { status: "share-sheet-opened" }
  | { status: "copied-image" }
  | { status: "cancelled" }
  | { status: "update-app" }
  /** `null`: the app gave a reason that only makes sense for a save. */
  | { status: "error"; reason: ShareFailReason | null };

const failed = <R extends MediaFailReason | null>(reason: R): { status: "error"; reason: R } => ({ status: "error", reason });

function httpFailReason(status: number): ShareFailReason {
  if (status === 404 || status === 410) return "missing";
  return status === 413 ? "tooLarge" : "network";
}

/** Maps the code the Android app reports (AndroidMediaBridge.kt) to a reason; unknown codes stay generic. */
export function androidFailReason(code: string): MediaFailReason {
  const http = /^http-(\d{3})$/.exec(code);
  if (http) return httpFailReason(Number(http[1]));
  switch (code) {
    case "io-error":
      return "network";
    case "destination-error":
    case "picker-unavailable":
    case "invalid-target-uri":
      return "destination";
    case "no-space":
      return "noSpace";
    case "invalid-url":
    case "redirect-blocked":
    case "cross-origin-blocked":
      return "unsupported";
    case "too-large":
      return "tooLarge";
    case "restore-failed":
      return "restore";
    case "picker-busy":
      return "pickerBusy";
    default:
      return "other";
  }
}

/** The same for a share, where a word about the place to save would only confuse. */
export function androidShareFailReason(code: string): ShareFailReason | null {
  const reason = androidFailReason(code);
  if (reason === "destination" || reason === "restore" || reason === "pickerBusy") return null;
  return code === "picker-interrupted" ? null : reason;
}

/**
 * A save / share button stays busy until the result is here: a second request beside the first one would
 * open a second picker or save the file twice. Only when nothing at all is heard for this long (no answer
 * from the Android app, no more bytes from the server in a browser) does the button come back, so that an
 * answer that never comes (app v0.6.0 dropped some requests) does not leave it dead for good. Counted
 * while the page is on screen; a result that comes later is still announced.
 */
export const BUSY_RELEASE_MS = 10 * 60_000;

/** Calls `fn` once after `ms` of uninterrupted visibility. Returns a function that stops waiting. */
export function afterVisible(ms: number, fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", arm);
  };
  const arm = () => {
    clearTimeout(timer);
    if (document.visibilityState !== "hidden") timer = setTimeout(() => { stop(); fn(); }, ms);
  };
  document.addEventListener("visibilitychange", arm);
  arm();
  return stop;
}

interface PendingBridgeEntry {
  resolve: (payload: AndroidMediaCallbackPayload) => void;
}

const pendingBridgeRequests = new Map<string, PendingBridgeEntry>();
let requestCounter = 0;

/** Maps well-known safe MIME types to standard picker extensions accepted by Chromium/WebKit FSA. */
const PICKER_MIME_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/webp": [".webp"],
  "image/gif": [".gif"],
  "image/avif": [".avif"],
  "image/svg+xml": [".svg"],
  "video/mp4": [".mp4"],
  "video/webm": [".webm"],
  "video/quicktime": [".mov"],
  "audio/wav": [".wav"],
  "audio/mpeg": [".mp3"],
  "audio/ogg": [".ogg"],
  "audio/mp4": [".m4a"],
  "audio/aac": [".aac"],
  "audio/flac": [".flac"],
  "application/pdf": [".pdf"],
  "text/plain": [".txt"],
  "application/json": [".json"],
  "text/csv": [".csv"],
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
};

const COPYABLE_RASTER_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

function getActionWindow(): MediaActionWindow | null {
  if (typeof window === "undefined") return null;
  return window as unknown as MediaActionWindow;
}

export function getAndroidMediaBridge(win?: unknown): SwipedeckMediaBridge | null {
  const w = (win ?? getActionWindow()) as MediaActionWindow | null;
  const bridge = w?.SwipedeckMedia;
  if (!bridge || typeof bridge.saveMedia !== "function" || typeof bridge.shareMedia !== "function") {
    return null;
  }
  return bridge as SwipedeckMediaBridge;
}

export function isBridgeSupportedHref(href: string): boolean {
  const lower = href.trim().toLowerCase();
  return !lower.startsWith("blob:") && !lower.startsWith("data:");
}

export function normalizeBaseMime(mime?: string | null): string {
  if (typeof mime !== "string") return "";
  return mime.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function resolveAssetMime(asset: MediaAsset | null | undefined, filename?: string | null): string {
  const direct = normalizeBaseMime(asset?.mime);
  if (direct) return direct;
  const fromName = filename || asset?.name || "";
  const dot = fromName.lastIndexOf(".");
  if (dot > 0) {
    const ext = fromName.slice(dot).toLowerCase();
    if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext]!;
  }
  if (asset?.url?.toLowerCase().startsWith("data:")) {
    const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)/i.exec(asset.url);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return "";
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError";
}

/**
 * Builds safe `showSaveFilePicker` options that never throw `TypeError` for unknown extensions.
 * Unknown or exotic MIME types omit `types` so the OS dialog stays open and functional.
 */
export function buildSaveFilePickerOptions(filename: string, mime?: string | null): SaveFilePickerOptions {
  const suggestedName = safeDownloadFilename(filename, mime);
  let baseMime = normalizeBaseMime(mime);
  if (baseMime === "audio/x-wav") baseMime = "audio/wav";
  if (!baseMime) {
    const dot = suggestedName.lastIndexOf(".");
    if (dot > 0) baseMime = EXT_TO_MIME[suggestedName.slice(dot).toLowerCase()] ?? "";
  }
  const exts = PICKER_MIME_EXTENSIONS[baseMime];
  if (!exts || exts.length === 0) {
    return { suggestedName };
  }
  return {
    suggestedName,
    types: [
      {
        accept: {
          [baseMime]: [...exts],
        },
      },
    ],
  };
}

function installAndroidCallbackReceiver(w: MediaActionWindow): void {
  if (typeof w.__swipedeckMediaCallback === "function") return;
  w.__swipedeckMediaCallback = (requestId: string, status: string, detail = "") => {
    const entry = pendingBridgeRequests.get(requestId);
    if (!entry) return;
    pendingBridgeRequests.delete(requestId);
    const normalized: AndroidMediaStatus =
      status === "saved" || status === "shared" || status === "cancelled" || status === "error"
        ? status
        : "error";
    entry.resolve({ status: normalized, detail: typeof detail === "string" ? detail : "" });
  };
}

function nextMediaRequestId(): string {
  requestCounter += 1;
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return `media_${requestCounter}_${rand}`;
}

function toAbsoluteSameOriginUrl(href: string, win: MediaActionWindow): string {
  const origin = win.location?.origin;
  if (!origin || origin === "null") return href;
  try {
    return new URL(href, origin).href;
  } catch {
    return href;
  }
}

function invokeAndroidMediaBridge(
  win: MediaActionWindow,
  bridge: SwipedeckMediaBridge,
  kind: "save" | "share",
  url: string,
  suggestedName: string,
  mime: string,
): Promise<AndroidMediaCallbackPayload> {
  installAndroidCallbackReceiver(win);
  const requestId = nextMediaRequestId();
  return new Promise<AndroidMediaCallbackPayload>((resolve) => {
    pendingBridgeRequests.set(requestId, { resolve });
    try {
      if (kind === "save") {
        bridge.saveMedia(requestId, url, suggestedName, mime);
      } else {
        bridge.shareMedia(requestId, url, suggestedName, mime);
      }
    } catch {
      pendingBridgeRequests.delete(requestId);
      resolve({ status: "error", detail: "bridge-throw" });
    }
  });
}

/** Ends every request still waiting for the app, as cancelled (for test teardown). */
export function clearPendingMediaBridgeRequests(): void {
  for (const entry of pendingBridgeRequests.values()) entry.resolve({ status: "cancelled", detail: "" });
  pendingBridgeRequests.clear();
}

/** Returns true if the asset is a raster image eligible for desktop PNG clipboard copy. */
export function isCopyableRasterImage(asset: MediaAsset | null | undefined): boolean {
  if (!asset || asset.kind !== "image") return false;
  const mime = resolveAssetMime(asset);
  if (!mime) return true;
  return COPYABLE_RASTER_MIMES.has(mime);
}

function hasClipboardImageWrite(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem === "function"
  );
}

function probeWebShareFiles(filename: string, mime: string): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.share !== "function" ||
    typeof navigator.canShare !== "function" ||
    typeof File !== "function"
  ) {
    return false;
  }
  try {
    const probeMime = mime || "application/octet-stream";
    const probe = new File([new Uint8Array([0])], filename || "file", { type: probeMime });
    return Boolean(navigator.canShare({ files: [probe] }));
  } catch {
    return false;
  }
}

export type ShareMode = "android" | "app-update" | "web-share" | "clipboard-image" | "none";

/**
 * Determines the active share mode for an asset. Returns `"none"` when sharing is not
 * supported for this asset on this platform so the UI hides `#fsShare` (zero dead buttons).
 */
export function resolveShareMode(
  asset: MediaAsset | null | undefined,
  target: ResolvedDownloadTarget | null | undefined,
): ShareMode {
  if (!asset || !target) return "none";
  if (getAndroidMediaBridge()) {
    return isBridgeSupportedHref(target.href) ? "android" : "none";
  }
  const mode = webShareMode(asset, target);
  // An older app keeps the button where it was, but tapping it says to update instead of failing.
  return mode !== "none" && isAndroidApp() ? "app-update" : mode;
}

function webShareMode(asset: MediaAsset, target: ResolvedDownloadTarget): "web-share" | "clipboard-image" | "none" {
  const mime = resolveAssetMime(asset, target.filename);
  if (probeWebShareFiles(target.filename, mime)) {
    return "web-share";
  }
  if (isCopyableRasterImage(asset) && hasClipboardImageWrite()) {
    return "clipboard-image";
  }
  return "none";
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        /* ignore */
      }
    }, 60_000);
  }
}

async function openSavePickerSafely(
  picker: ShowSaveFilePickerFn,
  filename: string,
  mime?: string | null,
): Promise<FileSystemFileHandleLike> {
  const opts = buildSaveFilePickerOptions(filename, mime);
  try {
    return await picker(opts);
  } catch (err) {
    if (err instanceof TypeError && opts.types) {
      return await picker({ suggestedName: opts.suggestedName });
    }
    throw err;
  }
}

/**
 * Told `true` whenever an answer is due (a request was made, or a piece of the file arrived and the next
 * one is awaited) and `false` once everything asked for is here.
 */
export type WaitListener = (waiting: boolean) => void;

const wholeNumber = (value: string | null | undefined): number | null =>
  /^\d+$/.test(value?.trim() ?? "") ? Number(value) : null;

/**
 * The size the received file must have. A connection cut half way can look like a normal end, so the
 * server names the whole size itself; `Content-Length` stands in for a server older than that, unless
 * the body was compressed on the way. `null` when neither is there (a `blob:` / `data:` file, or an
 * older server behind a relay that drops the length): such a file cannot be checked and is accepted,
 * otherwise nothing could be saved there at all.
 */
export function expectedLength(headers: Headers | undefined): number | null {
  const whole = wholeNumber(headers?.get(DOWNLOAD_LENGTH_HEADER));
  if (whole !== null) return whole;
  return headers?.get("content-encoding") ? null : wholeNumber(headers?.get("content-length"));
}

type Received =
  | { status: "received"; blob: Blob; headers: Headers | undefined }
  | { status: "error"; reason: ShareFailReason };

/** Fetches a media file and hands it over only when all of it arrived. Giving up by `signal` is a failure, "closed". */
async function receiveMedia(href: string, opts: { signal?: AbortSignal; onWait?: WaitListener } = {}): Promise<Received> {
  const { signal, onWait } = opts;
  onWait?.(true);
  try {
    const res = await fetch(href, { credentials: "same-origin", cache: "no-store", signal });
    // Only 200 carries the whole file. A 206 is a part of it, and its Content-Length is that of the part.
    if (res.status !== 200) return failed(httpFailReason(res.status));
    const blob = await readBody(res, () => onWait?.(true));
    if (signal?.aborted) return failed("closed");
    const size = expectedLength(res.headers);
    if (size !== null && size !== blob.size) return failed("network");
    return { status: "received", blob, headers: res.headers };
  } catch {
    return failed(signal?.aborted ? "closed" : "network");
  } finally {
    onWait?.(false);
  }
}

/**
 * The name a browser saves or shares the file under: the one on screen. The server keeps one copy of the same
 * content, under the name it came with first (perhaps on another card): its word counts only for a file
 * without a name.
 */
function givenName(target: ResolvedDownloadTarget, headers: Headers | undefined, mime: string): string {
  const type = mime || headers?.get("content-type");
  const answered = target.unnamed ? parseContentDispositionFilename(headers?.get("content-disposition"), type) : null;
  return answered ?? safeDownloadFilename(target.filename, type);
}

async function readBody(res: Response, onBytes: () => void): Promise<Blob> {
  const reader = res.body?.getReader();
  if (!reader) return res.blob();
  const parts: BlobPart[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value as BlobPart);
    onBytes();
  }
  return new Blob(parts, { type: res.headers?.get("content-type") ?? "" });
}

/**
 * A save that fails after the picker leaves the new, empty file the browser made for it. Only that one
 * is removed: still empty, and changed after the picker opened. Browsers that cannot remove a file keep it.
 */
async function removeNewEmptyFile(handle: FileSystemFileHandleLike, pickerOpenedAt: number): Promise<void> {
  if (typeof handle.remove !== "function" || typeof handle.getFile !== "function") return;
  try {
    const file = await handle.getFile();
    if (file.size === 0 && file.lastModified >= pickerOpenedAt) await handle.remove();
  } catch {
    /* the failure itself is what gets reported */
  }
}

/**
 * Saves the validated media target using the strongest available mechanism:
 * 1. Android SAF native bridge (`window.SwipedeckMedia.saveMedia`)
 * 2. File System Access API (`window.showSaveFilePicker` called BEFORE `fetch`)
 * 3. Verified `fetch` -> `Blob` -> `<a download>` fallback
 * A save always runs to its end; only the user cancels it, in the picker.
 */
export async function saveMediaAsset(
  target: ResolvedDownloadTarget,
  opts: { mime?: string | null; onWait?: WaitListener } = {},
): Promise<SaveMediaOutcome> {
  const win = getActionWindow();
  const mime = normalizeBaseMime(opts.mime) || resolveAssetMime(null, target.filename);
  const onWait = opts.onWait;

  // 1. Android WebView native SAF bridge
  if (win && isAndroidApp(win)) {
    const bridge = getAndroidMediaBridge(win);
    if (!bridge) return { status: "update-app" };
    if (!isBridgeSupportedHref(target.href)) return failed("unsupported");
    const absUrl = toAbsoluteSameOriginUrl(target.href, win);
    onWait?.(true);
    const res = await invokeAndroidMediaBridge(win, bridge, "save", absUrl, target.filename, mime);
    if (res.status === "saved") {
      return { status: "saved", filename: res.detail || target.filename };
    }
    if (res.status === "cancelled") {
      return { status: "cancelled" };
    }
    return failed(androidFailReason(res.detail));
  }

  // 2. Desktop File System Access API: MUST invoke showSaveFilePicker before any await fetch
  if (win && typeof win.showSaveFilePicker === "function") {
    const pickerOpenedAt = Date.now();
    let handle: FileSystemFileHandleLike;
    try {
      handle = await openSavePickerSafely(win.showSaveFilePicker.bind(win), target.filename, mime);
    } catch (err) {
      if (isAbortError(err)) return { status: "cancelled" };
      return failed("destination");
    }

    const got = await receiveMedia(target.href, { onWait });
    if (got.status !== "received") {
      await removeNewEmptyFile(handle, pickerOpenedAt);
      return got;
    }

    let writable: FileSystemWritableLike | null = null;
    try {
      writable = await handle.createWritable();
      await writable.write(got.blob);
      await writable.close();
    } catch {
      // Never close() here: that would put the half-written data in place of the picked file.
      try {
        await writable?.abort?.();
      } catch {
        /* ignore */
      }
      await removeNewEmptyFile(handle, pickerOpenedAt);
      return failed("destination");
    }
    const savedName = handle.name?.trim() || target.filename;
    return { status: "saved", filename: savedName };
  }

  // 3. Fallback (Safari / Firefox / Android Chrome PWA): fetch first, verify it arrived whole, then Blob download
  const got = await receiveMedia(target.href, { onWait });
  if (got.status !== "received") return got;
  const finalName = givenName(target, got.headers, mime);
  triggerBlobDownload(got.blob, finalName);
  return { status: "saved-fallback", filename: finalName };
}

/** Converts JPEG/WEBP/GIF/AVIF/etc. image blobs to `image/png` via Canvas for universal ClipboardItem support. */
export async function convertImageBlobToPng(blob: Blob): Promise<Blob> {
  if (normalizeBaseMime(blob.type) === "image/png") {
    return blob;
  }

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable");
      ctx.drawImage(bitmap, 0, 0);
      return await canvasToPngBlob(canvas);
    } finally {
      bitmap.close?.();
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.drawImage(img, 0, 0);
    return await canvasToPngBlob(canvas);
  } finally {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      /* ignore */
    }
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((out) => {
      if (out) resolve(out);
      else reject(new Error("PNG encoding failed"));
    }, "image/png");
  });
}

/**
 * Shares the validated media asset:
 * 1. Android FileProvider bridge (`window.SwipedeckMedia.shareMedia`)
 * 2. Web Share API Level 2 (`navigator.canShare({ files })` -> `navigator.share({ files, title })`)
 * 3. Desktop raster image copy (`navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlobPromise })])`)
 * `signal` gives up a Web Share whose sheet has not opened yet, which then fails as "closed"; nothing
 * else is cut short. "cancelled" is only ever the user's own doing, in the share sheet.
 */
export async function shareMediaAsset(
  asset: MediaAsset,
  target: ResolvedDownloadTarget,
  opts: { signal?: AbortSignal; onWait?: WaitListener } = {},
): Promise<ShareMediaOutcome> {
  const win = getActionWindow();
  const { signal, onWait } = opts;
  const mime = resolveAssetMime(asset, target.filename);
  const mode = resolveShareMode(asset, target);

  if (mode === "none") return failed("unsupported");
  if (mode === "app-update") return { status: "update-app" };

  // 1. Android FileProvider native share sheet
  if (mode === "android") {
    const bridge = getAndroidMediaBridge(win);
    if (!win || !bridge) return failed("other");
    const absUrl = toAbsoluteSameOriginUrl(target.href, win);
    onWait?.(true);
    const res = await invokeAndroidMediaBridge(win, bridge, "share", absUrl, target.filename, mime);
    if (res.status === "shared") return { status: "share-sheet-opened" };
    if (res.status === "cancelled") return { status: "cancelled" };
    return failed(androidShareFailReason(res.detail));
  }

  // 3. Desktop Chrome/etc. image copy: MUST pass Promise directly into ClipboardItem synchronously in click gesture!
  if (mode === "clipboard-image") {
    let reason: ShareFailReason = "other";
    const pngBlobPromise = (async (): Promise<Blob> => {
      const got = await receiveMedia(target.href, { onWait });
      if (got.status !== "received") {
        reason = got.reason;
        throw new Error("The image did not arrive");
      }
      return convertImageBlobToPng(got.blob);
    })();
    // Prevent unhandled rejection warning if clipboard.write fails before awaiting the promise
    pngBlobPromise.catch(() => {});

    try {
      const item = new ClipboardItem({ "image/png": pngBlobPromise });
      await navigator.clipboard.write([item]);
      await pngBlobPromise;
      return { status: "copied-image" };
    } catch (err) {
      return isAbortError(err) ? { status: "cancelled" } : failed(reason);
    }
  }

  // 2. Web Share API Level 2 (files)
  const got = await receiveMedia(target.href, { signal, onWait });
  if (got.status !== "received") return got;
  try {
    const safeName = givenName(target, got.headers, mime);
    const effectiveMime = normalizeBaseMime(got.blob.type) || mime || "application/octet-stream";
    const ext = mimeToExtension(effectiveMime);
    const shareFilename = safeDownloadFilename(safeName, effectiveMime || ext);
    const file = new File([got.blob], shareFilename, { type: effectiveMime });
    const shareData = { files: [file], title: shareFilename };
    if (!navigator.canShare?.(shareData)) {
      return failed("unsupported");
    }
    await navigator.share(shareData);
    return { status: "shared" };
  } catch (err) {
    // AbortError here is the user closing the share sheet.
    return isAbortError(err) ? { status: "cancelled" } : failed("other");
  }
}
