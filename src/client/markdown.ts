// Zero-dependency, XSS-safe Markdown -> DOM renderer for the 原文 sheet, side reader and agent chat.
// Builds DOM strictly via document.createElement / createTextNode (NEVER innerHTML or insertAdjacentHTML).

import { sanitizeHttpUrl, trimUrlTail } from "../shared/links";
import { t } from "./i18n";

const ESCAPABLE = new Set(["\\", "`", "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "-", ".", "!", "|", "~", "<", ">"]);
// Test the original token before URL parsing can silently strip controls.
const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]|%(?:25)*(?:[01][\da-f]|7f|c2%[89][\da-f])/i;

function markdownHref(target: string): string | null {
  return URL_CONTROL_RE.test(target) ? null : sanitizeHttpUrl(target);
}

const ITEM_LINK_RE = /^\s*item:(\d+)\s*$/i;
const ANGLE_URL_AT_RE = /^<(https?:\/\/[^\s<>]+)>/i;
const ANGLE_DANGEROUS_AT_RE = /^<((?:javascript|data|vbscript|file):[^\s<>]+)>/i;

const ASCII_WORD_RE = /[A-Za-z0-9_]/;
const ASCII_ALNUM_RE = /[A-Za-z0-9]/;
const ASCII_DIGIT_RE = /[0-9]/;
const ASCII_LETTER_RE = /[A-Za-z]/;
// Digits wrapped whole in `**` right after a word ("Step**1**", "Phase**2**完了"): the closing run
// ends the word, so it is bold rather than an exponent. "x**2**y" (an ASCII word goes on) is not.
const WORD_DIGITS_BOLD_RE = /[0-9]+\*\*(?![*A-Za-z0-9])/y;
const SPACE_RE = /\s/;
const PUNCT_RE = /[\p{P}\p{S}]/u;
const NON_CONTENT_PUNCT_RE = /\p{P}/u;
// Japanese puts no spaces around emphasis ("これは**「重要」**です"), so kana, kanji and full-width
// punctuation or brackets beside a delimiter run count as a boundary, like a space or punctuation.
const JA_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
// Bold right after an opening bracket or quote starts there ("「**括弧**」"); right before a closing
// one it ends there. So a run beside a bracket never takes the other role.
const OPEN_PUNCT_RE = /[\p{Ps}\p{Pi}]/u;
const CLOSE_PUNCT_RE = /[\p{Pe}\p{Pf}]/u;
const UNDERSCORE_OPEN_PREV_RE = /[\s([（「『【〈《"']/;
const UNDERSCORE_CLOSE_NEXT_RE = /[\s.,;:!?)\]）」「』】〉》、。"'/]/;
const BARE_URL_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/iy;
const ITEM_REF_RE = /item:(\d+)\b/y;

const FOOTNOTE_REF_RE = /\[\^([^\]\s^[]{1,32})\]/y;
const FOOTNOTE_DEF_RE = /^ {0,3}\[\^([^\]\s^[]{1,32})\]:[ \t]?(.*)$/;

/** Footnotes of the block being rendered: definitions by label, numbered in order of first use. */
interface Footnotes {
  defs: Map<string, string>;
  order: string[];
  number(label: string): number;
}
// Set only while renderMarkdownBlock runs (synchronous), so inline-only surfaces never see it.
let footnotes: Footnotes | null = null;

const MAX_INLINE_DEPTH = 6;
const MAX_BLOCK_DEPTH = 8;
// Emphasis nested deeper than this keeps its markers as characters, so a hostile run of thousands of
// nested "**" or "~~" never builds a deep DOM (layout cost, renderer crash) or a deep call stack.
const MAX_EMPHASIS_DEPTH = 8;

interface InlineOptions {
  chat?: boolean;
  allowLinks?: boolean;
  depth?: number;
  /** Render a soft line break ("\n") as <br> instead of keeping it as text. */
  brElements?: boolean;
}

/** Counts consecutive copies of `ch` starting at `pos`. */
function runLength(s: string, pos: number, ch: string): number {
  let n = 0;
  while (pos + n < s.length && s[pos + n] === ch) n++;
  return n;
}

/** Finds an exact `count`-backtick closing fence starting at `from`. */
function findClosingBackticks(s: string, from: number, count: number): number {
  let i = from;
  while (i < s.length) {
    if (s[i] === "`") {
      const n = runLength(s, i, "`");
      if (n === count) return i;
      i += n;
      continue;
    }
    i++;
  }
  return -1;
}

/**
 * Closing backticks with a memo of failed searches: once no `count`-run closes after `from`, none
 * closes after any later start either, so a text full of stray backticks is scanned once per length.
 */
function backtickCloser(s: string): (from: number, count: number) => number {
  const failedFrom = new Map<number, number>();
  return (from, count) => {
    const failed = failedFrom.get(count);
    if (failed !== undefined && from >= failed) return -1;
    const close = findClosingBackticks(s, from, count);
    if (close === -1) failedFrom.set(count, from);
    return close;
  };
}

interface LinkTables {
  /** "[" index -> its matching "]" on the same line (outside code spans and escapes). */
  bracket: Map<number, number>;
  /** "(" index -> its matching ")" on the same line (outside escapes). */
  paren: Map<number, number>;
}

/** Matches every bracket and parenthesis in one pass, so finding a link is O(1) per "[". */
function linkTables(s: string, closeTicks: (from: number, count: number) => number): LinkTables {
  const bracket = new Map<number, number>();
  const paren = new Map<number, number>();
  const brackets: number[] = [];
  const parens: number[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "\n") {
      brackets.length = 0;
      parens.length = 0;
    } else if (ch === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1]!)) {
      i += 2;
      continue;
    } else if (ch === "`") {
      // Brackets inside a code span never delimit a label; parentheses in a target are plain text.
      const ticks = runLength(s, i, "`");
      const close = closeTicks(i + ticks, ticks);
      if (close !== -1) {
        for (let k = i + ticks; k < close; k++) {
          if (s[k] === "\n") parens.length = 0;
          else if (s[k] === "\\" && k + 1 < close && ESCAPABLE.has(s[k + 1]!)) k++;
          else if (s[k] === "(") parens.push(k);
          else if (s[k] === ")" && parens.length) paren.set(parens.pop()!, k);
        }
        i = close + ticks;
        continue;
      }
      i += ticks;
      continue;
    } else if (ch === "[") brackets.push(i);
    else if (ch === "]" && brackets.length) bracket.set(brackets.pop()!, i);
    else if (ch === "(") parens.push(i);
    else if (ch === ")" && parens.length) paren.set(parens.pop()!, i);
    i++;
  }
  return { bracket, paren };
}

/** Parses `[label](target)` at `start` (`s[start] === "["`), with nested brackets and parentheses. */
function matchMarkdownLink(
  s: string,
  start: number,
  tables: LinkTables,
): { label: string; target: string; end: number } | null {
  const labelEnd = tables.bracket.get(start);
  if (labelEnd === undefined || s[labelEnd + 1] !== "(") return null;
  const close = tables.paren.get(labelEnd + 1);
  if (close === undefined) return null;
  const target = s.slice(labelEnd + 2, close);
  if (!target) return null;
  return { label: s.slice(start + 1, labelEnd), target, end: close + 1 };
}

function makeSafeLink(href: string, labelNode?: (a: HTMLAnchorElement) => void, plainText?: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = "inline-link orig-md-link";
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.setAttribute("data-testid", "inline-link");
  a.title = href;
  if (labelNode) labelNode(a);
  else a.textContent = plainText ?? href;
  return a;
}

function makeItemRef(itemId: string, label: string, depth: number): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.className = "orig-md-item-ref";
  chip.dataset.itemId = itemId;
  const idEl = document.createElement("span");
  idEl.className = "orig-md-item-id";
  idEl.textContent = `#${itemId}`;
  chip.appendChild(idEl);

  const trimmed = label.trim();
  if (trimmed && trimmed !== `#${itemId}` && trimmed !== `item:${itemId}`) {
    const titleEl = document.createElement("span");
    titleEl.className = "orig-md-item-title";
    renderInlineInto(titleEl, trimmed, { allowLinks: false, depth: depth + 1 });
    chip.appendChild(titleEl);
  }
  return chip;
}

// ---------------------------------------------------------------------------
// Emphasis: CommonMark delimiter runs and the "process emphasis" matching
// ---------------------------------------------------------------------------

/** One piece of an inline line: text, a finished node, a soft break, a delimiter run, or emphasis. */
interface Inline {
  kind: "text" | "node" | "br" | "delim" | "wrap";
  text: string;
  prev: Inline | null;
  next: Inline | null;
  node?: Node;
  tag?: "strong" | "em" | "del";
  first?: Inline | null;
  /** The delimiters an emphasis used ("**", "_", "~~"), written back when it nests too deep. */
  marker?: string;
  // Delimiter runs ("*", "**", "_", "~~"): what is left unmatched, and the delimiter stack links.
  ch?: string;
  count?: number;
  orig?: number;
  pos?: number;
  canOpen?: boolean;
  canClose?: boolean;
  /** Opens or closes only thanks to full-width punctuation just inside (see delimiterFlags). */
  weakOpen?: boolean;
  weakClose?: boolean;
  below?: Inline | null;
  above?: Inline | null;
}

/** Whether the `**` at `i` is right after an ASCII letter and wraps only digits ("Step**1**"). */
function wordDigitsBold(text: string, i: number, n: number, ch: string): boolean {
  if (ch !== "*" || n !== 2 || i === 0 || !ASCII_LETTER_RE.test(text[i - 1]!)) return false;
  WORD_DIGITS_BOLD_RE.lastIndex = i + n;
  return WORD_DIGITS_BOLD_RE.test(text);
}

