// Multi-select answers (#299): ask / hint / owner opt-in, one answer carrying several options.
// Server: card build (agent order, no guessed 推奨), Orca data shapes, pick validation, message + trailer,
// GenericInbox / HTTP / MCP. Client: pure card-view helpers. Theme contrast of the new controls.
// Synthetic data only (PlannerBot / Harbor Notes / Field Notes).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPickShape, choiceForPick, multiChoice, needsHold, replyOptionsOf, resolvePicks, viaFor } from "../../src/shared/answer";
import { MULTI_PICK_MAX, type AnswerPick, type Card } from "../../src/shared/types";
import { buildQuestionCard, decideKind } from "../../src/server/ask";
import { buildDecisionMessage, SUBJECT_MAX } from "../../src/server/card-core";
import { GenericInbox } from "../../src/server/inbox";
import { mapItemToCard, type RawEvent, type RawItem } from "../../src/server/orca-adapter";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import { buildTools, createMcpHandler, readableFor } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

type AskView = Parameters<typeof readableFor>[0] & { questions?: Array<{ prompt: string; multi?: boolean }> };

const OPTS: Array<{ label: string; reversible?: "no"; why?: string }> = [
  { label: "オフライン同期" },
  { label: "共有リンク" },
  { label: "タグの一括編集" },
  { label: "古い形式のデータを削除", reversible: "no", why: "削除したデータは戻せない" },
];

