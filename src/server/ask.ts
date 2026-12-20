// Orca "ask" -> SWIPEDECK card.
//
// Bots ask the owner by posting a comment event whose `data.ask` is
//   { context: string, questions: [{ prompt, options: [{ label, detail? }], recommended: index }] }
// and the owner's answer is a later comment event with `data.answers = <ask event id>`.
// Everything here is pure (no I/O) so it can be tested against the demo asks in ./demo-asks.

import type {
  AskQuestionCard,
  CardKind,
  CompareFields,
  CodeBlock,
  CardLayers,
  CardRisk,
  ChoiceMap,
  ChoiceOption,
  OptionOnSelect,
  OptionWake,
  PlainOption,
  Reversible,
  Term,
} from "../shared/types";
import { allChoices, COMPARE_KEYS, OPTION_ON_SELECT_VALUES, OPTION_WAKE_VALUES } from "../shared/types";
import type { MultiSource } from "../shared/types";
import type { WhitelistedAction } from "../shared/types";
import { actionDirective, validateAction, validateAskKeys } from "./action-input";
import { bindAction } from "./actions";
import { multiHint } from "../shared/multi-hint";

export interface RawAskOption extends CompareFields {
  action?: WhitelistedAction;
  label?: string;
  detail?: string;
  /**
   * Structured layer 2 (alternative to writing the grammar into `detail`). When set, these win over
   * the same field parsed from `detail`; `detail` is filled in from them when it is omitted.
   */
  effect?: string;
  agentDoes?: string;
  /** Alias of agentDoes (the Orca grammar calls it `Bot:`). */
  botDoes?: string;
  youDo?: string;
  reversible?: boolean | Reversible;
  /** Why the choice cannot be undone (an irreversible option without it is only flagged, never red). */
  why?: string;
  /** Optional wake policy ("default" | "immediate" | "none") when selected without note/comment/clarify. */
  wake?: OptionWake;
  /** Optional completion intent ("none" | "done") when selected without note/comment/clarify. */
  onSelect?: OptionOnSelect;
}

export interface RawAskQuestion {
  prompt?: string;
  options?: RawAskOption[];
  recommended?: number;
  /** Orca `--multi` / inbox / MCP: the owner may pick several options in one reply. */
  multi?: boolean;
}

export interface RawAsk {
  context?: string;
  questions?: RawAskQuestion[];
}

export interface RawAskEvent {
  id?: string;
  kind?: string;
  at?: number;
  data?: {
    text?: string;
    ask?: RawAsk;
    answers?: string;
  };
}