/** The character before `i` and the one at `i`, whole code points ("" at either end). */
function charBefore(s: string, i: number): string {
  if (i <= 0) return "";
  const low = s.charCodeAt(i - 1);
  if (low >= 0xdc00 && low <= 0xdfff && i >= 2) {
    const high = s.charCodeAt(i - 2);
    if (high >= 0xd800 && high <= 0xdbff) return s.slice(i - 2, i);
  }
  return s[i - 1]!;
}
function charAtPoint(s: string, i: number): string {
  return i < s.length ? String.fromCodePoint(s.codePointAt(i)!) : "";
}

const isSpaceChar = (c: string) => c === "" || SPACE_RE.test(c);
const isPunctChar = (c: string) => c !== "" && PUNCT_RE.test(c);
const isBoundaryChar = (c: string) => isSpaceChar(c) || isPunctChar(c) || JA_RE.test(c);

interface DelimiterFlags {
  canOpen: boolean;
  canClose: boolean;
  weakOpen: boolean;
  weakClose: boolean;
}

/**
 * Whether a run of `len` copies of `ch` between `prev` and `next` may open and/or close emphasis.
 * CommonMark flanking (no space just inside the delimiter; punctuation inside only with a boundary
 * outside), where Japanese text counts as a boundary and a bracket fixes the direction. As in the
 * CJK-friendly extension of CommonMark, full-width punctuation or a bracket just inside the run
 * needs no boundary outside, so "**結論：**A案" and "API**「推奨」**です" are bold.
 *
 * A `**` (or longer) run right before an ASCII digit, after an ASCII letter, digit or closing
 * bracket ("2**10", "x**2", "f(x)**2"), is an exponent and stays a character, unless `wordDigits`
 * says the digits after it are bold-wrapped right after a word ("Step**1**"). Any other `**` may
 * sit inside a word as in CommonMark ("**10**GB", "**API**s", "foo**bar**"). A single `*` inside a
 * word, a path or a product ("a*b", "/api/*", "2*3") is never italic.
 */
function delimiterFlags(ch: string, len: number, prev: string, next: string, wordDigits = false): DelimiterFlags {
  const strict = flankingFlags(ch, len, prev, next, false, wordDigits);
  const cjk = flankingFlags(ch, len, prev, next, true, wordDigits);
  return {
    canOpen: cjk.canOpen,
    canClose: cjk.canClose,
    weakOpen: cjk.canOpen && !strict.canOpen,
    weakClose: cjk.canClose && !strict.canClose,
  };
}

function flankingFlags(
  ch: string,
  len: number,
  prev: string,
  next: string,
  cjkInside: boolean,
  wordDigits: boolean,
): { canOpen: boolean; canClose: boolean } {
  const left = !isSpaceChar(next) && (!isPunctChar(next) || isBoundaryChar(prev) || (cjkInside && JA_RE.test(next)))
    && !CLOSE_PUNCT_RE.test(next);
  const right = !isSpaceChar(prev) && (!isPunctChar(prev) || isBoundaryChar(next) || (cjkInside && JA_RE.test(prev)))
    && !OPEN_PUNCT_RE.test(prev);
  if (ch === "*") {
    if (len >= 2 && !wordDigits && ASCII_DIGIT_RE.test(next) && (ASCII_ALNUM_RE.test(prev) || prev === ")" || prev === "]")) {
      return { canOpen: false, canClose: false };
    }
    if (len === 1) {
      // A single star in a path, glob or product (/api/*, *.ts, 2*3) is never italic.
      return {
        canOpen: left && !ASCII_ALNUM_RE.test(prev) && prev !== "/" && prev !== "\\" && next !== "/" && next !== ".",
        canClose: right && !ASCII_ALNUM_RE.test(next) && prev !== "/" && prev !== "\\",
      };
    }
    return { canOpen: left, canClose: right };
  }
  if (ch === "_") {
    // Never inside identifiers (CONTACT_KV, 0001_leads.sql, FOO__BAR).
    const canOpen = left && (!right || isBoundaryChar(prev));
    const canClose = right && (!left || isBoundaryChar(next));
    if (len === 1) {
      return {
        canOpen: canOpen && (prev === "" || UNDERSCORE_OPEN_PREV_RE.test(prev)),
        canClose: canClose && (next === "" || UNDERSCORE_CLOSE_NEXT_RE.test(next)),
      };
    }
    return { canOpen: canOpen && !ASCII_WORD_RE.test(prev), canClose: canClose && !ASCII_WORD_RE.test(next) };
  }
  return { canOpen: left, canClose: right };
}

function unlinkInline(n: Inline): void {
  if (n.prev) n.prev.next = n.next;
  if (n.next) n.next.prev = n.prev;
}

function unlinkDelimiter(d: Inline): void {
  if (d.below) d.below.above = d.above ?? null;
  if (d.above) d.above.below = d.below ?? null;
}

/**
 * CommonMark's "process emphasis": each closer takes the nearest compatible opener below it;
 * delimiters in between become plain text. `floors` remembers where a failed search ended, so the
 * whole pass is linear in the number of delimiter runs.
 */
function processEmphasis(bottom: Inline | null, between: Between): void {
  const floors = new Map<string, Inline | null>();
  let closer = bottom;
  while (closer) {
    if (!closer.canClose) {
      closer = closer.above ?? null;
      continue;
    }
    const key = closer.ch! + (closer.canOpen ? "1" : "0") + (closer.weakClose ? "w" : "") + (closer.orig! % 3);
    const floor = floors.get(key) ?? null;
    let opener = closer.below ?? null;
    let use = 0;
    while (opener && opener !== floor) {
      if (opener.ch === closer.ch && opener.canOpen) {
        use = matchLength(opener, closer, between);
        if (use) break;
      }
      opener = opener.below ?? null;
    }
    if (opener && use === -1) {
      // A separator such as "Note**：**": both runs stay characters and leave the stack, so neither
      // pairs later with a far-off run ("Note**：**以下を確認。**必須**" bolds only "必須").
      const above = closer.above ?? null;
      unlinkDelimiter(opener);
      unlinkDelimiter(closer);
      closer = above;
      continue;
    }
    if (!opener || !use) {
      floors.set(key, closer.below ?? null);
      const above = closer.above ?? null;
      if (!closer.canOpen) unlinkDelimiter(closer);
      closer = above;
      continue;
    }

    // `text` is rebuilt from `count` once, when the line is written out (a run of thousands of
    // stars is matched two at a time).
    opener.count! -= use;
    closer.count! -= use;
    const wrap: Inline = {
      kind: "wrap",
      text: "",
      tag: closer.ch === "~" ? "del" : use === 2 ? "strong" : "em",
      first: null,
      marker: closer.ch!.repeat(use),
      prev: opener,
      next: closer,
    };
    if (opener.next !== closer) {
      wrap.first = opener.next;
      wrap.first!.prev = null;
      closer.prev!.next = null;
    }
    opener.next = wrap;
    closer.prev = wrap;
    opener.above = closer;
    closer.below = opener;
    if (opener.count === 0) {
      unlinkInline(opener);
      unlinkDelimiter(opener);
    }
    if (closer.count === 0) {
      const above = closer.above ?? null;
      unlinkInline(closer);
      unlinkDelimiter(closer);
      closer = above;
    }
  }
}

/** Facts about the source text between two delimiter runs, each answered in O(1). */
interface Between {
  /** Any "_" in `text[from, to)`. */
  underscore(from: number, to: number): boolean;
  /** Anything but spaces, punctuation and "~" in `text[from, to)`. */
  content(from: number, to: number): boolean;
}

/**
 * How many delimiters `opener` and `closer` can use together: 0 when they cannot pair, and -1 when
 * both are a separator that must stay characters.
 */
function matchLength(opener: Inline, closer: Inline, between: Between): number {
  if (closer.ch === "~") return opener.count === 2 && closer.count === 2 ? 2 : 0;
  // CommonMark's rule of three keeps "*foo**bar*" from pairing the wrong runs.
  if ((closer.canOpen || opener.canClose) && closer.orig! % 3 !== 0 && (opener.orig! + closer.orig!) % 3 === 0) return 0;
  const use = opener.count! >= 2 && closer.count! >= 2 ? 2 : 1;
  // A single-underscore emphasis never spans another underscore (_private_helper_).
  if (closer.ch === "_" && use === 1 && between.underscore(opener.pos! + opener.orig!, closer.pos!)) return 0;
  // A run that opens or closes only thanks to full-width punctuation inside ("、**3件") never wraps
  // punctuation alone, so a stray space-padded "** 要点 **、**3件**" keeps "3件" bold. A weak opener
  // whose nearest partner wraps punctuation alone ("Step**：**", "OK**！**") is a separator: -1.
  if ((opener.weakOpen || closer.weakClose) && !between.content(opener.pos! + opener.orig!, closer.pos!)) {
    return opener.weakOpen ? -1 : 0;
  }
  return use;
}

/**
 * Writes the matched inline list into `root` without recursion. Emphasis deeper than
 * MAX_EMPHASIS_DEPTH is written as its markers and contents, so no character is ever lost.
 */
