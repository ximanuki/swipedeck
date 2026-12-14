// Wave 1: ProviderRegistry routing + degraded fallback, live SSE stream, answer history, test card,
// unified lexicon path.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { SSE_MAX_CLIENTS } from "../../src/server/events";
import { HistoryStore, parseHistoryLimit } from "../../src/server/history";
import { createApp, type App, type AppOptions } from "../../src/server/index";
import { defaultLexiconPath, formatDisplayPath, legacyLexiconPath, resolveLexiconPath } from "../../src/server/lexicon";
import { DispatchError, type Runner } from "../../src/server/orca-adapter";
import { ProviderRegistry } from "../../src/server/providers/registry";
import type { QueueProvider } from "../../src/server/providers/types";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { Card, HistoryRecord, QueueResponse } from "../../src/shared/types";

const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "providers-test-token-".padEnd(48, "p");
const SESSION = "s".repeat(43);
type Json = Record<string, any>;
let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-prov-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makeApp(extra: Partial<AppOptions> = {}, logs: string[] = []): App {
  return createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: SESSION,
    inboxToken: TOKEN,
    inboxStorePath: null,
    providers: "inbox",
    lexiconPath: join(dir, "LEXICON.md"),
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
    log: (m) => logs.push(m),
    ...extra,
  });
}

const get = (app: App, path: string, init: RequestInit = {}) => app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers: { host: "127.0.0.1:4177", ...((init.headers as Record<string, string>) ?? {}) } }));
const post = (app: App, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token, ...headers }, body: JSON.stringify(body) }));
const inboxPost = (app: App, path: string, body: unknown) =>
  app.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }));
const inboxGet = (app: App, path: string, headers: Record<string, string> = {}) => app.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, ...headers } }));

async function createAsk(app: App, body: Json): Promise<Json> {
  const r = await inboxPost(app, "/api/inbox/asks", body);
  const j = (await r.json()) as Json;
  expect(r.status, JSON.stringify(j)).toBe(201);
  return j;
}

/** Reads SSE frames from a stream until `until` matches one (or the timeout passes). */
class SseReader {
  frames: Array<{ event: string; data: Json }> = [];
  private buf = "";
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private dec = new TextDecoder();
  constructor(res: Response) {
    this.reader = res.body!.getReader();
  }
  async waitFor(pred: (f: { event: string; data: Json }) => boolean, ms = 2000): Promise<{ event: string; data: Json }> {
    const hit = this.frames.find(pred);
    if (hit) return hit;
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const r = await Promise.race([this.reader.read(), Bun.sleep(deadline - Date.now()).then(() => null)]);
      if (!r || r.done) break;
      this.buf += this.dec.decode(r.value, { stream: true });
      let i: number;
      while ((i = this.buf.indexOf("\n\n")) >= 0) {
        const block = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (!ev || !data) continue;
        const f = { event: ev, data: JSON.parse(data) as Json };
        this.frames.push(f);
        if (pred(f)) return f;
      }
    }
    throw new Error(`no matching SSE frame; got ${this.frames.map((f) => f.event).join(",")}`);
  }
  cancel() {
    return this.reader.cancel().catch(() => {});
  }
}

async function until(cond: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await Bun.sleep(5);
  }
  throw new Error("condition not met");
}

// ---------------------------------------------------------------------------

function fakeProvider(over: Partial<QueueProvider> & { id: string }): QueueProvider {
  return {
    name: over.id,
    enabled: true,
    historySource: "orca",
    ownsCard: (id: string) => id.startsWith(`${over.id}:`),
    fetchQueue: async () => ({ bots: [], cards: [], errors: [] }),
    decide: () => ({ ok: true, sent: true, sandbox: false, message: "ok" }),
    clarify: () => {
      throw new Error("unused");
    },
    comment: () => ({ ok: true, sent: true, sandbox: false, message: "ok" }),
    ...over,
  } as QueueProvider;
}

const card = (id: string, botName = "Bot", n = 1): Card =>
  ({ id, botName, itemNumber: n, title: `t-${id}`, source: "live", gist: "", body: "", doneMeans: "", mode: "fixed", question: "", choices: { right: null, left: null, up: null, down: null }, media: [], links: [], status: "needs_you", kind: "open", layers: { plain: false, decide: "", terms: [], original: "" }, questions: [], risk: { irreversible: false, suspected: false } }) as Card;

