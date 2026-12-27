// Question gate: rules, per-entrance handling, once-only bounces, the escape hatch and the switch.
// Every question text in this file is made up for the tests.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler } from "../../src/mcp/protocol";
import { createApp } from "../../src/server/index";
import { OrcaAdapter, type RawEvent, type Runner } from "../../src/server/orca-adapter";
import { GATE_FLOW_TTL_MS, GATE_REASK_TIMEOUT_MS, QuestionGate } from "../../src/server/question-gate";
import { evaluateQuestionGate, type GateInput, type GateRule } from "../../src/shared/question-gate";

function input(prompt: string, options: Array<string | { label: string; explanation: string }>, over: Partial<GateInput> = {}): GateInput {
  return {
    title: "Sample item",
    context: "",
    questions: [{ prompt, options: options.map((o) => (typeof o === "string" ? { label: o } : o)) }],
    hasMedia: false,
    links: [],
    ...over,
  };
}
const rules = (i: GateInput): GateRule[] => evaluateQuestionGate(i).map((f) => f.rule);
const detailed = [
  { label: "A", explanation: "Ships tonight; no extra work for you." },
  { label: "B", explanation: "Ships Friday; you review once more." },
];

const tmp: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "swipedeck-gate-"));
  tmp.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("rule A: a choice about looks with nothing to look at", () => {
  const blocked: Array<[string, GateInput]> = [
    ["colour scheme", input("トップページの配色はどれにしますか?", detailed)],
    ["look", input("設定画面の見た目はどちらが好みですか?", detailed)],
    ["two weaker words", input("アイコンとロゴはどの案で進めますか?", detailed)],
    ["options named after looks", input("どこまで入れますか?", [{ label: "ビジュアルを全部刷新", explanation: "2 日" }, { label: "レイアウトだけ直す", explanation: "半日" }])],
    ["English", input("Which layout should the dashboard use?", detailed)],
    ["a code-review link is not something to look at", input("どのレイアウトにしますか?", detailed, { links: ["https://github.com/example/example/pull/1"] })],
    ["talking about attachments as a feature is not an attachment", input("入力欄の見た目はどれにしますか?", detailed, { context: "今の画像添付と同じ仕組みで送れます" })],
  ];
  for (const [name, i] of blocked) test(`stops: ${name}`, () => expect(rules(i)).toContain("visual_without_media"));

  const passes: Array<[string, GateInput]> = [
    ["an attachment came with it", input("トップページの配色はどれにしますか?", detailed, { hasMedia: true })],
    ["a preview link", input("トップページの配色はどれにしますか?", detailed, { links: ["https://preview.example.test/top"] })],
    ["a preview URL in the text", input("トップページの配色はどれにしますか?", detailed, { context: "https://preview.example.test/a で見られます" })],
    ["a file name in the text", input("どのレイアウトにしますか?", detailed, { context: "compare.png に 2 案あります" })],
    ["a markdown image", input("どのレイアウトにしますか?", detailed, { context: "![two layouts](x)" })],
    ["words pointing at a picture", input("どのレイアウトにしますか?", detailed, { context: "比較画像を添付しました" })],
    ["English pointing at a picture", input("Which layout should we use?", detailed, { context: "See the screenshot." })],
    ["one weak word only", input("ログ画面の保存期間はどれにしますか?", detailed)],
    ["screen sharing is not a screen design", input("画面共有の時間はどちらにしますか?", detailed)],
    ["an engineering choice", input("キャッシュの方式はどれにしますか?", detailed)],
    ["sign-off on finished work", input("配色の修正が終わりました。この内容で完了にしてよいですか?", ["完了にする", "もう少し直す"])],
    ["no picking involved", input("レイアウトの修正を反映しました。", [])],
    ["which screen's bug first", input("どの画面のバグから直しますか?", [{ label: "ログイン画面のクラッシュ修正", explanation: "30分" }, { label: "設定画面の保存失敗の修正", explanation: "1時間" }])],
    ["the same weak word twice is one signal", input("どのボタンを先に作業しますか?", [{ label: "保存ボタン", explanation: "30分" }, { label: "削除ボタン", explanation: "1時間" }])],
  ];
  for (const [name, i] of passes) test(`lets through: ${name}`, () => expect(rules(i)).not.toContain("visual_without_media"));
});