function emitInline(first: Inline | null, root: Node, brElements: boolean): void {
  interface Frame { n: Inline | null; parent: Node; depth: number; after: string }
  const stack: Frame[] = [];
  let frame: Frame = { n: first, parent: root, depth: 0, after: "" };
  let buf = "";
  const flush = () => {
    if (buf) frame.parent.appendChild(document.createTextNode(buf));
    buf = "";
  };
  for (;;) {
    const n = frame.n;
    if (!n) {
      buf += frame.after;
      const up = stack.pop();
      if (!up) break;
      // Leaving an element: its text goes in before the walk returns to the outer parent.
      if (up.parent !== frame.parent) flush();
      frame = up;
      continue;
    }
    frame.n = n.next;
    if (n.kind === "text") {
      buf += n.text;
    } else if (n.kind === "delim") {
      buf += n.ch!.repeat(n.count!);
    } else if (n.kind === "br" && !brElements) {
      buf += "\n";
    } else if (n.kind === "br") {
      flush();
      frame.parent.appendChild(document.createElement("br"));
    } else if (n.kind === "node") {
      flush();
      frame.parent.appendChild(n.node!);
    } else if (frame.depth >= MAX_EMPHASIS_DEPTH) {
      buf += n.marker!;
      stack.push(frame);
      frame = { n: n.first ?? null, parent: frame.parent, depth: frame.depth, after: n.marker! };
    } else {
      flush();
      const el = document.createElement(n.tag!);
      if (n.tag === "del") el.className = "orig-md-del";
      frame.parent.appendChild(el);
      stack.push(frame);
      frame = { n: n.first ?? null, parent: el, depth: frame.depth + 1, after: "" };
    }
  }
  flush();
}

/**
 * Inline Markdown into `parent`. Escapes, code spans, links, autolinks, bare URLs and item chips are
 * cut out first as finished pieces, so a `*` inside them is never a delimiter. Emphasis is then
 * matched with CommonMark's rules; an unmatched `*`, `_` or `~` simply stays in the text.
 */
function renderInlineInto(parent: Node, raw: string, opts: InlineOptions = {}): void {
  const text = String(raw ?? "");
  const allowLinks = opts.allowLinks ?? true;
  const chat = opts.chat ?? false;
  const depth = opts.depth ?? 0;
  if (!text) return;
  if (depth >= MAX_INLINE_DEPTH) {
    parent.appendChild(document.createTextNode(text));
    return;
  }

  const closeTicks = backtickCloser(text);
  const tables = allowLinks && text.includes("[") ? linkTables(text, closeTicks) : null;
  // Prefix counts, built on first use: "_" characters and content characters.
  let underscores: Int32Array | null = null;
  let contents: Int32Array | null = null;
  const between: Between = {
    underscore(from, to) {
      if (!underscores) {
        underscores = new Int32Array(text.length + 1);
        for (let k = 0; k < text.length; k++) underscores[k + 1] = underscores[k]! + (text[k] === "_" ? 1 : 0);
      }
      return to > from && underscores[to]! - underscores[from]! > 0;
    },
    content(from, to) {
      if (!contents) {
        contents = new Int32Array(text.length + 1);
        for (let k = 0; k < text.length; k++) {
          const c = text[k]!;
          contents[k + 1] = contents[k]! + (c === "~" || SPACE_RE.test(c) || NON_CONTENT_PUNCT_RE.test(c) ? 0 : 1);
        }
      }
      return to > from && contents[to]! - contents[from]! > 0;
    },
  };

  const head: Inline = { kind: "text", text: "", prev: null, next: null };
  let tail = head;
  let bottom: Inline | null = null;
  let top: Inline | null = null;
  let buf = "";
  const push = (n: Inline) => {
    n.prev = tail;
    tail.next = n;
    tail = n;
  };
  const flush = () => {
    if (buf) push({ kind: "text", text: buf, prev: null, next: null });
    buf = "";
  };
  const pushNode = (node: Node) => {
    flush();
    push({ kind: "node", text: "", node, prev: null, next: null });
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;

    // 1. Backslash escape
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE.has(text[i + 1]!)) {
      buf += text[i + 1]!;
      i += 2;
      continue;
    }

    // 2. Inline code span (`...` or ``...``) — verbatim, highest precedence
    if (ch === "`") {
      const ticks = runLength(text, i, "`");
      const close = closeTicks(i + ticks, ticks);
      if (close !== -1) {
        let content = text.slice(i + ticks, close);
        if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ") && content.trim().length > 0) {
          content = content.slice(1, -1);
        }
        const code = document.createElement("code");
        code.className = "orig-md-code";
        code.textContent = content;
        pushNode(code);
        i = close + ticks;
        continue;
      }
      buf += text.slice(i, i + ticks);
      i += ticks;
      continue;
    }

    // 3b. Footnote reference "[^label]" (block rendering only): a defined label becomes a superscript
    // number. One with no definition stays exactly as written, so no character is lost.
    if (ch === "[" && text[i + 1] === "^" && footnotes) {
      FOOTNOTE_REF_RE.lastIndex = i;
      const ref = FOOTNOTE_REF_RE.exec(text);
      if (ref && text[i + ref[0].length] !== "(") {
        const n = footnotes.number(ref[1]!);
        if (n) {
          const sup = document.createElement("sup");
          sup.className = "md-fn-ref";
          sup.setAttribute("aria-label", t("markdown.footnoteRef", { n }));
          sup.textContent = String(n);
          pushNode(sup);
          i += ref[0].length;
          continue;
        }
      }
    }

    // 3a. Image syntax "![alt](https://...)": no external image is ever loaded. A safe target becomes
    // an ordinary link (labelled by its alt text, or the URL); anything else falls through to 3.
    if (ch === "!" && text[i + 1] === "[" && tables) {
      const link = matchMarkdownLink(text, i + 1, tables);
      const safeHref = link && !ITEM_LINK_RE.test(link.target) ? markdownHref(link.target) : null;
      if (link && safeHref) {
        const labelText = link.label.trim();
        const a = makeSafeLink(safeHref, (anchor) => {
          // A small picture mark, named "画像" / "Image" for screen readers, before the label.
          const mark = document.createElement("span");
          mark.className = "md-image-mark";
          mark.setAttribute("role", "img");
          mark.setAttribute("aria-label", t("markdown.image"));
          anchor.appendChild(mark);
          if (labelText) renderInlineInto(anchor, labelText, { allowLinks: false, depth: depth + 1 });
          else anchor.appendChild(document.createTextNode(safeHref));
          keepWithFirstWord(anchor, mark);
        });
        a.classList.add("md-image-link");
        pushNode(a);
        i = link.end;
        continue;
      }
    }

    // 3. Markdown links & Orca item links: [label](target)
    if (ch === "[" && tables) {
      const link = matchMarkdownLink(text, i, tables);
      if (link) {
        const itemMatch = link.target.match(ITEM_LINK_RE);
        if (itemMatch) {
          pushNode(makeItemRef(itemMatch[1]!, link.label, depth));
          i = link.end;
          continue;
        }
        const safeHref = markdownHref(link.target);
        if (safeHref) {
          const labelText = link.label.trim();
          pushNode(makeSafeLink(safeHref, (anchor) => {
            if (labelText) renderInlineInto(anchor, labelText, { allowLinks: false, depth: depth + 1 });
            else anchor.textContent = safeHref;
          }));
        } else if (!chat && !/^\s*(?:javascript|data|vbscript|file):/i.test(link.target)) {
          // Keep unsupported references visible in the original document.
          buf += text.slice(i, link.end);
        } else {
          // Consume the whole invalid target. Never autolink an embedded HTTP substring
          // or expose a rejected local attachment destination.
          buf += link.label;
        }
        i = link.end;
        continue;
      }
    }

    // 4. Angle-bracket autolinks: <https://...> or dangerous <javascript:...>
    if (ch === "<" && allowLinks) {
      const slice = text.slice(i, i + 4096);
      const safeAngle = slice.match(ANGLE_URL_AT_RE);
      if (safeAngle) {
        const safeHref = markdownHref(safeAngle[1]!);
        if (safeHref) {
          pushNode(makeSafeLink(safeHref, undefined, safeAngle[1]!));
          i += safeAngle[0].length;
          continue;
        }
      }
      const badAngle = slice.match(ANGLE_DANGEROUS_AT_RE);
      if (badAngle) {
        // Keep inert plain text, no <a>
        buf += badAngle[0];
        i += badAngle[0].length;
        continue;
      }
    }

    // 5. Bare http(s) URLs, cut out before emphasis so a `*` inside a URL is never touched.
    // Trailing punctuation (including "*", "~~") is left outside, as in GFM: "**https://a.example**".
    if ((ch === "h" || ch === "H") && allowLinks && (i === 0 || !ASCII_ALNUM_RE.test(text[i - 1]!))) {
      BARE_URL_RE.lastIndex = i;
      const bareMatch = BARE_URL_RE.exec(text);
      if (bareMatch) {
        let urlText = trimUrlTail(bareMatch[0]);
        while (urlText.endsWith("~~")) urlText = urlText.slice(0, -2);
        // Do not link just the prefix of a control-split bare URL. A soft line break ("\n") after
        // the URL is a line end, not a control split.
        const next = text[i + bareMatch[0].length] ?? "";
        const safeHref = next !== "\n" && URL_CONTROL_RE.test(next) ? null : markdownHref(urlText);
        if (safeHref && urlText.length > 0) {
          pushNode(makeSafeLink(safeHref, undefined, urlText));
          i += urlText.length;
          continue;
        }
      }
    }

    if (chat && allowLinks && ch === "i" && (i === 0 || !ASCII_WORD_RE.test(text[i - 1]!))) {
      ITEM_REF_RE.lastIndex = i;
      const ref = ITEM_REF_RE.exec(text);
      if (ref) {
        pushNode(makeItemRef(ref[1]!, "", depth));
        i += ref[0].length;
        continue;
      }
    }

    // 6. Delimiter runs for emphasis (*, _), bold (**, __) and strikethrough (~~)
    if (ch === "*" || ch === "_" || ch === "~") {
      const n = runLength(text, i, ch);
      const flags = ch === "~" && n !== 2
        ? { canOpen: false, canClose: false, weakOpen: false, weakClose: false }
        : delimiterFlags(ch, n, charBefore(text, i), charAtPoint(text, i + n), wordDigitsBold(text, i, n, ch));
      if (flags.canOpen || flags.canClose) {
        flush();
        const d: Inline = {
          kind: "delim",
          text: text.slice(i, i + n),
          prev: null,
          next: null,
          ch,
          count: n,
          orig: n,
          pos: i,
          canOpen: flags.canOpen,
          canClose: flags.canClose,
          weakOpen: flags.weakOpen,
          weakClose: flags.weakClose,
          below: top,
          above: null,
        };
        push(d);
        if (top) top.above = d;
        else bottom = d;
        top = d;
      } else {
        buf += text.slice(i, i + n);
      }
      i += n;
      continue;
    }

    // 7. Soft line break inside a paragraph (counts as a space next to delimiters)
    if (ch === "\n") {
      flush();
      push({ kind: "br", text: "", prev: null, next: null });
      i++;
      continue;
    }

    buf += ch;
    i++;
  }
  flush();

  processEmphasis(bottom, between);
  emitInline(head, parent, opts.brElements ?? false);
}

