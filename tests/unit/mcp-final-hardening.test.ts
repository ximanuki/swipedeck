// Final cross-client MCP hardening regressions:
// (a) prose / instructions / hints built from the resolved per-RPC cap (no stale hardcoded 45 s)
// (b) programmatic createApp({ mcpMaxWaitSeconds }) clamping (5..120, invalid -> 45) matching the env path
// (c) HTTP /mcp client disconnect (req.signal) aborts the long-poll and frees its waiter at once
// (d) stdio bridge survives a transient server outage (ECONNREFUSED / 503) and recovers when it comes back
// (e) multi-question sequence + idempotencyKey + cap boundary + get_answer full answers + list_asks summary
// (f) GenericInbox: a throwing waiter never counts as a store failure, and sweeps always re-arm the timer
// (g) same-id in-flight requests: notifications/cancelled aborts all, each finally removes only its own
// plus argument edge cases (timeoutSeconds 0 + cancelOnTimeout, strings, negatives, non-finite).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildTools,
  createMcpHandler,
  INVALID_PARAMS,
  MAX_RPC_WAIT_SECONDS,
  mcpInstructions,
  pendingWaitHint,
  resolveMaxRpcWaitSeconds,
  TRANSIENT_RETRY_GUIDANCE,
} from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { GenericInbox } from "../../src/server/inbox";
import { createApp, startServer, type App, type AppOptions } from "../../src/server/index";
import { mcpHttpRpcWaitCapS } from "../../src/server/mcp-http";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { Card, QueueResponse } from "../../src/shared/types";
import { killChildren, track } from "../fixtures/children";

type Json = Record<string, any>;
const ROOT = resolve(import.meta.dir, "../..");
const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "final-hardening-mcp-token-".padEnd(48, "h");
const SESSION = "f".repeat(43);

let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-mcp-final-")));
});

afterAll(async () => {
  await killChildren();
  rmSync(dir, { recursive: true, force: true });
});

function appOptions(extra: Partial<AppOptions> = {}): AppOptions {
  return {
    publicDir: resolve(ROOT, "public"),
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
  };
}

function makeApp(extra: Partial<AppOptions> = {}): App {
  return createApp(appOptions(extra));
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
      headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify(body),
    }),
  );
}

function mcpRequest(method: string, params?: unknown, id: number | string = 1, signal?: AbortSignal, extraHeaders: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json", ...extraHeaders },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }),
    ...(signal ? { signal } : {}),
  });
}

async function mcpHttp(app: App, method: string, params?: unknown, id: number | string = 1): Promise<Json> {
  const res = await app.fetch(mcpRequest(method, params, id));
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}

function appFetchFor(app: App): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const headers = new Headers(req.headers);
    headers.set("host", "127.0.0.1:4177");
    return app.fetch(new Request(req, { headers }));
  }) as typeof fetch;
}

function directHandler(app: App, maxRpcWaitSeconds?: number, extra: { waitSliceMs?: number; fetch?: typeof fetch; log?: (m: string) => void } = {}) {
  return createMcpHandler({
    baseUrl: ORIGIN,
    readToken: () => TOKEN,
    version: "0.1.0",
    maxRpcWaitSeconds,
    waitSliceMs: extra.waitSliceMs,
    log: extra.log,
    fetch: extra.fetch ?? appFetchFor(app),
  });
}

function call(h: ReturnType<typeof createMcpHandler>, name: string, args: Json, id: number | string = 1): Promise<Json> {
  return h.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) as Promise<Json>;
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(5);
  }
}

async function cardFor(app: App, askId: string): Promise<Card> {
  const res = await app.fetch(new Request(`${ORIGIN}/api/queue`, { headers: { host: "127.0.0.1:4177" } }));
  const q = (await res.json()) as QueueResponse;
  const card = q.cards.find((c) => c.id === `inbox:${askId}`);
  if (!card) throw new Error(`card inbox:${askId} not found`);
  return card;
}

