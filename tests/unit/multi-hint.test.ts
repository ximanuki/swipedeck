import { describe, expect, test } from "bun:test";
import { multiHint, normalizeHintText } from "../../src/shared/multi-hint";

// Corpus from the multi-select spec (§2.2). Real-data rows were rewritten with synthetic wording.
const POSITIVES: readonly string[] = [
  "ポートフォリオに追加する候補群はどれにしますか（複数選択可・個別指定はコメントで可）?",
  "【ヒアリング 2/4】棚やデスクに置きたい要素はどれを入れますか（複数選択可）?",
  "追加したい機能は？（複数選択OK）",
  "対応する OS を選んでください（複数選択）可",
  "使う予定の言語は？ 複数可",
  "興味のある分野（複数回答可）",
  "該当するものをすべて選んでください",
  "当てはまるものをすべてチェックしてください",
  "当てはまるもの全部選んで",
  "入れたい要素をすべて選んでください",
  "いくつでも選んでください",
  "複数選択してもOKです。必要な素材は？",
  "複数選択でも大丈夫です",
  "複数回答でも構いません",
  "何個でも選んでいいよ",
  "Select all that apply.",
  "Which platforms should we ship? (choose all that apply)",
  "Pick all that apply",
  "Multi-select: which add-ons?",
  "Multiple selections allowed — which regions?",
  "Select one or more reviewers",
  "Which regions? (multi-select)",
  "Which regions? (multiple selection)",
];

const NEGATIVES: readonly string[] = [
  "複数案から1つ選んでください",
  "複数の中から1つ選んで",
  "複数を比較してベストを選択",
  "どれか1つ選んでください",
  "どれか一つに決めてください",
  "複数の候補がありますが、どれで進めますか?",
  "複数ファイルを削除してよいですか?",
  "複数の Bot に配布しますか?",
  "いずれか1つを選択",
  "Pick one of these options",
  "Choose a single winner",
  "Which one should we ship? (multiple candidates exist)",
  "複数のプランのうち、1案に絞ってください",
  "複数回デプロイしましたが、どれを本番にしますか?",
  "複数可能性があります。どれが原因だと思いますか?",
  "すべて削除してよいですか?",
  "全部まとめてマージしますか?",
  "Should we apply all changes?",
  "Select the best option",
  "二択です: A か B",
  "当てはまるものがあれば教えてください",
  "複数アカウントで試しますか?",
  "複数選択の UI を実装しますか?",
  "複数選択モードは必要ですか? それとも単一選択で十分?",
  "multi-selection bug: which fix?",
  "Should the multi-select component ship this sprint?",
  "We found a multiple selection regression; revert?",
];

// Round 2 audit (Lane A F2): plausible prompts that must stay single-select.
const AUDIT_NEGATIVES: readonly string[] = [
  "複数選択できるようにしますか?",
  "複数選択可能性の調査はどれから?",
  "必要な権限をすべて削除しますか?",
  "欲しいのは全部ですか?",
  "複数選択 OK ボタンのラベルはどれ?",
  "Is select all that apply a good label?",
  "multi-select: which component library?",
];

// Instruction forms that must keep matching after the tightening.
const STILL_POSITIVE: readonly string[] = [
  "Select all that apply",
  "ＳＥＬＥＣＴ　ＡＬＬ　ＴＨＡＴ　ＡＰＰＬＹ",
  "Which regions? (multi-select)",
  "Choose all that apply:",
  "Which tags should we keep? Please select all that apply.",
  "対象の端末（複数選択できます）",
  "複数選択できます。",
  "入れたい機能を全部チェックしてください",
];

describe("multiHint corpus", () => {
  test("corpus sizes match the spec (23 positives, 27 negatives)", () => {
    expect(POSITIVES).toHaveLength(23);
    expect(NEGATIVES).toHaveLength(27);
  });
  test.each(POSITIVES.map((p, i) => [`P${i + 1}`, p] as const))("%s hits: %s", (_id, p) => {
    const r = multiHint(p);
    expect(r.hit).toBe(true);
    expect(typeof r.phrase).toBe("string");
    expect(r.phrase!.length).toBeGreaterThan(0);
  });
  test.each(NEGATIVES.map((p, i) => [`N${i + 1}`, p] as const))("%s misses: %s", (_id, p) => {
    expect(multiHint(p)).toEqual({ hit: false });
  });
  test.each(AUDIT_NEGATIVES.map((p, i) => [`A${i + 1}`, p] as const))("audit %s misses: %s", (_id, p) => {
    expect(multiHint(p)).toEqual({ hit: false });
  });
  test.each(STILL_POSITIVE.map((p, i) => [`S${i + 1}`, p] as const))("instruction %s still hits: %s", (_id, p) => {
    expect(multiHint(p).hit).toBe(true);
  });
  // P24: a bare (full-width) MULTI-SELECT without brackets or a leading colon is indistinguishable from
  // the feature name; the spec accepts missing it.
  test("P24: explicit mixed-script instruction still respects the one-choice veto", () => {
    expect(multiHint("ＭＵＬＴＩ－ＳＥＬＥＣＴ で選んでください").hit).toBe(true);
    expect(multiHint("MULTI-SELECT で選択してください。").hit).toBe(true);
    expect(multiHint("multi-select で選んでください、と表示しますか？").hit).toBe(false);
    expect(multiHint("1つだけ。multi-select で選んでください").hit).toBe(false);
  });
});

describe("multiHint normalization and veto", () => {
  test("NFKC folds full-width text before matching", () => {
    expect(normalizeHintText("（複数選択ＯＫ）")).toBe("(複数選択ok)");
    expect(multiHint("追加したい機能は？（複数選択ＯＫ）").hit).toBe(true);
    expect(multiHint("ＳＥＬＥＣＴ ＡＬＬ ＴＨＡＴ ＡＰＰＬＹ").hit).toBe(true);
  });
  test("whitespace collapses and case folds", () => {
    expect(normalizeHintText("  Select\n\tALL  that apply ")).toBe(" select all that apply ");
  });
  test("a negative phrase vetoes a positive one in the same prompt", () => {
    expect(multiHint("複数選択可").hit).toBe(true);
    expect(multiHint("複数選択可と書きましたが、今回はどれか1つ選んでください").hit).toBe(false);
    expect(multiHint("Select all that apply — actually, pick one of these").hit).toBe(false);
  });
  test("empty and non-string inputs are a miss", () => {
    expect(multiHint("")).toEqual({ hit: false });
    expect(multiHint(undefined as unknown as string)).toEqual({ hit: false });
  });
  test("the matched phrase is reported normalized", () => {
    expect(multiHint("興味のある分野（複数回答可）").phrase).toContain("複数回答");
  });
});