describe("ProviderRegistry", () => {
  test("merges queues in order, routes by ownsCard, falls back to the fallback source, refuses disabled ones", async () => {
    const decided: string[] = [];
    const a = fakeProvider({ id: "a", fetchQueue: async () => ({ bots: [{ id: "1", name: "X", paused: false, chats: 0, needsYou: 1, inProgress: 0, led: "needs-you" }], cards: [card("a:1", "X")], errors: ["a: one bot failed"], awaitingBot: 2 }), decide: (p) => (decided.push(`a ${p.cardId}`), { ok: true, sent: true, sandbox: false, message: "" }) });
    const b = fakeProvider({ id: "b", fetchQueue: async () => ({ bots: [{ id: "2", name: "X", paused: false, chats: 0, needsYou: 2, inProgress: 0, led: "needs-you" }], cards: [card("b:1", "X")], errors: [] }), decide: (p) => (decided.push(`b ${p.cardId}`), { ok: true, sent: true, sandbox: false, message: "" }) });
    const off = fakeProvider({ id: "c", enabled: false, disabledReason: "c is off" });
    const reg = new ProviderRegistry([a, b, off], { history: new HistoryStore({ path: null }), fallbackId: "a" });
    const q = await reg.fetchQueue();
    expect(q.cards.map((c) => c.id)).toEqual(["a:1", "b:1"]);
    expect(q.bots.map((x) => [x.name, x.needsYou])).toEqual([["X", 3]]);
    expect(q.errors).toEqual(["a: one bot failed"]);
    expect(q.awaitingBot).toBe(2);
    await reg.decide({ cardId: "b:1", botName: "X", itemNumber: 1, direction: "right", mode: "live", confirmLive: true });
    await reg.decide({ cardId: "zzz", botName: "X", itemNumber: 1, direction: "right", mode: "live", confirmLive: true });
    expect(decided).toEqual(["b b:1", "a zzz"]);
    expect(() => reg.route("c:1")).toThrow("c is off");
    try {
      reg.route("c:1");
    } catch (e) {
      expect((e as DispatchError).code).toBe("c_disabled");
      expect((e as DispatchError).status).toBe(403);
    }
  });

  test("degraded fallback: a failed source is 502 only when nothing else has cards / bots", async () => {
    let bCards: Card[] = [];
    const logs: string[] = [];
    const a = fakeProvider({ id: "orca", fetchQueue: async () => Promise.reject(new Error("orca down")), fetchBots: async () => Promise.reject(new Error("orca down")), awaitingBot: 4 } as Partial<QueueProvider> & { id: string });
    const b = fakeProvider({ id: "inbox", fetchQueue: async () => ({ bots: bCards.length ? [{ id: "i", name: "Codex", paused: false, chats: 0, needsYou: 1, inProgress: 0, led: "needs-you" }] : [], cards: bCards, errors: [] }) });
    const reg = new ProviderRegistry([a, b], { history: new HistoryStore({ path: null }), log: (m) => logs.push(m) });
    await expect(reg.fetchQueue()).rejects.toMatchObject({ code: "orca_unavailable", status: 502 });
    await expect(reg.fetchBots()).rejects.toMatchObject({ code: "orca_unavailable", status: 502 });
    bCards = [card("inbox:1", "Codex")];
    const q = await reg.fetchQueue();
    expect(q.cards).toHaveLength(1);
    expect(q.errors).toEqual(["orca: orca down"]);
    expect(q.awaitingBot).toBe(4);
    expect((await reg.fetchBots()).bots.map((x) => x.name)).toEqual(["Codex"]);
    expect(logs.some((l) => l.startsWith("[orca] /api/queue degraded"))).toBe(true);
  });

  test("answers are recorded in the history (inbox answers come from the inbox store) and announced", async () => {
    const events: Json[] = [];
    const p = fakeProvider({ id: "orca", peekCard: (id) => card(id, "BuildBot", 7) });
    const reg = new ProviderRegistry([p], { history: new HistoryStore({ path: null }) });
    reg.subscribe((e) => events.push(e));
    await reg.comment({ cardId: "orca:BuildBot:7", botName: "BuildBot", itemNumber: 7, text: "あとで", chips: ["急がない"], mode: "live", confirmLive: true });
    const items = reg.historyItems(10);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ cardId: "orca:BuildBot:7", source: "orca", agent: "BuildBot", itemNumber: 7, title: "t-orca:BuildBot:7", kind: "comment", summary: "急がない / あとで" });
    expect(events).toEqual([{ type: "queue_changed", source: "orca", reason: "comment" }]);
  });
});

