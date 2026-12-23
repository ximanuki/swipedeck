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
}

type ShowSaveFilePickerFn = (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandleLike>;

interface MediaActionWindow {
  SwipedeckMedia?: Partial<SwipedeckMediaBridge>;
  __swipedeckMediaCallback?: (requestId: string, status: string, detail?: string) => void;
  showSaveFilePicker?: ShowSaveFilePickerFn;
  location?: { origin?: string };
}

/** Why a save / share failed, in the few kinds worth telling apart on screen (never a URL or a path). */
export type MediaFailReason = "network" | "destination" | "noSpace" | "unsupported" | "tooLarge" | "missing" | "other";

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
  | { status: "error"; reason: MediaFailReason };

const failed = (reason: MediaFailReason): { status: "error"; reason: MediaFailReason } => ({ status: "error", reason });

function httpFailReason(status: number): MediaFailReason {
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
    default:
      return "other";
  }
}

/**
 * How long the save / share button stays busy without an answer from the Android app, counted only
 * while the page is on screen. This is not a time limit for the action: the folder picker may stay
 * open for minutes, and its result is still announced. It only keeps the button from staying dead
 * when an app never answers (v0.6.0 dropped some requests). Longer than the app's 10 s connect timeout.
 */
export const ANDROID_BUSY_RELEASE_MS = 15_000;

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
  signal?: AbortSignal,
): Promise<AndroidMediaCallbackPayload> {
  if (signal?.aborted) {
    return Promise.resolve({ status: "cancelled", detail: "" });
  }
  installAndroidCallbackReceiver(win);
  const requestId = nextMediaRequestId();
  return new Promise<AndroidMediaCallbackPayload>((resolve) => {
    const cleanup = () => {
      pendingBridgeRequests.delete(requestId);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      resolve({ status: "cancelled", detail: "" });
    };
    pendingBridgeRequests.set(requestId, {
      resolve: (payload) => {
        cleanup();
        resolve(payload);
      },
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (kind === "save") {
        bridge.saveMedia(requestId, url, suggestedName, mime);
      } else {
        bridge.shareMedia(requestId, url, suggestedName, mime);
      }
    } catch {
      cleanup();
      resolve({ status: "error", detail: "bridge-throw" });
    }
  });
}

/** Clears any leaked bridge callbacks (for test teardown). */
export function clearPendingMediaBridgeRequests(): void {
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
 * Saves the validated media target using the strongest available mechanism:
 * 1. Android SAF native bridge (`window.SwipedeckMedia.saveMedia`)
 * 2. File System Access API (`window.showSaveFilePicker` called BEFORE `fetch`)
 * 3. Verified `fetch` -> `Blob` -> `<a download>` fallback
 */
export async function saveMediaAsset(
  target: ResolvedDownloadTarget,
  opts: { mime?: string | null; signal?: AbortSignal } = {},
): Promise<SaveMediaOutcome> {
  const win = getActionWindow();
  const mime = normalizeBaseMime(opts.mime) || resolveAssetMime(null, target.filename);
  const signal = opts.signal;

  // 1. Android WebView native SAF bridge
  if (win && isAndroidApp(win)) {
    const bridge = getAndroidMediaBridge(win);
    if (!bridge) return { status: "update-app" };
    if (!isBridgeSupportedHref(target.href)) return failed("unsupported");
    const absUrl = toAbsoluteSameOriginUrl(target.href, win);
    const res = await invokeAndroidMediaBridge(win, bridge, "save", absUrl, target.filename, mime, signal);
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
    let handle: FileSystemFileHandleLike;
    try {
      handle = await openSavePickerSafely(win.showSaveFilePicker.bind(win), target.filename, mime);
    } catch (err) {
      if (isAbortError(err)) return { status: "cancelled" };
      return failed("destination");
    }
    if (signal?.aborted) return { status: "cancelled" };

    let blob: Blob;
    try {
      const res = await fetch(target.href, { credentials: "same-origin", cache: "no-store", signal });
      if (!res.ok) return failed(httpFailReason(res.status));
      blob = await res.blob();
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return { status: "cancelled" };
      return failed("network");
    }
    if (signal?.aborted) return { status: "cancelled" };

    let writable: FileSystemWritableLike | null = null;
    try {
      writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      writable = null;
    } catch (err) {
      if (writable) {
        try {
          if (typeof writable.abort === "function") await writable.abort();
          else await writable.close();
        } catch {
          /* ignore */
        }
      }
      if (signal?.aborted || isAbortError(err)) return { status: "cancelled" };
      return failed("destination");
    }
    const savedName = handle.name?.trim() || target.filename;
    return { status: "saved", filename: savedName };
  }

  // 3. Fallback (Safari / Firefox / Android Chrome PWA): fetch first, verify HTTP 200, then Blob download
  try {
    const res = await fetch(target.href, { credentials: "same-origin", cache: "no-store", signal });
    if (!res.ok) return failed(httpFailReason(res.status));
    const headerName = parseContentDispositionFilename(res.headers?.get("content-disposition"), mime || res.headers?.get("content-type"));
    const finalName = headerName || target.filename;
    const blob = await res.blob();
    if (signal?.aborted) return { status: "cancelled" };
    triggerBlobDownload(blob, finalName);
    return { status: "saved-fallback", filename: finalName };
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) return { status: "cancelled" };
    return failed("network");
  }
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
 */
export async function shareMediaAsset(
  asset: MediaAsset,
  target: ResolvedDownloadTarget,
  opts: { signal?: AbortSignal } = {},
): Promise<ShareMediaOutcome> {
  const win = getActionWindow();
  const signal = opts.signal;
  const mime = resolveAssetMime(asset, target.filename);
  const mode = resolveShareMode(asset, target);

  if (mode === "none") return failed("unsupported");
  if (mode === "app-update") return { status: "update-app" };

  // 1. Android FileProvider native share sheet
  if (mode === "android") {
    const bridge = getAndroidMediaBridge(win);
    if (!win || !bridge) return failed("other");
    const absUrl = toAbsoluteSameOriginUrl(target.href, win);
    const res = await invokeAndroidMediaBridge(win, bridge, "share", absUrl, target.filename, mime, signal);
    if (res.status === "shared") return { status: "share-sheet-opened" };
    if (res.status === "cancelled") return { status: "cancelled" };
    return failed(androidFailReason(res.detail));
  }

  // 3. Desktop Chrome/etc. image copy: MUST pass Promise directly into ClipboardItem synchronously in click gesture!
  if (mode === "clipboard-image") {
    let reason: MediaFailReason = "network";
    const pngBlobPromise = (async (): Promise<Blob> => {
      const res = await fetch(target.href, { credentials: "same-origin", cache: "no-store", signal });
      if (!res.ok) {
        reason = httpFailReason(res.status);
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      reason = "other";
      if (signal?.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      return convertImageBlobToPng(blob);
    })();
    // Prevent unhandled rejection warning if clipboard.write fails before awaiting the promise
    pngBlobPromise.catch(() => {});

    try {
      const item = new ClipboardItem({ "image/png": pngBlobPromise });
      await navigator.clipboard.write([item]);
      await pngBlobPromise;
      if (signal?.aborted) return { status: "cancelled" };
      return { status: "copied-image" };
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return { status: "cancelled" };
      return failed(reason);
    }
  }

  // 2. Web Share API Level 2 (files)
  let received = false;
  try {
    const res = await fetch(target.href, { credentials: "same-origin", cache: "no-store", signal });
    if (!res.ok) return failed(httpFailReason(res.status));
    const headerName = parseContentDispositionFilename(res.headers?.get("content-disposition"), mime || res.headers?.get("content-type"));
    const safeName = headerName || target.filename;
    const blob = await res.blob();
    received = true;
    if (signal?.aborted) return { status: "cancelled" };

    const effectiveMime = normalizeBaseMime(blob.type) || mime || "application/octet-stream";
    const ext = mimeToExtension(effectiveMime);
    const shareFilename = safeDownloadFilename(safeName, effectiveMime || ext);
    const file = new File([blob], shareFilename, { type: effectiveMime });
    const shareData = { files: [file], title: shareFilename };
    if (!navigator.canShare?.(shareData)) {
      return failed("unsupported");
    }
    await navigator.share(shareData);
    return { status: "shared" };
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) return { status: "cancelled" };
    return failed(received ? "other" : "network");
  }
}
