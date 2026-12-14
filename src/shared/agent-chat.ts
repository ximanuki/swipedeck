import type { HistoryRecord } from "./types";

/** Messages have their own receipt and never participate in the answer queue. */
export const CHAT_TEXT_MAX = 2000;
export const CHAT_ATTACH_MAX_COUNT = 6;
export const CHAT_ATTACH_IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_ATTACH_PDF_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_ATTACH_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const CHAT_ATTACH_ID_RE = /^[0-9a-f]{32}$/;
export type ChatAttachmentKind = "image" | "pdf" | "text";
export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  kind: ChatAttachmentKind;
  size: number;
  /** Same-origin URL (`/api/agent/attachment/<id>`) or client-local preview URL in demo mode. Never a filesystem path. */
  url?: string;
}
export type ChatSource = "orca" | "inbox" | "demo";
export type ChatStatus = "sending" | "queued" | "accepted" | "received" | "unknown" | "demo";
export interface ChatMessage {
  id: string;
  role: "owner" | "agent";
  text: string;
  at: number;
  status: ChatStatus;
  attachments?: ChatAttachment[];
}
export interface ChatChannel {
  /** Server-issued opaque key. A display name or chat title is never an address. */
  key: string;
  source: ChatSource;
  title: string;
  state: "open" | "paused" | "offline";
  home?: boolean;
}
export interface ChatQuery {
  agent: string;
  /** Optional origin, used only to find a safe initial destination. */
  cardId?: string;
  eventId?: string;
  channel?: string;
}
export interface AgentThread {
  ok: true;
  agent: string;
  channels: ChatChannel[];
  selected?: string;
  messages: ChatMessage[];
  history: HistoryRecord[];
  /** A preview from the selected chat, not proof that a particular send was read. */
  recent?: { asked?: string; said?: string; at: number };
  /** True while the selected chat is actively generating a reply for our sent message. */
  working?: boolean;
  unavailable?: boolean;
}

export const PREVIEW_ASKED_MAX = 800;
export const PREVIEW_SAID_MAX = 1000;
export const PREVIEW_ORDER_TOLERANCE_MS = 2000;
export const POLL_ACTIVE_MS = 3000;
export const POLL_IDLE_MS = 12500;

export function normPreview(value: string, max: number): string {
  return value.replace(/[\x00-\x1F\x7F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function isMailHeaderPreview(value: string): boolean {
  return value.trimStart().startsWith("──── From:");
}

export function matchesMessagePreview(messages: readonly Pick<ChatMessage, "text">[], preview: string, max: number): boolean {
  const needle = normPreview(preview, max);
  if (!needle) return true;
  const trimmed = needle.replace(/(?:\u2026|\.{3})$/, "").trimEnd();
  return messages.some((m) => {
    const hay = normPreview(m.text, max);
    if (hay === needle) return true;
    const target = trimmed || needle;
    const minPrefix = Math.min(20, target.length, hay.length);
    return minPrefix >= 20 && (hay.startsWith(target) || target.startsWith(hay));
  });
}

export function shouldShowRecentFirst(recentAt: number, messages: readonly Pick<ChatMessage, "at">[]): boolean {
  const last = messages.at(-1);
  return !last || recentAt <= last.at + PREVIEW_ORDER_TOLERANCE_MS;
}

export function nextPollDelayMs(thread: Pick<AgentThread, "channels" | "selected" | "messages" | "working">): number {
  const source = thread.channels.find((c) => c.key === thread.selected)?.source;
  const awaiting = Boolean(thread.working) || thread.messages.some((m) => m.role === "owner" && m.status === "accepted");
  return source === "inbox" || awaiting ? POLL_ACTIVE_MS : POLL_IDLE_MS;
}
export interface ChatSend {
  agent: string;
  channel: string;
  text: string;
  requestId: string;
  confirmSend: true;
  attachmentIds?: string[];
}
export interface ChatAttachmentUploadResponse {
  ok: true;
  attachment: ChatAttachment;
}
export interface ChatReceipt {
  ok: true;
  agent: string;
  channel: string;
  message: ChatMessage;
}
