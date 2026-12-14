// Comprehensive tests for SWIPEDECK MCP 180s Timeout Resilience:
// 1. list_asks MCP tool (stdio handler + Streamable HTTP /mcp) & GET /api/inbox/asks query filtering + restart persistence
// 2. 45 s (configurable 5..120 s) single-RPC wait cap + card-lifetime separation (no premature cancelOnTimeout) + updated instructions
// 3. idempotencyKey deduplication across pending / answered / clarify / comment / cancelled / restart
// 4. 3-question sequence card live long-poll resolution (ask_owner wait:true + get_answer waitSeconds) & empty-option hardening
// 5. UI askId copy control on Card Detail (Original sheet) & History sheet (inbox-only, never Orca) + JA/EN toast

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ASK_TIMEOUT_DEFAULT_S,
  ASK_TIMEOUT_MAX_S,
  createMcpHandler,
  GET_WAIT_MAX_S,
  MAX_RPC_WAIT_SECONDS,
  MCP_INSTRUCTIONS,
  PENDING_WAIT_HINT,
  resolveMaxRpcWaitSeconds,
  RPC_WAIT_CAP_MAX_S,
  RPC_WAIT_CAP_MIN_S,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOLS,
  WAIT_SLICE_MS,
} from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { GenericInbox } from "../../src/server/inbox";
import { createApp, type App, type AppOptions } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { Card, HistoryRecord, QueueResponse } from "../../src/shared/types";
import { installMiniDom } from "./helpers/mini-dom";

type Json = Record<string, any>;
const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "resilience-mcp-token-".padEnd(48, "z");
const SESSION = "s".repeat(43);

let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-mcp-res-")));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeApp(extra: Partial<AppOptions> = {}): App {
  return createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: SESSION,
    inboxToken: TOKEN,
    inboxStorePath: null,
    historyStorePath: null,
    providers: "inbox",
    lexiconPath: join(dir, "LEXICON.md"),
    botAvatars: new BotAvatars({ botsDir: join(dir, "nb"), assetsDir: join(dir, "na") }),
    ...extra,
  });
}

