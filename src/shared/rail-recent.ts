// Bot rail order by newest message (pure, zero DOM / server deps).
// Bots with a message come first, newest first. Bots without one keep the order they already had
// (the saved Settings order), below them. Read or unread does not matter.

import { normalizeAgentKey } from "./rail-prefs";

/** After the finger lifts, the mouse stops moving over the rail or the rail stops scrolling, the order waits this long. */
export const RAIL_SETTLE_MS = 1200;
/** How long a bot slides to its new place. */
export const RAIL_MOVE_MS = 240;
/** A tap that starts this soon after the order moved is read against what was drawn before. */
export const RAIL_LATE_TAP_MS = 500;
/**
 * ...but only when that earlier order had been on screen at least this long: nobody aims at an
 * order that flashed by (the first draw before the newest-message times arrive, for example).
 */
export const RAIL_SEEN_MS = 400;

/** Newest message time per normalized agent key (names that differ only in case or spaces merge). */
export function lastAtByKey(lastAtByAgent: Readonly<Record<string, number>> | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!lastAtByAgent) return out;
  for (const [agent, at] of Object.entries(lastAtByAgent)) {
    const key = normalizeAgentKey(agent);
    if (!key || typeof at !== "number" || !Number.isFinite(at) || at <= 0) continue;
    if (at > (out.get(key) ?? 0)) out.set(key, at);
  }
  return out;
}

/**
 * Orders `items` newest message first. Ties, and every item without a message, keep their incoming
 * order, so the saved Settings order still decides among them.
 */
export function orderByNewestMessage<T>(
  items: readonly T[],
  nameOf: (item: T) => string,
  lastAtByAgent: Readonly<Record<string, number>> | null | undefined,
): T[] {
  const newest = lastAtByKey(lastAtByAgent);
  if (newest.size === 0) return items.slice();
  return items
    .map((item, index) => ({ item, index, at: newest.get(normalizeAgentKey(nameOf(item))) ?? 0 }))
    .sort((a, b) => (a.at !== b.at ? b.at - a.at : a.index - b.index))
    .map((x) => x.item);
}

/**
 * Keeps the order the owner is looking at while the rail is being touched or has just been touched:
 * names already shown stay where they were, and names that are new to the rail join at the end in
 * `desired` order. Names no longer present drop out.
 */
export function keepShownOrder<T>(desired: readonly T[], nameOf: (item: T) => string, shown: readonly string[]): T[] {
  const byKey = new Map<string, T>();
  for (const item of desired) {
    const key = normalizeAgentKey(nameOf(item));
    if (key && !byKey.has(key)) byKey.set(key, item);
  }
  const out: T[] = [];
  const placed = new Set<string>();
  for (const name of shown) {
    const key = normalizeAgentKey(name);
    const hit = byKey.get(key);
    if (!hit || placed.has(key)) continue;
    placed.add(key);
    out.push(hit);
  }
  for (const item of desired) {
    const key = normalizeAgentKey(nameOf(item));
    if (placed.has(key)) continue;
    placed.add(key);
    out.push(item);
  }
  return out;
}

/** True when two name lists are in the same order (case and outer spaces ignored). */
export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (normalizeAgentKey(a[i]!) !== normalizeAgentKey(b[i]!)) return false;
  }
  return true;
}