function inboxCard(raw: Record<string, unknown>): Card {
  const box = new GenericInbox({ storePath: null, register: () => null });
  const { ask } = box.create({ agent: "PlannerBot", title: "Field Notes v3", ...raw });
  return box.card(ask.id)!;
}
const multiCard = () => inboxCard({ question: "次のリリースに入れる機能は？", options: OPTS, multi: true });
const singleCard = () => inboxCard({ question: "次のリリースで最優先にする機能は？", options: OPTS.slice(0, 3) });
const machine = (body: string) => JSON.parse(body.trim().split("\n").at(-1)!.replace(/^swipedeck: /, ""));
const decide = (card: Card, answers: AnswerPick[], note = "", extra: Record<string, unknown> = {}) =>
  buildDecisionMessage(card, { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", answers, ...extra }, note);

// ---------------------------------------------------------------------------
describe("legacy answers stay byte-identical except for the brand", () => {
  // Generated from the pre-multi commit with the same inputs (helpers/legacy-answer-snapshots.json).
  const snaps = JSON.parse(readFileSync(resolve(import.meta.dir, "helpers/legacy-answer-snapshots.json"), "utf8"), (key, value) =>
    key === "subject" ? value.replace(/^SWIPEDECK /, "SWIPEDUCK ") :
    key === "body" ? value.replace("SWIPEDECK から", "SwipeDuck から").replace("SWIPEDECK宛", "SwipeDuck宛") : value) as Record<string, { subject: string; body: string }>;
  const deck = buildSandboxDeck();
  const by = (k: string): Card => structuredClone(deck.find((c) => c.id === `sandbox:${k}`)!);
  const seq = (): Card => {
    const c = inboxCard({
      questions: [
        { prompt: "公開日はいつにしますか？", options: [{ label: "12月20日に公開" }, { label: "1月10日に延期" }] },
        { prompt: "告知はどこで出しますか？", options: [{ label: "ブログとニュースレター" }, { label: "ブログのみ" }, { label: "告知しない" }] },
      ],
      title: "Harbor Notes v2",
      agent: "Planner",
    });
    return { ...c, eventId: "evt-fixed", itemNumber: 501, id: "inbox:fixed" };
  };
  const cases: Array<[string, () => Card, Record<string, unknown>, string]> = [
    ["release-right-held", () => by("release-93-v2"), { direction: "right", confirmIrreversible: true }, ""],
    ["release-left-note", () => by("release-93-v2"), { direction: "left" }, "ひとことです"],
    ["editorial-left", () => by("editorial-100"), { direction: "left" }, ""],
    ["seq-mixed", seq, { answers: [{ q: 0, dir: "right" }, { q: 1, dir: "left" }] }, ""],
    ["seq-comment", seq, { answers: [{ q: 0, comment: "第3週で" }, { q: 1, dir: "right" }] }, "メモ"],
  ];
  // Wording-hint cards (no `multi: true`): legacy direction payloads mean what they meant on main.
  const HINT_OPTS = [{ label: "公開する" }, { label: "やめる" }, { label: "延期" }];
  const hintCard = (recommended?: number) => (): Card => ({
    ...inboxCard({ agent: "PlannerBot", title: "Field Notes v3", question: "どうしますか？（複数選択可）", options: HINT_OPTS, ...(recommended !== undefined ? { recommended } : {}) }),
    eventId: "evt-hint",
    itemNumber: 777,
    id: "inbox:hint",
  });
  for (const dir of ["right", "left", "up"] as const) {
    cases.push([`hint3-${dir}`, hintCard(1), { direction: dir }, ""]);
    cases.push([`hint3-norec-${dir}`, hintCard(), { direction: dir }, ""]);
  }
  test("hint3-right sends → やめる (the explicit recommendation), exactly as main", () => {
    const card = hintCard(1)();
    expect(card.questions[0]!.multi).toBe("hint");
    const b = buildDecisionMessage(card, { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", direction: "right" }, "");
    expect(b.body).toContain("どうしますか？（複数選択可） → やめる");
    expect(b.body).toBe(snaps["hint3-right"]!.body);
  });
  test.each(cases.map(([n, ...rest]) => [n, ...rest] as const))("%s", (name, mk, p, note) => {
    const card = mk();
    const b = buildDecisionMessage(card, { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", ...p } as never, note);
    expect({ subject: b.subject, body: b.body }).toEqual(snaps[name]!);
    expect(b.body).not.toContain('"multi"');
  });
});

// ---------------------------------------------------------------------------
describe("card build: multi source, agent order, no guessed 推奨", () => {
  test("multi: true keeps agent order and badges nothing", () => {
    const q = buildQuestionCard({ prompt: "入れる機能は？", options: OPTS, multi: true }, 0);
    expect(q.multi).toBe("ask");
    expect([q.choices.right, q.choices.left, q.choices.up, q.choices.down].map((c) => c!.replyIndex)).toEqual([0, 1, 2, 3]);
    expect([q.choices.right, q.choices.left, q.choices.up, q.choices.down].every((c) => c!.recommended === false)).toBe(true);
  });
  test("an explicit recommended > 0 is badged in place without reordering", () => {
    const q = buildQuestionCard({ prompt: "入れる機能は？", options: OPTS, multi: true, recommended: 2 }, 0);
    expect(q.choices.right!.replyIndex).toBe(0);
    expect(q.choices.up!.replyIndex).toBe(2);
    expect(q.choices.up!.recommended).toBe(true);
    expect(q.choices.right!.recommended).toBe(false);
    // Single select still moves the recommendation to the right edge (unchanged behaviour).
    const s = buildQuestionCard({ prompt: "最優先は？", options: OPTS, recommended: 2 }, 0);
    expect(s.choices.right!.replyIndex).toBe(2);
    expect(s.multi).toBeUndefined();
  });
  test("hint from the wording (needs 2+ options); a negative phrase vetoes it", () => {
    const h = buildQuestionCard({ prompt: "入れたい機能は？（複数選択可）", options: OPTS }, 0);
    expect(h.multi).toBe("hint");
    expect(h.multiHintPhrase).toContain("複数選択");
    // A hint keeps the single-select layout (右 = 推奨); without an explicit recommendation the
    // default one is marked implicit so multi rows never badge it.
    expect(h.choices.right!.replyIndex).toBe(0);
    expect(h.choices.right!.recommended).toBe(true);
    expect(h.implicitRecommended).toBe(true);
    const hr = buildQuestionCard({ prompt: "どうしますか？（複数選択可）", options: [{ label: "公開する" }, { label: "やめる" }, { label: "延期" }], recommended: 1 }, 0);
    expect([hr.choices.right, hr.choices.left, hr.choices.up].map((c) => c!.replyIndex)).toEqual([1, 0, 2]);
    expect(hr.choices.right!.recommended).toBe(true);
    expect(hr.implicitRecommended).toBeUndefined();
    // multi: true keeps agent order with the explicit mark in place.
    const ask = buildQuestionCard({ prompt: "どうしますか？", options: [{ label: "公開する" }, { label: "やめる" }, { label: "延期" }], recommended: 1, multi: true }, 0);
    expect([ask.choices.right, ask.choices.left, ask.choices.up].map((c) => [c!.replyIndex, c!.recommended])).toEqual([[0, false], [1, true], [2, false]]);
    expect(buildQuestionCard({ prompt: "（複数選択可）", options: OPTS.slice(0, 1) }, 0).multi).toBeUndefined();
    expect(buildQuestionCard({ prompt: "どれか1つ選んでください（複数選択可）", options: OPTS }, 0).multi).toBeUndefined();
    expect(buildQuestionCard({ prompt: "x", options: OPTS.slice(0, 1), multi: true }, 0).multi).toBeUndefined();
  });
  test("decideKind: a 2-option multi question is a multi card", () => {
    const two = buildQuestionCard({ prompt: "どちらも？", options: OPTS.slice(0, 2), multi: true }, 0);
    expect(decideKind([two], false)).toBe("multi");
    expect(decideKind([buildQuestionCard({ prompt: "どちら？", options: OPTS.slice(0, 2) }, 0)], false)).toBe("confirm");
  });
});

// ---------------------------------------------------------------------------
describe("Orca data shapes", () => {
  const item = (decisions?: unknown): RawItem => ({ number: 120, owner: { name: "PlannerBot" }, title: "Field Notes v3", status: "needs_you", ...(decisions ? { question: { eventId: "e-legacy", text: "本文", decisions } } : {}) }) as RawItem;
  const register = () => null as never;
  test("data.ask.questions[i].multi", () => {
    const events: RawEvent[] = [{ id: "e-ask", kind: "comment", data: { text: "t", ask: { questions: [{ prompt: "入れる機能は？", options: OPTS.slice(0, 3), multi: true }, { prompt: "公開日は？", options: [{ label: "今週" }, { label: "来週" }] }] } } } as RawEvent];
    const card = mapItemToCard("PlannerBot", item(), events, register);
    expect(card.questions[0]!.multi).toBe("ask");
    expect(card.questions[1]!.multi).toBeUndefined();
    expect(card.questions[0]!.choices.right!.recommended).toBe(false);
  });
  test("legacy item.question.decisions[i].multi", () => {
    const card = mapItemToCard("PlannerBot", item([{ question: "入れる機能は？", replies: OPTS.slice(0, 3).map((o) => ({ label: o.label })), multi: true }]), [], register);
    expect(card.questions[0]!.multi).toBe("ask");
    expect(card.kind).toBe("multi");
  });
});

// ---------------------------------------------------------------------------
describe("pick validation matrix", () => {
  const card = multiCard();
  test("shape codes", () => {
    expect(checkPickShape([{ q: 0, options: [0, 2] }])).toBeNull();
    expect(checkPickShape([{ q: 0, options: [] }])).toMatchObject({ ok: false, code: "empty_options" });
    for (const bad of ["0,1", [0, 0], [-1], [1.5], ["0"], Array.from({ length: MULTI_PICK_MAX + 1 }, (_, i) => i)]) {
      expect(checkPickShape([{ q: 0, options: bad }])).toMatchObject({ ok: false, code: "bad_options" });
    }
    expect(checkPickShape([{ q: 0, options: [0], dir: "right" }])).toMatchObject({ ok: false, code: "bad_answers", message: "answer needs exactly one of dir / more / comment / options" });
    // The legacy message is unchanged when options is absent.
    expect(checkPickShape([{ q: 0, dir: "right", more: 0 }])).toMatchObject({ ok: false, code: "bad_answers", message: "answer needs exactly one of dir / more / comment" });
  });
  test("resolve codes", () => {
    expect(resolvePicks(card, [{ q: 0, options: [0, 9] }])).toMatchObject({ ok: false, code: "bad_options" });
    const one = inboxCard({ question: "これで進めますか？", options: [{ label: "進める" }] });
    expect(resolvePicks(one, [{ q: 0, options: [0] }])).toMatchObject({ ok: false, code: "not_multi" });
    const r = resolvePicks(card, [{ q: 0, options: [2, 0] }]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.answers[0]!.multi!.map((c) => c.replyIndex)).toEqual([0, 2]);
      expect(r.answers[0]!.choice.label).toBe("オフライン同期, タグの一括編集");
      expect(r.answers[0]!.multiBy).toBe("ask");
    }
    expect(viaFor([{ q: 0, options: [0, 2] }])).toBe("multi");
    expect(choiceForPick(card, { q: 0, options: [1] })!.label).toBe("共有リンク");
  });
  test("hold_required when an irreversible option is checked", () => {
    expect(() => decide(card, [{ q: 0, options: [0, 3] }])).toThrow(expect.objectContaining({ code: "hold_required" }) as never);
    const held = decide(card, [{ q: 0, options: [0, 3] }], "", { confirmIrreversible: true });
    expect(held.held).toBe(true);
    expect(held.body).toContain("押さえて確定");
    expect(needsHold(multiChoice(replyOptionsOf(card, 0).slice(0, 2)))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("Orca message: multiBy notes, subject, trailer", () => {
  test("ask: no note line, trailer carries multi / options / labels / multiBy", () => {
    const card = { ...multiCard(), eventId: "evt-120", itemNumber: 120 };
    const b = decide(card, [{ q: 0, options: [0, 1] }]);
    expect(b.body).toContain("次のリリースに入れる機能は？ → オフライン同期, 共有リンク");
    expect(b.body).not.toContain("※");
    expect(b.body).toContain("複数選択 2 件");
    expect(b.subject).toBe("SWIPEDUCK 回答 #120: オフライン同期 他1件");
    const tr = machine(b.body);
    expect(tr.via).toBe("multi");
    expect(tr.answers).toEqual([{ q: 0, option: null, label: "オフライン同期, 共有リンク", multi: true, options: [0, 1], labels: ["オフライン同期", "共有リンク"], multiBy: "ask" }]);
  });
  test("owner opt-in and hint add one note line before ひとこと", () => {
    const owner = decide(singleCard(), [{ q: 0, options: [0, 2] }], "よろしく");
    expect(owner.body).toContain("※ 「次のリリースで最優先にする機能は？」は単一選択として出されましたが、オーナーが複数を選びました（2 件）。");
    expect(owner.body.indexOf("※")).toBeLessThan(owner.body.indexOf("ひとこと: よろしく"));
    expect(machine(owner.body).answers[0].multiBy).toBe("owner");
    const hint = decide(inboxCard({ question: "入れたい機能は？（複数選択可）", options: OPTS.slice(0, 3) }), [{ q: 0, options: [1, 2] }]);
    expect(hint.body).toContain("は multi 指定がありませんでしたが、文面（複数選択可）に従って複数を選びました（2 件）。");
    // The note quotes the wording that actually matched (asker's casing, one line).
    const en = decide(inboxCard({ question: "Which add-ons ship next? Select all that apply.", options: OPTS.slice(0, 3) }), [{ q: 0, options: [0, 1] }]);
    expect(en.body).toContain("文面（Select all that apply）に従って複数を選びました（2 件）。");
    const ja = decide(inboxCard({ question: "残したい機能をいくつでも選んでください", options: OPTS.slice(0, 3) }), [{ q: 0, options: [0, 2] }]);
    expect(ja.body).toContain("文面（いくつでも）に従って複数を選びました（2 件）。");
    expect(machine(hint.body).answers[0].multiBy).toBe("hint");
    // A single checked option on an owner opt-in needs no note.
    expect(decide(singleCard(), [{ q: 0, options: [1] }]).body).not.toContain("※");
  });
  test("subject is clipped to 80 chars", () => {
    const long = inboxCard({ question: "どれを入れますか？", options: [{ label: "長".repeat(120) }, { label: "短い案" }], multi: true });
    const b = decide(long, [{ q: 0, options: [0, 1] }]);
    expect(b.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(b.subject.startsWith("SWIPEDUCK 回答 #")).toBe(true);
  });
  test("sequence with a multi step: numbered only when a comment is present", () => {
    const card = inboxCard({ questions: [{ prompt: "入れる機能は？", options: OPTS.slice(0, 3), multi: true }, { prompt: "公開日は？", options: [{ label: "今週" }, { label: "来週" }] }] });
    const b = decide(card, [{ q: 0, options: [0, 2] }, { q: 1, dir: "right" }]);
    expect(b.body).toContain("入れる機能は？ → オフライン同期, タグの一括編集");
    expect(machine(b.body).via).toBe("sequence");
  });
});

// ---------------------------------------------------------------------------
describe("GenericInbox + HTTP + MCP", () => {
  const ORIGIN = "http://127.0.0.1:4177";
  const TOKEN = "multi-select-token-".padEnd(48, "m");
  let dir: string;
  let app: App;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-multi-")));
    app = createApp({
      publicDir: resolve(import.meta.dir, "../../public"),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      allowedHosts: buildAllowedHosts(""),
      token: "s".repeat(43),
      inboxToken: TOKEN,
      inboxStorePath: null,
      providers: "inbox",
      lexiconPath: join(dir, "LEXICON.md"),
      botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
      log: () => {},
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const post = (path: string, body: unknown) =>
    app.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token }, body: JSON.stringify(body) }));
  const inbox = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  const viewOf = async (id: string): Promise<AskView> => {
    const got = (await (await inbox("GET", `/api/inbox/asks/${id}`)).json()) as { ask?: AskView } & AskView;
    return (got.ask ?? got) as AskView;
  };

  test("multi validation: boolean only, 2+ options, not mixed with questions", async () => {
    for (const [body, msg] of [
      [{ question: "q", options: OPTS, multi: "yes" }, "multi must be a boolean"],
      [{ question: "q", options: OPTS.slice(0, 1), multi: true }, "multi needs at least 2 options"],
      [{ questions: [{ prompt: "q", options: OPTS.slice(0, 1), multi: true }] }, "questions[0].multi needs at least 2 options"],
      [{ multi: true, questions: [{ prompt: "q", options: OPTS }] }, "send either question/options/recommended/multi or questions, not both"],
    ] as const) {
      const r = await inbox("POST", "/api/inbox/asks", { agent: "PlannerBot", title: "t", ...body });
      expect(r.status).toBe(400);
      expect(JSON.stringify(await r.json())).toContain(msg);
    }
    const off = await inbox("POST", "/api/inbox/asks", { agent: "PlannerBot", title: "t", question: "q", options: OPTS, multi: false });
    expect(off.status).toBe(201);
    const v = await viewOf(((await off.json()) as { id: string }).id);
    expect(v.questions![0]!).not.toHaveProperty("multi");
  });

  test("stored, viewed and answered with multi fields; readableFor explains it", async () => {
    const r = await inbox("POST", "/api/inbox/asks", { agent: "PlannerBot", title: "Field Notes v3", question: "入れる機能は？", options: OPTS.slice(0, 3), multi: true });
    expect(r.status).toBe(201);
    const a = (await r.json()) as { id: string; cardId: string; itemNumber: number };
    expect((await viewOf(a.id)).questions![0]!.multi).toBe(true);
    const target = { cardId: a.cardId, botName: "PlannerBot", itemNumber: a.itemNumber, mode: "live", confirmLive: true };
    expect((await post("/api/decide", { ...target, answers: [{ q: 0, options: [] }] })).status).toBe(400);
    expect((await post("/api/decide", { ...target, answers: [{ q: 0, options: [0, 2] }] })).status).toBe(200);
    const v = await viewOf(a.id);
    expect(v.status).toBe("answered");
    expect(v.resolution!.via).toBe("multi");
    expect(v.resolution!.answers![0]).toEqual({ q: 0, prompt: "入れる機能は？", option: null, label: "オフライン同期, タグの一括編集", kind: "reply", multi: true, options: [0, 2], labels: ["オフライン同期", "タグの一括編集"], multiBy: "ask" });
    expect(readableFor(v)).toContain("- 入れる機能は？ → オフライン同期, タグの一括編集 (options 0, 2; multi-select)");
  });

  test("owner opt-in on a single-select ask reads as such", async () => {
    const r = await inbox("POST", "/api/inbox/asks", { agent: "PlannerBot", title: "t", question: "最優先は？", options: OPTS.slice(0, 3) });
    const a = (await r.json()) as { id: string; cardId: string; itemNumber: number };
    expect((await post("/api/decide", { cardId: a.cardId, botName: "PlannerBot", itemNumber: a.itemNumber, mode: "live", confirmLive: true, answers: [{ q: 0, options: [1, 2] }] })).status).toBe(200);
    const v = await viewOf(a.id);
    expect(v.resolution!.answers![0]!.multiBy).toBe("owner");
    expect(readableFor(v)).toContain("multi-select chosen by the owner — the question was single-select");
  });

  test("store load keeps only multi: true", () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "sd-multi-store-")));
    try {
      const path = join(d, "asks.json");
      const a = new GenericInbox({ storePath: path, register: () => null });
      const { ask } = a.create({ agent: "PlannerBot", title: "t", questions: [{ prompt: "a", options: OPTS.slice(0, 2), multi: true }, { prompt: "b", options: OPTS.slice(0, 2) }] });
      const raw = JSON.parse(readFileSync(path, "utf8"));
      const text = JSON.stringify(raw).replace('"multi":true', '"multi":"yes"');
      writeFileSync(path, text);
      const b = new GenericInbox({ storePath: path, register: () => null });
      expect(b.card(ask.id)!.questions[0]!.multi).toBeUndefined();
      const c = new GenericInbox({ storePath: null, register: () => null });
      expect(c.card(ask.id)).toBeNull();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("MCP: tools/list schema, ASK_FIELDS forwards multi", async () => {
    const ask = buildTools().find((t) => t.name === "ask_owner")!;
    const props = (ask.inputSchema as { properties: Record<string, { type?: string; items?: { properties: Record<string, { type?: string }> } }> }).properties;
    expect(props.multi!.type).toBe("boolean");
    expect(props.questions!.items!.properties.multi!.type).toBe("boolean");
    expect(ask.description).toContain("multi: true");
    const bodies: Record<string, unknown>[] = [];
    const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, ask: { id: "a".repeat(24), cardId: "c", itemNumber: 1, agent: "A", title: "t", status: "pending" }, warnings: [] }, { status: 201 });
    }) as typeof fetch;
    const h = createMcpHandler({ baseUrl: ORIGIN, readToken: () => TOKEN, version: "t", fetch: fakeFetch });
    await h.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_owner", arguments: { title: "t", wait: false, question: "q", options: OPTS.slice(0, 2), multi: true } } });
    await h.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ask_owner", arguments: { title: "t", wait: false, questions: [{ prompt: "q", options: OPTS.slice(0, 2), multi: true }] } } });
    expect(bodies[0]!.multi).toBe(true);
    expect((bodies[1]!.questions as Array<{ multi?: boolean }>)[0]!.multi).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe("client multi helpers (card-view)", () => {
  let dom: InstalledDom;
  let cv: typeof import("../../src/client/card-view");
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    cv = await import("../../src/client/card-view");
  });
  afterAll(() => dom.restore());
  const seqMulti = () =>
    ({ ...inboxCard({ questions: [{ prompt: "入れる機能は？", options: OPTS.slice(0, 3), multi: true }, { prompt: "公開日は？", options: [{ label: "今週" }, { label: "来週" }] }] }), eventId: "evt-1" }) as Card;

  test("multiActive: ask / hint on by default; owner toggle; ask is fixed", () => {
    const card = { ...multiCard(), eventId: "e" };
    const ui = cv.newCardUi();
    cv.reconcileAskRound(ui, card);
    expect(cv.multiActive(card, ui, 0)).toBe(true);
    expect(cv.toggleMultiMode(card, ui, 0)).toBe(false);
    const hint = inboxCard({ question: "入れたい機能は？（複数選択可）", options: OPTS.slice(0, 3) });
    const hu = cv.newCardUi();
    expect(cv.multiActive(hint, hu, 0)).toBe(true);
    expect(cv.toggleMultiMode(hint, hu, 0)).toBe(true);
    expect(cv.multiActive(hint, hu, 0)).toBe(false);
    const single = singleCard();
    const su = cv.newCardUi();
    expect(cv.multiActive(single, su, 0)).toBe(false);
    expect(cv.toggleMultiMode(single, su, 0)).toBe(true);
    expect(cv.multiActive(single, su, 0)).toBe(true);
    const one = inboxCard({ question: "進めますか？", options: [{ label: "進める" }] });
    expect(cv.canMulti(one, 0)).toBe(false);
    expect(cv.toggleMultiMode(one, cv.newCardUi(), 0)).toBe(false);
  });

  test("multiEdges / confirmModeFor / multiChoice through toggles", () => {
    const card = multiCard();
    const ui = cv.newCardUi();
    expect(cv.multiEdges(card, ui)).toEqual({ right: null, left: null, up: null, down: null });
    expect(cv.confirmModeFor(card, ui)).toBe("multi-empty");
    expect(cv.selectedOptionFor(card, ui)).toBeNull();
    expect(cv.toggleChecked(card, ui, 0, 1)).toBe(true);
    expect(cv.toggleChecked(card, ui, 0, 0)).toBe(true);
    expect(cv.toggleChecked(card, ui, 0, 99)).toBe(false);
    expect(cv.checkedOf(card, ui, 0)).toEqual([0, 1]);
    expect(cv.multiEdges(card, ui).right!.label).toBe("オフライン同期, 共有リンク");
    expect(cv.multiEdges(card, ui).left).toBeNull();
    expect(cv.multiPickOf(card, ui, 0)).toEqual({ q: 0, options: [0, 1] });
    expect(cv.confirmModeFor(card, ui)).toBe("tap");
    cv.toggleChecked(card, ui, 0, 3);
    expect(cv.confirmModeFor(card, ui)).toBe("review-hold");
    cv.toggleChecked(card, ui, 0, 3);
    cv.toggleChecked(card, ui, 0, 0);
    cv.toggleChecked(card, ui, 0, 1);
    expect(cv.confirmModeFor(card, ui)).toBe("multi-empty");
  });

  test("owner toggle off keeps checks and selects the first checked row", () => {
    const card = singleCard();
    const ui = cv.newCardUi();
    cv.toggleMultiMode(card, ui, 0);
    cv.toggleChecked(card, ui, 0, 2);
    cv.toggleChecked(card, ui, 0, 1);
    cv.toggleMultiMode(card, ui, 0);
    expect(cv.multiActive(card, ui, 0)).toBe(false);
    expect(cv.selectedOptionFor(card, ui)!.choice.replyIndex).toBe(1);
    cv.toggleMultiMode(card, ui, 0);
    expect(cv.checkedOf(card, ui, 0)).toEqual([1, 2]);
  });

  test("sequence: stale pick sync on back-nav (1+ → options, 0 → cleared)", () => {
    const card = seqMulti();
    const ui = cv.newCardUi();
    cv.reconcileAskRound(ui, card);
    cv.toggleChecked(card, ui, 0, 0);
    expect(ui.picks[0]).toBeUndefined();
    expect(cv.confirmModeFor(card, ui)).toBe("next");
    ui.picks[0] = cv.multiPickOf(card, ui, 0)!;
    ui.picks[1] = { q: 1, dir: "right" };
    ui.step = 0;
    cv.toggleChecked(card, ui, 0, 2);
    expect(ui.picks[0]).toEqual({ q: 0, options: [0, 2] });
    cv.toggleChecked(card, ui, 0, 0);
    cv.toggleChecked(card, ui, 0, 2);
    expect(ui.picks[0]).toBeUndefined();
    expect(ui.picks[1]).toEqual({ q: 1, dir: "right" });
  });

  test("sequence: comment cancel keeps picks / checked; save switches to a comment pick, a checkbox switches back", () => {
    const card = seqMulti();
    const ui = cv.newCardUi();
    cv.reconcileAskRound(ui, card);
    cv.toggleChecked(card, ui, 0, 1);
    ui.picks[0] = cv.multiPickOf(card, ui, 0)!;
    // Cancel: the drawer only touched answerDrafts.
    ui.answerDrafts = [{ note: "", draftNote: "途中の言葉" }];
    expect(ui.picks[0]).toEqual({ q: 0, options: [1] });
    expect(cv.checkedOf(card, ui, 0)).toEqual([1]);
    // Save (as submitAnswerComment does).
    const pick: AnswerPick = { q: 0, comment: "同期だけ先に" };
    ui.picks[0] = pick;
    ui.selected[0] = pick;
    expect(cv.selectedCommentPick(card, ui)).toEqual(pick as never);
    expect(cv.checkedOf(card, ui, 0)).toEqual([1]);
    expect(cv.confirmModeFor(card, ui)).toBe("next");
    cv.toggleChecked(card, ui, 0, 0);
    expect(ui.picks[0]).toEqual({ q: 0, options: [0, 1] });
    expect(cv.selectedCommentPick(card, ui)).toBeNull();
  });

  test("hint card: multi rows keep single-select display order (no jump), no implicit 推奨, 単一に戻す lands on 右 = 推奨", () => {
    const opts = [{ label: "公開する" }, { label: "やめる" }, { label: "延期" }];
    const card = inboxCard({ question: "どうしますか？（複数選択可）", options: opts, recommended: 1 });
    const ui = cv.newCardUi();
    expect(cv.multiActive(card, ui, 0)).toBe(true);
    // Display order matches listStepOptions (right=1, left=0, up=2) so toggling never jumps!
    expect(cv.multiRowsOf(card, 0).map((c) => c.replyIndex)).toEqual([1, 0, 2]);
    expect(cv.multiRowsOf(card, 0).map((c) => c.label)).toEqual(cv.listStepOptions(card, 0).map((it) => it.choice.label));
    expect(cv.multiRowsOf(card, 0).map((c) => cv.multiShowsRecommended(card, 0, c))).toEqual([true, false, false]);
    // Back to single without checks: the default selection is the right edge = 推奨 (やめる).
    cv.toggleMultiMode(card, ui, 0);
    expect(cv.selectedOptionFor(card, ui)!.choice.label).toBe("やめる");
    expect(card.choices.right!.label).toBe("やめる");
    // With checks [2, 0]: the first checked row in display order (公開する, index 0 before index 2) becomes the single selection.
    const u2 = cv.newCardUi();
    cv.toggleChecked(card, u2, 0, 2);
    cv.toggleChecked(card, u2, 0, 0);
    cv.toggleMultiMode(card, u2, 0);
    expect(cv.selectedOptionFor(card, u2)!.choice.label).toBe("公開する");
    // No explicit recommended: rows show no 推奨 badge; single mode keeps the default one on the right.
    const plain = inboxCard({ question: "どうしますか？（複数選択可）", options: opts });
    expect(cv.multiRowsOf(plain, 0).some((c) => cv.multiShowsRecommended(plain, 0, c))).toBe(false);
    expect(plain.choices.right!.recommended).toBe(true);
  });

  test("Item #396: recommended at index 3 (4th item) keeps 100% identical display order across single/multi toggle and sends exact replyIndex", () => {
    const fourOpts = [
      { label: "案A：キャッシュのみ更新" },
      { label: "案B：段階ロールアウト" },
      { label: "案C：夜間メンテナンスで実施" },
      { label: "案D：カナリア配信後に切替" },
    ];
    const card = { ...inboxCard({ question: "どの手順で反映しますか？", options: fourOpts, recommended: 3 }), eventId: "evt-396", itemNumber: 396 };
    const ui = cv.newCardUi();

    // Single-select display order: recommended (index 3) is first, then 0, 1, 2
    const singleOrder = cv.listStepOptions(card, 0).map((it) => ({ replyIndex: it.choice.replyIndex, label: it.choice.label }));
    expect(singleOrder).toEqual([
      { replyIndex: 3, label: "案D：カナリア配信後に切替" },
      { replyIndex: 0, label: "案A：キャッシュのみ更新" },
      { replyIndex: 1, label: "案B：段階ロールアウト" },
      { replyIndex: 2, label: "案C：夜間メンテナンスで実施" },
    ]);

    // Toggle multi ON -> display order MUST match single-select 100% (zero jump!)
    expect(cv.toggleMultiMode(card, ui, 0)).toBe(true);
    expect(cv.multiActive(card, ui, 0)).toBe(true);
    const multiOrder = cv.multiRowsOf(card, 0).map((c) => ({ replyIndex: c.replyIndex, label: c.label }));
    expect(multiOrder).toEqual(singleOrder);

    // Check screen row 0 (which is replyIndex 3 = 案D) -> payload carries exact replyIndex [3] and label 案D
    const row0 = cv.multiRowsOf(card, 0)[0]!;
    expect(row0.replyIndex).toBe(3);
    cv.toggleChecked(card, ui, 0, row0.replyIndex!);
    const pick1 = cv.multiPickOf(card, ui, 0)!;
    expect(pick1).toEqual({ q: 0, options: [3] });
    const msg1 = decide(card, [pick1]);
    expect(msg1.body).toContain("どの手順で反映しますか？ → 案D：カナリア配信後に切替");
    expect(machine(msg1.body).answers[0]).toMatchObject({ options: [3], labels: ["案D：カナリア配信後に切替"], multi: true, multiBy: "owner" });

    // Also check screen row 2 (which is replyIndex 1 = 案B) -> wire payload stays canonical replyIndex ascending [1, 3]
    const row2 = cv.multiRowsOf(card, 0)[2]!;
    expect(row2.replyIndex).toBe(1);
    cv.toggleChecked(card, ui, 0, row2.replyIndex!);
    const pick2 = cv.multiPickOf(card, ui, 0)!;
    expect(pick2).toEqual({ q: 0, options: [1, 3] });
    const msg2 = decide(card, [pick2]);
    expect(msg2.body).toContain("どの手順で反映しますか？ → 案B：段階ロールアウト, 案D：カナリア配信後に切替");
    expect(machine(msg2.body).answers[0]).toMatchObject({
      options: [1, 3],
      labels: ["案B：段階ロールアウト", "案D：カナリア配信後に切替"],
      multi: true,
      multiBy: "owner",
    });

    // Toggle multi OFF -> first checked row in display order (案D / replyIndex 3, right edge) becomes single selection
    expect(cv.toggleMultiMode(card, ui, 0)).toBe(true);
    expect(cv.multiActive(card, ui, 0)).toBe(false);
    expect(cv.selectedOptionFor(card, ui)!.choice.replyIndex).toBe(3);
    expect(cv.selectedOptionFor(card, ui)!.pick).toEqual({ q: 0, dir: "right" });

    // Toggle multi ON again -> checks [1, 3] restored and order remains [3, 0, 1, 2]
    expect(cv.toggleMultiMode(card, ui, 0)).toBe(true);
    expect(cv.checkedOf(card, ui, 0)).toEqual([1, 3]);
    expect(cv.multiRowsOf(card, 0).map((c) => c.replyIndex)).toEqual([3, 0, 1, 2]);

    // 6-option card with recommended in `more` (index 5) also keeps exact listStepOptions display order
    const sixCard = inboxCard({
      question: "6択から選ぶ",
      options: [{ label: "0" }, { label: "1" }, { label: "2" }, { label: "3" }, { label: "4" }, { label: "5" }],
      recommended: 5,
    });
    expect(cv.multiRowsOf(sixCard, 0).map((c) => c.replyIndex)).toEqual([5, 0, 1, 2, 3, 4]);
    expect(cv.multiRowsOf(sixCard, 0).map((c) => c.replyIndex)).toEqual(cv.listStepOptions(sixCard, 0).map((it) => it.choice.replyIndex));
  });

  test("sequence: the multi pill never replaces a saved comment answer (ON → OFF keeps it)", () => {
    const card = inboxCard({ questions: [{ prompt: "公開日は？", options: [{ label: "今週" }, { label: "来週" }] }, { prompt: "告知先は？", options: [{ label: "ブログ" }, { label: "メール" }, { label: "フォーラム" }] }, { prompt: "旧版は？", options: [{ label: "残す" }, { label: "止める" }] }] });
    const ui = cv.newCardUi();
    ui.picks[0] = { q: 0, dir: "right" };
    ui.step = 1;
    // Owner opted in, checked row 1, unchecked it, then answered the step in words.
    cv.toggleMultiMode(card, ui, 1);
    cv.toggleChecked(card, ui, 1, 1);
    cv.toggleChecked(card, ui, 1, 1);
    cv.toggleChecked(card, ui, 1, 1);
    cv.toggleMultiMode(card, ui, 1);
    const pick: AnswerPick = { q: 1, comment: "自分の言葉の回答" };
    ui.picks[1] = pick;
    ui.selected[1] = pick;
    // Pill ON → OFF without touching a checkbox: the comment answer stays saved and selected.
    cv.toggleMultiMode(card, ui, 1);
    expect(ui.picks[1]).toEqual(pick);
    expect(cv.commentAnswerOf(ui, 1)).toEqual(pick as never);
    cv.toggleMultiMode(card, ui, 1);
    expect(ui.picks[1]).toEqual(pick);
    expect(cv.selectedCommentPick(card, ui)).toEqual(pick as never);
    // A real checkbox press in multi mode does switch the step back to options.
    cv.toggleMultiMode(card, ui, 1);
    cv.toggleChecked(card, ui, 1, 2);
    expect(ui.picks[1]).toEqual({ q: 1, options: [1, 2] });
  });

  test("reconcileAskRound resets multi state on a new ask", () => {
    const card = { ...multiCard(), eventId: "e1" };
    const ui = cv.newCardUi();
    cv.reconcileAskRound(ui, card);
    cv.toggleChecked(card, ui, 0, 0);
    ui.multiOn = [true];
    ui.focus = [2];
    expect(cv.reconcileAskRound(ui, { eventId: "e2" })).toBe(true);
    expect(ui).toMatchObject({ multiOn: [], checked: [], focus: [] });
  });

  test("optionsHead: badge + pill only with 2+ reply options", () => {
    const head = cv.optionsHead(singleCard(), cv.newCardUi()) as unknown as { querySelector: (s: string) => { getAttribute: (k: string) => string | null } | null };
    expect(head).not.toBeNull();
    const pill = head.querySelector("[data-testid=opts-multi-toggle]")!;
    expect(pill.getAttribute("aria-pressed")).toBe("false");
    expect(cv.optionsHead(inboxCard({ question: "進めますか？", options: [{ label: "進める" }] }), cv.newCardUi())).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("theme contrast of the multi controls (all schemes × modes)", () => {
  const css = readFileSync(resolve(import.meta.dir, "../../src/client/styles/10-themes.css"), "utf8");
  const themes = [...css.matchAll(/html\[data-scheme="([a-z]+)"\]\[data-mode="(light|dark)"\]\s*\{([^}]*)\}/g)].map((m) => {
    const vars: Record<string, string> = {};
    for (const v of m[3]!.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) vars[v[1]!] = v[2]!;
    return { name: `${m[1]}-${m[2]}`, vars };
  });
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };
  // [fg, bg, minimum, what]
  const PAIRS: Array<[string, string, number, string]> = [
    ["ink-secondary", "card", 4.5, "badge / pill / empty-CTA label"],
    ["ink-primary", "card", 4.5, "pill label (on)"],
    ["ink-primary", "option-bg", 4.5, "row label"],
    ["ink-primary", "option-selected-bg", 4.5, "checked row label"],
    ["ink-muted", "card", 3, "pill border / empty-CTA ring"],
    ["ink-muted", "option-bg", 3, "checkbox border"],
    ["selected-accent-bar", "card", 3, "pill border (on)"],
    ["cta-bg", "option-selected-bg", 3, "checked box fill"],
    ["cta-bg", "card", 3, "checked box fill in the pill"],
    ["cta-ink", "cta-bg", 3, "check mark"],
  ];
  test("12 themes parsed", () => {
    expect(themes).toHaveLength(12);
  });
  test.each(themes.map((t) => [t.name, t] as const))("%s", (_n, t) => {
    for (const [fg, bg, min, what] of PAIRS) {
      const r = ratio(t.vars[fg]!, t.vars[bg]!);
      if (r < min) throw new Error(`${t.name}: ${what} (${fg} on ${bg}) = ${r.toFixed(2)} < ${min}`);
    }
  });
});
