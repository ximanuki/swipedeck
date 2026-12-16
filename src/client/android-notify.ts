// Notification settings inside the Android app (#411). The native app owns the setting and posts the
// OS notifications itself; this page only shows and flips it through `window.SwipedeckAndroid`, and
// never touches the Notification / Push APIs while that bridge exists.

export interface AndroidNotifyBridge {
  getNotificationState(): string;
  setNotificationsEnabled(enabled: boolean): void;
  setLiveMonitorEnabled(enabled: boolean): void;
}

export interface AndroidNotifyState {
  enabled: boolean;
  permission: "granted" | "denied" | "default";
  live: boolean;
}

type Host = {
  SwipedeckAndroid?: Partial<AndroidNotifyBridge> | null;
  __swipedeckAndroidNotifyState?: (raw: string) => void;
};

/** The bridge of an app version that knows about notification settings, else null (browser, older APK). */
export function getAndroidNotifyBridge(host: unknown = globalThis): AndroidNotifyBridge | null {
  const bridge = (host as Host | null)?.SwipedeckAndroid;
  if (
    !bridge ||
    typeof bridge.getNotificationState !== "function" ||
    typeof bridge.setNotificationsEnabled !== "function" ||
    typeof bridge.setLiveMonitorEnabled !== "function"
  ) return null;
  return bridge as AndroidNotifyBridge;
}

export function parseAndroidNotifyState(raw: unknown): AndroidNotifyState | null {
  if (typeof raw !== "string" || !raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { enabled, permission, live } = parsed as Record<string, unknown>;
  if (typeof enabled !== "boolean" || typeof live !== "boolean") return null;
  if (permission !== "granted" && permission !== "denied" && permission !== "default") return null;
  return { enabled, permission, live };
}

export interface AndroidNotifySwitch {
  state(): AndroidNotifyState;
  /** Re-reads the native state (the native setup screen has the same toggles). */
  refresh(): void;
  toggle(): void;
  toggleLive(): void;
}

/**
 * Binds the settings switches to the native app. The native side answers asynchronously (Android may
 * show its permission dialog first) through `window.__swipedeckAndroidNotifyState(json)`.
 */
export function createAndroidNotifySwitch(
  bridge: AndroidNotifyBridge,
  hooks: { onChange(): void; onDenied(): void },
  host: unknown = globalThis,
): AndroidNotifySwitch {
  let current: AndroidNotifyState = { enabled: false, permission: "default", live: false };
  let awaitingEnable = false;

  const accept = (raw: unknown): boolean => {
    const next = parseAndroidNotifyState(raw);
    if (!next) return false;
    current = next;
    if (awaitingEnable && next.enabled) awaitingEnable = false;
    else if (awaitingEnable && next.permission === "denied") {
      awaitingEnable = false;
      hooks.onDenied();
    }
    return true;
  };

  const refresh = () => {
    try {
      accept(bridge.getNotificationState());
    } catch {
      /* keep the last known state */
    }
  };

  (host as Host).__swipedeckAndroidNotifyState = (raw) => {
    if (accept(raw)) hooks.onChange();
  };
  refresh();

  return {
    state: () => current,
    refresh,
    toggle() {
      refresh();
      const next = !current.enabled;
      awaitingEnable = next;
      bridge.setNotificationsEnabled(next);
    },
    toggleLive() {
      refresh();
      if (!current.enabled) return;
      bridge.setLiveMonitorEnabled(!current.live);
    },
  };
}
