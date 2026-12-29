// Question gate, card-level rules: an address the phone cannot open, and an attached Markdown file.
// One condition per test, so a failure names the condition that broke. Every text is made up.

import { describe, expect, test } from "bun:test";
import { createMcpHandler } from "../../src/mcp/protocol";
import { createApp } from "../../src/server/index";
import type { Card } from "../../src/shared/types";
import { askAttachments, OrcaAdapter, type RawEvent, type Runner } from "../../src/server/orca-adapter";
import { QuestionGate, QuestionGateError } from "../../src/server/question-gate";
import { evaluateQuestionGate, isMarkdownAttachment, type GateAttachment, type GateInput } from "../../src/shared/question-gate";
import { readFileSync } from "node:fs";

const card = (context: string, over: Partial<GateInput> = {}): GateInput => ({
  title: "一覧の更新",
  context,
  questions: [{ prompt: "この内容で完了にしてよいですか?", options: [{ label: "完了にする" }, { label: "直す" }] }],
  hasMedia: false,
  links: [],
  ...over,
});
const trips = (i: GateInput) => evaluateQuestionGate(i).some((f) => f.rule === "unreachable_url");

const FIX_C =
  "スマホ実機から開けないローカル URL（127.0.0.1 / localhost）またはポート省略表記（例: :7443）が含まれ、到達可能な https:// URL がありません。スマホから直接開ける完全な https:// URL（Tailscale HTTPS 等）と新版の見分け方・再読み込み手順を添えるか、設定例ならバッククォート（`...`）で囲んで出し直してください。";
const FIX_D =
  "スマホの SwipeDuck では .md ファイルを直接開けません。図解はモバイル表示できる PNG 画像に変換するか、要点をカード本文へ記載して出し直してください。";

describe("unreachable_url: every spelling of an address the phone cannot open", () => {
  for (const address of [
    "http://127.0.0.1:4177", "https://127.0.0.1:7443", "http://localhost:3000/a", "https://localhost:8746", "http://[::1]:4177", "https://[::1]",
    "http://0.0.0.0:4177", "https://0.0.0.0:4177", "127.0.0.1:4177", "localhost:4177", ":7443", ":4177", ":8746", ":12345", "HTTP://LOCALHOST:3000",
    "https://user@127.0.0.1:7443", "http://app.localhost:3000",
  ]) test(`stops: ${address}`, () => expect(trips(card(`スマホで確認してください ${address}`))).toBe(true));

  const stops: Array<[string, GateInput]> = [
    ["brackets around the port", card("実機確認をお願いします（:7443）")],
    ["Japanese right after the port", card("実機確認をお願いします。 :7443 を開けます")],
    ["full-width colon", card("実機確認をお願いします ：7443")],
    ["bold port", card("プレビューを確認してください **:7443**")],
    ["the word port before it", card("プレビューを確認してください ポート:7443")],
    ["the address itself is to be opened", card("http://127.0.0.1:4177 を開いてください")],
    ["a preview heading", card("プレビュー: http://localhost:3000")],
    ["a Markdown link", card("[プレビュー](http://localhost:3000)")],
    ["a preview heading on the line above", card("確認用 URL\nhttp://localhost:3000")],
    ["is this screen all right", card("http://localhost:3000", { questions: [{ prompt: "この画面で完了にしてよいですか?", options: [] }] })],
    ["a choice about looks", card("http://localhost:3000", { questions: [{ prompt: "どのレイアウトにしますか?", options: [{ label: "A" }, { label: "B" }] }] })],
    ["only in the title", card("", { title: "画面確認 http://localhost:3000" })],
    ["only in an option", card("画面を確認してください", { questions: [{ prompt: "どうですか?", options: [{ label: "OK", explanation: "localhost:3000" }] }] })],
    ["only as a link", card("画面を確認してください", { links: ["http://localhost:3000/"] })],
    ["a card without questions", card("画面を確認してください :7443", { questions: [] })],
    ["a picture does not make the address open", card("画面を確認してください :7443", { hasMedia: true })],
    ["loopback over https does not count as reachable", card("画面を確認してください :7443 https://127.0.0.1:7443")],
    ["localhost over https does not count as reachable", card("画面を確認してください :7443 https://localhost:8746")],
    ["plain http does not count as reachable", card("画面を確認してください :7443 http://preview.example.test")],
    ["the words https:// alone do not count as reachable", card("画面を確認してください :7443 (https:// は後で)")],
    ["English: open it on your phone", card("Please open http://localhost:3000 on your phone")],
    ["English: check the preview", card("Please check the preview at localhost:3000")],
    ["English: preview link", card("Preview: http://127.0.0.1:4177")],
    ["a reachable https URL only in inline code", card("画面を確認してください :7443 `https://preview.example.test`")],
    ["a reachable https URL only in a fenced block", card("画面を確認してください http://localhost:3000\n```\nhttps://preview.example.test\n```")],
    ["a reachable https URL only in a tilde fence", card("画面を確認してください :7443\n~~~\nhttps://preview.example.test\n~~~")],
    ["no screen wording needed: a backend setting", card("API の接続先を localhost:8080 から 0.0.0.0:8080 へ変えます")],
    ["no screen wording needed: a port in a backend question", card("リバースプロキシの待ち受けを :8443 にします")],
    ["no screen wording needed: a preview environment's database", card("プレビュー環境の DB 接続先を localhost:5432 にします")],
    ["no screen wording needed: API access", card("API から localhost:6379 にアクセスできるようにします")],
    ["no screen wording needed: a check that is already done", card("画面は確認済みです。Redis は localhost:6379 です")],
    ["no screen wording needed: a check reported in the past tense", card("ブラウザで確認しました。Redis は localhost:6379 です")],
    ["no screen wording needed: a check that is not needed", card("画面の確認は不要です。Redis は localhost:6379 です")],
    ["no screen wording needed: screen sharing", card("画面共有のサーバーは localhost:3478 です")],
    ["no screen wording needed: English backend talk", card("The worker connects to localhost:6379 and I tested the queue")],
    ["bare URL on a line of its own", card("スマホで次の URL を開いてください。\nhttp://localhost:3000")],
    ["URL glued to Japanese", card("スマホでhttp://localhost:3000を開いてください")],
    ["a config question without backticks", card("サーバー間通信の API 接続先 URL を確認してください。開発環境は http://localhost:8080/api のままでよいですか？")],
    ["a bare port in a plain sentence", card("確認は :7443 です")],
  ];
  for (const [name, i] of stops) test(`stops: ${name}`, () => expect(trips(i)).toBe(true));
});

