import type { Locale } from "./i18n";

export type DiffLineKind = "add" | "del" | "hunk" | "plain";

/** Classifies unified-diff rows without interpreting or transforming their text. */
export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "plain";
}

/** Formats an absolute expiry timestamp for the visible countdown badge. */
export function formatCountdown(expiresAt: number, locale: Locale, now = Date.now()): string {
  const remaining = expiresAt - now;
  if (remaining <= 0) return locale === "ja" ? "待機期限超過" : "Timed out";
  const totalSeconds = Math.ceil(remaining / 1000);
  if (totalSeconds < 60) return locale === "ja" ? `残り ${totalSeconds} 秒` : `${totalSeconds}s left`;
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) {
    const tailHours = hours % 24;
    return locale === "ja" ? `残り ${days}日${tailHours ? ` ${tailHours}時間` : ""}` : `${days}d${tailHours ? ` ${tailHours}h` : ""} left`;
  }
  if (hours > 0) {
    const tailMinutes = minutes % 60;
    return locale === "ja" ? `残り ${hours}時間${tailMinutes ? ` ${tailMinutes}分` : ""}` : `${hours}h${tailMinutes ? ` ${tailMinutes}m` : ""} left`;
  }
  const seconds = totalSeconds % 60;
  const clock = `${minutes}:${String(seconds).padStart(2, "0")}`;
  return locale === "ja" ? `残り ${clock}` : `${clock} left`;
}

export interface NotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const NOTIFICATION_PREF_KEY = "swipedeck.notify";

function defaultStorage(): NotificationStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function getNotificationPreference(storage = defaultStorage()): boolean {
  try {
    return storage?.getItem(NOTIFICATION_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function setNotificationPreference(enabled: boolean, storage = defaultStorage()): void {
  try {
    if (enabled) storage?.setItem(NOTIFICATION_PREF_KEY, "1");
    else storage?.setItem(NOTIFICATION_PREF_KEY, "0");
  } catch {
    /* private mode / storage disabled */
  }
}
