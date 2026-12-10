// Per-question 「コメントで答える」 answers + immediate-comment questionContext.
// Server: shape validation, Orca message / trailer, GenericInbox + HTTP + MCP payloads (backward compatible).
// Client: card-view sequence comment state (edit / replace / ask-round reset), target snapshots, drawer mode.
// Synthetic data only (Planner #102, Storyteller #155).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPickShape, choiceForPick, resolvePicks, viaFor } from "../../src/shared/answer";
import type { AnswerPick, Card } from "../../src/shared/types";
import { buildDecisionMessage, checkComment, formatCommentMessage, resolveQuestionContext } from "../../src/server/card-core";
import { GenericInbox } from "../../src/server/inbox";
import { OrcaAdapter, type Runner } from "../../src/server/orca-adapter";
import { readableFor, structuredFor, answerSummaryFor } from "../../src/mcp/protocol";

type AskView = Parameters<typeof readableFor>[0];
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { inboxHistoryRecord } from "../../src/server/providers/inbox-provider";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const Q = [
  { prompt: "公開日はいつにしますか？", options: [{ label: "12月20日に公開" }, { label: "1月10日に延期" }] },
  { prompt: "告知はどこで出しますか？", options: [{ label: "ブログとニュースレター" }, { label: "ブログのみ" }, { label: "告知しない" }] },
  { prompt: "旧バージョンの配布はどうしますか？", options: [{ label: "3か月残す" }, { label: "すぐ止める" }] },
];

function seqCard(): Card {
  const box = new GenericInbox({ storePath: null, register: () => null });
  const { ask } = box.create({ agent: "Planner", title: "Harbor Notes v2 リリース計画", questions: Q });
  return box.card(ask.id)!;
}

// ---------------------------------------------------------------------------
describe("answer picks with comment (shared rules)", () => {
  test("shape: exactly one of dir / more / comment; comment non-empty string within limit", () => {
    expect(checkPickShape([{ q: 0, comment: "ok" }])).toBeNull();
    expect(checkPickShape([{ q: 0, comment: "ok", dir: "right" }])).toMatchObject({ ok: false, code: "bad_answers" });
    expect(checkPickShape([{ q: 0, comment: "   \n" }])).toMatchObject({ ok: false, code: "empty_comment" });
    expect(checkPickShape([{ q: 0, comment: 42 }])).toMatchObject({ ok: false, code: "bad_comment" });
    expect(checkPickShape([{ q: 0, comment: "x".repeat(4001) }])).toMatchObject({ ok: false, code: "too_long" });
    expect(checkPickShape([{ q: -1, comment: "x" }])).toMatchObject({ ok: false });
  });

  test("resolve: comment answers only on multi-question cards and real questions", () => {
    const card = seqCard();
    const ok = resolvePicks(card, [{ q: 0, comment: "  12月第3週で  " }, { q: 1, dir: "left" }, { q: 2, dir: "right" }]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.answers[0]).toMatchObject({ q: 0, comment: "12月第3週で", choice: { kind: "reply", label: "12月第3週で", replyIndex: null } });
      expect(ok.answers[1]!.comment).toBeUndefined();
    }
    expect(resolvePicks(card, [{ q: 0, comment: "a" }, { q: 1, dir: "left" }, { q: 5, comment: "x" }])).toMatchObject({ ok: false, code: "bad_answers" });
    expect(resolvePicks(card, [{ q: 0, comment: "a" }, { q: 0, dir: "left" }, { q: 2, dir: "right" }])).toMatchObject({ ok: false });
    const single = { ...card, questions: card.questions.slice(0, 1) };
    expect(resolvePicks(single, [{ q: 0, comment: "a" }])).toMatchObject({ ok: false, code: "bad_answers" });
    expect(choiceForPick(single, { q: 0, comment: "a" })).toBeNull();
    expect(choiceForPick(card, { q: 1, comment: "words" })?.label).toBe("words");
    expect(viaFor([{ q: 0, comment: "a" }, { q: 1, dir: "left" }])).toBe("sequence");
  });
});