describe("unreachable_url: lets through", () => {
  const passes: Array<[string, GateInput]> = [
    ["a reachable https URL beside it", card("画面を確認してください https://preview.example.test （手元では http://127.0.0.1:4177）")],
    ["a reachable https URL in a link", card("画面を確認してください :7443", { links: ["https://preview.example.test/"] })],
    ["the port of a reachable URL", card("画面を確認してください https://example.com:7443")],
    ["the port of a plain host name", card("画面を確認してください preview.example.test:7443")],
    ["a fenced block", card("画面を確認してください\n```\nhttp://127.0.0.1:4177\n:7443\n```")],
    ["a tilde fence", card("画面を確認してください\n~~~sh\ncurl http://localhost:3000\n~~~")],
    ["a fence that is never closed", card("画面を確認してください\n```\nhttp://127.0.0.1:4177")],
    ["inline code", card("画面を確認してください。`http://127.0.0.1:4177` は使いません")],
    ["a port in inline code", card("画面を確認してください。`:7443` は使いません")],
    ["triple backticks on one line", card("画面を確認してください ```http://localhost:3000```")],
    ["a line number after inline code", card("画面を確認してください `index.ts`:1234")],
    ["a time", card("画面を確認してください 12:30 と 23:00")],
    ["a time with seconds", card("画面を確認してください 12:30:4500")],
    ["an aspect ratio", card("画面を確認してください 16:9")],
    ["CSS pseudo-classes", card("画面を確認してください :hover と :active")],
    ["a number after a label", card("画面を確認してください 件数:1234")],
    ["an amount", card("画面を確認してください 金額 :5000円")],
    ["a date", card("画面を確認してください 日付 :2026/12/28")],
    ["a six-digit number", card("画面を確認してください :123456")],
    ["a three-digit number", card("画面を確認してください :443")],
    ["a host that only starts like localhost", card("画面を確認してください http://localhost.example.test:3000")],
    ["a host that only ends like loopback", card("画面を確認してください http://127.0.0.1.example.test")],
    ["a database address", card("DB は postgres://localhost:5432 のままです")],
    ["a preview request without any address", card("画面を確認してください")],
    ["a backend setting in inline code", card("API の接続先を `localhost:8080` から `0.0.0.0:8080` へ変えます")],
    ["a backend URL in inline code", card("開発環境は `http://localhost:8080/api` のままでよいですか？")],
    ["a bare port in inline code, no screen wording", card("待ち受けを `:7443` にします")],
    ["a local URL in a fenced block, no screen wording", card("設定例です\n```\nhttp://127.0.0.1:4177\n```")],
    ["a reachable https URL beside a local one, no screen wording", card("Redis は localhost:6379 です。公開は https://preview.example.test です")],
    ["a plain https URL beside a local one", card("画面を確認してください http://localhost:3000 https://preview.example.test")],
    ["a plain https URL beside a bare port", card("画面を確認してください :7443 https://preview.example.test")],
    ["a time, a ratio and a pseudo-class together", card("12:30 と 23:00 と 16:9 と :hover")],
    ["code sent in its own field", { ...card("画面を確認してください\nhttp://localhost:3000"), prose: "画面を確認してください" }],
  ];
  for (const [name, i] of passes) test(name, () => expect(trips(i)).toBe(false));

  test("stays fast on long hostile text", () => {
    const started = performance.now();
    for (const s of ["画面 ", "`", "画面の", "https://", "localhost:", ":7443 ", "a.", "check the "]) trips(card(s.repeat(20_000) + " :7443"));
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});

describe("markdown_attachment", () => {
  const stops: Array<[string, GateAttachment]> = [
    [".md", { path: "/tmp/a/plan.md" }], [".MD", { path: "/tmp/a/plan.MD" }], [".Md", { path: "/tmp/a/plan.Md" }],
    [".markdown", { path: "/tmp/a/plan.markdown" }], [".MARKDOWN", { path: "/tmp/a/plan.MARKDOWN" }],
    ["file://", { path: "file:///tmp/a/plan.md" }], ["query and fragment", { path: "doc.md?raw=1#s1" }],
    ["URL with query and fragment", { path: "https://example.com/doc.md?raw=1#s1" }], ["URL whose query names a picture", { path: "https://example.com/doc.md?i=a.png" }],
    ["MIME type", { path: "/tmp/a/plan", mime: "text/markdown" }], ["MIME type with a charset", { path: "/tmp/a/plan", mime: "Text/Markdown; charset=utf-8" }],
    ["data URL", { path: "data:text/markdown;base64,IyBh" }], ["name of a file without an ending", { path: "/tmp/a/3f2a", name: "plan.md" }],
  ];
  for (const [name, a] of stops) test(`stops: ${name}`, () => expect(isMarkdownAttachment(a)).toBe(true));

  for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "svg", "mp4", "webm", "pdf"])
    test(`lets through: .${ext}`, () => expect(isMarkdownAttachment({ path: `/tmp/a/shot.${ext}` })).toBe(false));
  const passes: Array<[string, GateAttachment]> = [
    ["readme-md.png", { path: "/tmp/readme-md.png" }], ["foo.md.png", { path: "/tmp/foo.md.png" }], ["cmd_output.webp", { path: "/tmp/cmd_output.webp" }],
    ["a folder named like Markdown", { path: "/tmp/notes.md/shot.png" }], ["a URL query that names Markdown", { path: "https://example.com/a.png?from=b.md" }],
    ["a # in a local picture's name", { path: "/tmp/notes.md#1.png" }], ["a picture titled README.md", { path: "/tmp/a.png", name: "README.md" }], ["cmd", { path: "/tmp/cmd" }],
  ];
  for (const [name, a] of passes) test(`lets through: ${name}`, () => expect(isMarkdownAttachment(a)).toBe(false));

  test("a file name in the text is not an attachment", () =>
    expect(evaluateQuestionGate(card("README.md と SKILL.md を直しました"))).toEqual([]));
  test("a link to a Markdown page is not an attachment", () =>
    expect(evaluateQuestionGate(card("", { links: ["https://example.com/README.md"] }))).toEqual([]));
  test("one Markdown file among pictures is enough", () =>
    expect(evaluateQuestionGate(card("", { attachments: [{ path: "/a.png" }, { path: "/b.md" }] }))).toEqual([{ rule: "markdown_attachment", questions: [] }]));
  test("applies to a card without questions", () =>
    expect(evaluateQuestionGate(card("", { questions: [], attachments: [{ path: "/b.md" }] }))).toEqual([{ rule: "markdown_attachment", questions: [] }]));
});