describe("rule B: options with no word about what choosing them does", () => {
  const blocked: Array<[string, GateInput]> = [
    ["bare names", input("保存先はどれにしますか?", ["Postgres", "SQLite"])],
    ["bare Japanese names", input("公開日はいつにしますか?", ["今週", "来週", "来月"])],
    ["ordinary prose in the context is not an explanation", input("保存先はどれにしますか?", ["Postgres", "SQLite"], { context: "準備ができたので進められます。" })],
  ];
  for (const [name, i] of blocked) test(`stops: ${name}`, () => expect(rules(i)).toContain("options_without_outcomes"));

  const passes: Array<[string, GateInput]> = [
    ["a detail on the options", input("保存先はどれにしますか?", detailed)],
    ["a detail on one option", input("保存先はどれにしますか?", ["Postgres", { label: "SQLite", explanation: "セットアップ不要" }])],
    ["labels that explain themselves", input("どう進めますか?", ["今夜公開する（戻すのに 10 分）", "来週まで待つ（急ぎの作業なし）"])],
    ["sentence-length labels", input("How should we ship?", ["Ship it tonight and watch the error rate for an hour", "Hold it until the review on Friday is over"])],
    ["explained in the body, option by option", input("どちらにしますか?", ["案A", "案B"], { context: "案A は今夜公開して、翌朝に数字を見ます\n案B は来週まで待って、まとめて出します" })],
    ["pros and cons written around the question", input("保存先はどれにしますか?", ["Postgres", "SQLite"], { context: "メリットは運用の軽さ、デメリットは移行の手間です" })],
    ["yes / no", input("進めてよいですか?", ["はい", "いいえ"])],
    ["OK / wait", input("Deploy now?", ["OK", "Wait"])],
    ["go / wait on a yes-or-no question", input("公開してよいですか?", ["公開する", "待つ"])],
    ["start / skip", input("開始しますか?", ["開始する", "スキップ"])],
    ["sign-off", input("この内容で完了にしてよいですか?", ["完了にする", "あとで見る"])],
    ["a single option", input("確認してください", ["見ました"])],
    ["go-ahead with a rethink option", input("この方針で進めてよいですか?", ["この方針で進める", "方針を見直す"])],
    ["please check", input("作業を終えました。確認お願いします", ["確認した", "直してほしい"])],
    ["labels that state the effect", input("画像の圧縮方式はどれにしますか?", ["WebPに変換して容量を約30%削減", "AVIFに変換して容量を約50%削減"], { hasMedia: true })],
    ["a two-character note", input("何を足しますか?", ["lucide を追加（軽い）", "自作"])],
    ["no options", input("ひとことください", [])],
  ];
  for (const [name, i] of passes) test(`lets through: ${name}`, () => expect(rules(i)).not.toContain("options_without_outcomes"));
});

describe("rule text matching", () => {
  test("stays fast on a long run of image-embed openers", () => {
    const started = performance.now();
    evaluateQuestionGate(input("トップページの配色はどれにしますか?", detailed, { context: "![".repeat(64_000) }));
    expect(performance.now() - started).toBeLessThan(1_500);
  });
});

describe("findings", () => {
  test("name the question that tripped the rule", () => {
    const found = evaluateQuestionGate({
      ...input("保存先はどれにしますか?", detailed),
      questions: [
        { prompt: "保存先はどれにしますか?", options: detailed },
        { prompt: "トップページの配色はどれにしますか?", options: [{ label: "青" }, { label: "緑" }] },
      ],
    });
    expect(found).toEqual([
      { rule: "visual_without_media", questions: [1] },
      { rule: "options_without_outcomes", questions: [1] },
    ]);
  });
  test("a card without questions is never held", () => {
    expect(evaluateQuestionGate({ ...input("x", []), questions: [] })).toEqual([]);
  });
});