// ---------------------------------------------------------------------------
describe("Orca message formatting", () => {
  test("mixed answers: numbered lines, [コメント] marker, multi-line comment indented, trailer via comment", () => {
    const card = { ...seqCard(), eventId: "evt-p102", itemNumber: 102 };
    const built = buildDecisionMessage(card, { cardId: card.id, botName: card.botName, itemNumber: 102, mode: "live", answers: [{ q: 0, comment: "第3週なら大丈夫\n問い合わせ対応を先に" }, { q: 1, dir: "left" }, { q: 2, dir: "right" }] }, "");
    expect(built.body).toContain("1. 公開日はいつにしますか？ → [コメント] 第3週なら大丈夫\n   問い合わせ対応を先に");
    expect(built.body).toContain("2. 告知はどこで出しますか？ → ブログのみ");
    expect(built.body).toContain("3. 旧バージョンの配布はどうしますか？ → 3か月残す");
    expect(built.subject).toContain("[コメント] 第3週なら大丈夫 問い合わせ対応を先に");
    const trailer = JSON.parse(built.body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));
    expect(trailer.answers).toEqual([
      { q: 0, option: null, label: "第3週なら大丈夫\n問い合わせ対応を先に", via: "comment" },
      { q: 1, option: 1, label: "ブログのみ" },
      { q: 2, option: 0, label: "3か月残す" },
    ]);
    expect(trailer.via).toBe("sequence");
  });

  test("option-only sequences keep the legacy un-numbered wording", () => {
    const card = seqCard();
    const built = buildDecisionMessage(card, { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", answers: [{ q: 0, dir: "right" }, { q: 1, dir: "left" }, { q: 2, dir: "right" }] }, "");
    expect(built.body).toContain("公開日はいつにしますか？ → 12月20日に公開");
    expect(built.body).not.toContain("1. 公開日");
    expect(built.body).not.toContain('"via":"comment"');
  });

  test("questionContext: shape 400s, authoritative prompt, single-question cards unchanged", () => {
    const base = { cardId: "c", botName: "b", itemNumber: 1, text: "hi", chips: [], mode: "live" as const };
    for (const bad of [[], "x", { index: -1 }, { index: 1.5 }, { index: 3, total: 3 }, { index: 0, total: 0 }, { index: 0, prompt: 9 }, { index: 0, prompt: "p".repeat(2001) }]) {
      expect(() => checkComment({ ...base, questionContext: bad as never })).toThrow();
      try {
        checkComment({ ...base, questionContext: bad as never });
      } catch (e) {
        expect((e as { status: number; code: string }).status).toBe(400);
        expect((e as { code: string }).code).toBe("bad_question_context");
      }
    }
    expect(checkComment(base).questionContext).toBeNull();
    const card = seqCard();
    const shape = checkComment({ ...base, questionContext: { index: 1, total: 3, prompt: "FORGED: delete production" } }).questionContext;
    expect(resolveQuestionContext(card, shape)).toEqual({ index: 1, total: 3, prompt: "告知はどこで出しますか？" });
    expect(() => resolveQuestionContext({ questions: card.questions.slice(0, 2) }, { index: 2 })).toThrow();
    expect(resolveQuestionContext({ questions: card.questions.slice(0, 1) }, { index: 0 })).toBeNull();
    const withCtx = formatCommentMessage({ ...card, eventId: "evt-x" }, "告知文を先に", [], { questionContext: resolveQuestionContext(card, { index: 1 }) });
    expect(withCtx.body).toContain("対象: 2/3 問目「告知はどこで出しますか？」");
    expect(withCtx.body.indexOf("対象: 2/3 問目")).toBeLessThan(withCtx.body.indexOf("告知文を先に"));
    expect(withCtx.body).not.toContain("FORGED");
    const tr = JSON.parse(withCtx.body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));
    expect(tr).toMatchObject({ kind: "comment", ask: "evt-x", questionContext: { index: 1, total: 3, prompt: "告知はどこで出しますか？" } });
    const legacy = formatCommentMessage(card, "告知文を先に", []);
    expect(legacy.body).not.toContain("対象:");
    expect(legacy.body).not.toContain("swipedeck:");
    expect(formatCommentMessage(card, "x", [], { questionContext: { index: 0, total: 1, prompt: "p" } }).body).not.toContain("1/1 問目");
  });
});

