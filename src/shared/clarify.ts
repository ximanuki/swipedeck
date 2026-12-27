// "分からん" (clarify) and lexicon helpers shared by server and client. Pure: no DOM, no Node.

import { CLARIFY_KNOWN_IDS, clarifyRow } from "./clarify-reasons";
import { allChoices, CLARIFY_REASONS, type Card, type ClarifyLang, type ClarifyReason, type ClarifyReasonId, type ClarifyVisualStyle, type LexiconEntry, type Term } from "./types";

/** How to show it: the name, and the sentence added to the "visual" step. */
export const CLARIFY_VISUAL_TEXT: Record<ClarifyLang, Record<ClarifyVisualStyle, { name: string; step: string }>> = {
  ja: {
    auto: { name: "おまかせ", step: "おまかせ: まず原寸の画像（仕組みや流れの話なら図解）を付けて、すぐ問いを出し直す。動画や触れる試作の方が伝わると考えたら、続けて作り、画像と一緒に付けて同じ問いを出し直す。画像で答えが出たら、作るのをやめる。" },
    compare: { name: "比較画像", step: "比較画像: 1 案 1 枚・原寸。" },
    illustration: { name: "漫画・図解", step: "漫画・図解: たとえ話と図解ボード。" },
    video: { name: "短い動画", step: "短い動画: 動き・操作感・画面の移り変わり。" },
    prototype: { name: "触れる試作", step: "触れる試作: スマホで直接押せる試作。" },
  },
  en: {
    auto: { name: "Your choice", step: "Attach full-size images first (a diagram if it is about how something works) and ask again right away. If a video or a prototype would explain it better, make it next and ask the same question again with the images and the new file together. Stop making it once the owner has answered." },
    compare: { name: "Compare images", step: "One full-size image per option." },
    illustration: { name: "Comic or diagram", step: "An analogy and a diagram board." },
    video: { name: "Short video", step: "Motion, feel and transitions." },
    prototype: { name: "Prototype", step: "A prototype to tap on the phone." },
  },
};

/** The picked reasons and how to word them. Requests and records without `reasons` read as `[reason]`, in Japanese. */
export interface ClarifyDetail {
  reason: ClarifyReason;
  reasons?: readonly ClarifyReasonId[];
  visualStyle?: ClarifyVisualStyle;
  lang?: ClarifyLang;
}

export const clarifyReasons = (r: ClarifyDetail): readonly ClarifyReasonId[] => (r.reasons?.length ? r.reasons : [r.reason]);

const isOldReason = (id: ClarifyReasonId): id is ClarifyReason => (CLARIFY_REASONS as readonly string[]).includes(id);

/**
 * The one old reason that stands for `reasons`. "term" counts only with a word or a note, because older servers
 * refuse it without one.
 */
export function legacyReason(reasons: readonly ClarifyReasonId[], hasWordsOrNote: boolean): ClarifyReason {
  const usable = CLARIFY_KNOWN_IDS.filter((id) => reasons.includes(id) && (id !== "term" || hasWordsOrNote));
  const old = usable.find(isOldReason);
  if (old) return old;
  return usable[0] ? clarifyRow(usable[0]).legacy : "term";
}

/** Every title on one line, with the picked way to show it: `画面・図で見たい（比較画像）、本当に大丈夫？ 調べ直して`. */
export function reasonTitles(r: ClarifyDetail): string {
  const lang = r.lang ?? "ja";
  const style = r.visualStyle && r.visualStyle !== "auto" ? CLARIFY_VISUAL_TEXT[lang][r.visualStyle].name : "";
  return clarifyReasons(r)
    .map((id) => {
      const title = clarifyRow(id)[lang].title;
      if (id !== "visual" || !style) return title;
      return lang === "en" ? `${title} (${style})` : `${title}（${style}）`;
    })
    .join(lang === "en" ? ", " : "、");
}