/** Renders inline Markdown tokens into `parent` (strictly DOM APIs, zero innerHTML). */
export function renderMarkdownInline(parent: HTMLElement, raw: string): void {
  renderInlineInto(parent, raw, { allowLinks: true, depth: 0 });
}

// A heading marker that a flattened preview keeps: any "#".."######" at the very start, or a run of
// two to six mid-line ("まとめ ### 補足"). "C#", "#12" and a lone " # " stay as written.
const PREVIEW_HEADING_RE = /(^|\s)(#{1,6})(?=\s)/g;
// A link cut inside its target at the end ("[label](item:1"), and one whose start was cut off
// ("label](item:1)"). Only the link syntax goes; the label words stay.
const PREVIEW_CUT_LINK_END_RE = /\[([^[\]]*)\]\([^()\s]*$/;
const PREVIEW_CUT_LINK_START_RE = /^([^[\]]*)\]\([^()\s]*\)/;

/** Same length as `s`, with escapes and code spans (closed or cut off) blanked out. */
function maskInlineCode(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] === "\\" && i + 1 < s.length) {
      out += "\u0001\u0001";
      i += 2;
      continue;
    }
    if (s[i] === "`") {
      const ticks = runLength(s, i, "`");
      const close = findClosingBackticks(s, i + ticks, ticks);
      const end = close === -1 ? s.length : close + ticks;
      out += "\u0001".repeat(end - i);
      i = end;
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

/** Drops heading markers outside code spans; everything else stays as written. */
function dropHeadingMarkers(s: string): string {
  let out = "";
  let last = 0;
  for (const m of maskInlineCode(s).matchAll(PREVIEW_HEADING_RE)) {
    if (m.index! > 0 && m[2]!.length < 2) continue;
    const at = m.index! + m[1]!.length;
    out += s.slice(last, at);
    last = at + m[2]!.length;
  }
  return out + s.slice(last);
}

/** Drops the link syntax a cut left at either end of a preview; the label words stay. */
function dropCutLinks(s: string): string {
  let text = s;
  const end = PREVIEW_CUT_LINK_END_RE.exec(maskInlineCode(text));
  if (end) text = text.slice(0, end.index) + text.slice(end.index + 1, end.index + 1 + end[1]!.length);
  const start = PREVIEW_CUT_LINK_START_RE.exec(maskInlineCode(text));
  if (start) text = text.slice(0, start[1]!.length) + text.slice(start[0].length);
  return text;
}

/** Backtick count of a code span left open at the end of `s` (0 when every span closes). */
function openCodeTicks(s: string): number {
  let i = 0;
  while (i < s.length) {
    if (s[i] === "\\" && i + 1 < s.length) {
      i += 2;
      continue;
    }
    if (s[i] === "`") {
      const ticks = runLength(s, i, "`");
      const close = findClosingBackticks(s, i + ticks, ticks);
      if (close === -1) return ticks;
      i = close + ticks;
      continue;
    }
    i++;
  }
  return 0;
}

const CUT_MARK_RE = /\*+|~+/g;

/**
 * Ends a preview Orca cut at its fixed length: an ellipsis marks the cut, and every emphasis
 * (`*`, `**`, `***`), strike or code span the cut left open is closed after it, innermost first, so
 * its words keep their style and no stray `*` or backtick shows. Whether a run opens or closes is
 * the inline renderer's own rule (`delimiterFlags`), so a run it keeps as a character ("2 * 3",
 * "~~）") is never counted. A mark at the very end that closes nothing (half of a cut pair) is dropped.
 */
function closeCutPreview(s: string): { text: string; closers: string[] } {
  let text = s.trimEnd();
  if (!text) return { text, closers: [] };
  const ticks = openCodeTicks(text);
  const masked = maskInlineCode(text);
  const open: string[] = [];
  let dropFrom = -1;
  for (const m of masked.matchAll(CUT_MARK_RE)) {
    const run = m[0];
    const at = m.index!;
    const ch = run[0]!;
    // Only a pair strikes through; one `~` or three and more stay as written (one at the end is
    // still half of a cut pair).
    if (ch === "~" && run.length !== 2) {
      if (at + run.length === text.length && run.length === 1) dropFrom = at;
      continue;
    }
    const prev = charBefore(text, at);
    const next = charAtPoint(text, at + run.length);
    const flags = delimiterFlags(ch, run.length, prev, next, ch === "*" && wordDigitsBold(text, at, run.length, ch));
    if (next === "") {
      // At the cut: closes the innermost open span only when it is exactly as long; anything else
      // there is half of a pair the cut split ("**太字*"), dropped.
      if (flags.canClose && open.at(-1) === run) open.pop();
      else if (run.length < 4) dropFrom = at;
      continue;
    }
    let left = run.length;
    if (flags.canClose) {
      // Closes what it can, innermost first ("***a** b" leaves "*" open).
      while (left > 0 && open.length && open.at(-1)![0] === ch) {
        const top = open.pop()!;
        const use = Math.min(top.length, left);
        left -= use;
        if (top.length > use) {
          open.push(ch.repeat(top.length - use));
          break;
        }
      }
    }
    if (left && flags.canOpen && left < 4) open.push(ch.repeat(left));
  }
  if (!ticks && dropFrom >= 0) text = text.slice(0, dropFrom).trimEnd();
  return { text: text + "\u2026", closers: [...(ticks ? ["`".repeat(ticks)] : []), ...open.reverse()] };
}

// Where a flattened preview's lines most likely began. A list item ("- ", "* ", "+ ", "1. ") or a
// heading ("## ") right after a space: Orca turns every line break into one.
// Sticky (`y`): matched at a given position without copying the rest of the line, so a long
// preview with many spaces stays linear.
const FLAT_LIST_RE = /(?:([-*+])|(\d{1,3})([.)]))[ \t]+(?=\S)/y;
const FLAT_HEADING_RE = /(#{1,6})[ \t]+(?=\S)/y;
// Japanese (kana, kanji, full-width forms and punctuation): written without spaces, so a space
// between two of them was a line break.
const FLAT_CJK_RE = /[\u3000-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
// A sentence or a lead-in ends here: what follows a space may start a new line.
const FLAT_END_RE = /[。！？.!?:：]/;
// What a list may follow on the same flattened line: a sentence end, a closing bracket or Japanese.
const FLAT_BEFORE_LIST_RE = /[。！？.!?:：;；)\]）」』】〕]/;

/**
 * Whether another item of the same flattened list follows `from`: " - " (the same bullet) for a
 * bullet list, " 2. " (the same delimiter) for a numbered one.
 */
function nextItemFollows(masked: string, from: number, kind: "ul" | "ol", mark: string, delim: string): boolean {
  const next = kind === "ul" ? mark : "2" + delim;
  for (let at = masked.indexOf(" " + next, from); at >= 0; at = masked.indexOf(" " + next, at + 1)) {
    const after = masked.slice(at + 1 + next.length, at + 3 + next.length);
    if (/^[ \t]\S/.test(after)) return true;
  }
  return false;
}

interface FlatLine {
  kind: "p" | "h" | "ul" | "ol";
  /** The line's words without its list or heading marker. */
  text: string;
  /** The list marker as written ("-", "1."), for list items. */
  mark?: string;
}

/**
 * Splits one line Orca flattened back into the lines it most likely had: a list item starts at a
 * list marker after a sentence end or Japanese (or at the next marker of the same list), a heading
 * at "## " (or "# " after a sentence end), and inside a list a space between two Japanese
 * characters ends the item. Code spans are never split. A text with nothing to split stays one line.
 */
