// False-failure regression: an answer that WAS delivered must never be shown as "failed" and put back
// just because its HTTP response was lost (connection dropped / app suspended / proxy 5xx).
// Server: optional `requestId` idempotency (OutcomeStore + history.json), GET /api/outcome, 504
// send_unknown when the send command timed out, explicit idleTimeout.
// Client: AmbiguousSendError classification, keepalive size guard, OutcomeVerifier, "verifying" state.
// Every bot name, item number and title here is a synthetic fixture.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, serveOptions, SERVER_IDLE_TIMEOUT_S, SERVER_MAX_REQUEST_BODY_BYTES, startServer, type App } from "../../src/server/index";
import { bunRunner, type Runner, type RunResult } from "../../src/server/orca-adapter";
import { HistoryStore } from "../../src/server/history";
import { OutcomeStore } from "../../src/server/outcome-store";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { AmbiguousSendError, ApiError, apiPost, fetchOutcome, KEEPALIVE_MAX_BYTES, newRequestId, setToken } from "../../src/client/api";
import { MAX_AUTO_RETRIES, OutcomeVerifier, type VerifyEnd } from "../../src/client/send-outcome";
import { UndoQueue, type Timers } from "../../src/client/undo";
import { DeckState } from "../../src/client/state";
import { AssetVersionGuard } from "../../src/client/asset-guard";
import { toastShows } from "../../src/client/toast";
import { REQUEST_ID_RE, type Card, type OutcomeResponse } from "../../src/shared/types";
import { clientSource, ROOT } from "./helpers/client-source";

const ORIGIN = "http://127.0.0.1:4177";
const HOST = "127.0.0.1:4177";
const INBOX_TOKEN = "q".repeat(43);
const live = { mode: "live", confirmLive: true };

// ---------------------------------------------------------------------------
// Fake Orca: one bot (Harborlight) with items 61..64 waiting. Sends can be gated, time out or fail.
// ---------------------------------------------------------------------------
interface FakeOrca {
  runner: Runner;
  sends: string[][];
  waiting: Set<number>;
  /** item -> behaviour of `orchestration send` for it. */
  sendMode: Map<number, "ok" | "timeout" | "fail">;
  /** When set, `orchestration send` waits for it (concurrency tests). */
  gate: Promise<void> | null;
  /** When true, `bot item show` fails (assertLive -> 503 orca_unavailable). */
  showFails: boolean;
}

function fakeOrca(): FakeOrca {
  const f: FakeOrca = { runner: async () => ({ code: 0, stdout: "", stderr: "" }), sends: [], waiting: new Set([61, 62, 63, 64]), sendMode: new Map(), gate: null, showFails: false };
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = (n: number) => ({ number: n, owner: { name: "Harborlight" }, title: `Pier schedule ${n}`, status: f.waiting.has(n) ? "needs_you" : "in_progress", question: { eventId: `evt-${n}`, decisions: [] } });
  f.runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Harborlight", paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      if (f.gate) await f.gate;
      const n = Number(args[args.indexOf("--item") + 1]);
      f.sends.push(args);
      const mode = f.sendMode.get(n) ?? "ok";
      if (mode === "timeout") return { code: 143, stdout: "", stderr: "", timedOut: true };
      if (mode === "fail") return { code: 1, stdout: "", stderr: "orca: refused" };
      return ok({});
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      const items = [...f.waiting].sort((a, b) => a - b).map(item);
      return ok({ items, counts: { needs_you: items.length } });
    }
    if (args[2] === "show") {
      if (f.showFails) return { code: 1, stdout: "", stderr: "orca: unavailable" };
      return ok({ item: item(Number(args[3])), events: [] });
    }
    return ok({});
  };
  return f;
}

let dir: string;
function baseOpts(extra: Record<string, unknown> = {}) {
  return {
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    lexiconPath: join(dir, "LEXICON.md"),
    historyStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
    ...extra,
  };
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-outcome-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function post(app: App, path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token, ...headers },
      body: JSON.stringify(body),
    }),
  );
}
function getOutcome(app: App, requestId: string | null, headers: Record<string, string> = {}) {
  const q = requestId === null ? "" : `?requestId=${encodeURIComponent(requestId)}`;
  return app.fetch(new Request(`${ORIGIN}/api/outcome${q}`, { headers: { host: HOST, ...headers } }));
}
const loadQueue = async (app: App) => (await (await app.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers: { host: HOST } }))).json()) as { cards: Card[] };
const target = (n: number) => ({ cardId: `orca:Harborlight:${n}`, botName: "Harborlight", itemNumber: n });
const rid = (tag: string) => `rq-${tag}-${"0".repeat(8)}`;

