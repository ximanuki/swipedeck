// Quote reply (#414): pure helpers shared by the server, the client and tests.
// No DOM or Node dependency. The stored quote is always rebuilt by the server from the
// original ChatLog row; the client copy is display-only (optimistic bubble, resend, restore).
import type { ChatMessage, ChatQuote } from "./agent-chat";
import { REQUEST_ID_RE } from "./types";

/** Code points kept from the original text (the trailing ellipsis is not counted). */
export const QUOTE_SNIPPET_MAX = 100;
export const QUOTE_SPEAKER_MAX = 40;
export const QUOTE_OPEN = "[引用返信:";
export const QUOTE_END = "[引用ここまで]";
/** Wire speaker for an owner message. Not "あなた": the receiving AI would read that as itself. */
export const QUOTE_OWNER_WIRE_SPEAKER = "オーナー";

const ELLIPSIS = "\u2026";
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
// Bidi controls (ALM, LRM, RLM, LRE..RLO, LRI..PDI) and invisible zero-width marks.
const INVISIBLE_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/g;

/** §3.1 steps 3-6: one safe plain line. */
function plainLine(value: string): string {
  return value
    .replace(CONTROL_RE, " ")
    .replace(INVISIBLE_RE, "")
    .replace(/\[/g, "\uFF3B")
    .replace(/\]/g, "\uFF3D")
    .replace(/\s+/g, " ")
    .trim();
}

function cutCodePoints(value: string, max: number): string {
  const points = Array.from(value);
  if (points.length <= max) return value;
  return points.slice(0, max).join("").trimEnd() + ELLIPSIS;
}

/** §3.1 step 2: drop Markdown presentation marks, keep the words. */
function stripMarkdown(text: string): string {
  return text
    .split(/\r\n?|\n/)
    .filter((line) => !/^\s*(?:```|~~~)/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:>\s*)+/, "")
        .replace(/^\s*#{1,6}(?=\s|$)/, "")
        .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, ""),
    )
    .join("\n")
    // Destinations may carry one level of balanced parentheses, e.g. `(javascript:alert(1))`.
    .replace(/!\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "");
}

/** Display snippet built from the visible `text` only. Never pass `wireText` (it may hold local paths). */
export function buildQuoteSnippet(source: Pick<ChatMessage, "text" | "attachments">): string {
  let line = plainLine(stripMarkdown(typeof source.text === "string" ? source.text : ""));
  if (!line) {
    const names = (source.attachments ?? []).map((a) => plainLine(String(a?.name ?? ""))).filter(Boolean);
    line = names.length ? plainLine("\u{1F4CE} " + names.join(", ")) : "";
  }
  if (!line) return ELLIPSIS;
  return cutCodePoints(line, QUOTE_SNIPPET_MAX);
}

export function makeChatQuote(source: Pick<ChatMessage, "id" | "role" | "at" | "text" | "attachments">): ChatQuote {
  return { messageId: source.id, role: source.role, at: source.at, snippet: buildQuoteSnippet(source) };
}

export function sanitizeQuoteSpeaker(value: string): string {
  return cutCodePoints(plainLine(value), QUOTE_SPEAKER_MAX) || "?";
}

/** 24h `HH:MM` in the local time zone of the caller. */
export function formatQuoteHHMM(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Prefix block prepended to what Orca receives:
 * `[引用返信: Azara 08:31の発言]\n> snippet\n[引用ここまで]\n\nbody`
 */
export function buildQuoteWireText(input: { quote: ChatQuote; speaker: string; hhmm: string; body: string }): string {
  const speaker = sanitizeQuoteSpeaker(input.speaker);
  const hhmm = /^\d{2}:\d{2}$/.test(input.hhmm) ? input.hhmm : "--:--";
  const snippet = cutCodePoints(plainLine(input.quote.snippet), QUOTE_SNIPPET_MAX) || ELLIPSIS;
  return `${QUOTE_OPEN} ${speaker} ${hhmm}の発言]\n> ${snippet}\n${QUOTE_END}\n\n${input.body}`;
}

/**
 * Removes a leading quote block from an Orca preview (newlines may already be collapsed to spaces).
 * A block cut off before its terminator yields "" so no header fragment can reach the UI.
 */
export function stripWireQuoteBlock(preview: string): string {
  if (!/^\s*\[引用返信:/.test(preview)) return preview;
  const end = preview.indexOf(QUOTE_END);
  if (end < 0) return "";
  return preview.slice(end + QUOTE_END.length).trim();
}

const WIRE_BLOCK_RE = /^\[引用返信: [^\[\]\n]* \d{2}:\d{2}の発言\]\n> [^\n]*\n\[引用ここまで\]\n+/;

/** Index where the owner's own words start when `wire` begins with a quote block, else 0. */
export function quoteBodyOffset(wire: string): number {
  const m = WIRE_BLOCK_RE.exec(wire);
  return m ? m[0].length : 0;
}

export function isChatQuote(value: unknown): value is ChatQuote {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const q = value as Record<string, unknown>;
  return (
    typeof q.messageId === "string" &&
    REQUEST_ID_RE.test(q.messageId) &&
    (q.role === "owner" || q.role === "agent") &&
    typeof q.at === "number" &&
    Number.isFinite(q.at) &&
    typeof q.snippet === "string" &&
    Array.from(q.snippet).length <= QUOTE_SNIPPET_MAX + 1
  );
}

/** Explicit four-key copy (never spread untrusted objects into views). */
export function copyChatQuote(q: ChatQuote): ChatQuote {
  return { messageId: q.messageId, role: q.role, at: q.at, snippet: q.snippet };
}
