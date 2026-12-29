import type { HistoryRecord } from "./types";

/** Messages have their own receipt and never participate in the answer queue. */
export const CHAT_TEXT_MAX = 10000;
export const CHAT_ATTACH_MAX_COUNT = 6;
export const CHAT_ATTACH_IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_ATTACH_PDF_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_ATTACH_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const CHAT_ATTACH_SVG_MAX_BYTES = 2 * 1024 * 1024;
export const CHAT_ATTACH_OFFICE_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_ATTACH_AUDIO_MAX_BYTES = 15 * 1024 * 1024;
export const CHAT_ATTACH_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const CHAT_ATTACH_DESIGN_MAX_BYTES = 50 * 1024 * 1024;
export const CHAT_ATTACH_MAX_FILE_BYTES = CHAT_ATTACH_VIDEO_MAX_BYTES;
export const CHAT_ATTACH_MIME_MAX_LEN = 128;
export const CHAT_ATTACH_ID_RE = /^[0-9a-f]{32}$/;

export type ChatAttachmentKind =
  | "image"
  | "pdf"
  | "text"
  | "office"
  | "svg"
  | "video"
  | "audio"
  | "design";

export const CHAT_ATTACHMENT_KINDS: readonly ChatAttachmentKind[] = [
  "image",
  "pdf",
  "text",
  "office",
  "svg",
  "video",
  "audio",
  "design",
] as const;

const CHAT_ATTACHMENT_KIND_SET: ReadonlySet<string> = new Set(CHAT_ATTACHMENT_KINDS);

export function isChatAttachmentKind(v: unknown): v is ChatAttachmentKind {
  return typeof v === "string" && CHAT_ATTACHMENT_KIND_SET.has(v);
}

/** True ONLY for raster images (PNG/JPEG/WebP). Never returns true for SVG or any other kind. */
export function isRasterImageAttachment(att: Pick<ChatAttachment, "kind" | "mime" | "name">): boolean {
  if (att.kind !== "image") return false;
  const mime = (att.mime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime === "image/svg+xml") return false;
  if (/\.svg$/i.test(att.name ?? "")) return false;
  return true;
}

export interface AttachmentFormatSpec {
  /** Canonical stored extension (lowercase with leading dot, e.g. `.jpg` for `.jpeg`). */
  ext: string;
  mime: string;
  kind: ChatAttachmentKind;
  maxBytes: number;
  acceptedClientMimes: readonly string[];
}