// ---------------------------------------------------------------------------
// Server: idempotency, outcome endpoint, send_unknown
// ---------------------------------------------------------------------------
describe("server idempotency (Orca)", () => {
  test("duplicate POST with the same requestId -> replayed: true, exactly 1 send", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    const body = { ...target(61), direction: "right", ...live, requestId: rid("dup") };
    const a = await post(app, "/api/decide", body);
    expect(a.status).toBe(200);
    const aj = (await a.json()) as { sent: boolean; replayed?: boolean };
    expect(aj.sent).toBe(true);
    expect(aj.replayed).toBeUndefined();
    const b = await post(app, "/api/decide", body);
    expect(b.status).toBe(200);
    expect(((await b.json()) as { replayed?: boolean }).replayed).toBe(true);
    expect(orca.sends.length).toBe(1);
    const o = (await (await getOutcome(app, rid("dup"))).json()) as OutcomeResponse;
    expect(o).toMatchObject({ ok: true, state: "sent", result: { sent: true } });
  });

  test("concurrent 2x POST with the same requestId -> both 200, exactly 1 send", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    let open!: () => void;
    orca.gate = new Promise<void>((r) => (open = r));
    const body = { ...target(62), text: "two taps", chips: [], ...live, requestId: rid("conc") };
    const p1 = post(app, "/api/comment", body);
    const p2 = post(app, "/api/comment", body);
    await Bun.sleep(20);
    expect(((await (await getOutcome(app, rid("conc"))).json()) as OutcomeResponse).state).toBe("inflight");
    open();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const j1 = (await r1.json()) as { sent: boolean };
    const j2 = (await r2.json()) as { sent: boolean };
    expect(j1.sent && j2.sent).toBe(true);
    expect(orca.sends.length).toBe(1);
  });

  test("same requestId with a different card or action -> 409 request_id_conflict, 0 sends", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    let open!: () => void;
    orca.gate = new Promise<void>((r) => (open = r));
    const first = post(app, "/api/decide", { ...target(61), direction: "right", ...live, requestId: rid("cfl") });
    await Bun.sleep(10);
    // While in flight and after settling: another card, then another action on the same card.
    const otherCard = await post(app, "/api/decide", { ...target(62), direction: "right", ...live, requestId: rid("cfl") });
    expect(otherCard.status).toBe(409);
    expect(((await otherCard.json()) as { code: string }).code).toBe("request_id_conflict");
    open();
    expect((await first).status).toBe(200);
    const otherAction = await post(app, "/api/comment", { ...target(61), text: "x", chips: [], ...live, requestId: rid("cfl") });
    expect(otherAction.status).toBe(409);
    expect(((await otherAction.json()) as { code: string }).code).toBe("request_id_conflict");
    const otherCard2 = await post(app, "/api/clarify", { ...target(63), reason: "visual", ...live, requestId: rid("cfl") });
    expect(otherCard2.status).toBe(409);
    expect(orca.sends.length).toBe(1); // only the first request ever sent
  });

  test("a 409 target rejection is recorded: outcome 'rejected' and a replay returns the same 409", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    orca.waiting.delete(64); // the bot moved on: the live re-check refuses
    const body = { ...target(64), text: "late", chips: [], ...live, requestId: rid("rej") };
    const r = await post(app, "/api/comment", body);
    expect(r.status).toBe(409);
    const o = (await (await getOutcome(app, rid("rej"))).json()) as OutcomeResponse;
    expect(o).toMatchObject({ state: "rejected", status: 409, code: "stale_target" });
    const again = await post(app, "/api/comment", body);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe("stale_target");
    expect(orca.sends.length).toBe(0);
  });

  test("a definitive pre-send failure (503 orca_unavailable) is 'failed' and may run again", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    orca.showFails = true;
    const body = { ...target(61), direction: "left", ...live, requestId: rid("fail") };
    const r = await post(app, "/api/decide", body);
    expect(r.status).toBe(503);
    expect(((await (await getOutcome(app, rid("fail"))).json()) as OutcomeResponse).state).toBe("failed");
    orca.showFails = false;
    const retry = await post(app, "/api/decide", body);
    expect(retry.status).toBe(200);
    expect(orca.sends.length).toBe(1);
  });

  test("bunRunner timeout -> 504 send_unknown, card guarded (re-answer 409), never re-sent", async () => {
    const orca = fakeOrca();
    orca.sendMode.set(63, "timeout");
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    const body = { ...target(63), direction: "right", ...live, requestId: rid("tmo") };
    const r = await post(app, "/api/decide", body);
    expect(r.status).toBe(504);
    expect(((await r.json()) as { code: string }).code).toBe("send_unknown");
    expect(orca.sends.length).toBe(1);
    const o = (await (await getOutcome(app, rid("tmo"))).json()) as OutcomeResponse;
    expect(o).toMatchObject({ state: "unknown_after_send", code: "send_unknown" });
    // Same key: 504 again, nothing re-sent.
    expect((await post(app, "/api/decide", body)).status).toBe(504);
    // A fresh answer on the same card: the card is guarded like a sent one.
    const fresh = await post(app, "/api/decide", { ...target(63), direction: "right", ...live, requestId: rid("tmo2") });
    expect(fresh.status).toBe(409);
    expect((await loadQueue(app)).cards.some((c) => c.itemNumber === 63)).toBe(false); // 二重表示ガード
    expect(orca.sends.length).toBe(1);
  });

  test("a non-timeout non-zero CLI exit stays a definitive 502 orca_failed", async () => {
    const orca = fakeOrca();
    orca.sendMode.set(64, "fail");
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    const r = await post(app, "/api/decide", { ...target(64), direction: "right", ...live, requestId: rid("502") });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { code: string }).code).toBe("orca_failed");
    expect(((await (await getOutcome(app, rid("502"))).json()) as OutcomeResponse).state).toBe("failed");
  });

  test("restart: history.json confirms the key and a replay never re-sends", async () => {
    const histPath = join(dir, "restart-history.json");
    const orca = fakeOrca();
    const app1 = createApp({ ...baseOpts({ historyStorePath: histPath }), runner: orca.runner, providers: "orca" });
    await loadQueue(app1);
    const body = { ...target(62), direction: "right", ...live, requestId: rid("rst") };
    expect((await post(app1, "/api/decide", body)).status).toBe(200);
    const tmoOrca = fakeOrca();
    tmoOrca.sendMode.set(61, "timeout");
    const appT = createApp({ ...baseOpts({ historyStorePath: histPath }), runner: tmoOrca.runner, providers: "orca" });
    await loadQueue(appT);
    expect((await post(appT, "/api/decide", { ...target(61), direction: "right", ...live, requestId: rid("rst-u") })).status).toBe(504);
    expect(JSON.parse(readFileSync(histPath, "utf8")).items[0].requestId).toBe(rid("rst"));
    // "Restart": a new app with an empty OutcomeStore reading the same history.json.
    const orca2 = fakeOrca();
    const app2 = createApp({ ...baseOpts({ historyStorePath: histPath }), runner: orca2.runner, providers: "orca" });
    await loadQueue(app2);
    expect(((await (await getOutcome(app2, rid("rst"))).json()) as OutcomeResponse).state).toBe("sent");
    expect(((await (await getOutcome(app2, rid("rst-u"))).json()) as OutcomeResponse).state).toBe("unknown_after_send");
    const replay = await post(app2, "/api/decide", body);
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { replayed?: boolean }).replayed).toBe(true);
    expect((await post(app2, "/api/decide", { ...target(61), direction: "right", ...live, requestId: rid("rst-u") })).status).toBe(504);
    const conflict = await post(app2, "/api/comment", { ...target(62), text: "x", chips: [], ...live, requestId: rid("rst") });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { code: string }).code).toBe("request_id_conflict");
    expect(orca2.sends.length).toBe(0);
    expect(((await (await getOutcome(app2, rid("never-seen"))).json()) as OutcomeResponse).state).toBe("unknown");
  });

  test("requests without requestId keep working (backward compatible)", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    expect((await post(app, "/api/decide", { ...target(61), direction: "right", ...live })).status).toBe(200);
    expect(orca.sends.length).toBe(1);
  });
});

