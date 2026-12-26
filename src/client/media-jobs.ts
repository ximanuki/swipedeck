// Saves and shares started from the fullscreen viewer (#542). A job belongs to the file, not to the
// screen it was started from: closing the viewer, moving to another card or opening another file leaves
// it running, and its result is announced once on whatever screen is open by then. One job ends early: a
// browser share whose sheet has not opened when the viewer closes. No sheet comes up later; that it failed
// is announced like any other result. Only what the user cancels, in a picker or a share sheet, is silent.
// A result that comes while the page is not on screen (another app or tab is) waits until it is.

import type { ResolvedDownloadTarget } from "../shared/media-download";
import type { MediaAsset } from "../shared/types";
import { isAndroidApp } from "./android-app";
import { type CopyToastOptions, showCopyToast } from "./clipboard";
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

const NOTICE_MS = 2200;
const FAIL_NOTICE_MS = 3500;
const jobs = new Set<Job>();
const listeners = new Set<() => void>();
const changed = (): void => listeners.forEach((fn) => fn());

/** Runs `fn` whenever a job starts, ends, or stops holding its button. */
export function onMediaJobsChange(fn: () => void): void {
  listeners.add(fn);
}

/** A picker can outlive the button's busy indicator. Its job ends only on settlement. */
export function mediaWorkPending(): boolean {
  return jobs.size > 0;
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

interface Notice {
  text: string;
  ms: number;
  opts: CopyToastOptions;
}

/** Notices still to be seen, in the order they came; the first is the one up while the page is shown. */
const waiting: Notice[] = [];
let waitingTimer: ReturnType<typeof setTimeout> | undefined;

/** Shows the first waiting notice for its whole time on screen, then the next. Hidden meanwhile: again later. */
function showWaiting(): void {
  clearTimeout(waitingTimer);
  const next = waiting[0];
  if (!next) {
    document.removeEventListener("visibilitychange", showWaiting);
    return;
  }
  if (document.visibilityState === "hidden") return;
  showCopyToast(next.text, next.ms, next.opts);
  waitingTimer = setTimeout(() => {
    waiting.shift();
    showWaiting();
  }, next.ms);
}

/** Every result of a save or a share is told here: at once, unless the page is hidden or others still wait. */
function announce(text: string, opts: CopyToastOptions = {}, ms = NOTICE_MS): void {
  const notice: Notice = { text, ms, opts: { top: true, ...opts } };
  if (!waiting.length) {
    if (document.visibilityState !== "hidden") return showCopyToast(notice.text, notice.ms, notice.opts);
    document.addEventListener("visibilitychange", showWaiting);
  }
  waiting.push(notice);
}

function announceFailure(text: string): void {
  announce(text, { tone: "error" }, FAIL_NOTICE_MS);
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
      announce(t(key, { name: result.filename }), { name: result.filename });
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
    if (result.status === "shared") announce(t("fullscreen.shared"));
    else if (result.status === "share-sheet-opened") {
      // The one notice that never waits: told after the sheet is closed, it would not be true.
      if (!waiting.length && document.visibilityState !== "hidden") announce(t("fullscreen.shareSheetOpened"));
    } else if (result.status === "copied-image") announce(t("fullscreen.imageCopied"));
    else if (result.status === "update-app") announceUpdateApp();
    else if (result.status === "error") announceFailure(shareFailureText(result.reason));
  });
}