/** Unified allowlist shared across server validation, client picker, and tests. */
export const CHAT_ATTACH_FORMATS: Readonly<Record<string, AttachmentFormatSpec>> = {
  // Raster images (15 MB, inline thumbnails)
  ".png": {
    ext: ".png",
    mime: "image/png",
    kind: "image",
    maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES,
    acceptedClientMimes: ["image/png"],
  },
  ".jpg": {
    ext: ".jpg",
    mime: "image/jpeg",
    kind: "image",
    maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES,
    acceptedClientMimes: ["image/jpeg", "image/jpg"],
  },
  ".jpeg": {
    ext: ".jpg",
    mime: "image/jpeg",
    kind: "image",
    maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES,
    acceptedClientMimes: ["image/jpeg", "image/jpg"],
  },
  ".webp": {
    ext: ".webp",
    mime: "image/webp",
    kind: "image",
    maxBytes: CHAT_ATTACH_IMAGE_MAX_BYTES,
    acceptedClientMimes: ["image/webp"],
  },
  // PDF (15 MB, file chip + PDF viewer)
  ".pdf": {
    ext: ".pdf",
    mime: "application/pdf",
    kind: "pdf",
    maxBytes: CHAT_ATTACH_PDF_MAX_BYTES,
    acceptedClientMimes: ["application/pdf"],
  },
  // Text (2 MB, UTF-8 non-binary, file chip + plain-text preview)
  ".txt": {
    ext: ".txt",
    mime: "text/plain",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["text/plain"],
  },
  ".md": {
    ext: ".md",
    mime: "text/markdown",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["text/markdown", "text/x-markdown", "text/plain"],
  },
  ".json": {
    ext: ".json",
    mime: "application/json",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["application/json", "text/json", "text/plain"],
  },
  ".csv": {
    ext: ".csv",
    mime: "text/csv",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["text/csv", "application/csv", "application/vnd.ms-excel", "text/plain"],
  },
  ".tsv": {
    ext: ".tsv",
    mime: "text/tab-separated-values",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["text/tab-separated-values", "text/tsv", "text/plain"],
  },
  ".yaml": {
    ext: ".yaml",
    mime: "application/yaml",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["application/yaml", "application/x-yaml", "text/yaml", "text/x-yaml", "text/plain"],
  },
  ".yml": {
    ext: ".yml",
    mime: "application/yaml",
    kind: "text",
    maxBytes: CHAT_ATTACH_TEXT_MAX_BYTES,
    acceptedClientMimes: ["application/yaml", "application/x-yaml", "text/yaml", "text/x-yaml", "text/plain"],
  },
  // Office OpenXML (15 MB, non-inline download chip)
  ".docx": {
    ext: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    kind: "office",
    maxBytes: CHAT_ATTACH_OFFICE_MAX_BYTES,
    acceptedClientMimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  },
  ".xlsx": {
    ext: ".xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "office",
    maxBytes: CHAT_ATTACH_OFFICE_MAX_BYTES,
    acceptedClientMimes: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  },
  ".pptx": {
    ext: ".pptx",
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    kind: "office",
    maxBytes: CHAT_ATTACH_OFFICE_MAX_BYTES,
    acceptedClientMimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  },
  // SVG (2 MB, STRICT XSS-SAFE NON-INLINE download chip — NEVER rendered inline)
  ".svg": {
    ext: ".svg",
    mime: "image/svg+xml",
    kind: "svg",
    maxBytes: CHAT_ATTACH_SVG_MAX_BYTES,
    acceptedClientMimes: ["image/svg+xml"],
  },
  // Video (50 MB, non-inline download chip)
  ".mp4": {
    ext: ".mp4",
    mime: "video/mp4",
    kind: "video",
    maxBytes: CHAT_ATTACH_VIDEO_MAX_BYTES,
    acceptedClientMimes: ["video/mp4"],
  },
  ".mov": {
    ext: ".mov",
    mime: "video/quicktime",
    kind: "video",
    maxBytes: CHAT_ATTACH_VIDEO_MAX_BYTES,
    acceptedClientMimes: ["video/quicktime"],
  },
  ".webm": {
    ext: ".webm",
    mime: "video/webm",
    kind: "video",
    maxBytes: CHAT_ATTACH_VIDEO_MAX_BYTES,
    acceptedClientMimes: ["video/webm"],
  },
  // Audio (15 MB, non-inline download chip)
  ".mp3": {
    ext: ".mp3",
    mime: "audio/mpeg",
    kind: "audio",
    maxBytes: CHAT_ATTACH_AUDIO_MAX_BYTES,
    acceptedClientMimes: ["audio/mpeg", "audio/mp3"],
  },
  ".m4a": {
    ext: ".m4a",
    mime: "audio/mp4",
    kind: "audio",
    maxBytes: CHAT_ATTACH_AUDIO_MAX_BYTES,
    acceptedClientMimes: ["audio/mp4", "audio/x-m4a", "audio/m4a"],
  },
  ".wav": {
    ext: ".wav",
    mime: "audio/wav",
    kind: "audio",
    maxBytes: CHAT_ATTACH_AUDIO_MAX_BYTES,
    acceptedClientMimes: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
  },
  // Design (50 MB, non-inline download chip)
  ".ai": {
    ext: ".ai",
    mime: "application/postscript",
    kind: "design",
    maxBytes: CHAT_ATTACH_DESIGN_MAX_BYTES,
    acceptedClientMimes: [
      "application/postscript",
      "application/pdf",
      "application/illustrator",
      "application/vnd.adobe.illustrator",
    ],
  },
  ".psd": {
    ext: ".psd",
    mime: "image/vnd.adobe.photoshop",
    kind: "design",
    maxBytes: CHAT_ATTACH_DESIGN_MAX_BYTES,
    acceptedClientMimes: [
      "image/vnd.adobe.photoshop",
      "application/vnd.adobe.photoshop",
      "application/x-photoshop",
      "application/photoshop",
      "image/x-photoshop",
      "image/psd",
    ],
  },
};

