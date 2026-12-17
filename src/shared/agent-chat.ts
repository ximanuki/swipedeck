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
  /** A bot reply dated back to where it belongs in the chat: when it actually reached the chat. */
  arrivedAt?: number;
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
  recent?: {
    asked?: string;
    said?: string;
    at: number;
    /** The chat's latest prompt was Orca's own automatic resume, drawn as one muted line. */
    auto?: "resume";
    /** Orca cut `said` at its preview length: drawn with an ellipsis and no mark left open. */
    saidCut?: true;
  };
  /** True while the selected chat is actively generating a reply for our sent message. */
  working?: boolean;
  unavailable?: boolean;
}

/**
 * Orca's own preview length for a chat's last prompt and reply (`bot chats` `lastAsked` /
 * `lastSaid`): it keeps this many UTF-16 units (one fewer rather than split a surrogate pair).
 */
export const ORCA_PREVIEW_CHARS = 280;
export const PREVIEW_ASKED_MAX = 800;
export const PREVIEW_SAID_MAX = 1000;
export const PREVIEW_ORDER_TOLERANCE_MS = 2000;
export const POLL_ACTIVE_MS = 3000;
export const POLL_IDLE_MS = 12500;

export function normPreview(value: string, max: number): string {
  return value.replace(/[\x00-\x1F\x7F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Orca's own prompt when a usage limit resets: a `user` message with no sender, carrying exactly
 * this text. Orca recognises it only by the exact text, and so does SWIPEDECK: nothing looser, so a
 * person's own words are never hidden.
 */
export const ORCA_RESUME_PROMPT =
  "Continue where you left off. Retry with the same models you were using, including for subagents.";

export function isOrcaResumePrompt(value: string | undefined | null): boolean {
  return typeof value === "string" && value.replace(/\r\n?/g, "\n").trim() === ORCA_RESUME_PROMPT;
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

/**
 * Whether a bubble already holds the bot's latest reply preview (Orca's `lastSaid`). That preview is
 * only the last of a turn's replies, flattened and cut at a fixed length, so besides the usual match
 * from the start it also counts when it appears later inside a bubble (at least 20 characters).
 * A shorter one that only matches somewhere inside a bubble is not counted (it may be a new reply
 * that happens to repeat an old sentence); the server knows when it is the same reply
 * (`OrcaChats.saidPlaced`).
 */
export function saidShownIn(messages: readonly Pick<ChatMessage, "text">[], said: string): boolean {
  if (matchesMessagePreview(messages, said, PREVIEW_SAID_MAX)) return true;
  const needle = normPreview(said, PREVIEW_SAID_MAX).replace(/(?:\u2026|\.{3})$/, "").trimEnd();
  if ([...needle].length < 20) return false;
  return messages.some((m) => normPreview(m.text, Number.POSITIVE_INFINITY).includes(needle));
}

/** Whether `said` (Orca's flattened, possibly cut `lastSaid`) is the preview of this one reply. */
export function saidPreviews(reply: string, said: string): boolean {
  const needle = normPreview(said, PREVIEW_SAID_MAX).replace(/(?:\u2026|\.{3})$/, "").trimEnd();
  return !!needle && normPreview(reply, Number.POSITIVE_INFINITY).startsWith(needle);
}

/**
 * What the "recent conversation" preview shows for the prompt: the asked text (unless it is Orca
 * mail, already a bubble, or Orca's automatic resume) and whether to add the muted resume line.
 * The resume counts only by its exact text and only when the owner did not send it from here.
 */
export function recentAskedView(
  recent: { asked?: string; auto?: "resume" },
  messages: readonly Pick<ChatMessage, "text">[],
): { asked: string | null; autoResume: boolean } {
  const resumeAsked = !!recent.asked && isOrcaResumePrompt(recent.asked) && !messages.some((m) => isOrcaResumePrompt(m.text));
  const asked = recent.asked && !resumeAsked && !isMailHeaderPreview(recent.asked) &&
    !matchesMessagePreview(messages, recent.asked, PREVIEW_ASKED_MAX) ? recent.asked : null;
  return { asked, autoResume: recent.auto === "resume" || resumeAsked };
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
