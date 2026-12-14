// Pure rail preferences & external-agent ordering logic shared by Bun server and browser client.
// No Node or DOM imports so both sides execute the exact same merge and visibility rules.

import { isValidBotName } from "./bot-name";
import type { BotStatus } from "./types";

export const RAIL_PREFS_VERSION = 1 as const;
export const RAIL_PREFS_MAX_ITEMS = 200;
/** Hard cap on serialized rail-prefs.json and PUT /api/rail-prefs payloads. */
export const RAIL_PREFS_MAX_BYTES = 32 * 1024;

export interface RailPrefs {
  v: 1;
  /** User-preferred display order of bots/agents (display names, matched case-insensitively). */
  order: string[];
  /** Bots/agents hidden when they have 0 pending cards (safety rule: temporarily shown while pending > 0). */
  hidden: string[];
  /** Epoch ms of the last server save (0 for default/unsaved). */
  updatedAt: number;
}

export interface RailPrefsResponse {
  ok: true;
  prefs: RailPrefs;
}

export interface ExternalAgentSighting {
  agent: string;
  at: number;
}

export interface RailDisplayEntry {
  bot: BotStatus;
  /** Unsnoozed pending card count for this bot/agent. */
  count: number;
  origin: "orca" | "external";
  /** True when the user toggled this bot OFF in Settings. */
  hidden: boolean;
  /** True when hidden by preference, but temporarily re-shown in the rail because count > 0. */
  temporarilyVisible: boolean;
  /** True when this bot should be rendered in the top rail (#ledbar). */
  visibleInRail: boolean;
  /** True for a known external agent with no pending asks, no active chat channel, and no active work. */
  offline: boolean;
}

/** Case-insensitive, trimmed lookup key for deduplication and matching. */
export function normalizeAgentKey(name: string): string {
  return name.trim().toLowerCase();
}

export function defaultRailPrefs(): RailPrefs {
  return { v: RAIL_PREFS_VERSION, order: [], hidden: [], updatedAt: 0 };
}

export function cloneRailPrefs(prefs: RailPrefs): RailPrefs {
  return {
    v: RAIL_PREFS_VERSION,
    order: prefs.order.slice(),
    hidden: prefs.hidden.slice(),
    updatedAt: prefs.updatedAt,
  };
}

export function isExternalBot(bot: Pick<BotStatus, "id" | "origin">): boolean {
  if (bot.origin === "external") return true;
  if (bot.origin === "orca") return false;
  return bot.id.startsWith("inbox:") || bot.id === "codex-desk";
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function dedupeNames(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeAgentKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Strict validation for PUT /api/rail-prefs payloads.
 * - Requires a plain JSON object with array fields `order` and `hidden`.
 * - Rejects non-strings, invalid bot names, oversized arrays, and invalid schema versions.
 * - Safely ignores/strips unknown keys (never spreads raw input).
 */
export function validateRailPrefsInput(raw: unknown): { ok: true; order: string[]; hidden: string[] } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "rail prefs must be a JSON object" };
  if ("v" in raw && raw.v !== undefined && raw.v !== RAIL_PREFS_VERSION) {
    return { ok: false, error: `unsupported rail prefs version (expected ${RAIL_PREFS_VERSION})` };
  }
  if (!Array.isArray(raw.order)) return { ok: false, error: "order must be an array of bot names" };
  if (!Array.isArray(raw.hidden)) return { ok: false, error: "hidden must be an array of bot names" };
  if (raw.order.length > RAIL_PREFS_MAX_ITEMS) return { ok: false, error: `order must contain at most ${RAIL_PREFS_MAX_ITEMS} items` };
  if (raw.hidden.length > RAIL_PREFS_MAX_ITEMS) return { ok: false, error: `hidden must contain at most ${RAIL_PREFS_MAX_ITEMS} items` };

  const cleanList = (arr: unknown[], field: string): { ok: true; list: string[] } | { ok: false; error: string } => {
    const out: string[] = [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v !== "string") return { ok: false, error: `${field}[${i}] must be a string` };
      const trimmed = v.trim();
      if (!isValidBotName(trimmed)) return { ok: false, error: `${field}[${i}] is not a valid bot name` };
      out.push(trimmed);
    }
    return { ok: true, list: dedupeNames(out) };
  };

  const order = cleanList(raw.order, "order");
  if (!order.ok) return order;
  const hidden = cleanList(raw.hidden, "hidden");
  if (!hidden.ok) return hidden;
  return { ok: true, order: order.list, hidden: hidden.list };
}

/**
 * Defensive sanitizer for reading rail-prefs.json from disk or server responses.
 * Unknown keys are stripped; invalid items inside arrays are safely skipped.
 */
