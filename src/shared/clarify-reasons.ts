// The one table behind "分からん": which reasons exist, in what order and group, and every word about them.
// To add, drop or reorder a reason, edit CLARIFY_TABLE only. The screen, the server's checks, the message
// to the agent and the tests all read it; docs/ASKING.md 6.2 explains each row to agents.

import type { ClarifyLang, ClarifyReason } from "./types";

type Both<T> = Record<ClarifyLang, T>;

/** Headings on the screen, in order. `show` is what the On Air theme says. */
export const CLARIFY_GROUPS = [
  {
    id: "express",
    ja: { title: "表現・見え方", hint: "書き方や出し方を直す", show: "見せ方・話し方" },
    en: { title: "How it is shown", hint: "Fix the wording or format", show: "Presentation" },
  },
  {
    id: "decide",
    ja: { title: "判断材料・調査", hint: "根拠や決め手を足す", show: "決め手" },
    en: { title: "Evidence", hint: "Add proof or a deciding point", show: "Deciding" },
  },
  {
    id: "frame",
    ja: { title: "枠組み・メタ", hint: "問いの立て方から見直す", show: "話の組み立て" },
    en: { title: "Framing", hint: "Rethink the question itself", show: "Framing" },
  },
] as const satisfies ReadonlyArray<{ id: string } & Both<{ title: string; hint: string; show: string }>>;

interface Wording {
  title: string;
  /** A few words for the "To the bot" line. */
  hint: string;
  /** The instruction the agent receives. Only the picked ones are sent. */
  step: string;
  /** On Air theme: name, "To the bot" line, and the send button when it is the only one picked. */
  show: { title: string; hint: string; action: string };
}

interface ReasonRow extends Both<Wording> {
  id: string;
  /** Rows of one group stay together; the order here is the order on screen and in the message. */
  group: (typeof CLARIFY_GROUPS)[number]["id"];
  /** true: a row of its own. Otherwise two share a row. */
  wide?: true;
  /** A name in src/client/icons.ts. */
  icon: string;
  /** The one of the four original values that stands for it, for readers that only know `reason`. */
  legacy: ClarifyReason;
}

