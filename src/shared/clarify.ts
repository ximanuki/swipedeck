// "分からん" (clarify) and lexicon helpers shared by server and client. Pure: no DOM, no Node.

import { allChoices, type Card, type ClarifyReason, type LexiconEntry, type Term } from "./types";

export const REASON_JA: Record<ClarifyReason, { title: string; hint: string; ask: string }> = {
  term: {
    title: "言葉が分からない",
    hint: "知らない言葉を選ぶと、辞書にも残ります",
    ask: "分からなかった言葉を平易に言い換えるか注を付けて、問いを出し直してください。",
  },
  consequence: {
    title: "選ぶと何が起きるか分からない",
    hint: "選択肢ごとのよい点・悪い点・手間の違いを書き直してもらう",
    ask: "選択肢ごとに、選ぶと何が起きるか（よい点・悪い点・オーナーの手間の違い）を書き直して、問いを出し直してください。",
  },
  context: {
    title: "前提・背景が見えない",
    hint: "なぜ今決めるのか・何が止まっているのかを書き直してもらう",
    ask: "なぜ今決めるのか、決まらないと何が止まるのかを書き直して、問いを出し直してください。",
  },
  visual: {
    title: "画面や実物を見ないと決められない",
    hint: "スクリーンショットや比べる画像を添えて出し直してもらう",
    ask: "今の画面のスクリーンショットや比べる画像を添えて、問いを出し直してください。",
  },
};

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

/**
 * Word candidates for the "言葉が分からない" chips: the bot's glossed terms first, then ASCII
 * words, katakana words and `code` from the parts the owner reads first. Known words are skipped.
 */
export function termCandidates(card: Card, known: string[] = [], max = 16): string[] {
  const out: string[] = [];
  const push = (w: string) => {
    const c = cleanWord(w);
    if (c.length < 2 || sameWord(c, card.botName) || out.some((o) => sameWord(o, c)) || known.some((k) => sameWord(k, c))) return;
    if (/^\d+([.,]\d+)*$/.test(c)) return;
    out.push(c);
  };
  for (const t of card.layers.terms) push(t.word);
  const q = card.questions[0];
  const head = [card.layers.decide, card.layers.stopped ?? "", card.layers.reassurance ?? ""];
  for (const qq of card.questions) {
    head.push(qq.prompt);
    for (const c of allChoices(qq.choices, qq.more)) head.push(c.label, c.detail ?? "");
  }
  if (!q) {
    head.push(card.question, card.body);
    for (const c of allChoices(card.choices)) head.push(c.label, c.detail ?? "");
  }
  const text = head.join("\n");
  for (const m of text.matchAll(/`([^`\n]{2,40})`/g)) push(m[1]!);
  for (const m of text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[.+#_-][A-Za-z0-9]+)*/g)) {
    if (m[0].length >= 2 && !/^(Bot|SWIPEDECK|OK|or|and|the|to|of)$/i.test(m[0])) push(m[0]);
  }
  for (const m of text.matchAll(/[ァ-ヴー・]{3,}/g)) push(m[0]!.replace(/^・|・$/g, ""));
  return out.slice(0, max);
}
