// Wave 1: Streamable HTTP MCP endpoint (/mcp), get_lexicon tool, swipedeck://lexicon resource,
// ask_owner code / expiresAt pass-through.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createMcpHandler, LEXICON_URI, lexiconMarkdown } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { parseLexicon } from "../../src/server/lexicon";
import { createApp, type App } from "../../src/server/index";
import { sameOriginAsHost } from "../../src/server/mcp-http";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { QueueResponse } from "../../src/shared/types";

type Json = Record<string, any>;
const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "mcp-http-test-token-".padEnd(48, "m");
let dir: string;
let app: App;

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-mcphttp-")));
  app = createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "s".repeat(43),
    inboxToken: TOKEN,
    inboxStorePath: null,
    providers: "inbox",
    lexiconPath: join(dir, "LEXICON.md"),
    botAvatars: new BotAvatars({ botsDir: join(dir, "nb"), assetsDir: join(dir, "na") }),
  });
  await app.lexicon!.add("OIDC", "鍵なしで公開する仕組み", false);
  await app.lexicon!.add("CI", "自動テスト", true);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function mcp(body: unknown, headers: Record<string, string> = {}, method = "POST", signal?: AbortSignal) {
  return app.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method,
      headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    }),
  );
}
async function rpc(method: string, params?: unknown, id: number | string = 1): Promise<Json> {
  const r = await mcp({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
  expect(r.status).toBe(200);
  return (await r.json()) as Json;
}

describe("Streamable HTTP /mcp", () => {
  test("initialize negotiates the version (header too), advertises tools + resources", async () => {
    const r = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(r.status).toBe(200);
    expect(r.headers.get("mcp-protocol-version")).toBe("2025-03-26");
    const j = (await r.json()) as Json;
    expect(j.result.protocolVersion).toBe("2025-03-26");
    expect(j.result.capabilities).toEqual({ tools: {}, resources: {} });
    expect(j.result.serverInfo.name).toBe("swipedeck");
    const bad = await mcp({ jsonrpc: "2.0", id: 2, method: "ping" }, { "mcp-protocol-version": "1999-01-01" });
    expect(bad.status).toBe(400);
    const echoed = await mcp({ jsonrpc: "2.0", id: 3, method: "ping" }, { "mcp-protocol-version": "2025-06-18" });
    expect(echoed.headers.get("mcp-protocol-version")).toBe("2025-06-18");
  });

  test("notifications only -> 202 with an empty body; batches return an array", async () => {
    const n = await mcp({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(n.status).toBe(202);
    expect(await n.text()).toBe("");
    const nb = await mcp([{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } }]);
    expect(nb.status).toBe(202);
    const b = await mcp([{ jsonrpc: "2.0", id: "a", method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: "b", method: "tools/list" }]);
    expect(b.status).toBe(200);
    const arr = (await b.json()) as Json[];
    expect(arr.map((x) => x.id)).toEqual(["a", "b"]);
    expect(arr[1]!.result.tools.map((t: Json) => t.name)).toEqual(["ask_owner", "get_answer", "list_asks", "cancel_ask", "get_lexicon", "fill_lexicon_note"]);
    const parse = await mcp("{nope");
    expect(parse.status).toBe(400);
    expect(((await parse.json()) as Json).error.code).toBe(-32700);
    const empty = await mcp([]);
    expect(empty.status).toBe(400);
  });

  test("auth: Bearer required (401), cross-origin Origin refused (403), bad Host refused (403)", async () => {
    const noAuth = await app.fetch(new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { host: "127.0.0.1:4177", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }));
    expect(noAuth.status).toBe(401);
    expect((await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: "Bearer wrong" })).status).toBe(401);
    const evil = await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    // An allowlisted origin that is not the Host it was sent to (DNS rebinding / another local port).
    const otherPort = await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "http://127.0.0.1:9999" });
    expect(otherPort.status).toBe(403);
    expect(((await otherPort.json()) as Json).code).toBe("bad_origin");
    const same = await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { origin: ORIGIN });
    expect(same.status).toBe(200);
    const badHost = await mcp({ jsonrpc: "2.0", id: 1, method: "ping" }, { host: "evil.example" });
    expect(badHost.status).toBe(403);
    expect(sameOriginAsHost(null, "x")).toBe(true);
    expect(sameOriginAsHost("http://a:1", "A:1")).toBe(true);
    expect(sameOriginAsHost("file://a", "a")).toBe(false);
  });

  test("GET /mcp -> 405 (Allow: POST, DELETE); DELETE /mcp -> 200 { ok: true }", async () => {
    const g = await mcp(undefined, {}, "GET");
    expect(g.status).toBe(405);
    expect(g.headers.get("allow")).toBe("POST, DELETE");
    const d = await mcp(undefined, {}, "DELETE");
    expect(d.status).toBe(200);
    expect(await d.json()).toEqual({ ok: true });
    const unauthGet = await app.fetch(new Request(`${ORIGIN}/mcp`, { headers: { host: "127.0.0.1:4177" } }));
    expect(unauthGet.status).toBe(401);
  });

  test("tools/call ask_owner (no wait) -> card on the deck with code + expiresAt; get_answer; cancel_ask", async () => {
    const before = Date.now();
    const created = await rpc("tools/call", { name: "ask_owner", arguments: { agent: "Cursor", title: "HTTP MCP から", wait: false, expiresAt: before + 60_000, code: [{ lang: "diff", content: "- a\n+ b" }], options: [{ label: "OK", effect: "進む", reversible: true }, { label: "NG" }] } });
    expect(created.result.isError).toBe(false);
    const askId = created.result.structuredContent.askId as string;
    const q = (await (await app.fetch(new Request(`${ORIGIN}/api/queue`, { headers: { host: "127.0.0.1:4177" } }))).json()) as QueueResponse;
    const card = q.cards.find((c) => c.id === `inbox:${askId}`)!;
    expect(card.botName).toBe("Cursor");
    expect(card.expiresAt).toBe(before + 60_000);
    expect(card.layers.codeBlocks).toEqual([{ lang: "diff", content: "- a\n+ b" }]);
    expect(card.questions[0]!.choices.right!.plain).toMatchObject({ effect: "進む", reversible: "yes" });
    const got = await rpc("tools/call", { name: "get_answer", arguments: { askId } });
    expect(got.result.structuredContent.status).toBe("pending");
    const cancelled = await rpc("tools/call", { name: "cancel_ask", arguments: { askId } });
    expect(cancelled.result.structuredContent.status).toBe("cancelled");
  });

  test("a waiting ask_owner ends when the HTTP client disconnects (no leaked long-poll)", async () => {
    const ctl = new AbortController();
    const pending = mcp({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ask_owner", arguments: { title: "切断テスト", timeoutSeconds: 60 } } }, {}, "POST", ctl.signal);
    const end = Date.now() + 2000;
    while (app.inbox!.waiterCount === 0 && Date.now() < end) await Bun.sleep(5);
    expect(app.inbox!.waiterCount).toBe(1);
    const card = app.inbox!.pendingCards().find((c) => c.title === "切断テスト")!;
    // timeoutSeconds >= 5 with wait: the card shows a countdown.
    expect(typeof card.expiresAt).toBe("number");
    ctl.abort();
    await pending.catch(() => {});
    while (app.inbox!.waiterCount > 0 && Date.now() < end) await Bun.sleep(5);
    expect(app.inbox!.waiterCount).toBe(0);
  });

  test("get_lexicon tool and swipedeck://lexicon resource", async () => {
    const all = await rpc("tools/call", { name: "get_lexicon", arguments: {} });
    expect(all.result.isError).toBe(false);
    expect(all.result.structuredContent).toMatchObject({ section: "all", persistent: true, unknown: ["OIDC"], known: ["CI"] });
    expect(all.result.content[0].text).toContain("Unknown to the owner");
    expect(all.result.content[0].text).toContain("OIDC — 鍵なしで公開する仕組み");
    const unk = await rpc("tools/call", { name: "get_lexicon", arguments: { section: "unknown" } });
    expect(unk.result.structuredContent.entries.map((e: Json) => e.word)).toEqual(["OIDC"]);
    expect(unk.result.content[0].text).not.toContain("Already known");
    expect((await rpc("tools/call", { name: "get_lexicon", arguments: { section: "bogus" } })).error.code).toBe(-32602);
    const list = await rpc("resources/list");
    expect(list.result.resources).toEqual([expect.objectContaining({ uri: LEXICON_URI, name: "Owner Lexicon", mimeType: "text/markdown" })]);
    const read = await rpc("resources/read", { uri: LEXICON_URI });
    const c = read.result.contents[0];
    expect(c).toMatchObject({ uri: LEXICON_URI, mimeType: "text/markdown" });
    // Same grammar as LEXICON.md: it parses back to the same words.
    const parsed = parseLexicon(c.text);
    expect(parsed.entries.map((e) => [e.word, e.known])).toEqual([
      ["OIDC", false],
      ["CI", true],
    ]);
    expect((await rpc("resources/read", { uri: "swipedeck://nope" })).error.code).toBe(-32002);
  });

  test("fill_lexicon_note tool fills pending entries only and rejects invalid args", async () => {
    await app.lexicon!.addUnknown(["PKCE"], "Cursor#1");
    const ok = await rpc("tools/call", { name: "fill_lexicon_note", arguments: { word: "PKCE", note: "ログイン時の乗っ取りを防ぐ追加確認" } });
    expect(ok.result.isError).toBe(false);
    expect(ok.result.structuredContent).toEqual({ ok: true, word: "PKCE", updated: ["PKCE"], skipped: [] });
    expect(ok.result.content[0].text).toContain('Updated pending lexicon note for "PKCE"');
    expect(app.lexicon!.entries().find((e) => e.word === "PKCE")!.note).toBe("ログイン時の乗っ取りを防ぐ追加確認");

    // Existing explanation is never overwritten
    const already = await rpc("tools/call", { name: "fill_lexicon_note", arguments: { word: "OIDC", note: "別の説明" } });
    expect(already.result.isError).toBe(false);
    expect(already.result.structuredContent).toEqual({ ok: true, word: "OIDC", updated: [], skipped: ["OIDC"] });
    expect(already.result.content[0].text).toContain("Skipped");
    expect(app.lexicon!.entries().find((e) => e.word === "OIDC")!.note).toBe("鍵なしで公開する仕組み");

    // Unknown word is skipped (never added)
    const missing = await rpc("tools/call", { name: "fill_lexicon_note", arguments: { word: "UnknownWord", note: "説明" } });
    expect(missing.result.isError).toBe(false);
    expect(missing.result.structuredContent).toEqual({ ok: true, word: "UnknownWord", updated: [], skipped: ["UnknownWord"] });
    expect(app.lexicon!.entries().find((e) => e.word === "UnknownWord")).toBeUndefined();

    // Invalid params -> -32602
    expect((await rpc("tools/call", { name: "fill_lexicon_note", arguments: { word: "", note: "x" } })).error.code).toBe(-32602);
    expect((await rpc("tools/call", { name: "fill_lexicon_note", arguments: { word: "PKCE", note: "（言い直し待ち）" } })).error.code).toBe(-32602);
    expect((await rpc("tools/call", { name: "fill_lexicon_note", arguments: { word: "PKCE", note: "言い直し待ち" } })).error.code).toBe(-32602);
  });
});