function splitFlatLine(s: string): FlatLine[] {
  const masked = maskInlineCode(s);
  const lines: FlatLine[] = [];
  let list: { kind: "ul" | "ol"; mark: string; n: number; delim: string } | null = null;
  let cur: FlatLine = { kind: "p", text: "" };
  let from = 0;
  /** Opens a list item or heading at `at` (after the character `p`): where its words start, or -1. */
  const startAt = (at: number, p: string): number => {
    FLAT_HEADING_RE.lastIndex = at;
    const heading = FLAT_HEADING_RE.exec(masked);
    if (heading && (at === 0 || heading[1]!.length >= 2 || FLAT_END_RE.test(p))) {
      list = null;
      cur = { kind: "h", text: "" };
      return at + heading[0].length;
    }
    FLAT_LIST_RE.lastIndex = at;
    const item = FLAT_LIST_RE.exec(masked);
    if (item) {
      const kind = item[1] ? "ul" : "ol";
      const n = item[2] ? Number(item[2]) : 0;
      const delim = item[3] ?? "";
      const next = list !== null && list.kind === kind &&
        (kind === "ul" ? list.mark === item[1] : n === list.n + 1 && delim === list.delim);
      // Right after Japanese with no sentence end ("東京 - 大阪"), a lone marker may be words: it
      // starts a list only when the same list's next item follows.
      const first = list === null && (kind === "ul" || n === 1 || at === 0) &&
        (at === 0 || FLAT_BEFORE_LIST_RE.test(p) || (FLAT_CJK_RE.test(p) && nextItemFollows(masked, at + item[0].length, kind, item[1] ?? "", delim)));
      if (next || first) {
        list = { kind, mark: item[1] ?? "", n, delim };
        cur = { kind, text: "", mark: item[1] ?? item[2]! + delim };
        return at + item[0].length;
      }
    }
    return -1;
  };
  const opened = startAt(0, "");
  if (opened >= 0) from = opened;
  for (const m of masked.matchAll(/[ \t]+/g)) {
    const a = m.index!;
    const b = a + m[0].length;
    if (a < from || b >= masked.length) continue;
    const p = masked[a - 1] ?? "";
    const prev = cur;
    const opens = startAt(b, p);
    let split = opens >= 0;
    // A list item ends where its Japanese runs into the next line's (Japanese has no spaces), and a
    // space between a Japanese sentence end and more Japanese ("です。 ただ") was a line break. Any
    // other space after a sentence end stays: writers put one there too ("完了。 **要点**").
    const japaneseNext = FLAT_CJK_RE.test(masked[b]!);
    const itemEnds = (prev.kind === "ul" || prev.kind === "ol") && FLAT_CJK_RE.test(p) && japaneseNext;
    if (!split && (itemEnds || (/[。！？]/.test(p) && japaneseNext))) {
      list = null;
      cur = { kind: "p", text: "" };
      split = true;
    }
    if (!split) continue;
    lines.push({ ...prev, text: s.slice(from, a) });
    from = opens >= 0 ? opens : b;
  }
  lines.push({ ...cur, text: s.slice(from) });
  return lines.filter((l, i) => l.text.trim() !== "" || l.kind !== "p" || i === lines.length - 1);
}

/** Writes flattened lines back as Markdown: lists and headings set apart from the lines around them. */
function flatLinesMarkdown(lines: readonly FlatLine[]): string {
  let out = "";
  let prev: FlatLine | null = null;
  for (const line of lines) {
    const text = dropHeadingMarkers(line.text).trim();
    const body = line.kind === "ul" || line.kind === "ol" ? line.mark + " " + text : text;
    if (prev) {
      const sameList = (line.kind === "ul" || line.kind === "ol") && prev.kind === line.kind;
      out += sameList || (line.kind === "p" && prev.kind === "p") ? "\n" : "\n\n";
    }
    out += body;
    prev = line;
  }
  return out;
}

/** The element holding the very last words under `root`, where a closing ellipsis belongs. */
function lastLeaf(root: HTMLElement): HTMLElement {
  let el = root;
  for (;;) {
    const nodes = el.childNodes;
    const last = nodes[nodes.length - 1];
    if (!last || !(last as Element).tagName) return el;
    el = last as HTMLElement;
  }
}

/**
 * Renders a bot's chat preview: Orca's `lastSaid`, flattened to a single line and often cut
 * mid-token at either end. Its lines are put back where they most likely were (`splitFlatLine`), so
 * a list reads as a list and no "-", "#" or "**" of a line start shows; a text with nothing to split
 * is one line of inline Markdown only (bold, code, links, item chips) with exactly the reply
 * bubbles' rules. Heading markers and the syntax of a cut link are dropped; when `cut` says Orca cut
 * the end, the preview ends with an ellipsis and closes what the cut left open.
 */
export function renderChatPreview(parent: HTMLElement, raw: string, opts: { cut?: boolean } = {}): void {
  const flat = dropCutLinks(String(raw ?? "").replace(/\r\n?/g, "\n"));
  const lines = flat.split("\n").flatMap(splitFlatLine);
  if (lines.length <= 1 && (lines[0]?.kind ?? "p") === "p") {
    renderInlinePreview(parent, dropHeadingMarkers(flat), opts.cut === true);
    return;
  }
  if (!opts.cut) {
    renderMarkdownBlock(parent, flatLinesMarkdown(lines), { chat: true });
    return;
  }
  // The cut is in the last line: its open marks close after the ellipsis, as in a one-line preview.
  const last = lines.at(-1)!;
  const { text: cut, closers } = closeCutPreview(dropHeadingMarkers(last.text));
  const head = lines.slice(0, -1);
  const withClosers = (n: number) =>
    flatLinesMarkdown([...head, { ...last, text: cut + closers.slice(0, n).join("") }]);
  let n = closers.length;
  for (; n > 0; n--) {
    const probe = document.createElement("div");
    renderMarkdownBlock(probe, withClosers(n), { chat: true });
    if ((probe.textContent ?? "").endsWith("\u2026")) break;
  }
  renderMarkdownBlock(parent, withClosers(n), { chat: true });
  if (!(parent.textContent ?? "").endsWith("\u2026")) lastLeaf(parent).append("\u2026");
}

/** One line of inline Markdown (see `renderChatPreview`), cut or whole. */
function renderInlinePreview(parent: HTMLElement, text: string, cut: boolean): void {
  if (!cut) {
    renderInlineInto(parent, text, { chat: true });
    return;
  }
  // Closers run together can fail to close an outer span (CommonMark's rule of three): drop the
  // outermost one until the ellipsis ends the preview. A span left open just shows its mark as written.
  const { text: shown, closers } = closeCutPreview(text);
  let n = closers.length;
  for (; n > 0; n--) {
    const probe = document.createElement("span");
    renderInlineInto(probe, shown + closers.slice(0, n).join(""), { chat: true });
    if ((probe.textContent ?? "").endsWith("\u2026")) break;
  }
  renderInlineInto(parent, shown + closers.slice(0, n).join(""), { chat: true });
}

// ---------------------------------------------------------------------------
// Block-level Markdown parser
// ---------------------------------------------------------------------------