/** Every model-facing string a handler with this app exposes (instructions + all tool prose + schema). */
async function modelFacingText(app: App): Promise<{ instructions: string; tools: Json[]; all: string }> {
  const init = await mcpHttp(app, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const listed = await mcpHttp(app, "tools/list");
  const instructions = init.result.instructions as string;
  const tools = listed.result.tools as Json[];
  return { instructions, tools, all: `${instructions}\n${JSON.stringify(tools)}` };
}

// ---------------------------------------------------------------------------
// (a) dynamic cap prose
// ---------------------------------------------------------------------------

describe("(a) cap prose, instructions and hints follow the resolved per-RPC cap", () => {
  test("builders interpolate the cap everywhere (no stale 45 s for a 90 s cap)", () => {
    const tools = buildTools(90);
    const text = `${mcpInstructions(90)}\n${pendingWaitHint(90)}\n${JSON.stringify(tools)}`;
    expect(text).not.toMatch(/\b45\b/);
    expect(mcpInstructions(90)).toContain("blocks at most 90 s");
    expect(mcpInstructions(90)).toContain("waitSeconds: 90");
    expect(pendingWaitHint(90)).toContain("waitSeconds: 90");
    const get = tools.find((t) => t.name === "get_answer")!;
    expect(get.inputSchema.properties.waitSeconds.maximum).toBe(90);
    for (const t of tools.filter((t) => ["ask_owner", "get_answer", "list_asks"].includes(t.name))) {
      expect(t.description).toContain("90");
    }
    // Default builders still describe 45 s.
    expect(mcpInstructions()).toContain("blocks at most 45 s");
  });

  for (const raw of ["5", "90", "120"]) {
    test(`SWIPEDECK_MCP_MAX_WAIT_SECONDS=${raw}: schema maximum, instructions, tool prose and pending hint agree`, async () => {
      const prev = process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS;
      process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS = raw;
      try {
        const cap = Number(raw);
        const app = makeApp();
        const { instructions, tools, all } = await modelFacingText(app);
        expect(all).not.toMatch(/\b45 ?s\b/);
        expect(all).not.toContain("waitSeconds: 45");
        expect(instructions).toContain(`blocks at most ${cap} s`);
        expect(instructions).toContain(`waitSeconds: ${cap} }`);
        const get = tools.find((t) => t.name === "get_answer")!;
        expect(get.inputSchema.properties.waitSeconds.maximum).toBe(cap);
        const ask = tools.find((t) => t.name === "ask_owner")!;
        expect(ask.description).toContain(`waits at most ${cap} s`);
        expect(ask.inputSchema.properties.wait.description).toContain(`min(timeoutSeconds, ${cap})`);
        const list = tools.find((t) => t.name === "list_asks")!;
        expect(list.description).toContain(`waitSeconds: ${cap}`);

        // Runtime hint + readable text on a non-blocking read of a pending ask use the same cap.
        const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: `cap ${cap}` })).json()) as Json;
        const res = await mcpHttp(app, "tools/call", { name: "get_answer", arguments: { askId: created.ask.id } });
        expect(res.result.structuredContent.hint).toBe(pendingWaitHint(cap));
        expect(res.result.content[0].text).toContain(`waitSeconds: ${cap} }`);
        const listed = await mcpHttp(app, "tools/call", { name: "list_asks", arguments: {} });
        expect(listed.result.content[0].text).toContain(`waitSeconds: ${cap} }`);
      } finally {
        if (prev === undefined) delete process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS;
        else process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS = prev;
      }
    });
  }

  test("a direct handler cap >= 5 is floored/clamped so runtime and advertised cap match", () => {
    const app = makeApp();
    expect(directHandler(app, 45.9).rpcWaitCapS).toBe(45);
    expect(directHandler(app, 45.9).advertisedCapS).toBe(45);
    expect(directHandler(app, 500).rpcWaitCapS).toBe(120);
    expect(directHandler(app, Number.NaN).rpcWaitCapS).toBe(MAX_RPC_WAIT_SECONDS);
  });
});

// ---------------------------------------------------------------------------
// (b) programmatic clamping
// ---------------------------------------------------------------------------