describe("app: providers, history, test card", () => {
  test("Orca + inbox through the registry: order, degraded queue, inbox answer history, Orca answer history", async () => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    let down = false;
    const sent: string[][] = [];
    const runner: Runner = async (args) => {
      if (down) return { code: 3, stdout: "", stderr: "orca down" };
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "BuildBot", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") return ok({ items: [{ number: 5, title: "Orca の問い", question: { decisions: [] } }], counts: { needs_you: 1 } });
      if (args[2] === "show") return ok({ item: { number: 5, owner: { name: "BuildBot" }, title: "Orca の問い", question: { decisions: [] } }, events: [] });
      if (args[0] === "orchestration") {
        sent.push(args);
        return { code: 0, stdout: "{}", stderr: "" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };
    const app = makeApp({ providers: "all", runner });
    await createAsk(app, { agent: "Codex", title: "inbox の問い", options: [{ label: "はい" }, { label: "いいえ" }] });
    let q = (await (await get(app, "/api/queue")).json()) as QueueResponse;
    expect(q.cards.map((c) => c.id.split(":")[0])).toEqual(["orca", "inbox"]);
    // Orca answer -> history (source orca), inbox answer -> history from the store (source inbox).
    const orcaCard = q.cards.find((c) => c.id.startsWith("orca:"))!;
    const r1 = await post(app, "/api/decide", { cardId: orcaCard.id, botName: "BuildBot", itemNumber: 5, direction: "right", mode: "live", confirmLive: true });
    expect(r1.status).toBe(200);
    expect(sent).toHaveLength(1);
    await Bun.sleep(5); // distinct answeredAt, so "newest first" is well defined
    const inboxCard = q.cards.find((c) => c.id.startsWith("inbox:"))!;
    const r2 = await post(app, "/api/decide", { cardId: inboxCard.id, botName: "Codex", itemNumber: inboxCard.itemNumber, direction: "left", mode: "live", confirmLive: true });
    expect(r2.status).toBe(200);
    const h = (await (await get(app, "/api/history?limit=5")).json()) as { ok: true; items: HistoryRecord[] };
    expect(h.ok).toBe(true);
    expect(h.items.map((i) => i.source)).toEqual(["inbox", "orca"]);
    expect(h.items[0]).toMatchObject({ cardId: inboxCard.id, agent: "Codex", kind: "decide", summary: "いいえ", title: "inbox の問い" });
    expect(h.items[1]).toMatchObject({ cardId: orcaCard.id, agent: "BuildBot", itemNumber: 5, kind: "decide", title: "Orca の問い" });
    for (const k of ["id", "cardId", "source", "agent", "itemNumber", "title", "kind", "summary", "answeredAt"]) expect(h.items[0]).toHaveProperty(k);
    // Degraded: Orca down + an inbox card -> 200 with errors; Orca down alone -> 502.
    down = true;
    await createAsk(app, { agent: "Codex", title: "まだある" });
    q = (await (await get(app, "/api/queue")).json()) as QueueResponse;
    expect(q.cards).toHaveLength(1);
    expect(q.errors[0]).toStartWith("orca: ");
  });

  test("GET /api/history clamps limit (1..100, default 20) and lists cancelled inbox asks", async () => {
    expect(parseHistoryLimit(null)).toBe(20);
    expect(parseHistoryLimit("0")).toBe(1);
    expect(parseHistoryLimit("1000")).toBe(100);
    expect(parseHistoryLimit("abc")).toBe(20);
    const app = makeApp();
    for (let i = 0; i < 3; i++) {
      const c = await createAsk(app, { agent: "Hermes", title: `q${i}` });
      await app.fetch(new Request(`${ORIGIN}/api/inbox/asks/${c.id}`, { method: "DELETE", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}` } }));
    }
    const h = (await (await get(app, "/api/history?limit=2")).json()) as { items: HistoryRecord[] };
    expect(h.items).toHaveLength(2);
    expect(h.items.every((i) => i.kind === "cancelled" && i.source === "inbox")).toBe(true);
    expect(h.items[0]!.answeredAt).toBeGreaterThanOrEqual(h.items[1]!.answeredAt);
  });

  test("history persists Orca answers atomically (0600) and survives a restart; demo history is memory only", () => {
    const path = join(dir, "hist", "history.json");
    const a = new HistoryStore({ path });
    a.add({ cardId: "orca:B:1", source: "orca", agent: "B", itemNumber: 1, title: "t", kind: "decide", summary: "GO\nnext" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const b = new HistoryStore({ path });
    expect(b.list(5)).toHaveLength(1);
    expect(b.list(5)[0]!.summary).toBe("GO next");
    writeFileSync(path, "{broken");
    const c = new HistoryStore({ path });
    expect(c.size).toBe(0);
    expect(existsSync(path)).toBe(false);
    const demo = makeApp({ demoMode: true });
    expect(demo.history.path).toBeNull();
  });

  test("practice is localized and has no recommendation. External asks cannot set the practice flag", async () => {
    const app = makeApp({ providers: "inbox" });
    for (const locale of ["ja", "en"]) {
      const response = await post(app, "/api/test-card?practice=" + locale, {});
      expect(response.status).toBe(201);
      const { cardId } = await response.json() as Json;
      const card = ((await (await get(app, "/api/queue")).json()) as QueueResponse).cards.find((c) => c.id === cardId)!;
      expect(card.practice).toBe(true);
      expect(card.choices.right?.label).toBe(locale === "ja" ? "コーヒー" : "Coffee");
      expect(card.questions[0]!.choices.right?.recommended).toBeUndefined();
      expect(card.choices.left?.label).toBe(locale === "ja" ? "紅茶" : "Tea");
    }
    const incoming = await createAsk(app, { title: "Test card", agent: "SWIPEDECK", question: "Choose", options: [{ label: "Coffee" }, { label: "Tea" }], practice: true });
    const external = ((await (await get(app, "/api/queue")).json()) as QueueResponse).cards.find((c) => c.id === incoming.cardId)!;
    expect(external.practice).toBeUndefined();
  });

  test("POST /api/test-card: CSRF protected, creates a labelled inbox card and notifies SSE clients", async () => {
    const app = makeApp();
    const noCsrf = await app.fetch(new Request(`${ORIGIN}/api/test-card`, { method: "POST", headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json" }, body: "{}" }));
    expect(noCsrf.status).toBe(403);
    const ctl = new AbortController();
    const res = await get(app, "/api/events", { signal: ctl.signal });
    const sse = new SseReader(res);
    await sse.waitFor((f) => f.event === "connected");
    const r = await post(app, "/api/test-card", {});
    expect(r.status).toBe(201);
    const j = (await r.json()) as Json;
    expect(j.ok).toBe(true);
    expect(j.cardId).toBe(`inbox:${j.ask.id}`);
    expect(j.ask.title).toContain("テストカード");
    const created = await sse.waitFor((f) => f.event === "ask_created");
    expect(created.data).toMatchObject({ type: "ask_created", source: "inbox", cardId: j.cardId });
    await sse.waitFor((f) => f.event === "queue_changed");
    const q = (await (await get(app, "/api/queue")).json()) as QueueResponse;
    const tc = q.cards.find((c) => c.id === j.cardId)!;
    expect(tc.layers.codeBlocks?.[0]).toMatchObject({ lang: "diff" });
    expect(tc.questions[0]!.choices.right!.plain).toMatchObject({ reversible: "yes" });
    ctl.abort();
    await until(() => app.events.clientCount === 0);
    // Inbox off: a clear, non-crashing refusal.
    const off = makeApp({ providers: "orca", runner: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, result: { bots: [] } }), stderr: "" }) });
    const r2 = await post(off, "/api/test-card", {});
    expect(r2.status).toBe(409);
    expect(((await r2.json()) as Json).code).toBe("inbox_disabled");
  });
});

describe("GET /api/events (SSE)", () => {
  test("connected handshake, inbox create / settle / cancel events, unsubscribe on abort", async () => {
    const app = makeApp({ sseKeepaliveMs: 30 });
    const ctl = new AbortController();
    const res = await get(app, "/api/events", { signal: ctl.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("text/event-stream");
    const sse = new SseReader(res);
    const hello = await sse.waitFor((f) => f.event === "connected");
    expect(typeof hello.data.at).toBe("number");
    expect(app.events.clientCount).toBe(1);
    await sse.waitFor((f) => f.event === "ping");
    const c = await createAsk(app, { agent: "OpenClaw", title: "SSE", options: [{ label: "A" }, { label: "B" }] });
    await sse.waitFor((f) => f.event === "ask_created" && f.data.askId === c.id);
    const q = (await (await get(app, "/api/queue")).json()) as QueueResponse;
    const card = q.cards[0]!;
    await post(app, "/api/decide", { cardId: card.id, botName: "OpenClaw", itemNumber: card.itemNumber, direction: "right", mode: "live", confirmLive: true });
    const resolved = await sse.waitFor((f) => f.event === "ask_resolved" && f.data.askId === c.id);
    expect(resolved.data.status).toBe("answered");
    const c2 = await createAsk(app, { agent: "OpenClaw", title: "取り下げ" });
    await app.fetch(new Request(`${ORIGIN}/api/inbox/asks/${c2.id}`, { method: "DELETE", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}` } }));
    expect((await sse.waitFor((f) => f.event === "ask_resolved" && f.data.askId === c2.id)).data.status).toBe("cancelled");
    ctl.abort();
    await until(() => app.events.clientCount === 0);
    await sse.cancel();
  });

  test("guarded like every browser route (Host allowlist) and refused when LIVE is off", async () => {
    const app = makeApp();
    const evil = await app.fetch(new Request(`${ORIGIN}/api/events`, { headers: { host: "evil.example" } }));
    expect(evil.status).toBe(403);
    const off = makeApp({ liveEnabled: false });
    expect((await get(off, "/api/events")).status).toBe(403);
  });

  test(`caps concurrent streams at ${SSE_MAX_CLIENTS} (429) and frees slots on abort / cancel`, async () => {
    const app = makeApp();
    const ctls: AbortController[] = [];
    for (let i = 0; i < SSE_MAX_CLIENTS; i++) {
      const ctl = new AbortController();
      ctls.push(ctl);
      expect((await get(app, "/api/events", { signal: ctl.signal })).status).toBe(200);
    }
    expect(app.events.clientCount).toBe(SSE_MAX_CLIENTS);
    const over = await get(app, "/api/events");
    expect(over.status).toBe(429);
    expect(((await over.json()) as Json).code).toBe("too_many_streams");
    ctls[0]!.abort();
    await until(() => app.events.clientCount === SSE_MAX_CLIENTS - 1);
    const again = await get(app, "/api/events");
    expect(again.status).toBe(200);
    await again.body!.cancel();
    await until(() => app.events.clientCount === SSE_MAX_CLIENTS - 1);
    for (const c of ctls) c.abort();
    await until(() => app.events.clientCount === 0);
  });

  test("Orca fingerprint polling runs only while a stream is open and emits queue_changed on change", async () => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    let items = [{ number: 5, title: "t", question: { eventId: "e1", decisions: [] } }];
    let lists = 0;
    const runner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "BuildBot", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") {
        lists++;
        return ok({ items, counts: { needs_you: items.length } });
      }
      return ok({});
    };
    const app = makeApp({ providers: "all", runner, ssePollMs: 20 });
    await Bun.sleep(60);
    expect(lists).toBe(0);
    expect(app.events.pollerActive).toBe(false);
    const ctl = new AbortController();
    const sse = new SseReader(await get(app, "/api/events", { signal: ctl.signal }));
    await sse.waitFor((f) => f.event === "connected");
    await until(() => lists >= 2);
    expect(app.events.pollerActive).toBe(true);
    items = [...items, { number: 6, title: "new", question: { eventId: "e2", decisions: [] } }];
    const changed = await sse.waitFor((f) => f.event === "queue_changed" && f.data.source === "orca");
    expect(changed.data.reason).toBe("poll");
    ctl.abort();
    await until(() => app.events.clientCount === 0);
    expect(app.events.pollerActive).toBe(false);
    const after = lists;
    await Bun.sleep(80);
    expect(lists).toBe(after);
  });
});