const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;
const HR_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE_OPEN_RE = /^( *)((`{3,})|(~{3,}))([A-Za-z0-9_+#.-]*)[ \t]*$/;
const QUOTE_RE = /^ {0,3}> ?(.*)$/;

interface ListMatch {
  indent: number;
  kind: "ul" | "ol";
  start: number;
  content: string;
}

function expandLeadingIndent(line: string): string {
  let i = 0;
  let spaces = "";
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    spaces += line[i] === "\t" ? "  " : " ";
    i++;
  }
  return spaces + line.slice(i);
}

function leadingSpaces(line: string): number {
  const expanded = expandLeadingIndent(line);
  let n = 0;
  while (n < expanded.length && expanded[n] === " ") n++;
  return n;
}

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function isHorizontalRule(line: string): boolean {
  return HR_RE.test(line);
}

function matchListLine(line: string): ListMatch | null {
  if (isHorizontalRule(line)) return null;
  const expanded = expandLeadingIndent(line);
  const ul = expanded.match(/^( *)([-*+])[ \t]+(.*)$/);
  if (ul) {
    return { indent: ul[1]!.length, kind: "ul", start: 1, content: ul[3]! };
  }
  const ol = expanded.match(/^( *)(\d{1,9})[.)][ \t]+(.*)$/);
  if (ol) {
    return { indent: ol[1]!.length, kind: "ol", start: Number(ol[2]), content: ol[3]! };
  }
  return null;
}

/** Splits a GFM table row on unescaped `|` outside backtick code spans. */
function splitTableCells(line: string): string[] {
  const trimmed = line.trim();
  const s = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const body = s.endsWith("|") && !s.endsWith("\\|") ? s.slice(0, -1) : s;
  const cells: string[] = [];
  let cur = "";
  let i = 0;
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === "\\" && i + 1 < body.length && body[i + 1] === "|") {
      cur += "|";
      i += 2;
      continue;
    }
    if (ch === "`") {
      const ticks = runLength(body, i, "`");
      const close = findClosingBackticks(body, i + ticks, ticks);
      if (close !== -1) {
        cur += body.slice(i, close + ticks);
        i = close + ticks;
        continue;
      }
      cur += body.slice(i, i + ticks);
      i += ticks;
      continue;
    }
    if (ch === "|") {
      cells.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  cells.push(cur.trim());
  return cells;
}

type TableAlign = "left" | "center" | "right" | null;

function parseTableSeparator(line: string, expectedCols: number): TableAlign[] | null {
  if (!line.includes("|") && expectedCols > 1) return null;
  if (!line.includes("-")) return null;
  const cells = splitTableCells(line);
  if (cells.length === 0) return null;
  if (expectedCols > 1 && cells.length !== expectedCols) return null;
  const aligns: TableAlign[] = [];
  let hasMultiDash = false;
  for (const c of cells) {
    const m = c.match(/^(:?)(-{1,})(:?)$/);
    if (!m) return null;
    if (m[2]!.length >= 2) hasMultiDash = true;
    if (m[1] && m[3]) aligns.push("center");
    else if (m[3]) aligns.push("right");
    else if (m[1]) aligns.push("left");
    else aligns.push(null);
  }
  if (!hasMultiDash && cells.length < 2) return null;
  return aligns;
}

function isTableStart(lines: string[], idx: number): { header: string[]; aligns: TableAlign[] } | null {
  if (idx + 1 >= lines.length) return null;
  const hLine = lines[idx]!;
  const sLine = lines[idx + 1]!;
  if (!hLine.includes("|") || isBlank(hLine) || isBlank(sLine)) return null;
  const header = splitTableCells(hLine);
  if (header.length === 0) return null;
  const aligns = parseTableSeparator(sLine, header.length);
  if (!aligns) return null;
  return { header, aligns };
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx]!;
  if (isBlank(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  const fence = expandLeadingIndent(line).match(FENCE_OPEN_RE);
  if (fence && fence[1]!.length <= 3) return true;
  if (QUOTE_RE.test(line)) return true;
  const list = matchListLine(line);
  if (list && list.indent <= 3) return true;
  if (isTableStart(lines, idx)) return true;
  if (DETAILS_OPEN_RE.test(line)) return true;
  return false;
}

function renderInlineLines(target: HTMLElement, textLines: string[], chat: boolean): void {
  const lines = textLines.map((line) => line.replace(/[ \t]+$/, "").replace(/\\$/, ""));
  // One inline pass per paragraph, so bold and code may span a soft line break, as in CommonMark
  // ("**first\nsecond**"). Chat keeps the break as text (plain-text reads and pre-line layout);
  // the card original draws it as <br>.
  renderInlineInto(target, lines.join("\n"), { chat, brElements: !chat });
}

function parseFencedCode(
  lines: string[],
  startIdx: number,
  stripIndent = 0,
): { node: HTMLElement; nextIdx: number } | null {
  const expanded = expandLeadingIndent(lines[startIdx]!);
  const m = expanded.match(FENCE_OPEN_RE);
  if (!m) return null;
  const fence = m[2]!;
  const fenceChar = fence[0]!;
  const fenceLen = fence.length;
  const lang = m[5] ?? "";

  const codeLines: string[] = [];
  let i = startIdx + 1;
  while (i < lines.length) {
    const cur = expandLeadingIndent(lines[i]!);
    const trimmed = cur.trim();
    if (trimmed.length >= fenceLen && [...trimmed].every((c) => c === fenceChar)) {
      i++;
      break;
    }
    const rawLine = lines[i]!;
    if (stripIndent > 0) {
      const exp = expandLeadingIndent(rawLine);
      const cut = Math.min(stripIndent, leadingSpaces(exp));
      codeLines.push(exp.slice(cut));
    } else {
      codeLines.push(rawLine);
    }
    i++;
  }

  const pre = document.createElement("pre");
  pre.className = "orig-md-pre md-scroll";
  if (lang) pre.dataset.lang = lang;
  const code = document.createElement("code");
  code.textContent = codeLines.join("\n");
  pre.appendChild(code);

  // The frame carries the border and the language label; only the <pre> inside scrolls sideways.
  const wrap = document.createElement("div");
  wrap.className = "orig-md-codeblock md-scroll-frame";
  if (lang) {
    const badge = document.createElement("div");
    badge.className = "orig-md-code-lang";
    badge.textContent = lang;
    wrap.append(badge);
  }
  wrap.append(pre);
  watchScroll(wrap, pre, code);
  return { node: wrap, nextIdx: i };
}

/**
 * Marks `frame` with where hidden content remains in `scroller` (data-overflow = none | end | start
 * | both), so CSS can fade the edge that has more to scroll to. Updated on scroll and on resize of
 * the scroller or its content (fonts, a <details> opening, rotation).
 */
function watchScroll(frame: HTMLElement, scroller: HTMLElement, content: HTMLElement): void {
  frame.dataset.overflow = "none";
  // A table's header tint is drawn by the frame, as tall as the header row, so the edge fade (a mask
  // on the scroller) dims the header's words but never cuts its band short of the frame's edge.
  const head = content.querySelector("thead") as HTMLElement | null;
  const table = content.tagName === "TABLE";
  // A table that cannot fit even with its cells wrapped scrolls anyway: then (data-wide) each cell
  // keeps its text on one line up to 17em, so a short heading never breaks inside a word. Measured
  // in the wrapped layout, so a table that fits by wrapping keeps fitting. Only when a size changes
  // (never on scroll): the wrapped layout is narrower, and reading it would clamp the scroll position,
  // so the position is put back once the wide layout returns.
  const fit = () => {
    if (!table) return;
    const left = scroller.scrollLeft;
    const wide = frame.dataset.wide === "1";
    if (wide) delete frame.dataset.wide;
    if (scroller.scrollWidth - scroller.clientWidth > 1) {
      frame.dataset.wide = "1";
      if (wide && scroller.scrollLeft !== left) scroller.scrollLeft = left;
    }
  };
  // What hides under the scroller's own end padding is blank: no fade for that (a code line that
  // ends a few pixels into the padding is fully shown).
  let slack = 1;
  const measurePadding = () => {
    const pad = parseFloat(getComputedStyle(scroller).paddingInlineEnd);
    slack = Math.max(1, Number.isFinite(pad) ? pad : 0);
  };
  const update = () => {
    const max = scroller.scrollWidth - scroller.clientWidth;
    const at = Math.abs(scroller.scrollLeft);
    const state = max <= slack ? "none" : at <= 1 ? "end" : at >= max - 1 ? "start" : "both";
    if (frame.dataset.overflow !== state) frame.dataset.overflow = state;
    const height = head?.getBoundingClientRect?.().height;
    if (height && height > 0) {
      frame.style.setProperty("--md-head", height + "px");
      frame.dataset.head = "band";
    }
  };
  scroller.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver === "function") {
    // Once the frame has been on the page and is taken off (the chat feed is redrawn), the observer
    // lets go of it, so redraws never pile observers up.
    let shown = false;
    // fit() changes the table's size; done inside this callback, the shallower scroller's own change
    // would be held to the next frame ("ResizeObserver loop completed with undelivered
    // notifications"). So it runs on the next animation frame, at most once per frame.
    let queued = false;
    const refit = () => {
      queued = false;
      if (!frame.isConnected) return;
      fit();
      update();
    };
    const observer = new ResizeObserver(() => {
      if (frame.isConnected) shown = true;
      else if (shown) {
        observer.disconnect();
        return;
      }
      measurePadding();
      update();
      if (table && !queued) {
        queued = true;
        requestAnimationFrame(refit);
      }
    });
    observer.observe(scroller);
    observer.observe(content);
  }
}

/**
 * Keeps an image link's mark on the line of the label's first word: both go into one span that does
 * not wrap. Only when the label starts with plain text; no character is added or dropped.
 */
function keepWithFirstWord(anchor: HTMLElement, mark: HTMLElement): void {
  const next = mark.nextSibling;
  if (!next || next.nodeType !== 3) return;
  const text = next.textContent ?? "";
  let word = [...text][0] ?? "";
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    for (const part of new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)) {
      word = part.segment;
      break;
    }
  }
  if (!word.trim()) return;
  const lead = document.createElement("span");
  lead.className = "md-image-lead";
  anchor.insertBefore(lead, mark);
  lead.appendChild(mark);
  lead.appendChild(document.createTextNode(word));
  const rest = text.slice(word.length);
  if (rest) next.textContent = rest;
  else anchor.removeChild(next);
}

// GFM task list item: "- [ ] todo" / "- [x] done" (the marker needs a space and some text after it).
const TASK_RE = /^\[([ xX])\][ \t]+(\S.*)$/;

/** A checkbox look for a task item: not focusable or clickable, state exposed to assistive tech. */
function taskBox(checked: boolean): HTMLSpanElement {
  const box = document.createElement("span");
  box.className = "md-task-box";
  box.dataset.checked = String(checked);
  box.setAttribute("role", "checkbox");
  box.setAttribute("aria-checked", String(checked));
  box.setAttribute("aria-disabled", "true");
  return box;
}

function parseList(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  kind: "ul" | "ol",
  depth: number,
  chat: boolean,
): { node: HTMLUListElement | HTMLOListElement; nextIdx: number } {
  const first = matchListLine(lines[startIdx]!)!;
  const listEl = document.createElement(kind === "ol" ? "ol" : "ul");
  listEl.className = kind === "ol" ? "orig-md-list orig-md-ol" : "orig-md-list orig-md-ul";
  if (kind === "ol" && first.start !== 1) {
    listEl.setAttribute("start", String(first.start));
  }

  let i = startIdx;
  while (i < lines.length) {
    // Skip blank lines between items only if another same-level same-kind item follows
    if (isBlank(lines[i]!)) {
      let j = i;
      while (j < lines.length && isBlank(lines[j]!)) j++;
      if (j >= lines.length) break;
      const nextItem = matchListLine(lines[j]!);
      if (nextItem && nextItem.indent === baseIndent && nextItem.kind === kind) {
        i = j;
      } else {
        break;
      }
    }

    const item = matchListLine(lines[i]!);
    if (!item || item.indent !== baseIndent || item.kind !== kind) break;

    const li = document.createElement("li");
    li.className = "orig-md-li";
    const task = TASK_RE.exec(item.content);
    const textLines: string[] = [task ? task[2]! : item.content];
    let flushedOnce = false;
    if (task) {
      li.classList.add("md-task");
      li.dataset.checked = String(task[1] !== " ");
    }

    const flushText = () => {
      if (textLines.length === 0) return;
      if (!flushedOnce) {
        const span = document.createElement("span");
        span.className = "orig-md-li-body";
        renderInlineLines(span, textLines, chat);
        if (task) {
          span.classList.add("md-task-label");
          const box = taskBox(task[1] !== " ");
          box.setAttribute("aria-label", span.textContent ?? "");
          li.appendChild(box);
        }
        li.appendChild(span);
        flushedOnce = true;
      } else {
        const p = document.createElement("p");
        p.className = "orig-md-p";
        renderInlineLines(p, textLines, chat);
        li.appendChild(p);
      }
      textLines.length = 0;
    };

    i++;
    while (i < lines.length) {
      const line = lines[i]!;
      if (isBlank(line)) {
        let j = i;
        while (j < lines.length && isBlank(lines[j]!)) j++;
        if (j >= lines.length) {
          i = j;
          break;
        }
        const peekList = matchListLine(lines[j]!);
        if (peekList && peekList.indent > baseIndent) {
          i = j;
          continue;
        }
        if (peekList && peekList.indent <= baseIndent) {
          i = j;
          break;
        }
        if (leadingSpaces(lines[j]!) > baseIndent) {
          flushText();
          i = j;
          continue;
        }
        break;
      }

      const subList = matchListLine(line);
      if (subList) {
        if (subList.indent > baseIndent && depth < MAX_BLOCK_DEPTH) {
          flushText();
          const nested = parseList(lines, i, subList.indent, subList.kind, depth + 1, chat);
          li.appendChild(nested.node);
          i = nested.nextIdx;
          continue;
        }
        // Same or shallower indent -> end of this <li>
        break;
      }

      const ind = leadingSpaces(line);
      if (ind > baseIndent) {
        const exp = expandLeadingIndent(line);
        const fenceM = exp.match(FENCE_OPEN_RE);
        if (fenceM) {
          flushText();
          const code = parseFencedCode(lines, i, ind);
          if (code) {
            li.appendChild(code.node);
            i = code.nextIdx;
            continue;
          }
        }
        const stripped = exp.slice(Math.min(ind, baseIndent + 4));
        if (QUOTE_RE.test(stripped)) {
          flushText();
          const qLines: string[] = [];
          while (i < lines.length) {
            const curExp = expandLeadingIndent(lines[i]!);
            const curInd = leadingSpaces(curExp);
            const curStrip = curExp.slice(Math.min(curInd, baseIndent + 4));
            const qm = curStrip.match(QUOTE_RE);
            if (!qm) break;
            qLines.push(qm[1]!);
            i++;
          }
          const bq = document.createElement("blockquote");
          bq.className = "orig-md-quote";
          renderBlocksInto(bq, qLines, depth + 1, chat);
          li.appendChild(bq);
          continue;
        }
        textLines.push(line.trim());
        i++;
        continue;
      }

      // Stop if another top-level block starts at <= baseIndent
      if (isBlockStart(lines, i)) break;

      // Lazy continuation line right under this list item
      textLines.push(line.trim());
      i++;
    }

    flushText();
    listEl.appendChild(li);
  }

  return { node: listEl, nextIdx: i };
}