/** For tight places (subject, undo chip): the first title and how many more. */
export function shortTitle(reasons: readonly ClarifyReasonId[], lang: ClarifyLang = "ja"): string {
  const first = reasons[0] ? clarifyRow(reasons[0])[lang].title : "";
  const more = reasons.length - 1;
  if (more < 1) return first;
  return lang === "en" ? `${first} +${more}` : `${first} ほか${more}件`;
}

/** The history line: every title, then the unknown words. */
export function clarifySummaryText(titles: string, unknownTerms: readonly string[], lang: ClarifyLang = "ja"): string {
  if (lang === "en") return `Clarify: ${titles}${unknownTerms.length ? ` (${unknownTerms.join(", ")})` : ""}`;
  return `分からん: ${titles}${unknownTerms.length ? `（${unknownTerms.join("、")}）` : ""}`;
}

/** What to do, one step per picked reason. */
export function clarifySteps(r: ClarifyDetail): string[] {
  const lang = r.lang ?? "ja";
  return clarifyReasons(r).map((id) => {
    const { step } = clarifyRow(id)[lang];
    if (id !== "visual") return step;
    return step + (lang === "en" ? " " : "") + CLARIFY_VISUAL_TEXT[lang][r.visualStyle ?? "auto"].step;
  });
}

type ReasonsOnly = { reason: string; reasons?: readonly string[] };
const picked = (r: ReasonsOnly) => r.reasons?.length ? r.reasons : [r.reason];

/** True when the agent should reply in chat before it sends the card again. */
export const chatFirst = (r: ReasonsOnly): boolean => picked(r).some((id) => clarifyRow(id as ClarifyReasonId)?.chatFirst);

/** Only the UI label differs for a standalone discussion. It still requires a new card. */
export const discussOnly = (r: ReasonsOnly): boolean => picked(r).every((id) => id === "discuss");

/** The sentence above the steps; "" when the one step already says everything. */
export function clarifyLead(r: ClarifyDetail): string {
  const en = r.lang === "en";
  if (clarifyReasons(r).every((id) => clarifyRow(id).oldOnly)) return "";
  if (chatFirst(r)) return en
    ? "Address every step below. Share your view in chat, then send a new swipeable card with choices without waiting for a reply."
    : "以下をすべて反映し、チャットで考えを伝えたら、返事を待たずに必ず選択肢付きのカードを出し直してください。";
  return en ? "Address every step below and send a new swipeable card with choices." : "次のとおり直して、選択肢付きのカードで問いを出し直してください。";
}

/** `request` for agents that read fields instead of the message: include the card request as well as the steps. */
export function clarifyRequestText(r: ClarifyDetail): string {
  const steps = clarifySteps(r);
  const lines = steps.length > 1 ? steps.map((step, i) => `${i + 1}. ${step}`) : steps;
  const lead = clarifyLead(r);
  return (lead ? [lead, ...lines] : lines).join("\n");
}

/** Max length of one lexicon word / its note. */
export const WORD_MAX = 40;
export const LEX_NOTE_MAX = 200;

/**
 * Makes a word safe for the one-line Markdown format: no control characters or line breaks,
 * none of the format's own markers (`*`, `〔`, `〕`), collapsed spaces, capped length.
 */
