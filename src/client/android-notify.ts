// Native Android notification settings bridge and foreground seen-state reporter.
// Isolated from settings.ts and main.ts so browser and legacy APK paths stay untouched.

import type { ChatUnreadSummary } from "../shared/chat-unread";
import { getNotificationPreference } from "./feature-utils";
import { t } from "./i18n";

export type AndroidNotifyPermission = "granted" | "denied" | "default";

export interface AndroidNotifyState {
  enabled: boolean;
  live: boolean;
  permission: AndroidNotifyPermission;
  canOpenOsSettings: boolean;
}

export interface AndroidNotifyBridge {
  getNotificationState(): string;
  setNotificationsEnabled(enabled: boolean): void;
  setLiveMonitorEnabled(enabled: boolean): void;
  openOsNotificationSettings?(): void;
  openSettings?(): void;
  reportSeenCards?(json: string): void;
  reportSeenReplies?(json: string): void;
}

type HostWindow = {
  SwipedeckAndroid?: Partial<AndroidNotifyBridge> | null;
  SwipedeckMedia?: unknown;
  __swipedeckAndroidNotifyState?: (raw: string) => void;
};

const pageWindow = (): unknown => (typeof window !== "undefined" ? window : undefined);

function readBridge(host: unknown, key: "SwipedeckAndroid" | "SwipedeckMedia"): Record<string, unknown> | null {
  const value = (host as Record<string, unknown> | null | undefined)?.[key];
  return (typeof value === "object" && value !== null) || typeof value === "function"
    ? (value as Record<string, unknown>)
    : null;
}

/** True inside any Android app WebView, including a detached bridge that throws on property access. */
export function isAndroidAppHost(host: unknown = pageWindow()): boolean {
  try {
    return !!readBridge(host, "SwipedeckAndroid") || !!readBridge(host, "SwipedeckMedia");
  } catch {
    return true;
  }
}

/**
 * Returns the native notification bridge only when all three required methods are present.
 * Returns null in browsers, older APKs lacking any of the three methods, or detached WebViews.
 */
export function getAndroidNotifyBridge(host: unknown = pageWindow()): AndroidNotifyBridge | null {
  try {
    const bridge = readBridge(host, "SwipedeckAndroid");
    if (
      !bridge ||
      typeof bridge.getNotificationState !== "function" ||
      typeof bridge.setNotificationsEnabled !== "function" ||
      typeof bridge.setLiveMonitorEnabled !== "function"
    ) {
      return null;
    }
    return bridge as unknown as AndroidNotifyBridge;
  } catch {
    return null;
  }
}

