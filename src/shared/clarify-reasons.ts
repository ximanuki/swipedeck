// The one table behind "分からん": which reasons exist, in what order and group, and every word about them.
// To add or reorder a reason, edit CLARIFY_TABLE (and its picture, `clarify_<id>` in src/client/clarify-icons.ts).
// To drop one, mark it `retired`: its id lives on in saved records and in pages that are still open.
// The screen, the server's checks, the message to the agent and the tests all read it; docs/ASKING.md 6.2
// explains each row to agents. How the buttons are laid out is src/client/styles/77-clarify-sheet.css alone.

import type { ClarifyLang, ClarifyReason } from "./types";

type Both<T> = Record<ClarifyLang, T>;

/** Groups of buttons, in order. Only a screen reader says them; `show` is what it says in the On Air theme. */
export const CLARIFY_GROUPS = [
  {
    id: "see",
    ja: { title: "見え方・経緯", show: "見せ方・いきさつ" },
    en: { title: "How it is shown, and why", show: "Presentation and story" },
  },
  {
    id: "decide",
    ja: { title: "決め手", show: "決め手" },
    en: { title: "What decides it", show: "Deciding" },
  },
  {
    id: "ask",
    ja: { title: "聞き方", show: "話の組み立て" },
    en: { title: "How it is asked", show: "Framing" },
  },
] as const satisfies ReadonlyArray<{ id: string } & Both<{ title: string; show: string }>>;

interface Wording {
  /** The name in messages, the history and the undo bar. */
  title: string;
  /** The name on its button, always two lines, broken here. */
  lines: readonly [string, string];
  /** A few words for the "To the bot" line. */
  hint: string;
  /** The instruction the agent receives. Only the picked ones are sent. */
  step: string;
  /** Example shown in the empty note field while this is picked. */
  noteExample?: string;
  /**
   * On Air theme: name, "To the bot" line, and the send button when it is the only one picked. For a `chatFirst`
   * row that button says `action` in every theme, to highlight the request for advice.
   */
  show: { lines: readonly [string, string]; hint: string; action: string };
}

interface ReasonRow extends Both<Wording> {
  id: string;
  /** Rows of one group stay together; the order here is the order on screen and in the message. */
  group: (typeof CLARIFY_GROUPS)[number]["id"];
  /** true: the agent replies in chat before it sends the card again. */
  chatFirst?: true;
  /** true: never on the screen; only for requests that carry nothing but the old `reason`. `step` is the whole request. */
  oldOnly?: true;
  /** true: no longer on the screen, but still accepted and named like any other in requests, records and filters. */
  retired?: true;
  /** The one of the four original values that stands for it, for readers that only know `reason`. */
  legacy: ClarifyReason;
}

