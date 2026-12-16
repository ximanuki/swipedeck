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
// Everything Unicode marks as default-ignorable (bidi controls, zero-width marks, soft hyphen, CGJ,
// Hangul fillers, Mongolian / Unicode variation selectors, tag characters that can smuggle hidden
// ASCII) plus the interlinear annotation controls. None of them may reach the snippet or the wire
// text, where they could make the visible quote differ from what the receiving AI reads.
const IGNORABLE_RE = /[\p{Default_Ignorable_Code_Point}\uFFF9-\uFFFB]/u;
const EMOJI_RE = /\p{Emoji}/u;
const PICTO_RE = /\p{Extended_Pictographic}/u;
const SKIN_TONE_RE = /[\u{1F3FB}-\u{1F3FF}]/u;
const IVS_RE = /[\u{E0100}-\u{E01EF}]/u;
const HAN_RE = /\p{Script=Han}/u;
const LETTER_RE = /\p{L}/u;
const MARK_RE = /\p{M}/u;
const ZWNJ_SCRIPT_RE =
  /[\p{Script_Extensions=Arabic}\p{Script_Extensions=Syriac}\p{Script_Extensions=Devanagari}\p{Script_Extensions=Bengali}\p{Script_Extensions=Gurmukhi}\p{Script_Extensions=Gujarati}\p{Script_Extensions=Oriya}\p{Script_Extensions=Tamil}\p{Script_Extensions=Telugu}\p{Script_Extensions=Kannada}\p{Script_Extensions=Malayalam}\p{Script_Extensions=Sinhala}]/u;
const BLACK_FLAG = "\u{1F3F4}";
/**
 * The only tag sequences kept after 🏴: England, Scotland, Wales (the RGI subdivision flags), with
 * their CANCEL TAG. An open "any tag letters" rule would let hidden words ride behind a black flag.
 */
const FLAG_TAG_SEQUENCES = ["gbeng", "gbsct", "gbwls"].map(
  (code) => String.fromCodePoint(...Array.from(code, (ch) => 0xe0000 + ch.charCodeAt(0)), 0xe007f),
);

/**
 * Drops default-ignorable code points, except where they are needed to compose the right glyphs:
 * VS15 / VS16 right after an emoji, a ZWJ between two pictographs (👨‍👩‍👧), an ideographic variation
 * selector right after a Han character (葛󠄀), the tag sequence of a known subdivision flag (🏴󠁧󠁢󠁳󠁣󠁴󠁿), and a
 * ZWNJ between an Arabic / Indic letter or mark and an Arabic / Indic letter (می‌خواهم). No
 * lookbehind, so the shared module still parses on older mobile browsers.
 */
function stripInvisible(value: string): string {
  if (!IGNORABLE_RE.test(value)) return value;
  const points = Array.from(value);
  let out = "";
  let last = "";
  for (let i = 0; i < points.length; i++) {
    const c = points[i]!;
    if (c === BLACK_FLAG) {
      const tags = points.slice(i + 1, i + 7).join("");
      if (FLAG_TAG_SEQUENCES.includes(tags)) {
        out += c + tags;
        last = c;
        i += 6;
        continue;
      }
    }
    if (IGNORABLE_RE.test(c)) {
      const next = points[i + 1] ?? "";
      const keep =
        ((c === "\uFE0E" || c === "\uFE0F") && last !== "" && EMOJI_RE.test(last)) ||
        (c === "\u200D" && (PICTO_RE.test(last) || SKIN_TONE_RE.test(last) || last === "\uFE0F") &&
          PICTO_RE.test(next)) ||
        (IVS_RE.test(c) && HAN_RE.test(last)) ||
        (c === "\u200C" && (LETTER_RE.test(last) || MARK_RE.test(last)) && ZWNJ_SCRIPT_RE.test(last) &&
          LETTER_RE.test(next) && ZWNJ_SCRIPT_RE.test(next));
      if (!keep) continue;
    }
    out += c;
    last = c;
  }
  return out;
}

/** §3.1 steps 3-6: one safe plain line. */
function plainLine(value: string): string {
  return stripInvisible(value.replace(CONTROL_RE, " "))
    .replace(/\[/g, "\uFF3B")
    .replace(/\]/g, "\uFF3D")
    .replace(/\s+/g, " ")
    .trim();
}

function cutCodePoints(value: string, max: number): string {
  const points = Array.from(value);
  if (points.length <= max) return value;
  // The cut can split a flag's tag sequence or leave a joiner without its right-hand side.
  return stripInvisible(points.slice(0, max).join("")).trimEnd() + ELLIPSIS;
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

/**
 * Quote the composer should hold after "restore draft" on a failed row (§6.8): exactly the failed
 * payload's quote, or none. A refused quote (`quote_unavailable`) is never restored.
 */
export function restoredQuoteFor(failed: { quote?: ChatQuote; errorCode?: string }): ChatQuote | undefined {
  if (!failed.quote || failed.errorCode === "quote_unavailable") return undefined;
  return copyChatQuote(failed.quote);
}

/** Explicit four-key copy (never spread untrusted objects into views). */
export function copyChatQuote(q: ChatQuote): ChatQuote {
  return { messageId: q.messageId, role: q.role, at: q.at, snippet: q.snippet };
}
