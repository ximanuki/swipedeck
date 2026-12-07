import { describe, expect, test } from "bun:test";
import {
  buildQuestionCard,
  decideKind,
  decideRisk,
  findPendingAsk,
  parseLayers,
  parsePlainOption,
  parseTerms,
  plainForOption,
  type RawAskEvent,
} from "../../src/server/ask";
import { formatAnswerMessage, mapItemToCard, type RawEvent, type RawItem } from "../../src/server/orca-adapter";
import { RELEASE_93_V2 } from "../../src/server/sandbox-deck";
import ops14 from "../../src/server/demo-asks/ops-14.json";
import release93 from "../../src/server/demo-asks/release-93.json";
import design103 from "../../src/server/demo-asks/design-103.json";
import editorial100 from "../../src/server/demo-asks/editorial-100.json";
import editorial100seq from "../../src/server/demo-asks/editorial-100-seq.json";

const none = () => null;
type Real = { botName: string; item: RawItem; events: RawEvent[] };
const card = (r: unknown) => {
  const x = r as Real;
  return mapItemToCard(x.botName, x.item, x.events, none);
};

describe("findPendingAsk", () => {
  const ask = { questions: [{ prompt: "p", options: [{ label: "a" }, { label: "b" }] }] };
  test("the newest unanswered ask is pending", () => {
    const evs: RawAskEvent[] = [{ id: "e1", data: { ask } }, { id: "e2", data: { text: "x" } }];
    expect(findPendingAsk(evs)?.eventId).toBe("e1");
  });
  test("an answer comment (data.answers) closes it", () => {
    const evs: RawAskEvent[] = [{ id: "e1", data: { ask } }, { id: "e2", data: { text: "p → a", answers: "e1" } }];
    expect(findPendingAsk(evs)).toBeNull();
  });
  test("an older answered ask does not hide a newer pending one", () => {
    const evs: RawAskEvent[] = [
      { id: "e1", data: { ask } },
      { id: "e2", data: { answers: "e1" } },
      { id: "e3", data: { ask } },
    ];
    expect(findPendingAsk(evs)?.eventId).toBe("e3");
  });
  test("ignores asks with no questions and missing ids", () => {
    expect(findPendingAsk([{ data: { ask } }, { id: "e9", data: { ask: { questions: [] } } }])).toBeNull();
    expect(findPendingAsk(undefined)).toBeNull();
  });
});

describe("layer 1 and 2 parsing", () => {
  test("parseLayers reads the bot's plain lines, keeps the original", () => {
    const l = parseLayers("決めること: 今出すか\n止まっているもの：公開できない\n- **安心材料**: コードは悪くない\n用語: npm＝置き場 ／ OIDC=鍵なし公開\n本文", "fallback");
    expect(l).toMatchObject({ plain: true, decide: "今出すか", stopped: "公開できない", reassurance: "コードは悪くない" });
    expect(l.terms).toEqual([{ word: "npm", note: "置き場" }, { word: "OIDC", note: "鍵なし公開" }]);
    expect(l.original).toContain("本文");
  });
  test("without 決めること the prompt is the headline and plain is false", () => {
    const l = parseLayers("長い報告", "どうしますか?");
    expect(l).toMatchObject({ plain: false, decide: "どうしますか?", terms: [] });
  });
  test("parseTerms skips malformed pieces and caps the list", () => {
    expect(parseTerms("壊れた ／ A＝B ／ ＝のみ")).toEqual([{ word: "A", note: "B" }]);
    expect(parseTerms(Array.from({ length: 20 }, (_, i) => `t${i}=n`).join(";"))).toHaveLength(12);
  });
  test("parsePlainOption splits effect / Bot / あなた / 戻せない（理由）", () => {
    expect(parsePlainOption("Bot: 回し直して公開 ／ あなた: Mac で npm login ／ 戻せない（版番号は再利用できない）")).toEqual({
      reversible: "no",
      botDoes: "回し直して公開",
      youDo: "Mac で npm login",
      why: "版番号は再利用できない",
    });
    expect(parsePlainOption("起きること: 今日は出ない\nあなた: 何もしない\n戻せる")).toEqual({ reversible: "yes", effect: "今日は出ない", youDo: "何もしない" });
    expect(parsePlainOption("専任の ReleaseBot で直接起動する")).toEqual({ reversible: "unknown", effect: "専任の ReleaseBot で直接起動する" });
    expect(parsePlainOption(undefined)).toEqual({ reversible: "unknown" });
  });
  test("plainForOption clears stale why when structured reversible overrides an irreversible detail", () => {
    const overriddenYes = plainForOption({ label: "やり直す", detail: "戻せない（旧理由）", reversible: true });
    expect(overriddenYes).toEqual({ reversible: "yes" });
    expect(overriddenYes.why).toBeUndefined();
    const overriddenUnknown = plainForOption({ label: "保留", detail: "戻せない（旧理由）", reversible: "unknown" });
    expect(overriddenUnknown).toEqual({ reversible: "unknown" });
    expect(overriddenUnknown.why).toBeUndefined();
    const keptNo = plainForOption({ label: "公開", detail: "戻せない（旧理由）", reversible: false });
    expect(keptNo).toEqual({ reversible: "no", why: "旧理由" });
  });
});