export function sanitizeRailPrefs(raw: unknown): { ok: true; prefs: RailPrefs } | { ok: false; reason: string } {
  if (!isPlainObject(raw)) return { ok: false, reason: "not a JSON object" };
  if ("v" in raw && raw.v !== undefined && raw.v !== RAIL_PREFS_VERSION) {
    return { ok: false, reason: "unsupported schema version" };
  }
  if ("order" in raw && raw.order !== undefined && !Array.isArray(raw.order)) {
    return { ok: false, reason: "order is not an array" };
  }
  if ("hidden" in raw && raw.hidden !== undefined && !Array.isArray(raw.hidden)) {
    return { ok: false, reason: "hidden is not an array" };
  }
  const cleanSafe = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    const valid: string[] = [];
    for (const item of arr) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!isValidBotName(trimmed)) continue;
      valid.push(trimmed);
      if (valid.length >= RAIL_PREFS_MAX_ITEMS) break;
    }
    return dedupeNames(valid);
  };
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : 0;
  return {
    ok: true,
    prefs: {
      v: RAIL_PREFS_VERSION,
      order: cleanSafe(raw.order),
      hidden: cleanSafe(raw.hidden),
      updatedAt,
    },
  };
}

/**
 * Builds the default rail bot list:
 * 1. Orca bots in their original order (`origin: "orca"`).
 * 2. Known external agents (from history / inbox / active external channels) appended at the tail
 *    in ascending order of first contact (`firstSeenAt` ascending), deduplicated case-insensitively
 *    with whitespace trim and avoiding any collision with Orca bot names.
 */
export function collectRailBots(opts: {
  baseBots: readonly BotStatus[];
  sightings: readonly ExternalAgentSighting[];
}): BotStatus[] {
  const orcaBots: BotStatus[] = [];
  const orcaKeys = new Set<string>();
  const activeExternalByKey = new Map<string, { bot: BotStatus; seq: number }>();

  let seqCounter = 0;
  for (const bot of opts.baseBots) {
    const trimmed = bot.name.trim();
    if (!trimmed) continue;
    const key = normalizeAgentKey(trimmed);
    if (!isExternalBot(bot)) {
      if (orcaKeys.has(key)) continue;
      orcaKeys.add(key);
      orcaBots.push({ ...bot, origin: "orca", offline: false });
    } else if (!activeExternalByKey.has(key)) {
      activeExternalByKey.set(key, { bot: { ...bot, name: trimmed }, seq: seqCounter++ });
    }
  }

  interface ExternalRec {
    key: string;
    name: string;
    firstSeenAt: number;
    seq: number;
    activeBot?: BotStatus;
  }

  const externalMap = new Map<string, ExternalRec>();

  // 1. Fold historical & inbox sightings to compute earliest contact timestamp per external agent.
  for (const s of opts.sightings) {
    if (typeof s.agent !== "string") continue;
    const trimmed = s.agent.trim();
    if (!isValidBotName(trimmed)) continue;
    const key = normalizeAgentKey(trimmed);
    if (orcaKeys.has(key)) continue;
    const ts = typeof s.at === "number" && Number.isFinite(s.at) ? s.at : Number.POSITIVE_INFINITY;
    const existing = externalMap.get(key);
    if (!existing) {
      externalMap.set(key, { key, name: trimmed, firstSeenAt: ts, seq: seqCounter++ });
    } else if (ts < existing.firstSeenAt) {
      existing.firstSeenAt = ts;
      existing.name = trimmed;
    }
  }

  // 2. Attach currently active / waiting external bots (pending asks, live inbox chat channels, codex desk).
  for (const [key, { bot, seq }] of activeExternalByKey) {
    if (orcaKeys.has(key)) continue;
    const existing = externalMap.get(key);
    if (!existing) {
      externalMap.set(key, {
        key,
        name: bot.name,
        firstSeenAt: typeof bot.firstSeenAt === "number" && Number.isFinite(bot.firstSeenAt) ? bot.firstSeenAt : Number.POSITIVE_INFINITY,
        seq,
        activeBot: bot,
      });
    } else {
      // Active bot's exact casing wins so pending card `botName` matches the rail button cleanly.
      existing.name = bot.name;
      existing.activeBot = bot;
      if (typeof bot.firstSeenAt === "number" && Number.isFinite(bot.firstSeenAt) && bot.firstSeenAt < existing.firstSeenAt) {
        existing.firstSeenAt = bot.firstSeenAt;
      }
    }
  }

  // 3. Sort external agents by earliest contact ascending (tie-broken by first seen order).
  const sortedExternal = [...externalMap.values()].sort((a, b) => {
    if (a.firstSeenAt !== b.firstSeenAt) return a.firstSeenAt - b.firstSeenAt;
    return a.seq - b.seq;
  });

  const externalBots: BotStatus[] = sortedExternal.map((rec) => {
    const firstSeenAt = Number.isFinite(rec.firstSeenAt) ? rec.firstSeenAt : undefined;
    if (rec.activeBot) {
      const b = rec.activeBot;
      const offline = b.needsYou <= 0 && b.chats <= 0 && b.inProgress <= 0;
      return {
        ...b,
        origin: "external",
        ...(firstSeenAt !== undefined ? { firstSeenAt } : {}),
        offline,
      };
    }
    return {
      id: `inbox:${rec.name}`,
      name: rec.name,
      paused: false,
      chats: 0,
      needsYou: 0,
      inProgress: 0,
      led: "idle",
      origin: "external",
      ...(firstSeenAt !== undefined ? { firstSeenAt } : {}),
      offline: true,
    };
  });

  return [...orcaBots, ...externalBots];
}