describe("server idempotency (generic inbox)", () => {
  const ask = async (app: App, agent: string) => {
    const r = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ agent, title: "Ferry timetable wording", question: "OK?", options: [{ label: "Yes", reversible: true }, { label: "No", reversible: true }] }),
      }),
    );
    return ((await r.json()) as { cardId: string }).cardId;
  };
  const inboxTarget = (cardId: string, agent: string) => ({ cardId, botName: agent, itemNumber: 0 });

  test("duplicate + concurrent + restart replay settle the ask exactly once", async () => {
    const inboxPath = join(dir, "inbox-store.json");
    const histPath = join(dir, "inbox-history.json");
    const opts = baseOpts({ historyStorePath: histPath, inboxStorePath: inboxPath, inboxToken: INBOX_TOKEN, providers: "inbox" });
    const app = createApp(opts);
    const cardId = await ask(app, "Ferrylog");
    const q = (await loadQueue(app)).cards.find((c) => c.id === cardId)!;
    const body = { ...inboxTarget(cardId, q.botName), itemNumber: q.itemNumber, direction: "right", ...live, requestId: rid("inb") };
    const [a, b] = await Promise.all([post(app, "/api/decide", body), post(app, "/api/decide", body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const c = await post(app, "/api/decide", body);
    expect(c.status).toBe(200);
    expect(((await c.json()) as { replayed?: boolean }).replayed).toBe(true);
    // Without the key, a second answer is refused by the inbox itself (it is settled once).
    const noKey = await post(app, "/api/decide", { ...body, requestId: undefined });
    expect(noKey.status).toBe(409);
    // Restart: new app, same stores.
    const app2 = createApp(opts);
    expect(((await (await getOutcome(app2, rid("inb"))).json()) as OutcomeResponse).state).toBe("sent");
    const d = await post(app2, "/api/decide", body);
    expect(d.status).toBe(200);
    expect(((await d.json()) as { replayed?: boolean }).replayed).toBe(true);
    const history = (await (await app2.fetch(new Request(`${ORIGIN}/api/history`, { headers: { host: HOST } }))).json()) as { items: Array<{ cardId: string }> };
    expect(history.items.filter((h) => h.cardId === cardId).length).toBe(1); // settled (and listed) once
  });
});

describe("GET /api/outcome guard + requestId validation", () => {
  let app: App;
  beforeAll(() => {
    app = createApp({ ...baseOpts(), runner: fakeOrca().runner, providers: "orca" });
  });
  test("bad host / bad origin -> 403 (same guardRequest as every browser route)", async () => {
    expect((await getOutcome(app, rid("g"), { host: "evil.example:4177" })).status).toBe(403);
    const r = await getOutcome(app, rid("g"), { origin: "https://evil.example" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { code: string }).code).toBe("bad_origin");
  });
  test("missing / malformed requestId -> 400 bad_request_id", async () => {
    for (const v of [null, "", "short", "has space 12345", "x".repeat(65), "ünïcode-12345"]) {
      const r = await getOutcome(app, v);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { code: string }).code).toBe("bad_request_id");
    }
    const okR = await getOutcome(app, "A1_b2-C3d4");
    expect(okR.status).toBe(200);
  });
  test("POST answers with a malformed requestId -> 400 bad_request_id (never 500), nothing sent", async () => {
    const orca = fakeOrca();
    const a = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(a);
    for (const [path, extra] of [
      ["/api/decide", { direction: "right" }],
      ["/api/comment", { text: "x", chips: [] }],
      ["/api/clarify", { reason: "visual" }],
    ] as const) {
      for (const bad of [123, "short", "bad/slash-123", "y".repeat(65), null, ["array-value"]]) {
        const r = await post(a, path, { ...target(61), ...extra, ...live, requestId: bad });
        expect(r.status).toBe(400);
        expect(((await r.json()) as { code: string }).code).toBe("bad_request_id");
      }
    }
    expect(orca.sends.length).toBe(0);
  });
  test("POST /api/outcome is not allowed", async () => {
    expect((await post(app, "/api/outcome", {})).status).toBe(405);
  });
});