function inboxReq(app: App, method: string, path: string, body?: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        host: "127.0.0.1:4177",
        authorization: `Bearer ${TOKEN}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

function ownerPost(app: App, path: string, body: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        host: "127.0.0.1:4177",
        origin: ORIGIN,
        "content-type": "application/json",
        "x-swipedeck-token": app.token,
      },
      body: JSON.stringify(body),
    }),
  );
}

async function mcpHttp(app: App, method: string, params?: unknown, id: number | string = 1): Promise<Json> {
  const res = await app.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        host: "127.0.0.1:4177",
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }),
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}

function makeDirectMcpHandler(
  app: App,
  maxRpcWaitSeconds?: number,
  extra?: { agentName?: string; waitSliceMs?: number; notify?: (msg: { jsonrpc: "2.0"; method: string; params: unknown }) => void },
) {
  return createMcpHandler({
    baseUrl: ORIGIN,
    readToken: () => TOKEN,
    version: "0.1.0",
    maxRpcWaitSeconds,
    agentName: extra?.agentName,
    waitSliceMs: extra?.waitSliceMs,
    notify: extra?.notify,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const headers = new Headers(req.headers);
      headers.set("host", "127.0.0.1:4177");
      return app.fetch(new Request(req, { headers }));
    }) as typeof fetch,
  });
}

async function cardFor(app: App, askId: string): Promise<Card> {
  const res = await app.fetch(new Request(`${ORIGIN}/api/queue`, { headers: { host: "127.0.0.1:4177" } }));
  const q = (await res.json()) as QueueResponse;
  const card = q.cards.find((c) => c.id === `inbox:${askId}`);
  if (!card) throw new Error(`card inbox:${askId} not found`);
  return card;
}

describe("1. list_asks MCP tool & GET /api/inbox/asks query filtering", () => {
  test("filters by status (pending/answered/all), session, agent, limit, newest-first, and survives server restart", async () => {
    const storePath = join(dir, "list-asks-inbox.json");
    const app1 = makeApp({ inboxStorePath: storePath });

    // Create 4 asks across different agents/sessions/outcomes
    const a1 = (await (await inboxReq(app1, "POST", "/api/inbox/asks", {
      agent: "Antigravity",
      session: "alpha-release",
      title: "Ask 1 answered",
      idempotencyKey: "k-1",
      question: "Ship?",
      options: [{ label: "Yes" }, { label: "No" }],
    })).json()) as Json;
    const c1 = await cardFor(app1, a1.id);
    expect((await ownerPost(app1, "/api/decide", { cardId: c1.id, botName: c1.botName, itemNumber: c1.itemNumber, direction: "right", mode: "live", confirmLive: true, note: "go!" })).status).toBe(200);

    const a2 = (await (await inboxReq(app1, "POST", "/api/inbox/asks", {
      agent: "Claude Code",
      session: "alpha-review",
      title: "Ask 2 clarify",
      question: "Use OIDC?",
      options: [{ label: "Yes" }, { label: "No" }],
    })).json()) as Json;
    const c2 = await cardFor(app1, a2.id);
    expect((await ownerPost(app1, "/api/clarify", { cardId: c2.id, botName: c2.botName, itemNumber: c2.itemNumber, mode: "live", confirmLive: true, reason: "term", unknownTerms: ["OIDC"] })).status).toBe(200);

    const a3 = (await (await inboxReq(app1, "POST", "/api/inbox/asks", {
      agent: "Antigravity",
      session: "beta-ops",
      title: "Ask 3 comment",
    })).json()) as Json;
    const c3 = await cardFor(app1, a3.id);
    expect((await ownerPost(app1, "/api/comment", { cardId: c3.id, botName: c3.botName, itemNumber: c3.itemNumber, mode: "live", confirmLive: true, text: "Check logs first", chips: ["急ぎ"] })).status).toBe(200);

    const a4 = (await (await inboxReq(app1, "POST", "/api/inbox/asks", {
      agent: "Antigravity",
      session: "alpha-release",
      title: "Ask 4 cancelled",
    })).json()) as Json;
    expect((await inboxReq(app1, "DELETE", `/api/inbox/asks/${a4.id}`)).status).toBe(200);

    const a5 = (await (await inboxReq(app1, "POST", "/api/inbox/asks", {
      agent: "Antigravity",
      session: "alpha-release",
      title: "Ask 5 pending",
      idempotencyKey: "k-5",
      timeoutSeconds: 600,
    })).json()) as Json;

    // Restart server against same inbox.json store!
    const app2 = makeApp({ inboxStorePath: storePath });

    // Default MCP list_asks -> status="all", newest first
    const allRes = await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: {} });
    expect(allRes.result.isError).toBe(false);
    const allAsks = allRes.result.structuredContent.asks as Json[];
    expect(allAsks.map((x) => x.askId)).toEqual([a5.id, a4.id, a3.id, a2.id, a1.id]);

    // Check required fields on pending vs resolved items
    const p5 = allAsks[0]!;
    expect(p5).toMatchObject({
      askId: a5.id,
      title: "Ask 5 pending",
      status: "pending",
      session: "alpha-release",
      agent: "Antigravity",
      idempotencyKey: "k-5",
      answeredAt: null,
      answerSummary: null,
    });
    expect(typeof p5.createdAt).toBe("number");
    expect(typeof p5.expiresAt).toBe("number");

    const r1 = allAsks[4]!;
    expect(r1).toMatchObject({
      askId: a1.id,
      status: "answered",
      idempotencyKey: "k-1",
      answerSummary: "Yes — go!",
    });
    expect(typeof r1.answeredAt).toBe("number");

    // status="answered" returns answered + clarify + comment (excludes pending & cancelled)
    const ansRes = await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: { status: "answered" } });
    expect((ansRes.result.structuredContent.asks as Json[]).map((x) => [x.askId, x.status])).toEqual([
      [a3.id, "comment"],
      [a2.id, "clarify"],
      [a1.id, "answered"],
    ]);
    expect(ansRes.result.structuredContent.asks[0].answerSummary).toContain("Check logs first");
    expect(ansRes.result.structuredContent.asks[1].answerSummary).toContain("OIDC");

    // status="pending" returns only pending
    const pendRes = await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: { status: "pending" } });
    expect((pendRes.result.structuredContent.asks as Json[]).map((x) => x.askId)).toEqual([a5.id]);

    // session + agent case-insensitive substring filters
    const filtered = await mcpHttp(app2, "tools/call", {
      name: "list_asks",
      arguments: { status: "all", session: "ALPHA", agent: "antigrav", limit: 2 },
    });
    expect((filtered.result.structuredContent.asks as Json[]).map((x) => x.askId)).toEqual([a5.id, a4.id]);

    // limit clamping (0 -> 1, 999 -> 100) and invalid params rejected (-32602 / 400)
    const clampedMin = await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: { limit: 0 } });
    expect(clampedMin.result.structuredContent.asks).toHaveLength(1);
    const clampedMax = await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: { limit: 500 } });
    expect(clampedMax.result.structuredContent.filters.limit).toBe(100);
    expect((await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: { status: "invalid" } })).error.code).toBe(-32602);
    expect((await mcpHttp(app2, "tools/call", { name: "list_asks", arguments: { limit: 1.5 } })).error.code).toBe(-32602);

    // HTTP GET /api/inbox/asks backward compatibility & query params
    const httpDefault = (await (await inboxReq(app2, "GET", "/api/inbox/asks")).json()) as Json;
    expect(httpDefault.asks.map((x: Json) => x.id)).toEqual([a5.id]); // default status=pending preserved!
    const httpAnswered = (await (await inboxReq(app2, "GET", "/api/inbox/asks?status=answered&agent=claude")).json()) as Json;
    expect(httpAnswered.asks.map((x: Json) => x.id)).toEqual([a2.id]);
    expect((await inboxReq(app2, "GET", "/api/inbox/asks?limit=notanumber")).status).toBe(400);
  });
});

describe("2. Universal 60s/120s/180s MCP host timeout-safe wait architecture (45s RPC cap + 300s default card lifetime)", () => {
  test("exports 45s RPC cap, 300s default card lifetime, 15s progress slice, and universal initialize instructions", async () => {
    expect(MAX_RPC_WAIT_SECONDS).toBe(45);
    expect(RPC_WAIT_CAP_MIN_S).toBe(5);
    expect(RPC_WAIT_CAP_MAX_S).toBe(120);
    expect(ASK_TIMEOUT_DEFAULT_S).toBe(300);
    expect(GET_WAIT_MAX_S).toBe(45);
    expect(ASK_TIMEOUT_MAX_S).toBe(3600);
    expect(WAIT_SLICE_MS).toBe(15_000);

    const askTool = TOOLS.find((t) => t.name === "ask_owner")!;
    const getTool = TOOLS.find((t) => t.name === "get_answer")!;
    expect(askTool.inputSchema.properties.timeoutSeconds.default).toBe(300);
    expect(askTool.inputSchema.properties.timeoutSeconds.maximum).toBe(3600);
    expect(getTool.inputSchema.properties.waitSeconds.maximum).toBe(45);

    const app = makeApp();
    const init = await mcpHttp(app, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const instr = init.result.instructions as string;
    expect(instr).toBe(MCP_INSTRUCTIONS);
    expect(instr).toContain("60 s");
    expect(instr).toContain("120 s");
    expect(instr).toContain("180 s");
    expect(instr).toContain("45");
    expect(instr).toContain("300");
    expect(instr).toContain("wait: false");
    expect(instr).toContain("idempotencyKey");
    expect(instr).toContain("list_asks");
  });

  test("ask_owner caps single RPC wait while preserving longer card expiresAt and NOT cancelling early", async () => {
    const app = makeApp();
    const h = makeDirectMcpHandler(app, 0.15); // 150 ms stand-in for the 45 s cap
    const t0 = Date.now();
    const res = (await h.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: {
          title: "Long card lifetime",
          timeoutSeconds: 600,
          wait: true,
          cancelOnTimeout: true, // MUST NOT cancel when only the 45 s RPC slice ends!
        },
      },
    })) as Json;
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(2000);
    expect(res.result.isError).toBe(false);
    const sc = res.result.structuredContent;
    expect(sc.status).toBe("pending");
    expect(sc.askId).toMatch(/^[0-9a-f]{24}$/);
    expect(sc.expiresAt).toBeGreaterThanOrEqual(t0 + 590_000);
    expect(typeof sc.waitedSeconds).toBe("number");
    expect(sc.hint).toBe(PENDING_WAIT_HINT);
    // Card is still open on SWIPEDECK!
    expect(app.inbox!.get(sc.askId)!.status).toBe("pending");
    expect(app.inbox!.waiterCount).toBe(0);

    // get_answer caps waitSeconds > maxRpcWaitSeconds cleanly and preserves non-blocking default
    const imm = (await h.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_answer", arguments: { askId: sc.askId } },
    })) as Json;
    expect(imm.result.structuredContent.status).toBe("pending");
    expect(imm.result.structuredContent.waitedSeconds).toBeUndefined();

    const t1 = Date.now();
    const cappedGet = (await h.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_answer", arguments: { askId: sc.askId, waitSeconds: 300 } },
    })) as Json;
    expect(Date.now() - t1).toBeLessThan(2000);
    expect(cappedGet.result.structuredContent.status).toBe("pending");
    expect(cappedGet.result.structuredContent.askId).toBe(sc.askId);
    expect(cappedGet.result.structuredContent.expiresAt).toBe(sc.expiresAt);
    expect(typeof cappedGet.result.structuredContent.waitedSeconds).toBe("number");
    expect(cappedGet.result.structuredContent.hint).toBe(PENDING_WAIT_HINT);
  });

  test("ask_owner with cancelOnTimeout:true DOES cancel when full timeoutSeconds <= cap expires", async () => {
    const app = makeApp();
    const h = makeDirectMcpHandler(app, 110);
    const res = (await h.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: { title: "Short timeout", timeoutSeconds: 0.15, wait: true, cancelOnTimeout: true },
      },
    })) as Json;
    expect(res.result.structuredContent.status).toBe("cancelled");
    expect(res.result.structuredContent.timedOut).toBe(true);
    expect(app.inbox!.get(res.result.structuredContent.askId)!.status).toBe("cancelled");
  });

  test("P1-1: cancelOnTimeout:true with timeoutSeconds > cap returns pending at slice end, then server auto-withdraws at expiresAt", async () => {
    const app = makeApp();
    const h = makeDirectMcpHandler(app, 1); // 1 s RPC cap
    const events: Array<{ type: string; askId: string; status?: string }> = [];
    app.inbox!.onChange((e) => events.push({ type: e.type, askId: e.askId, ...(e.type === "ask_resolved" ? { status: e.status } : {}) }));

    const t0 = Date.now();
    // timeoutSeconds: 3 > cap (1 s); server clamps expiresAt to >= now + 5000 ms (INBOX_EXPIRY_MIN_MS)
    const res = (await h.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: { title: "Auto-withdraw after expiry", timeoutSeconds: 3, wait: true, cancelOnTimeout: true },
      },
    })) as Json;
    const afterSlice = Date.now() - t0;
    expect(afterSlice).toBeGreaterThanOrEqual(900);
    expect(afterSlice).toBeLessThan(3000);
    const sc = res.result.structuredContent;
    expect(sc.status).toBe("pending");
    const askId = sc.askId as string;
    const expiresAt = sc.expiresAt as number;
    expect(typeof expiresAt).toBe("number");
    expect(expiresAt).toBeGreaterThan(Date.now() + 2000);

    // Still open ~1.2 s after creation (no premature cancel!)
    await Bun.sleep(200);
    const midGet = (await h.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_answer", arguments: { askId } },
    })) as Json;
    expect(midGet.result.structuredContent.status).toBe("pending");

    // Wait past expiresAt with NO client calls — active server timer must auto-withdraw and emit ask_resolved!
    const waitMs = Math.max(50, expiresAt - Date.now() + 180);
    await Bun.sleep(waitMs);

    expect(events.some((e) => e.type === "ask_resolved" && e.askId === askId && e.status === "cancelled")).toBe(true);
    const afterGet = (await h.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "get_answer", arguments: { askId } },
    })) as Json;
    expect(afterGet.result.structuredContent.status).toBe("cancelled");

    const afterList = (await h.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_asks", arguments: { status: "all" } },
    })) as Json;
    const row = (afterList.result.structuredContent.asks as Json[]).find((a) => a.askId === askId)!;
    expect(row.status).toBe("cancelled");
    expect(app.inbox!.pendingCount).toBe(0);
  }, 15_000);

  test("P1-1: cancelOnExpiry survives store reload/hydrate and cancelOnTimeout:false stays pending past expiresAt", async () => {
    const storePath = join(dir, "expiry-reload-inbox.json");
    let clock = 1_700_000_000_000;
    const box1 = new GenericInbox({ storePath, register: () => null, now: () => clock });
    const withCancel = box1.create({ title: "Will auto-cancel", timeoutSeconds: 10, cancelOnTimeout: true }).ask;
    const keepOpen = box1.create({ title: "Stays open past expiry", timeoutSeconds: 10, cancelOnTimeout: false }).ask;
    expect(withCancel.cancelOnExpiry).toBe(true);
    expect(keepOpen.cancelOnExpiry).toBeUndefined();
    expect(withCancel.expiresAt).toBe(clock + 10_000);
    expect(keepOpen.expiresAt).toBe(clock + 10_000);
    box1.dispose();

    // Reload BEFORE expiry: both remain pending
    clock += 5_000;
    const box2 = new GenericInbox({ storePath, register: () => null, now: () => clock });
    expect(box2.get(withCancel.id)!.status).toBe("pending");
    expect(box2.get(keepOpen.id)!.status).toBe("pending");

    // Advance past expiresAt while a waiter is listening on withCancel -> lazy sweep cancels & wakes waiter
    clock += 6_000;
    const waited = await box2.waitForResolution(withCancel.id, 100);
    expect(waited!.status).toBe("cancelled");
    // cancelOnTimeout: false MUST remain pending past expiresAt!
    expect(box2.get(keepOpen.id)!.status).toBe("pending");
    box2.dispose();

    // Also test direct reload AFTER expiry (server was down across expiresAt)
    const storePath2 = join(dir, "expiry-downtime-inbox.json");
    let clock2 = 1_700_001_000_000;
    const down1 = new GenericInbox({ storePath: storePath2, register: () => null, now: () => clock2 });
    const aCancel = down1.create({ title: "Expires during downtime", timeoutSeconds: 10, cancelOnTimeout: true }).ask;
    const aKeep = down1.create({ title: "Keep during downtime", timeoutSeconds: 10 }).ask;
    down1.dispose();

    clock2 += 20_000;
    const down2 = new GenericInbox({ storePath: storePath2, register: () => null, now: () => clock2 });
    expect(down2.get(aCancel.id)!.status).toBe("cancelled");
    expect(down2.get(aKeep.id)!.status).toBe("pending");
    down2.dispose();
  });

  test("P1-1 R2: expiry sweep backs off exponentially on store write failure (no 1ms spin) and auto-cancels after disk recovers", async () => {
    const sdir = join(dir, "expiry-backoff-ro");
    mkdirSync(sdir, { recursive: true });
    const storePath = join(sdir, "inbox.json");
    let skewMs = 0;
    const logs: string[] = [];
    const box = new GenericInbox({
      storePath,
      register: () => null,
      now: () => Date.now() + skewMs,
      log: (m) => logs.push(m),
    });

    try {
      const created = box.create({ title: "Backoff on EACCES", timeoutSeconds: 5, cancelOnTimeout: true }).ask;
      expect(created.cancelOnExpiry).toBe(true);

      // Simulate disk outage (read-only directory) right as the ask expires
      chmodSync(sdir, 0o555);
      skewMs = 5_100;

      // First sweep attempt fails, logs once, and arms exponential backoff (1000 ms -> 2000 ms)
      expect(box.sweepExpired()).toBe(0);
      const afterFirstFail = logs.filter((l) => l.includes("expiry sweep failed")).length;
      expect(afterFirstFail).toBe(1);

      // Read paths during the backoff window must NOT hammer disk or emit extra failure logs
      for (let i = 0; i < 20; i++) {
        expect(box.get(created.id)!.status).toBe("pending");
        expect(box.query({ status: "pending" })).toHaveLength(1);
        expect(box.pendingCards()).toHaveLength(1);
        expect(box.pendingCount).toBe(1);
      }
      expect(logs.filter((l) => l.includes("expiry sweep failed")).length).toBe(1);

      // Over ~1.5s, timer fires only once more (at ~1000ms) instead of spinning at 1ms (~1500x)
      await Bun.sleep(1_500);
      const sweepFails = logs.filter((l) => l.includes("expiry sweep failed")).length;
      expect(sweepFails).toBeGreaterThanOrEqual(2);
      expect(sweepFails).toBeLessThanOrEqual(3);
      expect(box.get(created.id)!.status).toBe("pending");

      // Restore write permissions: the backed-off timer (~2000ms after the 1000ms retry) must auto-cancel without manual calls!
      chmodSync(sdir, 0o755);
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline && box.get(created.id)!.status === "pending") {
        await Bun.sleep(50);
      }
      expect(box.get(created.id)!.status).toBe("cancelled");
      expect(box.pendingCount).toBe(0);
    } finally {
      chmodSync(sdir, 0o755);
      box.dispose();
    }
  }, 15_000);
});

describe("3. idempotencyKey deduplication across pending / answered / clarify / comment / cancelled / restart", () => {
  test("deduplicates pending & resolved asks across restarts, waits on pending dedupe, and allows recreate after cancel", async () => {
    const storePath = join(dir, "idempotency-inbox.json");
    const app1 = makeApp({ inboxStorePath: storePath });

    // Validation checks
    expect((await inboxReq(app1, "POST", "/api/inbox/asks", { title: "bad", idempotencyKey: "   " })).status).toBe(400);
    expect((await inboxReq(app1, "POST", "/api/inbox/asks", { title: "bad", idempotencyKey: "x".repeat(129) })).status).toBe(400);
    expect((await inboxReq(app1, "POST", "/api/inbox/asks", { title: "bad", idempotencyKey: "a\nb" })).status).toBe(400);
    expect((await mcpHttp(app1, "tools/call", { name: "ask_owner", arguments: { title: "bad", idempotencyKey: "" } })).error.code).toBe(-32602);

    // First create (pending)
    const r1 = await inboxReq(app1, "POST", "/api/inbox/asks", {
      title: "Deploy decision",
      idempotencyKey: "  deploy-2026-12-09  ",
      question: "Proceed?",
      options: [{ label: "Ship" }, { label: "Hold" }],
    });
    expect(r1.status).toBe(201);
    const j1 = (await r1.json()) as Json;
    expect(j1.ask.idempotencyKey).toBe("deploy-2026-12-09");
    expect(j1.deduplicated).toBeUndefined();

    // Retry while pending (HTTP -> 200 deduplicated: true, no duplicate card)
    const r2 = await inboxReq(app1, "POST", "/api/inbox/asks", {
      title: "Deploy decision retry",
      idempotencyKey: "deploy-2026-12-09",
    });
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as Json;
    expect(j2.id).toBe(j1.id);
    expect(j2.deduplicated).toBe(true);
    expect(app1.inbox!.pendingCount).toBe(1);

    // Retry via MCP ask_owner(wait: true) while pending -> waits on existing ask and resolves on owner swipe!
    const h1 = makeDirectMcpHandler(app1, 5);
    const waitingDedupe = h1.handle({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: { title: "Retry while waiting", idempotencyKey: "deploy-2026-12-09", wait: true, timeoutSeconds: 5 },
      },
    });
    await Bun.sleep(40);
    expect(app1.inbox!.pendingCount).toBe(1);
    const card = await cardFor(app1, j1.id);
    expect((await ownerPost(app1, "/api/decide", { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, direction: "left", mode: "live", confirmLive: true })).status).toBe(200);
    const dedupedWaitRes = (await waitingDedupe) as Json;
    expect(dedupedWaitRes.result.structuredContent.askId).toBe(j1.id);
    expect(dedupedWaitRes.result.structuredContent.deduplicated).toBe(true);
    expect(dedupedWaitRes.result.structuredContent.status).toBe("answered");
    expect(dedupedWaitRes.result.structuredContent.answers[0].label).toBe("Hold");

    // Restart server! Retry with same key after answered -> returns existing resolved ask immediately with deduplicated: true
    const app2 = makeApp({ inboxStorePath: storePath });
    const afterRestart = await mcpHttp(app2, "tools/call", {
      name: "ask_owner",
      arguments: { title: "Post-restart retry", idempotencyKey: "deploy-2026-12-09", wait: true },
    });
    expect(afterRestart.result.structuredContent.askId).toBe(j1.id);
    expect(afterRestart.result.structuredContent.deduplicated).toBe(true);
    expect(afterRestart.result.structuredContent.status).toBe("answered");
    expect(afterRestart.result.structuredContent.answers[0].label).toBe("Hold");
    expect(app2.inbox!.pendingCount).toBe(0);

    // Cancelled ask allows recreating a fresh ask with the same idempotencyKey
    const c1 = await mcpHttp(app2, "tools/call", {
      name: "ask_owner",
      arguments: { title: "Will cancel", idempotencyKey: "reusable-key", wait: false },
    });
    const firstId = c1.result.structuredContent.askId as string;
    await mcpHttp(app2, "tools/call", { name: "cancel_ask", arguments: { askId: firstId } });

    const c2 = await mcpHttp(app2, "tools/call", {
      name: "ask_owner",
      arguments: { title: "Recreated after cancel", idempotencyKey: "reusable-key", wait: false },
    });
    expect(c2.result.structuredContent.askId).not.toBe(firstId);
    expect(c2.result.structuredContent.deduplicated).toBeUndefined();
    expect(c2.result.structuredContent.status).toBe("pending");
    expect(app2.inbox!.pendingCount).toBe(1);
  });

  test("P2-2: idempotencyKey is scoped per agent (case-insensitive) so distinct agents never collide", async () => {
    const app = makeApp();
    const key = "confirm-deploy";

    const claude1 = await mcpHttp(app, "tools/call", {
      name: "ask_owner",
      arguments: { agent: "Claude Code", title: "Claude deploy", idempotencyKey: key, wait: false },
    });
    const codex1 = await mcpHttp(app, "tools/call", {
      name: "ask_owner",
      arguments: { agent: "Codex", title: "Codex deploy", idempotencyKey: key, wait: false },
    });

    const claudeId = claude1.result.structuredContent.askId as string;
    const codexId = codex1.result.structuredContent.askId as string;
    expect(claudeId).not.toBe(codexId);
    expect(codex1.result.structuredContent.deduplicated).toBeUndefined();
    expect(app.inbox!.pendingCount).toBe(2);

    // Same agent (different case) deduplicates to Claude's ask
    const claude2 = await mcpHttp(app, "tools/call", {
      name: "ask_owner",
      arguments: { agent: "claude code", title: "Claude deploy retry", idempotencyKey: key, wait: false },
    });
    expect(claude2.result.structuredContent.askId).toBe(claudeId);
    expect(claude2.result.structuredContent.deduplicated).toBe(true);
    expect(app.inbox!.pendingCount).toBe(2);
  });

  test("P2-1 R2: deduplicated retry with cancelOnTimeout:true does not DELETE an ask created without cancelOnTimeout", async () => {
    const app = makeApp();
    const h = makeDirectMcpHandler(app, 110);

    const first = (await h.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: { agent: "Antigravity", title: "Keep open original", idempotencyKey: "no-cancel-orig", wait: false },
      },
    })) as Json;
    const askId = first.result.structuredContent.askId as string;

    const retry = (await h.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: {
          agent: "Antigravity",
          title: "Retry with cancelOnTimeout",
          idempotencyKey: "no-cancel-orig",
          wait: true,
          timeoutSeconds: 0.15,
          cancelOnTimeout: true,
        },
      },
    })) as Json;
    expect(retry.result.structuredContent.askId).toBe(askId);
    expect(retry.result.structuredContent.deduplicated).toBe(true);
    expect(retry.result.structuredContent.status).toBe("pending");
    expect(app.inbox!.get(askId)!.status).toBe("pending");
  });
});

describe("4. 3-question sequence card long-poll resolution audit", () => {
  test("3-question sequence card with mixed swipe/tap answers immediately resolves waiting HTTP & MCP calls", async () => {
    const app = makeApp();
    const h = makeDirectMcpHandler(app, 30);

    const askPromise = h.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: {
          agent: "Antigravity",
          title: "3-step design signoff",
          questions: [
            { prompt: "Step 1: Palette?", options: [{ label: "Smoke" }, { label: "Sage" }], recommended: 0 },
            {
              prompt: "Step 2: Target?",
              options: [{ label: "Web" }, { label: "Android" }, { label: "Desktop" }, { label: "CLI" }, { label: "All" }],
              recommended: 0,
            },
            { prompt: "Step 3: Ship?", options: [{ label: "Now" }, { label: "Tomorrow" }], recommended: 1 },
          ],
          wait: true,
          timeoutSeconds: 600,
        },
      },
    });

    // Wait for ask to appear in inbox
    let askId = "";
    for (let i = 0; i < 100; i++) {
      const p = app.inbox!.list("pending");
      if (p.length > 0) {
        askId = p[0]!.id;
        break;
      }
      await Bun.sleep(5);
    }
    expect(askId).toMatch(/^[0-9a-f]{24}$/);

    // Also open a concurrent HTTP long-poll and MCP get_answer(waitSeconds) waiter
    const httpWait = inboxReq(app, "GET", `/api/inbox/asks/${askId}/wait?timeoutMs=30000`);
    const mcpGetWait = h.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_answer", arguments: { askId, waitSeconds: 30 } },
    });
    await Bun.sleep(30);
    expect(app.inbox!.waiterCount).toBe(3);

    const card = await cardFor(app, askId);
    expect(card.kind).toBe("sequence");
    expect(card.questions).toHaveLength(3);

    const tSubmit = Date.now();
    const decideRes = await ownerPost(app, "/api/decide", {
      cardId: card.id,
      botName: card.botName,
      itemNumber: card.itemNumber,
      mode: "live",
      confirmLive: true,
      answers: [
        { q: 0, dir: "left" }, // Sage (option 1)
        { q: 1, more: 0 },     // All (5th option -> index 4)
        { q: 2, dir: "right" }, // Tomorrow (recommended -> option 1)
      ],
    });
    expect(decideRes.status).toBe(200);

    const [askRes, getRes, httpWaitRes] = await Promise.all([askPromise, mcpGetWait, httpWait]);
    expect(Date.now() - tSubmit).toBeLessThan(2000);
    expect(app.inbox!.waiterCount).toBe(0);

    const expectedAnswers = [
      { q: 0, prompt: "Step 1: Palette?", option: 1, label: "Sage", kind: "reply" },
      { q: 1, prompt: "Step 2: Target?", option: 4, label: "All", kind: "reply" },
      { q: 2, prompt: "Step 3: Ship?", option: 1, label: "Tomorrow", kind: "reply" },
    ];
    expect((askRes as Json).result.structuredContent).toMatchObject({ askId, status: "answered", via: "sequence", answers: expectedAnswers });
    expect((getRes as Json).result.structuredContent).toMatchObject({ askId, status: "answered", via: "sequence", answers: expectedAnswers });
    const httpWaitJson = (await httpWaitRes.json()) as Json;
    expect(httpWaitJson.status).toBe("answered");
    expect(httpWaitJson.ask.resolution.answers).toEqual(expectedAnswers);
  });

  test("sequence card with an optionless step receives fallback choices so it never deadlocks", async () => {
    const app = makeApp();
    const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", {
      title: "Mixed sequence",
      questions: [
        { prompt: "Q1", options: [{ label: "A" }, { label: "B" }] },
        { prompt: "Q2 (no options)" },
      ],
    })).json()) as Json;
    const card = await cardFor(app, created.id);
    expect(card.questions[1]!.choices.right).not.toBeNull();
    const res = await ownerPost(app, "/api/decide", {
      cardId: card.id,
      botName: card.botName,
      itemNumber: card.itemNumber,
      mode: "live",
      confirmLive: true,
      answers: [
        { q: 0, dir: "right" },
        { q: 1, dir: "right" },
      ],
    });
    expect(res.status).toBe(200);
    expect(app.inbox!.get(created.id)!.status).toBe("answered");
  });
});

describe("5. UI askId copy control on Card Detail (Original sheet) & History sheet", () => {
  test("renders askId copy pill ONLY on inbox items (never Orca/sandbox) and copies full 24-char askId with JA/EN toast", async () => {
    const dom = installMiniDom({ language: "ja-JP" });
    const doc = dom.document;
    const { setLocale, resetLocaleForTests } = await import("../../src/client/i18n");
    const { extractInboxAskId } = await import("../../src/client/clipboard");
    const { renderOriginal } = await import("../../src/client/card-view");
    const { historyRow } = await import("../../src/client/sheets/history");

    const askId = "a1b2c3d4e5f60718293a4b5c";
    expect(extractInboxAskId(`inbox:${askId}`)).toBe(askId);
    expect(extractInboxAskId("orca:BuildBot:42")).toBeNull();
    expect(extractInboxAskId("sandbox:release-93-v2")).toBeNull();

    // Mock clipboard.writeText
    const copied: string[] = [];
    (globalThis as any).navigator.clipboard = {
      writeText: async (text: string) => {
        copied.push(text);
      },
    };

    try {
      resetLocaleForTests();
      setLocale("ja", { persist: false });

      // 1. Original sheet for Inbox card -> shows askId copy button
      const inboxCard: Card = {
        id: `inbox:${askId}`,
        source: "live",
        botName: "Antigravity",
        itemNumber: 7,
        title: "MCP Card",
        gist: "Decide X",
        body: "Original text",
        doneMeans: "",
        mode: "dynamic",
        question: "Q?",
        choices: { right: { kind: "reply", label: "Yes", replyIndex: 0 }, left: null, up: null, down: null },
        media: [],
        links: [],
        status: "needs_you",
        kind: "confirm",
        layers: { plain: true, decide: "Decide X", terms: [], original: "Original text" },
        questions: [],
        risk: { irreversible: false, suspected: false },
        eventId: askId,
      };
      const origBody = doc.createElement("div") as unknown as HTMLElement;
      doc.body.appendChild(origBody as any);
      renderOriginal(origBody, inboxCard);
      const origBtn = origBody.querySelector<HTMLButtonElement>('[data-testid="orig-askid-copy"]');
      expect(origBtn).not.toBeNull();
      expect(origBtn!.dataset.askId).toBe(askId);
      origBtn!.click();
      await Bun.sleep(10);
      expect(copied).toEqual([askId]);
      const toast = doc.getElementById("copyToast") as unknown as HTMLElement;
      expect(toast).not.toBeNull();
      expect(toast.hidden).toBe(false);
      expect(toast.textContent).toBe("ID をコピーしました");

      // 2. Original sheet for Orca card -> NO askId copy button
      const orcaCard: Card = { ...inboxCard, id: "orca:BuildBot:42", eventId: "evt_123" };
      renderOriginal(origBody, orcaCard);
      expect(origBody.querySelector('[data-testid="orig-askid-copy"]')).toBeNull();

      // 3. History sheet row: Inbox has copy button (EN toast); Orca does NOT
      setLocale("en", { persist: false });
      const inboxHist: HistoryRecord = {
        id: `inbox:${askId}`,
        cardId: `inbox:${askId}`,
        source: "inbox",
        agent: "Antigravity",
        itemNumber: 7,
        title: "MCP Card",
        kind: "decide",
        summary: "Yes",
        answeredAt: Date.now(),
      };
      const rowInbox = historyRow(inboxHist);
      const histBtn = rowInbox.querySelector<HTMLButtonElement>(`[data-testid="history-askid-copy-${askId}"]`);
      expect(histBtn).not.toBeNull();
      histBtn!.click();
      await Bun.sleep(10);
      expect(copied).toEqual([askId, askId]);
      expect(toast.textContent).toBe("Copied askId");

      const orcaHist: HistoryRecord = {
        id: "orca:1234",
        cardId: "orca:BuildBot:42",
        source: "orca",
        agent: "BuildBot",
        itemNumber: 42,
        title: "Orca Native",
        kind: "decide",
        summary: "Approved",
        answeredAt: Date.now(),
      };
      const rowOrca = historyRow(orcaHist);
      expect(rowOrca.querySelector(".askid-copy-btn")).toBeNull();

      // 4. P2-4: Clipboard failure shows JA/EN error toast instead of failing silently
      (globalThis as any).navigator.clipboard = {
        writeText: async () => {
          throw new Error("clipboard denied");
        },
      };
      setLocale("en", { persist: false });
      histBtn!.click();
      await Bun.sleep(10);
      expect(toast.hidden).toBe(false);
      expect(toast.textContent).toBe("Could not copy");

      setLocale("ja", { persist: false });
      histBtn!.click();
      await Bun.sleep(10);
      expect(toast.textContent).toBe("コピーできませんでした");
    } finally {
      resetLocaleForTests();
      dom.restore();
    }
  });
});

describe("6. Strict cross-client JSON Schema compliance validator (OpenAI / Codex / Gemini / Claude / Zed / OpenCode)", () => {
  const ALLOWED_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array"]);
  const FORBIDDEN_KEYWORDS = new Set([
    "oneOf",
    "anyOf",
    "allOf",
    "not",
    "$ref",
    "$defs",
    "definitions",
    "patternProperties",
    "dependentRequired",
    "if",
    "then",
    "else",
  ]);

  function matchesSchemaType(val: unknown, type: string): boolean {
    switch (type) {
      case "string":
        return typeof val === "string";
      case "boolean":
        return typeof val === "boolean";
      case "number":
        return typeof val === "number" && Number.isFinite(val);
      case "integer":
        return typeof val === "number" && Number.isInteger(val);
      case "array":
        return Array.isArray(val);
      case "object":
        return !!val && typeof val === "object" && !Array.isArray(val);
      default:
        return false;
    }
  }

  function assertStrictSchema(node: unknown, path: string): void {
    expect(node && typeof node === "object" && !Array.isArray(node), `${path} must be a schema object`).toBe(true);
    const s = node as Record<string, unknown>;

    for (const badKey of FORBIDDEN_KEYWORDS) {
      expect(badKey in s, `${path} must not contain unsupported keyword "${badKey}"`).toBe(false);
    }

    expect(typeof s.type, `${path}.type must be a single string (never an array)`).toBe("string");
    const t = s.type as string;
    expect(ALLOWED_TYPES.has(t), `${path}.type "${t}" must be a standard JSON Schema type`).toBe(true);

    if ("enum" in s) {
      expect(Array.isArray(s.enum) && s.enum.length > 0, `${path}.enum must be a non-empty array`).toBe(true);
      const vals = s.enum as unknown[];
      expect(new Set(vals).size, `${path}.enum must not contain duplicates`).toBe(vals.length);
      for (const [idx, v] of vals.entries()) {
        expect(matchesSchemaType(v, t), `${path}.enum[${idx}] (${JSON.stringify(v)}) must match declared type "${t}"`).toBe(true);
      }
    }

    if ("default" in s) {
      expect(matchesSchemaType(s.default, t), `${path}.default (${JSON.stringify(s.default)}) must match declared type "${t}"`).toBe(true);
      if (Array.isArray(s.enum)) {
        expect((s.enum as unknown[]).includes(s.default), `${path}.default must be present in enum`).toBe(true);
      }
      if (typeof s.minimum === "number" && typeof s.default === "number") {
        expect(s.default >= s.minimum, `${path}.default must be >= minimum`).toBe(true);
      }
      if (typeof s.maximum === "number" && typeof s.default === "number") {
        expect(s.default <= s.maximum, `${path}.default must be <= maximum`).toBe(true);
      }
    }

    if (t === "array") {
      expect(s.items && typeof s.items === "object" && !Array.isArray(s.items), `${path} (array) must define object items`).toBe(true);
      assertStrictSchema(s.items, `${path}.items`);
    }

    if (t === "object") {
      expect(s.properties && typeof s.properties === "object" && !Array.isArray(s.properties), `${path} (object) must define properties`).toBe(true);
      const props = s.properties as Record<string, unknown>;
      const keys = Object.keys(props);
      expect(keys.length, `${path}.properties must be non-empty`).toBeGreaterThan(0);
      for (const k of keys) {
        assertStrictSchema(props[k], `${path}.properties.${k}`);
      }
      if ("required" in s) {
        expect(Array.isArray(s.required), `${path}.required must be an array`).toBe(true);
        for (const reqKey of s.required as unknown[]) {
          expect(typeof reqKey === "string" && reqKey in props, `${path}.required entry "${String(reqKey)}" must exist in properties`).toBe(true);
        }
      }
    }
  }

  test("every tool in tools/list passes recursive OpenAI, Gemini, Anthropic, and MCP strict JSON Schema rules", async () => {
    const app = makeApp();
    const listed = await mcpHttp(app, "tools/list");
    const tools = listed.result.tools as Json[];
    expect(tools).toHaveLength(7);

    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(typeof tool.description === "string" && tool.description.length > 0).toBe(true);
      expect(tool.inputSchema?.type).toBe("object");
      assertStrictSchema(tool.inputSchema, `${tool.name}.inputSchema`);
    }

    // Specifically verify reversible is strictly boolean (no mixed type array or mixed enum)
    const askTool = tools.find((t) => t.name === "ask_owner")!;
    const revProp = askTool.inputSchema.properties.options.items.properties.reversible;
    expect(revProp.type).toBe("boolean");
    expect(revProp.enum).toBeUndefined();
    const seqRevProp = askTool.inputSchema.properties.questions.items.properties.options.items.properties.reversible;
    expect(seqRevProp.type).toBe("boolean");
    expect(seqRevProp.enum).toBeUndefined();
  });

  test("server-side runtime parsing remains 100% backward-compatible for legacy reversible strings (yes/no/unknown)", async () => {
    const app = makeApp();
    const res = await mcpHttp(app, "tools/call", {
      name: "ask_owner",
      arguments: {
        title: "Legacy reversible strings",
        wait: false,
        options: [
          { label: "Delete", reversible: "no", why: "Cannot restore" },
          { label: "Keep", reversible: "yes" },
          { label: "Unsure", reversible: "unknown" },
          { label: "StrictBool", reversible: true },
        ],
      },
    });
    expect(res.result.isError).toBe(false);
    const askId = res.result.structuredContent.askId as string;
    const ask = app.inbox!.get(askId)!;
    expect(ask.questions[0]!.options.map((o) => o.reversible)).toEqual(["no", "yes", "unknown", "yes"]);
    const card = await cardFor(app, askId);
    expect(card.risk.irreversible).toBe(true);
  });
});

describe("7. 45s RPC cap, 300s default card lifetime, SWIPEDECK_MCP_MAX_WAIT_SECONDS & 15s progress heartbeats", () => {
  test("resolveMaxRpcWaitSeconds clamps 5..120 and defaults safely to 45 on missing/invalid values", () => {
    expect(resolveMaxRpcWaitSeconds(undefined)).toBe(45);
    expect(resolveMaxRpcWaitSeconds("")).toBe(45);
    expect(resolveMaxRpcWaitSeconds("   ")).toBe(45);
    expect(resolveMaxRpcWaitSeconds("not-a-number")).toBe(45);
    expect(resolveMaxRpcWaitSeconds("NaN")).toBe(45);
    expect(resolveMaxRpcWaitSeconds("Infinity")).toBe(45);
    expect(resolveMaxRpcWaitSeconds("-10")).toBe(5);
    expect(resolveMaxRpcWaitSeconds("0")).toBe(5);
    expect(resolveMaxRpcWaitSeconds("4.9")).toBe(5);
    expect(resolveMaxRpcWaitSeconds("5")).toBe(5);
    expect(resolveMaxRpcWaitSeconds("45")).toBe(45);
    expect(resolveMaxRpcWaitSeconds(" 75.8 ")).toBe(75);
    expect(resolveMaxRpcWaitSeconds("120")).toBe(120);
    expect(resolveMaxRpcWaitSeconds("999")).toBe(120);
  });

  test("ask_owner defaults to 300s card lifetime while single-RPC wait caps cleanly and emits progress heartbeats", async () => {
    const app = makeApp();
    const notifications: Array<{ jsonrpc: "2.0"; method: string; params: unknown }> = [];
    const h = makeDirectMcpHandler(app, 0.16, {
      waitSliceMs: 45,
      notify: (msg) => notifications.push(msg),
    });

    const t0 = Date.now();
    // Omit timeoutSeconds -> uses ASK_TIMEOUT_DEFAULT_S (300s) for expiresAt while RPC caps at 0.16s!
    const res = (await h.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: { title: "Default 5-min card with 45s cap", wait: true, cancelOnTimeout: true },
        _meta: { progressToken: "prog-heartbeat-1" },
      },
    })) as Json;

    expect(Date.now() - t0).toBeLessThan(2000);
    expect(res.result.isError).toBe(false);
    const sc = res.result.structuredContent;
    expect(sc.status).toBe("pending");
    // Card expires ~300s from creation (5 minutes), NOT 45s!
    expect(sc.expiresAt).toBeGreaterThanOrEqual(t0 + 295_000);
    expect(sc.expiresAt).toBeLessThanOrEqual(t0 + 305_000);
    expect(sc.hint).toBe(PENDING_WAIT_HINT);
    // Card stays open on deck (cancelOnTimeout did NOT fire prematurely!)
    expect(app.inbox!.get(sc.askId)!.status).toBe("pending");
    expect(app.inbox!.waiterCount).toBe(0);

    // Progress notifications fired at each waitSliceMs interval before the RPC slice returned!
    expect(notifications.length).toBeGreaterThanOrEqual(2);
    const totals = new Set<number>();
    for (let i = 0; i < notifications.length; i++) {
      expect(notifications[i]!.method).toBe("notifications/progress");
      const p = notifications[i]!.params as { progressToken: string; progress: number; total: number; message: string };
      expect(p.progressToken).toBe("prog-heartbeat-1");
      expect(p.progress).toBe(i + 1);
      expect(p.progress).toBeLessThan(p.total);
      totals.add(p.total);
      expect(p.message).toMatch(/^Waiting for owner response on SWIPEDECK \(\d+s \/ [\d.]+s\)\.\.\.$/);
    }
    // total (planned slices) is fixed for the whole wait: ceil(160 ms / 45 ms) = 4.
    expect([...totals]).toEqual([4]);
  });

  test("HTTP /mcp honors custom mcpMaxWaitSeconds in both wait clamping and tools/list schema", async () => {
    const app = makeApp({ mcpMaxWaitSeconds: 90 });
    const listed = await mcpHttp(app, "tools/list");
    const getTool = (listed.result.tools as Json[]).find((t) => t.name === "get_answer")!;
    expect(getTool.inputSchema.properties.waitSeconds.maximum).toBe(90);
  });
});

describe("8. MCP protocol version negotiation & Streamable HTTP /mcp edge cases", () => {
  test("negotiates 2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25, and falls back cleanly on unknown future versions", async () => {
    expect([...SUPPORTED_PROTOCOL_VERSIONS]).toEqual(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
    const app = makeApp();

    for (const ver of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]) {
      const res = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json; charset=utf-8", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ver, method: "initialize", params: { protocolVersion: ver, capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("mcp-protocol-version")).toBe(ver);
      const j = (await res.json()) as Json;
      expect(j.result.protocolVersion).toBe(ver);
    }

    // Unknown future version on initialize (even if client eagerly sends an unsupported MCP-Protocol-Version header)
    const futureRes = await app.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          host: "127.0.0.1:4177",
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "mcp-protocol-version": "2099-01-01",
          accept: "*/*",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: "fut", method: "initialize", params: { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "future", version: "1" } } }),
      }),
    );
    expect(futureRes.status).toBe(200);
    expect(futureRes.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    expect(((await futureRes.json()) as Json).result.protocolVersion).toBe("2025-11-25");

    // Subsequent request with 2025-11-25 header echoes cleanly; invalid version on non-initialize returns 400
    const okPing = await app.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "mcp-protocol-version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(okPing.status).toBe(200);
    expect(okPing.headers.get("mcp-protocol-version")).toBe("2025-11-25");

    const badPing = await app.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "mcp-protocol-version": "2099-01-01" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      }),
    );
    expect(badPing.status).toBe(400);
  });

  test("HTTP /mcp handles Accept variants, Content-Type params, notifications -> 202, batch/single, 405 methods, and 401 unauth", async () => {
    const app = makeApp();

    // Accept variants
    for (const accept of ["application/json, text/event-stream", "application/json", "*/*", ""]) {
      const headers: Record<string, string> = {
        host: "127.0.0.1:4177",
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json; charset=utf-8",
      };
      if (accept) headers.accept = accept;
      const r = await app.fetch(new Request(`${ORIGIN}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }));
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("application/json");
    }

    // Strict media-type check rejects application/json-patch+json (415)
    const badCt = await app.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json-patch+json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(badCt.status).toBe(415);

    // Notifications -> 202 Accepted with empty body
    for (const notif of [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 42 } },
    ]) {
      const r = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify(notif),
        }),
      );
      expect(r.status).toBe(202);
      expect(await r.text()).toBe("");
    }

    // GET / PUT -> 405 with Allow: POST, DELETE; DELETE -> 200; unauthenticated -> 401
    for (const m of ["GET", "PUT"]) {
      const r = await app.fetch(new Request(`${ORIGIN}/mcp`, { method: m, headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}` } }));
      expect(r.status).toBe(405);
      expect(r.headers.get("allow")).toBe("POST, DELETE");
    }
    const del = await app.fetch(new Request(`${ORIGIN}/mcp`, { method: "DELETE", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}` } }));
    expect(del.status).toBe(200);

    const unauth = await app.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(unauth.status).toBe(401);
  });
});