/**
 * Merges user-saved order with the current bot list:
 * saved order -> newly-appeared Orca bots (default order) -> newly-appeared external agents (first-contact order).
 */
export function mergeRailOrder(bots: readonly BotStatus[], prefs: Pick<RailPrefs, "order">): BotStatus[] {
  const byKey = new Map<string, BotStatus>();
  const orcaDefault: BotStatus[] = [];
  const externalDefault: BotStatus[] = [];

  for (const bot of bots) {
    const key = normalizeAgentKey(bot.name);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, bot);
    if (isExternalBot(bot)) externalDefault.push(bot);
    else orcaDefault.push(bot);
  }

  const placed = new Set<string>();
  const out: BotStatus[] = [];

  for (const savedName of prefs.order) {
    const key = normalizeAgentKey(savedName);
    if (!key || placed.has(key)) continue;
    const hit = byKey.get(key);
    if (!hit) continue;
    placed.add(key);
    out.push(hit);
  }

  for (const bot of orcaDefault) {
    const key = normalizeAgentKey(bot.name);
    if (placed.has(key)) continue;
    placed.add(key);
    out.push(bot);
  }

  for (const bot of externalDefault) {
    const key = normalizeAgentKey(bot.name);
    if (placed.has(key)) continue;
    placed.add(key);
    out.push(bot);
  }

  return out;
}

/**
 * Computes full Settings entries and visible top-rail entries.
 * Safety rule: a hidden bot (`hidden: true`) with `count > 0` pending cards is automatically
 * temporarily re-shown in the rail (`temporarilyVisible: true`, `visibleInRail: true`), and
 * returns to hidden as soon as `count === 0`.
 */
export function resolveRailEntries(
  bots: readonly BotStatus[],
  countsByBot: Readonly<Record<string, number>>,
  prefs: Pick<RailPrefs, "order" | "hidden">,
  filterBot: string | null = null,
): { all: RailDisplayEntry[]; visible: RailDisplayEntry[] } {
  const ordered = mergeRailOrder(bots, prefs);
  const hiddenKeys = new Set(prefs.hidden.map(normalizeAgentKey));
  const filterKey = filterBot ? normalizeAgentKey(filterBot) : null;
  const normalizedCounts = new Map<string, number>();
  for (const [rawName, n] of Object.entries(countsByBot)) {
    const k = normalizeAgentKey(rawName);
    if (!k || !Number.isFinite(n) || n <= 0) continue;
    normalizedCounts.set(k, (normalizedCounts.get(k) ?? 0) + n);
  }

  const all: RailDisplayEntry[] = ordered.map((bot) => {
    const key = normalizeAgentKey(bot.name);
    const count = normalizedCounts.get(key) ?? 0;
    const origin: "orca" | "external" = isExternalBot(bot) ? "external" : "orca";
    const hidden = hiddenKeys.has(key);
    const temporarilyVisible = hidden && count > 0;
    const isFiltered = filterKey !== null && key === filterKey;
    const visibleInRail = !hidden || count > 0 || isFiltered;
    const offline = origin === "external" && count === 0 && (bot.offline === true || (bot.needsYou <= 0 && bot.chats <= 0 && bot.inProgress <= 0));
    return {
      bot,
      count,
      origin,
      hidden,
      temporarilyVisible,
      visibleInRail,
      offline,
    };
  });

  return {
    all,
    visible: all.filter((e) => e.visibleInRail),
  };
}

/** Moves `targetName` up (-1) or down (+1) in `currentNames`, returning a new array. */
export function moveRailAgent(currentNames: readonly string[], targetName: string, delta: -1 | 1): string[] {
  const list = dedupeNames(currentNames);
  const key = normalizeAgentKey(targetName);
  const idx = list.findIndex((n) => normalizeAgentKey(n) === key);
  if (idx < 0) return list;
  return reorderRailAgent(list, idx, idx + delta);
}

/** Reorders an item from `fromIndex` to `toIndex` inside `currentNames`, returning a new array. */
export function reorderRailAgent(currentNames: readonly string[], fromIndex: number, toIndex: number): string[] {
  const list = dedupeNames(currentNames);
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return list;
  if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length || fromIndex === toIndex) {
    return list;
  }
  const copy = list.slice();
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved!);
  return copy;
}

/** Toggles `targetName` in/out of the `hidden` list, returning a new array. */
export function toggleRailAgentHidden(currentHidden: readonly string[], targetName: string): string[] {
  const trimmed = targetName.trim();
  if (!trimmed) return dedupeNames(currentHidden);
  const key = normalizeAgentKey(trimmed);
  const list = dedupeNames(currentHidden);
  const exists = list.some((n) => normalizeAgentKey(n) === key);
  if (exists) return list.filter((n) => normalizeAgentKey(n) !== key);
  return [...list, trimmed];
}