describe("unified lexicon path", () => {
  test("explicit -> legacy (only if it exists) -> <data dir>/lexicon.md; display path and /api/lexicon path", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "sd-lexhome-")));
    try {
      const env = {} as NodeJS.ProcessEnv;
      expect(resolveLexiconPath(undefined, home, env)).toBe(join(home, ".swipedeck", "lexicon.md"));
      expect(defaultLexiconPath({ SWIPEDECK_DATA_DIR: join(home, "dd") } as NodeJS.ProcessEnv, home)).toBe(join(home, "dd", "lexicon.md"));
      expect(resolveLexiconPath(undefined, home, { SWIPEDECK_DATA_DIR: join(home, "dd") } as NodeJS.ProcessEnv)).toBe(join(home, "dd", "lexicon.md"));
      mkdirSync(join(home, ".agents", "owner-lexicon"), { recursive: true });
      writeFileSync(legacyLexiconPath(home), "# legacy\n");
      expect(resolveLexiconPath(undefined, home, env)).toBe(join(home, ".agents", "owner-lexicon", "LEXICON.md"));
      expect(resolveLexiconPath(join(home, "x", "mine.md"), home, env)).toBe(join(home, "x", "mine.md"));
      expect(() => resolveLexiconPath(join(home, ".ssh", "l.md"), home, env)).toThrow(/lexicon path refused/);
      expect(formatDisplayPath(join(home, ".swipedeck", "lexicon.md"), home)).toBe("~/.swipedeck/lexicon.md");
      expect(formatDisplayPath("/elsewhere/l.md", home)).toBe("/elsewhere/l.md");
      expect(formatDisplayPath(`${home}-other/l.md`, home)).toBe(`${home}-other/l.md`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
    const app = makeApp();
    const lex = (await (await get(app, "/api/lexicon")).json()) as Json;
    expect(lex.path).toBe(join(dir, "LEXICON.md").replace(/^.*$/, (p) => formatDisplayPath(p)));
    expect(lex.persistent).toBe(true);
    const demo = makeApp({ demoMode: true });
    expect(((await (await get(demo, "/api/lexicon")).json()) as Json).path).toBeNull();
  });
});

