// Orca "ask" -> SWIPEDECK card.
//
// Bots ask the owner by posting a comment event whose `data.ask` is
//   { context: string, questions: [{ prompt, options: [{ label, detail? }], recommended: index }] }
// and the owner's answer is a later comment event with `data.answers = <ask event id>`.
// Everything here is pure (no I/O) so it can be tested against the demo asks in ./demo-asks.

import type {
  AskQuestionCard,
  CardKind,
  CardLayers,
  CardRisk,
  ChoiceMap,
  ChoiceOption,
  PlainOption,
  Term,
} from "../shared/types";
import { allChoices } from "../shared/types";

export interface RawAskOption {
  label?: string;
  detail?: string;
}

export interface RawAskQuestion {
  prompt?: string;
  options?: RawAskOption[];
  recommended?: number;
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

export function parseLayers(context: string | undefined, firstPrompt: string): CardLayers {
  const original = String(context ?? "");
  const layers: CardLayers = { plain: false, decide: firstPrompt, terms: [], original };
  for (const line of original.split(/\r?\n/)) {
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
    m = line.match(LINE_KEYS.terms);
    if (m) layers.terms.push(...parseTerms(m[1]!));
  }
  return layers;
}

// ---------------------------------------------------------------------------
// Layer 2: one option's detail
// ---------------------------------------------------------------------------

/**
 * Splits `起きること: … ／ Bot: … ／ あなた: … ／ 戻せない（理由）`.
 * Unlabelled text becomes `effect`, so an old-style detail still shows as one line.
 */
export function parsePlainOption(detail: string | undefined): PlainOption {
  const plain: PlainOption = { reversible: "unknown" };
  const effect: string[] = [];
  for (const raw of String(detail ?? "").split(/\s*(?:／|\r?\n)\s*/)) {
    const seg = raw.trim();
    if (!seg) continue;
    let m = seg.match(/^戻せない\s*(?:[（(](.+?)[)）]|[:：]\s*(.+))?$/);
    if (m) {
      plain.reversible = "no";
      const why = (m[1] ?? m[2] ?? "").trim();
      if (why) plain.why = why;
      continue;
    }
    if (/^戻せる\s*(?:[（(].*[)）])?$/.test(seg)) {
      plain.reversible = "yes";
      continue;
    }
    m = seg.match(/^あなた\s*[:：]\s*(.+)$/);
    if (m) {
      plain.youDo = m[1]!.trim();
      continue;
    }
    m = seg.match(/^Bot\s*[:：]\s*(.+)$/i);
    if (m) {
      plain.botDoes = m[1]!.trim();
      continue;
    }
    m = seg.match(/^起きること\s*[:：]\s*(.+)$/);
    effect.push((m ? m[1]! : seg).trim());
  }
  if (effect.length) plain.effect = effect.join(" ");
  return plain;
}

// ---------------------------------------------------------------------------
// Choices: right = recommended, then left, up, down (options 1..4). Options 5+ go to the tap rows.
// ---------------------------------------------------------------------------

const SWIPE_SLOTS = ["right", "left", "up", "down"] as const;

export function buildQuestionCard(q: RawAskQuestion, index: number): AskQuestionCard {
  const options = (q.options ?? [])
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => typeof o?.label === "string" && o.label.trim());
  const rec = Number.isInteger(q.recommended) && options.some(({ i }) => i === q.recommended) ? q.recommended! : options[0]?.i;
  const ordered = rec === undefined ? options : [options.find(({ i }) => i === rec)!, ...options.filter(({ i }) => i !== rec)];
  const choices: ChoiceMap = { right: null, left: null, up: null, down: null };
  const more: ChoiceOption[] = [];
  ordered.forEach(({ o, i }, slot) => {
    const opt: ChoiceOption = {
      kind: "reply",
      label: o.label!.trim(),
      recommended: i === rec,
      replyIndex: i,
      plain: parsePlainOption(o.detail),
    };
    if (o.detail && o.detail.trim()) opt.detail = o.detail.trim();
    const dir = SWIPE_SLOTS[slot];
    if (dir) choices[dir] = opt;
    else more.push(opt);
  });
  return { index, prompt: String(q.prompt ?? "").trim(), choices, more };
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
  if (opts.length >= 3) return "multi";
  if (opts.length === 2) {
    if (hasMedia) return "ab-media";
    if (opts.every((o) => o.label.length >= AB_TEXT_MIN)) return "ab-text";
    return "confirm";
  }
  return hasMedia ? "review" : "open";
}

const RISK_WORDS = /公開|本番|削除|消す|送信|支払|課金|publish|deploy|delete|drop\s+table|force[- ]push|rm\s+-rf|取り消せない|戻せない/i;

export function decideRisk(questions: AskQuestionCard[]): CardRisk {
  const all = questions.flatMap((q) => allChoices(q.choices, q.more));
  const hard = all.find((c) => c.plain?.reversible === "no" && c.plain.why);
  if (hard) return { irreversible: true, why: hard.plain!.why!, suspected: true };
  const text = [...questions.map((q) => q.prompt), ...all.map((c) => `${c.label} ${c.detail ?? ""}`)].join("\n");
  return { irreversible: false, suspected: RISK_WORDS.test(text) };
}

/** Everything the card needs from one ask. */
export function askToCardParts(ask: RawAsk, hasMedia: boolean): {
  questions: AskQuestionCard[];
  layers: CardLayers;
  kind: CardKind;
  risk: CardRisk;
} {
  const questions = (ask.questions ?? []).slice(0, 8).map((q, i) => buildQuestionCard(q, i));
  const layers = parseLayers(ask.context, questions[0]?.prompt ?? "");
  return { questions, layers, kind: decideKind(questions, hasMedia), risk: decideRisk(questions) };
}
