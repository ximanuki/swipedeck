// Notification contract shared by the server hub (#411 PR2 / #421 U3), the Web Push sender (PR3),
// the service worker, the settings UI and the page deep-link router (PR1). Zero DOM / server dependencies.
//
// The payload is what gets encrypted and handed to a push service. By default (showPreview: false, Q6)
// it carries only sender name, counts and oldest waiting age — never question titles, bodies, reply
// excerpts or attachments. When showPreview: true it carries clipped display text (question title /
// reply opening) and ids that the receiving side re-validates with the same regular expressions.

import { isValidBotName } from "./bot-name";

export type NotifyKind = "card" | "chat";
export const NOTIFY_KINDS: readonly NotifyKind[] = ["card", "chat"];

/** Notification preferences schema version (U3). */
export const NOTIFY_SETTINGS_VERSION = 1 as const;
export const NOTIFY_BATCH_THRESHOLDS = [1, 2, 3, 5] as const;
export const NOTIFY_BATCH_THRESHOLD_MIN = 1;
export const NOTIFY_BATCH_THRESHOLD_MAX = 20;
export const NOTIFY_BATCH_MAX_WAIT_MIN_OPTIONS = [10, 15, 30, 60] as const;
export const NOTIFY_BATCH_MAX_WAIT_MIN_DEFAULT = 30;
export const NOTIFY_BATCH_MAX_WAIT_MIN_MIN = 1;
export const NOTIFY_BATCH_MAX_WAIT_MIN_MAX = 240;
export const NOTIFY_MUTED_AGENTS_MAX = 200;
export const NOTIFY_SETTINGS_MAX_BYTES = 32 * 1024;
/** Max oldestWaitingSec accepted in payloads (365 days). */
export const NOTIFY_OLDEST_WAITING_MAX_SEC = 365 * 24 * 3600;
/** Cards within 60 s of expiring are urgent (matches SUMMARY_URGENT_WINDOW_MS). */
export const NOTIFY_URGENT_WINDOW_MS = 60_000;

/** Pure batching state shared by server NotificationHub and client hidden-tab arrival announcer. */
export interface BatchableCard {
  cardId: string;
  agent: string;
  at: number;
  urgent: boolean;
  reminder?: true;
  expiresAt?: number;
}

/** Earliest arrival timestamp among buffered cards, or null when empty. */
export function earliestBatchAt(cards: Iterable<Pick<BatchableCard, "at">>): number | null {
  let earliest: number | null = null;
  for (const c of cards) {
    if (typeof c.at === "number" && Number.isFinite(c.at) && (earliest === null || c.at < earliest)) {
      earliest = c.at;
    }
  }
  return earliest;
}

/**
 * Computes when a held card batch must flush: `batchStartedAt + maxWaitMs`, clamped earlier if any
 * held card has an `expiresAt` whose urgent window (`expiresAt - urgentWindowMs`) arrives first so
 * short-deadline cards are notified before expiry.
 */
export function batchFlushDeadline(
  cards: Iterable<Pick<BatchableCard, "expiresAt">>,
  batchStartedAt: number,
  maxWaitMs: number,
  urgentWindowMs = NOTIFY_URGENT_WINDOW_MS,
): number {
  let deadline = batchStartedAt + maxWaitMs;
  for (const c of cards) {
    if (typeof c.expiresAt === "number" && Number.isFinite(c.expiresAt)) {
      const cardDeadline = c.expiresAt - urgentWindowMs;
      if (cardDeadline < deadline) deadline = cardDeadline;
    }
  }
  return deadline;
}

/** Returns true when a held card batch should flush now (threshold, urgency/reminder, or deadline). */
export function shouldFlushCardBatch(
  cards: ReadonlyArray<Pick<BatchableCard, "urgent" | "reminder" | "expiresAt">>,
  batchStartedAt: number | null,
  threshold: number,
  maxWaitMs: number,
  now: number,
  urgentWindowMs = NOTIFY_URGENT_WINDOW_MS,
): boolean {
  if (cards.length === 0) return false;
  if (threshold <= 1 || cards.length >= threshold) return true;
  if (cards.some((c) => c.urgent || c.reminder === true)) return true;
  if (batchStartedAt !== null && now >= batchFlushDeadline(cards, batchStartedAt, maxWaitMs, urgentWindowMs)) {
    return true;
  }
  return false;
}

/**
 * Computes oldest waiting age in seconds for client-side in-page notifications, excluding
 * `priority === "low"` and muted agents. Uses `card.createdAt` (inbox) or `firstSeenAt` (Orca),
 * returning `undefined` when no eligible card has a known timestamp (never a misleading `0`).
 */