/** The ask the owner still has to answer: the latest ask event no later comment answers. */
export function findPendingAsk(events: RawAskEvent[] | undefined): { eventId: string; ask: RawAsk; text?: string } | null {
  const list = events ?? [];
  const answered = new Set<string>();
  for (const ev of list) {
    const a = ev.data?.answers;
    if (typeof a === "string") answered.add(a);
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const ev = list[i]!;
    const ask = ev.data?.ask;
    if (!ev.id || !ask || !Array.isArray(ask.questions) || ask.questions.length === 0) continue;
    if (answered.has(ev.id)) return null; // the newest ask is answered: nothing pending
    const text = ev.data?.text;
    return typeof text === "string" ? { eventId: ev.id, ask, text } : { eventId: ev.id, ask };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Layer 1: the context lines the bot writes for the owner
// ---------------------------------------------------------------------------

const LINE_KEYS = {
  decide: /^\s*(?:[-*]\s*)?(?:\*\*)?決めること(?:\*\*)?\s*[:：]\s*(.+)$/,
  stopped: /^\s*(?:[-*]\s*)?(?:\*\*)?止まっているもの(?:\*\*)?\s*[:：]\s*(.+)$/,
  reassurance: /^\s*(?:[-*]\s*)?(?:\*\*)?安心材料(?:\*\*)?\s*[:：]\s*(.+)$/,
  terms: /^\s*(?:[-*]\s*)?(?:\*\*)?用語(?:\*\*)?\s*[:：]\s*(.+)$/,
  before: /^\s*(?:[-*]\s*)?(?:\*\*)?(?:変更前|Before)(?:\*\*)?\s*[:：](?:\*\*)?\s*(\S.*)$/,
  after: /^\s*(?:[-*]\s*)?(?:\*\*)?(?:変更後|After)(?:\*\*)?\s*[:：](?:\*\*)?\s*(\S.*)$/,
} as const;

/** `npm＝配る置き場 ／ OIDC＝…` (also accepts `=`, `:` and `；` / `;` separators). */
export function parseTerms(s: string): Term[] {
  const out: Term[] = [];
  for (const part of s.split(/\s*[／;；]\s*/)) {
    const m = part.match(/^(.+?)\s*[＝=：:]\s*(.+)$/);
    if (!m) continue;
    const word = m[1]!.trim();
    const note = m[2]!.trim();
    if (word && note && word.length <= 40) out.push({ word, note: note.slice(0, 200) });
  }
  return out.slice(0, 12);
}

/** Code / diff blocks per card and characters per block (a phone shows a short excerpt; layer 3 keeps the rest). */
export const CODE_BLOCKS_MAX = 8;
export const CODE_BLOCK_CHARS_MAX = 8000;
export const CODE_LABEL_MAX = 120;
export const CODE_LANG_RE = /^[A-Za-z0-9+#._-]{1,32}$/;

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)\s*$/;

/** Clips a block to CODE_BLOCK_CHARS_MAX (marking the cut) and drops a trailing newline. */
export function clipCode(content: string): string {
  const s = content.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return s.length > CODE_BLOCK_CHARS_MAX ? `${s.slice(0, CODE_BLOCK_CHARS_MAX)}\n…` : s;
}

/**
 * Splits fenced code blocks (```lang … ``` or ~~~) out of a context. Returns the prose lines (fence
 * contents removed, so a `決めること:` inside code is never read as a layer) and at most
 * CODE_BLOCKS_MAX blocks. An unclosed fence runs to the end. Pure strings; nothing is rendered here.
 */
export function extractCodeBlocks(text: string): { prose: string[]; blocks: CodeBlock[] } {
  const prose: string[] = [];
  const blocks: CodeBlock[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(FENCE_OPEN);
    if (!m) {
      prose.push(lines[i]!);
      continue;
    }
    const fence = m[1]!;
    const close = new RegExp(`^\\s{0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`);
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && !close.test(lines[j]!); j++) body.push(lines[j]!);
    i = j;
    if (blocks.length >= CODE_BLOCKS_MAX) continue;
    const content = clipCode(body.join("\n"));
    if (!content.trim()) continue;
    const lang = m[2] && CODE_LANG_RE.test(m[2]) ? m[2].toLowerCase() : undefined;
    blocks.push({ ...(lang ? { lang } : {}), content });
  }
  return { prose, blocks };
}

export function parseLayers(context: string | undefined, firstPrompt: string): CardLayers {
  const original = String(context ?? "");
  const layers: CardLayers = { plain: false, decide: firstPrompt, terms: [], original };
  const { prose, blocks } = extractCodeBlocks(original);
  if (blocks.length) layers.codeBlocks = blocks;
  for (const line of prose) {
    let m = line.match(LINE_KEYS.decide);
    if (m) {
      layers.decide = m[1]!.trim();
      layers.plain = true;
      continue;
    }
    m = line.match(LINE_KEYS.stopped);
    if (m) {
      layers.stopped = m[1]!.trim();
      continue;
    }
    m = line.match(LINE_KEYS.reassurance);
    if (m) {
      layers.reassurance = m[1]!.trim();
      continue;
    }
    m = line.match(LINE_KEYS.before);
    if (m) {
      // First one wins: the inbox writes its structured fields above the agent's raw context.
      layers.before ??= m[1]!.trim();
      continue;
    }
    m = line.match(LINE_KEYS.after);
    if (m) {
      layers.after ??= m[1]!.trim();
      continue;
    }
    m = line.match(LINE_KEYS.terms);
    if (m) layers.terms.push(...parseTerms(m[1]!));
  }
  return layers;
}

// ---------------------------------------------------------------------------
// Layer 2: one option's detail
// ---------------------------------------------------------------------------

/** `detail` labels of the comparison fields, Japanese and English. */
const COMPARE_SEGMENTS: ReadonlyArray<readonly [keyof CompareFields, RegExp]> = [
  ["change", /^(?:変わること|変わる|何が変わるか|change)\s*[:：]\s*(.*)$/i],
  ["pros", /^(?:よい点|良い点|pros?)\s*[:：]\s*(.*)$/i],
  ["cons", /^(?:悪い点|注意点|cons?)\s*[:：]\s*(.*)$/i],
  ["effort", /^(?:手間|effort)\s*[:：]\s*(.*)$/i],
];

const EFFECT_SEGMENT = /^(?:起きること|effect)\s*[:：]\s*(.*)$/i;

const CONTROL_DIRECTIVE_SEG = /^(?:(?:自動完了|auto-done|起こさない|no-wake)$|action:)/i;

/**
 * Matches a known option-detail segment label at the start of the remaining text (after a `/` or `／`
 * separator). Checking for a known label prevents fullwidth `／` inside prose or parenthetical notes
 * (e.g. `（コメント／分からんは即時）`, `長寿チャット／手順書短縮`) from splitting a field mid-sentence
 * and leaking fragments into `effect`.
 */
const KNOWN_SEGMENT_START =
  /^(?:(?:変わること|変わる|何が変わるか|よい点|良い点|悪い点|注意点|手間|起きること|あなた|bot|agent|change|pros?|cons?|effort|effect|you|action)\s*[:：]|(?:戻せない|戻せる|irreversible|reversible|自動完了|起こさない|auto-done|no-wake)(?:\s*$|\s*\n|\s*[（(:：]|\s*／|\s+\/))/i;

const OPEN_TO_CLOSE: Record<string, string> = {
  "(": ")",
  "（": "）",
  "「": "」",
  "『": "』",
  "[": "]",
  "【": "】",
  "［": "］",
};
const CLOSE_TO_OPEN: Record<string, string> = {
  ")": "(",
  "）": "（",
  "」": "「",
  "』": "『",
  "]": "[",
  "】": "【",
  "］": "［",
};

const isInlineSpace = (c: string): boolean => c === " " || c === "\u3000";

/**
 * Splits a single line of an option's `detail` into segments in O(N) time without regex backtracking.
 * Operating per line prevents an unclosed bracket on one line from pairing with a closing bracket on
 * the next line (which would otherwise underflow depth and suppress later field / hold markers).
 */
function splitDetailLine(line: string, out: string[]): void {
  const n = line.length;
  if (!n) return;

  // Mark balanced bracket/parenthesis pairs on this line only so unmatched openers never suppress breaks.
  const paired = new Uint8Array(n);
  const stacks: Record<string, number[]> = { "(": [], "（": [], "「": [], "『": [], "[": [], "【": [], "［": [] };
  for (let i = 0; i < n; i++) {
    const ch = line[i]!;
    if (OPEN_TO_CLOSE[ch]) {
      stacks[ch]!.push(i);
    } else if (CLOSE_TO_OPEN[ch]) {
      const openIdx = stacks[CLOSE_TO_OPEN[ch]!]!.pop();
      if (openIdx !== undefined) {
        paired[openIdx] = 1;
        paired[i] = 1;
      }
    }
  }

  let start = 0;
  let depth = 0;
  for (let i = 0; i < n; i++) {
    const ch = line[i]!;
    if (paired[i]) {
      if (OPEN_TO_CLOSE[ch]) depth++;
      else depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;
    const isFullSlash = ch === "／";
    const isAsciiSlash =
      ch === "/" && i > start && isInlineSpace(line[i - 1]!) && i + 1 < n && isInlineSpace(line[i + 1]!);
    if (!isFullSlash && !isAsciiSlash) continue;
    // Skip ASCII and ideographic spaces after the slash and check whether a known segment label follows
    // (or the preceding segment itself is a standalone control directive like `自動完了` / `no-wake`).
    let j = i + 1;
    while (j < n && isInlineSpace(line[j]!)) j++;
    const seg = line.slice(start, i).trim();
    if (j < n && (KNOWN_SEGMENT_START.test(line.slice(j)) || CONTROL_DIRECTIVE_SEG.test(seg))) {
      if (seg) out.push(seg);
      start = j;
      i = j - 1;
    }
  }
  const tail = line.slice(start).trim();
  if (tail) out.push(tail);
}

/**
 * Splits an option's `detail` into segments in O(N) time without regex backtracking:
 * - Newlines always separate segments (each line is bracket-matched independently).
 * - Fullwidth `／` and whitespace-bounded ASCII ` / ` separate segments ONLY when outside balanced
 *   parentheses/brackets (`()`, `（）`, `「」`, `『』`, `[]`, `【】`, `［］`) AND followed by a known field label.
 * - Raw tabs are normalized to spaces so pre-wrap option rows never jump to tab stops.
 */
function detailSegments(detail: string | undefined): string[] {
  const raw = String(detail ?? "").replace(/\r\n?/g, "\n").replace(/\t+/g, " ");
  if (!raw.trim()) return [];
  const out: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim()) splitDetailLine(line, out);
  }
  return out;
}

/**
 * Removes control-only option directives (`自動完了` / `auto-done` / `起こさない` / `no-wake`) from a
 * display detail string so raw directives never appear on card faces, 原文, or History Detail.
 * Leaves strings without any control directives verbatim (byte-identical for legacy options).
 */
export function stripControlDirectives(detail: string | undefined): string {
  const raw = String(detail ?? "").trim();
  if (!raw) return "";
  const segs = detailSegments(raw);
  if (!segs.some((s) => CONTROL_DIRECTIVE_SEG.test(s))) return raw;
  if (segs.some(s => /^action:/i.test(s))) {
    // Keep each visible segment's original separator (including mixed / and ／).
    const normalized = raw.replace(/\r\n?/g, "\n").replace(/\t+/g, " ");
    let end = 0, visible = "";
    for (const seg of segs) {
      const i = normalized.indexOf(seg, end);
      if (!CONTROL_DIRECTIVE_SEG.test(seg)) visible += (visible ? normalized.slice(end, i) : "") + seg;
      end = i + seg.length;
    }
    return visible;
  }
  const sep = !raw.includes("／") && /\s\/\s/.test(raw) ? " / " : " ／ ";
  return segs.filter((s) => !CONTROL_DIRECTIVE_SEG.test(s)).join(sep);
}

/** Only standalone option-detail directives are executable. A duplicate is ambiguous. */
export function optionAction(o: RawAskOption, inbox: boolean): WhitelistedAction | undefined {
  const directives = detailSegments(o.detail).filter(s => /^action:/i.test(s));
  if (directives.length + Number(o.action !== undefined) > 1) throw new Error("Ambiguous action");
  if (directives[0]) {
    if ((o.detail ?? "").split(/[\r\n]/).some(line => line.includes("\t") && /action:/i.test(line))) throw new Error("Invalid action directive");
    return actionDirective(directives[0], inbox);
  }
  if (o.action !== undefined) return validateAction(o.action, inbox);
}

/**
 * What the question gate needs to know about an option's fields. `compares`: it came with a comparison
 * field. `states`: the card will have something to say about what choosing it does: a change, an effect
 * (which is also where unlabelled `detail` text goes), what the agent will do, or why it can't be undone.
 */
export function optionFieldUse(o: RawAskOption): { compares: boolean; states: boolean } {
  const p = plainForOption(o);
  return {
    compares: COMPARE_KEYS.some((key) => !!p[key]),
    states: !!(p.change || p.effect || p.botDoes || p.why),
  };
}

/**
 * Splits `起きること: … ／ Bot: … ／ あなた: … ／ 戻せない（理由）` (segments separated by ／ or newlines).
 * English labels work the same way: `Effect:`, `Agent:` / `Bot:`, `You:`, `Reversible`,
 * `Irreversible (reason)` / `Irreversible: reason`. Unlabelled text becomes `effect`, so an
 * old-style detail still shows as one line.
 */
export function parsePlainOption(detail: string | undefined): PlainOption {
  const plain: PlainOption = { reversible: "unknown" };
  const effect: string[] = [];
  for (const seg of detailSegments(detail)) {
    if (/^action:/i.test(seg)) continue;
    const field = COMPARE_SEGMENTS.find(([, re]) => re.test(seg));
    if (field) {
      // A repeated label (or 悪い点 next to 注意点) adds to the cell: no line of the asker's is dropped.
      const value = seg.match(field[1])![1]!.trim();
      if (value) plain[field[0]] = plain[field[0]] ? `${plain[field[0]]} / ${value}` : value;
      continue;
    }
    let m = seg.match(/^(?:戻せない|irreversible)\s*(?:[（(](.+)[)）]|[:：]\s*(.*))?$/i);
    if (m) {
      plain.reversible = "no";
      const why = (m[1] ?? m[2] ?? "").trim();
      if (why) plain.why = why;
      continue;
    }
    if (/^(?:戻せる|reversible)\s*(?:[（(].*[)）])?$/i.test(seg)) {
      plain.reversible = "yes";
      continue;
    }
    if (/^(?:自動完了|auto-done)$/i.test(seg)) {
      plain.wake = "none";
      plain.onSelect = "done";
      continue;
    }
    if (/^(?:起こさない|no-wake)$/i.test(seg)) {
      plain.wake = "none";
      continue;
    }
    m = seg.match(/^(?:あなた|you)\s*[:：]\s*(.*)$/i);
    if (m) {
      const v = m[1]!.trim();
      if (v) plain.youDo = v;
      continue;
    }
    m = seg.match(/^(?:bot|agent)\s*[:：]\s*(.*)$/i);
    if (m) {
      const v = m[1]!.trim();
      if (v) plain.botDoes = v;
      continue;
    }
    m = seg.match(EFFECT_SEGMENT);
    if (m) {
      const v = m[1]!.trim();
      if (v) effect.push(v);
      continue;
    }
    effect.push(seg.trim());
  }
  if (effect.length) plain.effect = effect.join(" ");
  return plain;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** `reversible` of a structured option: true / "yes" -> yes, false / "no" -> no, "unknown" -> unknown. */
export function normalizeReversible(v: unknown): Reversible | undefined {
  if (v === true || v === "yes") return "yes";
  if (v === false || v === "no") return "no";
  if (v === "unknown") return "unknown";
  return undefined;
}

/** True when the option carries any structured layer-2 field. */
export function hasStructuredFields(o: RawAskOption): boolean {
  return [o.effect, o.agentDoes, o.botDoes, o.youDo, o.why, ...COMPARE_KEYS.map((k) => o[k])].some((v) => str(v) !== undefined) || normalizeReversible(o.reversible) !== undefined;
}

/** Layer 2 of one option: `detail` parsed, then the structured fields laid over it. */
export function plainForOption(o: RawAskOption): PlainOption {
  const plain = parsePlainOption(o.detail);
  const effect = str(o.effect);
  const agent = str(o.agentDoes) ?? str(o.botDoes);
  const you = str(o.youDo);
  const why = str(o.why);
  const rev = normalizeReversible(o.reversible);
  if (effect) plain.effect = effect;
  for (const key of COMPARE_KEYS) {
    const value = str(o[key]);
    if (value) plain[key] = value;
  }
  if (agent) plain.botDoes = agent;
  if (you) plain.youDo = you;
  if (rev) plain.reversible = rev;
  if (plain.reversible !== "no") delete plain.why;
  if (why && plain.reversible === "no") plain.why = why;
  if (typeof o.wake === "string" && (OPTION_WAKE_VALUES as readonly string[]).includes(o.wake)) {
    plain.wake = o.wake;
  }
  if (typeof o.onSelect === "string" && (OPTION_ON_SELECT_VALUES as readonly string[]).includes(o.onSelect)) {
    plain.onSelect = o.onSelect;
  }
  return plain;
}

/** The Orca detail grammar for a structured option, so text-only viewers (layer 3, MCP) read the same thing. */
export function composeDetail(p: PlainOption): string {
  const parts: string[] = [];
  if (p.change) parts.push(`変わること: ${p.change}`);
  if (p.effect) parts.push(`起きること: ${p.effect}`);
  if (p.pros) parts.push(`よい点: ${p.pros}`);
  if (p.cons) parts.push(`悪い点: ${p.cons}`);
  if (p.effort) parts.push(`手間: ${p.effort}`);
  if (p.botDoes) parts.push(`Bot: ${p.botDoes}`);
  if (p.youDo) parts.push(`あなた: ${p.youDo}`);
  if (p.reversible === "yes") parts.push("戻せる");
  else if (p.reversible === "no") parts.push(p.why ? `戻せない（${p.why}）` : "戻せない");
  return parts.join(" ／ ");
}

// ---------------------------------------------------------------------------
// Choices: right = recommended, then left, up, down (options 1..4). Options 5+ go to the tap rows.
// ---------------------------------------------------------------------------

const SWIPE_SLOTS = ["right", "left", "up", "down"] as const;

export function buildQuestionCard(q: RawAskQuestion, index: number, allowActions = true): AskQuestionCard {
  const options = (q.options ?? [])
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => typeof o?.label === "string" && o.label.trim());
  const explicitRec = Number.isInteger(q.recommended) && options.some(({ i }) => i === q.recommended) ? q.recommended! : undefined;
  // Multi-select: the asker's flag first, then the prompt's own wording (needs 2+ real options).
  let multi: MultiSource | undefined;
  let hintPhrase: string | undefined;
  if (options.length >= 2) {
    if (q.multi === true) multi = "ask";
    else {
      const h = multiHint(String(q.prompt ?? ""));
      if (h.hit) {
        multi = "hint";
        hintPhrase = h.phrase;
      }
    }
  }
  // Single select: the recommended (or the first) reply goes on the right. Only an asker's explicit
  // `multi: true` keeps the checklist order with an explicit-only recommendation. A wording hint is a
  // guess, so its card keeps the single-select layout (legacy `direction` payloads mean exactly what they
  // meant before, and 単一に戻す lands on 右 = 推奨); the client shows multi rows in agent order instead.
  const rec = multi === "ask" ? explicitRec : (explicitRec ?? options[0]?.i);
  const ordered = multi === "ask" || rec === undefined ? options : [options.find(({ i }) => i === rec)!, ...options.filter(({ i }) => i !== rec)];
  const choices: ChoiceMap = { right: null, left: null, up: null, down: null };
  const more: ChoiceOption[] = [];
  ordered.forEach(({ o, i }, slot) => {
    const plain = plainForOption(o);
    const opt: ChoiceOption = {
      kind: "reply",
      label: o.label!.trim(),
      recommended: i === rec,
      replyIndex: i,
      plain,
      ...(plain.wake ? { wake: plain.wake } : {}),
      ...(plain.onSelect ? { onSelect: plain.onSelect } : {}),
    };
    // Invalid external Orca data is inert. Inbox/MCP reject it before storing.
    try {
      const action = allowActions ? optionAction(o, false) : undefined;
      if (action) {
        validateAskKeys(o, false);
        bindAction(opt, action);
      }
    } catch { /* keep the ordinary handoff */ }
    const cleanDetail = stripControlDirectives(o.detail);
    if (cleanDetail) opt.detail = cleanDetail;
    else if (hasStructuredFields(o)) {
      const composed = composeDetail(plain);
      if (composed) opt.detail = composed;
    }
    const dir = SWIPE_SLOTS[slot];
    if (dir) choices[dir] = opt;
    else more.push(opt);
  });
  return {
    index,
    prompt: String(q.prompt ?? "").trim(),
    choices,
    more,
    ...(multi ? { multi } : {}),
    ...(multi === "hint" && hintPhrase ? { multiHintPhrase: hintPhrase } : {}),
    ...(multi === "hint" && explicitRec === undefined && rec !== undefined ? { implicitRecommended: true as const } : {}),
  };
}

// ---------------------------------------------------------------------------
// Kind and risk
// ---------------------------------------------------------------------------

/** Labels at least this long read as sentences, so 2 of them are laid out side by side. */
export const AB_TEXT_MIN = 12;

export function decideKind(questions: AskQuestionCard[], hasMedia: boolean): CardKind {
  if (questions.length >= 2) return "sequence";
  const q = questions[0];
  const opts = q ? allChoices(q.choices, q.more) : [];
  if (opts.length >= 3 || (q?.multi && opts.length >= 2)) return "multi";
  if (opts.length === 2) {
    if (hasMedia) return "ab-media";
    if (opts.every((o) => o.label.length >= AB_TEXT_MIN)) return "ab-text";
    return "confirm";
  }
  return hasMedia ? "review" : "open";
}

const RISK_WORDS = /公開|本番|削除|消す|送信|支払|課金|publish|deploy|delete|drop\s+table|force[- ]push|rm\s+-rf|取り消せない|戻せない|irreversible/i;

export function decideRisk(questions: AskQuestionCard[]): CardRisk {
  const all = questions.flatMap((q) => allChoices(q.choices, q.more));
  const hard = all.find((c) => c.plain?.reversible === "no" && c.plain.why);
  if (hard) return { irreversible: true, why: hard.plain!.why!, suspected: true };
  if (all.some(c => c.irreversible)) return { irreversible: true, suspected: true };
  const text = [...questions.map((q) => q.prompt), ...all.map((c) => `${c.label} ${c.detail ?? ""}`)].join("\n");
  // An option marked irreversible without a reason is never red (no hold), but always flagged.
  const unexplained = all.some((c) => c.plain?.reversible === "no");
  return { irreversible: false, suspected: unexplained || RISK_WORDS.test(text) };
}

/** Everything the card needs from one ask. */
export function askToCardParts(ask: RawAsk, hasMedia: boolean): {
  questions: AskQuestionCard[];
  layers: CardLayers;
  kind: CardKind;
  risk: CardRisk;
} {
  let allowActions = true;
  try { validateAskKeys(ask, false); }
  catch { allowActions = false; }
  const questions = (ask.questions ?? []).slice(0, 8).map((q, i) => buildQuestionCard(q, i, allowActions));
  const layers = parseLayers(ask.context, questions[0]?.prompt ?? "");
  return { questions, layers, kind: decideKind(questions, hasMedia), risk: decideRisk(questions) };
}
