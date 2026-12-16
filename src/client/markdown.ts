// Zero-dependency, XSS-safe Markdown -> DOM renderer for the 原文 sheet, side reader and agent chat.
// Builds DOM strictly via document.createElement / createTextNode (NEVER innerHTML or insertAdjacentHTML).

import { sanitizeHttpUrl, trimUrlTail } from "../shared/links";

const ESCAPABLE = new Set(["\\", "`", "*", "_", "{", "}", "[", "]", "(", ")", "#", "+", "-", ".", "!", "|", "~", "<", ">"]);
// Test the original token before URL parsing can silently strip controls.
const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]|%(?:25)*(?:[01][\da-f]|7f|c2%[89][\da-f])/i;

function markdownHref(target: string): string | null {
  return URL_CONTROL_RE.test(target) ? null : sanitizeHttpUrl(target);
}

const ITEM_LINK_RE = /^\s*item:(\d+)\s*$/i;
const BARE_URL_AT_RE = /^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/i;
const ANGLE_URL_AT_RE = /^<(https?:\/\/[^\s<>]+)>/i;
const ANGLE_DANGEROUS_AT_RE = /^<((?:javascript|data|vbscript|file):[^\s<>]+)>/i;

const ASCII_WORD_RE = /[A-Za-z0-9_]/;
const ASCII_ALNUM_RE = /[A-Za-z0-9]/;
const SPACE_RE = /\s/;
const UNDERSCORE_OPEN_PREV_RE = /[\s([（「『【〈《"']/;
const UNDERSCORE_CLOSE_NEXT_RE = /[\s.,;:!?)\]）」「』】〉》、。"'/]/;

// `**` written as an exponent: a number or identifier (or ")") right before it and a number (signed
// or not) or "(" right after it, either both tight ("2**10", "x**2", "f(x)**(n)") or both spaced
// ("2 ** 3"). Japanese punctuation and words may follow the number ("2**10、", "2**10です").
const POW_LEFT_RE = /[A-Za-z0-9_)]/;
const POW_RIGHT_RE = /^(?:\(|-?\d[\d.]*(?![A-Za-z0-9_]))/;
function isPowerOperator(s: string, at: number): boolean {
  const prev = s[at - 1] ?? "";
  const next = s[at + 2] ?? "";
  if ((prev === " " || prev === "\t") && (next === " " || next === "\t")) {
    return POW_LEFT_RE.test(s[at - 2] ?? "") && POW_RIGHT_RE.test(s.slice(at + 3, at + 40));
  }
  return POW_LEFT_RE.test(prev) && POW_RIGHT_RE.test(s.slice(at + 2, at + 40));
}

/** Both sides of the `**` are ASCII identifier characters ("a**b", "2**10"): never a cut-off marker. */
function isTightAscii(s: string, at: number): boolean {
  return /[A-Za-z0-9_)]/.test(s[at - 1] ?? "") && /[A-Za-z0-9_(-]/.test(s[at + 2] ?? "");
}

const MAX_INLINE_DEPTH = 6;
const MAX_BLOCK_DEPTH = 8;

interface InlineOptions {
  chat?: boolean;
  allowLinks?: boolean;
  depth?: number;
  /** Cut-off previews only: drop a backtick run that opens nothing and is not set off by spaces. */
  dropUnpaired?: boolean;
}

/** Counts consecutive copies of `ch` starting at `pos`. */
function runLength(s: string, pos: number, ch: string): number {
  let n = 0;
  while (pos + n < s.length && s[pos + n] === ch) n++;
  return n;
}

/** Finds the closing delimiter `delim` starting from `from`, skipping inline code spans and escapes. */
function findClosingDelim(
  s: string,
  from: number,
  delim: string,
  validateClose?: (idx: number) => boolean,
  allowPadding = false,
): number {
  const len = delim.length;
  let i = from;
  while (i <= s.length - len) {
    const ch = s[i]!;
    if (ch === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1]!)) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const ticks = runLength(s, i, "`");
      const closeTick = findClosingBackticks(s, i + ticks, ticks);
      if (closeTick !== -1) {
        i = closeTick + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (s.startsWith(delim, i)) {
      if (i > from && (allowPadding || !SPACE_RE.test(s[i - 1]!))) {
        if (!validateClose || validateClose(i)) return i;
      }
    }
    i++;
  }
  return -1;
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
 * Parses `[label](target)` starting at `start` (`s[start] === "["`).
 * Supports nested brackets in `label` (skipping code spans) and one level of balanced parentheses in `target`.
 */
function matchMarkdownLink(s: string, start: number): { label: string; target: string; end: number } | null {
  let i = start + 1;
  let bracketDepth = 1;
  while (i < s.length && bracketDepth > 0) {
    const ch = s[i]!;
    if (ch === "\n") return null;
    if (ch === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1]!)) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const ticks = runLength(s, i, "`");
      const closeTick = findClosingBackticks(s, i + ticks, ticks);
      if (closeTick !== -1) {
        i = closeTick + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth--;
    i++;
  }
  if (bracketDepth !== 0) return null;
  const labelEnd = i - 1;
  if (s[i] !== "(") return null;

  let j = i + 1;
  let parenDepth = 1;
  while (j < s.length && parenDepth > 0) {
    const ch = s[j]!;
    if (ch === "\n") return null;
    if (ch === "\\" && j + 1 < s.length && ESCAPABLE.has(s[j + 1]!)) {
      j += 2;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth--;
    j++;
  }
  if (parenDepth !== 0) return null;
  const label = s.slice(start + 1, labelEnd);
  const target = s.slice(i + 1, j - 1);
  if (!target) return null;
  return { label, target, end: j };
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

function appendText(parent: Node, buf: string): void {
  if (buf) parent.appendChild(document.createTextNode(buf));
}

function renderInlineInto(parent: Node, raw: string, opts: InlineOptions = {}): void {
  const text = String(raw ?? "");
  const allowLinks = opts.allowLinks ?? true;
  const chat = opts.chat ?? false;
  const depth = opts.depth ?? 0;
  const dropUnpaired = opts.dropUnpaired ?? false;
  if (!text) return;
  if (depth >= MAX_INLINE_DEPTH) {
    parent.appendChild(document.createTextNode(text));
    return;
  }

  let buf = "";
  const flush = () => {
    if (buf) {
      appendText(parent, buf);
      buf = "";
    }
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
      const close = findClosingBackticks(text, i + ticks, ticks);
      if (close !== -1) {
        let content = text.slice(i + ticks, close);
        if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ") && content.trim().length > 0) {
          content = content.slice(1, -1);
        }
        flush();
        const code = document.createElement("code");
        code.className = "orig-md-code";
        code.textContent = content;
        parent.appendChild(code);
        i = close + ticks;
        continue;
      }
      // A lone backtick between spaces is just a character; any other unclosed run is a cut opener.
      if (!dropUnpaired || (SPACE_RE.test(text[i - 1] ?? "") && SPACE_RE.test(text[i + ticks] ?? ""))) {
        buf += text.slice(i, i + ticks);
      }
      i += ticks;
      continue;
    }

    // 3. Markdown links & Orca item links: [label](target)
    if (ch === "[" && allowLinks) {
      const link = matchMarkdownLink(text, i);
      if (link) {
        const itemMatch = link.target.match(ITEM_LINK_RE);
        if (itemMatch) {
          flush();
          parent.appendChild(makeItemRef(itemMatch[1]!, link.label, depth));
          i = link.end;
          continue;
        }
        const safeHref = markdownHref(link.target);
        if (safeHref) {
          flush();
          const labelText = link.label.trim();
          const a = makeSafeLink(safeHref, (anchor) => {
            if (labelText) renderInlineInto(anchor, labelText, { allowLinks: false, depth: depth + 1 });
            else anchor.textContent = safeHref;
          });
          parent.appendChild(a);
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
      const slice = text.slice(i);
      const safeAngle = slice.match(ANGLE_URL_AT_RE);
      if (safeAngle) {
        const safeHref = markdownHref(safeAngle[1]!);
        if (safeHref) {
          flush();
          parent.appendChild(makeSafeLink(safeHref, undefined, safeAngle[1]!));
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

    // 5. Bare http(s) URLs
    if ((ch === "h" || ch === "H") && allowLinks && (i === 0 || !ASCII_ALNUM_RE.test(text[i - 1]!))) {
      const bareMatch = text.slice(i).match(BARE_URL_AT_RE);
      if (bareMatch) {
        let urlText = trimUrlTail(bareMatch[0]);
        // Strip trailing ~~ if it belongs to closing strikethrough
        while (urlText.endsWith("~~")) urlText = urlText.slice(0, -2);
        // Do not link just the prefix of a control-split bare URL. A chat paragraph is parsed as one
        // string, so a soft line break ("\n") after the URL is a line end, not a control split.
        const next = text[i + bareMatch[0].length] ?? "";
        const safeHref = next !== "\n" && URL_CONTROL_RE.test(next) ? null : markdownHref(urlText);
        if (safeHref && urlText.length > 0) {
          flush();
          parent.appendChild(makeSafeLink(safeHref, undefined, urlText));
          i += urlText.length;
          continue;
        }
      }
    }

    if (chat && allowLinks && ch === "i" && (i === 0 || !ASCII_WORD_RE.test(text[i - 1]!))) {
      const ref = text.slice(i).match(/^item:(\d+)\b/);
      if (ref) {
        flush();
        parent.appendChild(makeItemRef(ref[1]!, "", depth));
        i += ref[0].length;
        continue;
      }
    }

    // 6. Bold + Italic (***...***)
    if (ch === "*" && text.startsWith("***", i) && i + 3 < text.length && !SPACE_RE.test(text[i + 3]!) && text[i + 3] !== "*") {
      const close = findClosingDelim(text, i + 3, "***");
      if (close !== -1) {
        flush();
        const strong = document.createElement("strong");
        const em = document.createElement("em");
        renderInlineInto(em, text.slice(i + 3, close), { chat, allowLinks, depth: depth + 1 });
        strong.appendChild(em);
        parent.appendChild(strong);
        i = close + 3;
        continue;
      }
    }

    // 7. Accept paired padding in generated prose, e.g. ** 「要点」 **.
    if (ch === "*" && text[i + 1] === "*" && text[i + 2] !== "*") {
      if (i + 2 < text.length) {
        const padded = SPACE_RE.test(text[i + 2]!);
        const close = findClosingDelim(text, i + 2, "**", (idx) => text[idx + 2] !== "*", padded);
        const content = close < 0 ? "" : text.slice(i + 2, close).trim();
        // An exponent ("2**10", "2 ** 3") stays text only when that is certain: its would-be partner
        // is on another line, is an exponent too ("2**10、3**20"), or plainly opens the next bold
        // ("x ** 2 と **太字**"). Bold wins every other doubt.
        const exponent = isPowerOperator(text, i) &&
          (close < 0 || text.slice(i, close).includes("\n") || isPowerOperator(text, close) ||
            (SPACE_RE.test(text[close - 1]!) && !SPACE_RE.test(text[close + 2] ?? " ")));
        if (content && !exponent && (!padded || SPACE_RE.test(text[close - 1]!))) {
          flush();
          const strong = document.createElement("strong");
          renderInlineInto(strong, content, { chat, allowLinks, depth: depth + 1 });
          parent.appendChild(strong);
          i = close + 2;
          continue;
        }
      }
    }

    // 8. Bold (__...__) — strict word-boundary only (never inside identifiers like FOO__BAR)
    if (
      ch === "_" &&
      text[i + 1] === "_" &&
      text[i + 2] !== "_" &&
      i + 2 < text.length &&
      !SPACE_RE.test(text[i + 2]!) &&
      (i === 0 || !ASCII_WORD_RE.test(text[i - 1]!))
    ) {
      const close = findClosingDelim(
        text,
        i + 2,
        "__",
        (idx) => text[idx + 2] !== "_" && (idx + 2 >= text.length || !ASCII_WORD_RE.test(text[idx + 2]!)),
      );
      if (close !== -1) {
        flush();
        const strong = document.createElement("strong");
        renderInlineInto(strong, text.slice(i + 2, close), { chat, allowLinks, depth: depth + 1 });
        parent.appendChild(strong);
        i = close + 2;
        continue;
      }
    }

    // 9. Strikethrough (~~...~~)
    if (ch === "~" && text[i + 1] === "~" && text[i + 2] !== "~" && i + 2 < text.length && !SPACE_RE.test(text[i + 2]!)) {
      const close = findClosingDelim(text, i + 2, "~~", (idx) => text[idx + 2] !== "~");
      if (close !== -1) {
        flush();
        const del = document.createElement("del");
        del.className = "orig-md-del";
        renderInlineInto(del, text.slice(i + 2, close), { chat, allowLinks, depth: depth + 1 });
        parent.appendChild(del);
        i = close + 2;
        continue;
      }
    }

    // 10. Italic (*...*) — guards paths (/for/*), globs (*.ts), math (2*3*4, 2 * 3), single *
    if (ch === "*" && text[i - 1] !== "*" && text[i + 1] !== "*") {
      const prev = i > 0 ? text[i - 1]! : "";
      const next = i + 1 < text.length ? text[i + 1]! : "";
      const validOpen =
        next !== "" &&
        !SPACE_RE.test(next) &&
        next !== "/" &&
        next !== "." &&
        prev !== "/" &&
        prev !== "\\" &&
        !ASCII_ALNUM_RE.test(prev);
      if (validOpen) {
        const close = findClosingDelim(text, i + 1, "*", (idx) => {
          if (text[idx + 1] === "*") return false;
          if (idx > 0 && (text[idx - 1] === "*" || text[idx - 1] === "/" || text[idx - 1] === "\\")) return false;
          const after = idx + 1 < text.length ? text[idx + 1]! : "";
          if (after && ASCII_ALNUM_RE.test(after)) return false;
          return true;
        });
        if (close !== -1) {
          flush();
          const em = document.createElement("em");
          renderInlineInto(em, text.slice(i + 1, close), { chat, allowLinks, depth: depth + 1 });
          parent.appendChild(em);
          i = close + 1;
          continue;
        }
      }
    }

    // 11. Italic (_..._) — strictly bounded, NEVER converts intraword underscores (CONTACT_KV, 0001_leads.sql, etc.)
    if (ch === "_" && text[i + 1] !== "_") {
      const prev = i > 0 ? text[i - 1]! : "";
      const next = i + 1 < text.length ? text[i + 1]! : "";
      const validOpen =
        (i === 0 || UNDERSCORE_OPEN_PREV_RE.test(prev)) &&
        next !== "" &&
        !SPACE_RE.test(next) &&
        next !== "_";
      if (validOpen) {
        const close = findClosingDelim(text, i + 1, "_", (idx) => {
          if (text[idx + 1] === "_") return false;
          const after = idx + 1 < text.length ? text[idx + 1]! : "";
          if (after && !UNDERSCORE_CLOSE_NEXT_RE.test(after)) return false;
          // Reject snake_case identifiers like _foo_bar_
          const inner = text.slice(i + 1, idx);
          if (inner.includes("_")) return false;
          return true;
        });
        if (close !== -1) {
          flush();
          const em = document.createElement("em");
          renderInlineInto(em, text.slice(i + 1, close), { chat, allowLinks, depth: depth + 1 });
          parent.appendChild(em);
          i = close + 1;
          continue;
        }
      }
    }

    buf += ch;
    i++;
  }

  flush();
}

/** Renders inline Markdown tokens into `parent` (strictly DOM APIs, zero innerHTML). */
export function renderMarkdownInline(parent: HTMLElement, raw: string): void {
  renderInlineInto(parent, raw, { allowLinks: true, depth: 0 });
}

// Heading markers ("### ") that a flattened preview keeps mid-line (found on the code-masked text).
const PREVIEW_HEADING_RE = /(^|\s)(#{1,6})(?=\s)/g;
// A link cut at the end, inside its target ("[label](item:1") or its label ("[lab"), and a link
// whose start was cut off ("label](item:1)").
const PREVIEW_CUT_LINK_END_RE = /\[([^[\]]*)\](?:\([^()\s]*)?$|\[([^[\]]*)$/;
const PREVIEW_CUT_LINK_START_RE = /^([^[\]]*)\]\([^()\s]*\)/;

/** Same length as `s`, with escapes and complete code spans blanked out, so cuts never look inside them. */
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
      if (close !== -1) {
        out += "\u0001".repeat(close + ticks - i);
        i = close + ticks;
        continue;
      }
      out += s.slice(i, i + ticks);
      i += ticks;
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

/** Drops mid-line heading markers outside code spans; everything else stays as written. */
function dropHeadingMarkers(s: string): string {
  let out = "";
  let last = 0;
  for (const m of maskInlineCode(s).matchAll(PREVIEW_HEADING_RE)) {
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
  // A complete "[label]" with no target is ordinary bracketed text.
  if (end && (end[2] !== undefined || end[0].includes("]("))) {
    const label = end[1] ?? end[2] ?? "";
    text = text.slice(0, end.index) + text.slice(end.index + 1, end.index + 1 + label.length);
  }
  const start = PREVIEW_CUT_LINK_START_RE.exec(maskInlineCode(text));
  if (start) text = text.slice(0, start[1]!.length) + text.slice(start[0].length);
  return text;
}

/**
 * Start indexes of the `**` runs that can be bold delimiters: outside escapes, code spans and bare
 * URLs, and not an exponent or a run between ASCII identifier characters ("2**10", "a**b").
 */
function boldMarks(s: string): number[] {
  const marks: number[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const ticks = runLength(s, i, "`");
      const close = findClosingBackticks(s, i + ticks, ticks);
      i = close === -1 ? i + ticks : close + ticks;
      continue;
    }
    if ((ch === "h" || ch === "H") && (i === 0 || !ASCII_ALNUM_RE.test(s[i - 1]!))) {
      const url = s.slice(i).match(BARE_URL_AT_RE);
      if (url) {
        i += url[0].length;
        continue;
      }
    }
    if (ch === "*") {
      const n = runLength(s, i, "*");
      if (n === 2 && !isPowerOperator(s, i) && !isTightAscii(s, i)) marks.push(i);
      i += n;
      continue;
    }
    i++;
  }
  return marks;
}

/** Visits the text nodes of `node` outside code and links. */
function eachPlainText(node: Node, visit: (text: Node) => void): void {
  for (const child of Array.from(node.childNodes)) {
    if (!("tagName" in child)) visit(child);
    else if (!/^(?:code|pre|a)$/i.test(String((child as Element).tagName))) eachPlainText(child, visit);
  }
}

/** `**` left as literal text when `text` is rendered without dropping anything. */
function literalBoldCount(text: string): number {
  const scratch = document.createElement("div");
  renderInlineInto(scratch, text, { chat: true });
  let n = 0;
  eachPlainText(scratch, (t) => (n += (t.textContent ?? "").split("**").length - 1));
  return n;
}

/** Pairs (in order) whose inner side touches a space: "** 2. **" rather than "**下書き**". */
function loosePairCount(text: string): number {
  const marks = boldMarks(text);
  let n = 0;
  for (let k = 0; k + 1 < marks.length; k += 2) {
    if (SPACE_RE.test(text[marks[k]! + 2] ?? "") || SPACE_RE.test(text[marks[k + 1]! - 1] ?? "")) n++;
  }
  return n;
}

/**
 * Renders a bot's one-line chat preview: Orca's `lastSaid`, already flattened to a single line and
 * cut at a fixed length, often mid-token and at either end. Inline Markdown only (bold, code, links,
 * item chips) with the same safe chat rules as reply bubbles. Mid-line heading markers, cut links,
 * and a bold marker whose partner a cut took are dropped; every other character stays.
 */
export function renderChatPreview(parent: HTMLElement, raw: string): void {
  let text = dropCutLinks(dropHeadingMarkers(String(raw ?? "")));
  // A cut can orphan at most one `**` at each end. Drop the first or the last candidate marker only
  // when that leaves fewer literal `**` behind (then fewer space-padded pairs; the end wins a tie,
  // as Orca usually cuts there). Exponents, runs inside words or URLs, and escapes are never dropped.
  for (let round = 0; round < 2; round++) {
    const stray = literalBoldCount(text);
    const marks = boldMarks(text);
    if (stray === 0 || marks.length === 0) break;
    const without = (at: number) => text.slice(0, at) + text.slice(at + 2);
    const options = [without(marks[marks.length - 1]!), without(marks[0]!)].map((t) => ({
      t,
      stray: literalBoldCount(t),
      loose: loosePairCount(t),
    }));
    const best = options[1]!.stray < options[0]!.stray ||
      (options[1]!.stray === options[0]!.stray && options[1]!.loose < options[0]!.loose)
      ? options[1]!
      : options[0]!;
    if (best.stray >= stray) break;
    text = best.t;
  }
  renderInlineInto(parent, text, { chat: true, dropUnpaired: true });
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
  return false;
}

function renderInlineLines(target: HTMLElement, textLines: string[], chat: boolean): void {
  const lines = textLines.map((line) => line.replace(/[ \t]+$/, "").replace(/\\$/, ""));
  if (chat) {
    // Chat keeps newlines as text (for plain-text reads as well as layout), so a single inline pass
    // lets bold and code span a soft line break, as in CommonMark ("**first\nsecond**").
    renderInlineInto(target, lines.join("\n"), { chat });
    return;
  }
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) target.appendChild(document.createElement("br"));
    renderInlineInto(target, lines[i]!, { chat });
  }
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
  pre.className = "orig-md-pre";
  if (lang) pre.dataset.lang = lang;
  const code = document.createElement("code");
  code.textContent = codeLines.join("\n");
  pre.appendChild(code);

  if (lang) {
    const wrap = document.createElement("div");
    wrap.className = "orig-md-codeblock";
    const badge = document.createElement("div");
    badge.className = "orig-md-code-lang";
    badge.textContent = lang;
    wrap.append(badge, pre);
    return { node: wrap, nextIdx: i };
  }
  return { node: pre, nextIdx: i };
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
    const textLines: string[] = [item.content];
    let flushedOnce = false;

    const flushText = () => {
      if (textLines.length === 0) return;
      if (!flushedOnce) {
        const span = document.createElement("span");
        span.className = "orig-md-li-body";
        renderInlineLines(span, textLines, chat);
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

function renderBlocksInto(parent: HTMLElement, lines: string[], depth: number, chat: boolean): void {
  if (depth >= MAX_BLOCK_DEPTH) {
    const p = document.createElement("p");
    p.className = "orig-md-p";
    renderInlineLines(p, lines, chat);
    parent.appendChild(p);
    return;
  }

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
      tbl.header.forEach((cell, colIdx) => {
        const th = document.createElement("th");
        const align = tbl.aligns[colIdx];
        if (align) th.style.textAlign = align;
        renderInlineInto(th, cell, { chat });
        hRow.appendChild(th);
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
          renderInlineInto(td, cells[colIdx] ?? "", { chat });
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
        i++;
      }
      if (tbody.childNodes.length > 0) table.appendChild(tbody);
      wrap.appendChild(table);
      parent.appendChild(wrap);
      continue;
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

/** Renders block-level + inline Markdown into `parent` (strictly DOM APIs, zero innerHTML). */
export function renderMarkdownBlock(parent: HTMLElement, raw: string, { chat = false } = {}): void {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return;
  renderBlocksInto(parent, text.split("\n"), 0, chat);
}