export function computeClientOldestWaitingSec(
  cards: ReadonlyArray<{ id: string; botName: string; priority?: "high" | "normal" | "low"; createdAt?: number }>,
  mutedAgents: readonly string[],
  firstSeenAt: ReadonlyMap<string, number>,
  now: number,
): number | undefined {
  let oldest: number | undefined;
  for (const c of cards) {
    if (c.priority === "low" || isAgentMuted(c.botName, mutedAgents)) continue;
    const at = typeof c.createdAt === "number" && Number.isFinite(c.createdAt) ? c.createdAt : firstSeenAt.get(c.id);
    if (typeof at === "number" && Number.isFinite(at) && (oldest === undefined || at < oldest)) {
      oldest = at;
    }
  }
  if (oldest === undefined) return undefined;
  return Math.min(NOTIFY_OLDEST_WAITING_MAX_SEC, Math.max(0, Math.floor((now - oldest) / 1000)));
}

export interface NotifySettings {
  v: 1;
  /** Q6: show question title / reply opening on notifications (default: false). */
  showPreview: boolean;
  /** Q7: waiting-card threshold before pushing (default: 1 = immediate). */
  batchThreshold: number;
  /** Q7: max wait in minutes when batchThreshold >= 2 (default: 30). */
  batchMaxWaitMin: number;
  /** Q9: opt-out list of muted agent names (default: [] = notify all). */
  mutedAgents: string[];
  /** Epoch ms of last save (0 for default). */
  updatedAt: number;
}

export interface NotifySettingsResponse {
  ok: true;
  settings: NotifySettings;
}

export interface NotifySettingsPatch {
  showPreview?: boolean;
  batchThreshold?: number;
  batchMaxWaitMin?: number;
  mutedAgents?: string[];
}

export function defaultNotifySettings(): NotifySettings {
  return {
    v: NOTIFY_SETTINGS_VERSION,
    showPreview: false,
    batchThreshold: 1,
    batchMaxWaitMin: NOTIFY_BATCH_MAX_WAIT_MIN_DEFAULT,
    mutedAgents: [],
    updatedAt: 0,
  };
}

export function cloneNotifySettings(s: NotifySettings): NotifySettings {
  return {
    v: NOTIFY_SETTINGS_VERSION,
    showPreview: s.showPreview === true,
    batchThreshold: s.batchThreshold,
    batchMaxWaitMin: s.batchMaxWaitMin,
    mutedAgents: s.mutedAgents.slice(),
    updatedAt: s.updatedAt,
  };
}

/** Case-insensitive, trimmed key for matching agent names (same rule as rail-prefs). */
export function normalizeNotifyAgentKey(name: string): string {
  return name.trim().toLowerCase();
}