describe("(b) createApp({ mcpMaxWaitSeconds }) is clamped exactly like the env var", () => {
  test("resolveMaxRpcWaitSeconds / mcpHttpRpcWaitCapS clamp numbers and strings identically", () => {
    for (const [input, want] of [
      [2, 5],
      [0, 5],
      [-30, 5],
      [5, 5],
      [44.9, 44],
      [120, 120],
      [500, 120],
      [Number.NaN, 45],
      [Number.POSITIVE_INFINITY, 45],
    ] as const) {
      expect(resolveMaxRpcWaitSeconds(input)).toBe(want);
      expect(mcpHttpRpcWaitCapS(input)).toBe(want);
      expect(resolveMaxRpcWaitSeconds(String(input))).toBe(want);
    }
    expect(resolveMaxRpcWaitSeconds("abc")).toBe(45);
    expect(resolveMaxRpcWaitSeconds("  ")).toBe(45);
    expect(resolveMaxRpcWaitSeconds(undefined)).toBe(45);
  });

  for (const [input, want] of [
    [2, 5],
    [500, 120],
    [Number.NaN, 45],
    [90, 90],
  ] as const) {
    test(`mcpMaxWaitSeconds: ${input} -> schema maximum and instructions say ${want}`, async () => {
      const prev = process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS;
      delete process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS;
      try {
        const { instructions, tools } = await modelFacingText(makeApp({ mcpMaxWaitSeconds: input }));
        expect(tools.find((t) => t.name === "get_answer")!.inputSchema.properties.waitSeconds.maximum).toBe(want);
        expect(instructions).toContain(`blocks at most ${want} s`);
      } finally {
        if (prev !== undefined) process.env.SWIPEDECK_MCP_MAX_WAIT_SECONDS = prev;
      }
    });
  }

  test(
    "runtime wait honours the clamped cap: mcpMaxWaitSeconds 2 -> get_answer(waitSeconds: 60) returns pending after ~5 s",
    async () => {
      const app = makeApp({ mcpMaxWaitSeconds: 2 });
      const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "clamped runtime" })).json()) as Json;
      const t0 = Date.now();
      const res = await mcpHttp(app, "tools/call", { name: "get_answer", arguments: { askId: created.ask.id, waitSeconds: 60 } });
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeGreaterThanOrEqual(4_800);
      expect(elapsed).toBeLessThan(8_000);
      const sc = res.result.structuredContent;
      expect(sc.status).toBe("pending");
      expect(sc.waitedSeconds).toBeLessThanOrEqual(6);
      expect(sc.hint).toBe(pendingWaitHint(5));
      expect(app.inbox!.waiterCount).toBe(0);
    },
    15_000,
  );
});

// ---------------------------------------------------------------------------
// (c) HTTP disconnect
// ---------------------------------------------------------------------------

