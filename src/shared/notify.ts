// Notification contract shared by the server hub (#411 PR2), the Web Push sender (PR3), the service
// worker and the page deep-link router (PR1). Zero DOM / server dependencies.
//
// The payload is what gets encrypted and handed to a push service. It carries only display text
// that the owner chose to show (D2: question title / reply opening, clipped) and ids that the
// receiving side re-validates with the same regular expressions before building a same-origin path.

export type NotifyKind = "card" | "chat";
export const NOTIFY_KINDS: readonly NotifyKind[] = ["card", "chat"];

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
  /** How many new questions this one notification stands for (coalesced burst). */
  count: number;
  /** D7: questions waiting for an answer (app icon badge). */
  badge: number;
  urgent: boolean;
  /** Present only for a single question. */
  cardId?: string;
  agent?: string;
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