export function isAgentMuted(agent: string, mutedAgents: readonly string[]): boolean {
  if (!mutedAgents.length) return false;
  const key = normalizeNotifyAgentKey(agent);
  if (!key) return false;
  return mutedAgents.some((m) => normalizeNotifyAgentKey(m) === key);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function dedupeMutedAgents(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeNotifyAgentKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Strict validation for PUT /api/notify/settings payloads (partial or full update). */
export function validateNotifySettingsInput(
  raw: unknown,
): { ok: true; patch: NotifySettingsPatch } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "notify settings must be a JSON object" };
  if ("v" in raw && raw.v !== undefined && raw.v !== NOTIFY_SETTINGS_VERSION) {
    return { ok: false, error: `unsupported notify settings version (expected ${NOTIFY_SETTINGS_VERSION})` };
  }
  const patch: NotifySettingsPatch = {};
  if ("showPreview" in raw && raw.showPreview !== undefined) {
    if (typeof raw.showPreview !== "boolean") return { ok: false, error: "showPreview must be a boolean" };
    patch.showPreview = raw.showPreview;
  }
  if ("batchThreshold" in raw && raw.batchThreshold !== undefined) {
    if (
      typeof raw.batchThreshold !== "number" ||
      !Number.isSafeInteger(raw.batchThreshold) ||
      raw.batchThreshold < NOTIFY_BATCH_THRESHOLD_MIN ||
      raw.batchThreshold > NOTIFY_BATCH_THRESHOLD_MAX
    ) {
      return {
        ok: false,
        error: `batchThreshold must be an integer between ${NOTIFY_BATCH_THRESHOLD_MIN} and ${NOTIFY_BATCH_THRESHOLD_MAX}`,
      };
    }
    patch.batchThreshold = raw.batchThreshold;
  }
  if ("batchMaxWaitMin" in raw && raw.batchMaxWaitMin !== undefined) {
    if (
      typeof raw.batchMaxWaitMin !== "number" ||
      !Number.isSafeInteger(raw.batchMaxWaitMin) ||
      raw.batchMaxWaitMin < NOTIFY_BATCH_MAX_WAIT_MIN_MIN ||
      raw.batchMaxWaitMin > NOTIFY_BATCH_MAX_WAIT_MIN_MAX
    ) {
      return {
        ok: false,
        error: `batchMaxWaitMin must be an integer between ${NOTIFY_BATCH_MAX_WAIT_MIN_MIN} and ${NOTIFY_BATCH_MAX_WAIT_MIN_MAX}`,
      };
    }
    patch.batchMaxWaitMin = raw.batchMaxWaitMin;
  }
  if ("mutedAgents" in raw && raw.mutedAgents !== undefined) {
    if (!Array.isArray(raw.mutedAgents)) return { ok: false, error: "mutedAgents must be an array of agent names" };
    if (raw.mutedAgents.length > NOTIFY_MUTED_AGENTS_MAX) {
      return { ok: false, error: `mutedAgents must contain at most ${NOTIFY_MUTED_AGENTS_MAX} items` };
    }
    const clean: string[] = [];
    for (let i = 0; i < raw.mutedAgents.length; i++) {
      const entry = raw.mutedAgents[i];
      if (typeof entry !== "string") return { ok: false, error: `mutedAgents[${i}] must be a string` };
      const trimmed = entry.trim();
      if (!isValidBotName(trimmed)) return { ok: false, error: `mutedAgents[${i}] is not a valid agent name` };
      clean.push(trimmed);
    }
    patch.mutedAgents = dedupeMutedAgents(clean);
  }
  return { ok: true, patch };
}

/** Sanitizes persisted JSON loaded from disk; rejects non-object or wrong version. */
export function sanitizeNotifySettings(raw: unknown): { ok: true; settings: NotifySettings } | { ok: false; reason: string } {
  if (!isPlainObject(raw)) return { ok: false, reason: "notify settings root must be a JSON object" };
  if (raw.v !== undefined && raw.v !== NOTIFY_SETTINGS_VERSION) {
    return { ok: false, reason: `unsupported notify settings version (${String(raw.v)})` };
  }
  const base = defaultNotifySettings();
  const showPreview = typeof raw.showPreview === "boolean" ? raw.showPreview : base.showPreview;
  const batchThreshold =
    typeof raw.batchThreshold === "number" &&
    Number.isSafeInteger(raw.batchThreshold) &&
    raw.batchThreshold >= NOTIFY_BATCH_THRESHOLD_MIN &&
    raw.batchThreshold <= NOTIFY_BATCH_THRESHOLD_MAX
      ? raw.batchThreshold
      : base.batchThreshold;
  const batchMaxWaitMin =
    typeof raw.batchMaxWaitMin === "number" &&
    Number.isSafeInteger(raw.batchMaxWaitMin) &&
    raw.batchMaxWaitMin >= NOTIFY_BATCH_MAX_WAIT_MIN_MIN &&
    raw.batchMaxWaitMin <= NOTIFY_BATCH_MAX_WAIT_MIN_MAX
      ? raw.batchMaxWaitMin
      : base.batchMaxWaitMin;
  const mutedRaw = Array.isArray(raw.mutedAgents) ? raw.mutedAgents : [];
  const mutedClean: string[] = [];
  for (const item of mutedRaw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!isValidBotName(trimmed)) continue;
    mutedClean.push(trimmed);
    if (mutedClean.length >= NOTIFY_MUTED_AGENTS_MAX) break;
  }
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0 ? Math.floor(raw.updatedAt) : 0;
  return {
    ok: true,
    settings: {
      v: NOTIFY_SETTINGS_VERSION,
      showPreview,
      batchThreshold,
      batchMaxWaitMin,
      mutedAgents: dedupeMutedAgents(mutedClean),
      updatedAt,
    },
  };
}

/**
 * Formats an elapsed duration in seconds for notification copy (mirrored in `src/client/sw.template.js`).
 * Returns null for invalid inputs; returns natural JA/EN for < 60s, minutes, hours, and days.
 */