// A table column whose every cell (the header too) is at most this many characters long is sized
// to its content and never wraps: a number, a status or a name. Longer columns keep a minimum width.
const SHORT_CELL = 8;

// <details> is the only HTML drawn as itself, and only in this exact shape, each tag on a line of
// its own or together on one line:
//   <details>                      <details><summary>Title</summary>
//   <summary>Title</summary>       Body (Markdown)
//   Body (Markdown)                </details>
//   </details>
// Attributes on either tag are accepted but never copied. Anything else (no closing tag, no
// <summary> first, an empty title, or nesting deeper than MAX_DETAILS_DEPTH) stays as text.
const DETAILS_OPEN_RE = /^ {0,3}<details(?:\s[^<>]*)?>(.*)$/i;
const DETAILS_CLOSE = "</details>";
const SUMMARY_RE = /^\s*<summary(?:\s[^<>]*)?>(.*?)<\/summary>(.*)$/i;
const MAX_DETAILS_DEPTH = 2;

function isDetailsClose(line: string): boolean {
  return line.trimEnd().toLowerCase().endsWith(DETAILS_CLOSE);
}

/** The text before a line's closing `</details>`. */
function beforeDetailsClose(line: string): string {
  const t = line.trimEnd();
  return t.slice(0, t.length - DETAILS_CLOSE.length);
}

/**
 * Pairs each `<details>` line with its closing line in one pass (a stack, so nested pairs match
 * inside out), skipping fenced code. Unpaired openers are left out.
 */
function detailsPairs(lines: string[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const open: number[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const exp = expandLeadingIndent(line);
    if (fence) {
      const t = exp.trim();
      if (t.length >= fence.len && t === fence.ch.repeat(t.length)) fence = null;
      continue;
    }
    const f = exp.match(FENCE_OPEN_RE);
    if (f && f[1]!.length <= 3) {
      fence = { ch: f[2]![0]!, len: f[2]!.length };
      continue;
    }
    const opens = DETAILS_OPEN_RE.exec(line);
    if (opens) {
      if (isDetailsClose(opens[1]!)) pairs.set(i, i);
      else open.push(i);
    } else if (isDetailsClose(line) && open.length) {
      pairs.set(open.pop()!, i);
    }
  }
  return pairs;
}

/** Splits a paired `<details>` (lines `start`..`end`) into its summary and body, or null if malformed. */
function parseDetails(lines: string[], start: number, end: number): { summary: string; body: string[] } | null {
  const rest = DETAILS_OPEN_RE.exec(lines[start]!)![1]!;
  const inner = start === end
    ? [beforeDetailsClose(rest)]
    : [rest, ...lines.slice(start + 1, end), beforeDetailsClose(lines[end]!)];
  let k = 0;
  while (k < inner.length && isBlank(inner[k]!)) k++;
  const m = k < inner.length ? SUMMARY_RE.exec(inner[k]!) : null;
  if (!m || !m[1]!.trim()) return null;
  return { summary: m[1]!.trim(), body: [m[2]!, ...inner.slice(k + 1)] };
}

function detailsDepth(el: HTMLElement): number {
  let n = 0;
  for (let e: HTMLElement | null = el; e; e = e.parentElement) if (e.tagName === "DETAILS") n++;
  return n;
}

function renderBlocksInto(parent: HTMLElement, lines: string[], depth: number, chat: boolean): void {
  if (depth >= MAX_BLOCK_DEPTH) {
    const p = document.createElement("p");
    p.className = "orig-md-p";
    renderInlineLines(p, lines, chat);
    parent.appendChild(p);
    return;
  }

  let pairs: Map<number, number> | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    // 1. Fenced code block
    const exp = expandLeadingIndent(line);
    const fenceM = exp.match(FENCE_OPEN_RE);
    if (fenceM && fenceM[1]!.length <= 3) {
      const code = parseFencedCode(lines, i, 0);
      if (code) {
        parent.appendChild(code.node);
        i = code.nextIdx;
        continue;
      }
    }

    // 2. ATX Heading (#..######)
    const headingM = line.match(HEADING_RE);
    if (headingM) {
      const level = Math.min(chat ? 6 : 4, headingM[1]!.length);
      const h = document.createElement(`h${level}`);
      h.className = `orig-md-h${level}`;
      renderInlineInto(h, headingM[2]!.trim(), { chat });
      parent.appendChild(h);
      i++;
      continue;
    }

    // 3. Horizontal rule
    if (isHorizontalRule(line)) {
      const hr = document.createElement("hr");
      hr.className = "orig-md-hr";
      parent.appendChild(hr);
      i++;
      continue;
    }

    // 4. Blockquote (> ...)
    const quoteM = line.match(QUOTE_RE);
    if (quoteM) {
      const qLines: string[] = [];
      while (i < lines.length) {
        const qm = lines[i]!.match(QUOTE_RE);
        if (!qm) break;
        qLines.push(qm[1]!);
        i++;
      }
      const bq = document.createElement("blockquote");
      bq.className = "orig-md-quote";
      renderBlocksInto(bq, qLines, depth + 1, chat);
      parent.appendChild(bq);
      continue;
    }

    // 5. GFM Table
    const tbl = isTableStart(lines, i);
    if (tbl) {
      const wrap = document.createElement("div");
      wrap.className = chat ? "md-table-wrap" : "orig-md-table-wrap";
      const table = document.createElement("table");
      table.className = "orig-md-table";
      const thead = document.createElement("thead");
      const hRow = document.createElement("tr");
      const columns: HTMLElement[][] = tbl.header.map(() => []);
      tbl.header.forEach((cell, colIdx) => {
        const th = document.createElement("th");
        const align = tbl.aligns[colIdx];
        if (align) th.style.textAlign = align;
        renderInlineInto(cellBox(th), cell, { chat });
        hRow.appendChild(th);
        columns[colIdx]!.push(th);
      });
      thead.appendChild(hRow);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (isBlank(rowLine) || !rowLine.includes("|")) break;
        if (HEADING_RE.test(rowLine) || isHorizontalRule(rowLine) || QUOTE_RE.test(rowLine)) break;
        const fCheck = expandLeadingIndent(rowLine).match(FENCE_OPEN_RE);
        if (fCheck && fCheck[1]!.length <= 3) break;
        const cells = splitTableCells(rowLine);
        const tr = document.createElement("tr");
        for (let colIdx = 0; colIdx < tbl.header.length; colIdx++) {
          const td = document.createElement("td");
          const align = tbl.aligns[colIdx];
          if (align) td.style.textAlign = align;
          renderInlineInto(cellBox(td), cells[colIdx] ?? "", { chat });
          tr.appendChild(td);
          columns[colIdx]!.push(td);
        }
        tbody.appendChild(tr);
        i++;
      }
      if (tbody.childNodes.length > 0) table.appendChild(tbody);
      // A short column (a number, a status or a name) takes only its content's width, on one line,
      // so the longer columns get the room. With one column there is nothing to give room to.
      if (tbl.header.length > 1) {
        columns.forEach((cells, colIdx) => {
          if (!cells.every(cell => [...(cell.textContent ?? "")].length <= SHORT_CELL)) return;
          for (const cell of cells) cell.classList.add("md-col-short");
          if (colIdx === 0) table.classList.add("md-table-short-first");
        });
      }
      // The frame carries the border; only the wrap inside scrolls sideways, with a fade at the edge.
      const frame = document.createElement("div");
      frame.className = "md-scroll-frame md-table-frame";
      wrap.classList.add("md-scroll");
      wrap.appendChild(table);
      frame.appendChild(wrap);
      watchScroll(frame, wrap, table);
      parent.appendChild(frame);
      continue;
    }

    // 5b. <details><summary>…</summary>…</details>: the one HTML form drawn as itself (see parseDetails).
    if (DETAILS_OPEN_RE.test(line)) {
      pairs ??= detailsPairs(lines);
      const close = pairs.get(i);
      const parts = close === undefined ? null : parseDetails(lines, i, close);
      if (parts && detailsDepth(parent) < MAX_DETAILS_DEPTH) {
        const details = document.createElement("details");
        details.className = "md-details";
        const summary = document.createElement("summary");
        summary.className = "md-summary";
        const mark = document.createElement("span");
        mark.className = "md-details-mark";
        mark.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.className = "md-summary-text";
        renderInlineInto(label, parts.summary, { chat });
        summary.append(mark, label);
        const body = document.createElement("div");
        body.className = "md-details-body";
        details.append(summary, body);
        parent.appendChild(details);
        renderBlocksInto(body, parts.body, depth + 1, chat);
        i = close! + 1;
        continue;
      }
    }

    // 6. Lists (unordered & ordered, arbitrarily nested)
    const listM = matchListLine(line);
    if (listM && listM.indent <= 3) {
      const parsed = parseList(lines, i, listM.indent, listM.kind, depth, chat);
      parent.appendChild(parsed.node);
      i = parsed.nextIdx;
      continue;
    }

    // 7. Paragraph (collect consecutive plain lines until next block or blank line)
    const pLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      pLines.push(lines[i]!);
      i++;
    }
    const p = document.createElement("p");
    p.className = "orig-md-p";
    renderInlineLines(p, pLines, chat);
    parent.appendChild(p);
  }
}

