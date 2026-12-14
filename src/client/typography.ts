// Adapt jp-editorial-engine to the CSP-safe text DOM. Never parse the HTML
// formatter's output for an untrusted prompt. Latin runs keep native shaping.
import { segmentJapaneseWords } from "jp-editorial-engine";
import { probeFontPairOnCanvas } from "jp-editorial-engine/wao";
import { solveCanvasOpticalKerning } from "jp-editorial-engine/optical";

const cjk = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
const between = /^(?:を|は|が|に|へ|と|で|の|も|から|ので|まで|なら|です|ます|か|て|だ|た|や|、|。|？|！|」|』|）|\]|\))/u;
const glueLead = /^[+＋×・/／]/u;
const glueTrail = /[+＋×・/／「『（]$/u;

const PROTECTED_RE =
  /「[^「」\r\n]{1,16}」|『[^『』\r\n]{1,16}』|（[^（）\r\n]{1,14}）|(?:\d{1,2}\/\d{1,2}[ 　])?\d{1,2}:\d{2}|(?:[A-Z][A-Za-z0-9._-]* +)?(?:(?:全)?\d{1,4}(?:[〜～–-]\d{1,4})?(?:コマ|図解|話|本|件|枚|行|名|回|台|人|割|円|分|秒|時間|日|週|月|年)(?:[/][日週月年時])?(?:[+＋×・])?)+|[A-Za-z][A-Za-z0-9._-]*(?: [A-Z][A-Za-z0-9._-]*){0,3}/gu;

const OPTION_PROTECTED_RE =
  /「[^「」\r\n]{1,16}」|『[^『』\r\n]{1,16}』|(?:\d{1,2}\/\d{1,2}[ 　])?\d{1,2}:\d{2}|[（(]?(?:全)?\d{1,4}(?:[〜～–-]\d{1,4})?(?:コマ|図解|話|本|件|枚|行|名|回|台|人|割|円|分|秒|時間)(?:[/][日週月年時])?[）)]?|[A-Za-z][A-Za-z0-9._-]*(?: [A-Z][A-Za-z0-9._-]*){0,2}/gu;

// The engine uses NBSPs and word joiners to protect runs. Map the resulting
// boundaries back to the original string. Reject linguistic changes; copied
// prompts, accessible names and submitted answers must retain their exact text.
export function originalUnits(text: string, parts: string[]): string[] | null {
  const out: string[] = [];
  let cursor = 0;
  for (const part of parts) {
    const start = cursor;
    for (const ch of part) {
      if (ch === "\u2060" && text[cursor] !== ch) continue;
      if (!text.startsWith(ch, cursor) && !(ch === "\u00a0" && text[cursor] === " ")) return null;
      cursor += ch.length;
    }
    out.push(text.slice(start,cursor));
  }
  return cursor === text.length ? out : null;
}

/** Group short names, specifications, dates/times and quoted compounds across
 * segmenter boundaries. Longer groups retain normal break opportunities. */
export function protectedSpans(text: string): Array<readonly [number, number]> {
  return Array.from(text.matchAll(PROTECTED_RE), m => [m.index!, m.index! + m[0].length] as const);
}

export function phrases(text: string, minTailChars = 5): string[] {
  if (!cjk.test(text) || text.length > 500 || typeof Intl.Segmenter === "undefined") return [text];
  const split = segmentJapaneseWords(text, { minTailChars, preset: "ui" });
  const parts = originalUnits(text, split);
  if (!parts) return [text];
  const keep = protectedSpans(text);
  const words: string[] = [];
  let i = 0;
  for (const part of parts) {
    if (!part) continue;
    const join = keep.some(([start,end]) => i > start && i < end);
    const prev = words.at(-1);
    if (words.length && (join || /^\s+$/.test(part) || between.test(part) || glueLead.test(part) || (!!prev && glueTrail.test(prev)))) {
      words[words.length - 1] += part;
    } else words.push(part);
    i += part.length;
  }
  // Block-end tail guard: prevent short orphan fragments at the end of a heading.
  while (words.length >= 2) {
    const tail = words.at(-1)!;
    const prev = words.at(-2)!;
    const tailVisualLen = tail.replace(/[、。？！?!\s]/g, "").length;
    if (tailVisualLen < minTailChars && prev.length + tail.length <= 20) {
      words.pop();
      words[words.length - 1] += tail;
    } else break;
  }
  return words.join("") === text ? words : [text];
}

const calibrations = new Map<string,ReturnType<typeof probeFontPairOnCanvas>>();
function pair(style: CSSStyleDeclaration) {
  const jp = style.getPropertyValue("--ed-jp").trim();
  if (!jp || !style.fontFamily) return;
  const key = [jp,style.fontFamily,style.fontSize,style.fontWeight].join("|");
  let values = calibrations.get(key);
  if (!values) {
    values = probeFontPairOnCanvas(jp, style.fontFamily, Number(style.fontWeight),{fontSizePx:parseFloat(style.fontSize)});
    if (calibrations.size > 48) calibrations.clear();
    calibrations.set(key,values);
  }
  return values;
}

/** One real-font measurement per heading, with native shaping inside Latin runs.
 * No prompt is written to storage or passed through an HTML sink. */