describe("choices", () => {
  test("recommended right, then left, up, down: 4 options fill all 4 edges, no tap rows", () => {
    const q = buildQuestionCard({ prompt: "p", options: ["a", "b", "c", "d"].map((label) => ({ label })), recommended: 2 }, 0);
    expect([q.choices.right?.label, q.choices.left?.label, q.choices.up?.label, q.choices.down?.label]).toEqual(["c", "a", "b", "d"]);
    expect(q.choices.right?.recommended).toBe(true);
    expect(q.choices.down).toMatchObject({ kind: "reply", replyIndex: 3, recommended: false });
    expect(q.more).toEqual([]);
  });
  test("5+ options: the 5th onwards become tap rows (more[0] is option 5)", () => {
    const q = buildQuestionCard({ prompt: "p", options: ["a", "b", "c", "d", "e", "f"].map((label) => ({ label })) }, 0);
    expect([q.choices.right?.label, q.choices.left?.label, q.choices.up?.label, q.choices.down?.label]).toEqual(["a", "b", "c", "d"]);
    expect(q.more.map((m) => [m.label, m.replyIndex])).toEqual([["e", 4], ["f", 5]]);
  });
  test("<= 3 options leave down empty (a rubber-band wall), never a placeholder choice", () => {
    for (const n of [0, 1, 2, 3]) {
      const q = buildQuestionCard({ prompt: "p", options: ["a", "b", "c"].slice(0, n).map((label) => ({ label })) }, 0);
      expect(q.choices.down).toBeNull();
      expect(q.more).toEqual([]);
    }
  });
  test("an out-of-range recommended index falls back to the first option", () => {
    const q = buildQuestionCard({ prompt: "p", options: [{ label: "a" }, { label: "b" }], recommended: 9 }, 0);
    expect(q.choices.right?.label).toBe("a");
  });
});

describe("demo asks", () => {
  test("OpsBot #14: 3 options -> multi, recommended ReleaseBot on the right", () => {
    const c = card(ops14);
    expect(c.kind).toBe("multi");
    expect(c.eventId).toBe("e65");
    expect(c.choices.right?.label).toBe("ReleaseBot 側で受ける");
    expect(c.choices.right?.plain?.effect).toContain("ReleaseBot");
    expect(c.layers.plain).toBe(false);
  });
  test("ReleaseBot #93 as received: suspected risk (公開) but not red without a reason", () => {
    const c = card(release93);
    expect(c.kind).toBe("multi");
    expect(c.risk).toEqual({ irreversible: false, suspected: true });
    expect(c.layers.decide).toContain("v0.2.0 の公開");
    expect(c.layers.original).toContain("ENEEDAUTH");
  });
  test("ReleaseBot #93 written per docs/ASKING.md: plain layers, youDo, red with the reason", () => {
    const c = card(RELEASE_93_V2);
    expect(c.layers).toMatchObject({ plain: true, stopped: "npm にログインしていないので、誰も公開できない" });
    expect(c.layers.terms.map((t) => t.word)).toEqual(["npm", "ENEEDAUTH", "OIDC"]);
    expect(c.choices.right?.plain).toMatchObject({ youDo: "Mac で npm login（2 段階認証）", reversible: "no" });
    expect(c.choices.up?.plain?.youDo).toBe("何もしない");
    expect(c.choices.down?.label).toBe("ログイン不要の自動公開にする");
    expect(c.questions[0]!.more).toEqual([]);
    expect(c.risk).toMatchObject({ irreversible: true, why: "npm は一度使った版番号を二度と使えない" });
  });
  test("EditorialBot #100: 2 short options -> confirm; the long report stays in layer 3", () => {
    const c = card(editorial100);
    expect(c.kind).toBe("confirm");
    expect(c.layers.original.length).toBeGreaterThan(2500);
  });
  test("DesignBot #103 and EditorialBot #100 (4 questions) -> sequence, every question mapped", () => {
    const p = card(design103);
    expect(p.kind).toBe("sequence");
    expect(p.questions).toHaveLength(2);
    const x = card(editorial100seq);
    expect(x.kind).toBe("sequence");
    expect(x.questions).toHaveLength(4);
    for (const q of x.questions) expect(q.choices.right && q.choices.left && q.choices.down === null).toBeTruthy();
  });
  test("a bot moved the item to in-progress (no data.answers): no pending ask", () => {
    const r = structuredClone(ops14) as unknown as Real;
    r.item.status = "in_progress";
    const c = mapItemToCard(r.botName, r.item, r.events, none);
    expect(c.questions).toEqual([]);
    expect(c.eventId).toBeUndefined();
  });
  test("an item whose ask was already answered falls back to an open card", () => {
    const r = structuredClone(ops14) as unknown as Real;
    r.events.push({ id: "e66", data: { answers: "e65" } } as RawEvent);
    const c = mapItemToCard(r.botName, r.item, r.events, none);
    expect(c.kind).toBe("open");
    expect(c.questions).toEqual([]);
    expect(c.eventId).toBeUndefined();
    expect([c.choices.right?.label, c.choices.left?.label, c.choices.up, c.choices.down?.label]).toEqual(["調べて進めて", "止めて", null, undefined]);
    expect(c.choices.down).toBeNull();
  });
});

