// End-to-end MCP test: spawns the real stdio server (`bun src/mcp/index.ts`) against an ephemeral
// SWIPEDECK (`startServer({ port: 0 })`, inbox only, memory store) and plays the owner over HTTP.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer, type App } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { QueueResponse } from "../../src/shared/types";
import { killChildren, track } from "../fixtures/children";

const ROOT = resolve(import.meta.dir, "../..");
const TOKEN = "mcp-test-inbox-token-".padEnd(48, "m");
type Json = Record<string, any>;

let dir: string;
let app: App;
let server: ReturnType<typeof startServer>["server"];
let base: string;

class McpClient {
  private proc: ReturnType<typeof Bun.spawn>;
  private nextId = 1;
  private waiting = new Map<number, (msg: Json) => void>();
  readonly lines: string[] = [];
  readonly notifications: Json[] = [];
  stderr = "";
  private done: Promise<void>;

  constructor(env: Record<string, string>) {
    this.proc = track(Bun.spawn(["bun", join(ROOT, "src/mcp/index.ts")], {
      cwd: ROOT,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", SWIPEDECK_DATA_DIR: dir, ...env },
    }));
    this.done = this.read();
    void new Response(this.proc.stderr as ReadableStream).text().then((t) => (this.stderr = t));
  }

  private async read(): Promise<void> {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of this.proc.stdout as ReadableStream<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        this.lines.push(line);
        const msg = JSON.parse(line) as Json; // throws (fails the test) on any non-JSON stdout
        if (msg.id !== undefined && msg.id !== null && this.waiting.has(msg.id)) {
          this.waiting.get(msg.id)!(msg);
          this.waiting.delete(msg.id);
        } else if (msg.method) {
          this.notifications.push(msg);
        }
      }
    }
  }

  writeRaw(line: string): void {
    (this.proc.stdin as import("bun").FileSink).write(line + "\n");
  }

  request(method: string, params?: unknown): Promise<Json> {
    const id = this.nextId++;
    const p = new Promise<Json>((resolve) => this.waiting.set(id, resolve));
    this.writeRaw(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }));
    return p;
  }

  notify(method: string, params?: unknown): void {
    this.writeRaw(JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) }));
  }

  call(name: string, args: Json): Promise<Json> {
    return this.request("tools/call", { name, arguments: args });
  }

  async close(): Promise<number> {
    (this.proc.stdin as import("bun").FileSink).end();
    await this.done;
    return await this.proc.exited;
  }
}

async function owner(path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { origin: base, "content-type": "application/json", "x-swipedeck-token": app.token },
    body: JSON.stringify(body),
  });
}