export function setHeading(el: HTMLElement, preset: "ui" | "slide" = "ui"): void {
  const text = el.textContent ?? "";
  if (!text || text.length > 260 || !cjk.test(text) || el.querySelector("a,code,strong,em,del,.orig-md-item-ref") || typeof Intl.Segmenter === "undefined") return;
  const style = getComputedStyle(el);
  const harmony = /[a-zA-Z0-9]/.test(text) ? pair(style) : undefined;
  // A fallback font without the same Latin repertoire can cause a large
  // cross-platform correction. Keep short UI labels close to the type size.
  const latinScale = harmony ? Math.max(.92,Math.min(1.025,harmony.scale)) : 1;
  const capsScale = harmony ? Math.max(.92,Math.min(1.025,harmony.capsScale)) : 1;
  const result = solveCanvasOpticalKerning(text, {
    preset,
    fontFamily: style.fontFamily,
    fontSizePx: parseFloat(style.fontSize),
    fontWeight: Number(style.fontWeight),
    fontVariationSettings: style.fontVariationSettings,
    latinScale, capsScale, latinShiftEm:harmony?.baselineShiftEm,
    darkMode: document.documentElement.dataset.mode === "dark",
    paltActive: false,
  });
  const units = originalUnits(text,result.map(unit=>unit.char));
  if (!result.length || !units) return;
  const boundaries = new Set<number>();
  let offset = 0;
  for (const part of phrases(text)) { boundaries.add(offset); offset += part.length; }
  const frag = document.createDocumentFragment();
  let phrase = document.createElement("span");
  phrase.className = "sd-phrase";
  frag.append(phrase);
  offset = 0;
  for (const [index,unit] of result.entries()) {
    const literal = units[index]!;
    if (!literal) continue;
    if (offset && boundaries.has(offset)) {
      phrase = document.createElement("span");
      phrase.className = "sd-phrase";
      frag.append(document.createElement("wbr"),phrase);
    }
    const glyph = document.createElement("span");
    glyph.textContent = literal;
    if (/[a-zA-Z0-9]/.test(literal) && !cjk.test(literal)) {
      const caps = /^[A-Z]{2,}(?: [A-Z]{2,})*$/.test(literal);
      glyph.className = caps ? "sd-latin sd-caps" : "sd-latin";
      if (harmony) {
        glyph.style.fontSize = (caps ? capsScale : latinScale)+"em";
        glyph.style.verticalAlign = harmony.baselineShiftEm + "em";
        glyph.style.wordSpacing = harmony.wordSpaceAdjustEm + "em";
        if (caps) glyph.style.letterSpacing = harmony.capsTrackingEm + "em";
      }
    }
    if (unit.leadTrimEm) glyph.style.marginInlineStart = unit.leadTrimEm + "em";
    if (unit.trackingEm) glyph.style.marginInlineEnd = unit.trackingEm + "em";
    phrase.append(glyph);
    offset += literal.length;
  }
  for (const part of frag.querySelectorAll<HTMLElement>(".sd-phrase")) {
    const content = part.textContent ?? "";
    if (content.replace(/[ -~]/g,"").length > 13 || content.length > 22) {
      part.style.whiteSpace = "normal";
      part.style.wordBreak = "normal";
    }
  }
  el.setAttribute("aria-label", text);
  el.dataset.edPreset = preset;
  el.classList.add("sd-optical");
  el.replaceChildren(frag);
}

/** Keep short dates, times, quotes, proper nouns, ranges and rates together without
 * changing a single character in the answer or disabling wrapping on the whole line. */
export function decisionRuns(text: string): { text: string; together: boolean }[] {
  const runs: { text: string; together: boolean }[] = [];
  let last = 0;
  for (const token of text.matchAll(OPTION_PROTECTED_RE)) {
    const idx = token.index!;
    if (idx > last) runs.push({ text: text.slice(last, idx), together: false });
    runs.push({ text: token[0], together: true });
    last = idx + token[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), together: false });
  return runs;
}

export function typesetCard(root: HTMLElement, refit?: () => void): void {
  for (const label of root.querySelectorAll<HTMLElement>(".opt-label,.choice-impact")) {
    const text = label.textContent;
    if (!text || text.length > 500 || !cjk.test(text) || label.querySelector("a,code,strong,em,del,.orig-md-item-ref") || typeof document.createDocumentFragment !== "function") continue;
    const heading = label.classList.contains("opt-label") && text.length <= 120;
    const runs = decisionRuns(text);
    if (!heading && !runs.some(r => r.together)) continue;
    const frag = document.createDocumentFragment();
    for (const run of runs) {
      if (run.together) {
        const span = document.createElement("span");
        span.className = "sd-quantity";
        span.textContent = run.text;
        frag.append(span);
        continue;
      }
      const parts = heading ? phrases(run.text, 3) : [run.text];
      for (const [i, part] of parts.entries()) {
        if (i) frag.append(document.createElement("wbr"));
        frag.append(document.createTextNode(part));
      }
    }
    if (heading) label.classList.add("phrase-label");
    label.replaceChildren(frag);
  }
  const titles = [...root.querySelectorAll<HTMLElement>(".l1-decide, .seq-prompt")];
  if (!titles.length) { refit?.(); return; }
  for (const title of titles) {
    const paint = () => {
      if (!title.isConnected || !root.contains(title)) return;
      setHeading(title);
      refit?.();
    };
    if (!document.fonts) { paint(); continue; }
    const style = getComputedStyle(title);
    const face = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const sample = (title.textContent ?? "").slice(0, 260);
    if (document.fonts.check(face, sample)) paint();
    else void document.fonts.load(face, sample).then(paint, () => { /* system fallback remains readable */ });
  }
}