export function formatNotifyWaitingAge(sec: number | undefined, locale: "ja" | "en"): string | null {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return null;
  const s = Math.floor(sec);
  if (s < 60) return locale === "ja" ? "たった今" : "just now";
  const totalMin = Math.floor(s / 60);
  if (totalMin < 60) return locale === "ja" ? `${totalMin}分経過` : `${totalMin}m`;
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    if (locale === "ja") return remMin > 0 ? `${totalHours}時間${remMin}分経過` : `${totalHours}時間経過`;
    return remMin > 0 ? `${totalHours}h ${remMin}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (locale === "ja") return remHours > 0 ? `${days}日${remHours}時間経過` : `${days}日経過`;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/**
 * Natural waiting-cards summary line combining count and oldest waiting elapsed time.
 * Mirrored in `src/client/sw.template.js` so Web Push and in-page notifications stay identical.
 */
export function formatCardWaitingSummary(
  opts: { count: number; badge?: number; oldestWaitingSec?: number },
  locale: "ja" | "en",
): string {
  const pending = Math.max(1, Math.floor(Math.max(opts.count, opts.badge ?? 0)));
  const age = formatNotifyWaitingAge(opts.oldestWaitingSec, locale);
  const isShort = typeof opts.oldestWaitingSec === "number" && Number.isFinite(opts.oldestWaitingSec) && opts.oldestWaitingSec < 60;
  if (locale === "ja") {
    if (!age) return `判断待ち ${pending} 件`;
    if (pending === 1) return `判断待ち 1 件・${age}`;
    return isShort ? `判断待ち ${pending} 件・${age}` : `判断待ち ${pending} 件・最古 ${age}`;
  }
  if (!age) return `${pending} pending`;
  if (pending === 1) return isShort ? `1 pending · ${age}` : `1 pending · waiting ${age}`;
  return isShort ? `${pending} pending · ${age}` : `${pending} pending · oldest ${age}`;
}

/** `inbox:<id>` or `orca:<bot>:<n>` (SPEC §3.6). Anything else never becomes a deep link. */
export const NOTIFY_CARD_ID_RE = /^(inbox:[A-Za-z0-9_-]{1,64}|orca:[^:/?#]{1,64}:\d{1,9})$/;
/** Server-issued opaque chat channel key. */
export const NOTIFY_CHANNEL_RE = /^[0-9a-f]{32}$/;
/** Server-issued subscription id (PR3 issues 16 random bytes as base64url = 22 chars). */
export const NOTIFY_TARGET_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Display text limits (SPEC §3.6: title / label 80 chars, agent 64 chars). */
export const NOTIFY_TITLE_MAX = 80;
export const NOTIFY_AGENT_MAX = 64;
/** Whole JSON payload stays below 1 KB so a single aes128gcm record always fits (SPEC §3.2). */
export const NOTIFY_PAYLOAD_MAX_BYTES = 1000;

export interface NotifyCardPayload {
  v: 1;
  kind: "card";
  /** How many new questions this one notification stands for (coalesced / batched). */
  count: number;
  /** D7: questions waiting for an answer (app icon badge). */
  badge: number;
  urgent: boolean;
  /** Elapsed seconds of the oldest waiting card (U3). */
  oldestWaitingSec?: number;
  /** True when triggered by onTimeout: "renotify" (SW sets renotify: true). */
  reminder?: true;
  /** Present only for a single question. */
  cardId?: string;
  agent?: string;
  /** Present only when showPreview is true (Q6). */
  title?: string;
}

export interface NotifyChatPayload {
  v: 1;
  kind: "chat";
  /** How many channels received new replies in this notification. */
  count: number;
  badge: number;
  /** Present only for a single channel. */
  agent?: string;
  channel?: string;
  /** Channel title (e.g. the side-chat name). */
  label?: string;
  /** D2: opening of the newest reply, plain text. */
  text?: string;
}

export type NotifyPayload = NotifyCardPayload | NotifyChatPayload;

/** What the hub hands to a sender for one device: the payload plus transport hints (PR3). */
export interface NotifyDelivery {
  payload: NotifyPayload;
  /** RFC 8030 `Topic` (replaces an undelivered message of the same kind). */
  topic: NotifyKind;
  /** RFC 8030 `Urgency`. */
  urgency: "high" | "normal";
  /** Notification tag: `card:<id>` / `chat:<channel>` / `cards` / `chats` (same rule in SW and page). */
  tag: string;
  /** Same-origin deep link opened on tap (`/?open=…`, or `/`). */
  path: string;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Invisible format characters (Unicode Cf): bidi overrides and isolates (U+202A–202E, U+2066–2069,
 * U+200E/200F, U+061C), zero-width space, word joiner, BOM, soft hyphen… They can reorder or hide
 * text on a lock screen, so they are dropped. Three kinds stay because emoji and scripts need them:
 * ZWJ (U+200D: 🧑‍💻, 👨‍👩‍👧, 🏳️‍🌈, Sinhala/Indic conjuncts), ZWNJ (U+200C: Persian, Indic), and tag
 * characters only inside a well-formed subdivision flag (🏴 + a tag-letter subdivision id + U+E007F,
 * e.g. England) — other tags can carry hidden ASCII, so they go. Variation selectors, skin-tone modifiers and
 * regional-indicator flags are not Cf and are never touched.
 *
 * The service worker (`src/client/sw.template.js`, `FLAG_TAGS` / `FORMAT`) accepts exactly what this
 * leaves; `tests/unit/notify-eval-followup.test.ts` checks every code point against both.
 */
// A subdivision flag (UTS #51): 🏴, the subdivision id in tag letters — a region (two letters or three
// digits) and one to four letters or digits, e.g. "gbeng" — then CANCEL TAG. Anything longer is not a
// flag and could carry hidden ASCII, so its tags go (EVAL_411_PR3_R2 N-2).
const FLAG_TAGS_OR_FORMAT =
  /\u{1F3F4}(?:[\u{E0061}-\u{E007A}]{2}|[\u{E0030}-\u{E0039}]{3})[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,4}\u{E007F}|(?![\u200c\u200d])\p{Cf}/gu;

const segmenter: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** User-perceived characters (grapheme clusters); code points where Intl.Segmenter is missing. */
function graphemes(text: string): string[] {
  return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
}

/**
 * Single-line display text of at most `max` code points (the limit the service worker checks),
 * ellipsis when cut. A cut never splits an emoji sequence or a flag: it falls between graphemes.
 */
export function clipNotifyText(raw: unknown, max = NOTIFY_TITLE_MAX): string {
  const clean = String(raw ?? "")
    .replace(FLAG_TAGS_OR_FORMAT, (m) => (m.startsWith("\u{1F3F4}") ? m : ""))
    .replace(CONTROL, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (Array.from(clean).length <= max) return clean;
  const budget = max <= 1 ? max : max - 1;
  let out = "";
  let used = 0;
  for (const g of graphemes(clean)) {
    const size = Array.from(g).length;
    if (used + size > budget) break;
    out += g;
    used += size;
  }
  return max <= 1 ? out : `${out.trimEnd()}…`;
}

/**
 * How long the page waits before re-reading the lists to confirm that a shown notification's
 * question or reply is really gone (EVAL_411_PR3_R2 N-1). One server poll (`SSE_POLL_MS`), so the
 * confirming list comes from a later look at Orca rather than the same momentary gap.
 */
export const NOTIFY_CONFIRM_DELAY_MS = 10_000;

export function isNotifyCardId(value: unknown): value is string {
  return typeof value === "string" && NOTIFY_CARD_ID_RE.test(value);
}

export function isNotifyChannel(value: unknown): value is string {
  return typeof value === "string" && NOTIFY_CHANNEL_RE.test(value);
}

export function isNotifyTargetId(value: unknown): value is string {
  return typeof value === "string" && NOTIFY_TARGET_ID_RE.test(value);
}

/** Deep link for a card (`/?open=card&id=…`), or `/` when the id is not a valid card id. */
export function cardOpenPath(cardId: unknown): string {
  if (!isNotifyCardId(cardId)) return "/";
  return `/?open=card&id=${encodeURIComponent(cardId)}`;
}

/** Deep link for a chat channel (`/?open=chat&agent=…&channel=…`), or `/` when invalid. */
export function chatOpenPath(agent: unknown, channel: unknown): string {
  if (typeof agent !== "string" || !agent || agent.length > NOTIFY_AGENT_MAX || HAS_CONTROL.test(agent)) return "/";
  if (!isNotifyChannel(channel)) return "/";
  return `/?open=chat&agent=${encodeURIComponent(agent)}&channel=${channel}`;
}

export function notifyPayloadBytes(payload: NotifyPayload): number {
  return new TextEncoder().encode(JSON.stringify(payload)).byteLength;
}

/**
 * Keeps the payload under NOTIFY_PAYLOAD_MAX_BYTES: drops the optional free text first (reply
 * opening, then channel label, then title), never the ids that make the deep link work.
 */
export function fitNotifyPayload<T extends NotifyPayload>(payload: T): T {
  const out = { ...payload } as T & Record<string, unknown>;
  for (const key of ["text", "label", "title"] as const) {
    if (notifyPayloadBytes(out) <= NOTIFY_PAYLOAD_MAX_BYTES) break;
    delete out[key];
  }
  return out;
}
