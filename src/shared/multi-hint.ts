// Natural-language multi-select hint: does a question's prompt say "pick as many as you like" in
// words (when the asker forgot `multi: true`)? Pure (no DOM, no Node APIs) so both bundles can use it.
// Precision first: only explicit phrases count (never the bare word 複数 or a bare "multi-select"),
// and any "exactly one" phrase vetoes a match.

export interface MultiHintResult {
  hit: boolean;
  /** The matched phrase (NFKC, the asker's casing, without lead-in brackets), when `hit`. */
  phrase?: string;
}

/** NFKC (full-width → half-width), collapsed whitespace, lower case. */
export function normalizeHintText(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** A UI noun / operation right after the phrase means the prompt talks about the wording itself. */
const NOT_UI = String.raw`(?!\s*(?:ボタン|ラベル|表記|文言|を押|と表示|button|label))`;
/** Choosing verbs: "all of X" only counts when the owner is asked to pick them. */
const PICK_VERB = String.raw`\s*(?:を\s*)?(?:選|チェック|ピック|指定)`;
/** English instructions start a sentence, follow a bracket / colon / dash, or follow "please". */
const EN_LEAD = String.raw`(?:^|[.?!:;([—–-]\s*|\bplease\s+)`;
/** Meta questions about a component / label named "multi-select" are not instructions. */
const NOT_META_EN = String.raw`(?!.*\b(?:component|library|libraries|widget|ui|ux|label|button|implementation)\b)`;

/** Explicit "you may pick several" phrases (Japanese and English). */
const POSITIVE: readonly RegExp[] = [
  new RegExp(String.raw`複数(?:選択|回答|指定|チェック)\s*(?:可(?!能)|ok|okay|オーケー|歓迎|してもよい|しても(?:いい|大丈夫|構いません))${NOT_UI}`),
  // できる / できます only as a closing remark (sentence end or inside brackets), never "できるようにしますか".
  /複数(?:選択|回答|指定|チェック)\s*(?:できます|できる)(?:ので|ため|よ)?(?:\s*[）)\]]|\s*[。.!！]?\s*$)/,
  new RegExp(String.raw`複数(?:選択|回答)(?:で|して)(?:も)?(?:よい|いい|大丈夫|構いません|ok)${NOT_UI}`),
  new RegExp(String.raw`複数(?:可|ok|歓迎)(?!能)${NOT_UI}`),
  /[（(【[]\s*複数(?:選択|回答)\s*[）)】\]]/,
  /複数(?:選択|回答)\s*[?？。]?$/,
  new RegExp(String.raw`(?:当て|あて)はまる(?:もの|項目|ところ)?(?:を|は)?(?:すべて|全て|全部)${PICK_VERB}`),
  new RegExp(String.raw`該当する(?:もの|項目)?(?:を|は)?(?:すべて|全て|全部)${PICK_VERB}`),
  new RegExp(String.raw`(?:入れたい|欲しい|ほしい|必要な|使いたい|含めたい|やりたい|気になる)[^\s、。?？]{0,8}?(?:を|は)?(?:すべて|全て|全部)${PICK_VERB}`),
  // A mixed-script instruction, not a reference to a multi-select component.
  /\bmulti[- ]?select\s*で\s*(?:選んで|選択して)(?:ください|下さい)(?:[。.!！?？]|$)/,
  /いくつでも/,
  /何個でも|なんこでも|いくつ選んでも/,
  /(?:選択肢を)?(?:すべて|全て)選んで(?:ok|可|も(?:よい|いい))/,
  new RegExp(String.raw`${EN_LEAD}(?:select|choose|check|pick|tick|mark) all that apply\b`),
  /[([]\s*all that apply\s*[)\]]/,
  /[([]\s*multi[- ]?select(?:ion)?(?: ok| allowed)?\s*[)\]]/,
  new RegExp(String.raw`^multi[- ]?select(?:ion)?\s*[:：]${NOT_META_EN}`),
  /\bmultiple (?:selections?|choices?|answers?) (?:allowed|ok|welcome|possible)\b/,
  /\b(?:select|choose|pick) (?:one or more|any number|as many as)\b/,
  /[([]\s*multiple selections?(?: ok| allowed)?\s*[)\]]/,
];

/** "Exactly one" phrases: they veto any positive match in the same prompt. */
const NEGATIVE: readonly RegExp[] = [
  /(?:どれか|いずれか|どちらか)\s*(?:1|一)\s*つ/,
  /(?:1|一)\s*つ(?:だけ)?(?:を|に)?\s*(?:選|決|絞)/,
  /(?:1|一)\s*(?:案|個|件|択)(?:だけ)?(?:を|に)?\s*(?:選|決|絞)/,
  /(?:1|一)\s*つ(?:だけ)?(?:選んで|お選び)/,
  /(?:ひとつ|一つ|1つ)(?:だけ)/,
  /(?:二|2)\s*択/,
  /ベスト(?:を|の)?(?:1|一)?(?:つ)?(?:を)?\s*選/,
  /\b(?:pick|choose|select) (?:one|a single|only one|exactly one)\b(?! or more)/,
  /\bone of (?:these|the following)\b/,
  /\bsingle[- ]choice\b/,
];

/** True (with the phrase) when the prompt explicitly allows picking several options. */
export function multiHint(prompt: string): MultiHintResult {
  const s = normalizeHintText(prompt);
  if (!s) return { hit: false };
  if (NEGATIVE.some((r) => r.test(s))) return { hit: false };
  // Same text without lower-casing: the phrase is reported in the asker's own casing when the
  // lengths line up (lower-casing almost never changes the length).
  const cased = String(prompt ?? "").normalize("NFKC").replace(/\s+/g, " ");
  for (const r of POSITIVE) {
    const m = r.exec(s);
    if (!m) continue;
    const raw = cased.length === s.length ? cased.slice(m.index, m.index + m[0].length) : m[0];
    return { hit: true, phrase: cleanPhrase(raw) || m[0].trim() };
  }
  return { hit: false };
}

/** The matched words without the lead-in / bracket characters some patterns anchor on. */
function cleanPhrase(raw: string): string {
  return raw
    .replace(/^[\s.?!:;,([（【「—–-]+/, "")
    .replace(/^please\s+/i, "")
    .replace(/[\s)\]）】」:：.。]+$/, "")
    .trim();
}