describe("kind and risk rules", () => {
  const q = (labels: string[]) => buildQuestionCard({ prompt: "p", options: labels.map((label) => ({ label })) }, 0);
  test("decideKind", () => {
    expect(decideKind([q(["a", "b"]), q(["a", "b"])], false)).toBe("sequence");
    expect(decideKind([q(["a", "b", "c"])], false)).toBe("multi");
    expect(decideKind([q(["a", "b", "c", "d"])], false)).toBe("multi");
    expect(decideKind([q(["a", "b", "c", "d", "e"])], false)).toBe("multi");
    expect(decideKind([q(["a", "b"])], true)).toBe("ab-media");
    expect(decideKind([q(["十二文字以上ある長い選択肢のA", "十二文字以上ある長い選択肢のB"])], false)).toBe("ab-text");
    expect(decideKind([q(["はい", "いいえ"])], false)).toBe("confirm");
    expect(decideKind([q([])], true)).toBe("review");
    expect(decideKind([q([])], false)).toBe("open");
  });
  test("decideRisk: a reason makes it red; words alone only flag it", () => {
    expect(decideRisk([q(["本番に出す", "待つ"])])).toEqual({ irreversible: false, suspected: true });
    expect(decideRisk([q(["色を変える", "待つ"])])).toEqual({ irreversible: false, suspected: false });
  });
  test("decideRisk: an irreversible 4th option (down) makes the card red", () => {
    const four = buildQuestionCard({
      prompt: "p",
      options: [{ label: "a" }, { label: "b" }, { label: "c" }, { label: "全部消す", detail: "戻せない（消したデータは復元できない）" }],
    }, 0);
    expect(four.choices.down?.plain).toMatchObject({ reversible: "no", why: "消したデータは復元できない" });
    expect(decideRisk([four])).toMatchObject({ irreversible: true, why: "消したデータは復元できない" });
    const five = buildQuestionCard({ prompt: "p", options: [{ label: "a" }, { label: "b" }, { label: "c" }, { label: "d" }, { label: "全部消す", detail: "戻せない（消したデータは復元できない）" }] }, 0);
    expect(five.more[0]?.label).toBe("全部消す");
    expect(decideRisk([five])).toMatchObject({ irreversible: true });
  });
});

describe("answer message", () => {
  test("sequence answers: one '問い → 答え' line per question, then the machine line", () => {
    const c = card(design103);
    const m = formatAnswerMessage(c, [
      { q: 0, choice: c.questions[0]!.choices.right! },
      { q: 1, choice: c.questions[1]!.choices.left! },
    ], "tap");
    const lines = m.body.trim().split("\n");
    expect(lines[0]).toBe(`${c.questions[0]!.prompt} → ${c.questions[0]!.choices.right!.label}`);
    expect(lines[1]).toBe(`${c.questions[1]!.prompt} → ${c.questions[1]!.choices.left!.label}`);
    expect(m.body).toContain("行をタップ");
    const line = JSON.parse(lines.at(-1)!.replace(/^swipedeck: /, ""));
    expect(line).toMatchObject({ v: 1, item: 103, ask: "e1597", via: "tap", note: null });
    expect(line.answers.map((a: { q: number }) => a.q)).toEqual([0, 1]);
  });
});
