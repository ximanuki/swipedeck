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

/**
 * Remaining time as number/unit pairs, always in units and two levels at most, so the number leads:
 * ja "残り" + [1,"時間"],[59,"分"] / [29,"分"],[5,"秒"]; en [1,"h"],[59,"m"] + " left". null once expired.
 */
export function remainingParts(expiresAt: number, locale: Locale, now = Date.now()): { prefix: string; units: Array<[string, string]>; suffix: string } | null {
  const remaining = expiresAt - now;
  if (remaining <= 0) return null;
  const total = Math.ceil(remaining / 1000);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor(total / 3600) % 24;
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const ja = locale === "ja";
  const u = ja ? { d: "日", h: "時間", m: "分", s: "秒" } : { d: "d", h: "h", m: "m", s: "s" };
  const pad = (n: number) => String(n).padStart(2, "0");
  let units: Array<[string, string]>;
  if (days > 0) units = [[String(days), u.d], [String(hours), u.h]];
  else if (total >= 3600) units = [[String(Math.floor(total / 3600)), u.h], [pad(minutes), u.m]];
  else if (total >= 60) units = [[String(Math.floor(total / 60)), u.m], [pad(seconds), u.s]];
  else units = [[String(seconds), u.s]];
  return ja ? { prefix: "残り ", units, suffix: "" } : { prefix: "", units, suffix: " left" };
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
