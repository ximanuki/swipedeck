// Comparison fields: parsing, the three entrances, the field-based gate rule and what the card lines up.
// Every question text in this file is made up for the tests.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { compareItemsOf, compareValue, comparisonBlock, newCardUi, numberPhrasesOf, renderCardContent, renderOriginal, toggleChecked, toggleMultiMode, type SourceSelection } from "../../src/client/card-view";
import { disconnectHorizontalEdgeFades, sweepDetachedEdgeFades } from "../../src/client/scroll-edge-fade";
import { hideSheet } from "../../src/client/sheets/base";
import { closeOriginal, initOriginalSheet, openOriginal, originalTarget } from "../../src/client/sheets/original";
import { installMiniDom, MiniEvent, type InstalledDom } from "./helpers/mini-dom";
import { TOOLS } from "../../src/mcp/protocol";
import { askToCardParts, composeDetail, optionFieldUse, parseLayers, parsePlainOption, plainForOption, type RawAskOption, type RawAskQuestion } from "../../src/server/ask";
import { buildInboxCard, GenericInbox, normalizeAskInput } from "../../src/server/inbox";
import { buildChoices, mapItemToCard, type RawEvent } from "../../src/server/orca-adapter";
import { formatGateBounceMessage, inboxGateInput, orcaGateInput } from "../../src/server/question-gate";
import { evaluateQuestionGate, type GateInput } from "../../src/shared/question-gate";
import { allChoices, type Card } from "../../src/shared/types";

const noMedia = () => null;

function rulesFor(questions: RawAskQuestion[], context = "") {
  const input = inboxGateInput({ title: "Sample item", context, questions, media: [], links: [] });
  return evaluateQuestionGate(input).map((f) => f.rule);
}
function question(options: RawAskOption[], prompt = "読み込みはどちらの直し方にしますか?"): RawAskQuestion[] {
  return [{ prompt, options }];
}
function cardFor(questions: RawAskQuestion[], context = ""): Card {
  const parts = askToCardParts({ context, questions }, false);
  return {
    id: "inbox:test",
    source: "live",
    botName: "DemoAgent",
    itemNumber: 1,
    title: "Sample item",
    gist: "",
    body: context,
    doneMeans: "",
    mode: "dynamic",
    question: "",
    choices: parts.questions[0]!.choices,
    media: [],
    links: [],
    status: "needs_you",
    ...parts,
  };
}

