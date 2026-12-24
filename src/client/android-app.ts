// What the page can tell about the SwipeDeck Android app it may be running in (#542).
// Kept apart from settings.ts / main.ts: the version line, the notification switch and the
// save / share buttons all ask the same questions here.
import { ASSET_VERSION } from "./build-meta";
import { t } from "./i18n";
import { hasAndroidBridge } from "./web-push-client";

type Bridge = Record<string, unknown>;

const pageWindow = (): unknown => (typeof window !== "undefined" ? window : undefined);

function bridgeOf(w: unknown, name: "SwipedeckAndroid" | "SwipedeckMedia"): Bridge | null {
  try {
    const bridge = (w as Record<string, unknown> | null | undefined)?.[name];
    return (typeof bridge === "object" && bridge !== null) || typeof bridge === "function" ? (bridge as Bridge) : null;
  } catch {
    return null; // a detached WebView throws on any access
  }
}

/** True inside the Android app, whatever its version. */
export function isAndroidApp(w: unknown = pageWindow()): boolean {
  return !!bridgeOf(w, "SwipedeckAndroid") || !!bridgeOf(w, "SwipedeckMedia");
}

// ---------------------------------------------------------------------------
// Version line (the last row of the settings sheet)
// ---------------------------------------------------------------------------

export type AppVersion =
  | { kind: "browser" }
  | { kind: "exact"; name: string }
  /** v0.5.0 or earlier: no save / share bridge and no version method. */
  | { kind: "legacy" }
  /** The version method exists but did not answer (it is asked again the next time). */
  | { kind: "unknown" };

const VERSION_NAME = /^\d{1,4}(?:\.\d{1,4}){1,3}(?:[-+][0-9A-Za-z.-]{1,24})?$/;

/**
 * The app reports its version from v0.6.1 on. Older ones are told apart by what they offer: the
 * save / share bridge shipped in v0.6.0, the only release that has it without a version method.
 */
export function detectAppVersion(w: unknown = pageWindow()): AppVersion {
  const app = bridgeOf(w, "SwipedeckAndroid");
  if (typeof app?.getAppVersion === "function") {
    try {
      // Called on the bridge itself: a WebView rejects a detached Java method.
      const name = String((app as { getAppVersion: () => unknown }).getAppVersion() ?? "").trim();
      if (VERSION_NAME.test(name)) return { kind: "exact", name };
    } catch {
      /* fall through */
    }
    return { kind: "unknown" };
  }
  if (bridgeOf(w, "SwipedeckMedia")) return { kind: "exact", name: "0.6.0" };
  return app ? { kind: "legacy" } : { kind: "browser" };
}

let known: AppVersion | null = null;

/** Fills the version line. The app is asked only until it answers: each question waits for its main thread. */
export function renderVersionLine(el: HTMLElement): void {
  const app = known ?? detectAppVersion();
  known = app.kind === "unknown" ? null : app;
  const web = ASSET_VERSION;
  const text = app.kind === "exact" ? t("settings.versionApp", { app: app.name, web })
    : app.kind === "browser" ? t("settings.versionWeb", { web })
      : t(app.kind === "legacy" ? "settings.versionAppLegacy" : "settings.versionAppUnknown", { web });
  // One unbroken piece per version, so a narrow sheet breaks after the "·" and nowhere else.
  el.replaceChildren(...text.split(/(?<=·) /).flatMap((part, i) => {
    const piece = document.createElement("span");
    piece.textContent = part;
    return i ? [" ", piece] : [piece];
  }));
}

// ---------------------------------------------------------------------------
// File inputs
// ---------------------------------------------------------------------------

/**
 * The only types the picker in v0.6.0 and earlier knows. One type outside this list and that app opens
 * no picker at all, so the page must not name any other to it. Frozen: those releases never change.
 */
const OLD_APP_ACCEPTS: ReadonlySet<string> = new Set([
  "image/*", "image/png", ".png", "image/jpeg", "image/jpg", ".jpg", ".jpeg", "image/webp", ".webp",
  "image/avif", ".avif", "application/pdf", ".pdf", "text/plain", ".txt", "text/markdown", "text/x-markdown",
  ".md", "application/json", "text/json", ".json",
]);

/** The `accept` to give a file input: the whole list, except in an app too old to take it (#567). */
export function pickerAccept(accept: string, w: unknown = pageWindow()): string {
  // `getAppVersion` arrived with v0.6.1, whose picker skips types it does not know.
  if (!isAndroidApp(w) || typeof bridgeOf(w, "SwipedeckAndroid")?.getAppVersion === "function") return accept;
  return accept.split(",").filter((type) => OLD_APP_ACCEPTS.has(type.trim().toLowerCase())).join(",") || accept;
}

// ---------------------------------------------------------------------------
// Notification switch
// ---------------------------------------------------------------------------

/** A detached WebView throws on any access: still the app. */
function inAndroidApp(w: unknown): boolean {
  try {
    return hasAndroidBridge(w);
  } catch {
    return true;
  }
}

/** The native notification methods PR #13 adds; the switch needs all three. */
const NATIVE_NOTIFY_METHODS = ["getNotificationState", "setNotificationsEnabled", "setLiveMonitorEnabled"] as const;
/** Becomes true together with the code that connects the switch to those methods. */
const NATIVE_NOTIFY_CONNECTED = false;

/**
 * Whether the "arrival notifications" switch really changes anything on this page. A browser: yes.
 * The Android app: only once the page drives the app's own setting, which takes both the three
 * native methods and the code that uses them. Until then the row is left out, not shown dead.
 */
export function notifySwitchWorks(w: unknown = pageWindow(), connected: boolean = NATIVE_NOTIFY_CONNECTED): boolean {
  if (!inAndroidApp(w)) return true;
  const app = bridgeOf(w, "SwipedeckAndroid");
  return connected && NATIVE_NOTIFY_METHODS.every((name) => typeof app?.[name] === "function");
}

/** Becomes true when the app's notifications hold cards back until the chosen number is waiting. */
const APP_BATCHES_NOTIFICATIONS = false;

/**
 * Whether "batch pending cards" changes anything on this page. A browser: yes. The Android app: no,
 * it builds its own notifications from `GET /api/summary`, which ignores the batch settings (unlike
 * the title preview and the muted agents), and a WebView has no page notifications to hold back.
 */
export function notifyBatchWorks(w: unknown = pageWindow(), supported: boolean = APP_BATCHES_NOTIFICATIONS): boolean {
  return supported || !inAndroidApp(w);
}