describe("(c) HTTP /mcp client disconnect aborts the pending long-poll immediately", () => {
  test("aborting the HTTP request mid-wait frees the waiter and in-flight call well before the 45 s cap", async () => {
    const app = makeApp();
    const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "disconnect me" })).json()) as Json;
    const ac = new AbortController();
    const t0 = Date.now();
    const pending = app.fetch(mcpRequest("tools/call", { name: "get_answer", arguments: { askId: created.ask.id, waitSeconds: 45 } }, 7, ac.signal));
    await until(() => app.inbox!.waiterCount === 1);
    ac.abort();
    const settled = await Promise.race([
      pending.then(
        (r) => ({ kind: "response" as const, status: r.status }),
        () => ({ kind: "rejected" as const, status: 0 }),
      ),
      Bun.sleep(3_000).then(() => ({ kind: "timeout" as const, status: 0 })),
    ]);
    expect(settled.kind).not.toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(3_000);
    if (settled.kind === "response") expect(settled.status).not.toBe(200);
    await until(() => app.inbox!.waiterCount === 0, 1000);
    // The card itself stays open: a disconnect only ends this RPC, never the ask.
    expect(app.inbox!.get(created.ask.id)!.status).toBe("pending");
  });

  test("MCP-Protocol-Version header is trimmed before validation", async () => {
    const app = makeApp();
    const res = await app.fetch(mcpRequest("ping", undefined, 1, undefined, { "mcp-protocol-version": "  2025-11-25\t" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    const bad = await app.fetch(mcpRequest("ping", undefined, 2, undefined, { "mcp-protocol-version": " 1999-01-01 " }));
    expect(bad.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// (d) transient server outage
// ---------------------------------------------------------------------------

class StdioClient {
  private proc: ReturnType<typeof Bun.spawn>;
  private nextId = 1;
  private waiting = new Map<number, (msg: Json) => void>();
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
        const msg = JSON.parse(line) as Json;
        if (msg.id !== undefined && msg.id !== null && this.waiting.has(msg.id)) {
          this.waiting.get(msg.id)!(msg);
          this.waiting.delete(msg.id);
        }
      }
    }
  }

  get alive(): boolean {
    return this.proc.exitCode === null && this.proc.signalCode === null;
  }

  call(name: string, args: Json): Promise<Json> {
    const id = this.nextId++;
    const p = new Promise<Json>((resolve) => this.waiting.set(id, resolve));
    (this.proc.stdin as import("bun").FileSink).write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n");
    return p;
  }

  async close(): Promise<number> {
    (this.proc.stdin as import("bun").FileSink).end();
    await this.done;
    return await this.proc.exited;
  }
}

describe("(d) stdio bridge survives a transient SWIPEDECK outage and recovers", () => {
  test(
    "real stdio process: ECONNREFUSED -> 503 -> server back up; never crashes, errors are retryable and actionable",
    async () => {
      // Reserve a free port, then free it so the first call gets ECONNREFUSED.
      const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
      const port = probe.port;
      probe.stop(true);
      const c = new StdioClient({ SWIPEDECK_URL: `http://127.0.0.1:${port}`, SWIPEDECK_INBOX_TOKEN: TOKEN });
      let server: ReturnType<typeof startServer>["server"] | null = null;
      let unavailable: ReturnType<typeof Bun.serve> | null = null;
      try {
        // 1. Server down: connection refused.
        const down = await c.call("ask_owner", { title: "while down", wait: false, idempotencyKey: "outage-1" });
        expect(down.result.isError).toBe(true);
        expect(down.result.structuredContent.retryable).toBe(true);
        expect(down.result.structuredContent.error).toContain("not reachable");
        expect(down.result.structuredContent.error).toContain("idempotencyKey");
        expect(down.result.structuredContent.error).toContain("list_asks");
        expect(c.alive).toBe(true);

        // 2. Restarting behind a proxy: 503 with a non-JSON body.
        unavailable = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("<html>restarting</html>", { status: 503, statusText: "Service Unavailable" }) });
        const restarting = await c.call("list_asks", {});
        expect(restarting.result.isError).toBe(true);
        expect(restarting.result.structuredContent.retryable).toBe(true);
        expect(restarting.result.structuredContent.error).toContain("temporarily unavailable (503");
        expect(restarting.result.structuredContent.error).toContain(TRANSIENT_RETRY_GUIDANCE);
        expect(c.alive).toBe(true);
        unavailable.stop(true);
        unavailable = null;

        // 3. Server back up: the same retry succeeds, and a second retry is deduplicated (no duplicate card).
        ({ server } = startServer({ ...appOptions(), host: "127.0.0.1", port }));
        const ok = await c.call("ask_owner", { title: "while down", wait: false, idempotencyKey: "outage-1" });
        expect(ok.result.isError).toBe(false);
        expect(ok.result.structuredContent.status).toBe("pending");
        const again = await c.call("ask_owner", { title: "while down", wait: false, idempotencyKey: "outage-1" });
        expect(again.result.structuredContent.deduplicated).toBe(true);
        expect(again.result.structuredContent.askId).toBe(ok.result.structuredContent.askId);
        const listed = await c.call("list_asks", { status: "pending" });
        expect(listed.result.structuredContent.count).toBe(1);
        expect(c.alive).toBe(true);
      } finally {
        unavailable?.stop(true);
        server?.stop(true);
        expect(await c.close()).toBe(0);
      }
      expect(c.stderr).not.toMatch(/unhandled|uncaught/i);
    },
    20_000,
  );

  test("a long-poll that hits ECONNREFUSED / 503 mid-wait keeps waiting and returns the owner's answer", async () => {
    const app = makeApp();
    const real = appFetchFor(app);
    let waitCalls = 0;
    const logs: string[] = [];
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/wait?")) {
        waitCalls++;
        if (waitCalls === 1) throw Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), { code: "ECONNREFUSED" });
        if (waitCalls === 2) return new Response("bad gateway", { status: 502 });
        if (waitCalls === 3) return Response.json({ ok: false, code: "unavailable", error: "restarting" }, { status: 503 });
      }
      return real(input, init);
    }) as typeof fetch;
    const h = directHandler(app, 30, { waitSliceMs: 200, fetch: flaky, log: (m) => logs.push(m) });
    const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "survive restart", question: "Go?", options: [{ label: "Yes" }, { label: "No" }] })).json()) as Json;
    const askId = created.ask.id as string;
    const waiting = call(h, "get_answer", { askId, waitSeconds: 30 });
    await until(() => waitCalls >= 4 && app.inbox!.waiterCount === 1, 8_000);
    const card = await cardFor(app, askId);
    expect((await ownerPost(app, "/api/decide", { cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, direction: "right", mode: "live", confirmLive: true })).status).toBe(200);
    const res = await waiting;
    expect(res.result.isError).toBe(false);
    expect(res.result.structuredContent.status).toBe("answered");
    expect(logs.filter((l) => l.includes("transient outage")).length).toBe(3);
    expect(app.inbox!.waiterCount).toBe(0);
    expect(h.inflightCount).toBe(0);
  }, 15_000);

  test("a non-transient refusal (401) is NOT marked retryable", async () => {
    const app = makeApp();
    const h = createMcpHandler({ baseUrl: ORIGIN, readToken: () => "wrong-token".padEnd(48, "x"), version: "0", fetch: appFetchFor(app) });
    const res = await call(h, "list_asks", {});
    expect(res.result.isError).toBe(true);
    expect(res.result.structuredContent.retryable).toBeUndefined();
    expect(res.result.structuredContent.error).toContain("401");
  });
});