describe("detail grammar", () => {
  test("reads the four fields next to the existing segments", () => {
    expect(parsePlainOption("変わること: 読む人に月曜 8 時に届く ／ よい点: 予定に使える ／ 悪い点: 先週の話に見える ／ 手間: 5 分 ／ あなた: 何もしない ／ 戻せる")).toEqual({
      reversible: "yes",
      change: "読む人に月曜 8 時に届く",
      pros: "予定に使える",
      cons: "先週の話に見える",
      effort: "5 分",
      youDo: "何もしない",
    });
  });

  test("reads English labels and newlines", () => {
    expect(parsePlainOption("Change: Readers get it on Monday\nPros: fresh week\nCons: stale news\nEffort: 5 min")).toEqual({
      reversible: "unknown",
      change: "Readers get it on Monday",
      pros: "fresh week",
      cons: "stale news",
      effort: "5 min",
    });
  });

  test("an ASCII slash separates fields only in front of a known label; 注意点 is a downside", () => {
    expect(parsePlainOption("よい点: 略語がなくなる / 注意点: 3 件のまま / 手間: 1 回確認")).toEqual({
      reversible: "unknown",
      pros: "略語がなくなる",
      cons: "3 件のまま",
      effort: "1 回確認",
    });
    expect(parsePlainOption("CSV / JSON の両方で書き出す").effect).toBe("CSV / JSON の両方で書き出す");
  });

  test("a repeated label or a synonym keeps every line", () => {
    expect(parsePlainOption("悪い点: 高い ／ 注意点: 下書きが消える").cons).toBe("高い / 下書きが消える");
    expect(parsePlainOption("よい点: 速い ／ よい点: 安い").pros).toBe("速い / 安い");
  });

  test("English labels split on an ASCII slash too", () => {
    expect(parsePlainOption("Pro: fast / Con: slow")).toEqual({ reversible: "unknown", pros: "fast", cons: "slow" });
  });

  test("stays fast on a long run of spaces", () => {
    const started = performance.now();
    parsePlainOption(`a${" ".repeat(80_000)}b`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("unlabelled text stays in effect", () => {
    expect(parsePlainOption("今夜公開します")).toEqual({ reversible: "unknown", effect: "今夜公開します" });
  });

  test("structured fields win over the same field in detail", () => {
    expect(plainForOption({ label: "A", detail: "よい点: old", pros: "new", change: "Readers see it first" })).toEqual({
      reversible: "unknown",
      pros: "new",
      change: "Readers see it first",
    });
  });

  test("composeDetail writes the fields back in the same grammar", () => {
    const plain = plainForOption({ label: "A", change: "読む人に月曜に届く", pros: "早い", cons: "古い", effort: "5 分", reversible: true });
    const detail = composeDetail(plain);
    expect(detail).toBe("変わること: 読む人に月曜に届く ／ よい点: 早い ／ 悪い点: 古い ／ 手間: 5 分 ／ 戻せる");
    expect(parsePlainOption(detail)).toEqual(plain);
  });
});

describe("optionFieldUse", () => {
  const cases: Array<[string, RawAskOption, { compares: boolean; states: boolean }]> = [
    ["nothing", { label: "A" }, { compares: false, states: false }],
    ["unlabelled text is the effect", { label: "A", detail: "すぐ終わって、画面が速くなる" }, { compares: false, states: true }],
    ["effect only (older clients)", { label: "A", effect: "画面が速くなる" }, { compares: false, states: true }],
    ["labelled 起きること", { label: "A", detail: "起きること: 画面が速くなる" }, { compares: false, states: true }],
    ["structured pros", { label: "A", pros: "速い" }, { compares: true, states: false }],
    ["labelled 手間 alone", { label: "A", detail: "手間: 30 分" }, { compares: true, states: false }],
    ["unlabelled text next to 手間", { label: "A", detail: "画面が速くなる ／ 手間: 30 分" }, { compares: true, states: true }],
    ["the agent's step", { label: "A", detail: "Bot: PR を作り直す ／ 手間: 5 分" }, { compares: true, states: true }],
    ["why it cannot be undone", { label: "A", detail: "戻せない（下書きが消える） ／ 悪い点: 戻せない" }, { compares: true, states: true }],
    ["structured change", { label: "A", change: "読む人の画面が 1 秒で出る" }, { compares: true, states: true }],
    ["labelled 変わること", { label: "A", detail: "変わること: 読む人の画面が 1 秒で出る" }, { compares: true, states: true }],
    ["blank fields", { label: "A", change: "  ", pros: "" }, { compares: false, states: false }],
  ];
  for (const [name, option, expected] of cases) test(name, () => expect(optionFieldUse(option)).toEqual(expected));
});

describe("field-based rule B", () => {
  const vague: RawAskOption[] = [
    { label: "案A", pros: "速い", cons: "作業が多い", effort: "2 時間" },
    { label: "案B", pros: "軽い", cons: "効果が小さい", effort: "30 分" },
  ];

  test("fields are used but no option says what changes: held, however much else is written", () => {
    expect(rulesFor(question(vague))).toEqual(["options_without_outcomes"]);
    expect(rulesFor(question(vague), "選ぶと何が起きるかは上のとおりです。メリットとデメリットがあります。")).toEqual(["options_without_outcomes"]);
  });

  test("the same through the detail grammar, as an Orca bot writes it", () => {
    expect(rulesFor(question([{ label: "案A", detail: "よい点: 速い ／ 手間: 2 時間" }, { label: "案B", detail: "よい点: 軽い ／ 手間: 30 分" }]))).toEqual(["options_without_outcomes"]);
  });

  test("change on the options passes", () => {
    expect(rulesFor(question(vague.map((o, i) => ({ ...o, change: `読む人の画面が ${i + 1} 秒で出る` }))))).toEqual([]);
  });

  test("one option saying what changes is enough (only all-empty is held)", () => {
    expect(rulesFor(question([{ ...vague[0]!, change: "読む人の画面が 1 秒で出る" }, vague[1]!]))).toEqual([]);
  });

  test("effect counts as saying what changes", () => {
    expect(rulesFor(question(vague.map((o) => ({ ...o, effect: "読む人の画面が速く出る" }))))).toEqual([]);
  });

  const olderBots: Array<[string, string, string]> = [
    ["prose plus よい点", "毎週月曜の朝にメールで届く ／ よい点: 予定に使える", "毎週金曜の夕方に届く ／ よい点: 記憶が新しい"],
    ["Bot: plus 手間", "Bot: PR を作り直す ／ 手間: 5 分", "Bot: 今の PR を直す ／ 手間: 10 分"],
    ["an irreversible reason plus 悪い点", "戻せない（下書きが消える） ／ 悪い点: 戻せない", "戻せる ／ よい点: 安全"],
  ];
  for (const [name, a, b] of olderBots) {
    test(`what older bots already write is not held: ${name}`, () => {
      expect(rulesFor(question([{ label: "案A", detail: a }, { label: "案B", detail: b }]))).toEqual([]);
    });
  }

  const exempt: Array<[string, RawAskQuestion[]]> = [
    ["a go-ahead", question([{ label: "公開する", effort: "5 分" }, { label: "待つ" }], "今夜公開してよいですか?")],
    ["yes / no", question([{ label: "はい", effort: "5 分" }, { label: "いいえ" }], "続けますか?")],
    ["a sign-off", question([{ label: "完了にする", pros: "片付く" }, { label: "直してほしい" }, { label: "あとで" }], "この内容で完了にしてよいですか?")],
    ["a single option", question([{ label: "案A", pros: "速い" }], "この案でどうですか")],
    ["no options", [{ prompt: "何か気になる点はありますか?" }]],
  ];
  for (const [name, q] of exempt) test(`exempt: ${name}`, () => expect(rulesFor(q)).toEqual([]));

  test("without any of the fields the older reading is untouched", () => {
    expect(rulesFor(question([{ label: "案A", detail: "今夜終わる" }, { label: "案B", detail: "金曜に終わる" }]))).toEqual([]);
    expect(rulesFor(question([{ label: "Postgres" }, { label: "SQLite" }], "Which database?"))).toEqual(["options_without_outcomes"]);
    expect(rulesFor(question([{ label: "案A", effect: "今夜終わる" }, { label: "案B" }]))).toEqual([]);
  });

  test("each question is judged by its own options", () => {
    const input = inboxGateInput({
      title: "Two questions",
      context: "",
      questions: [...question([{ label: "案A", detail: "今夜終わる" }, { label: "案B", detail: "金曜に終わる" }]), ...question(vague)],
      media: [],
      links: [],
    });
    expect(evaluateQuestionGate(input)).toEqual([{ rule: "options_without_outcomes", questions: [1] }]);
  });
});

describe("rule A with before / after", () => {
  const look = question([{ label: "この変更にする", detail: "1 行目に担当者を足す" }, { label: "別の案にする", detail: "2 行に分ける" }], "一覧の見た目はどちらにしますか?");

  test("nothing to look at: held", () => {
    expect(rulesFor(look)).toEqual(["visual_without_media"]);
  });
  test("both halves described: let through", () => {
    expect(rulesFor(look, "変更前: 1 行目に日付だけ出る\n変更後: 1 行目に日付と担当者が出る")).toEqual([]);
    expect(rulesFor(look, "Before: the first line shows the date\nAfter: the first line shows the date and the assignee")).toEqual([]);
  });
  test("one half is not a comparison", () => {
    expect(rulesFor(look, "変更前: 1 行目に日付だけ出る")).toEqual(["visual_without_media"]);
    expect(rulesFor(look, "変更後: 1 行目に日付と担当者が出る")).toEqual(["visual_without_media"]);
    expect(rulesFor(look, "変更前:\n変更後:")).toEqual(["visual_without_media"]);
  });
  test("lines inside a code block are not the asker's comparison", () => {
    expect(rulesFor(look, "```\n変更前: a\n変更後: b\n```")).toEqual(["visual_without_media"]);
  });
});

describe("HTTP inbox / MCP entrance", () => {
  const body = {
    title: "週報の送り方",
    question: "週報はいつ送りますか?",
    before: "読む人に、月末にまとめて届く",
    after: "読む人に、毎週届く",
    options: [
      { label: "月曜の朝", change: "読む人に月曜 8 時に届く", pros: "予定に使える", cons: "先週の話に見える", effort: "5 分" },
      { label: "金曜の夕方", change: "読む人に金曜 17 時に届く" },
    ],
  };

  test("fields are stored on the options and before / after become context lines", () => {
    const n = normalizeAskInput(body);
    expect(n.questions[0]!.options).toEqual(body.options);
    expect(n.context).toContain("変更前: 読む人に、月末にまとめて届く");
    expect(n.context).toContain("変更後: 読む人に、毎週届く");
    expect(inboxGateInput(n).beforeAfter).toBe(true);
  });

  test("the card and the API view carry them", () => {
    const inbox = new GenericInbox({ storePath: null, register: noMedia });
    const { ask } = inbox.create(body);
    expect(ask.questions[0]!.options[0]).toEqual({
      label: "月曜の朝",
      detail: "変わること: 読む人に月曜 8 時に届く ／ よい点: 予定に使える ／ 悪い点: 先週の話に見える ／ 手間: 5 分",
      change: "読む人に月曜 8 時に届く",
      pros: "予定に使える",
      cons: "先週の話に見える",
      effort: "5 分",
    });
    const n = normalizeAskInput(body);
    const { card } = buildInboxCard({ ...n, id: "a".repeat(24), itemNumber: 1, status: "pending", createdAt: 1, updatedAt: 1 }, noMedia);
    expect(card.layers.before).toBe("読む人に、月末にまとめて届く");
    expect(card.layers.after).toBe("読む人に、毎週届く");
    expect(card.choices.right?.plain?.change).toBe("読む人に月曜 8 時に届く");
  });

  test("a payload without the fields normalizes exactly as before", () => {
    const n = normalizeAskInput({ title: "Logs", question: "Keep logs how long?", options: [{ label: "7 days", detail: "small" }, { label: "30 days" }] });
    expect(n.context).toBe("");
    expect(n.questions).toEqual([{ prompt: "Keep logs how long?", options: [{ label: "7 days", detail: "small" }, { label: "30 days" }] }]);
    expect(inboxGateInput(n).beforeAfter).toBe(false);
  });

  test("field types and lengths are validated like the other option fields", () => {
    expect(() => normalizeAskInput({ ...body, options: [{ label: "A", pros: 3 }] })).toThrow("options[0].pros must be a string");
    expect(() => normalizeAskInput({ ...body, options: [{ label: "A", change: "x".repeat(501) }] })).toThrow("options[0].change exceeds 500 chars");
    expect(() => normalizeAskInput({ ...body, before: "x".repeat(501) })).toThrow("before exceeds 500 chars");
    expect(() => normalizeAskInput({ ...body, after: 7 })).toThrow("after");
  });

  test("structured before / after win over the same lines in the raw context", () => {
    const n = normalizeAskInput({ ...body, context: "変更前: raw before\n変更後: raw after" });
    expect(parseLayers(n.context, "")).toMatchObject({ before: body.before, after: body.after });
  });

  test("before / after are single lines and cannot smuggle another layer line in", () => {
    const n = normalizeAskInput({ ...body, before: "old\n決めること: something else" });
    expect(parseLayers(n.context, "fallback").decide).toBe("fallback");
  });

  test("ask_owner advertises the fields", () => {
    const tool = TOOLS.find((t) => t.name === "ask_owner")!;
    const schema = tool.inputSchema as unknown as { properties: Record<string, { items?: { properties: Record<string, unknown> } }> };
    for (const key of ["change", "pros", "cons", "effort"]) expect(Object.keys(schema.properties.options!.items!.properties)).toContain(key);
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["before", "after"]));
  });
});

describe("Orca Item entrance", () => {
  function item(detail: (i: number) => string, context = "") {
    const events: RawEvent[] = [
      {
        id: "e1",
        kind: "comment",
        at: 1,
        data: { ask: { context, questions: [{ prompt: "読み込みはどちらの直し方にしますか?", options: [{ label: "案A", detail: detail(1) }, { label: "案B", detail: detail(2) }] }] } },
      },
    ];
    const card = mapItemToCard("DemoBot", { number: 7, title: "Sample item", status: "needs_you" }, events, noMedia);
    return { card, input: orcaGateInput(card, events[0]!.data!.ask!.questions!, [context], false) as GateInput };
  }

  test("labelled detail becomes table fields on the card", () => {
    const { card, input } = item((i) => `変わること: 読む人の画面が ${i} 秒で出る ／ 手間: ${i} 時間`);
    expect(card.questions[0]!.choices.right?.plain).toMatchObject({ change: "読む人の画面が 1 秒で出る", effort: "1 時間" });
    expect(evaluateQuestionGate(input)).toEqual([]);
  });

  test("labelled detail without 変わること is handed back with the example and the tools", () => {
    const { card, input } = item((i) => `よい点: 速い ／ 手間: ${i} 時間`);
    const findings = evaluateQuestionGate(input);
    expect(findings).toEqual([{ rule: "options_without_outcomes", questions: [0] }]);
    const { body } = formatGateBounceMessage(card, findings, input.questions);
    expect(body).toContain("変わること: 読者のトップ画面の記事が 5 件から 10 件になる");
    for (const tool of ["run-cognitive-ease-infographic", "erabo", "hyperframes"]) expect(body).toContain(tool);
    expect(body).toContain("--option '<選択肢> | 変わること: <誰の何がどう変わるか>");
  });

  test("before / after lines in the ask context reach the gate and the card", () => {
    const { card, input } = item(() => "1 行目を変える", "変更前: 日付だけ\n変更後: 日付と担当者");
    expect(input.beforeAfter).toBe(true);
    expect(card.layers).toMatchObject({ before: "日付だけ", after: "日付と担当者" });
  });

  test("legacy decision replies keep structured fields", () => {
    const { choices } = buildChoices([{ question: "Which?", replies: [{ label: "A", change: "Readers see it first" }, { label: "B", cons: "slower" }] }]);
    expect(choices.right?.plain?.change).toBe("Readers see it first");
    expect(choices.left?.plain?.cons).toBe("slower");
  });
});

describe("what the card lines up", () => {
  test("no table without the fields, even with effect or detail", () => {
    expect(compareItemsOf(cardFor(question([{ label: "A", detail: "今夜終わる" }, { label: "B", effect: "金曜に終わる" }])), 0)).toBeNull();
  });

  test("no table for a single option", () => {
    expect(compareItemsOf(cardFor(question([{ label: "A", pros: "速い" }])), 0)).toBeNull();
  });

  test("columns follow the on-screen option order, recommended first", () => {
    const card = cardFor([{ prompt: "Which?", recommended: 2, options: [{ label: "A", pros: "a" }, { label: "B", pros: "b" }, { label: "C", pros: "c" }] }]);
    expect(compareItemsOf(card, 0)!.map((it) => it.choice.label)).toEqual(["C", "A", "B"]);
  });

  test("effect fills the changes row for an option that has no change", () => {
    const card = cardFor(question([{ label: "A", change: "読む人に月曜に届く", effect: "設定が変わる" }, { label: "B", effect: "読む人に金曜に届く" }]));
    expect(allChoices(card.choices).map((c) => compareValue(c, "change"))).toEqual(["読む人に月曜に届く", "読む人に金曜に届く"]);
    expect(allChoices(card.choices).map((c) => compareValue(c, "pros"))).toEqual([undefined, undefined]);
  });

  test("each question of a sequence has its own table or none", () => {
    const card = cardFor([...question([{ label: "A", pros: "速い" }, { label: "B" }]), { prompt: "Second?", options: [{ label: "C" }, { label: "D" }] }]);
    expect(compareItemsOf(card, 0)).not.toBeNull();
    expect(compareItemsOf(card, 1)).toBeNull();
  });
});

describe("numbers kept whole in a comparison cell (#421 U2 R6 P2-1)", () => {
  test("a number keeps its sign, every separator, its unit and the punctuation right after it", () => {
    expect(numberPhrasesOf("費用が 1,234,567 円から 987,654 円になる")).toEqual(["1,234,567 円", "987,654 円に"]);
    expect(numberPhrasesOf("差額は −12.5 万円、前月は +3.25 万円")).toEqual(["−12.5 万円、", "+3.25 万円"]);
    expect(numberPhrasesOf("気温が -15 度から -3 度まで上がる")).toEqual(["-15 度", "-3 度"]);
    expect(numberPhrasesOf("バージョン 1.2.3 版から 10.20.30 版へ上げる")).toEqual(["1.2.3 版", "10.20.30 版へ"]);
    expect(numberPhrasesOf("毎朝 12:30:45 時点の値")).toEqual(["毎朝 12:30:45 時点の"]);
  });
  test("a short kanji word before the number stays with it; a katakana word is never cut into", () => {
    expect(numberPhrasesOf("読む人の受信箱に、金曜 17 時に届く")).toEqual(["金曜 17 時に"]);
    expect(numberPhrasesOf("最初の設定 5 分")).toEqual(["設定 5 分"]);
    expect(numberPhrasesOf("インターネットサービスプロバイダ 12 社に頼む")).toEqual(["12 社に"]);
    expect(numberPhrasesOf("週の定例会議がはじまる前の月曜 8 時に届く")).toEqual(["月曜 8 時に"]);
  });
  test("a range, a code or a date is not split by a piece that starts in its middle", () => {
    expect(numberPhrasesOf("1 回の処理が 10-20 分かかる")).toEqual(["1 回の"]);
    expect(numberPhrasesOf("チケット ABC123 番をまとめる")).toEqual([]);
    expect(numberPhrasesOf("朝は 8 時、昼は（12 時）です")).toEqual(["8 時、", "（12 時）"]);
  });
});

describe("compare table moved from card surface to 原文 sheet", () => {
  let dom: InstalledDom;
  beforeAll(() => {
    dom = installMiniDom({ language: "ja-JP" });
  });
  afterAll(() => {
    dom.restore();
  });

  test("card surface omits option-compare table, keeps before/after, and keeps option rows compact without leaking compare fields", () => {
    const compareOnly = cardFor(question([
      { label: "月曜の朝", change: "読む人に月曜 8 時に届く", pros: "週の予定に使える", cons: "先週の話に見える", effort: "設定 5 分" },
      { label: "金曜の夕方", change: "読む人に金曜 17 時に届く", pros: "記憶が新しい", cons: "週末に埋もれやすい", effort: "設定 5 分", youDo: "送信時刻を確認", reversible: false, why: "配信後は取り消せない" },
    ]));
    expect(comparisonBlock(compareOnly, 0)).toBeNull();

    const root = document.createElement("article");
    const ui = newCardUi();
    renderCardContent(root, compareOnly, ui, { index: 1, total: 1 });
    expect(root.querySelector('[data-testid="option-compare"]')).toBeNull();
    expect(root.querySelector('[data-testid="card-compare"]')).toBeNull();
    expect(root.querySelectorAll(".choice-impact")).toHaveLength(0);

    const optsText = root.querySelector('[data-testid="layer2"]')!.textContent ?? "";
    for (const leaked of ["読む人に月曜 8 時に届く", "週の予定に使える", "先週の話に見える", "設定 5 分", "読む人に金曜 17 時に届く", "記憶が新しい"]) {
      expect(optsText).not.toContain(leaked);
    }
    // Non-tabled fields (youDo on unselected row, whyNote on selected irreversible row) stay compact & intact.
    expect(optsText).toContain("送信時刻を確認");

    // Select the irreversible second option: whyNote + youDo appear, compare fields still do not leak.
    ui.selected[0] = { q: 0, dir: "left" };
    root.replaceChildren();
    renderCardContent(root, compareOnly, ui, { index: 1, total: 1 });
    expect(root.querySelector('[data-testid="opt-why"]')?.textContent).toContain("配信後は取り消せない");
    const selectedText = root.querySelector(".opt.is-selected")!.textContent ?? "";
    expect(selectedText).not.toContain("読む人に金曜 17 時に届く");
    expect(selectedText).not.toContain("記憶が新しい");
    expect(selectedText).not.toContain("週末に埋もれやすい");
    expect(selectedText).toContain("送信時刻を確認");

    // Card with BOTH before/after AND compare fields: card shows before-after only, zero option-compare.
    const withBoth = cardFor(
      question([
        { label: "案A", change: "一覧に担当者が出る", pros: "見やすい", cons: "行が増える", effort: "10 分" },
        { label: "案B", change: "一覧は日付のまま", pros: "簡潔", cons: "開く手間", effort: "0 分" },
      ]),
      "変更前: 日付だけが出る\n変更後: 日付と担当者が出る",
    );
    const cmpSec = comparisonBlock(withBoth, 0);
    expect(cmpSec).not.toBeNull();
    expect(cmpSec!.querySelector('[data-testid="before-after"]')).not.toBeNull();
    expect(cmpSec!.querySelector('[data-testid="option-compare"]')).toBeNull();
  });

  test("renderOriginal places compare table directly above ul.or-opts, wraps in horizontal scroller, avoids duplicate detail spam, and preserves single/multi selection", () => {
    const seqCard = cardFor([
      {
        prompt: "第1問: いつ送りますか?",
        options: [
          { label: "月曜の朝", change: "月曜 8 時に届く", pros: "予定に使える", cons: "先週の話に見える", effort: "設定 5 分" },
          { label: "金曜の夕方", change: "金曜 17 時に届く", pros: "記憶が新しい", cons: "埋もれやすい", effort: "設定 5 分", youDo: "送信前確認", reversible: false, why: "送信後は戻せない" },
        ],
      },
      {
        prompt: "第2問: 通知方法",
        options: [
          { label: "メール", detail: "件名付きで届く" },
          { label: "チャット", detail: "チャンネルへ流れる" },
        ],
      },
    ]);

    seqCard.layers.decide = "Compare options";
    const ui = newCardUi();
    let chosenCount = 0;
    const controls: SourceSelection = {
      ui: () => ui,
      choose: (c, step, row, many) => {
        chosenCount++;
        if (many) {
          const opt = c.questions[step]!.choices[row === 0 ? "right" : "left"]!;
          toggleChecked(c, ui, step, opt.replyIndex!);
          return true;
        }
        ui.selected[step] = { q: step, dir: row === 0 ? "right" : "left" };
        return true;
      },
    };

    const body = document.createElement("div");
    document.body.appendChild(body);
    try {
      renderOriginal(body, seqCard, controls);

      // Step 0 has a compare table wrapped in .cmp-box.md-scroll-frame > .cmp-scroll.md-scroll right before ul.or-opts.has-compare.
      const tables = body.querySelectorAll('[data-testid="option-compare"]');
      expect(tables).toHaveLength(1);
      const box = tables[0]!.closest(".cmp-box")!;
      expect(box.classList.contains("md-scroll-frame")).toBe(true);
      expect(tables[0]!.parentElement!.classList.contains("cmp-scroll")).toBe(true);
      expect(tables[0]!.parentElement!.classList.contains("md-scroll")).toBe(true);

      const lists = body.querySelectorAll("ul.or-opts");
      expect(lists).toHaveLength(2);
      const siblings = [...box.parentElement!.children];
      expect(siblings[siblings.indexOf(box) + 1]).toBe(lists[0]!);
      expect(lists[0]!.classList.contains("has-compare")).toBe(true);
      expect(lists[1]!.classList.contains("has-compare")).toBe(false);

      // Table has all 4 compare rows; ul.or-opts for step 0 omits repeated compare fields while keeping non-tabled metadata.
      const rowKeys = [...tables[0]!.querySelectorAll(".cmp-key")].map((n) => n.textContent);
      expect(rowKeys).toEqual(["変わる", "よい点", "悪い点", "手間"]);
      const step0Items = lists[0]!.querySelectorAll("li");
      expect(step0Items[0]!.querySelector(".or-copy > span")).toBeNull();
      expect(step0Items[1]!.querySelector(".or-copy > span")?.textContent).toContain("送信前確認");
      expect(step0Items[1]!.querySelector(".or-copy > span")?.textContent).toContain("送信後は戻せない");
      expect(lists[0]!.textContent).not.toContain("変わること:");
      // Step 1 (no compare fields) keeps its verbatim detail.
      expect(lists[1]!.textContent).toContain("件名付きで届く");

      // Single-select click via orig-choice-1 works.
      const btn1 = body.querySelector<HTMLButtonElement>('[data-testid="orig-choice-1"]')!;
      expect(btn1.getAttribute("aria-pressed")).toBe("false");
      btn1.click();
      expect(chosenCount).toBe(1);
      expect(ui.selected[0]).toEqual({ q: 0, dir: "left" });

      // Multi-select mode click via orig-choice-0 works.
      toggleMultiMode(seqCard, ui, 0);
      renderOriginal(body, seqCard, controls);
      const cb0 = body.querySelector<HTMLButtonElement>('[data-testid="orig-choice-0"]')!;
      expect(cb0.getAttribute("role")).toBe("checkbox");
      expect(cb0.getAttribute("aria-checked")).toBe("false");
      cb0.click();
      expect(cb0.getAttribute("aria-checked")).toBe("true");
    } finally {
      disconnectHorizontalEdgeFades(body);
      body.remove();
    }
  });

  test("closing #origSheet immediately disconnects #origBody edge-fade observers across all close paths and supports clean re-open", () => {
    sweepDetachedEdgeFades();
    const origRO = (globalThis as Record<string, unknown>).ResizeObserver;
    const origMO = (globalThis as Record<string, unknown>).MutationObserver;
    let roCreated = 0;
    let roDisconnected = 0;
    let moCreated = 0;
    let moDisconnected = 0;
    class TrackingRO {
      private done = false;
      constructor(_cb: () => void) { roCreated++; }
      observe() {}
      unobserve() {}
      disconnect() { if (!this.done) { this.done = true; roDisconnected++; } }
    }
    class TrackingMO {
      private done = false;
      constructor(_cb: () => void) { moCreated++; }
      observe() {}
      disconnect() { if (!this.done) { this.done = true; moDisconnected++; } }
    }
    (globalThis as Record<string, unknown>).ResizeObserver = TrackingRO;
    (globalThis as Record<string, unknown>).MutationObserver = TrackingMO;

    const backdrop = document.createElement("div");
    backdrop.id = "origBackdrop";
    backdrop.hidden = true;
    const sheet = document.createElement("section");
    sheet.id = "origSheet";
    (sheet.style as unknown as { removeProperty?: (k: string) => string }).removeProperty = () => "";
    const head = document.createElement("div");
    head.className = "dr-head";
    const title = document.createElement("h2");
    title.id = "origTitle";
    const closeBtn = document.createElement("button");
    closeBtn.id = "origClose";
    head.append(title, closeBtn);
    const body = document.createElement("div");
    body.id = "origBody";
    sheet.append(head, body);
    backdrop.appendChild(sheet);
    document.body.appendChild(backdrop);

    const card = cardFor(question([
      { label: "外付けディスク", change: "写真が家の中だけに残る", pros: "月額なし", cons: "家が被災すると失う", effort: "毎月 10 分" },
      { label: "クラウド", change: "写真がインターネット上に自動で残る", pros: "触らなくてよい", cons: "月 400 円", effort: "初回 30 分" },
      { label: "両方", change: "写真が家とネットの 2 か所に残る", pros: "いちばん安全", cons: "月 400 円と置き場所", effort: "初回 1 時間" },
    ]));
    card.layers.decide = "Compare options";

    try {
      initOriginalSheet();

      // Path 1: #origClose click
      openOriginal(card);
      expect(backdrop.hidden).toBe(false);
      expect(originalTarget()).not.toBeNull();
      expect(body.querySelectorAll('[data-testid="option-compare"]')).toHaveLength(1);
      expect(roCreated).toBe(1);
      expect(roDisconnected).toBe(0);
      expect(moCreated).toBe(1);
      expect(moDisconnected).toBe(0);

      closeBtn.dispatchEvent(new MiniEvent("pointerdown", { bubbles: true }) as unknown as Event);
      closeBtn.click();
      expect(backdrop.hidden).toBe(true);
      expect(originalTarget()).toBeNull();
      expect(body.childNodes).toHaveLength(0);
      expect(roDisconnected).toBe(1);
      expect(moDisconnected).toBe(1);

      // Path 2: closeOriginal() (Escape / live refresh / single-select)
      openOriginal(card);
      expect(body.querySelectorAll('[data-testid="option-compare"]')).toHaveLength(1);
      expect(roCreated).toBe(2);
      expect(moCreated).toBe(2);
      closeOriginal();
      expect(backdrop.hidden).toBe(true);
      expect(body.childNodes).toHaveLength(0);
      expect(roDisconnected).toBe(2);
      expect(moDisconnected).toBe(2);

      // Path 3: direct hideSheet(origBackdrop) fallback (e.g. any external dismiss)
      openOriginal(card);
      expect(roCreated).toBe(3);
      expect(moCreated).toBe(3);
      hideSheet(backdrop);
      expect(backdrop.hidden).toBe(true);
      expect(body.childNodes).toHaveLength(0);
      expect(roDisconnected).toBe(3);
      expect(moDisconnected).toBe(3);

      // Path 4: clean re-open after multiple closes
      openOriginal(card);
      expect(backdrop.hidden).toBe(false);
      expect(body.querySelectorAll('[data-testid="option-compare"]')).toHaveLength(1);
      expect(roCreated).toBe(4);
      closeBtn.dispatchEvent(new MiniEvent("pointerdown", { bubbles: true }) as unknown as Event);
      closeBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }) as unknown as Event);
      expect(roDisconnected).toBe(4);
      expect(moDisconnected).toBe(4);
    } finally {
      backdrop.remove();
      sweepDetachedEdgeFades();
      if (origRO === undefined) delete (globalThis as Record<string, unknown>).ResizeObserver;
      else (globalThis as Record<string, unknown>).ResizeObserver = origRO;
      if (origMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
      else (globalThis as Record<string, unknown>).MutationObserver = origMO;
    }
  });

  test("Item #501: parsePlainOption keeps fullwidth ／ inside prose & nested parens, normalizes tabs, ignores blank labels, and renders 4-question 原文 tables faithfully", () => {
    // Q2: fullwidth ／ inside parentheses must stay intact inside change and never leak into effect.
    const q2Opt1 = parsePlainOption(
      "変わること: 連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時） ／ よい点: 起動回数を大きく減らせる ／ 悪い点: 最後のスワイプから最大 15 秒待つ ／ 手間: 初回設定のみ",
    );
    expect(q2Opt1).toEqual({
      reversible: "unknown",
      change: "連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時）",
      pros: "起動回数を大きく減らせる",
      cons: "最後のスワイプから最大 15 秒待つ",
      effort: "初回設定のみ",
    });

    // Q4: deeply nested parentheses with multiple fullwidth ／ stay intact.
    const q4Opt1 = parsePlainOption(
      "変わること: 長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める ／ よい点: 削減効果が一番大きくすぐ効く ／ 悪い点: 他施策は後回しになる ／ 手間: なし（承認後に自動着手）",
    );
    expect(q4Opt1).toEqual({
      reversible: "unknown",
      change: "長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める",
      pros: "削減効果が一番大きくすぐ効く",
      cons: "他施策は後回しになる",
      effort: "なし（承認後に自動着手）",
    });

    // Bare fullwidth ／ not followed by a known label, `変わる:` alias, blank field, raw tab, ASCII / before Bot/戻せる.
    expect(
      parsePlainOption("変わる:\t承認／却下を即処理 ／ よい点: 高速／低コスト ／ 悪い点:  ／ 手間: なし / Bot: 自動実行 / あなた: なし / 戻せる"),
    ).toEqual({
      reversible: "yes",
      change: "承認／却下を即処理",
      pros: "高速／低コスト",
      effort: "なし",
      botDoes: "自動実行",
      youDo: "なし",
    });

    // Label-like text inside closed parentheses never splits, while unmatched opener does not block real splits.
    expect(
      parsePlainOption("変わること: 例（手間: なし／よい点: 速い）をそのまま表示 ／ 手間: 5 分"),
    ).toEqual({
      reversible: "unknown",
      change: "例（手間: なし／よい点: 速い）をそのまま表示",
      effort: "5 分",
    });
    expect(parsePlainOption("変わること: 未閉じ（注 ／ よい点: 安全")).toEqual({
      reversible: "unknown",
      change: "未閉じ（注",
      pros: "安全",
    });
    expect(parsePlainOption("変わること: 設定／戻せるようにする ／ よい点: 安心")).toEqual({
      reversible: "unknown",
      change: "設定／戻せるようにする",
      pros: "安心",
    });

    // L3 F-01: unclosed bracket on line 1 must never pair across newline or suppress 戻せない hold markers on line 2.
    expect(
      parsePlainOption("変わること: 本番DB移行（仮\nよい点: 高速） ／ 悪い点: ダウンタイムあり ／ 戻せない（旧テーブルを削除するため）"),
    ).toEqual({
      reversible: "no",
      change: "本番DB移行（仮",
      pros: "高速）",
      cons: "ダウンタイムあり",
      why: "旧テーブルを削除するため",
    });
    expect(parsePlainOption("変わること: A案 (暫定\n1) よい点: 速い ／ 悪い点: 遅い")).toEqual({
      reversible: "unknown",
      change: "A案 (暫定",
      effect: "1) よい点: 速い",
      cons: "遅い",
    });

    // L3 F-03: ideographic space \u3000 around ／ and / + 【】 / [] / ［］ balanced brackets.
    expect(parsePlainOption("変わること: 設定更新／\u3000よい点: 高速 ／\u3000手間: なし")).toEqual({
      reversible: "unknown",
      change: "設定更新",
      pros: "高速",
      effort: "なし",
    });
    expect(parsePlainOption("変わること: 設定【手間: なし／よい点: 速い】を反映 ／ 手間: 5 分")).toEqual({
      reversible: "unknown",
      change: "設定【手間: なし／よい点: 速い】を反映",
      effort: "5 分",
    });
    expect(parsePlainOption("Change: update [change: A / pros: B] / Effort: 5 min")).toEqual({
      reversible: "unknown",
      change: "update [change: A / pros: B]",
      effort: "5 min",
    });
    expect(parsePlainOption("変わること: 表記［よい点: A／悪い点: B］を維持 ／ よい点: 正確")).toEqual({
      reversible: "unknown",
      change: "表記［よい点: A／悪い点: B］を維持",
      pros: "正確",
    });

    // Full 4-question Item #489 sequence card rendered in 原文: zero truncated cells, zero leaked 起きる: fragments,
    // and saved per-question comment + attachments show cleanly below ul.or-opts.
    const seq4 = cardFor([
      {
        prompt: "「問題なし・完了にする」（ひとこと無し）のとき、AI を起こさず 0 トークンで閉じてよいですか?",
        recommended: 0,
        options: [
          { label: "0 トークンで閉じる", detail: "変わること: ひとこと無しの完了承認は AI を起こさずそのまま完了にする ／ よい点: 1 件あたり数万トークン節約できる ／ 悪い点: AI の完了あいさつが出なくなる ／ 手間: なし（承認後に設計へ反映）" },
          { label: "今まで通り AI を起こす", detail: "変わること: 完了承認でも AI が起動して返事をする ／ よい点: 完了ログがチャットに残る ／ 悪い点: 毎回トークンを消費する ／ 手間: なし" },
        ],
      },
      {
        prompt: "連続スワイプのまとめ配送（コメントや分からんは常に即時）、どう待ちますか?",
        recommended: 0,
        options: [
          { label: "15 秒の無操作でまとめて送る", detail: "変わること: 連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時） ／ よい点: 起動回数を大きく減らせる ／ 悪い点: 最後のスワイプから最大 15 秒待つ ／ 手間: 初回設定のみ" },
          { label: "5 秒だけ待ってまとめて送る", detail: "変わること: 5 秒以内の連続スワイプだけまとめる ／ よい点: 反応が速い ／ 悪い点: 読む時間が長いとまとまらない ／ 手間: なし" },
          { label: "まとめず毎回すぐ送る", detail: "変わること: 今まで通り 1 件ずつ即座に送る ／ よい点: 待ち時間ゼロ ／ 悪い点: 連続承認のたびに AI が起きる ／ 手間: なし" },
        ],
      },
      {
        prompt: "比較表を「原文」へ移した今のカード面、さらに短い lite 表示を作りますか?",
        recommended: 0,
        options: [
          { label: "今は作らず現行のままでいく", detail: "変わること: 現行のカード面のまま運用する ／ よい点: 実装・保守コストが増えない ／ 悪い点: 情報量が多いカードでは少し縦に長い ／ 手間: なし" },
          { label: "設定で切替できる lite 表示を作る", detail: "変わること: タイトルと選択肢だけの短い表示を選べるようにする ／ よい点: 流し読みが速くなる ／ 悪い点: 切替 UI とテストが増える ／ 手間: なし" },
          { label: "自動で短い表示に切り替える", detail: "変わること: 設問数が多いカードだけ自動で lite 表示にする ／ よい点: 設定不要で画面がすっきりする ／ 悪い点: カードごとに見た目が変わる ／ 手間: なし" },
        ],
      },
      {
        prompt: "一番効く「長寿チャット切替運用」と「手順書短縮・返却最小化」からすぐ着手してよいですか?",
        recommended: 0,
        options: [
          { label: "この 2 つから着手する", detail: "変わること: 長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める ／ よい点: 削減効果が一番大きくすぐ効く ／ 悪い点: 他施策は後回しになる ／ 手間: なし（承認後に自動着手）" },
          { label: "まず計測レポートだけ先に確認する", detail: "変わること: 実装前にトークン消費の内訳レポートだけ先に出す ／ よい点: 数値を見てから優先順位を決められる ／ 悪い点: 着手が 1 ターン遅れる ／ 手間: なし" },
        ],
      },
    ]);
    const ui = newCardUi();
    seq4.layers.decide = "Compare 4 questions";
    const attId = "a".repeat(32);
    ui.picks[2] = { q: 2, comment: "画面スクショを見て調整したい", attachmentIds: [attId] };
    ui.answerAttachments = [];
    ui.answerAttachments[2] = [
      { id: attId, name: "q3-note.png", mime: "image/png", kind: "image", size: 2048, url: `/api/comment/attachment/${attId}` },
    ];
    const body = document.createElement("div");
    document.body.appendChild(body);
    try {
      renderOriginal(body, seq4, { ui: () => ui, choose: () => true });
      const tables = [...body.querySelectorAll('[data-testid="option-compare"]')];
      expect(tables).toHaveLength(4);
      expect(tables[1]!.textContent).toContain("連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時）");
      expect(tables[3]!.textContent).toContain("長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める");
      const lists = [...body.querySelectorAll("ul.or-opts")];
      expect(lists).toHaveLength(4);
      for (const ul of lists) {
        expect(ul.textContent).not.toContain("起きる:");
      }
      const savedBox = body.querySelector('[data-testid="orig-comment-answer-2"]');
      expect(savedBox).not.toBeNull();
      expect(savedBox!.textContent).toContain("画面スクショを見て調整したい");
      expect((savedBox!.querySelector('[data-testid="orig-comment-attachments-2"] img') as HTMLImageElement | null)?.src).toBe(
        `/api/comment/attachment/${attId}`,
      );
    } finally {
      disconnectHorizontalEdgeFades(body);
      body.remove();
    }
  });
});