export const CHAT_ATTACH_FORBIDDEN_MIMES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/ecmascript",
  "text/xml",
  "application/xml",
  "application/x-executable",
  "application/x-msdownload",
  "application/x-dosexec",
  "application/x-sh",
  "application/x-shellscript",
  "application/x-mach-binary",
  "application/zip",
  "application/x-zip-compressed",
]);

/** Unified client `<input type="file" accept="...">` value across Agent Chat and Comment Drawer. */
export const CHAT_ATTACH_ACCEPT =
  "image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg,application/pdf,.pdf,text/plain,text/csv,.txt,.md,.json,.csv,.tsv,.yaml,.yml,.docx,.xlsx,.pptx,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,audio/mpeg,audio/mp4,audio/wav,.mp3,.m4a,.wav,.ai,.psd";

export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  kind: ChatAttachmentKind;
  size: number;
  /** Same-origin URL (`/api/agent/attachment/<id>`) or client-local preview URL in demo mode. Never a filesystem path. */
  url?: string;
}

/** Formats byte counts into a concise, human-readable label (pure, shared across server & client). */
export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Public path-free view of an attachment metadata object. Never contains filesystem paths. */
export function attachmentView(
  item: Pick<ChatAttachment, "id" | "name" | "mime" | "kind" | "size">,
  baseUrl = "/api/agent/attachment",
): ChatAttachment {
  return {
    id: item.id,
    name: item.name,
    mime: item.mime,
    kind: item.kind,
    size: item.size,
    url: `${baseUrl}/${item.id}`,
  };
}
export type ChatSource = "orca" | "inbox" | "demo";
export type ChatStatus = "sending" | "queued" | "accepted" | "received" | "unknown" | "demo";
/** A snapshot of the message an owner message replies to (#414). */
export interface ChatQuote {
  messageId: string;
  role: "owner" | "agent";
  at: number;
  /** One plain display line. The persisted value is always generated by the server. */
  snippet: string;
}
export const STARTER_CHAT_REACTIONS = ["👍", "👀", "🚀", "✋", "❓", "❤️", "🔥"] as const;
export const CHAT_EMOJI_PALETTE = {
  faces: ["😀","😄","😂","🥰","😇","😅","🤣","😊","😉","😎","🤔","🧐","😮","😢","😭","😴","😬","🥹"],
  hands: ["👍","👎","✋","👏","🙌","🙏","🤝","💪","👋","👌","✌️","🤞","🤟","🫶","👊","👀","🫡","🤷"],
  hearts: ["❤️","🧡","💛","💚","💙","💜","🖤","🤍","💖","💯","✨","🔥","⭐","🎉","🥳","🎊","🏆","🌈"],
  objects: ["🚀","💡","📌","📝","✅","❓","❗","⚠️","⏳","🔍","🛠️","🎯","☕","🍀","🌸","🐶","🐱","🦆"],
} as const;
/** Opens every reaction event sent to an Orca chat. A preview that starts with it is never shown. */
export const REACTION_EVENT_PREFIX = "[リアクション: ";
export interface ChatReaction { emoji: string; by: "owner" | "agent"; at: number }

/** Older ledgers and thread responses appended reactions in commit order, even across clock skew. */
export function latestReaction(items: readonly ChatReaction[] | undefined) {
  return items?.at(-1);
}