describe("QuestionGate state", () => {
  const bad = () => input("保存先はどれにしますか?", ["Postgres", "SQLite"]);
  const good = () => input("保存先はどれにしますか?", detailed);
  function make(path: string | null = null) {
    const clock = { t: 1_000_000 };
    return { clock, gate: new QuestionGate({ path, defaultEnabled: true, now: () => clock.t }) };
  }
  const ask = (id: string, i = bad, askedAt: number | undefined = 1_000_001) => ({ bot: "DemoBot", item: 7, ask: id, askedAt, input: i });

  test("bounces once, stays hidden for the same question, never bounces it again", () => {
    const { gate } = make();
    expect(gate.checkOrca(ask("e1")).action).toBe("bounce");
    gate.markSend("e1", true);
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "hide" });
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "hide" });
    expect(gate.stats().bounced).toBe(1);
  });

  test("the next question of the same item that still trips is shown with a notice", () => {
    const { gate } = make();
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", true);
    expect(gate.checkOrca(ask("e2"))).toEqual({ action: "show", notice: ["options_without_outcomes"] });
    expect(gate.checkOrca(ask("e3"))).toEqual({ action: "show", notice: ["options_without_outcomes"] });
    expect(gate.stats()).toEqual({ bounced: 1, shownWithNotice: 2, byRule: { visual_without_media: 0, options_without_outcomes: 1, unreachable_url: 0, markdown_attachment: 0 } });
  });

  test("a fixed question is shown clean and closes the flow", () => {
    const { gate } = make();
    gate.checkOrca(ask("e1"));
    expect(gate.checkOrca(ask("e2", good))).toEqual({ action: "show" });
    expect(gate.checkOrca(ask("e3")).action).toBe("bounce");
  });

  test("another item has its own flow", () => {
    const { gate } = make();
    gate.checkOrca(ask("e1"));
    expect(gate.checkOrca({ ...ask("e2"), item: 8 }).action).toBe("bounce");
  });

  test("a failed hand-off brings the question back with a notice", () => {
    const { gate } = make();
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", false);
    expect(gate.releasedCount()).toBe(1);
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "show", notice: ["options_without_outcomes"] });
    expect(gate.releasedCount()).toBe(0);
  });

  test("no re-ask within the timeout brings the question back with a notice", () => {
    const { gate, clock } = make();
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", true);
    clock.t += GATE_REASK_TIMEOUT_MS - 1;
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "hide" });
    clock.t += 1;
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "show", notice: ["options_without_outcomes"] });
  });

  test("questions from before the gate, and questions without a timestamp, are left alone", () => {
    const { gate } = make();
    expect(gate.checkOrca(ask("old", bad, 999_999))).toEqual({ action: "show" });
    expect(gate.checkOrca({ ...ask("undated"), askedAt: undefined })).toEqual({ action: "show" });
    expect(gate.stats().bounced).toBe(0);
  });

  test("a question that passed stays shown even if its text would trip later", () => {
    const { gate } = make();
    gate.checkOrca(ask("e1", good));
    expect(gate.checkOrca(ask("e1", bad))).toEqual({ action: "show" });
  });

  test("off shows everything, including what was hidden; on again only looks at newer questions", () => {
    const { gate, clock } = make();
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", true);
    gate.setEnabled(false);
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "show" });
    expect(gate.checkOrca(ask("e9"))).toEqual({ action: "show" });
    clock.t += 5_000;
    gate.setEnabled(true);
    expect(gate.checkOrca(ask("e9"))).toEqual({ action: "show" });
    expect(gate.checkOrca({ ...ask("e10", bad, clock.t + 1), item: 9 }).action).toBe("bounce");
  });

  test("inbox: first is refused, later incomplete ones are shown with a notice until a complete one closes the flow", () => {
    const { gate } = make();
    const q = { agent: "demo-agent", session: "s1", input: bad() };
    expect(gate.checkInbox(q).action).toBe("reject");
    expect(gate.checkInbox(q)).toEqual({ action: "show", notice: ["options_without_outcomes"] });
    expect(gate.checkInbox(q)).toEqual({ action: "show", notice: ["options_without_outcomes"] });
    expect(gate.checkInbox({ ...q, input: good() })).toEqual({ action: "show" });
    expect(gate.checkInbox(q).action).toBe("reject");
    expect(gate.checkInbox({ ...q, session: "s2" }).action).toBe("reject");
  });

  test("a question held before the gate was switched off is not hidden again when it comes back on", () => {
    const { gate } = make();
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", true);
    gate.setEnabled(false);
    gate.setEnabled(true);
    expect(gate.holds("e1")).toBe(false);
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "show", notice: ["options_without_outcomes"] });
  });

  test("when the bounce cannot be written down it is not sent", () => {
    const dir = tempDir();
    const path = join(dir, "state", "question-gate.json");
    const { gate } = make(path);
    rmSync(join(dir, "state"), { recursive: true, force: true });
    writeFileSync(join(dir, "state"), "a file where the directory should be");
    expect(gate.checkOrca(ask("e1"))).toEqual({ action: "show", notice: ["options_without_outcomes"] });
    expect(gate.stats().bounced).toBe(0);
  });

  test("inbox: an old bounce no longer counts as the first try", () => {
    const { gate, clock } = make();
    const q = { agent: "demo-agent", input: bad() };
    expect(gate.checkInbox(q).action).toBe("reject");
    clock.t += GATE_FLOW_TTL_MS + 1;
    expect(gate.checkInbox(q).action).toBe("reject");
  });

  test("decisions, the switch and the counters survive a restart", () => {
    const path = join(tempDir(), "question-gate.json");
    const { gate, clock } = make(path);
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", true);
    const again = new QuestionGate({ path, now: () => clock.t + 10 });
    expect(again.enabled).toBe(true);
    expect(again.checkOrca(ask("e1"))).toEqual({ action: "hide" });
    expect(again.stats().bounced).toBe(1);
    again.setEnabled(false);
    expect(new QuestionGate({ path, defaultEnabled: true }).enabled).toBe(false);
  });

  test("the moment the gate first started survives a restart", () => {
    const path = join(tempDir(), "question-gate.json");
    new QuestionGate({ path, defaultEnabled: true, now: () => 1_000_000 });
    const later = new QuestionGate({ path, now: () => 9_000_000 });
    expect(later.checkOrca(ask("e1", bad, 2_000_000)).action).toBe("bounce");
  });

  test("the block log holds when, who, which rule and which try, and no question text", () => {
    const dir = tempDir();
    const { gate } = make(join(dir, "question-gate.json"));
    gate.checkOrca(ask("e1"));
    gate.markSend("e1", true);
    gate.checkOrca(ask("e2"));
    const raw = readFileSync(join(dir, "question-gate-events.jsonl"), "utf8");
    expect(raw).not.toContain("保存先");
    expect(raw.trim().split("\n").map((l) => JSON.parse(l))).toEqual([
      { at: 1_000_000, source: "orca", agent: "DemoBot", rules: ["options_without_outcomes"], attempt: 1, outcome: "bounced", item: 7, ask: "e1" },
      { at: 1_000_000, source: "orca", agent: "DemoBot", rules: ["options_without_outcomes"], attempt: 2, outcome: "shown_with_notice", why: "still_incomplete", item: 7, ask: "e2" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Orca entrance (mocked CLI)
// ---------------------------------------------------------------------------

interface Sent {
  args: string[];
  body: string;
}

function orcaWorld(opts: { sendFails?: boolean } = {}) {
  const clock = { t: 1_000_000 };
  const world = { events: [] as RawEvent[], sent: [] as Sent[], sendFails: opts.sendFails ?? false };
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = { number: 7, title: "Sample item", status: "needs-you", owner: { name: "DemoBot" } };
  const runner: Runner = async (args) => {
    const cmd = args.slice(0, 3).join(" ");
    if (cmd.startsWith("bot list")) return ok({ bots: [{ id: "b1", name: "DemoBot", paused: false }] });
    if (cmd === "bot item list") {
      return ok(args.join(" ").includes("needs-you") ? { items: [item], counts: { needs_you: 1, in_progress: 0 } } : { items: [] });
    }
    if (cmd === "bot item show") return ok({ item, events: world.events });
    if (cmd === "worktree ps --json") return ok({ worktrees: [] });
    if (cmd === "bot work list") return ok({ items: [] });
    if (cmd.startsWith("orchestration send")) {
      if (world.sendFails) return { code: 1, stdout: "", stderr: "refused" };
      world.sent.push({ args, body: readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8") });
      return ok({});
    }
    return { code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
  };
  const gate = new QuestionGate({ path: null, defaultEnabled: true, now: () => clock.t });
  const adapter = new OrcaAdapter(runner, () => null, { gate, now: () => clock.t, from: "swipedeck", botsTtlMs: 0 });
  let n = 0;
  const ask = (prompt: string, options: Array<{ label: string; detail?: string }>, data: Partial<NonNullable<RawEvent["data"]>> = {}) => {
    clock.t += 1_000;
    const id = `e${++n}`;
    world.events.push({ id, kind: "comment", at: clock.t, data: { ...data, ask: { context: "", questions: [{ prompt, options }] } } });
    return id;
  };
  const read = async () => {
    const q = await adapter.fetchQueue();
    await adapter.gateSettled();
    return q;
  };
  return { world, clock, gate, adapter, ask, read };
}

describe("Orca entrance", () => {
  const bare = [{ label: "Postgres" }, { label: "SQLite" }];
  const full = [
    { label: "Postgres", detail: "Needs a server; scales further." },
    { label: "SQLite", detail: "One file; nothing to operate." },
  ];

  test("an incomplete question is not shown and is handed back to its bot", async () => {
    const w = orcaWorld();
    w.ask("保存先はどれにしますか?", bare);
    const q = await w.read();
    expect(q.cards).toEqual([]);
    expect(q.bots[0]!.needsYou).toBe(0);
    expect(q.bots[0]!.led).not.toBe("needs-you");
    expect(w.world.sent).toHaveLength(1);
    const { args, body } = w.world.sent[0]!;
    expect(args.slice(0, 4)).toEqual(["orchestration", "send", "--from", "swipedeck"]);
    expect(args).toContain("bot:DemoBot");
    expect(args[args.indexOf("--item") + 1]).toBe("7");
    expect(args[args.indexOf("--type") + 1]).toBe("handoff");
    expect(args[args.indexOf("--subject") + 1]).toBe("SWIPEDECK 差し戻し #7: 選択肢の結果を書いて");
    expect(body).toContain("送り主はオーナーではなく SwipeDuck です");
    expect(body).toContain("B. 選択肢に、選ぶと何が変わるかが書かれていない");
    expect(body).toContain("対象: 1 問目「保存先はどれにしますか?」");
    expect(body).toContain("選択肢ごとに、選ぶと何が変わるかを主語から書いて出し直して");
    expect(body).toContain("--status needs-you");
    expect(body).not.toContain("--status in-progress");
    expect(body).toContain('swipedeck: {"v":1,"item":7,"ask":"e1","kind":"gate","rules":["options_without_outcomes"]}');
  });

  test("a look question without media asks for a screenshot or video", async () => {
    const w = orcaWorld();
    w.ask("トップページの配色はどれにしますか?", full);
    expect((await w.read()).cards).toEqual([]);
    expect(w.world.sent[0]!.args).toContain("SWIPEDECK 差し戻し #7: 画像か動画を付けて");
    expect(w.world.sent[0]!.body).toContain("画像（スクリーンショット）や動画を付けて出し直して");
  });

  test("an attachment counts even when the media policy refuses to serve it", async () => {
    const w = orcaWorld();
    w.ask("トップページの配色はどれにしますか?", full, { images: [{ path: "/outside/roots/a.png" }] });
    expect((await w.read()).cards).toHaveLength(1);
    expect(w.world.sent).toEqual([]);
  });

  test("an attachment on the bot's comment just before the ask counts", async () => {
    const w = orcaWorld();
    w.world.events.push({ id: "e0", kind: "comment", at: w.clock.t + 1, data: { text: "two options", images: [{ path: "/outside/roots/a.png" }] } });
    w.ask("トップページの配色はどれにしますか?", full);
    expect((await w.read()).cards).toHaveLength(1);
  });

  test("repeated and overlapping reads send one bounce per question", async () => {
    const w = orcaWorld();
    w.ask("保存先はどれにしますか?", bare);
    await Promise.all([w.adapter.fetchQueue(), w.adapter.fetchQueue(), w.adapter.fetchQueue()]);
    await w.adapter.gateSettled();
    await w.read();
    expect(w.world.sent).toHaveLength(1);
  });

  test("the fixed question reaches the owner without a notice", async () => {
    const w = orcaWorld();
    w.ask("保存先はどれにしますか?", bare);
    await w.read();
    const id = w.ask("保存先はどれにしますか?", full);
    const q = await w.read();
    expect(q.cards.map((c) => c.eventId)).toEqual([id]);
    expect(q.cards[0]!.gateNotice).toBeUndefined();
    expect(q.bots[0]!.needsYou).toBe(1);
  });

  test("a second incomplete question reaches the owner with a notice and no second bounce", async () => {
    const w = orcaWorld();
    w.ask("保存先はどれにしますか?", bare);
    await w.read();
    w.ask("保存先はどちらにしますか?", bare);
    const q = await w.read();
    expect(q.cards).toHaveLength(1);
    expect(q.cards[0]!.gateNotice).toEqual(["options_without_outcomes"]);
    expect(w.world.sent).toHaveLength(1);
  });

  test("when the hand-off fails the question is shown on the next read", async () => {
    const w = orcaWorld({ sendFails: true });
    w.ask("保存先はどれにしますか?", bare);
    expect((await w.read()).cards).toEqual([]);
    const q = await w.read();
    expect(q.cards[0]?.gateNotice).toEqual(["options_without_outcomes"]);
  });

  test("when the bot never asks again the question comes back", async () => {
    const w = orcaWorld();
    w.ask("保存先はどれにしますか?", bare);
    await w.read();
    const before = await w.adapter.fingerprint();
    w.clock.t += GATE_REASK_TIMEOUT_MS;
    expect(await w.adapter.fingerprint()).not.toBe(before);
    expect((await w.read()).cards[0]?.gateNotice).toEqual(["options_without_outcomes"]);
  });

  test("a held question does not reach phone notifications; the fixed one does", async () => {
    const w = orcaWorld();
    const heard: string[][] = [];
    // #411 PR2: the notification hub's observer receives pending cards; `key` is [item, ask event id].
    w.adapter.onPendingCards = (snapshot) => void heard.push((snapshot.get("DemoBot") ?? []).map((c) => c.key));
    w.ask("保存先はどれにしますか?", bare);
    await w.adapter.fingerprint();
    await w.adapter.gateSettled();
    expect(heard).toEqual([[]]);
    expect(w.world.sent).toHaveLength(1);
    const id = w.ask("保存先はどれにしますか?", full);
    await w.adapter.fingerprint();
    expect(heard[1]).toEqual([JSON.stringify([7, id])]);
  });

  test("switched off: shown as is, nothing sent", async () => {
    const w = orcaWorld();
    w.gate.setEnabled(false);
    w.ask("保存先はどれにしますか?", bare);
    const q = await w.read();
    expect(q.cards).toHaveLength(1);
    expect(q.cards[0]!.gateNotice).toBeUndefined();
    expect(w.world.sent).toEqual([]);
  });

  test("a question that was already waiting when the gate started is left alone", async () => {
    const w = orcaWorld();
    w.world.events.push({ id: "e0", kind: "comment", at: 500, data: { ask: { context: "", questions: [{ prompt: "保存先はどれにしますか?", options: bare }] } } });
    expect((await w.read()).cards).toHaveLength(1);
    expect(w.world.sent).toEqual([]);
  });

  test("an item whose history could not be read is shown, never judged", async () => {
    const w = orcaWorld();
    const id = w.ask("保存先はどれにしますか?", bare);
    const inner = (w.adapter as unknown as { runner: Runner }).runner;
    (w.adapter as unknown as { runner: Runner }).runner = async (args) => (args.slice(0, 3).join(" ") === "bot item show" ? { code: 1, stdout: "", stderr: "down" } : inner(args));
    const q = await w.read();
    expect(q.cards).toHaveLength(1);
    expect(q.cards[0]!.eventId).not.toBe(id);
    expect(w.world.sent).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// HTTP inbox + MCP entrance
// ---------------------------------------------------------------------------

describe("HTTP inbox and MCP entrance", () => {
  const TOKEN = "gate-test-inbox-token-0123456789";
  function app() {
    return createApp({
      token: "gate-test-ui-token",
      inboxToken: TOKEN,
      inboxStorePath: null,
      providers: "inbox",
      liveEnabled: true,
      demoMode: false,
      lexiconPath: null,
      questionGateEnabled: true,
      runner: async () => {
        throw new Error("the Orca CLI must not run in this test");
      },
    });
  }
  type App = ReturnType<typeof app>;
  const call = (a: App, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    a.fetch(
      new Request(`http://127.0.0.1:4177${path}`, {
        method,
        headers: {
          host: "127.0.0.1:4177",
          ...(path.startsWith("/api/inbox") ? { authorization: `Bearer ${TOKEN}` } : { "x-swipedeck-token": a.token, origin: "http://127.0.0.1:4177" }),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
  const bare = { agent: "demo-agent", title: "Storage", question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }] };
  const full = {
    ...bare,
    options: [
      { label: "Postgres", detail: "Needs a server; scales further." },
      { label: "SQLite", detail: "One file; nothing to operate." },
    ],
  };
  const deck = async (a: App) => ((await (await call(a, "GET", "/api/queue?mode=live")).json()) as { cards: Array<{ title: string; gateNotice?: string[] }> }).cards;

  test("an incomplete question gets 422 with the rule and the fix, and no card exists", async () => {
    const a = app();
    const res = await call(a, "POST", "/api/inbox/asks", bare);
    expect(res.status).toBe(422);
    const body = (await res.json()) as { ok: boolean; code: string; error: string; gate: { rules: string[]; findings: Array<{ rule: string; questions: number[]; fix: string }> } };
    expect(body.ok).toBe(false);
    expect(body.code).toBe("question_gate");
    expect(body.error).toContain("SwipeDuck 差し戻し");
    expect(body.gate.rules).toEqual(["options_without_outcomes"]);
    expect(body.gate.findings[0]!.questions).toEqual([0]);
    expect(body.gate.findings[0]!.fix).toContain("選ぶと何が変わるか");
    expect(await deck(a)).toEqual([]);
  });

  test("the fixed question is created and shows on the deck", async () => {
    const a = app();
    expect((await call(a, "POST", "/api/inbox/asks", bare)).status).toBe(422);
    expect((await call(a, "POST", "/api/inbox/asks", full)).status).toBe(201);
    const cards = await deck(a);
    expect(cards.map((c) => c.title)).toEqual(["Storage"]);
    expect(cards[0]!.gateNotice).toBeUndefined();
  });

  test("asked again unchanged, it is shown with a notice", async () => {
    const a = app();
    expect((await call(a, "POST", "/api/inbox/asks", bare)).status).toBe(422);
    expect((await call(a, "POST", "/api/inbox/asks", bare)).status).toBe(201);
    expect((await deck(a))[0]!.gateNotice).toEqual(["options_without_outcomes"]);
  });

  test("a payload cannot set the notice itself", async () => {
    const a = app();
    expect((await call(a, "POST", "/api/inbox/asks", { ...full, gateNotice: ["visual_without_media"] })).status).toBe(201);
    expect((await deck(a))[0]!.gateNotice).toBeUndefined();
  });

  test("an invalid ask is a 400 and does not use up the one bounce", async () => {
    const a = app();
    expect((await call(a, "POST", "/api/inbox/asks", { ...bare, title: "" })).status).toBe(400);
    expect((await call(a, "POST", "/api/inbox/asks", bare)).status).toBe(422);
  });

  test("an idempotent replay of an accepted ask is not judged again", async () => {
    const a = app();
    a.questionGate.setEnabled(false);
    expect((await call(a, "POST", "/api/inbox/asks", { ...bare, idempotencyKey: "k1" })).status).toBe(201);
    a.questionGate.setEnabled(true);
    expect((await call(a, "POST", "/api/inbox/asks", { ...bare, idempotencyKey: "k1" })).status).toBe(200);
    expect(a.questionGate.stats().bounced).toBe(0);
  });

  test("permission requests from the CLI hook are never held back", async () => {
    const a = app();
    expect((await call(a, "POST", "/api/inbox/asks", bare, { "x-swipedeck-ask-kind": "approval" })).status).toBe(201);
  });

  test("the switch is read and written over the API, and off lets everything through", async () => {
    const a = app();
    expect(await (await call(a, "GET", "/api/question-gate")).json()).toEqual({ ok: true, enabled: true, stats: { bounced: 0, shownWithNotice: 0, byRule: { visual_without_media: 0, options_without_outcomes: 0, unreachable_url: 0, markdown_attachment: 0 } } });
    expect((await call(a, "PUT", "/api/question-gate", { enabled: "no" })).status).toBe(400);
    expect(((await (await call(a, "PUT", "/api/question-gate", { enabled: false })).json()) as { enabled: boolean }).enabled).toBe(false);
    expect((await call(a, "POST", "/api/inbox/asks", bare)).status).toBe(201);
  });

  test("the switch needs the UI token", async () => {
    const a = app();
    const res = await a.fetch(new Request("http://127.0.0.1:4177/api/question-gate", { method: "PUT", headers: { host: "127.0.0.1:4177", "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) }));
    expect([401, 403]).toContain(res.status);
    expect(a.questionGate.enabled).toBe(true);
  });

  test("MCP ask_owner returns sent_back with the fix, then creates the card once it is fixed", async () => {
    const a = app();
    const handler = createMcpHandler({
      baseUrl: "http://127.0.0.1:4177",
      readToken: () => TOKEN,
      version: "0",
      fetch: ((url: string | URL | Request, init?: RequestInit) => {
        const req = new Request(url as string, init);
        const headers = new Headers(req.headers);
        headers.set("host", "127.0.0.1:4177");
        return a.fetch(new Request(req, { headers }));
      }) as typeof fetch,
    });
    const ask = async (id: number, args: Record<string, unknown>) => {
      const res = (await handler.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "ask_owner", arguments: { ...args, wait: false } } })) as {
        result: { isError: boolean; content: Array<{ text: string }>; structuredContent: Record<string, unknown> };
      };
      return res.result;
    };
    const first = await ask(1, bare);
    expect(first.isError).toBe(true);
    expect(first.structuredContent.status).toBe("sent_back");
    expect(first.structuredContent.created).toBe(false);
    expect((first.structuredContent.gate as { rules: string[] }).rules).toEqual(["options_without_outcomes"]);
    expect(first.content[0]!.text).toContain("選択肢ごとに、選ぶと何が変わるか");
    expect(await deck(a)).toEqual([]);
    const second = await ask(2, full);
    expect(second.isError).toBe(false);
    expect((await deck(a)).map((c) => c.title)).toEqual(["Storage"]);
  });
});