describe("MCP handler (stdio side)", () => {
  test("ask_owner forwards code / expiresAt and derives expiresAt from timeoutSeconds when waiting", async () => {
    const bodies: Json[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, ask: { id: "a".repeat(24), cardId: `inbox:${"a".repeat(24)}`, itemNumber: 1, agent: "A", title: "t", status: "answered", resolution: { status: "answered", summary: "s", answers: [], answeredAt: 1 } }, warnings: [] }, { status: 201 });
      }
      if (u.includes("/api/inbox/asks/")) return Response.json({ ok: true, ask: { id: "a".repeat(24), cardId: "c", itemNumber: 1, agent: "A", title: "t", status: "answered", resolution: { status: "answered", summary: "s", answers: [], answeredAt: 1 } } });
      return Response.json({ ok: true, entries: [] });
    }) as typeof fetch;
    const h = createMcpHandler({ baseUrl: "http://127.0.0.1:4177", readToken: () => TOKEN, version: "t", fetch: fakeFetch });
    const t0 = Date.now();
    await h.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ask_owner", arguments: { title: "t", timeoutSeconds: 30, code: [{ content: "x" }] } } });
    expect(bodies[0]!.code).toEqual([{ content: "x" }]);
    expect(bodies[0]!.expiresAt).toBeGreaterThanOrEqual(t0 + 30_000);
    expect(bodies[0]!.timeoutSeconds).toBeUndefined();
    await h.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ask_owner", arguments: { title: "t", wait: false } } });
    expect(bodies[1]!.expiresAt).toBeUndefined();
    await h.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ask_owner", arguments: { title: "t", timeoutSeconds: 30, expiresAt: 42 } } });
    expect(bodies[2]!.expiresAt).toBe(42);
    expect(lexiconMarkdown([])).toContain("## 知らない言葉");
  });
});