/**
 * Takes GFM footnote definitions ("[^1]: text", with lines indented 4+ spaces continuing it) out of
 * the top-level lines, outside fenced code. A removed line becomes blank so blocks stay apart. Only
 * the first definition of a label is taken; a repeated one stays as text.
 */
function takeFootnotes(lines: string[]): Map<string, string> {
  const defs = new Map<string, string>();
  let fence: { ch: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const exp = expandLeadingIndent(lines[i]!);
    if (fence) {
      const trimmed = exp.trim();
      if (trimmed.length >= fence.len && trimmed === fence.ch.repeat(trimmed.length)) fence = null;
      continue;
    }
    const f = exp.match(FENCE_OPEN_RE);
    if (f && f[1]!.length <= 3) {
      fence = { ch: f[2]![0]!, len: f[2]!.length };
      continue;
    }
    const m = FOOTNOTE_DEF_RE.exec(lines[i]!);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    if (defs.has(key)) {
      // A repeated definition stays exactly as written: escape its "[" so it is not a reference.
      const at = lines[i]!.indexOf("[");
      lines[i] = lines[i]!.slice(0, at) + "\\" + lines[i]!.slice(at);
      continue;
    }
    const body = [m[2]!];
    lines[i] = "";
    while (i + 1 < lines.length && !isBlank(lines[i + 1]!) && leadingSpaces(lines[i + 1]!) >= 4) {
      body.push(lines[++i]!.trim());
      lines[i] = "";
    }
    defs.set(key, body.join("\n").trim());
  }
  return defs;
}

/** The numbered footnote list at the end of a block, each definition through the inline renderer. */
function renderFootnotes(parent: HTMLElement, notes: Footnotes, chat: boolean): void {
  // Definitions nobody refers to still show (after the referenced ones), so no text is lost.
  for (const key of notes.defs.keys()) notes.number(key);
  const section = document.createElement("div");
  section.className = "md-footnotes";
  section.setAttribute("role", "note");
  section.setAttribute("aria-label", t("markdown.footnotes"));
  const list = document.createElement("ol");
  list.className = "md-footnote-list";
  for (let k = 0; k < notes.order.length; k++) {
    const li = document.createElement("li");
    li.className = "md-footnote";
    renderInlineInto(li, notes.defs.get(notes.order[k]!) ?? "", { chat, brElements: !chat });
    list.appendChild(li);
  }
  section.appendChild(list);
  parent.appendChild(section);
}

/** Renders block-level + inline Markdown into `parent` (strictly DOM APIs, zero innerHTML). */
export function renderMarkdownBlock(parent: HTMLElement, raw: string, { chat = false } = {}): void {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return;
  const lines = text.split("\n");
  const defs = text.includes("[^") ? takeFootnotes(lines) : new Map<string, string>();
  const order: string[] = [];
  const numbers = new Map<string, number>();
  const outer = footnotes;
  footnotes = {
    defs,
    order,
    number(label) {
      const key = label.toLowerCase();
      if (!defs.has(key)) return 0;
      let n = numbers.get(key);
      if (!n) {
        order.push(key);
        n = order.length;
        numbers.set(key, n);
      }
      return n;
    },
  };
  try {
    renderBlocksInto(parent, lines, 0, chat);
    if (defs.size) renderFootnotes(parent, footnotes, chat);
  } finally {
    footnotes = outer;
  }
  trimAdjacentPunctuation(parent);
}

/**
 * A table cell's content box: one line up to a maximum width, wrapping only past it (see the CSS),
 * so a scrolling table never breaks a short heading inside a word.
 */
function cellBox(cell: HTMLElement): HTMLElement {
  const box = document.createElement("span");
  box.className = "md-cell";
  cell.appendChild(box);
  return box;
}

// Full-width punctuation, by where its blank half sits (JIS X 4051 classes). Angle and curly
// brackets (〈〉《》｛｝〘〙〖〗) are left out: several of the app's faces (SD round) draw them near the
// middle of the em box, so taking half an em away makes them run into their neighbour.
const YAKU_OPEN = new Set([..."（「『【〔［〝"]);
const YAKU_CLOSE = new Set([..."）」』】〕］〟、。，．"]);
const YAKU_MIDDLE = new Set([..."・：；"]);
// A comma or full stop is drawn against the left edge of its box: before one, a closing bracket gives
// up a little less (the CSS's soft trim), so a wide bracket ("」" in SD round or M PLUS 1 Code) never
// touches it.
const YAKU_LOW = new Set([..."、。，．"]);
const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);
const BLANK = /\s/;
// Inline elements a run of text continues through; any other element starts a new run.
const INLINE_TAGS = new Set(["A", "B", "DEL", "EM", "I", "S", "SPAN", "STRONG", "SUP", "SUB", "U", "MARK"]);
const CODE_TAGS = new Set(["CODE", "PRE", "KBD", "SAMP"]);

/**
 * Takes away one blank half where two full-width punctuation marks meet, as CSS Text 4's
 * `trim-adjacent` does: a closing mark followed by a closing or middle mark loses its end half
 * ("）："), and an opening mark after an opening, middle or closing mark loses its start half
 * ("。（", "：【"). In a heading, set tight as headings are elsewhere (palt), a bracket also loses
 * its outer half next to any letter ("ケース（原文", "テスト）は"). The mark is wrapped in a span the
 * CSS pulls in by half an em; no character is added, dropped or moved. Runs continue through inline
 * elements (bold, links) and stop at blocks, line breaks and code.
 */
function trimAdjacentPunctuation(root: Node): void {
  type Side = "start" | "end" | "end-soft";
  const marks: Array<{ node: Text; index: number; side: Side }> = [];
  let prev: { node: Text; index: number; ch: string } | null = null;
  const visit = (node: Node, heading: boolean) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        const text = child as Text;
        const value = text.data ?? text.textContent ?? "";
        for (let i = 0; i < value.length; i++) {
          const ch = value[i]!;
          if (prev) {
            const close = YAKU_CLOSE.has(prev.ch), open = YAKU_OPEN.has(ch);
            if (close && (YAKU_CLOSE.has(ch) || YAKU_MIDDLE.has(ch) || (heading && !open && !BLANK.test(ch)))) {
              marks.push({ node: prev.node, index: prev.index, side: YAKU_LOW.has(ch) ? "end-soft" : "end" });
            } else if (open && (YAKU_OPEN.has(prev.ch) || YAKU_MIDDLE.has(prev.ch) || close || (heading && !BLANK.test(prev.ch)))) {
              marks.push({ node: text, index: i, side: "start" });
            }
          }
          prev = { node: text, index: i, ch };
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = (child as Element).tagName;
      if (CODE_TAGS.has(tag)) {
        prev = null;
        continue;
      }
      const inline = INLINE_TAGS.has(tag) && !(child as Element).classList?.contains("md-cell");
      if (!inline) prev = null;
      visit(child, heading || HEADING_TAGS.has(tag));
      if (!inline) prev = null;
    }
  };
  visit(root, false);
  if (!marks.length) return;
  // Wrap from the last mark of each text node back, so earlier indexes stay valid.
  // A character takes at most one mark (an opening bracket is never also a closing one), and marks
  // come in document order; the Set only guards that, in linear time for very long text.
  const byNode = new Map<Text, { list: Array<{ index: number; side: Side }>; seen: Set<number> }>();
  for (const m of marks) {
    let entry = byNode.get(m.node);
    if (!entry) byNode.set(m.node, entry = { list: [], seen: new Set() });
    if (entry.seen.has(m.index)) continue;
    entry.seen.add(m.index);
    entry.list.push({ index: m.index, side: m.side });
  }
  for (const [node, { list }] of byNode) {
    const parent = node.parentNode;
    if (!parent) continue;
    const value = node.data ?? node.textContent ?? "";
    let last = 0;
    for (const { index, side } of list.sort((a, b) => a.index - b.index)) {
      if (index > last) parent.insertBefore(document.createTextNode(value.slice(last, index)), node);
      const span = document.createElement("span");
      span.className = side === "start" ? "md-yaku-start" : side === "end" ? "md-yaku-end" : "md-yaku-end md-yaku-soft";
      span.textContent = value[index]!;
      parent.insertBefore(span, node);
      last = index + 1;
    }
    if (last < value.length) parent.insertBefore(document.createTextNode(value.slice(last)), node);
    parent.removeChild(node);
  }
}