describe("the fixed wording", () => {
  test("unreachable_url", () => expect(new QuestionGateError([{ rule: "unreachable_url", questions: [] }], []).message).toContain(`直し方: ${FIX_C}\n`));
  test("markdown_attachment", () => expect(new QuestionGateError([{ rule: "markdown_attachment", questions: [] }], []).message).toContain(`直し方: ${FIX_D}\n`));
});

describe("HTTP inbox and MCP", () => {
  const TOKEN = "gate-wave1-inbox-token-0123456789";
  const app = () => createApp({
    token: "ui-token", inboxToken: TOKEN, inboxStorePath: null, providers: "inbox", liveEnabled: true, demoMode: false, lexiconPath: null, questionGateEnabled: true,
    runner: async () => { throw new Error("the Orca CLI must not run in this test"); },
  });
  const post = (a: ReturnType<typeof app>, body: unknown) => a.fetch(new Request("http://127.0.0.1:4177/api/inbox/asks", {
    method: "POST", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const ask = { agent: "demo", title: "一覧の更新", question: "この内容で完了にしてよいですか?", options: [{ label: "完了にする" }, { label: "直す" }] };
  const rulesOf = async (r: Response) => ((await r.json()) as { gate: { rules: string[] } }).gate.rules;

  test("a local preview address is refused", async () => {
    const r = await post(app(), { ...ask, context: "スマホで確認してください http://127.0.0.1:4177" });
    expect(r.status).toBe(422);
    expect(await rulesOf(r)).toEqual(["unreachable_url"]);
  });
  test("the same address inside the code field is accepted", async () => {
    expect((await post(app(), { ...ask, context: "画面を確認してください", code: [{ label: "起動", content: "open http://127.0.0.1:4177" }] })).status).toBe(201);
  });
  test("a config question with the address in inline code is accepted", async () => {
    expect((await post(app(), { ...ask, context: "サーバー間通信の API 接続先 URL を確認してください。開発環境は `http://localhost:8080/api` のままでよいですか？" })).status).toBe(201);
  });
  test("the same config question without backticks is refused", async () => {
    const r = await post(app(), { ...ask, context: "サーバー間通信の API 接続先 URL を確認してください。開発環境は http://localhost:8080/api のままでよいですか？" });
    expect(r.status).toBe(422);
    expect(await rulesOf(r)).toEqual(["unreachable_url"]);
  });
  test("a bare URL on a line of its own is refused", async () => {
    expect((await post(app(), { ...ask, context: "スマホで次の URL を開いてください。\nhttp://localhost:3000" })).status).toBe(422);
  });
  test("a bare port in a plain sentence is refused", async () => {
    expect((await post(app(), { ...ask, context: "確認は :7443 です" })).status).toBe(422);
  });
  test("a bare port in inline code is accepted", async () => {
    expect((await post(app(), { ...ask, context: "待ち受けは `:7443` です" })).status).toBe(201);
  });
  test("a local address in a fenced block is accepted", async () => {
    expect((await post(app(), { ...ask, context: "起動例\n```\nopen http://127.0.0.1:4177\n```" })).status).toBe(201);
  });
  test("a time, a ratio and a pseudo-class are accepted", async () => {
    expect((await post(app(), { ...ask, context: "12:30 に 16:9 の :hover を直しました" })).status).toBe(201);
  });
  test("a fake https://localhost:8746 is refused", async () => {
    expect((await post(app(), { ...ask, context: "確認は https://localhost:8746 です" })).status).toBe(422);
  });
  test("a fake https://127.0.0.1:7443 is refused", async () => {
    expect((await post(app(), { ...ask, context: "確認は https://127.0.0.1:7443 です" })).status).toBe(422);
  });
  test("a local address beside a reachable https URL only in a fenced block is refused", async () => {
    const r = await post(app(), { ...ask, context: "手元は http://localhost:3000\n```\nhttps://preview.example.test\n```" });
    expect(r.status).toBe(422);
    expect(await rulesOf(r)).toEqual(["unreachable_url"]);
  });
  test("a bare port beside a reachable https URL only in inline code is refused", async () => {
    expect((await post(app(), { ...ask, context: "確認は :7443 `https://preview.example.test` です" })).status).toBe(422);
  });
  test("a local address beside a reachable https URL is accepted", async () => {
    expect((await post(app(), { ...ask, context: "手元は http://localhost:3000、スマホは https://preview.example.test です" })).status).toBe(201);
  });
  test("the second send of the same local address is not refused again", async () => {
    const a = app();
    const body = { ...ask, context: "スマホで確認 http://localhost:3000" };
    expect((await post(a, body)).status).toBe(422);
    expect((await post(a, body)).status).toBe(201);
  });
  test("a local address glued to Japanese text is refused", async () => {
    const r = await post(app(), { ...ask, context: "スマホでhttp://localhost:3000を開いてください" });
    expect(r.status).toBe(422);
    expect(await rulesOf(r)).toEqual(["unreachable_url"]);
  });
  test("a local address followed by a space and Japanese text is refused", async () => {
    expect((await post(app(), { ...ask, context: "スマホでhttp://localhost:3000 を開いてください" })).status).toBe(422);
  });
  test("a host without a scheme: [::1]:3000 is refused", async () => {
    expect((await post(app(), { ...ask, context: "画面を確認してください [::1]:3000" })).status).toBe(422);
  });
  test("a host without a scheme: 0.0.0.0:3000 is refused", async () => {
    expect((await post(app(), { ...ask, context: "画面を確認してください 0.0.0.0:3000" })).status).toBe(422);
  });
  test("a Markdown file is refused", async () => {
    const r = await post(app(), { ...ask, media: [{ path: "/tmp/none/plan.md" }] });
    expect(r.status).toBe(422);
    expect(await rulesOf(r)).toEqual(["markdown_attachment"]);
  });
  test("a Markdown MIME type is refused", async () => {
    expect(await rulesOf(await post(app(), { ...ask, media: [{ path: "/tmp/none/plan", mime: "text/markdown" }] }))).toEqual(["markdown_attachment"]);
  });
  test("a picture is accepted", async () => {
    expect((await post(app(), { ...ask, media: [{ path: "/tmp/none/foo.md.png" }] })).status).toBe(201);
  });
  test("MCP ask_owner answers sent_back", async () => {
    const a = app();
    const handler = createMcpHandler({
      baseUrl: "http://127.0.0.1:4177", readToken: () => TOKEN, version: "0",
      fetch: ((url: string | URL | Request, init?: RequestInit) => {
        const req = new Request(url as string, init);
        const headers = new Headers(req.headers);
        headers.set("host", "127.0.0.1:4177");
        return a.fetch(new Request(req, { headers }));
      }) as typeof fetch,
    });
    const res = (await handler.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_owner", arguments: { ...ask, media: [{ path: "/tmp/none/plan.md" }], wait: false } } })) as
      { result: { structuredContent: { status: string; gate: { rules: string[] } }; content: Array<{ text: string }> } };
    expect(res.result.structuredContent.status).toBe("sent_back");
    expect(res.result.structuredContent.gate.rules).toEqual(["markdown_attachment"]);
    expect(res.result.content[0]!.text).toContain(FIX_D);
  });
});

describe("Orca", () => {
  const question = { prompt: "この内容で完了にしてよいですか?", options: [{ label: "完了にする" }, { label: "直す" }] };
  const askEvent = (data: Partial<NonNullable<RawEvent["data"]>> = {}, context = ""): RawEvent => ({ id: "e9", kind: "comment", at: 2_000_000, data: { ...data, ask: { context, questions: [question] } } });

  async function read(events: RawEvent[]) {
    const sent: string[] = [];
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const item = { number: 7, title: "Sample item", status: "needs-you", owner: { name: "DemoBot" } };
    const runner: Runner = async (args) => {
      const cmd = args.slice(0, 3).join(" ");
      if (cmd.startsWith("bot list")) return ok({ bots: [{ id: "b1", name: "DemoBot", paused: false }] });
      if (cmd === "bot item list") return ok(args.join(" ").includes("needs-you") ? { items: [item], counts: { needs_you: 1, in_progress: 0 } } : { items: [] });
      if (cmd === "bot item show") return ok({ item, events });
      if (cmd.startsWith("orchestration send")) {
        sent.push(readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
        return ok({});
      }
      return ok({ worktrees: [], items: [] });
    };
    const adapter = new OrcaAdapter(runner, () => null, { gate: new QuestionGate({ path: null, defaultEnabled: true, now: () => 1_000_000 }), now: () => 2_000_000, from: "swipedeck", botsTtlMs: 0 });
    const q = await adapter.fetchQueue();
    await adapter.gateSettled();
    return { cards: q.cards.length, sent };
  }

  describe("an older Orca: the question sits on item.question", () => {
    const legacy = (text: string) => ({ eventId: "e9", text, decisions: [{ question: "この内容で完了にしてよいですか?", replies: [{ label: "完了にする" }, { label: "直す" }] }] });
    const plain = (data: Partial<NonNullable<RawEvent["data"]>> = {}, id = "e9", at = 2_000_000): RawEvent => ({ id, kind: "comment", at, data: { text: "確認してください", ...data } });

    type Round = { events: RawEvent[]; question: ReturnType<typeof legacy> };
    /** One adapter, one queue read per round: the gate remembers what it held back. */
    async function readLegacy(...rounds: Round[]) {
      const sent: string[] = [];
      const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
      let now = rounds[0]!;
      const item = () => ({ number: 7, title: "Sample item", status: "needs-you", owner: { name: "DemoBot" }, question: now.question });
      const runner: Runner = async (args) => {
        const cmd = args.slice(0, 3).join(" ");
        if (cmd.startsWith("bot list")) return ok({ bots: [{ id: "b1", name: "DemoBot", paused: false }] });
        if (cmd === "bot item list") return ok(args.join(" ").includes("needs-you") ? { items: [item()], counts: { needs_you: 1, in_progress: 0 } } : { items: [] });
        if (cmd === "bot item show") return ok({ item: item(), events: now.events });
        if (cmd.startsWith("orchestration send")) {
          sent.push(readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
          return ok({});
        }
        return ok({ worktrees: [], items: [] });
      };
      const adapter = new OrcaAdapter(runner, () => null, { gate: new QuestionGate({ path: null, defaultEnabled: true, now: () => 1_000_000 }), now: () => 2_000_000, from: "swipedeck", botsTtlMs: 0 });
      let cards: Card[] = [];
      for (const round of rounds) {
        now = round;
        cards = (await adapter.fetchQueue()).cards;
        await adapter.gateSettled();
      }
      return { cards: cards.length, notice: cards[0]?.gateNotice, sent };
    }

    test("a Markdown file: no card, sent back once", async () => {
      const r = await readLegacy({ events: [plain({ files: [{ path: "/x/plan.md" }] })], question: legacy("確認してください") });
      expect(r.cards).toBe(0);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]).toContain(FIX_D);
    });
    test("a local address: no card, sent back once", async () => {
      const r = await readLegacy({ events: [plain({ text: "画面を確認してください http://localhost:3000" })], question: legacy("画面を確認してください http://localhost:3000") });
      expect(r.cards).toBe(0);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]).toContain(FIX_C);
    });
    test("the next question of the item passes with the note, and is not sent back again", async () => {
      const md = (id: string, at: number) => plain({ files: [{ path: "/x/plan.md" }] }, id, at);
      const r = await readLegacy(
        { events: [md("e9", 2_000_000)], question: legacy("確認してください") },
        { events: [md("e9", 2_000_000), { id: "e10", kind: "comment", at: 2_000_100, actor: { kind: "owner" }, data: { text: "直して" } }, md("e11", 2_000_200)], question: { ...legacy("確認してください"), eventId: "e11" } },
      );
      expect(r.cards).toBe(1);
      expect(r.notice).toEqual(["markdown_attachment"]);
      expect(r.sent).toHaveLength(1);
    });
    test("a bare local address without screen wording: no card, sent back once", async () => {
      const r = await readLegacy({ events: [plain({ text: "開発環境は http://localhost:8080/api のままでよいですか？" })], question: legacy("開発環境は http://localhost:8080/api のままでよいですか？") });
      expect(r.cards).toBe(0);
      expect(r.sent).toHaveLength(1);
      expect(r.sent[0]).toContain(FIX_C);
    });
    test("the same address in inline code is shown and not sent back", async () => {
      const r = await readLegacy({ events: [plain({ text: "開発環境は `http://localhost:8080/api` のままでよいですか？" })], question: legacy("開発環境は `http://localhost:8080/api` のままでよいですか？") });
      expect(r.cards).toBe(1);
      expect(r.sent).toHaveLength(0);
    });
    test("a local address before the owner's reply is history: the card shows", async () => {
      const events: RawEvent[] = [
        { id: "e1", kind: "comment", at: 1_500_000, data: { text: "スマホで確認 http://localhost:3000" } },
        { id: "e2", kind: "comment", at: 1_600_000, actor: { kind: "owner" }, data: { text: "ok" } },
        plain(),
      ];
      const r = await readLegacy({ events, question: legacy("確認してください") });
      expect(r.cards).toBe(1);
      expect(r.sent).toHaveLength(0);
    });
    test("a Markdown file before the owner's reply is history: the card shows", async () => {
      const events: RawEvent[] = [
        { id: "e1", kind: "comment", at: 1_500_000, data: { files: [{ path: "/x/plan.md" }] } },
        { id: "e2", kind: "comment", at: 1_600_000, actor: { kind: "owner" }, data: { text: "ok" } },
        plain(),
      ];
      const r = await readLegacy({ events, question: legacy("確認してください") });
      expect(r.cards).toBe(1);
      expect(r.sent).toHaveLength(0);
    });
    test("an answered question is not judged", async () => {
      const events: RawEvent[] = [plain({ files: [{ path: "/x/plan.md" }] }), { id: "e10", kind: "comment", at: 2_000_100, data: { answers: "e9" } }];
      expect((await readLegacy({ events, question: legacy("確認してください") })).sent).toHaveLength(0);
    });
    test("a clean question is shown and not sent back", async () => {
      const r = await readLegacy({ events: [plain()], question: legacy("確認してください") });
      expect(r.cards).toBe(1);
      expect(r.sent).toHaveLength(0);
    });
  });
  test("a Markdown file on the ask goes back with the fixed wording", async () => {
    const r = await read([askEvent({ files: [{ path: "/x/plan.md" }] })]);
    expect(r.cards).toBe(0);
    expect(r.sent[0]).toContain(FIX_D);
    expect(r.sent[0]).toContain('"rules":["markdown_attachment"]');
  });
  test("a file attached with --file is written into the text", async () => {
    expect((await read([askEvent({}, '見てください\n@"/x/plan.MD"')])).cards).toBe(0);
  });
  test("a Markdown file on the comment just before the ask", async () => {
    expect((await read([{ id: "e1", kind: "comment", at: 1_500_000, data: { files: [{ path: "/x/plan.md" }] } }, askEvent()])).cards).toBe(0);
  });
  test("a local address in the ask", async () => {
    expect((await read([askEvent({}, "スマホで確認してください :7443")])).sent[0]).toContain(FIX_C);
  });
  test("a file name in the text passes", async () => {
    expect((await read([askEvent({}, "README.md を直しました")])).cards).toBe(1);
  });
  test("a picture on the ask replaces an earlier Markdown file", () => {
    expect(askAttachments([{ id: "e1", kind: "comment", data: { files: [{ path: "/x/plan.md" }] } }, askEvent({ images: [{ path: "/x/a.png" }] })], "e9")).toEqual([{ path: "/x/a.png" }]);
  });
  test("a Markdown file before the owner's reply is history", () => {
    expect(askAttachments([{ id: "e1", kind: "comment", data: { files: [{ path: "/x/plan.md" }] } }, { id: "e2", kind: "comment", actor: { kind: "owner" }, data: { text: "ok" } }, askEvent()], "e9")).toEqual([]);
  });
});