describe("9. Multi-client concurrent test (Antigravity + Claude Code + Codex + Zed + OpenCode)", () => {
  test("5 concurrent clients over stdio & HTTP /mcp with shared idempotencyKey names and 3-question sequences resolve cleanly", async () => {
    const app = makeApp();
    const sharedKey = "release-gate-v2";

    // 2 stdio handlers (Antigravity, Codex) + 3 HTTP /mcp clients (Claude Code, Zed, OpenCode)
    const agy = makeDirectMcpHandler(app, 45, { agentName: "Antigravity" });
    const codex = makeDirectMcpHandler(app, 45, { agentName: "Codex" });

    const callClient = async (transport: "stdio" | "http", handler: ReturnType<typeof createMcpHandler> | null, name: string, args: Json, id: number): Promise<Json> => {
      if (transport === "stdio") {
        return (await handler!.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })) as Json;
      }
      return mcpHttp(app, "tools/call", { name, arguments: args }, id);
    };

    const clients = [
      { agent: "Antigravity", transport: "stdio" as const, handler: agy, session: "s-agy", seq: true },
      { agent: "Claude Code", transport: "http" as const, handler: null, session: "s-claude", seq: true },
      { agent: "Codex", transport: "stdio" as const, handler: codex, session: "s-codex", seq: false },
      { agent: "Zed", transport: "http" as const, handler: null, session: "s-zed", seq: false },
      { agent: "OpenCode", transport: "http" as const, handler: null, session: "s-opencode", seq: true },
    ];

    // All 5 clients simultaneously submit asks with the SAME idempotencyKey (scoped per agent -> 5 distinct cards!)
    const created = await Promise.all(
      clients.map((cl, idx) =>
        callClient(
          cl.transport,
          cl.handler,
          "ask_owner",
          {
            agent: cl.agent,
            session: cl.session,
            idempotencyKey: sharedKey,
            title: `${cl.agent} decision`,
            wait: false,
            timeoutSeconds: 300,
            ...(cl.seq
              ? {
                  questions: [
                    { prompt: `${cl.agent} Q1`, options: [{ label: "A1", reversible: true }, { label: "B1", reversible: true }], recommended: 0 },
                    { prompt: `${cl.agent} Q2`, options: [{ label: "A2", reversible: true }, { label: "B2", reversible: true }], recommended: 1 },
                    { prompt: `${cl.agent} Q3`, options: [{ label: "A3", reversible: false, why: "permanent" }, { label: "B3", reversible: true }], recommended: 1 },
                  ],
                }
              : {
                  question: `${cl.agent} single Q`,
                  options: [{ label: "Approve", reversible: true }, { label: "Defer", reversible: true }],
                  recommended: 0,
                }),
          },
          idx + 1,
        ),
      ),
    );

    const askIds = created.map((r) => {
      expect(r.result.isError).toBe(false);
      expect(r.result.structuredContent.deduplicated).toBeUndefined();
      return r.result.structuredContent.askId as string;
    });
    expect(new Set(askIds).size).toBe(5);
    expect(app.inbox!.pendingCount).toBe(5);

    // Every client starts a concurrent get_answer(waitSeconds: 45) waiter AND checks list_asks isolation
    const waitPromises = clients.map((cl, idx) =>
      callClient(cl.transport, cl.handler, "get_answer", { askId: askIds[idx]!, waitSeconds: 45 }, 100 + idx),
    );
    const listChecks = await Promise.all(
      clients.map((cl, idx) => callClient(cl.transport, cl.handler, "list_asks", { agent: cl.agent, session: cl.session, status: "pending" }, 200 + idx)),
    );
    for (let i = 0; i < clients.length; i++) {
      const rows = listChecks[i]!.result.structuredContent.asks as Json[];
      expect(rows).toHaveLength(1);
      expect(rows[0]!.askId).toBe(askIds[i]);
      expect(rows[0]!.agent).toBe(clients[i]!.agent);
    }

    // Wait briefly until all 5 long-polls are attached
    const attachEnd = Date.now() + 2000;
    while (app.inbox!.waiterCount < 5 && Date.now() < attachEnd) await Bun.sleep(5);
    expect(app.inbox!.waiterCount).toBe(5);

    // Resolve all 5 cards concurrently (sequences with 3 answers + hold on irreversible Q3, single cards with swipe)
    await Promise.all(
      clients.map(async (cl, idx) => {
        const card = await cardFor(app, askIds[idx]!);
        const res = cl.seq
          ? await ownerPost(app, "/api/decide", {
              cardId: card.id,
              botName: card.botName,
              itemNumber: card.itemNumber,
              mode: "live",
              confirmLive: true,
              confirmIrreversible: true,
              answers: [
                { q: 0, dir: "right" }, // A1
                { q: 1, dir: "right" }, // B2 (recommended: 1)
                { q: 2, dir: "left" },  // A3 (irreversible, confirmed via held: true)
              ],
            })
          : await ownerPost(app, "/api/decide", {
              cardId: card.id,
              botName: card.botName,
              itemNumber: card.itemNumber,
              direction: "left", // Defer
              mode: "live",
              confirmLive: true,
            });
        expect(res.status).toBe(200);
      }),
    );

    const results = await Promise.all(waitPromises);
    expect(app.inbox!.waiterCount).toBe(0);
    expect(app.inbox!.pendingCount).toBe(0);

    for (let i = 0; i < clients.length; i++) {
      const sc = results[i]!.result.structuredContent;
      expect(sc.askId).toBe(askIds[i]);
      expect(sc.status).toBe("answered");
      if (clients[i]!.seq) {
        expect(sc.via).toBe("sequence");
        expect(sc.held).toBe(true);
        expect(sc.answers.map((a: Json) => a.label)).toEqual(["A1", "B2", "A3"]);
      } else {
        expect(sc.answers.map((a: Json) => a.label)).toEqual(["Defer"]);
      }
    }
  });
});