describe("OutcomeStore + HistoryStore receipts", () => {
  test("bounded: settled entries are evicted oldest-first, in-flight ones kept", () => {
    let now = 0;
    const s = new OutcomeStore({ max: 3, ttlMs: 1000, now: () => now });
    s.set("k-inflight-1", { cardId: "c", action: "decide", state: "inflight" });
    for (let i = 0; i < 5; i++) s.set(`k-sent-${i}000`, { cardId: "c", action: "decide", state: "sent" });
    expect(s.size).toBe(3);
    expect(s.get("k-inflight-1")?.state).toBe("inflight");
    expect(s.get("k-sent-0000")).toBeUndefined();
    now = 5000;
    expect(s.get("k-sent-4000")).toBeUndefined(); // TTL
    expect(s.get("k-inflight-1")?.state).toBe("inflight"); // in flight never expires
  });
  test("HistoryStore persists requestId + receipts and drops malformed ones on load", () => {
    const p = join(dir, "receipts.json");
    const h = new HistoryStore({ path: p });
    h.add({ cardId: "orca:Harborlight:61", source: "orca", agent: "Harborlight", itemNumber: 61, title: "t", kind: "decide", summary: "A", requestId: rid("h1") });
    h.add({ cardId: "orca:Harborlight:62", source: "orca", agent: "Harborlight", itemNumber: 62, title: "t", kind: "decide", summary: "B", requestId: "bad id" });
    h.addReceipt({ requestId: rid("h2"), cardId: "inbox:abc", action: "comment", state: "sent", result: { ok: true, sent: true, sandbox: false, message: "m" } });
    const h2 = new HistoryStore({ path: p });
    expect(h2.findByRequestId(rid("h1"))).toMatchObject({ cardId: "orca:Harborlight:61", action: "decide", state: "sent" });
    expect(h2.findByRequestId(rid("h2"))).toMatchObject({ cardId: "inbox:abc", action: "comment", state: "sent", result: { message: "m" } });
    expect(h2.findByRequestId("bad id")).toBeNull();
    expect(h2.list(10).every((r) => r.requestId === undefined || REQUEST_ID_RE.test(r.requestId))).toBe(true);
  });
});

