// Saves and shares started from the fullscreen viewer (#542). A job belongs to the file, not to the
// screen it was started from: closing the viewer, moving to another card or opening another file leaves
// it running, and its result is announced once on whatever screen is open by then. One job ends early: a
// browser share whose sheet has not opened when the viewer closes. No sheet comes up later; that it failed
// is announced like any other result. Only what the user cancels, in a picker or a share sheet, is silent.

import type { ResolvedDownloadTarget } from "../shared/media-download";
import type { MediaAsset } from "../shared/types";
import { isAndroidApp } from "./android-app";
import { showCopyToast } from "./clipboard";
import { t } from "./i18n";
import {
  afterVisible,
  BUSY_RELEASE_MS,
  getAndroidMediaBridge,
  type MediaFailReason,
  type ShareFailReason,
  resolveAssetMime,
  saveMediaAsset,
  shareMediaAsset,
  type WaitListener,
} from "./media-actions";

type Kind = "save" | "share";

interface Job {
  kind: Kind;
  href: string;
  /** False once nothing was heard for BUSY_RELEASE_MS: the button works again, the job goes on. */
  busy: boolean;
}

const FAIL_NOTICE_MS = 3500;
const jobs = new Set<Job>();
const listeners = new Set<() => void>();
const changed = (): void => listeners.forEach((fn) => fn());

/** Runs `fn` whenever a job starts, ends, or stops holding its button. */
export function onMediaJobsChange(fn: () => void): void {
  listeners.add(fn);
}

/** Whether this file is still being saved or shared (`kind`: only that one). */
export function isMediaBusy(href: string, kind?: Kind): boolean {
  for (const job of jobs) if (job.busy && job.href === href && (!kind || job.kind === kind)) return true;
  return false;
}

async function run(kind: Kind, href: string, action: (onWait: WaitListener) => Promise<void>): Promise<void> {
  const job: Job = { kind, href, busy: true };
  let stopWaiting: (() => void) | undefined;
  const setBusy = (busy: boolean) => {
    if (job.busy === busy) return;
    job.busy = busy;
    changed();
  };
  const onWait: WaitListener = (waiting) => {
    stopWaiting?.();
    stopWaiting = waiting ? afterVisible(BUSY_RELEASE_MS, () => setBusy(false)) : undefined;
    setBusy(true);
  };
  jobs.add(job);
  changed();
  try {
    await action(onWait);
  } finally {
    stopWaiting?.();
    jobs.delete(job);
    changed();
  }
}

function announceFailure(text: string): void {
  showCopyToast(text, FAIL_NOTICE_MS, { tone: "error", top: true });
}

function saveFailureText(reason: MediaFailReason): string {
  const why = t(`fullscreen.failed.${reason}`);
  // Two of them are a sentence of their own.
  return reason === "restore" || reason === "pickerBusy" ? why : t("fullscreen.saveFailed", { reason: why });
}

function shareFailureText(reason: ShareFailReason | null): string {
  return reason ? t("fullscreen.shareFailed", { reason: t(`fullscreen.failed.${reason}`) }) : t("fullscreen.shareFailedPlain");
}

function announceUpdateApp(): void {
  announceFailure(t("fullscreen.updateApp"));
}

/**
 * The Android app v0.5.0 and earlier cannot save at all and says nothing about it. A download link there
 * (a file in the chat, a comment or the history, and the link in a text preview) gives the same notice as
 * the viewer's save button, and starts nothing. Newer apps and browsers take the link as it is.
 */
export function bindDownloadLinks(): void {
  document.addEventListener("click", (e) => {
    if (!(e.target instanceof Element) || !e.target.closest("a[download]")) return;
    if (!isAndroidApp() || getAndroidMediaBridge()) return;
    e.preventDefault();
    announceUpdateApp();
  }, true);
}

/** Saves the file and announces how it ended. Cancelling in the picker stays silent. */
export function saveMedia(asset: MediaAsset | null, target: ResolvedDownloadTarget): Promise<void> {
  return run("save", target.href, async (onWait) => {
    const result = await saveMediaAsset(target, { mime: resolveAssetMime(asset, target.filename), onWait })
      .catch(() => ({ status: "error", reason: "other" }) as const);
    if (result.status === "saved" || result.status === "saved-fallback") {
      const key = result.status === "saved" ? "fullscreen.saved" : "fullscreen.savedToDownloads";
      showCopyToast(t(key, { name: result.filename }), undefined, { name: result.filename, top: true });
    } else if (result.status === "update-app") {
      announceUpdateApp();
    } else if (result.status === "error") {
      announceFailure(saveFailureText(result.reason));
    }
  });
}

/**
 * Shares the file and announces how it ended. Closing the share sheet stays silent. `signal`: the viewer
 * closed; a browser share that ends because of it is announced as failed (see `shareMediaAsset`).
 */
export function shareMedia(asset: MediaAsset, target: ResolvedDownloadTarget, signal: AbortSignal): Promise<void> {
  return run("share", target.href, async (onWait) => {
    const result = await shareMediaAsset(asset, target, { signal, onWait })
      .catch(() => ({ status: "error", reason: "other" }) as const);
    if (result.status === "shared") showCopyToast(t("fullscreen.shared"), undefined, { top: true });
    else if (result.status === "share-sheet-opened") showCopyToast(t("fullscreen.shareSheetOpened"), undefined, { top: true });
    else if (result.status === "copied-image") showCopyToast(t("fullscreen.imageCopied"), undefined, { top: true });
    else if (result.status === "update-app") announceUpdateApp();
    else if (result.status === "error") announceFailure(shareFailureText(result.reason));
  });
}