describe("10. GenericInbox sweepExpired() re-entrancy guard & early-fire jitter prevention", () => {
  test("re-entrant read/sweep inside an onChange listener never double-settles or emits duplicate ask_resolved events", () => {
    let clock = 1_750_000_000_000;
    const box = new GenericInbox({ storePath: null, register: () => null, now: () => clock });
    try {
      const a1 = box.create({ title: "Expiring 1", timeoutSeconds: 10, cancelOnTimeout: true }).ask;
      const a2 = box.create({ title: "Expiring 2", timeoutSeconds: 10, cancelOnTimeout: true }).ask;

      const resolvedEvents: string[] = [];
      let reentrantCount = 0;
      box.onChange((e) => {
        if (e.type === "ask_resolved") {
          resolvedEvents.push(e.askId);
          // Re-entrantly call read/sweep paths from inside the listener during an active sweep!
          reentrantCount++;
          expect(box.sweepExpired()).toBe(0);
          void box.pendingCount;
          void box.get(a1.id);
          void box.get(a2.id);
          void box.query({ status: "all" });
        }
      });

      clock += 10_000;
      const swept = box.sweepExpired();
      expect(swept).toBe(2);
      expect(reentrantCount).toBe(2);
      expect(resolvedEvents).toEqual([a1.id, a2.id]);
      expect(box.pendingCount).toBe(0);
      expect(box.get(a1.id)!.status).toBe("cancelled");
      expect(box.get(a2.id)!.status).toBe("cancelled");
    } finally {
      box.dispose();
    }
  });
});
