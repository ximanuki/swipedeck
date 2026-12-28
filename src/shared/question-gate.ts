// Question gate rules: deterministic checks that run before a question card reaches the owner.
// Pure (no DOM, no Node, no I/O) so the Orca bridge, the inbox and the tests share one definition.
//
// The rules let a question through whenever there is doubt:
//   visual_without_media     — the owner is asked to choose how something looks, and nothing to look
//                              at came with it (no attachment, no media URL, no preview link, no
//                              reference to an image or video, no before / after description).
//   options_without_outcomes — there are 2+ options and it is not written what choosing one does.
//                              When the options carry comparison fields (change / pros / cons /
//                              effort), upsides and effort alone are not enough: some option has to
//                              say what changes. Without the fields, the older reading of the text
//                              applies (label, detail, question text).
//   unreachable_url          — the owner is asked to look at a screen, and the only address given is
//                              one a phone cannot open (loopback, or a bare ":7443").
//   markdown_attachment      — a Markdown file is attached; the phone cannot open it.
// The last two are about the whole card, so they also apply to a card without questions.

export type GateRule = "visual_without_media" | "options_without_outcomes" | "unreachable_url" | "markdown_attachment";

export const GATE_RULES: readonly GateRule[] = ["visual_without_media", "options_without_outcomes", "unreachable_url", "markdown_attachment"];

export interface GateOptionInput {
  label: string;
  /** detail / effect / agentDoes / youDo / why, joined: anything the asker wrote about this option. */
  explanation?: string;
  /** At least one comparison field (change / pros / cons / effort) came with this option. */
  compares?: boolean;
  /** Something says what choosing it does: change, effect / unlabelled detail, the agent's step, or why it can't be undone. */
  states?: boolean;
}

export interface GateQuestionInput {
  prompt: string;
  options: GateOptionInput[];
}

export interface GateAttachment {
  /** Local path, file:// or http(s) URL, as the asker wrote it. */
  path: string;
  name?: string;
  mime?: string;
}

export interface GateInput {
  title: string;
  /** Everything the asker wrote around the questions (ask context, comment text, structured layers, code). */
  context: string;
  /** The part of `context` that is writing, without separately sent code or raw JSON (default: `context`). */
  prose?: string;
  questions: GateQuestionInput[];
  /** True when any image / video / file came with the question, whether or not it could be served. */
  hasMedia: boolean;
  /** Link targets shown on the card. */
  links: string[];
  /** Both a "how it is now" and a "how it will be" description came with the question. */
  beforeAfter?: boolean;
  /** Files attached to the card, whether or not they could be served. */
  attachments?: readonly GateAttachment[];
}