// ---------------------------------------------------------------------------
// (e) sequence + idempotencyKey + cap boundary + get_answer + list_asks
// ---------------------------------------------------------------------------

describe("(e) multi-question sequence end to end", () => {
  test("questions + idempotencyKey + 45 s cap boundary + get_answer full answers + list_asks summary", async () => {
    const app = makeApp();
    const h = directHandler(app); // default 45 s cap
    const args = {
      agent: "Codex",
      title: "Release plan",
      session: "release-thread",
      idempotencyKey: "release-plan-1",
      wait: false,
      questions: [
        { prompt: "Channel?", options: [{ label: "Beta" }, { label: "Stable" }], recommended: 0 },
        { prompt: "When?", options: [{ label: "Today" }, { label: "Friday" }], recommended: 1 },
        { prompt: "Notify?", options: [{ label: "Yes" }, { label: "No" }] },
      ],
    };
    const first = await call(h, "ask_owner", args, 1);
    expect(first.result.isError).toBe(false);
    const askId = first.result.structuredContent.askId as string;
    expect(first.result.structuredContent).toMatchObject({ status: "pending", waiting: false, idempotencyKey: "release-plan-1" });
    const dup = await call(h, "ask_owner", args, 2);
    expect(dup.result.structuredContent).toMatchObject({ askId, deduplicated: true, status: "pending" });
    expect(app.inbox!.pendingCount).toBe(1);

    // Exactly the cap is accepted; above it is capped (not rejected). Both wait on the same ask.
    const atCap = call(h, "get_answer", { askId, waitSeconds: 45 }, 3);
    const aboveCap = call(h, "get_answer", { askId, waitSeconds: 4_500 }, 4);
    await until(() => app.inbox!.waiterCount === 2);

    const card = await cardFor(app, askId);
    expect(card.kind).toBe("sequence");
    expect((await ownerPost(app, "/api/decide", {
      cardId: card.id,
      botName: card.botName,
      itemNumber: card.itemNumber,
      mode: "live",
      confirmLive: true,
      answers: [{ q: 0, dir: "left" }, { q: 1, dir: "right" }, { q: 2, dir: "right" }],
    })).status).toBe(200);

    const expected = [
      { q: 0, prompt: "Channel?", option: 1, label: "Stable", kind: "reply" },
      { q: 1, prompt: "When?", option: 1, label: "Friday", kind: "reply" },
      { q: 2, prompt: "Notify?", option: 0, label: "Yes", kind: "reply" },
    ];
    for (const r of await Promise.all([atCap, aboveCap])) {
      expect(r.result.isError).toBe(false);
      expect(r.result.structuredContent).toMatchObject({ askId, status: "answered", via: "sequence", answers: expected });
      expect(r.result.structuredContent.waitedSeconds).toBeUndefined();
      expect(r.result.content[0].text).toContain("Channel? → Stable");
    }
    expect(app.inbox!.waiterCount).toBe(0);

    // A retry with the same key after the answer returns the settled ask (with full answers) immediately.
    const settledDup = await call(h, "ask_owner", { ...args, wait: true }, 5);
    expect(settledDup.result.structuredContent).toMatchObject({ askId, deduplicated: true, status: "answered", answers: expected });

    const listed = await call(h, "list_asks", { session: "RELEASE", status: "answered" }, 6);
    expect(listed.result.structuredContent.count).toBe(1);
    expect(listed.result.structuredContent.asks[0]).toMatchObject({ askId, status: "answered", agent: "Codex", idempotencyKey: "release-plan-1", answerSummary: "Stable / Friday / Yes" });
    expect(listed.result.content[0].text).toContain("waitSeconds: 45 }");
  });
});