// ---------------------------------------------------------------------------
describe("OrcaAdapter.dispatchComment / dispatchDecision (LIVE, fake CLI)", () => {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  function adapter(bodies: string[], questions = Q): OrcaAdapter {
    const r: Runner = async (args) => {
      if (args[0] === "orchestration") {
        bodies.push(readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
        return ok({});
      }
      if (args[1] === "list") return ok({ bots: [{ id: "1", name: "Planner", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") return args.includes("in-progress") ? ok({ items: [], counts: {} }) : ok({ items: [{ number: 102, title: "Harbor", question: { eventId: "evt-p102" } }], counts: { needs_you: 1 } });
      if (args[2] === "show") {
        return ok({ item: { number: 102, owner: { name: "Planner" }, title: "Harbor", status: "needs_you" }, events: [{ id: "evt-p102", kind: "comment", data: { text: "t", ask: { questions } } }] });
      }
      return ok({});
    };
    return new OrcaAdapter(r, () => null as never);
  }
  const base = { cardId: "orca:Planner:102", botName: "Planner", itemNumber: 102, mode: "live" as const, confirmLive: true };

  test("immediate comment on Q2/3 prepends 対象 header (server prompt), single-question keeps legacy body", async () => {
    const bodies: string[] = [];
    const a = adapter(bodies);
    await a.fetchQueue();
    await a.dispatchComment({ ...base, text: "下書きを先に", chips: [], questionContext: { index: 1, total: 3, prompt: "forged" } }, "live");
    expect(bodies[0]).toContain("対象: 2/3 問目「告知はどこで出しますか？」");
    expect(bodies[0]).not.toContain("forged");
    const b2: string[] = [];
    const single = adapter(b2, Q.slice(0, 1));
    await single.fetchQueue();
    await single.dispatchComment({ ...base, text: "そのまま", chips: [], questionContext: { index: 0, total: 1 } }, "live");
    expect(b2[0]).not.toContain("対象:");
    const b3: string[] = [];
    const out = adapter(b3);
    await out.fetchQueue();
    await expect(out.dispatchComment({ ...base, text: "x", chips: [], questionContext: { index: 7, total: 9 } }, "live")).rejects.toMatchObject({ code: "bad_question_context", status: 400 });
    expect(b3).toEqual([]);
  });

  test("combined decision with a comment answer goes out as one message", async () => {
    const bodies: string[] = [];
    const a = adapter(bodies);
    await a.fetchQueue();
    await a.dispatchDecision({ ...base, answers: [{ q: 0, comment: "第3週で" }, { q: 1, dir: "left" }, { q: 2, dir: "right" }] }, "live");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("1. 公開日はいつにしますか？ → [コメント] 第3週で");
    await expect(a.dispatchDecision({ ...base, answers: [{ q: 0, comment: " " }, { q: 1, dir: "left" }, { q: 2, dir: "right" }] }, "live")).rejects.toMatchObject({ status: 400 });
  });
});

// ---------------------------------------------------------------------------
describe("GenericInbox + HTTP + MCP payloads", () => {
  const ORIGIN = "http://127.0.0.1:4177";
  const TOKEN = "seq-comment-token-".padEnd(48, "k");
  let dir: string;
  let app: App;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-seqc-")));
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
  async function newAsk(questions = Q): Promise<{ id: string; cardId: string; itemNumber: number }> {
    const r = await inbox("POST", "/api/inbox/asks", { agent: "Planner", title: "Harbor Notes v2", questions });
    expect(r.status).toBe(201);
    return (await r.json()) as never;
  }
  const target = (a: { cardId: string; itemNumber: number }) => ({ cardId: a.cardId, botName: "Planner", itemNumber: a.itemNumber, mode: "live", confirmLive: true });

  test("mixed option + comment answers settle with structured comment entries", async () => {
    const a = await newAsk();
    const bad = await post("/api/decide", { ...target(a), answers: [{ q: 0, comment: "  " }, { q: 1, dir: "left" }, { q: 2, dir: "right" }] });
    expect(bad.status).toBe(400);
    const badQ = await post("/api/decide", { ...target(a), answers: [{ q: 0, comment: "x" }, { q: 1, dir: "left" }, { q: 7, comment: "y" }] });
    expect(badQ.status).toBe(400);
    const r = await post("/api/decide", { ...target(a), answers: [{ q: 0, comment: "12月の第3週で" }, { q: 1, dir: "left" }, { q: 2, dir: "right" }] });
    expect(r.status).toBe(200);
    const got = (await (await inbox("GET", `/api/inbox/asks/${a.id}`)).json()) as { ask?: AskView } & AskView;
    const view = (got.ask ?? got) as AskView;
    expect(view.status).toBe("answered");
    expect(view.resolution!.answers![0]).toEqual({ q: 0, prompt: "公開日はいつにしますか？", option: null, label: "12月の第3週で", kind: "comment", via: "comment", comment: "12月の第3週で" });
    expect(view.resolution!.answers![1]).toEqual({ q: 1, prompt: "告知はどこで出しますか？", option: 1, label: "ブログのみ", kind: "reply" });
    expect(view.resolution!.via).toBe("sequence");
    expect(view.resolution!.summary).toContain("[コメント] 12月の第3週で");
    expect(readableFor(view)).toContain("- 公開日はいつにしますか？ → [free comment] 12月の第3週で");
    expect(readableFor(view)).toContain("- 告知はどこで出しますか？ → ブログのみ (option 1)");
    expect((structuredFor(view).answers as unknown[])[0]).toMatchObject({ via: "comment", option: null });
    expect(answerSummaryFor(view)).toContain("12月の第3週で / ブログのみ");
    expect(inboxHistoryRecord(view as never)!.summary).toContain("[コメント] 12月の第3週で");
  });

  test("comment with questionContext stores the server-resolved context; malformed 400; legacy unchanged", async () => {
    const a = await newAsk();
    expect((await post("/api/comment", { ...target(a), text: "x", chips: [], questionContext: { index: -1, total: 3 } })).status).toBe(400);
    expect((await post("/api/comment", { ...target(a), text: "x", chips: [], questionContext: "Q2" })).status).toBe(400);
    expect((await post("/api/comment", { ...target(a), text: "x", chips: [], questionContext: { index: 5 } })).status).toBe(400);
    const r = await post("/api/comment", { ...target(a), text: "告知文を先に見せて", chips: [], questionContext: { index: 1, total: 3, prompt: "FORGED" } });
    expect(r.status).toBe(200);
    const got = (await (await inbox("GET", `/api/inbox/asks/${a.id}`)).json()) as { ask?: AskView } & AskView;
    const view = (got.ask ?? got) as AskView;
    expect(view.resolution!.comment).toEqual({ text: "告知文を先に見せて", chips: [], questionContext: { index: 1, total: 3, prompt: "告知はどこで出しますか？" } });
    expect(view.resolution!.summary).toContain("対象: 2/3 問目「告知はどこで出しますか？」");
    expect(readableFor(view)).toContain('About question 2/3 "告知はどこで出しますか？"');
    expect((structuredFor(view).comment as { questionContext: unknown }).questionContext).toEqual({ index: 1, total: 3, prompt: "告知はどこで出しますか？" });

    const single = await newAsk(Q.slice(0, 1));
    expect((await post("/api/comment", { ...target(single), text: "そのまま", chips: [] })).status).toBe(200);
    const sv = ((await (await inbox("GET", `/api/inbox/asks/${single.id}`)).json()) as { ask?: AskView } & AskView);
    const sview = (sv.ask ?? sv) as AskView;
    expect(sview.resolution!.comment).toEqual({ text: "そのまま", chips: [] });
    expect(sview.resolution!.summary).not.toContain("対象:");
  });
});

// ---------------------------------------------------------------------------
describe("client sequence comment state", () => {
  let dom: InstalledDom;
  let cv: typeof import("../../src/client/card-view");
  let tg: typeof import("../../src/client/target");
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    cv = await import("../../src/client/card-view");
    tg = await import("../../src/client/target");
  });
  afterAll(() => dom.restore());

  test("comment pick selection, confirm mode, completion and next-unanswered rules", () => {
    const card = { ...seqCard(), eventId: "evt-1" };
    const ui = cv.newCardUi();
    cv.reconcileAskRound(ui, card);
    expect(cv.offersAnswerComment(card)).toBe(true);
    expect(cv.offersAnswerComment({ ...card, questions: card.questions.slice(0, 1), kind: "multi" })).toBe(false);
    const pick: AnswerPick = { q: 0, comment: "第3週で" };
    ui.picks[0] = pick;
    ui.selected[0] = pick;
    expect(cv.selectedCommentPick(card, ui)).toEqual(pick as never);
    expect(cv.selectedOptionFor(card, ui)).toBeNull();
    expect(cv.confirmModeFor(card, ui)).toBe("next");
    expect(cv.completesAllWith(card, ui, 1)).toBe(false);
    expect(cv.nextUnansweredStep(card, ui, 0)).toBe(1);
    // Picking an option for the step replaces the comment cleanly.
    ui.selected[0] = { q: 0, dir: "left" };
    expect(cv.selectedCommentPick(card, ui)).toBeNull();
    expect(cv.selectedOptionFor(card, ui)?.choice.label).toBe("1月10日に延期");
    ui.picks[0] = { q: 0, dir: "left" };
    expect(cv.commentAnswerOf(ui, 0)).toBeNull();
    // Last step answered by comment: tap to send.
    ui.picks[1] = { q: 1, dir: "right" };
    ui.step = 2;
    ui.picks[2] = { q: 2, comment: "半年残す" };
    ui.selected[2] = ui.picks[2];
    expect(cv.confirmModeFor(card, ui)).toBe("tap");
    expect(cv.completesAllWith(card, ui, 2)).toBe(true);
    expect(cv.nextUnansweredStep(card, ui, 2)).toBeNull();
    // A new ask on the same card id resets picks (comment answers included) and per-question drafts.
    ui.answerDrafts = [{ note: "", draftNote: "old" }];
    expect(cv.reconcileAskRound(ui, { eventId: "evt-2" })).toBe(true);
    expect(ui).toMatchObject({ step: 0, picks: [], selected: [], answerDrafts: [] });
  });

  test("target snapshot freezes the question; questionContext only for 2+ questions", () => {
    const card = { ...seqCard(), eventId: "evt-1" };
    const snap = tg.withQuestion(tg.snapshotOf(card), card, 1);
    expect(snap.question).toEqual({ index: 1, total: 3, prompt: "告知はどこで出しますか？" });
    expect(Object.isFrozen(snap)).toBe(true);
    expect(tg.questionContextOf(snap)).toEqual({ index: 1, total: 3, prompt: "告知はどこで出しますか？" });
    const single = { ...card, questions: card.questions.slice(0, 1) };
    const s1 = tg.withQuestion(tg.snapshotOf(single), single, 0);
    expect(s1.question).toBeUndefined();
    expect(tg.questionContextOf(s1)).toBeUndefined();
    expect(tg.targetStatus(snap, [card])).toBe("live");
    expect(tg.targetStatus(snap, [{ ...card, eventId: "evt-2" }])).toBe("changed");
  });

  test("drawer answer mode: step pill, CTA by progress, empty blocked, stale blocks + keeps words", async () => {
    const drawerMod = await import("../../src/client/voice-drawer");
    const mk = (tag: string) => document.createElement(tag) as unknown as MiniElement;
    const els = { backdrop: mk("div"), drawer: mk("div"), target: mk("p"), chips: mk("div"), input: mk("textarea"), voiceBtn: mk("button"), voiceText: mk("span"), voiceStatus: mk("span"), noteSave: mk("button"), noteClear: mk("button"), send: mk("button"), close: mk("button"), stale: mk("div"), title: mk("h2"), label: mk("label") };
    els.backdrop.hidden = true;
    const submits: string[] = [];
    const d = new drawerMod.VoiceDrawer(els as unknown as import("../../src/client/voice-drawer").DrawerEls, (s) => {
      submits.push(s.text);
      return true;
    }, () => {}, undefined, undefined, null);
    const card = { ...seqCard(), eventId: "evt-1" };
    const slot = { note: "" };
    const sink: { note: string; draftNote?: string } = { note: "" };
    d.open(tg.withQuestion(tg.snapshotOf(card), card, 0), slot, { answer: { final: false }, staleSink: sink });
    expect(d.mode).toBe("answer");
    expect(els.drawer.dataset.mode).toBe("answer");
    expect(els.send.textContent).toBe("この問いに確定して次へ");
    expect(els.title.textContent).toBe("コメントで答える");
    expect(els.noteSave.hidden).toBe(true);
    expect(els.target.querySelector("[data-testid=target-pill-step]")!.textContent).toBe("1/3 問目");
    expect(els.send.disabled).toBe(true);
    els.input.value = "   ";
    els.input.dispatchEvent(new (globalThis as unknown as { CustomEvent: new (t: string) => Event }).CustomEvent("input") as never);
    expect(els.send.disabled).toBe(true);
    els.input.value = "第3週で";
    els.input.dispatchEvent(new (globalThis as unknown as { CustomEvent: new (t: string) => Event }).CustomEvent("input") as never);
    expect(els.send.disabled).toBe(false);
    d.setTargetStatus("changed");
    expect(els.send.disabled).toBe(true);
    els.send.click();
    expect(submits).toEqual([]);
    expect(els.input.value).toBe("第3週で");
    d.close();
    expect(sink.draftNote).toBe("第3週で");

    d.open(tg.withQuestion(tg.snapshotOf(card), card, 2), { note: "半年" }, { answer: { final: true } });
    expect(els.send.textContent).toBe("全問まとめて送信");
    expect(els.input.value).toBe("半年");
    els.send.click();
    expect(submits).toEqual(["半年"]);

    // Plain comment mode afterwards restores the regular CTA and memo button.
    d.open(card, { note: "" });
    expect(d.mode).toBe("comment");
    expect(els.send.textContent).toBe("コメントで返信して次へ");
    expect(els.noteSave.hidden).toBe(false);
  });
});