export function parseAndroidNotifyState(raw: unknown): AndroidNotifyState | null {
  if (typeof raw !== "string" || !raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { enabled, live, permission, canOpenOsSettings } = parsed as Record<string, unknown>;
  if (typeof enabled !== "boolean" || typeof live !== "boolean") return null;
  if (permission !== "granted" && permission !== "denied" && permission !== "default") return null;
  return {
    enabled,
    live: enabled && live,
    permission,
    canOpenOsSettings: typeof canOpenOsSettings === "boolean" ? canOpenOsSettings : true,
  };
}

export interface AndroidNotifySwitchElements {
  notifyBtn: HTMLButtonElement;
  notifyLabel: HTMLElement;
  liveBtn: HTMLButtonElement;
  liveLabel: HTMLElement;
  hintEl: HTMLElement;
  osSettingsBtn: HTMLButtonElement;
  openAppBtn: HTMLButtonElement;
  forgetBtn: HTMLButtonElement;
  testBtn: HTMLButtonElement;
}

export interface AndroidNotifySwitch {
  state(): AndroidNotifyState;
  refresh(): void;
  toggle(): boolean;
  toggleLive(): boolean;
  openOsSettings(): boolean;
  sync(els: AndroidNotifySwitchElements): void;
}

/**
 * Binds the settings sheet notification and live-monitor switches to the Android native bridge.
 * Native updates arrive asynchronously through `window.__swipedeckAndroidNotifyState(json)`.
 */
export function createAndroidNotifySwitch(
  bridge: AndroidNotifyBridge,
  hooks: { onChange(): void; onDenied?(): void },
  host: unknown = pageWindow(),
): AndroidNotifySwitch {
  let current: AndroidNotifyState = {
    enabled: false,
    live: false,
    permission: "default",
    canOpenOsSettings: typeof bridge.openOsNotificationSettings === "function",
  };
  let awaitingEnable = false;

  const accept = (raw: unknown): boolean => {
    const next = parseAndroidNotifyState(raw);
    if (!next) return false;
    current = next;
    if (awaitingEnable && next.enabled) {
      awaitingEnable = false;
    } else if (awaitingEnable && next.permission === "denied") {
      awaitingEnable = false;
      hooks.onDenied?.();
    }
    return true;
  };

  const refresh = (): void => {
    try {
      // Member call is required: Android WebView rejects detached Java bridge methods.
      accept(bridge.getNotificationState());
    } catch {
      /* Retain last known state on transient bridge failure. */
    }
  };

  if (host && typeof host === "object") {
    (host as HostWindow).__swipedeckAndroidNotifyState = (raw: string) => {
      if (accept(raw)) hooks.onChange();
    };
  }
  refresh();

  return {
    state: () => ({ ...current }),
    refresh,
    toggle(): boolean {
      refresh();
      const next = !current.enabled;
      awaitingEnable = next;
      try {
        bridge.setNotificationsEnabled(next);
        return true;
      } catch {
        awaitingEnable = false;
        return false;
      }
    },
    toggleLive(): boolean {
      refresh();
      if (!current.enabled) return false;
      try {
        bridge.setLiveMonitorEnabled(!current.live);
        return true;
      } catch {
        return false;
      }
    },
    openOsSettings(): boolean {
      try {
        if (typeof bridge.openOsNotificationSettings === "function") {
          bridge.openOsNotificationSettings();
          return true;
        }
        if (typeof bridge.openSettings === "function") {
          bridge.openSettings();
          return true;
        }
      } catch {
        /* ignore */
      }
      return false;
    },
    sync(els: AndroidNotifySwitchElements): void {
      const denied = current.permission === "denied";
      const on = current.enabled;
      const liveOn = on && current.live;

      els.notifyBtn.hidden = false;
      els.notifyBtn.disabled = false;
      els.notifyBtn.setAttribute("aria-disabled", "false");
      els.notifyBtn.removeAttribute("aria-busy");
      els.notifyBtn.setAttribute("aria-checked", String(on));
      els.notifyBtn.dataset.pushState = denied ? "androidDenied" : on ? "androidOn" : "androidOff";
      els.notifyLabel.textContent = on ? "ON" : "OFF";

      els.liveBtn.hidden = false;
      els.liveBtn.disabled = !on;
      els.liveBtn.setAttribute("aria-disabled", String(!on));
      els.liveBtn.setAttribute("aria-checked", String(liveOn));
      els.liveLabel.textContent = liveOn ? "ON" : "OFF";

      els.openAppBtn.hidden = true;
      els.forgetBtn.hidden = true;
      els.testBtn.hidden = true;

      if (denied) {
        els.hintEl.hidden = false;
        els.hintEl.textContent = t("androidNotify.deniedHint");
        const canOpen = current.canOpenOsSettings &&
          (typeof bridge.openOsNotificationSettings === "function" || typeof bridge.openSettings === "function");
        els.osSettingsBtn.hidden = !canOpen;
      } else {
        els.hintEl.hidden = true;
        els.hintEl.textContent = "";
        els.osSettingsBtn.hidden = true;
      }
    },
  };
}

export interface AndroidSeenReporter {
  cards(cards: readonly { id: string }[], complete: boolean): void;
  replies(summary: ChatUnreadSummary): void;
}

/**
 * Reports cards and unread replies already rendered in the foreground deck to the Android app
 * so leaving the app does not re-notify what the user just viewed. No-op in browsers or older APKs.
 */
export function createAndroidSeenReporter(host: unknown = pageWindow()): AndroidSeenReporter {
  const send = (method: "reportSeenCards" | "reportSeenReplies", buildPayload: () => unknown): void => {
    try {
      const bridge = readBridge(host, "SwipedeckAndroid");
      if (!bridge || typeof bridge[method] !== "function") return;
      (bridge as unknown as Record<string, (json: string) => void>)[method]!(JSON.stringify(buildPayload()));
    } catch {
      /* Failing to report seen state only risks a benign duplicate check, never data loss. */
    }
  };

  return {
    cards(cards, complete) {
      send("reportSeenCards", () => ({
        ids: cards.map((card) => card.id),
        complete: complete === true,
      }));
    },
    replies(summary) {
      send("reportSeenReplies", () => {
        const channels: Record<string, { at: number; seq?: number }> = {};
        for (const [key, entry] of Object.entries(summary.byChannel)) {
          if (!entry || entry.unreadCount <= 0) continue;
          const seq = summary.latestSeqByChannel?.[key];
          channels[key] = {
            at: entry.latestAt,
            ...(typeof seq === "number" ? { seq } : {}),
          };
        }
        return {
          ...(typeof summary.serverSeq === "number" ? { serverSeq: summary.serverSeq } : {}),
          channels,
        };
      });
    },
  };
}

/**
 * Whether the web page itself may post OS notifications via ServiceWorkerRegistration.showNotification.
 * Always false inside the Android app WebView (both old and new APKs) because Android owns native alerts.
 */
export function pageNotificationsEnabled(host: unknown = pageWindow()): boolean {
  if (isAndroidAppHost(host)) return false;
  return getNotificationPreference();
}