async function waitForPending(n: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (app.inbox!.pendingCount >= n) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected ${n} pending asks`);
}

async function cardFor(askId: string) {
  const q = (await (await fetch(`${base}/api/queue`)).json()) as QueueResponse;
  const card = q.cards.find((c) => c.id === `inbox:${askId}`);
  if (!card) throw new Error(`card inbox:${askId} not in queue`);
  return { card, q };
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-mcp-")));
  ({ app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    publicDir: join(ROOT, "public"),
    providers: "inbox",
    inboxToken: TOKEN,
    inboxStorePath: null,
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(dir, "LEXICON.md"),
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
  }));
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await killChildren();
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe("MCP stdio server (real process)", () => {
  test("stdio advertises one resource and echoes either lexicon URI", async () => {
    const c = new McpClient({ SWIPEDUCK_URL: base, SWIPEDUCK_INBOX_TOKEN: TOKEN });
    try {
      const list = await c.request("resources/list");
      expect(list.result.resources).toEqual([expect.objectContaining({ uri: "swipeduck://lexicon" })]);
      for (const uri of ["swipeduck://lexicon", "swipedeck://lexicon"]) {
        const msg = await c.request("resources/read", { uri });
        expect(msg.result.contents[0].uri).toBe(uri);
      }
      expect((await c.request("resources/read", { uri: "swipeduck://unknown" })).error.code).toBe(-32002);
    } finally {
      await c.close();
    }
  });

  test("initialize, initialized, ping, tools/list and protocol errors; stdout is JSON-RPC only", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN });
    const init = await c.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.result.protocolVersion).toBe("2025-03-26");
    expect(init.result.capabilities).toEqual({ tools: {}, resources: {} });
    expect(init.result.serverInfo).toEqual({ name: "swipeduck", version: "0.1.0" });
    const latest = await c.request("initialize", { protocolVersion: "2025-11-25" });
    expect(latest.result.protocolVersion).toBe("2025-11-25");
    const old = await c.request("initialize", { protocolVersion: "2024-11-05" });
    expect(old.result.protocolVersion).toBe("2024-11-05");
    const future = await c.request("initialize", { protocolVersion: "2099-01-01" });
    expect(future.result.protocolVersion).toBe("2025-11-25");
    c.notify("notifications/initialized");
    expect((await c.request("ping")).result).toEqual({});
    const list = await c.request("tools/list");
    expect(list.result.tools.map((t: Json) => t.name)).toEqual(["ask_owner", "get_answer", "list_asks", "cancel_ask", "get_lexicon", "fill_lexicon_note", "add_lexicon_word"]);
    const ask = list.result.tools[0];
    expect(ask.description).toContain("terms");
    expect(ask.inputSchema.required).toEqual(["title"]);
    for (const k of ["agent", "decide", "stopped", "reassurance", "context", "terms", "question", "options", "recommended", "questions", "media", "links", "session", "idempotencyKey", "wait", "timeoutSeconds", "cancelOnTimeout"]) {
      expect(ask.inputSchema.properties[k], k).toBeDefined();
    }
    expect((await c.request("nope/method")).error.code).toBe(-32601);
    expect((await c.call("no_such_tool", {})).error.code).toBe(-32602);
    expect((await c.call("ask_owner", {})).error.code).toBe(-32602);
    expect((await c.call("get_answer", { askId: "../../etc" })).error.code).toBe(-32602);
    const parseErr = new Promise<void>((r) => {
      const n = c.lines.length;
      const t = setInterval(() => {
        if (c.lines.slice(n).some((l) => JSON.parse(l).error?.code === -32700)) {
          clearInterval(t);
          r();
        }
      }, 5);
    });
    c.writeRaw("this is not json");
    await parseErr;
    expect(await c.close()).toBe(0);
    for (const l of c.lines) expect(() => JSON.parse(l)).not.toThrow();
    expect(c.stderr).toContain("[swipeduck-mcp] ready");
    expect(c.stderr).not.toContain(TOKEN);
  });

  test("ask_owner (wait: true) resolves the moment the owner swipes, with the exact answer and note", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN, SWIPEDECK_AGENT_NAME: "Claude Code" });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    const before = app.inbox!.pendingCount;
    const started = Date.now();
    const pending = c.call("ask_owner", {
      title: "デプロイ先の選択",
      decide: "今日のデプロイ先を決める",
      stopped: "リリースノートの公開",
      reassurance: "どちらもロールバックできます",
      question: "どこへデプロイしますか？",
      options: [{ label: "ステージング" }, { label: "本番" }, { label: "見送り" }],
      recommended: 0,
      timeoutSeconds: 60,
    });
    await waitForPending(before + 1);
    const ask = app.inbox!.list().at(-1)!;
    expect(ask.agent).toBe("Claude Code");
    const { card } = await cardFor(ask.id);
    expect(card.layers.decide).toBe("今日のデプロイ先を決める");
    // Mid-wait, other requests are still served (requests are concurrent).
    expect((await c.request("ping")).result).toEqual({});
    const swipe = await owner("/api/decide", { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, direction: "up", mode: "live", confirmLive: true, note: "金曜は避けて" });
    expect(swipe.status).toBe(200);
    const res = await pending;
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(res.result.isError).toBe(false);
    const sc = res.result.structuredContent;
    expect(sc.askId).toBe(ask.id);
    expect(sc.status).toBe("answered");
    expect(sc.answers).toEqual([{ q: 0, prompt: "どこへデプロイしますか？", option: 2, label: "見送り", kind: "reply" }]);
    expect(sc.note).toBe("金曜は避けて");
    expect(sc.via).toBe("swipe-up");
    expect(res.result.content[0].text).toContain("見送り");
    expect(res.result.content[0].text).toContain("金曜は避けて");
    await c.close();
  });

  test("ask_owner (wait: false) + get_answer polling, then the answer", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    const created = await c.call("ask_owner", { agent: "Codex", title: "命名", question: "名前は？", options: [{ label: "alpha" }, { label: "beta" }], wait: false });
    const askId = created.result.structuredContent.askId as string;
    expect(created.result.structuredContent.status).toBe("pending");
    expect(created.result.content[0].text).toContain("get_answer");
    const first = await c.call("get_answer", { askId });
    expect(first.result.structuredContent.status).toBe("pending");
    const short = await c.call("get_answer", { askId, waitSeconds: 0.2 });
    expect(short.result.structuredContent.status).toBe("pending");
    expect(short.result.content[0].text).toContain("timed out");
    const { card } = await cardFor(askId);
    const waiting = c.call("get_answer", { askId, waitSeconds: 30 });
    await Bun.sleep(50);
    expect((await owner("/api/decide", { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, direction: "left", mode: "live", confirmLive: true })).status).toBe(200);
    const got = await waiting;
    expect(got.result.structuredContent.status).toBe("answered");
    expect(got.result.structuredContent.answers[0].label).toBe("beta");
    const after = await c.call("get_answer", { askId });
    expect(after.result.structuredContent.status).toBe("answered");
    await c.close();
  });

  test("cancel_ask removes the card from /api/queue; ask_owner cancelOnTimeout withdraws it too", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    const created = await c.call("ask_owner", { agent: "OpenClaw", title: "取り下げ予定", wait: false });
    const askId = created.result.structuredContent.askId as string;
    await cardFor(askId);
    const cancelled = await c.call("cancel_ask", { askId });
    expect(cancelled.result.structuredContent.status).toBe("cancelled");
    const q = (await (await fetch(`${base}/api/queue`)).json()) as QueueResponse;
    expect(q.cards.some((x) => x.id === `inbox:${askId}`)).toBe(false);
    const timed = await c.call("ask_owner", { agent: "OpenClaw", title: "すぐ時間切れ", timeoutSeconds: 0.3, cancelOnTimeout: true });
    expect(timed.result.structuredContent.status).toBe("cancelled");
    expect(timed.result.structuredContent.timedOut).toBe(true);
    const kept = await c.call("ask_owner", { agent: "OpenClaw", title: "時間切れでも残る", timeoutSeconds: 0.2 });
    expect(kept.result.structuredContent.status).toBe("pending");
    expect(kept.result.structuredContent.timedOut).toBe(true);
    expect(app.inbox!.get(kept.result.structuredContent.askId)!.status).toBe("pending");
    await c.call("cancel_ask", { askId: kept.result.structuredContent.askId });
    await c.close();
  });

  test("a clarify that asks for a talk tells the MCP caller to reply in chat first", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    for (const [reasons, want] of [
      [["discuss"], ["they want to hear what you think", "Reply in chat first, before you call ask_owner again:\nまずチャットで考えを返してください。\n"]],
      [["discuss", "dense"], ["they asked you to rephrase", "Reply in chat first, then fix it as follows and call ask_owner again:\nまずチャットで考えを返し、次のとおり直して"]],
    ] as const) {
      const { ask } = app.inbox!.create({ agent: "Hermes", title: "SSO の導入", question: "SAML を使いますか？", options: [{ label: "使う" }, { label: "使わない" }] });
      const { card } = await cardFor(ask.id);
      expect((await owner("/api/clarify", { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true, reason: "context", reasons })).status).toBe(200);
      const text = (await c.call("get_answer", { askId: ask.id, waitSeconds: 0 })).result.content[0].text as string;
      for (const part of want) expect(text).toContain(part);
    }
    await c.close();
  });

  test("a clarify (分からん) comes back to the MCP caller cleanly", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    const before = app.inbox!.pendingCount;
    const pending = c.call("ask_owner", { agent: "Hermes", title: "SSO の導入", question: "SAML を使いますか？", options: [{ label: "使う" }, { label: "使わない" }], timeoutSeconds: 60 });
    await waitForPending(before + 1);
    const ask = app.inbox!.list().at(-1)!;
    const { card } = await cardFor(ask.id);
    const r = await owner("/api/clarify", { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true, reason: "term", reasons: ["remix", "term"], unknownTerms: ["SAML"] });
    expect(r.status).toBe(200);
    const res = await pending;
    expect(res.result.isError).toBe(false);
    expect(res.result.structuredContent.status).toBe("clarify");
    expect(res.result.structuredContent.clarify).toMatchObject({ reason: "term", reasons: ["term", "remix"], unknownTerms: ["SAML"] });
    const request = res.result.structuredContent.clarify.request as string;
    expect(request.split("\n").map((l) => l.slice(0, 3))).toEqual(["1. ", "2. "]);
    expect(res.result.content[0].text).toContain("rephrase (term+remix: 言葉が難しい、選びたい案が無い・混ぜたい)");
    expect(res.result.content[0].text).toContain(`Fix it as follows and call ask_owner again:\n${request}`);
    const small = await c.call("get_answer", { askId: ask.id, waitSeconds: 0, view: "minimal" });
    expect(small.result.structuredContent.clarify).toMatchObject({ reason: "term", reasons: ["term", "remix"], request });
    expect(small.result.content[0].text).toContain("clarify [action_required]: term+remix");
    // fill_lexicon_note fills the pending SAML entry and skips on a second call (never overwrites).
    const filled = await c.call("fill_lexicon_note", { word: "SAML", note: "企業向けのシングルサインオン規格" });
    expect(filled.result.isError).toBe(false);
    expect(filled.result.structuredContent).toEqual({ ok: true, word: "SAML", updated: ["SAML"], skipped: [] });
    expect(filled.result.content[0].text).toContain("Updated pending lexicon note");
    const skipped = await c.call("fill_lexicon_note", { word: "SAML", note: "上書き試行" });
    expect(skipped.result.isError).toBe(false);
    expect(skipped.result.structuredContent).toEqual({ ok: true, word: "SAML", updated: [], skipped: ["SAML"] });
    expect(skipped.result.content[0].text).toContain("Skipped");
    expect((await c.call("fill_lexicon_note", { word: "SAML", note: "（言い直し待ち）" })).error.code).toBe(-32602);
    await c.close();
  });

  test("add_lexicon_word inserts, skips conflicts cleanly, validates params, and resolves default source", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN, SWIPEDECK_AGENT_NAME: "LexiconAgent" });
    const added = await c.call("add_lexicon_word", {
      word: "StdioAddedWord",
      note: "MCP から追加された平易な説明",
    });
    expect(added.result.isError).toBe(false);
    expect(added.result.structuredContent).toMatchObject({
      ok: true, added: true, status: "added", persistent: true, entry: { word: "StdioAddedWord", source: "LexiconAgent" },
    });

    await app.lexicon!.addUnknown(["StdioPending"], "seed");
    await app.lexicon!.add("StdioExplained", "owner note", false, "owner");
    await app.lexicon!.add("StdioKnown", "known note", true, "owner");
    const pending = await c.call("add_lexicon_word", { word: "StdioPending", note: "replacement" });
    expect(pending.result.isError).toBe(false);
    expect(pending.result.structuredContent).toMatchObject({ added: false, status: "already_exists_pending", hint: expect.stringContaining("fill_lexicon_note") });
    expect(pending.result.content[0].text).toContain("fill_lexicon_note");
    const explained = await c.call("add_lexicon_word", { word: "StdioExplained", note: "replacement" });
    expect(explained.result.isError).toBe(false);
    expect(explained.result.structuredContent).toMatchObject({ added: false, status: "already_exists_with_note" });
    const known = await c.call("add_lexicon_word", { word: "StdioKnown", note: "replacement" });
    expect(known.result.isError).toBe(false);
    expect(known.result.structuredContent).toMatchObject({ added: false, status: "already_exists_known" });

    for (const args of [
      { word: "", note: "説明" }, { word: 7, note: "説明" }, { word: "w".repeat(41), note: "説明" },
      { word: "Bad\nWord", note: "説明" }, { word: "Bad—Word", note: "説明" },
      { word: "BadNote", note: "（言い直し待ち）" }, { word: "BadNote", note: "n".repeat(201) },
      { word: "BadSource", note: "説明", source: "part·part" }, { word: "BadSource", note: "説明", source: null },
      { word: "zw\u200Bsp", note: "説明" }, { word: "bidi\u202Eabc", note: "説明" },
      { word: "\u200B", note: "説明" }, { word: "BadNote", note: "\u200B" },
      { word: "BadSource", note: "説明", source: "\uFEFFtest" },
      { word: "…！？", note: "説明" }, { word: "BadNote", note: "…！？" },
      { word: "ExtraArg", note: "説明", extra: true },
    ]) {
      expect((await c.call("add_lexicon_word", args)).error.code).toBe(-32602);
    }
    const secret = "password=" + "a".repeat(12);
    const secretResult = await c.call("add_lexicon_word", { word: "StdioSecret", note: secret });
    expect(secretResult.result.isError).toBe(true);
    expect(secretResult.result.content[0].text).toContain("secret_detected");
    expect(secretResult.result.content[0].text).not.toContain(secret);
    await c.close();

    const fallback = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN });
    const defaultMcp = await fallback.call("add_lexicon_word", { word: "McpFallbackSource", note: "fallback の説明" });
    expect(defaultMcp.result.structuredContent.entry.source).toBe("MCP");
    await fallback.close();

    const unsafeConfig = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN, SWIPEDECK_AGENT_NAME: secret });
    const safeSource = await unsafeConfig.call("add_lexicon_word", { word: "McpUnsafeAgentSource", note: "fallback の説明" });
    expect(safeSource.result.structuredContent.entry.source).toBe("MCP");
    const explicit = await unsafeConfig.call("add_lexicon_word", { word: "McpExplicitSource", note: "説明", source: "agent#1" });
    expect(explicit.result.structuredContent.entry.source).toBe("agent#1");
    await unsafeConfig.close();
  });

  test("an unreachable server or a wrong token is an isError tool result; the stdio loop keeps running", async () => {
    const c = new McpClient({ SWIPEDECK_URL: "http://127.0.0.1:1", SWIPEDECK_INBOX_TOKEN: TOKEN });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    const res = await c.call("ask_owner", { title: "届かない" });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("not reachable");
    expect(res.result.content[0].text).toContain("bun run start");
    expect((await c.request("ping")).result).toEqual({});
    await c.close();

    const wrong = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: "wrong-token".padEnd(48, "x") });
    const denied = await wrong.call("get_answer", { askId: "a".repeat(24) });
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0].text).toContain("401");
    expect(denied.result.content[0].text).not.toContain("wrong-token");
    await wrong.close();

    const badUrl = new McpClient({ SWIPEDECK_URL: "file:///etc/passwd", SWIPEDECK_INBOX_TOKEN: TOKEN });
    const refused = await badUrl.call("cancel_ask", { askId: "a".repeat(24) });
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toContain("http:// or https://");
    await badUrl.close();

    // No env token: the token file under SWIPEDECK_DATA_DIR is read (missing here -> clear remediation).
    const noToken = new McpClient({ SWIPEDECK_URL: base });
    const none = await noToken.call("get_answer", { askId: "a".repeat(24) });
    expect(none.result.isError).toBe(true);
    expect(none.result.content[0].text).toContain("inbox token");
    await noToken.close();
  });

  test("3-question sequence card immediately unblocks live waiting ask_owner(wait: true) and get_answer(waitSeconds) over stdio MCP", async () => {
    const c = new McpClient({ SWIPEDECK_URL: base, SWIPEDECK_INBOX_TOKEN: TOKEN, SWIPEDECK_AGENT_NAME: "Antigravity" });
    await c.request("initialize", { protocolVersion: "2025-06-18" });
    const before = app.inbox!.pendingCount;
    const key = "stdio-seq-3q-001";
    const pendingAsk = c.call("ask_owner", {
      title: "3問シーケンス確認",
      session: "seq-audit-session",
      idempotencyKey: key,
      questions: [
        { prompt: "Q1: 方式は？", options: [{ label: "案A" }, { label: "案B" }], recommended: 0 },
        { prompt: "Q2: 公開範囲は？", options: [{ label: "社内" }, { label: "限定" }, { label: "全体" }], recommended: 1 },
        { prompt: "Q3: 時期は？", options: [{ label: "今日" }, { label: "明日" }, { label: "来週" }], recommended: 0 },
      ],
      wait: true,
      timeoutSeconds: 60,
    });
    await waitForPending(before + 1);
    const listed = await c.call("list_asks", { session: "seq-audit", status: "pending" });
    expect(listed.result.isError).toBe(false);
    const listedItem = listed.result.structuredContent.asks[0];
    expect(listedItem.idempotencyKey).toBe(key);
    expect(listedItem.answerSummary).toBeNull();
    const askId = listedItem.askId as string;

    // Also attach a concurrent live get_answer(waitSeconds) waiter on the same sequence ask.
    const pendingGet = c.call("get_answer", { askId, waitSeconds: 30 });
    await Bun.sleep(40);
    const { card } = await cardFor(askId);
    expect(card.kind).toBe("sequence");
    expect(card.questions).toHaveLength(3);

    const tSubmit = Date.now();
    const swipe = await owner("/api/decide", {
      cardId: card.id,
      botName: card.botName,
      itemNumber: card.itemNumber,
      mode: "live",
      confirmLive: true,
      answers: [
        { q: 0, dir: "left" },
        { q: 1, dir: "right" },
        { q: 2, dir: "up" },
      ],
      note: "3問まとめて決定",
    });
    expect(swipe.status).toBe(200);

    const [askRes, getRes] = await Promise.all([pendingAsk, pendingGet]);
    expect(Date.now() - tSubmit).toBeLessThan(5_000);
    for (const res of [askRes, getRes]) {
      expect(res.result.isError).toBe(false);
      const sc = res.result.structuredContent;
      expect(sc.askId).toBe(askId);
      expect(sc.status).toBe("answered");
      expect(sc.via).toBe("sequence");
      expect(sc.note).toBe("3問まとめて決定");
      expect(sc.answers).toEqual([
        { q: 0, prompt: "Q1: 方式は？", option: 1, label: "案B", kind: "reply" },
        { q: 1, prompt: "Q2: 公開範囲は？", option: 1, label: "限定", kind: "reply" },
        { q: 2, prompt: "Q3: 時期は？", option: 2, label: "来週", kind: "reply" },
      ]);
    }
    expect(app.inbox!.waiterCount).toBe(0);

    // list_asks now shows status: answered with concise answerSummary
    const afterList = await c.call("list_asks", { session: "seq-audit", status: "answered" });
    expect(afterList.result.structuredContent.asks[0].askId).toBe(askId);
    expect(afterList.result.structuredContent.asks[0].answerSummary).toBe("案B / 限定 / 来週 — 3問まとめて決定");
    await c.close();
  });

  test("stdio framing handles blank lines, CRLF (\\r\\n), rapid notifications/cancelled, and SWIPEDECK_MCP_MAX_WAIT_SECONDS cleanly", async () => {
    const c = new McpClient({
      SWIPEDECK_URL: base,
      SWIPEDECK_INBOX_TOKEN: TOKEN,
      SWIPEDECK_AGENT_NAME: "Zed",
      SWIPEDECK_MCP_MAX_WAIT_SECONDS: "90",
    });

    // Blank lines and CRLF-framed ping should be handled without parse errors
    c.writeRaw("");
    c.writeRaw("   \r");
    c.writeRaw(JSON.stringify({ jsonrpc: "2.0", id: 101, method: "initialize", params: { protocolVersion: "2025-11-25" } }) + "\r");
    c.writeRaw(JSON.stringify({ jsonrpc: "2.0", id: 102, method: "tools/list" }) + "\r");
    c.writeRaw(JSON.stringify({ jsonrpc: "2.0", id: 103, method: "ping" }) + "\r");

    // Wait for responses 101, 102, 103
    const waitForId = async (id: number): Promise<Json> => {
      const end = Date.now() + 5_000;
      while (Date.now() < end) {
        const hit = c.lines.map((l) => JSON.parse(l) as Json).find((m) => m.id === id);
        if (hit) return hit;
        await Bun.sleep(10);
      }
      throw new Error(`timed out waiting for response id=${id}`);
    };
    const rInit = await waitForId(101);
    expect(rInit.result.protocolVersion).toBe("2025-11-25");
    const rTools = await waitForId(102);
    const getTool = (rTools.result.tools as Json[]).find((t) => t.name === "get_answer")!;
    expect(getTool.inputSchema.properties.waitSeconds.maximum).toBe(90);
    expect((await waitForId(103)).result).toEqual({});

    // Create a pending ask, then start a waiting get_answer and immediately fire rapid notifications/cancelled
    const created = await c.call("ask_owner", { title: "Cancel race test", wait: false });
    const askId = created.result.structuredContent.askId as string;

    const cancelReqId = 9001;
    c.writeRaw(
      JSON.stringify({ jsonrpc: "2.0", id: cancelReqId, method: "tools/call", params: { name: "get_answer", arguments: { askId, waitSeconds: 45 } } }) +
        "\r\n" +
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: cancelReqId } }) +
        "\r\n" +
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: cancelReqId } }) +
        "\r",
    );
    // Server stays responsive and leaks zero waiters
    expect((await c.request("ping")).result).toEqual({});
    const waitEnd = Date.now() + 2_000;
    while (app.inbox!.waiterCount > 0 && Date.now() < waitEnd) await Bun.sleep(10);
    expect(app.inbox!.waiterCount).toBe(0);
    // Cancelled request must not produce a response line
    expect(c.lines.map((l) => JSON.parse(l) as Json).some((m) => m.id === cancelReqId)).toBe(false);

    await c.call("cancel_ask", { askId });
    expect(await c.close()).toBe(0);
  });
});