/** `term` and `visual` open a panel under the first line of buttons, so they stay the first two rows. */
export const CLARIFY_TABLE = [
  {
    id: "term",
    group: "see",
    legacy: "term",
    ja: {
      title: "言葉が難しい",
      lines: ["言葉が", "難しい"],
      hint: "やさしい言葉に直す",
      step: "専門用語をやさしく言い換える。残す言葉には `用語: 語 = 1行の説明` で注を付ける（辞書に入り、次回から注釈が出る）。",
      show: { lines: ["この言葉、", "何？"], hint: "意味を聞いて辞書に残す", action: "言葉の意味を聞く" },
    },
    en: {
      title: "Hard words",
      lines: ["Hard", "words"],
      hint: "say it in plain words",
      step: "Replace jargon with plain words. For any term you keep, add `用語: word = one-line note` (or `terms`); it goes into the lexicon and is explained from then on.",
      show: { lines: ["What’s", "that word?"], hint: "Ask and save to the lexicon", action: "Ask what it means" },
    },
  },
  {
    // The way to show it (CLARIFY_VISUAL_TEXT) is added to the step.
    id: "visual",
    group: "see",
    legacy: "visual",
    ja: {
      title: "画面・図で見たい",
      lines: ["画面・図で", "見たい"],
      hint: "実物を見せる",
      step: "実物を直接添付して出し直す（縮小の詰め込みはしない）。",
      show: { lines: ["画面を", "見せて"], hint: "実物や比較画像を頼む", action: "画像を頼んで次へ" },
    },
    en: {
      title: "Show me",
      lines: ["Show", "me"],
      hint: "show the real thing",
      step: "Attach the real thing (never a shrunken collage).",
      show: { lines: ["Show", "me"], hint: "Ask for images to compare", action: "Request images and continue" },
    },
  },
  {
    id: "why",
    group: "see",
    legacy: "context",
    ja: {
      title: "なんでそうなったん？",
      lines: ["なんで", "そうなったん？"],
      hint: "経緯と考えた道筋を説明する",
      step: "この結論・選択肢に至った経緯、原因、判断の前提、捨てた案とその理由、思考プロセスを、順を追って掘り下げて説明し直す。確かめた事実と推測は分けて書く。",
      show: { lines: ["なんで", "そうなったの？"], hint: "ここまでの経緯と考えを聞く", action: "いきさつを聞く" },
    },
    en: {
      title: "Why it happened",
      lines: ["Why did", "this happen?"],
      hint: "explain how it got here and why",
      step: "Explain again, step by step and in depth, how you arrived at this conclusion and these options: the background, the root cause, the assumptions behind the judgement, the options you dropped and why, and your reasoning process. Keep verified facts apart from guesses.",
      show: { lines: ["How did we", "get here?"], hint: "Hear the background and the reasoning", action: "Ask how it got here" },
    },
  },
  {
    // On the screen until "why" took its place. Pages that are still open, saved records and filters may name it.
    id: "dense",
    group: "see",
    retired: true,
    legacy: "context",
    ja: {
      title: "文字だらけで重い",
      lines: ["文字だらけで", "重い"],
      hint: "3 行と比較表に縮める",
      step: "要点 3 行と短い比較表に縮め、1 画面で違いが読める形にする。",
      show: { lines: ["もっと", "短く！"], hint: "要点3行と比較表にしてもらう", action: "短くまとめてもらう" },
    },
    en: {
      title: "Too much text",
      lines: ["Too much", "text"],
      hint: "cut it to three lines and a table",
      step: "Cut it to three key lines and a short comparison table, so the differences can be read on one screen.",
      show: { lines: ["Make it", "short!"], hint: "Get three key lines and a table", action: "Ask for the short version" },
    },
  },
  {
    id: "access",
    group: "see",
    legacy: "visual",
    ja: {
      title: "開けない・見られない",
      lines: ["開けない・", "見られない"],
      hint: "見られる形で付け直す",
      step: "見られなかった物をカードに直接付け直す。リンクは、スマホで開けることを確かめてから、同じ問いを出し直す。",
      show: { lines: ["あれ、", "開かないよ？"], hint: "見られる形で付け直してもらう", action: "付け直しを頼む" },
    },
    en: {
      title: "Can’t open or see it",
      lines: ["Can’t", "open it"],
      hint: "attach it again so it opens",
      step: "Attach what could not be seen directly to the card. For a link, check that it opens on a phone first, then ask the same question again.",
      show: { lines: ["It won’t", "open"], hint: "Have it attached in a form that opens", action: "Ask for a working copy" },
    },
  },
  {
    id: "consequence",
    group: "decide",
    legacy: "consequence",
    ja: {
      title: "選ぶと何が起きるか",
      lines: ["選ぶと何が", "起きるか"],
      hint: "選んだあとを場面で書く",
      step: "起きること、困る場面、戻せるか、オーナーがやることを、実際の場面で書く（detail に `変わること: … ／ よい点: … ／ 悪い点: … ／ 手間: …` と書くと比較表で出る）。",
      show: { lines: ["何が", "変わるの？"], hint: "選択肢ごとの違いを聞く", action: "選んだあとの違いを聞く" },
    },
    en: {
      title: "What happens if I pick",
      lines: ["What happens", "if I pick?"],
      hint: "describe life after each choice",
      step: "Describe as real situations: what happens, when it would hurt, whether it can be undone, and what the owner has to do (fill change / pros / cons / effort to get a comparison table).",
      show: { lines: ["What", "changes?"], hint: "Compare the outcomes", action: "Ask about the tradeoffs" },
    },
  },
  {
    id: "verify",
    group: "decide",
    legacy: "consequence",
    ja: {
      title: "本当に大丈夫？ 調べ直して",
      lines: ["本当に大丈夫？", "調べ直して"],
      hint: "確認と調べ直しをする",
      step: "確かめたことと、まだのことを分けて書く。抜けを別の目で探し、最新・競合事例や一次情報・実測のリサーチ不足を補い、出典を付ける。そのうえで、推しを 1 つ示す。",
      show: { lines: ["それ、", "本当？"], hint: "裏を取り直してもらう", action: "裏取りを頼む" },
    },
    en: {
      title: "Are you sure? Check again",
      lines: ["Are you sure?", "Recheck"],
      hint: "verify it and research the gaps",
      step: "Separate what you have verified from what you have not. Look for gaps with a fresh eye; fill the research gaps with current information, competitor examples, primary sources and measurements, and cite them. Then recommend one option.",
      show: { lines: ["Is that", "so?"], hint: "Have the facts checked again", action: "Ask for a fact check" },
    },
  },
  {
    id: "discuss",
    group: "decide",
    chatFirst: true,
    legacy: "context",
    ja: {
      title: "どう思う？ 相談したい",
      lines: ["どう思う？", "相談したい"],
      hint: "おすすめと理由をカードで返す",
      step: "率直なおすすめを 1 つ選び、理由と良い点・悪い点、反対の見方をやさしい言葉でカードに書く。具体的な選択肢を付ける（例：おすすめで進める／別の角度から考える／保留する）。",
      show: { lines: ["ぶっちゃけ、", "どう思う？"], hint: "おすすめと理由をカードで聞く", action: "この内容で相談する" },
    },
    en: {
      title: "What do you think?",
      lines: ["What do", "you think?"],
      hint: "put your recommendation and reasons on the card",
      step: "Give one honest recommendation on the card. Explain why, the trade-offs and the opposing view in plain language. Offer concrete choices such as taking your recommendation, exploring another angle or putting it on hold.",
      show: { lines: ["Honestly,", "your take?"], hint: "Get a card with the bot’s recommendation", action: "Talk this over" },
    },
  },
  {
    id: "remix",
    group: "ask",
    legacy: "context",
    ja: {
      title: "選びたい案が無い・混ぜたい",
      lines: ["選びたい案が", "無い・混ぜたい"],
      hint: "混ぜた案と別案を出す",
      step: "良い所を混ぜた案と、考え方の違う別案を出す。どこが合わないか書かれていなければ、推測した点を 1 行で書く。",
      noteExample: "どこが合わない？ 混ぜたい所は？",
      show: { lines: ["ほかの案、", "ない？"], hint: "混ぜた案と別案を出してもらう", action: "別の案を頼む" },
    },
    en: {
      title: "None fit, or mix them",
      lines: ["None fit /", "mix them"],
      hint: "offer a mix and a different option",
      step: "Offer one option that mixes the good parts and one built on a different idea. If the owner did not say what does not fit, write your guess in one line.",
      noteExample: "What doesn’t fit? What to mix?",
      show: { lines: ["Anything", "else?"], hint: "Get a mix and a fresh option", action: "Ask for other options" },
    },
  },
  {
    id: "reframe",
    group: "ask",
    legacy: "context",
    ja: {
      title: "前提が違う・聞き直して",
      lines: ["前提が違う・", "聞き直して"],
      hint: "今の状況に合わせて聞き直す",
      step: "オーナーの今の状況と、案の前提を並べて確かめ直す。ずれていたら問いから作り直し、論点が混ざっていたら 1 つずつに分けて聞く。なぜ今決めるのか、決まらないと何が止まるのかも書く。",
      show: { lines: ["そもそも", "話が違う！"], hint: "今の状況から聞き直してもらう", action: "聞き直しを頼む" },
    },
    en: {
      title: "Wrong premise, ask again",
      lines: ["Wrong", "premise"],
      hint: "ask again to fit the situation now",
      step: "Put the owner’s situation now next to what the options assume. If they differ, rebuild the question; if issues are mixed, ask them one at a time. Say why it must be decided now and what is blocked until then.",
      show: { lines: ["That’s not", "the story"], hint: "Have it asked again from where things stand", action: "Ask for a new question" },
    },
  },
  {
    // Screens from before several reasons could be picked still send `reason: "context"` alone.
    id: "context",
    group: "ask",
    oldOnly: true,
    legacy: "context",
    ja: {
      title: "前提・背景が見えない",
      lines: ["前提・背景が", "見えない"],
      hint: "なぜ今決めるのかを書く",
      step: "なぜ今決めるのか、決まらないと何が止まるのかを書き直して、問いを出し直してください。",
      show: { lines: ["そもそも", "何の話？"], hint: "今決める理由を聞く", action: "前提と背景を聞く" },
    },
    en: {
      title: "I need more context",
      lines: ["I need", "more context"],
      hint: "say why it is decided now",
      step: "Rewrite why this must be decided now and what is blocked until then, and ask again.",
      show: { lines: ["What’s", "going on?"], hint: "Find out why it matters now", action: "Ask for context" },
    },
  },
] as const satisfies readonly ReasonRow[];