export interface GateFinding {
  rule: GateRule;
  /** 0-based indexes of the questions that tripped the rule. Empty for a rule about the whole card. */
  questions: number[];
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function norm(s: string | undefined): string {
  return String(s ?? "").normalize("NFKC");
}

/** "完了にしてよいですか" and friends: a sign-off on finished work, not a choice to be explained or looked at. */
const SIGN_OFF =
  /(?:完了|クローズ|終了|done)(?:\s*[(（]done[)）])?\s*(?:に|と)?\s*(?:して|扱って)?\s*(?:よい|いい|良い|大丈夫|問題ない)|(?:完了|done)\s*(?:に|と)?\s*(?:します|しますか|でき(?:ます|そう)|扱い)|この(?:内容|状態|仕上がり|形|まま)で(?:完了|終わ|閉じ)|閉じて(?:よい|いい|良い)|\b(?:mark|close|call)\b[^?]{0,40}\b(?:done|complete|closed)\b|\bgood to (?:close|ship|merge)\b|\bok(?:ay)? to (?:close|finish)\b/i;

function isSignOff(prompt: string): boolean {
  return SIGN_OFF.test(norm(prompt));
}

// ---------------------------------------------------------------------------
// Rule A: a choice about looks with nothing to look at
// ---------------------------------------------------------------------------

/** Words that are about appearance by themselves: one in the question is enough. */
const LOOK_STRONG =
  /見た目|見え方|見せ方|デザイン案|デザインは|配色|色味|色合い|カラースキーム|カラーパレット|テイスト|質感|ビジュアル|レイアウト|書体|構図|絵柄|画風|どのモチーフ|サムネ|ヒーロー(?:表現|画像|ビジュアル)|体裁|\b(?:look and feel|look like|looks?\s+(?:best|better|right|good)|colou?r (?:scheme|palette)|visual (?:style|direction|design)|layout|mock-?ups?|thumbnail|typeface|art style)\b/i;

/** Words that often appear in engineering talk too: they need a second signal (two of them). */
const LOOK_WEAK: readonly RegExp[] = [
  /画面(?!共有)/,
  /(?<![a-z])UI(?![a-z])/i,
  /デザイン|\bdesign\b/i,
  /アイコン|\bicons?\b/i,
  /ロゴ|\blogos?\b/i,
  /画像|\bimages?\b/i,
  /動画|\bvideos?\b/i,
  /イラスト|\billustrations?\b/i,
  /フォント|\bfonts?\b/i,
  /(?<![特景音物顔])色(?!々)|\bcolou?rs?\b/i,
  /テーマ|\bthemes?\b/i,
  /スクショ|スクリーンショット|\bscreenshots?\b/i,
  /プレビュー|\bpreviews?\b/i,
  /モック|\bmock\b/i,
  /アニメーション|演出|\banimations?\b/i,
  /余白|\bspacing\b/i,
  /ボタン|\bbuttons?\b/i,
  /タブ|\btabs?\b/i,
  /吹き出し|\bbubbles?\b/i,
  /モチーフ|\bmotifs?\b/i,
  /ライティング|\blighting\b/i,
  /HUD|ウィジェット|\bwidgets?\b/i,
];

/** The question asks the owner to pick or judge between alternatives. */
const PICKING =
  /どれ|どの|どちら|どっち|どんな|どう(?:し|す|見|思|で|組)|好み|選ん|選び|いかが|案|方向|方針|スタイル|\b(?:which|what (?:style|look)|prefer|pick|choose|option|how should)\b/i;

/**
 * Anything that suggests the owner can already look at the thing: a media file or URL, an image
 * embed, or words pointing at an attached / posted picture or video.
 */
const PICTURE_NOUN = String.raw`(?:画像|図|写真|スクショ|スクリーンショット|動画|モック|イメージ|ボード)`;
const MEDIA_REFERENCE = new RegExp(
  [
    // Bounded alt text: an unbounded class here backtracks quadratically on a long run of "![".
    String.raw`!\[[^\]\n]{0,300}\]\(`,
    String.raw`\.(?:png|jpe?g|gif|webp|avif|heic|svg|mp4|mov|m4v|webm|pdf|html?)(?![a-z0-9])`,
    String.raw`(?:添付|貼っ|貼り付け|載せ)[^\n。]{0,12}${PICTURE_NOUN}`,
    String.raw`${PICTURE_NOUN}[^\n。]{0,10}(?:を|も|は)[^\n。]{0,8}(?:添付|貼っ|貼り|載せ|付けました|送りました|ご覧|見て|見られ)`,
    String.raw`${PICTURE_NOUN}[^\n。]{0,6}(?:参照|のとおり|の通り)`,
    String.raw`[0-9一二三四]\s*枚目`,
    String.raw`画像の(?:[0-9一二三四]|左|右|上段|下段|うち|案)`,
    String.raw`比較画像|比較図|インライン(?:表示|で)`,
    String.raw`\b(?:attached|see (?:the )?(?:image|screenshot|video|mock-?up|picture)|screenshots? (?:below|above)|in the (?:image|screenshot|video))\b`,
  ].join("|"),
  "i",
);

/** A link the owner can open and look at. Code-review and tracker links don't count. */
const URL_RE = /https?:\/\/[^\s<>"'`)\]）」、。]+/gi;
const NON_PREVIEW_HOST = /^(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org|linear\.app|[a-z0-9-]+\.atlassian\.net)$/i;

function hasViewableLink(texts: readonly string[]): boolean {
  for (const text of texts) {
    for (const m of text.matchAll(URL_RE)) {
      try {
        if (!NON_PREVIEW_HOST.test(new URL(m[0]).hostname)) return true;
      } catch {
        /* not a URL */
      }
    }
  }
  return false;
}

function weakKinds(text: string): Set<number> {
  const out = new Set<number>();
  LOOK_WEAK.forEach((re, i) => {
    if (re.test(text)) out.add(i);
  });
  return out;
}

/** "Which screen's bug first?" names a screen without asking how it should look. */
const DEFECT_TRIAGE = /バグ|不具合|障害|エラー|クラッシュ|\b(?:bugs?|crash(?:es)?|errors?|outage|incident)\b/i;

function asksAboutLooks(q: GateQuestionInput): boolean {
  const prompt = norm(q.prompt);
  if (isSignOff(prompt)) return false;
  if (q.options.length === 1) return false;
  // Two options that are themselves named after a look make it a choice about looks, however it is phrased.
  if (q.options.filter((o) => LOOK_STRONG.test(norm(o.label))).length >= 2) return true;
  if (!PICKING.test(prompt)) return false;
  if (LOOK_STRONG.test(prompt)) return true;
  if (DEFECT_TRIAGE.test(prompt)) return false;
  const options = norm(q.options.map((o) => o.label).join("\n"));
  const inPrompt = weakKinds(prompt);
  if (inPrompt.size >= 2) return true;
  if (inPrompt.size === 0 || q.options.length < 2) return false;
  // The second signal has to be a different word: "which screen…? [login screen / settings screen]" is one.
  return LOOK_STRONG.test(options) || [...weakKinds(options)].some((kind) => !inPrompt.has(kind));
}

function hasSomethingToLookAt(input: GateInput): boolean {
  if (input.hasMedia || input.beforeAfter) return true;
  const texts = [
    input.title,
    input.context,
    ...input.links,
    ...input.questions.flatMap((q) => [q.prompt, ...q.options.flatMap((o) => [o.label, o.explanation ?? ""])]),
  ].map(norm);
  if (texts.some((t) => MEDIA_REFERENCE.test(t))) return true;
  return hasViewableLink(texts);
}

// ---------------------------------------------------------------------------
// Rule B: options with no word about what choosing them does
// ---------------------------------------------------------------------------

/** Answers that explain themselves: yes / no, go / wait, approve / reject. */
const SELF_EVIDENT =
  /^(?:はい|いいえ|ok|okay|yes|no|y|n|了解|待って|待つ|あとで|後で|保留|やめる|やめておく|止める|止めて|中止|キャンセル|進める|進めて|続ける|続けて|する|しない|よい|いい|良い|だめ|ダメ|承認|承認する|却下|却下する|許可|許可する|拒否|拒否する|お願い|お願いします|大丈夫|問題ない|完了|完了にする|まだ|今はしない|今回は見送る|見送る|その他|スキップ|スキップする|修正する|やり直す|allow|deny|approve|reject|accept|decline|cancel|stop|wait|later|go|go ahead|continue|proceed|skip|not now|hold|done|not yet|other)(?:[!.。！\s]|です|します|してください)*$/i;

/** Words that describe a result, a trade-off or effort. */
const OUTCOME_WORDS =
  /起きる|起こる|選ぶと|選んだ|場合|すると|したら|なります|になる|よい点|良い点|悪い点|メリット|デメリット|利点|欠点|手間|リスク|影響|費用|コスト|所要|時間が|かかる|できる|できない|戻せ|消え|残る|残り|減る|増え|早い|速い|遅い|安全|危険|おすすめ理由|理由|ため|ので|effect|outcome|trade-?off|\bpros?\b|\bcons?\b|\brisks?\b|\bcost|\beffort\b|\bmeans\b|\bwill\b|\bso that\b|\bbecause\b|\bif you\b|reversible|irreversible|\btakes?\b|\bkeeps?\b|\bloses?\b/i;

/** Explicit "what each choice does" writing anywhere around the question. Ordinary prose words don't count here. */
const OUTCOME_HEADINGS =
  /起きること|何が起き|選ぶと|選んだ(?:場合|とき|ら)|よい点|良い点|悪い点|メリット|デメリット|トレードオフ|\b(?:pros|cons|trade-?offs?|if you (?:pick|choose)|what happens)\b/i;

/** Label punctuation that introduces an explanation: （…）, ：, —, →, ・, ＋ clauses, or a comma clause. */
const LABEL_EXPLAINS = /[(（][^()（）]{2,}[)）]|して\S|削減|短縮|[:：]\s*\S|—|–|\s-\s|→|⇒|、\s*\S|,\s+\S/;

/** A label this long is a sentence about the choice, not just its name. */
const LABEL_SENTENCE_JA = 12;
const LABEL_SENTENCE_WORDS = 7;

function labelExplainsItself(label: string): boolean {
  const l = norm(label).replace(/[(（]\s*(?:おすすめ|推奨|recommended)\s*[)）]|★/gi, "").trim();
  if (LABEL_EXPLAINS.test(l)) return true;
  if (OUTCOME_WORDS.test(l)) return true;
  if (/[぀-ヿ一-鿿]/.test(l)) return [...l].length >= LABEL_SENTENCE_JA;
  return l.split(/\s+/).filter(Boolean).length >= LABEL_SENTENCE_WORDS;
}

/** The short name of an option as surrounding text would cite it: "案A", "A", "1", or the start of the label. */
function optionHandles(label: string): string[] {
  const l = norm(label).trim();
  const out: string[] = [];
  const m = /^(?:案\s*([A-Za-z0-9]+)|option\s+([A-Za-z0-9]+)|([A-Za-z0-9])\s*[.):、]|([A-Za-z])$|([A-Za-z])\s)/i.exec(l);
  const key = m ? (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]) : undefined;
  if (key) out.push(key.toLowerCase());
  const head = l.replace(/[(（].*$/, "").trim().toLowerCase();
  if ([...head].length >= 3) out.push([...head].slice(0, 8).join(""));
  return out;
}

/** True when the surrounding text says something about this option on a line of its own (bullet, table row, sentence). */
function mentionedWithMore(label: string, lines: readonly string[]): boolean {
  const handles = optionHandles(label);
  if (!handles.length) return false;
  const bare = norm(label).trim().toLowerCase();
  for (const raw of lines) {
    const line = raw.toLowerCase();
    for (const h of handles) {
      let hit: boolean;
      if (/^[a-z0-9]+$/.test(h) && h.length <= 3) {
        hit = new RegExp(`(?:^|[\\s|*#>\\-・「『(])(?:案\\s*|option\\s+)?${h}(?:[\\s.):、|*」』」—-]|$)`, "i").test(line);
      } else {
        hit = line.includes(h);
      }
      if (hit && [...line.replace(/[\s|*#>\-・「」『』`]/g, "")].length >= [...bare.replace(/\s/g, "")].length + 8) return true;
    }
  }
  return false;
}

/** The question proposes one thing and asks for a go-ahead or a look. */
const GO_AHEAD = /(?:よい|いい|良い|よろしい)(?:です)?か\s*[?？]?\s*$|お願いします\s*[。.!！]?\s*$|\b(?:ok(?:ay)?|good to go|shall (?:i|we)|should (?:i|we) (?:proceed|go ahead))\b[^\n]*\?\s*$/i;

/** A choice between several things ("which …"), as opposed to "shall I …?". */
const WHICH = /どれ|どの|どちら|どっち|いつ|どこ|何|なに|\b(?:which|what|when|where|how)\b/i;

function lacksOutcomes(q: GateQuestionInput, input: GateInput): boolean {
  if (q.options.length < 2) return false;
  if (isSignOff(q.prompt)) return false;
  // "公開してよいですか? [公開する / 待つ]": the question itself says what yes does.
  if (q.options.length === 2 && !WHICH.test(norm(q.prompt)) && (GO_AHEAD.test(norm(q.prompt)) || q.options.some((o) => SELF_EVIDENT.test(norm(o.label).trim())))) return false;
  if (q.options.every((o) => SELF_EVIDENT.test(norm(o.label).trim()))) return false;
  // The asker is comparing the options field by field: pros and effort without a single "what changes" is held.
  if (q.options.some((o) => o.compares)) return !q.options.some((o) => o.states);
  if (q.options.some((o) => norm(o.explanation).trim())) return false;
  if (q.options.some((o) => labelExplainsItself(o.label))) return false;
  if (OUTCOME_WORDS.test(norm(q.prompt))) return false;
  const surrounding = norm(`${input.context}\n${q.prompt}`);
  if (OUTCOME_HEADINGS.test(surrounding)) return false;
  const lines = surrounding.split(/\r?\n/);
  if (q.options.some((o) => mentionedWithMore(o.label, lines))) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Rule C: "please look at the screen" with an address the phone cannot open
// ---------------------------------------------------------------------------

/** Text without fenced blocks and inline code: an address in there is an example. */
function withoutCode(text: string): string {
  const out: string[] = [];
  let fence = "";
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length && !mark[2]!.trim()) fence = "";
    } else if (mark && !mark[2]!.includes("`")) {
      fence = mark[1]!;
    } else {
      // "x", not a space: what follows `index.ts` in "`index.ts`:1234" is a line number, not a port.
      out.push(line.replace(/(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)/g, "x"));
    }
  }
  return out.join("\n");
}

const LOCAL_HOST = String.raw`(?:(?:[\w-]+\.)*localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?![\w-]|\.[\w-])`;
const LOCAL_HOST_START = new RegExp(`^${LOCAL_HOST}`, "i");
const LOCAL_ADDRESS = new RegExp(
  [
    // ASCII URL characters only: the Japanese sentence glued to the port ("...:3000を開いてください") is not part of the address.
    String.raw`https?:\/\/(?:[^\s/?#@]*@)?${LOCAL_HOST}[\w\-.~:/?#@!$&*+,;=%]*`,
    String.raw`(?<![\w.\-/@:])(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]):\d{2,5}(?!\d)`,
    // A port on its own. Not a time, a ratio, a line number, an amount or a :pseudo-class.
    String.raw`(?<=^|[\s(\["'「『【<、。,;|→・]|\*\*|ポート|\bport):[1-9]\d{3,4}(?![\w:%]|[.,/-]\d|\s?[円件人個年月日回台枚本行字秒分時点名倍])`,
  ].join("|"),
  "gim",
);

/** An https:// address that is not this machine itself. Counted wherever it is written, also in code. */
function hasReachableUrl(texts: readonly string[]): boolean {
  return texts.some((text) =>
    [...text.matchAll(/https:\/\/([^\s/?#<>"'`)）」、。]+)/gi)].some((m) => {
      const host = m[1]!.split("@").pop()!;
      return /^[\p{L}\p{N}]/u.test(host) && !LOCAL_HOST_START.test(host);
    }),
  );
}

/** Stands for a local address while the words around it are read. */
const HERE = "\uE000";
const SURFACE = "(?:画面|実機|スマホ|携帯|プレビュー|見た目|見え方|表示|レイアウト|デザイン|UI|ブラウザ|デモ|試作|新版|ページ|サイト)";
const JOINING = String.raw`(?:\s{0,4}(?:の|で|を|から|にて|も|は|上|URL|表示|動作|見え方|最終|実際に|直接|一度|ご))*\s{0,4}`;
const LOOKING = "(?:確認|チェック|見て|見られ|ご覧|開い|開け|触っ|触れ|試し|試せ|アクセス)";
/** Already done, or not needed: a report, not a request to look. */
const NOT_ASKED = String.raw`(?!\s{0,4}(?:済|し(?:た(?!い)|まし)|た(?!い)|まし|でき(?:た|まし|て)|ら?れ(?:た|まし)|は?\s{0,4}(?:不要|いりま|要りま|いらな|要らな|な[しい]|無し)))`;

const ASKS_TO_LOOK = new RegExp(
  [
    `${SURFACE}${JOINING}${LOOKING}${NOT_ASKED}`,
    String.raw`(?:画面|見た目|見え方|表示|レイアウト|デザイン|プレビュー|仕上がり|UI)(?:は|で)?\s{0,4}(?:これで|この(?:まま|内容|形)で)?\s{0,4}(?:完了(?:に)?(?:して|で))?\s{0,4}(?:よい|いい|良い|よろしい|OK|大丈夫|問題ない)`,
    // The address itself is what the owner is asked to open.
    String.raw`${HERE}\s{0,4}(?:を|で|から|に|へ|にて)?\s{0,4}(?:ご?確認(?:して(?:くだ|下)|を?お願い|くだ|下さ|でき(?:ます|る))|見て(?:くだ|下)|ご覧|開いて(?:くだ|下|ご?確認|見)|触って|アクセスして(?:くだ|下)|プレビュー|デモ|画面)`,
    String.raw`(?:プレビュー|デモ|実機|確認(?:用)?の?\s?(?:URL|先|リンク|ページ|画面))\s{0,4}(?:URL|先|リンク|版|用)?\s{0,4}(?:は|が|:|→|=|-|—)?[\s\](\[<「*]{0,6}${HERE}`,
    String.raw`\b(?:check|review|open|view|visit|try|see|test|verify|confirm|look at|preview)\s+(?:(?:it|this|the|your|our|a|an|new|latest|updated|live|mobile|out|on|in|at|real)\s+){0,5}(?:previews?|screens?|pages?(?!\s+(?:cache|size|file|table))|ui|layout|demo|mock-?ups?|phone|device|browser)\b`,
    String.raw`\bon (?:your|a|the) (?:phone|mobile|device)\b`,
    String.raw`\b(?:open|visit|go to|see|view|try|preview)\s+(?:(?:it|this)\s+)?(?:(?:at|on)\s+)?${HERE}`,
    String.raw`\bpreview(?:\s+(?:url|link|build|page|is|at|up|now|live|ready|running|available|here|on))*\s{0,4}[:—-]?[\s\](\[<*]{0,6}${HERE}`,
    String.raw`\b(?:does|do|is|are)\b[^.?\n]{0,40}\b(?:screen|page|layout|preview|ui)\b[^.?\n]{0,20}\b(?:look|ok(?:ay)?|good|right)\b`,
  ].join("|"),
  "i",
);

function hasUnreachableUrl(input: GateInput): boolean {
  const written = [
    input.title,
    input.prose ?? input.context,
    ...input.questions.flatMap((q) => [q.prompt, ...q.options.flatMap((o) => [o.label, o.explanation ?? ""])]),
    ...input.links,
  ].map(norm);
  const prose = written.map(withoutCode).join("\n");
  const marked = prose.replace(LOCAL_ADDRESS, HERE);
  if (marked === prose || hasReachableUrl([...written, norm(input.context)])) return false;
  return input.questions.some(asksAboutLooks) || ASKS_TO_LOOK.test(marked);
}

// ---------------------------------------------------------------------------
// Rule D: a Markdown file attached to the card
// ---------------------------------------------------------------------------

const MARKDOWN_FILE = /\.(?:md|markdown)$/i;
const MARKDOWN_MIME = /^\s*text\/(?:x-)?markdown\b/i;

export function isMarkdownAttachment({ path, name, mime }: GateAttachment): boolean {
  if (mime && MARKDOWN_MIME.test(mime)) return true;
  const raw = path.trim();
  if (/^data:/i.test(raw)) return MARKDOWN_MIME.test(raw.slice("data:".length));
  const bare = raw.replace(/[?#].*$/s, "");
  // A local file may have ? or # in its own name ("notes.md#1.png"): there the real ending decides.
  const file = /^[a-z][a-z0-9+.-]+:\/\//i.test(raw) || !/\.[a-z0-9]{2,8}$/i.test(raw) ? bare : raw;
  if (MARKDOWN_FILE.test(file)) return true;
  return !/\.[a-z0-9]{1,8}$/i.test(file) && MARKDOWN_FILE.test((name ?? "").trim());
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/** The rules this question trips. Empty = show it to the owner. */
export function evaluateQuestionGate(input: GateInput): GateFinding[] {
  const findings: GateFinding[] = [];
  if (!hasSomethingToLookAt(input)) {
    const hit = input.questions.flatMap((q, i) => (asksAboutLooks(q) ? [i] : []));
    if (hit.length) findings.push({ rule: "visual_without_media", questions: hit });
  }
  const bare = input.questions.flatMap((q, i) => (lacksOutcomes(q, input) ? [i] : []));
  if (bare.length) findings.push({ rule: "options_without_outcomes", questions: bare });
  if (hasUnreachableUrl(input)) findings.push({ rule: "unreachable_url", questions: [] });
  if (input.attachments?.some(isMarkdownAttachment)) findings.push({ rule: "markdown_attachment", questions: [] });
  return findings;
}