export const CLARIFY_TABLE = [
  {
    id: "term",
    group: "express",
    icon: "book",
    legacy: "term",
    ja: {
      title: "言葉が難しい",
      hint: "平易に言い換えて辞書に残す",
      step: "専門用語を平易に言い換える。残す語には `用語: 語 = 1行の説明` で注を付ける（辞書に入り、次回から注釈が出る）。",
      show: { title: "この言葉、何？", hint: "意味を聞いて辞書に残す", action: "言葉の意味を聞く" },
    },
    en: {
      title: "Hard words",
      hint: "plain words, saved to the lexicon",
      step: "Replace jargon with plain words. For any term you keep, add `用語: word = one-line note` (or `terms`); it goes into the lexicon and is explained from then on.",
      show: { title: "What’s that word?", hint: "Ask and save to the lexicon", action: "Ask what it means" },
    },
  },
  {
    // The way to show it (CLARIFY_VISUAL_TEXT) is added to the step.
    id: "visual",
    group: "express",
    icon: "images",
    legacy: "visual",
    ja: {
      title: "画面・図で見たい",
      hint: "見せ方はおまかせ（軽い手段を優先）",
      step: "実物を直接添付して出し直す（縮小の詰め込みはしない）。",
      show: { title: "画面を見せて", hint: "実物や比較画像を頼む", action: "画像を頼んで次へ" },
    },
    en: {
      title: "Show me",
      hint: "format is up to you (light first)",
      step: "Attach the real thing (never a shrunken collage).",
      show: { title: "Show me", hint: "Ask for images to compare", action: "Request images and continue" },
    },
  },
  {
    id: "dense",
    group: "express",
    wide: true,
    icon: "density",
    legacy: "context",
    ja: {
      title: "文字だらけで重い（3行＋比較表）",
      hint: "要点3行と比較表に縮める",
      step: "本文を要点 3 行と短い比較表へ圧縮し、1 画面で違いが読める形に直す。",
      show: { title: "もっと短く！", hint: "要点3行と比較表にしてもらう", action: "短くまとめてもらう" },
    },
    en: {
      title: "Too much text (3 lines + table)",
      hint: "three key lines and a table",
      step: "Cut the text to three key lines and a short comparison table that fits one screen.",
      show: { title: "Make it short!", hint: "Get three key lines and a table", action: "Ask for the short version" },
    },
  },
  {
    id: "evidence",
    group: "decide",
    icon: "search",
    legacy: "consequence",
    ja: {
      title: "調査・根拠が足りない",
      hint: "一次情報と実測を調べ直す",
      step: "一次情報と実測を調べ直し、出典と反論を添える。",
      show: { title: "それ、本当？", hint: "出典と実測を聞く", action: "根拠を聞く" },
    },
    en: {
      title: "Not enough evidence",
      hint: "recheck sources and measurements",
      step: "Recheck primary sources and measurements; add citations and the counter-argument.",
      show: { title: "Is that so?", hint: "Ask for sources and measurements", action: "Ask for proof" },
    },
  },
  {
    id: "consequence",
    group: "decide",
    icon: "scale",
    legacy: "consequence",
    ja: {
      title: "選ぶと何が起きるか・推し1案",
      hint: "起きること・戻せるか・推し1案を書く",
      step: "起きること・得失・戻せるかと、推し 1 案を明示する（detail に `変わること: … ／ よい点: … ／ 悪い点: … ／ 手間: …` と書くと比較表で出る）。",
      show: { title: "何が変わるの？", hint: "選択肢ごとの違いを聞く", action: "選んだあとの違いを聞く" },
    },
    en: {
      title: "What happens, and your pick",
      hint: "outcomes, undo, one pick",
      step: "State what happens, the pros and cons, whether it can be undone, and your one recommendation (fill change / pros / cons / effort to get a comparison table).",
      show: { title: "What changes?", hint: "Compare the outcomes", action: "Ask about the tradeoffs" },
    },
  },
  {
    id: "context",
    group: "frame",
    icon: "layers",
    legacy: "context",
    ja: {
      title: "全体像・粒度が合わない",
      hint: "今決める1点と、今決める理由を書く",
      step: "今の判断に必要な粒度へ戻し、全体と今決める 1 点を切り分ける。なぜ今決めるのか、決まらないと何が止まるのかを書く。",
      show: { title: "そもそも何の話？", hint: "全体像と、今決める理由を聞く", action: "前提と背景を聞く" },
    },
    en: {
      title: "Wrong level of detail",
      hint: "the one decision and why now",
      step: "Return to the level this decision needs; separate the big picture from the one thing to decide now. Say why now and what is blocked until then.",
      show: { title: "What’s going on?", hint: "See the whole picture and why it matters now", action: "Ask for context" },
    },
  },
  {
    id: "reframe",
    group: "frame",
    icon: "compass",
    legacy: "context",
    ja: {
      title: "前提・切り口を変えたい",
      hint: "前提と切り口から作り直す",
      step: "前提と評価の軸を棚卸しし、問いの立て方から作り直して出し直す。",
      show: { title: "聞き方を変えて", hint: "前提から問いを作り直してもらう", action: "切り口を変えてもらう" },
    },
    en: {
      title: "Change the angle",
      hint: "rebuild from the premise",
      step: "List the premises and criteria, then rebuild the question itself.",
      show: { title: "Try another angle", hint: "Have the question rebuilt from its premise", action: "Ask for a new angle" },
    },
  },
  {
    id: "split",
    group: "frame",
    wide: true,
    icon: "split",
    legacy: "context",
    ja: {
      title: "1枚に論点が混ざっている（分けて聞く）",
      hint: "論点を分けて1問ずつ聞く",
      step: "混ざった論点を分け、1 問ずつ順番に決められる形で出し直す。",
      show: { title: "一つずつ聞いて", hint: "論点を分けて順番に出してもらう", action: "分けて聞き直してもらう" },
    },
    en: {
      title: "Mixed issues (ask separately)",
      hint: "one question at a time",
      step: "Separate the mixed issues so each can be decided one at a time.",
      show: { title: "One at a time", hint: "Have the issues split and asked in turn", action: "Ask one by one" },
    },
  },
] as const satisfies readonly ReasonRow[];

export type ClarifyReasonId = (typeof CLARIFY_TABLE)[number]["id"];

/** Every reason the owner can pick, in screen order. */
export const CLARIFY_REASON_IDS: readonly ClarifyReasonId[] = CLARIFY_TABLE.map((row) => row.id);

const byId = new Map<string, (typeof CLARIFY_TABLE)[number]>(CLARIFY_TABLE.map((row) => [row.id, row]));
export const clarifyRow = (id: ClarifyReasonId): (typeof CLARIFY_TABLE)[number] => byId.get(id)!;