describe("inbox lexicon over HTTP", () => {
  test("GET /api/inbox/lexicon is Bearer protected; POST is 405 (Allow: GET, PATCH)", async () => {
    const app = makeApp();
    await app.lexicon!.add("OIDC", "鍵なしで公開する仕組み", false);
    await app.lexicon!.add("CI", "", true);
    expect((await app.fetch(new Request(`${ORIGIN}/api/inbox/lexicon`, { headers: { host: "127.0.0.1:4177" } }))).status).toBe(401);
    const r = await inboxGet(app, "/api/inbox/lexicon");
    expect(r.status).toBe(200);
    const j = (await r.json()) as Json;
    expect(j).toMatchObject({ ok: true, persistent: true, unknown: ["OIDC"], known: ["CI"] });
    expect(j.entries).toHaveLength(2);
    expect(typeof j.path).toBe("string");
    const w = await app.fetch(new Request(`${ORIGIN}/api/inbox/lexicon`, { method: "POST", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "{}" }));
    expect(w.status).toBe(405);
    expect(w.headers.get("allow")).toBe("GET, PATCH");
  });

  test("PATCH /api/inbox/lexicon fills pending notes only, validates strictly, and requires Bearer auth", async () => {
    const app = makeApp({ lexiconPath: join(dir, "patch-lexicon.md") });
    await app.lexicon!.addUnknown(["OIDC", "SAML"], "Claude#1");
    await app.lexicon!.add("npm", "既存オーナー説明", false);
    await app.lexicon!.add("CI", "", true);

    const patch = (body: unknown, auth: string | null = `Bearer ${TOKEN}`) =>
      app.fetch(
        new Request(`${ORIGIN}/api/inbox/lexicon`, {
          method: "PATCH",
          headers: {
            host: "127.0.0.1:4177",
            "content-type": "application/json",
            ...(auth ? { authorization: auth } : {}),
          },
          body: JSON.stringify(body),
        }),
      );

    // Auth required
    expect((await patch({ word: "OIDC", note: "説明" }, null)).status).toBe(401);
    expect((await patch({ word: "OIDC", note: "説明" }, "Bearer wrong")).status).toBe(401);

    // Validation failures -> 400
    expect((await patch([])).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect((await patch({ word: "", note: "説明" })).status).toBe(400);
    expect((await patch({ word: 123, note: "説明" })).status).toBe(400);
    expect((await patch({ word: "OIDC", note: "" })).status).toBe(400);
    expect((await patch({ word: "OIDC", note: "（言い直し待ち）" })).status).toBe(400);
    expect((await patch({ word: "OIDC", note: "言い直し待ち" })).status).toBe(400);
    expect((await patch({ notes: [] })).status).toBe(400);
    expect((await patch({ notes: Array.from({ length: 51 }, (_, i) => ({ word: `w${i}`, note: "x" })) })).status).toBe(400);
    expect((await patch({ notes: [{ word: 1, note: "x" }] })).status).toBe(400);

    // Single fill succeeds for pending word
    const r1 = await patch({ word: "OIDC", note: "鍵を配らずに認証する仕組み" });
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as Json;
    expect(j1).toMatchObject({ ok: true, updated: ["OIDC"], skipped: [], persistent: true });
    expect(j1.entries.find((e: Json) => e.word === "OIDC")).toMatchObject({ note: "鍵を配らずに認証する仕組み", known: false });

    // Batch fill: fills SAML and known-but-empty CI, skips npm (existing note) and BrandNew (not in lexicon)
    const r2 = await patch({
      notes: [
        { word: "SAML", note: "企業向けシングルサインオン規格" },
        { word: "CI", note: "自動テストの仕組み" },
        { word: "npm", note: "上書き試行" },
        { word: "BrandNew", note: "新規追加試行" },
      ],
    });
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as Json;
    expect(j2.updated).toEqual(["SAML", "CI"]);
    expect(j2.skipped).toEqual(["npm", "BrandNew"]);
    expect(j2.entries.find((e: Json) => e.word === "npm").note).toBe("既存オーナー説明");
    expect(j2.entries.find((e: Json) => e.word === "CI")).toMatchObject({ note: "自動テストの仕組み", known: true });
    expect(j2.entries.find((e: Json) => e.word === "BrandNew")).toBeUndefined();
  });

  test("POST /api/inbox/asks automatically backfills pending lexicon notes from terms and 用語: lines", async () => {
    const app = makeApp({ lexiconPath: join(dir, "ask-backfill-lexicon.md") });
    await app.lexicon!.addUnknown(["OIDC", "Webhook"], "Claude#1");
    await app.lexicon!.add("npm", "オーナーのメモ", false);

    const created = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          agent: "Claude Code",
          title: "認証と通知の確認",
          context: "用語: Webhook = イベント発生時に自動で通知を送る仕組み",
          terms: [
            { word: "OIDC", note: "鍵なしで本人確認する仕組み" },
            { word: "npm", note: "上書きされない" },
            { word: "ExtraTerm", note: "辞書にない語は増やさない" },
          ],
          question: "進めますか？",
          options: [{ label: "はい" }, { label: "いいえ" }],
        }),
      }),
    );
    expect(created.status).toBe(201);
    const entries = app.lexicon!.entries();
    expect(entries.find((e) => e.word === "OIDC")!.note).toBe("鍵なしで本人確認する仕組み");
    expect(entries.find((e) => e.word === "Webhook")!.note).toBe("イベント発生時に自動で通知を送る仕組み");
    expect(entries.find((e) => e.word === "npm")!.note).toBe("オーナーのメモ");
    expect(entries.find((e) => e.word === "ExtraTerm")).toBeUndefined();
  });
});