describe("server timeouts", () => {
  test("startServer passes idleTimeout: 30 and maxRequestBodySize: 25 MiB to Bun.serve", () => {
    expect(SERVER_IDLE_TIMEOUT_S).toBe(30);
    expect(SERVER_MAX_REQUEST_BODY_BYTES).toBe(25 * 1024 * 1024);
    const o = serveOptions({ fetch: async () => new Response("") }, "127.0.0.1", 0);
    expect(o.idleTimeout).toBe(30);
    expect(o.maxRequestBodySize).toBe(25 * 1024 * 1024);
    expect(readFileSync(join(ROOT, "src/server/index.ts"), "utf8")).toMatch(/Bun\.serve\(serveOptions\(/);
    const { server } = startServer({ ...baseOpts(), runner: fakeOrca().runner, providers: "orca", host: "127.0.0.1", port: 0, log: () => {} });
    try {
      expect(server.port).toBeGreaterThan(0);
    } finally {
      server.stop(true);
    }
  });
  test("bunRunner reports timedOut when it kills the command", async () => {
    const run = bunRunner("/bin/sleep", 150);
    const r = await run(["5"]);
    expect(r.timedOut).toBe(true);
    const fast = await bunRunner("/bin/echo", 5000)(["hi"]);
    expect(fast.timedOut).toBe(false);
    expect(fast.code).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Client: classification, keepalive guard, request ids
// ---------------------------------------------------------------------------
type FakeFetch = typeof fetch & { calls: Array<{ path: string; init: RequestInit }> };
function fakeFetch(respond: (path: string, init: RequestInit) => Promise<Response> | Response): FakeFetch {
  const calls: Array<{ path: string; init: RequestInit }> = [];
  const f = (async (path: string, init: RequestInit = {}) => {
    calls.push({ path, init });
    return respond(path, init);
  }) as unknown as FakeFetch;
  f.calls = calls;
  return f;
}
const jsonRes = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("client apiPost classification", () => {
  beforeAll(() => setToken("t".repeat(43)));
  test("fetch rejection (Load failed / AbortError) -> AmbiguousSendError network", async () => {
    const f = fakeFetch(() => {
      throw new TypeError("Load failed");
    });
    const e = await apiPost("/api/decide", {}, { fetchImpl: f }).catch((x) => x);
    expect(e).toBeInstanceOf(AmbiguousSendError);
    expect((e as AmbiguousSendError).kind).toBe("network");
    const abort = fakeFetch(() => {
      throw new DOMException("aborted", "AbortError");
    });
    expect(((await apiPost("/api/decide", {}, { fetchImpl: abort }).catch((x) => x)) as AmbiguousSendError).kind).toBe("network");
  });
  test("proxy 502/503/504 HTML -> proxy_5xx; SWIPEDECK 504 send_unknown -> send_unknown", async () => {
    for (const status of [502, 503, 504]) {
      const f = fakeFetch(() => new Response("<html>Bad Gateway</html>", { status, headers: { "content-type": "text/html" } }));
      const e = (await apiPost("/api/decide", {}, { fetchImpl: f }).catch((x) => x)) as AmbiguousSendError;
      expect(e).toBeInstanceOf(AmbiguousSendError);
      expect(e.kind).toBe("proxy_5xx");
      expect(e.status).toBe(status);
    }
    const su = fakeFetch(() => jsonRes(504, { ok: false, code: "send_unknown", error: "timed out" }));
    const e = (await apiPost("/api/decide", {}, { fetchImpl: su }).catch((x) => x)) as AmbiguousSendError;
    expect(e.kind).toBe("send_unknown");
    expect(e.code).toBe("send_unknown");
  });
  test("SWIPEDECK JSON errors stay definitive ApiError (400 bad_body / 502 orca_failed / 503 orca_unavailable / 409)", async () => {
    for (const [status, code] of [
      [400, "bad_body"],
      [502, "orca_failed"],
      [503, "orca_unavailable"],
      [409, "stale_target"],
    ] as const) {
      const f = fakeFetch(() => jsonRes(status, { ok: false, code, error: code }));
      const e = await apiPost("/api/decide", {}, { fetchImpl: f }).catch((x) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(e).not.toBeInstanceOf(AmbiguousSendError);
      expect((e as ApiError).code).toBe(code);
      expect((e as ApiError).status).toBe(status);
    }
  });
  test("200 resolves with the JSON body", async () => {
    const f = fakeFetch(() => jsonRes(200, { ok: true, sent: true, message: "done" }));
    expect(await apiPost<{ sent: boolean }>("/api/decide", {}, { fetchImpl: f })).toMatchObject({ sent: true });
  });
  test("keepalive only while the UTF-8 body is <= 48,000 bytes", async () => {
    const f = fakeFetch(() => jsonRes(200, { ok: true }));
    await apiPost("/api/comment", { text: "short" }, { fetchImpl: f });
    expect(f.calls[0]!.init.keepalive).toBe(true);
    await apiPost("/api/comment", { text: "あ".repeat(Math.ceil(KEEPALIVE_MAX_BYTES / 3) + 10) }, { fetchImpl: f }); // ~48 KB as UTF-8, far fewer chars
    expect(f.calls[1]!.init.keepalive).toBe(false);
    await apiPost("/api/comment", { text: "x" }, { fetchImpl: f, keepalive: false });
    expect(f.calls[2]!.init.keepalive).toBe(false);
  });
  test("newRequestId matches REQUEST_ID_RE (randomUUID and the fallback)", () => {
    for (let i = 0; i < 20; i++) expect(REQUEST_ID_RE.test(newRequestId())).toBe(true);
    const c = globalThis.crypto as Crypto & { randomUUID: unknown };
    const orig = c.randomUUID;
    try {
      Object.defineProperty(c, "randomUUID", { value: undefined, configurable: true });
      const id = newRequestId();
      expect(REQUEST_ID_RE.test(id)).toBe(true);
      expect(id.length).toBe(32);
    } finally {
      Object.defineProperty(c, "randomUUID", { value: orig, configurable: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Client: OutcomeVerifier with a manual clock
// ---------------------------------------------------------------------------
class ManualTimers implements Timers {
  t = 0;
  private q: Array<{ at: number; fn: () => void; id: number }> = [];
  private seq = 0;
  set = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.q.push({ at: this.t + ms, fn, id });
    return id;
  };
  clear = (h: unknown) => {
    this.q = this.q.filter((x) => x.id !== h);
  };
  now = () => this.t;
  /** Advances the clock, running due timers (and letting their async work settle). */
  async advance(ms: number): Promise<void> {
    const until = this.t + ms;
    for (;;) {
      this.q.sort((a, b) => a.at - b.at);
      const next = this.q[0];
      if (!next || next.at > until) break;
      this.q.shift();
      this.t = next.at;
      next.fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    this.t = until;
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }
}

/** Waits (real time, max 2 s) for in-process server work driven by the manual clock. */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await Bun.sleep(5);
}

function verifier(answers: Array<OutcomeResponse | Error>, resend: () => Promise<unknown> = async () => ({ ok: true, sent: true })) {
  const timers = new ManualTimers();
  const ends: VerifyEnd[] = [];
  const checks: string[] = [];
  let resends = 0;
  const v = new OutcomeVerifier({
    requestId: rid("ver"),
    timers,
    check: async (id) => {
      checks.push(id);
      const a = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (a instanceof Error) throw a;
      return a;
    },
    resend: async () => {
      resends++;
      return (await resend()) as never;
    },
    onEnd: (e) => ends.push(e),
  });
  return { v, timers, ends, checks, resends: () => resends };
}
const st = (state: OutcomeResponse["state"], extra: Partial<OutcomeResponse> = {}): OutcomeResponse => ({ ok: true, state, ...extra });

describe("OutcomeVerifier", () => {
  test("sent -> confirmed after the first 1 s check", async () => {
    const { v, timers, ends, checks } = verifier([st("sent", { result: { ok: true, sent: true, sandbox: false, message: "m" } })]);
    v.start();
    await timers.advance(999);
    expect(checks.length).toBe(0);
    await timers.advance(1);
    expect(ends).toEqual([{ kind: "sent", result: { ok: true, sent: true, sandbox: false, message: "m" } }]);
    expect(v.done).toBe(true);
  });
  test("inflight keeps polling with backoff 1, 2, 4, 8 s until sent", async () => {
    const { v, timers, ends, checks } = verifier([st("inflight"), st("inflight"), st("inflight"), st("sent")]);
    v.start();
    await timers.advance(1000);
    await timers.advance(2000);
    await timers.advance(4000);
    expect(checks.length).toBe(3);
    expect(ends.length).toBe(0);
    await timers.advance(8000);
    expect(ends[0]!.kind).toBe("sent");
  });
  test("unknown -> exactly one automatic re-send with the same key -> sent", async () => {
    const { v, timers, ends, resends } = verifier([st("unknown")]);
    v.start();
    await timers.advance(1000);
    expect(resends()).toBe(1);
    expect(ends[0]!.kind).toBe("sent");
    expect(MAX_AUTO_RETRIES).toBe(1);
  });
  test("unknown + ambiguous re-send -> keeps verifying, never a second re-send, restores only when still unknown at the budget", async () => {
    const { v, timers, ends, resends } = verifier([st("unknown")], async () => {
      throw new AmbiguousSendError("network", "Load failed");
    });
    v.start();
    await timers.advance(31_000);
    expect(resends()).toBe(1);
    expect(ends).toEqual([{ kind: "give_up_unknown" }]);
  });
  test("re-send refused 409 -> rejected; re-send send_unknown -> unknown_after_send; re-send 400 -> failed", async () => {
    const a = verifier([st("unknown")], async () => {
      throw new ApiError("gone", 409, "unknown_card");
    });
    a.v.start();
    await a.timers.advance(1000);
    expect(a.ends[0]!.kind).toBe("rejected");
    const b = verifier([st("unknown")], async () => {
      throw new AmbiguousSendError("send_unknown", "timed out", 504, "send_unknown");
    });
    b.v.start();
    await b.timers.advance(1000);
    expect(b.ends[0]!.kind).toBe("unknown_after_send");
    const c = verifier([st("unknown")], async () => {
      throw new ApiError("bad", 400, "bad_body");
    });
    c.v.start();
    await c.timers.advance(1000);
    expect(c.ends[0]).toEqual({ kind: "failed", message: "bad" });
  });
  test("server unreachable for the whole budget -> give_up_unreachable (never a false failure)", async () => {
    const { v, timers, ends, checks } = verifier([new TypeError("offline")]);
    v.start();
    await timers.advance(30_000);
    expect(ends).toEqual([{ kind: "give_up_unreachable" }]);
    expect(checks.length).toBeGreaterThanOrEqual(5);
  });
  test("rejected / unknown_after_send / failed outcomes end with that state", async () => {
    const r = verifier([st("rejected", { status: 409, code: "stale_target", message: "moved on" })]);
    r.v.start();
    await r.timers.advance(1000);
    const end = r.ends[0] as Extract<VerifyEnd, { kind: "rejected" }>;
    expect(end.kind).toBe("rejected");
    expect(end.error).toBeInstanceOf(ApiError);
    expect([end.error.status, end.error.code, end.error.message]).toEqual([409, "stale_target", "moved on"]);
    const u = verifier([st("unknown_after_send")]);
    u.v.start();
    await u.timers.advance(1000);
    expect(u.ends[0]!.kind).toBe("unknown_after_send");
    const f = verifier([st("failed", { status: 503, code: "orca_unavailable", message: "down" })]);
    f.v.start();
    await f.timers.advance(1000);
    expect(f.ends[0]).toEqual({ kind: "failed", message: "down" });
  });
  test("poke() checks immediately (visible / online)", async () => {
    const { v, timers, ends } = verifier([st("sent")]);
    v.start();
    v.poke();
    await timers.advance(0);
    expect(ends[0]!.kind).toBe("sent");
  });
});

// ---------------------------------------------------------------------------
// Client: undo pipeline "verifying"
// ---------------------------------------------------------------------------
describe("UndoQueue verifying state", () => {
  test("verifying keeps the card in pendingCardIds / activeCount until settled", async () => {
    const timers = new ManualTimers();
    const q = new UndoQueue<{ cardId: string }>({ deliver: async () => "verifying", timers, delayMs: 10 });
    const id = q.schedule({ cardId: "orca:Harborlight:61" });
    await timers.advance(10);
    expect(q.get(id)!.state).toBe("verifying");
    expect(q.pendingCount()).toBe(0);
    expect(q.activeCount()).toBe(1);
    expect([...q.pendingCardIds()]).toEqual(["orca:Harborlight:61"]);
    expect(toastShows("verifying")).toBe(toastShows("sending"));
    q.settle(id, "sent");
    expect(q.get(id)!.state).toBe("sent");
    expect(q.activeCount()).toBe(0);
    expect(q.pendingCardIds().size).toBe(0);
  });
  test("DeckState.sync never resurrects a verifying card", async () => {
    const timers = new ManualTimers();
    const q = new UndoQueue<{ cardId: string }>({ deliver: async () => "verifying", timers, delayMs: 10 });
    const c61 = { id: "orca:Harborlight:61", source: "live", botName: "Harborlight", itemNumber: 61, title: "Pier schedule 61" } as unknown as Card;
    const c62 = { ...c61, id: "orca:Harborlight:62", itemNumber: 62 } as Card;
    const s = new DeckState();
    s.load([c61, c62], [], "live");
    s.take("decide", "right", c61.id);
    q.schedule({ cardId: c61.id });
    await timers.advance(10);
    s.sync([c61, c62], [], "live", [], q.pendingCardIds());
    expect(s.cards.map((c) => c.id)).toEqual([c62.id]);
  });
  test("assetVersion reload is deferred while an action is verifying", async () => {
    const timers = new ManualTimers();
    const q = new UndoQueue<{ cardId: string }>({ deliver: async () => "verifying", timers, delayMs: 10 });
    const id = q.schedule({ cardId: "orca:Harborlight:61" });
    await timers.advance(10);
    let reloads = 0;
    const mem = new Map<string, string>();
    const guard = new AssetVersionGuard({ current: "v1", storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }, isIdle: () => q.activeCount() === 0, reload: () => reloads++ });
    guard.observe("v2");
    expect(reloads).toBe(0);
    q.settle(id, "sent");
    guard.check();
    expect(reloads).toBe(1);
  });
  test("main.ts wiring: reloadSafe counts active (incl. verifying), payloads carry requestId, ambiguous errors verify", () => {
    const main = readFileSync(join(ROOT, "src/client/main.ts"), "utf8");
    const reload = main.slice(main.indexOf("function reloadSafe"), main.indexOf("/** Reloads a stale PWA bundle"));
    expect(reload).toContain("undoQ.activeCount() > 0");
    expect(main.match(/requestId: newRequestId\(\)/g)?.length).toBe(3);
    expect(main).toContain('return "verifying"');
    expect(main).toContain('window.addEventListener("online", pokeVerifiers)');
    expect(main).toContain("pokeVerifiers();");
    const src = clientSource();
    for (const key of ["send.verifying", "send.confirmed", "send.unknown"]) expect(src.split(`"${key}"`).length - 1).toBeGreaterThanOrEqual(3); // ja + en + use
  });
});

// ---------------------------------------------------------------------------
// The incident, end to end in-process: delivered, response lost, confirmed (never restored)
// ---------------------------------------------------------------------------
describe("incident reproduction (server sent=true, client fetch rejects 'Load failed')", () => {
  test("the client confirms 'sent' via /api/outcome; send.failed never fires; 1 Orca send", async () => {
    const orca = fakeOrca();
    const logs: string[] = [];
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca", log: (m: string) => logs.push(m) });
    await loadQueue(app);
    setToken(app.token);
    let dropped = 0;
    // Forwards to the real app; the first decide's response is processed by the server, then lost.
    const net = (async (path: string, init: RequestInit = {}) => {
      const res = await app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), host: HOST, origin: ORIGIN } }));
      if (path === "/api/decide" && dropped === 0) {
        dropped++;
        throw new TypeError("Load failed");
      }
      return res;
    }) as typeof fetch;

    const banners: string[] = [];
    let restored = 0;
    const timers = new ManualTimers();
    const body = { ...target(61), direction: "right", ...live, requestId: newRequestId() };
    let verifierRef: OutcomeVerifier | null = null;
    const q: UndoQueue<typeof body> = new UndoQueue<typeof body>({
      timers,
      delayMs: 8000,
      deliver: async (p, id) => {
        try {
          await apiPost("/api/decide", p, { fetchImpl: net });
          banners.push("send.ok");
        } catch (e) {
          if (e instanceof AmbiguousSendError && e.kind !== "send_unknown") {
            banners.push("send.verifying");
            verifierRef = new OutcomeVerifier({
              requestId: p.requestId,
              timers,
              check: (r) => fetchOutcome(r, { fetchImpl: net }),
              resend: () => apiPost("/api/decide", p, { fetchImpl: net }),
              onEnd: (end) => {
                if (end.kind === "sent") {
                  q.settle(id, "sent");
                  banners.push("send.confirmed");
                } else {
                  q.settle(id, "failed");
                  restored++;
                  banners.push("send.failed");
                }
              },
            });
            verifierRef.start();
            return "verifying";
          }
          restored++;
          banners.push("send.failed");
          throw e;
        }
      },
    });
    const id = q.schedule(body);
    await timers.advance(8000);
    await until(() => q.get(id)!.state !== "sending");
    expect(dropped).toBe(1);
    expect(q.get(id)!.state).toBe("verifying");
    expect(logs.some((l) => l.startsWith("[decide] live orca:Harborlight:61") && l.includes("sent=true"))).toBe(true);
    await timers.advance(1000);
    await until(() => q.get(id)!.state !== "verifying");
    expect(q.get(id)!.state).toBe("sent");
    expect(banners).toEqual(["send.verifying", "send.confirmed"]);
    expect(restored).toBe(0);
    expect(orca.sends.length).toBe(1);
    expect((verifierRef as OutcomeVerifier | null)?.retryCount).toBe(0);
  });

  test("outcome 'unknown' (POST never arrived) -> one re-send with the same requestId -> exactly 1 Orca send", async () => {
    const orca = fakeOrca();
    const app = createApp({ ...baseOpts(), runner: orca.runner, providers: "orca" });
    await loadQueue(app);
    setToken(app.token);
    const seen: string[] = [];
    let first = true;
    const net = (async (path: string, init: RequestInit = {}) => {
      if (path === "/api/decide") {
        seen.push(JSON.parse(String(init.body)).requestId);
        if (first) {
          first = false;
          throw new TypeError("Failed to fetch"); // lost before reaching the server
        }
      }
      return app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), host: HOST, origin: ORIGIN } }));
    }) as typeof fetch;
    const body = { ...target(62), direction: "right", ...live, requestId: newRequestId() };
    const err = await apiPost("/api/decide", body, { fetchImpl: net }).catch((e) => e);
    expect(err).toBeInstanceOf(AmbiguousSendError);
    const timers = new ManualTimers();
    const ends: VerifyEnd[] = [];
    const v = new OutcomeVerifier({ requestId: body.requestId, timers, check: (r) => fetchOutcome(r, { fetchImpl: net }), resend: () => apiPost("/api/decide", body, { fetchImpl: net }), onEnd: (e) => ends.push(e) });
    v.start();
    await timers.advance(1000);
    await until(() => ends.length > 0);
    expect(ends[0]!.kind).toBe("sent");
    expect(seen).toEqual([body.requestId, body.requestId]);
    expect(orca.sends.length).toBe(1);
  });
});
