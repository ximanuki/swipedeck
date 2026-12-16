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
 * U+200E/200F, U+061C), zero-width space / joiners, BOM, soft hyphen… They can reorder or hide text
 * on a lock screen. ZWJ (U+200D) stays so emoji sequences keep their shape.
 */
const FORMAT_CHARS = /(?!\u200d)\p{Cf}/gu;

/** Single-line display text clipped to `max` characters (code points), ellipsis when cut. */
export function clipNotifyText(raw: unknown, max = NOTIFY_TITLE_MAX): string {
  const clean = String(raw ?? "").replace(FORMAT_CHARS, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  return max <= 1 ? chars.slice(0, max).join("") : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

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