// Validate whole emoji sequences, including joined families, skin tones and flag pairs.
// A grapheme alone could also be plain text or contain invisible combining characters.
const emojiSequence = /^(?:\p{Regional_Indicator}{2}|(?:(?=\p{Emoji})\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)(?:\u200D(?=\p{Emoji})\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;
export function isValidReactionEmoji(value: unknown): value is string {
  return typeof value === "string" && value.length <= 16 && emojiSequence.test(value) &&
    !/[^\p{Emoji_Modifier_Base}]\p{Emoji_Modifier}/u.test(value);
}

export interface ChatMessage {
  reactions?: readonly ChatReaction[];
  id: string;
  role: "owner" | "agent";
  text: string;
  at: number;
  status: ChatStatus;
  attachments?: ChatAttachment[];
  quote?: ChatQuote;
  /** A bot reply dated back to where it belongs in the chat: when it actually reached the chat. */
  arrivedAt?: number;
  /** Persistent inbox owner message: true once at least one agent reply references this message. */
  replied?: true;
}
export interface ChatChannel {
  /** Server-issued opaque key. A display name or chat title is never an address. */
  key: string;
  source: ChatSource;
  title: string;
  state: "open" | "paused" | "offline";
  home?: boolean;
  /** Latest activity timestamp (epoch ms), used for newest-first ordering and relative time display. */
  lastActivityAt?: number;
  /** Single-line path-free summary of the latest interaction in this channel. */
  lastSnippet?: string;
  /** True when this channel is actively generating a reply. */
  working?: boolean;
  /** True when the conversation is closed/archived (read-only). */
  closed?: boolean;
  /**
   * Persistent inbox channels: true while the agent polled within the live window (90 s) or is
   * actively long-polling; false when currently disconnected (messages are still queued durably).
   */
  connected?: boolean;
  /** Persistent inbox channels: epoch ms of the agent's most recent poll. */
  lastPollAt?: number;
  /** True when the owner may unregister this persistent inbox channel from the UI. */
  removable?: boolean;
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
    /**
     * The whole reply `said` previews, as the bot wrote it (lines and Markdown kept), when the chat's
     * own journal holds it: drawn like a reply bubble instead of the flattened preview.
     */
    saidFull?: string;
    /** `saidFull` was longer than `RECENT_SAID_FULL_MAX` and ends where it was cut. */
    saidFullCut?: true;
  };
  /** Latest observed Orca or Inbox activity for this bot, independent of the selected preview. */
  lastActiveAt?: number;
  /** True while the selected chat is working, including turns started outside SwipeDuck. */
  working?: boolean;
  unavailable?: boolean;
}

/**
 * Orca's own preview length for a chat's last prompt and reply (`bot chats` `lastAsked` /
 * `lastSaid`): it keeps this many UTF-16 units (one fewer rather than split a surrogate pair), with
 * its lines flattened into spaces. Measured 200 on Orca 1.4.312 (SWIPEDECK had assumed 280).
 */
export const ORCA_PREVIEW_CHARS = 200;
/**
 * The shortest cut Orca is known to make. A preview at least this long (less one, for a surrogate
 * pair) may be a cut: the journal decides, and an unreadable journal keeps that guess, so an Orca
 * that cuts longer previews still gets its "…".
 */
export const ORCA_PREVIEW_MIN_CUT = 200;
/** The longest whole reply the recent-conversation view carries (`recent.saidFull`). */
export const RECENT_SAID_FULL_MAX = 16_000;
export const PREVIEW_ASKED_MAX = 800;
export const PREVIEW_SAID_MAX = 1000;
export const PREVIEW_ORDER_TOLERANCE_MS = 2000;
export const POLL_ACTIVE_MS = 3000;
export const POLL_IDLE_MS = 12500;
/**
 * How long after a message was sent its reply is looked for at full pace. A message whose reply cannot
 * be told from the journal stays "accepted" for good, so later it is only looked at now and then.
 */
export const AWAITING_REPLY_MS = 60 * 60_000;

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
  return /^──── From:/i.test(value.trimStart());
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

export function nextPollDelayMs(thread: Pick<AgentThread, "channels" | "selected" | "messages" | "working">, now: number = Date.now()): number {
  const source = thread.channels.find((c) => c.key === thread.selected)?.source;
  const awaiting = Boolean(thread.working) || thread.messages.some((m) => m.role === "owner" && m.status === "accepted" && now - m.at <= AWAITING_REPLY_MS);
  return source === "inbox" || awaiting ? POLL_ACTIVE_MS : POLL_IDLE_MS;
}
export interface ChatSend {
  agent: string;
  channel: string;
  text: string;
  requestId: string;
  confirmSend: true;
  attachmentIds?: string[];
  /**
   * role / at / snippet are client display values for the optimistic bubble, resend and restore.
   * The server reads only messageId and rebuilds the quote from the original message.
   */
  quote?: ChatQuote;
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
export interface ChatChannelDeleteRequest {
  agent: string;
  channel: string;
}
export interface ChatChannelDeleteResponse {
  ok: true;
  deleted: boolean;
}