type Row = (typeof CLARIFY_TABLE)[number];
export type ClarifyReasonId = Row["id"];
/** What the owner can pick; src/client/icons.ts has a picture for each. */
export type ClarifyPickId = Exclude<Row, { oldOnly: true } | { retired: true }>["id"];
export type ClarifyRow<Id = ClarifyReasonId> = Omit<ReasonRow, "id"> & { id: Id };

const rows: readonly ClarifyRow[] = CLARIFY_TABLE;

/** What the owner can pick, in screen order. */
export const CLARIFY_ROWS = rows.filter((row): row is ClarifyRow<ClarifyPickId> => !row.oldOnly && !row.retired);
export const CLARIFY_REASON_IDS: readonly ClarifyReasonId[] = CLARIFY_ROWS.map((row) => row.id);
/** What `reasons` may hold in a request: those, and the retired ones an older page can still send. */
export const CLARIFY_ACCEPTED_IDS: readonly ClarifyReasonId[] = rows.filter((row) => !row.oldOnly).map((row) => row.id);
/** Also the values only older screens send, as found in stored records. */
export const CLARIFY_KNOWN_IDS = rows.map((row) => row.id);

const byId = new Map(rows.map((row) => [row.id, row]));
export const clarifyRow = (id: ClarifyReasonId): ClarifyRow => byId.get(id)!;
