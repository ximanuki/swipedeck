// Pure rail preferences, agent display/avatar overrides, and ordering logic shared by Bun server and browser client.
// No Node or DOM imports so both sides execute the exact same merge, validation, and visibility rules.

import { isValidBotName } from "./bot-name";
import type { BotStatus } from "./types";

export const RAIL_PREFS_VERSION = 1 as const;
export const RAIL_PREFS_MAX_ITEMS = 200;
export const RAIL_DISPLAY_NAME_MAX = 40;
/** Hard cap on serialized rail-prefs.json and PUT /api/rail-prefs payloads. */
export const RAIL_PREFS_MAX_BYTES = 64 * 1024;
/** Hard cap on uploaded custom agent avatar image bytes (2 MiB). */
export const RAIL_AVATAR_MAX_BYTES = 2 * 1024 * 1024;
/** Strict opaque filename allowlist for persisted custom agent avatars. */
export const RAIL_AVATAR_ID_RE = /^[a-f0-9]{24}\.(png|jpg|webp)$/;

export interface RailAgentOverride {
  /** Custom display name shown across UI surfaces (never alters internal routing key). */
  displayName?: string;
  /** Opaque custom avatar id stored under `<dataDir>/rail-avatars/<avatarId>`. */
  avatarId?: string;
  /** ISO-8601 timestamp of last avatar update (optional metadata). */
  avatarUpdatedAt?: string;
}

export interface RailPrefs {
  v: 1;
  /** User-preferred display order of bots/agents (display names, matched case-insensitively). */
  order: string[];
  /** Bots/agents hidden when they have 0 pending cards (safety rule: temporarily shown while pending > 0). */
  hidden: string[];
  /** Bots/agents pinned to the left shelf of the rail (next to ALL), in pin order. */
  pinned: string[];
  /** When true, hides bot names on the top rail so avatars/initials and counts fit compactly. */
  iconOnly?: boolean;
  /** Optional display-only per-agent overrides keyed by `normalizeAgentKey(agent)`. */
  overrides?: Record<string, RailAgentOverride>;
  /** Epoch ms of the last server save (0 for default/unsaved). */
  updatedAt: number;
}

export interface RailPrefsResponse {
  ok: true;
  prefs: RailPrefs;
}

export interface RailAvatarUploadResponse {
  ok: true;
  avatarId: string;
  avatarUrl: string;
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
  /** True when the user pinned this bot to the left shelf of the rail. */
  pinned: boolean;
  /** True when hidden by preference, but temporarily re-shown in the rail because count > 0. */
  temporarilyVisible: boolean;
  /** True when this bot should be rendered in the top rail (#ledbar). */
  visibleInRail: boolean;
  /** True for a known inbox/MCP agent with no pending asks, no active chat channel, and no active work. */
  offline: boolean;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Case-insensitive, trimmed lookup key for deduplication and matching. */
export function normalizeAgentKey(name: string): string {
  return name.trim().toLowerCase();
}

export function isValidRailAvatarId(value: unknown): value is string {
  return typeof value === "string" && RAIL_AVATAR_ID_RE.test(value);
}

/** Strips control characters, collapses whitespace runs, trims, and caps at RAIL_DISPLAY_NAME_MAX code points. */
export function sanitizeDisplayName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const chars = [...cleaned];
  if (chars.length <= RAIL_DISPLAY_NAME_MAX) return cleaned;
  return chars.slice(0, RAIL_DISPLAY_NAME_MAX).join("").trim();
}

/** Returns custom display name if configured for `agentName`, else the original `agentName`. */
export function resolveDisplayName(
  agentName: string,
  overrides?: Readonly<Record<string, RailAgentOverride>>,
): string {
  if (!overrides) return agentName;
  const key = normalizeAgentKey(agentName);
  if (!key || FORBIDDEN_KEYS.has(key)) return agentName;
  const hit = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
  return hit?.displayName ? hit.displayName : agentName;
}

/** Returns same-origin `/api/rail-avatar/<id>` URL if a valid custom avatar is configured, else null. */
export function resolveCustomAvatarUrl(
  agentName: string,
  overrides?: Readonly<Record<string, RailAgentOverride>>,
): string | null {
  if (!overrides) return null;
  const key = normalizeAgentKey(agentName);
  if (!key || FORBIDDEN_KEYS.has(key)) return null;
  const hit = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
  return hit?.avatarId && isValidRailAvatarId(hit.avatarId) ? `/api/rail-avatar/${hit.avatarId}` : null;
}