export function cleanWord(raw: unknown, max = WORD_MAX): string {
  if (typeof raw !== "string") return "";
  return raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[*\u3014\u3015]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

export function cleanNote(raw: unknown): string {
  return cleanWord(raw, LEX_NOTE_MAX);
}

export const sameWord = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Everything an ask shows the owner (layers 1-3, every question and option). */
export function cardText(card: Card): string {
  const parts = [card.title, card.layers.decide, card.layers.stopped ?? "", card.layers.reassurance ?? "", card.layers.original, card.question];
  for (const q of card.questions) {
    parts.push(q.prompt);
    for (const c of allChoices(q.choices, q.more)) parts.push(c.label, c.detail ?? "");
  }
  if (!card.questions.length) for (const c of allChoices(card.choices)) parts.push(c.label, c.detail ?? "");
  return parts.join("\n");
}

export function containsWord(text: string, word: string): boolean {
  if (!word) return false;
  const t = text.toLowerCase();
  const w = word.toLowerCase();
  let i = t.indexOf(w);
  // ASCII words must not match inside a longer ASCII word ("CI" inside "CIRCLE").
  const ascii = /^[\x20-\x7e]+$/.test(w);
  while (i >= 0) {
    if (!ascii) return true;
    const before = t[i - 1] ?? " ";
    const after = t[i + w.length] ?? " ";
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    i = t.indexOf(w, i + 1);
  }
  return false;
}

/** Max terms shown on one card. */
export const CARD_TERMS_MAX = 12;

/**
 * Adds the lexicon's 知らない言葉 that appear in the card to `card.layers.terms` (source
 * "lexicon"), skipping words the bot already glossed. Earlier lexicon terms are replaced, so it
 * can be re-run after the lexicon changes. Mutates and returns the card.
 */
export function annotateTerms(card: Card, entries: LexiconEntry[]): Card {
  const own = card.layers.terms.filter((t) => t.source !== "lexicon");
  const text = cardText(card);
  const added: Term[] = [];
  for (const e of entries) {
    if (e.known || own.length + added.length >= CARD_TERMS_MAX) continue;
    if (own.some((t) => sameWord(t.word, e.word)) || added.some((t) => sameWord(t.word, e.word))) continue;
    if (containsWord(text, e.word)) added.push({ word: e.word, note: e.note || "言い直し待ち", source: "lexicon" });
  }
  card.layers.terms = [...own, ...added];
  return card;
}

const stripCandidateNoise = (text: string) => text
  .replace(/https?:\/\/\S+|[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[a-zA-Z0-9_-]{41,}/g, " ")
  .replace(/^用語[:：].*$/gm, "").replace(/^(決めること|止まっているもの|安心材料)[:：]/gm, "");

function questionText(prompt: string, choices: Card["choices"], more: Card["questions"][number]["more"] = []): string {
  const items = allChoices(choices, more);
  const parts = [prompt, ...items.map((item) => item.label)];
  for (const c of items) {
    parts.push(c.detail ?? "", c.plain?.change ?? "", c.plain?.pros ?? "", c.plain?.cons ?? "", c.plain?.effort ?? "", c.plain?.effect ?? "", c.plain?.botDoes ?? "", c.plain?.youDo ?? "", c.plain?.why ?? "");
  }
  return stripCandidateNoise(parts.join("\n"));
}

/** Extract candidates locally even if the sender did not supply a glossary.
 * On a sequence, a specified step gets first use of the budget. Never spend
 * it suggesting words from a different step's choices in place of this one.
 */
export function termCandidates(card: Card, known: string[] = [], max = 16, step?: number): string[] {
  if (max <= 0) return [];
  const out: string[] = [];
  const seen = new Set([card.botName, ...known].map((v) => cleanWord(v).toLowerCase()));
  const push = (word: string): void => {
    if (out.length >= max || word.length > WORD_MAX) return;
    const c = cleanWord(word);
    const key = c.toLowerCase();
    if (c.length < 2 || seen.has(key) || /^\d+([.,]\d+)*$/.test(c)) return;
    seen.add(key);
    out.push(c);
  };
  const active = step === undefined || card.questions.length < 2 ? undefined : card.questions[step];
  const head = active ? questionText(active.prompt, active.choices, active.more) :
    card.questions.length ? card.questions.map((q) => questionText(q.prompt, q.choices, q.more)).join("\n") :
      questionText(card.question, card.choices);
  const layers = card.layers;
  const overview = stripCandidateNoise([layers.decide, layers.stopped, layers.reassurance, card.title, card.gist].join("\n"));
  const original = stripCandidateNoise(layers.original === card.body ? card.body : [layers.original, card.body].join("\n"));
  const words = layers.terms.map((t) => t.word);
  for (const w of words) if (!active || containsWord(head, w)) push(w);

  const skip = /^(Bot|SWIPEDECK|SWIPEDUCK|OK|or|and|the|to|of|http|https|www)$/i;
  const filler = /^(今回|今日|明日|最初|最後|確認|必要|選択|質問|対応|内容|入力|実物|表示|比較|原文|理由|候補|言葉|設定|項目|決定|自分|複数|上下左右|前回|一度.*)$/;
  function scan(text: string): void {
    if (out.length >= max) return;
    for (const m of text.matchAll(/`([^`\n]{2,40})`/g)) push(m[1]!);
    for (const m of text.matchAll(/[「『“]([A-Za-z][A-Za-z0-9.+#/_ -]{1,39})[」』”]/g)) push(m[1]!);
    // A single pass keeps compounds such as 冪等性キー and A案 intact.
    const jp: string[] = [];
    for (const m of text.matchAll(/[\p{Script=Han}々ァ-ヴーA-Za-z0-9]+/gu)) {
      const w = m[0];
      if (w.length > WORD_MAX || w.length < 2) continue;
      if (/^(?:[\p{Script=Han}々]+[ァ-ヴー]{2,}|[ァ-ヴー]{2,}[\p{Script=Han}々]{2,}|[A-Za-z][A-Za-z0-9]*[\p{Script=Han}々]+)$/u.test(w)) push(w);
      if (out.length >= max) return;
      // Leave inflected words to segmentation instead of truncating 見比べる to 見比.
      if (jp.length >= 64 || !/^[\p{Script=Han}々]+$/u.test(w) || filler.test(w)) continue;
      const following = text[m.index! + w.length];
      if (!following || !/[ぁ-ん]/.test(following) || /[がはものにをへでとかや]/.test(following)) jp.push(w);
    }
    for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[.+#_-][A-Za-z0-9]+)*/g)) {
      if (!skip.test(m[0])) push(m[0]);
      if (out.length >= max) return;
    }
    for (const m of text.matchAll(/[ァ-ヴー・]{3,}/g)) {
      const w = m[0].replace(/^[・ー]+|・+$/g, "");
      if (w && !out.some(c => c.includes(w))) push(w);
      if (out.length >= max) return;
    }
    for (const w of jp) push(w);
  }
  // The text hidden by a summary is often exactly what the reader wants to ask about.
  if (card.erabo) scan(card.erabo.options.map(o=>o.source).join("\n"));
  scan(head);

  // In a short colloquial ask there may be no technical spelling at all.
  // Use actual words in that question, never a fixed set of demo chips.
  const fallback = () => {
    const clean = head.slice(0,1200);
    if (out.length >= 3) return;
    if (typeof Intl.Segmenter === "function") {
      const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
      for (const {segment, isWordLike} of segmenter.segment(clean)) {
        if (out.length >= 3) break;
        if (!isWordLike || !/[ぁ-ん一-龠]/.test(segment) ||
          /^(です|ます|する|した|ない|いる|あり|これ|それ|どちら|どれ|どう|から|まで|よう|なら|はい|いいえ|だけ|して|ください)$/.test(segment)) continue;
        if (!out.some((w) => w.includes(segment)) && !filler.test(segment)) push(segment);
      }
    }
    if (out.length === 0) {
      // All-hiragana requests still need a selectable phrase when no segmenter is available.
      for (const line of clean.split(/[\n。！？!?、]/)) {
        const value = line.trim();
        if (/^[ぁ-んー]{2,20}$/.test(value) && !/^(はい|いいえ)$/.test(value)) push(value);
        if (out.length >= 2) break;
      }
    }
  };
  if (active) fallback();
  for (const w of words) push(w);
  scan(overview);
  scan(original);
  if (!active) fallback();
  return out;
}