// ---------------------------------------------------------------------------
// (f) GenericInbox waiter isolation + finally re-arm
// ---------------------------------------------------------------------------

describe("(f) GenericInbox: throwing waiters are isolated and sweeps always re-arm", () => {
  test("a throwing waiter during an expiry sweep is not a store failure: no backoff, other waiters woken, timer re-armed", async () => {
    let clock = 1_760_000_000_000;
    const logs: string[] = [];
    const box = new GenericInbox({ storePath: null, register: () => null, now: () => clock, log: (m) => logs.push(m) });
    try {
      const soon = box.create({ title: "Expires first", timeoutSeconds: 10, cancelOnTimeout: true }).ask;
      const later = box.create({ title: "Expires later", timeoutSeconds: 3_000, cancelOnTimeout: true }).ask;
      const internals = box as unknown as {
        waiters: Map<string, Set<() => void>>;
        expiryTimer: ReturnType<typeof setTimeout> | null;
        sweepBackoffUntil: number;
        sweepFailureBackoffMs: number;
      };
      // A real long-poll waiter plus a hostile one registered before it.
      const hostile = new Set<() => void>([() => {
        throw new Error("waiter exploded");
      }]);
      internals.waiters.set(soon.id, hostile);
      const woke = box.waitForResolution(soon.id, 60_000);
      expect(hostile.size).toBe(2);

      clock += 10_000;
      expect(box.sweepExpired()).toBe(1);
      expect(box.get(soon.id)!.status).toBe("cancelled");
      expect((await woke)!.status).toBe("cancelled");
      expect(internals.sweepBackoffUntil).toBe(0);
      expect(internals.sweepFailureBackoffMs).toBe(0);
      expect(logs.some((l) => l.includes("waiter callback failed"))).toBe(true);
      expect(logs.some((l) => l.includes("expiry sweep failed"))).toBe(false);
      // The remaining cancelOnExpiry ask still has a timer armed (re-armed from the sweep's finally).
      expect(box.get(later.id)!.status).toBe("pending");
      expect(internals.expiryTimer).not.toBeNull();
      expect(box.waiterCount).toBe(0);
    } finally {
      box.dispose();
    }
  });

  test("a throwing waiter on an owner answer / cancel never rolls the resolution back", async () => {
    const box = new GenericInbox({ storePath: null, register: () => null });
    try {
      const a = box.create({ title: "cancel me" }).ask;
      (box as unknown as { waiters: Map<string, Set<() => void>> }).waiters.set(a.id, new Set([() => {
        throw new Error("boom");
      }]));
      const view = box.cancel(a.id);
      expect(view!.status).toBe("cancelled");
      expect(box.get(a.id)!.status).toBe("cancelled");
    } finally {
      box.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// (g) same-id in-flight Set
// ---------------------------------------------------------------------------

describe("(g) concurrent requests reusing one JSON-RPC id", () => {
  test("notifications/cancelled aborts every call with that id; each finally removes only its own controller", async () => {
    const app = makeApp();
    const h = directHandler(app);
    const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "shared id" })).json()) as Json;
    const askId = created.ask.id as string;

    const a = call(h, "get_answer", { askId, waitSeconds: 45 }, 7);
    const b = call(h, "get_answer", { askId, waitSeconds: 45 }, 7);
    await until(() => app.inbox!.waiterCount === 2);
    expect(h.inflightCount).toBe(2);
    expect(h.inflightIdCount).toBe(1);

    // A quick third call with the same id finishes and must not drop the two waiting controllers.
    const quick = await call(h, "get_answer", { askId }, 7);
    expect(quick.result.structuredContent.status).toBe("pending");
    expect(h.inflightCount).toBe(2);
    expect(h.inflightIdCount).toBe(1);

    const t0 = Date.now();
    expect(await h.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7, reason: "user" } })).toBeNull();
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(h.inflightCount).toBe(0);
    expect(h.inflightIdCount).toBe(0);
    await until(() => app.inbox!.waiterCount === 0, 1000);
  });

  test("abortAll() aborts every controller including ones sharing an id", async () => {
    const app = makeApp();
    const h = directHandler(app);
    const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "abort all" })).json()) as Json;
    const calls = [call(h, "get_answer", { askId: created.ask.id, waitSeconds: 45 }, "x"), call(h, "get_answer", { askId: created.ask.id, waitSeconds: 45 }, "x")];
    await until(() => app.inbox!.waiterCount === 2);
    h.abortAll();
    expect((await Promise.all(calls)) as unknown[]).toEqual([null, null]);
    expect(h.inflightIdCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// argument edge cases
// ---------------------------------------------------------------------------

describe("argument edge cases: timeoutSeconds 0, strings, negatives, non-finite", () => {
  test("timeoutSeconds: 0 + cancelOnTimeout: true is rejected cleanly (wait true and false) without creating a card", async () => {
    const app = makeApp();
    const h = directHandler(app);
    for (const wait of [true, false]) {
      const res = await call(h, "ask_owner", { title: "zero", timeoutSeconds: 0, cancelOnTimeout: true, wait });
      expect(res.error.code).toBe(INVALID_PARAMS);
      expect(res.error.message).toContain("timeoutSeconds: 0 means no card expiry");
    }
    expect(app.inbox!.pendingCount).toBe(0);
  });

  test("timeoutSeconds: 0 without cancelOnTimeout means no expiry: wait:false returns at once, wait:true returns pending at once", async () => {
    const app = makeApp();
    const h = directHandler(app);
    const noWait = await call(h, "ask_owner", { title: "no expiry", timeoutSeconds: 0, wait: false });
    expect(noWait.result.structuredContent.status).toBe("pending");
    expect(noWait.result.structuredContent.expiresAt).toBeUndefined();
    const t0 = Date.now();
    const waited = await call(h, "ask_owner", { title: "no expiry wait", timeoutSeconds: 0, wait: true });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(waited.result.structuredContent.status).toBe("pending");
    expect(waited.result.structuredContent.expiresAt).toBeUndefined();
    expect(app.inbox!.pendingCount).toBe(2);
  });

  test("stringified, negative and non-finite seconds are rejected with readable INVALID_PARAMS errors", async () => {
    const app = makeApp();
    const h = directHandler(app);
    const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "args" })).json()) as Json;
    const cases: Array<[string, Json, string]> = [
      ["ask_owner", { title: "s", timeoutSeconds: "30" }, 'timeoutSeconds must be a finite number of seconds (0..3600), not string "30"'],
      ["ask_owner", { title: "n", timeoutSeconds: -5 }, "timeoutSeconds must be >= 0 seconds (got -5)"],
      ["ask_owner", { title: "i", timeoutSeconds: Number.POSITIVE_INFINITY }, "timeoutSeconds must be a finite number"],
      ["ask_owner", { title: "b", timeoutSeconds: true }, "not boolean"],
      ["get_answer", { askId: created.ask.id, waitSeconds: "45" }, 'waitSeconds must be a finite number of seconds (0..45), not string "45"'],
      ["get_answer", { askId: created.ask.id, waitSeconds: -1 }, "waitSeconds must be >= 0 seconds (got -1)"],
      ["get_answer", { askId: created.ask.id, waitSeconds: Number.NaN }, "waitSeconds must be a finite number"],
    ];
    for (const [name, args, msg] of cases) {
      const res = await call(h, name, args);
      expect(res.error.code).toBe(INVALID_PARAMS);
      expect(res.error.message).toContain(msg);
    }
    expect(app.inbox!.pendingCount).toBe(1);
  });
});
