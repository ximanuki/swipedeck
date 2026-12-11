// Natural-language multi-select hint: does a question's prompt say "pick as many as you like" in
// words (when the asker forgot `multi: true`)? Pure (no DOM, no Node APIs) so both bundles can use it.
// Precision first: only explicit phrases count (never the bare word 複数 or a bare "multi-select"),
// and any "exactly one" phrase vetoes a match.

export interface MultiHintResult {
  hit: boolean;
  /** The matched phrase (normalized), when `hit`. */
  phrase?: string;
}

/** NFKC (full-width → half-width), collapsed whitespace, lower case. */
export function normalizeHintText(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Explicit "you may pick several" phrases (Japanese and English). */
const POSITIVE: readonly RegExp[] = [
  /複数(?:選択|回答|指定|チェック)\s*(?:可|ok|okay|オーケー|歓迎|できます|できる|してもよい|しても(?:いい|大丈夫|構いません))/,
  /複数(?:選択|回答)(?:で|して)(?:も)?(?:よい|いい|大丈夫|構いません|ok)/,
  /複数(?:可|ok|歓迎)(?![能])/,
  /[（(【[]\s*複数(?:選択|回答)\s*[）)】\]]/,
  /複数(?:選択|回答)\s*[?？。]?$/,
  /(?:当て|あて)はまる(?:もの|項目|ところ)?(?:を|は)?(?:すべて|全て|全部)/,
  /該当する(?:もの|項目)?(?:を|は)?(?:すべて|全て|全部)/,
  /(?:入れたい|欲しい|ほしい|必要な|使いたい|含めたい|やりたい|気になる)[^\s、。?？]{0,8}?(?:を|は)?(?:すべて|全て|全部)/,
  /いくつでも/,
  /何個でも|なんこでも|いくつ選んでも/,
  /(?:選択肢を)?(?:すべて|全て)選んで(?:ok|可|も(?:よい|いい))/,
  /\bselect all that apply\b/,
  /\bchoose all that apply\b/,
  /\b(?:check|pick|tick|mark) all that apply\b/,
  /\ball that apply\b/,
  /[([]\s*multi[- ]?select(?:ion)?(?: ok| allowed)?\s*[)\]]/,
  /^multi[- ]?select(?:ion)?\s*[:：]/,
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
  for (const r of POSITIVE) {
    const m = s.match(r);
    if (m) return { hit: true, phrase: m[0].trim() };
  }
  return { hit: false };
}