export function defaultRailPrefs(): RailPrefs {
  return { v: RAIL_PREFS_VERSION, order: [], hidden: [], pinned: [], iconOnly: false, updatedAt: 0 };
}

export function cloneOverrides(
  overrides?: Readonly<Record<string, RailAgentOverride>>,
): Record<string, RailAgentOverride> | undefined {
  if (!overrides) return undefined;
  const out: Record<string, RailAgentOverride> = {};
  let count = 0;
  for (const [k, v] of Object.entries(overrides)) {
    if (!k || FORBIDDEN_KEYS.has(k) || !v) continue;
    const entry: RailAgentOverride = {};
    if (v.displayName) entry.displayName = v.displayName;
    if (v.avatarId && isValidRailAvatarId(v.avatarId)) {
      entry.avatarId = v.avatarId;
      if (v.avatarUpdatedAt) entry.avatarUpdatedAt = v.avatarUpdatedAt;
    }
    if (entry.displayName || entry.avatarId) {
      out[k] = entry;
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

export function cloneRailPrefs(prefs: RailPrefs): RailPrefs {
  const overrides = cloneOverrides(prefs.overrides);
  return {
    v: RAIL_PREFS_VERSION,
    order: prefs.order.slice(),
    hidden: prefs.hidden.slice(),
    pinned: (prefs.pinned ?? []).slice(),
    iconOnly: prefs.iconOnly === true,
    ...(overrides ? { overrides } : {}),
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
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeAgentKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export interface ValidatedOverridePatch {
  displayName?: string | null;
  avatarId?: string | null;
  avatarUpdatedAt?: string | null;
}

export interface ValidatedRailPrefsInput {
  order: string[];
  hidden: string[];
  /** Undefined means keep existing pinned list (backward-compatible with clients omitting `pinned`). */
  pinned?: string[];
  /** Undefined means keep existing iconOnly flag (backward-compatible with clients omitting `iconOnly`). */
  iconOnly?: boolean;
  /** Undefined means keep existing overrides; Record means replace/patch normalized keys. */
  overrides?: Record<string, ValidatedOverridePatch | null>;
}

/**
 * Strict validation for PUT /api/rail-prefs payloads.
 * - Requires a plain JSON object with array fields `order` and `hidden`.
 * - Optional `pinned` array strips blank entries, deduplicates case-insensitively, and enforces max count.
 * - Optional `iconOnly` boolean hides bot names on the top rail when true.
 * - Optional `overrides` map validates per-agent `displayName` (<= 40 chars, control chars stripped)
 *   and `avatarId` (strict hex+ext allowlist or null to clear).
 * - Safely ignores/strips unknown keys (never spreads raw input).
 */
export function validateRailPrefsInput(
  raw: unknown,
): { ok: true; value: ValidatedRailPrefsInput; order: string[]; hidden: string[]; pinned?: string[]; iconOnly?: boolean } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "rail prefs must be a JSON object" };
  if ("v" in raw && raw.v !== undefined && raw.v !== RAIL_PREFS_VERSION) {
    return { ok: false, error: `unsupported rail prefs version (expected ${RAIL_PREFS_VERSION})` };
  }
  if (!Array.isArray(raw.order)) return { ok: false, error: "order must be an array of bot names" };
  if (!Array.isArray(raw.hidden)) return { ok: false, error: "hidden must be an array of bot names" };
  if (raw.order.length > RAIL_PREFS_MAX_ITEMS) return { ok: false, error: `order must contain at most ${RAIL_PREFS_MAX_ITEMS} items` };
  if (raw.hidden.length > RAIL_PREFS_MAX_ITEMS) return { ok: false, error: `hidden must contain at most ${RAIL_PREFS_MAX_ITEMS} items` };

  const cleanList = (
    arr: unknown[],
    field: string,
    skipBlank = false,
  ): { ok: true; list: string[] } | { ok: false; error: string } => {
    const out: string[] = [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (typeof v !== "string") return { ok: false, error: `${field}[${i}] must be a string` };
      const trimmed = v.trim();
      if (!trimmed && skipBlank) continue;
      if (!isValidBotName(trimmed)) return { ok: false, error: `${field}[${i}] is not a valid bot name` };
      out.push(trimmed);
    }
    return { ok: true, list: dedupeNames(out) };
  };

  const order = cleanList(raw.order, "order");
  if (!order.ok) return order;
  const hidden = cleanList(raw.hidden, "hidden");
  if (!hidden.ok) return hidden;

  let pinned: string[] | undefined;
  if ("pinned" in raw && raw.pinned !== undefined) {
    if (!Array.isArray(raw.pinned)) return { ok: false, error: "pinned must be an array of bot names" };
    if (raw.pinned.length > RAIL_PREFS_MAX_ITEMS) return { ok: false, error: `pinned must contain at most ${RAIL_PREFS_MAX_ITEMS} items` };
    const cleanPinned = cleanList(raw.pinned, "pinned", true);
    if (!cleanPinned.ok) return cleanPinned;
    pinned = cleanPinned.list;
  }

  let iconOnly: boolean | undefined;
  if ("iconOnly" in raw && raw.iconOnly !== undefined) {
    if (typeof raw.iconOnly !== "boolean") return { ok: false, error: "iconOnly must be a boolean" };
    iconOnly = raw.iconOnly;
  }

  let overrides: Record<string, ValidatedOverridePatch | null> | undefined;
  if ("overrides" in raw && raw.overrides !== undefined) {
    if (!isPlainObject(raw.overrides)) return { ok: false, error: "overrides must be a JSON object" };
    const entries = Object.entries(raw.overrides);
    if (entries.length > RAIL_PREFS_MAX_ITEMS) {
      return { ok: false, error: `overrides must contain at most ${RAIL_PREFS_MAX_ITEMS} items` };
    }
    overrides = {};
    for (const [rawKey, rawVal] of entries) {
      const trimmedKey = rawKey.trim();
      if (!trimmedKey || !isValidBotName(trimmedKey)) {
        return { ok: false, error: `overrides key is not a valid bot name` };
      }
      const normKey = normalizeAgentKey(trimmedKey);
      if (FORBIDDEN_KEYS.has(normKey)) {
        return { ok: false, error: `overrides key is not allowed` };
      }
      if (rawVal === null) {
        overrides[normKey] = null;
        continue;
      }
      if (!isPlainObject(rawVal)) {
        return { ok: false, error: `overrides[${normKey}] must be an object or null` };
      }
      const patch: ValidatedOverridePatch = {};
      if ("displayName" in rawVal && rawVal.displayName !== undefined) {
        if (rawVal.displayName === null) {
          patch.displayName = null;
        } else if (typeof rawVal.displayName !== "string") {
          return { ok: false, error: `overrides[${normKey}].displayName must be a string or null` };
        } else {
          const cleaned = rawVal.displayName
            .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          if ([...cleaned].length > RAIL_DISPLAY_NAME_MAX) {
            return { ok: false, error: `displayName must be at most ${RAIL_DISPLAY_NAME_MAX} characters` };
          }
          patch.displayName = cleaned ? cleaned : null;
        }
      }
      if ("avatarId" in rawVal && rawVal.avatarId !== undefined) {
        if (rawVal.avatarId === null || rawVal.avatarId === "") {
          patch.avatarId = null;
        } else if (!isValidRailAvatarId(rawVal.avatarId)) {
          return { ok: false, error: `overrides[${normKey}].avatarId is invalid` };
        } else {
          patch.avatarId = rawVal.avatarId;
        }
      }
      if ("avatarUpdatedAt" in rawVal && rawVal.avatarUpdatedAt !== undefined) {
        if (rawVal.avatarUpdatedAt === null || rawVal.avatarUpdatedAt === "") {
          patch.avatarUpdatedAt = null;
        } else if (typeof rawVal.avatarUpdatedAt !== "string" || rawVal.avatarUpdatedAt.length > 40) {
          return { ok: false, error: `overrides[${normKey}].avatarUpdatedAt must be a short string` };
        } else {
          patch.avatarUpdatedAt = rawVal.avatarUpdatedAt;
        }
      }
      overrides[normKey] = patch;
    }
  }

  const value: ValidatedRailPrefsInput = {
    order: order.list,
    hidden: hidden.list,
    ...(pinned !== undefined ? { pinned } : {}),
    ...(iconOnly !== undefined ? { iconOnly } : {}),
    ...(overrides !== undefined ? { overrides } : {}),
  };
  return {
    ok: true,
    value,
    order: order.list,
    hidden: hidden.list,
    ...(pinned !== undefined ? { pinned } : {}),
    ...(iconOnly !== undefined ? { iconOnly } : {}),
  };
}

/**
 * Defensive sanitizer for reading rail-prefs.json from disk or server responses.
 * Backward-compatible with v1 files lacking `pinned`, `iconOnly`, or `overrides`. Unknown keys are stripped.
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
  if ("pinned" in raw && raw.pinned !== undefined && !Array.isArray(raw.pinned)) {
    return { ok: false, reason: "pinned is not an array" };
  }
  if ("iconOnly" in raw && raw.iconOnly !== undefined && typeof raw.iconOnly !== "boolean") {
    return { ok: false, reason: "iconOnly is not a boolean" };
  }
  if ("overrides" in raw && raw.overrides !== undefined && !isPlainObject(raw.overrides)) {
    return { ok: false, reason: "overrides is not an object" };
  }

  const cleanSafe = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || !isValidBotName(trimmed)) continue;
      const key = normalizeAgentKey(trimmed);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
      if (out.length >= RAIL_PREFS_MAX_ITEMS) break;
    }
    return out;
  };

  let overrides: Record<string, RailAgentOverride> | undefined;
  if (isPlainObject(raw.overrides)) {
    const cleanMap: Record<string, RailAgentOverride> = {};
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(raw.overrides)) {
      if (count >= RAIL_PREFS_MAX_ITEMS) break;
      const trimmedKey = rawKey.trim();
      if (!trimmedKey || !isValidBotName(trimmedKey)) continue;
      const normKey = normalizeAgentKey(trimmedKey);
      if (FORBIDDEN_KEYS.has(normKey) || !isPlainObject(rawVal)) continue;
      const entry: RailAgentOverride = {};
      if (typeof rawVal.displayName === "string") {
        const cleanName = sanitizeDisplayName(rawVal.displayName);
        if (cleanName) entry.displayName = cleanName;
      }
      if (isValidRailAvatarId(rawVal.avatarId)) {
        entry.avatarId = rawVal.avatarId;
        if (typeof rawVal.avatarUpdatedAt === "string" && rawVal.avatarUpdatedAt.length <= 40) {
          entry.avatarUpdatedAt = rawVal.avatarUpdatedAt;
        }
      }
      if (entry.displayName || entry.avatarId) {
        cleanMap[normKey] = entry;
        count++;
      }
    }
    if (count > 0) overrides = cleanMap;
  }

  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : 0;
  return {
    ok: true,
    prefs: {
      v: RAIL_PREFS_VERSION,
      order: cleanSafe(raw.order),
      hidden: cleanSafe(raw.hidden),
      pinned: cleanSafe(raw.pinned),
      iconOnly: raw.iconOnly === true,
      ...(overrides ? { overrides } : {}),
      updatedAt,
    },
  };
}

/**
 * Builds the default rail bot list:
 * 1. Orca bots in their original order (`origin: "orca"`).
 * 2. Known inbox/MCP agents appended at the tail in ascending order of first contact
 *    (`firstSeenAt` ascending), deduplicated case-insensitively with whitespace trim and
 *    avoiding any collision with Orca bot names.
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

  // 1. Fold historical & inbox sightings to compute earliest contact timestamp per agent.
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

  // 2. Attach currently active / waiting inbox/MCP agents (pending asks, live chat channels, codex desk).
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

  // 3. Sort inbox/MCP agents by earliest contact ascending (tie-broken by first seen order).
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
 * saved order -> newly-appeared Orca bots (default order) -> newly-appeared inbox/MCP agents (first-contact order).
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
  prefs: Pick<RailPrefs, "order" | "hidden"> & { pinned?: readonly string[] },
  filterBot: string | null = null,
): { all: RailDisplayEntry[]; visible: RailDisplayEntry[] } {
  const ordered = mergeRailOrder(bots, prefs);
  const hiddenKeys = new Set(prefs.hidden.map(normalizeAgentKey));
  const pinnedKeys = new Set((prefs.pinned ?? []).map(normalizeAgentKey));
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
    const pinned = pinnedKeys.has(key);
    const temporarilyVisible = hidden && count > 0;
    const isFiltered = filterKey !== null && key === filterKey;
    const visibleInRail = !hidden || count > 0 || isFiltered;
    const offline = origin === "external" && count === 0 && (bot.offline === true || (bot.needsYou <= 0 && bot.chats <= 0 && bot.inProgress <= 0));
    return {
      bot,
      count,
      origin,
      hidden,
      pinned,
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

/**
 * Move within one displayed group. ALL is represented by null, never a bot name.
 * Replace only visible slots, keeping hidden/absent bots and the other group intact.
 * A normal move captures the order actually shown (initially newest message first).
 */
export function reorderRailGroup(
  prefs: Pick<RailPrefs, "order" | "pinned">,
  shown: readonly string[],
  from: string | null,
  to: string | null,
): Pick<RailPrefs, "order" | "pinned"> | null {
  if (typeof from !== "string" || typeof to !== "string") return null;
  const fromKey = normalizeAgentKey(from);
  const toKey = normalizeAgentKey(to);
  if (!fromKey || !toKey) return null;
  const cleanPinned = dedupeNames(prefs.pinned);
  const cleanShown = dedupeNames(shown);
  const pins = new Set(cleanPinned.map(normalizeAgentKey));
  const pinned = pins.has(fromKey);
  const visible = cleanShown.filter(name => pins.has(normalizeAgentKey(name)) === pinned);
  const keys = visible.map(normalizeAgentKey);
  const start = keys.indexOf(fromKey);
  const end = keys.indexOf(toKey);
  if (start < 0 || end < 0 || start === end) return null;
  const moved = reorderRailAgent(visible, start, end);
  const slots = new Set(keys);
  const base = pinned ? cleanPinned : dedupeNames([...prefs.order, ...cleanShown]);
  let index = 0;
  const next = base.map(name => slots.has(normalizeAgentKey(name)) ? moved[index++]! : name);
  return pinned ? { order: prefs.order, pinned: next } : { order: next, pinned: prefs.pinned };
}

/**
 * Reorders one item inside the Settings bot list (where pinned bots appear first in pin order,
 * followed by normal bots). Updates `pinned` when pinned relative order changes and `order`
 * when normal relative order changes; returns null if neither group's effective order changed.
 */
export function reorderRailSettingsList(
  prefs: Pick<RailPrefs, "order" | "pinned">,
  displayed: readonly string[],
  fromIndex: number,
  toIndex: number,
): Pick<RailPrefs, "order" | "pinned"> | null {
  const list = dedupeNames(displayed);
  const moved = reorderRailAgent(list, fromIndex, toIndex);
  if (moved.length === list.length && moved.every((n, i) => normalizeAgentKey(n) === normalizeAgentKey(list[i]!))) {
    return null;
  }
  const cleanPinned = dedupeNames(prefs.pinned);
  const pinKeys = new Set(cleanPinned.map(normalizeAgentKey));
  const prevPinned = list.filter((n) => pinKeys.has(normalizeAgentKey(n)));
  const nextPinnedShown = moved.filter((n) => pinKeys.has(normalizeAgentKey(n)));
  const prevNormal = list.filter((n) => !pinKeys.has(normalizeAgentKey(n)));
  const nextNormal = moved.filter((n) => !pinKeys.has(normalizeAgentKey(n)));

  const pinnedChanged =
    prevPinned.length === nextPinnedShown.length &&
    prevPinned.some((n, i) => normalizeAgentKey(n) !== normalizeAgentKey(nextPinnedShown[i]!));
  const normalChanged =
    prevNormal.length === nextNormal.length &&
    prevNormal.some((n, i) => normalizeAgentKey(n) !== normalizeAgentKey(nextNormal[i]!));

  if (!pinnedChanged && !normalChanged) return null;

  let nextPinned = prefs.pinned;
  if (pinnedChanged) {
    const slots = new Set(nextPinnedShown.map(normalizeAgentKey));
    let idx = 0;
    nextPinned = cleanPinned.map((name) => (slots.has(normalizeAgentKey(name)) ? nextPinnedShown[idx++]! : name));
  }
  const nextOrder = normalChanged ? moved : prefs.order;
  return { order: nextOrder, pinned: nextPinned };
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

/** Toggles `targetName` in/out of the `pinned` list (appended in pin order when added), returning a new array. */
export function toggleRailAgentPinned(currentPinned: readonly string[], targetName: string): string[] {
  const trimmed = targetName.trim();
  if (!trimmed) return dedupeNames(currentPinned);
  const key = normalizeAgentKey(trimmed);
  const list = dedupeNames(currentPinned);
  const exists = list.some((n) => normalizeAgentKey(n) === key);
  if (exists) return list.filter((n) => normalizeAgentKey(n) !== key);
  return [...list, trimmed];
}
