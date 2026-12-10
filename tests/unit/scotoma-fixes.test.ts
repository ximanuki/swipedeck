// Scotoma audit fixes (M1-M7, R1, R3, R5, R7, R10): unit coverage for the server-side send guards
// (in-flight lock, live re-check), the stale-bundle reload guard, speech session isolation, keyboard
// repeat / modifier guard, confirm settle window, ask-scoped snooze keys and the queue/fingerprint
// races. Every bot name, item number and title here is a synthetic fixture.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App } from "../../src/server/index";
import { OrcaAdapter, type Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { AssetVersionGuard, RELOAD_MARK_KEY, type ReloadStorage } from "../../src/client/asset-guard";
import { CONFIRM_SETTLE_MS, confirmSettling, noteActiveAsk } from "../../src/client/confirm";
import { isSnoozedBy, snoozeKey, SnoozeStore } from "../../src/client/snooze";
import { DeckState } from "../../src/client/state";
import { payloadTarget, snapshotOf } from "../../src/client/target";
import type { BotStatus, Card } from "../../src/shared/types";
import { installMiniDom, MiniEvent, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// HTTP fixture: one bot ("Lighthouse") with item #42 whose live state the tests flip between reads.
// ---------------------------------------------------------------------------
const ORIGIN = "http://127.0.0.1:4177";
let dir: string;
let app: App;
const sends: string[][] = [];
const shows: string[][] = [];
let listEvent = "evt-42a";
let liveStatus: string | undefined = "needs_you";
let liveEvent: string | undefined = "evt-42a";
/** Event history returned by `item show` (null = empty history, legacy item.question only). */
let liveEvents: unknown[] | null = null;
let showFails = false;
let sendDelayMs = 0;

const runner: Runner = async (args) => {
  if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Lighthouse", paused: false, chats: { count: 1 } }] });
  if (args[0] === "orchestration") {
    sends.push(args);
    if (sendDelayMs) await sleep(sendDelayMs);
    return ok({});
  }
  if (args[2] === "list") return ok({ items: [{ number: 42, title: "Beacon rota draft", status: "needs_you", question: { eventId: listEvent, decisions: [] } }], counts: { needs_you: 1 } });
  if (args[2] === "show") {
    shows.push(args);
    // Queue reads (fetchQueue) and live checks share `item show`; only the live check sees the flip.
    if (showFails) return { code: 1, stdout: "", stderr: "orca: timed out" };
    const item = { number: 42, owner: { name: "Lighthouse" }, title: "Beacon rota draft", status: liveStatus, question: { eventId: liveEvent, decisions: [] } };
    return ok({ item, events: liveEvents ?? [] });
  }
  return ok({});
};

function baseOpts() {
  return {
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    lexiconPath: join(dir, "LEXICON.md"),
    historyStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
  };
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-scotoma-")));
  app = createApp({ ...baseOpts(), runner, providers: "orca", assetVersion: "srv-v2" });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const host = { host: "127.0.0.1:4177" };
async function queue(): Promise<Card[]> {
  return ((await (await app.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers: host }))).json()) as { cards: Card[] }).cards;
}
function post(path: string, body: string): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { ...host, origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token },
      body,
    }),
  );
}
const live = { mode: "live", confirmLive: true };
function reset(): void {
  listEvent = "evt-42a";
  liveStatus = "needs_you";
  liveEvent = "evt-42a";
  showFails = false;
  sendDelayMs = 0;
  liveEvents = null;
}
async function freshTarget() {
  reset();
  // A fresh server per test: a successful send keeps the card hidden (sent guard) for the next one.
  app = createApp({ ...baseOpts(), runner, providers: "orca", assetVersion: "srv-v2" });
  const card = (await queue()).find((c) => c.itemNumber === 42)!;
  expect(card).toBeDefined();
  return snapshotOf(card);
}

describe("M2: in-flight lock (one answer per card at a time)", () => {
  test("three concurrent POSTs -> 1x200 + 2x409 already_sending, exactly one Orca send", async () => {
    const snap = await freshTarget();
    sendDelayMs = 60;
    const before = sends.length;
    const body = JSON.stringify({ ...payloadTarget(snap), text: "Swap the Tuesday and Thursday shifts", chips: [], ...live });
    const rs = await Promise.all([post("/api/comment", body), post("/api/comment", body), post("/api/comment", body)]);
    const codes = await Promise.all(rs.map(async (r) => ({ status: r.status, code: ((await r.json()) as { code?: string }).code })));
    expect(codes.filter((c) => c.status === 200)).toHaveLength(1);
    const refused = codes.filter((c) => c.status === 409);
    expect(refused).toHaveLength(2);
    expect(refused.every((c) => c.code === "already_sending")).toBe(true);
    expect(sends.length).toBe(before + 1);
  });
  test("the lock is released after a failure, so a retry can send", async () => {
    const snap = await freshTarget();
    showFails = true;
    const body = JSON.stringify({ ...payloadTarget(snap), text: "retry me", chips: [], ...live });
    const failed = await post("/api/comment", body);
    expect(failed.status).toBe(503);
    showFails = false;
    const before = sends.length;
    const retry = await post("/api/comment", body);
    expect(retry.status).toBe(200);
    expect(sends.length).toBe(before + 1);
  });
});

describe("M2: mixed concurrent answers share one lock per card", () => {
  test("decide + clarify + comment at once -> exactly 1x200, 2x409 already_sending, 1 Orca send", async () => {
    const snap = await freshTarget();
    sendDelayMs = 60;
    const before = sends.length;
    const t = payloadTarget(snap);
    const rs = await Promise.all([
      post("/api/decide", JSON.stringify({ ...t, direction: "right", ...live })),
      post("/api/clarify", JSON.stringify({ ...t, reason: "visual", unknownTerms: [], ...live })),
      post("/api/comment", JSON.stringify({ ...t, text: "Keep the current rota", chips: [], ...live })),
    ]);
    const codes = await Promise.all(rs.map(async (r) => ({ status: r.status, code: ((await r.json()) as { code?: string }).code })));
    expect(codes.filter((c) => c.status === 200)).toHaveLength(1);
    expect(codes.filter((c) => c.status === 409 && c.code === "already_sending")).toHaveLength(2);
    expect(codes).toHaveLength(3);
    expect(sends.length).toBe(before + 1);
  });
});

describe("M3: live re-check right before every LIVE send", () => {
  for (const path of ["/api/comment", "/api/clarify", "/api/decide"] as const) {
    const extra = path === "/api/comment" ? { text: "late words", chips: [] } : path === "/api/clarify" ? { reason: "visual", unknownTerms: [] } : { direction: "right" };
    test(`${path}: item already left needs-you (queue cache still lists it) -> 409 stale_target, 0 sends`, async () => {
      const snap = await freshTarget();
      liveStatus = "in_progress"; // the bot picked it up after our last queue read
      const before = sends.length;
      const r = await post(path, JSON.stringify({ ...payloadTarget(snap), ...extra, ...live }));
      expect(r.status).toBe(409);
      expect(((await r.json()) as { code: string }).code).toBe("stale_target");
      expect(sends.length).toBe(before);
    });
  }
  test("same item, newer ask live -> 409 stale_target; the card is evicted (a retry gets 409 too)", async () => {
    const snap = await freshTarget();
    liveEvent = "evt-42b";
    const before = sends.length;
    const body = JSON.stringify({ ...payloadTarget(snap), text: "for the old question", chips: [], ...live });
    const r = await post("/api/comment", body);
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("stale_target");
    const again = await post("/api/comment", body);
    expect(again.status).toBe(409);
    expect(sends.length).toBe(before);
  });
  test("P2-2: ask events prove the ask was answered -> 409 stale_target (no item.question fallback)", async () => {
    const snap = await freshTarget();
    const ask = { id: "evt-42a", data: { ask: { questions: [{ question: "Which rota?" }] } } };
    // Still pending in the history: sends.
    liveEvents = [ask];
    const before = sends.length;
    const okRes = await post("/api/comment", JSON.stringify({ ...payloadTarget(snap), text: "pending ask", chips: [], ...live }));
    expect(okRes.status).toBe(200);
    expect(sends.length).toBe(before + 1);
    // Answered in the history while item.question still names it: stale.
    const snap2 = await freshTarget();
    liveEvents = [ask, { id: "evt-42r", data: { answers: "evt-42a" } }];
    const r = await post("/api/comment", JSON.stringify({ ...payloadTarget(snap2), text: "already answered", chips: [], ...live }));
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("stale_target");
    expect(sends.length).toBe(before + 1);
  });
  test("P2-1: a card captured without an ask id is stale once the item carries a pending ask", async () => {
    reset();
    liveEvent = undefined;
    app = createApp({ ...baseOpts(), runner, providers: "orca", assetVersion: "srv-v2" });
    const card = (await queue()).find((c) => c.itemNumber === 42)!;
    expect(card.eventId).toBeUndefined();
    const snap = snapshotOf(card);
    liveEvents = [{ id: "evt-42n", data: { ask: { questions: [{ question: "New question" }] } } }];
    const before = sends.length;
    const r = await post("/api/decide", JSON.stringify({ ...payloadTarget(snap), direction: "right", ...live }));
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("stale_target");
    expect(sends.length).toBe(before);
  });
  test("transient CLI failure on the live read -> non-409 error, nothing sent, card kept", async () => {
    const snap = await freshTarget();
    showFails = true;
    const before = sends.length;
    const r = await post("/api/decide", JSON.stringify({ ...payloadTarget(snap), direction: "right", ...live }));
    expect(r.status).toBe(503);
    expect(((await r.json()) as { code: string }).code).toBe("orca_unavailable");
    expect(sends.length).toBe(before);
    showFails = false;
    const ok2 = await post("/api/decide", JSON.stringify({ ...payloadTarget(snap), direction: "right", ...live }));
    expect(ok2.status).toBe(200);
    expect(sends.length).toBe(before + 1);
  });
  test("still waiting on the same ask -> exactly one live show, then one send", async () => {
    const snap = await freshTarget();
    const s0 = shows.length;
    const before = sends.length;
    const r = await post("/api/comment", JSON.stringify({ ...payloadTarget(snap), text: "fine as is", chips: [], ...live }));
    expect(r.status).toBe(200);
    expect(shows.length).toBe(s0 + 1);
    expect(shows.at(-1)!.slice(0, 4)).toEqual(["bot", "item", "show", "42"]);
    expect(sends.length).toBe(before + 1);
  });
});

describe("R3: JSON bodies must be objects", () => {
  for (const raw of ["null", "[]", "5", '"text"', "true"]) {
    test(`top-level ${raw} -> 400 bad_body (never 500)`, async () => {
      for (const path of ["/api/comment", "/api/decide", "/api/clarify"]) {
        const r = await post(path, raw);
        expect(r.status).toBe(400);
        expect(((await r.json()) as { code: string }).code).toBe("bad_body");
      }
    });
  }
});

describe("M4: server advertises the client bundle hash", () => {
  test("GET /api/health carries assetVersion", async () => {
    const j = (await (await app.fetch(new Request(`${ORIGIN}/api/health`, { headers: host }))).json()) as { assetVersion?: string };
    expect(j.assetVersion).toBe("srv-v2");
  });
  test("SSE connected event carries assetVersion", async () => {
    const ctl = new AbortController();
    const res = await app.fetch(new Request(`${ORIGIN}/api/events`, { headers: host, signal: ctl.signal }));
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = "";
    while (!/event: connected\n[^\n]*\n/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ctl.abort();
    await reader.cancel().catch(() => {});
    const line = /event: connected\ndata: (.*)\n/.exec(text)![1]!;
    expect(JSON.parse(line)).toMatchObject({ type: "connected", assetVersion: "srv-v2" });
  });
});

// ---------------------------------------------------------------------------
// OrcaAdapter races (R1, R10)
// ---------------------------------------------------------------------------
describe("R1: an older queue read that loses the race returns the fresher cache", () => {
  test("slow read #1 finishing after read #2 answers with #2's cards", async () => {
    let items = [7];
    const gate: { open: (() => void) | null } = { open: null };
    let listCalls = 0;
    const r: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Lighthouse", paused: false }] });
      if (args[2] === "list") {
        const snapshot = items.map((n) => ({ number: n, title: `Item ${n}`, question: { eventId: `e${n}`, decisions: [] } }));
        listCalls += 1;
        if (listCalls === 1) await new Promise<void>((res) => (gate.open = res));
        return ok({ items: snapshot, counts: { needs_you: snapshot.length } });
      }
      if (args[2] === "show") {
        const n = Number(args[3]);
        return ok({ item: { number: n, owner: { name: "Lighthouse" }, title: `Item ${n}`, question: { eventId: `e${n}`, decisions: [] } }, events: [] });
      }
      return ok({});
    };
    const a = new OrcaAdapter(r, () => null);
    const p1 = a.fetchQueue();
    while (!gate.open) await sleep(1);
    items = [8];
    const second = await a.fetchQueue();
    expect(second.cards.map((c) => c.itemNumber)).toEqual([8]);
    gate.open!();
    const first = await p1;
    expect(first.cards.map((c) => c.itemNumber)).toEqual([8]);
    expect(a.peekCard("orca:Lighthouse:7")).toBeNull();
  });
});

describe("R10: the live fingerprint includes lastEventId", () => {
  test("a new event on an unchanged ask changes the fingerprint", async () => {
    let last = "ev-1";
    const r: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Lighthouse", paused: false }] });
      if (args[2] === "list") return ok({ items: [{ number: 3, status: "needs_you", question: { eventId: "ask-3" }, lastEventId: last }] });
      return ok({});
    };
    const a = new OrcaAdapter(r, () => null);
    const f1 = await a.fingerprint();
    expect(await a.fingerprint()).toBe(f1);
    last = "ev-2";
    expect(await a.fingerprint()).not.toBe(f1);
  });
});

// ---------------------------------------------------------------------------
// Client: stale-bundle reload guard (M4)
// ---------------------------------------------------------------------------
function memStorage(): ReloadStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("M4: AssetVersionGuard", () => {
  test("idle + newer server bundle -> reloads once and marks the version", () => {
    const storage = memStorage();
    let reloads = 0;
    const g = new AssetVersionGuard({ current: "old1", storage, isIdle: () => true, reload: () => reloads++ });
    g.observe("new2");
    expect(reloads).toBe(1);
    expect(storage.data.get(RELOAD_MARK_KEY)).toBe("new2");
  });
  test("same version / junk values never reload", () => {
    let reloads = 0;
    const g = new AssetVersionGuard({ current: "same", storage: memStorage(), isIdle: () => true, reload: () => reloads++ });
    for (const v of ["same", undefined, null, 5, "", "../../x", "a".repeat(80)]) g.observe(v);
    expect(reloads).toBe(0);
    expect(g.reloadPending).toBe(false);
  });
  test("busy (drawer open / pending action) -> deferred; reloads only after everything settles", () => {
    let idle = false;
    let reloads = 0;
    let deferred = 0;
    const g = new AssetVersionGuard({ current: "old1", storage: memStorage(), isIdle: () => idle, reload: () => reloads++, onDeferred: () => deferred++ });
    g.observe("new2");
    g.observe("new2"); // SSE reconnect repeats the same version: one notice only
    expect(reloads).toBe(0);
    expect(g.reloadPending).toBe(true);
    expect(deferred).toBe(1);
    g.check();
    expect(reloads).toBe(0);
    idle = true;
    g.check();
    expect(reloads).toBe(1);
    expect(g.reloadPending).toBe(false);
    g.check();
    expect(reloads).toBe(1);
  });
  test("loop breaker: after one reload for a version, the reloaded page never reloads again for it", () => {
    const storage = memStorage();
    let reloads = 0;
    new AssetVersionGuard({ current: "old1", storage, isIdle: () => true, reload: () => reloads++ }).observe("new2");
    // The page came back still running "old1" (e.g. a stale cache): it must not loop.
    const again = new AssetVersionGuard({ current: "old1", storage, isIdle: () => true, reload: () => reloads++ });
    again.observe("new2");
    expect(reloads).toBe(1);
    // A later server version is allowed exactly once more.
    again.observe("new3");
    expect(reloads).toBe(2);
  });
  test("no sessionStorage (or it throws) -> fail closed: never reloads", () => {
    let reloads = 0;
    new AssetVersionGuard({ current: "old1", storage: null, isIdle: () => true, reload: () => reloads++ }).observe("new2");
    const throwing: ReloadStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    new AssetVersionGuard({ current: "old1", storage: throwing, isIdle: () => true, reload: () => reloads++ }).observe("new2");
    expect(reloads).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Client: confirm settle window (M1)
// ---------------------------------------------------------------------------
describe("M1: confirm settle window after an ask swap", () => {
  const card = (eventId: string, id = "orca:Lighthouse:42") => ({ id, eventId }) as unknown as Card;
  test("same card, new eventId -> presses are ignored for CONFIRM_SETTLE_MS", () => {
    noteActiveAsk(card("evt-1"), 1000);
    expect(confirmSettling(1000)).toBe(false);
    noteActiveAsk(card("evt-2"), 5000);
    expect(confirmSettling(5000 + 10)).toBe(true);
    expect(confirmSettling(5000 + CONFIRM_SETTLE_MS - 1)).toBe(true);
    expect(confirmSettling(5000 + CONFIRM_SETTLE_MS)).toBe(false);
    expect(CONFIRM_SETTLE_MS).toBeGreaterThanOrEqual(500);
  });
  test("re-rendering the same ask, or switching cards, does not start the window", () => {
    noteActiveAsk(card("evt-0", "orca:Lighthouse:1"), 19_000);
    noteActiveAsk(card("evt-9"), 20_000);
    noteActiveAsk(card("evt-9"), 20_100);
    expect(confirmSettling(20_150)).toBe(false);
    noteActiveAsk(card("evt-x", "orca:Lighthouse:43"), 20_200);
    expect(confirmSettling(20_250)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Client: ask-scoped snooze (R7)
// ---------------------------------------------------------------------------
describe("R7: snooze keys carry the ask", () => {
  const c = (eventId?: string) => ({ id: "orca:Lighthouse:42", eventId, botName: "Lighthouse", itemNumber: 42 }) as unknown as Card;
  const bot = { id: "Lighthouse", name: "Lighthouse", paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "idle" } as unknown as BotStatus;
  test("snoozeKey = id|eventId; a new ask on the same card is visible again", () => {
    expect(snoozeKey(c("evt-1"))).toBe("orca:Lighthouse:42|evt-1");
    expect(snoozeKey(c())).toBe("orca:Lighthouse:42|");
    const keys = new Set([snoozeKey(c("evt-1"))]);
    expect(isSnoozedBy(keys, c("evt-1"))).toBe(true);
    expect(isSnoozedBy(keys, c("evt-2"))).toBe(false);
  });
  test("legacy plain-cardId entries in localStorage still hide the card until they expire", () => {
    const data = new Map<string, string>([["swipedeck.snoozed", JSON.stringify({ "orca:Lighthouse:42": Date.now() + 60_000 })]]);
    const store = new SnoozeStore({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) });
    const s = new DeckState();
    s.load([c("evt-1")], [bot], "live", []);
    s.setSnoozedIds(store.activeIds());
    expect(s.visible()).toHaveLength(0);
    expect(s.snoozedCount()).toBe(1);
  });
  test("DeckState hides only the snoozed ask", () => {
    const s = new DeckState();
    s.load([c("evt-1")], [bot], "live", []);
    s.setSnoozedIds(new Set([snoozeKey(c("evt-1"))]));
    expect(s.visible()).toHaveLength(0);
    s.sync([c("evt-2")], [bot], "live", [], new Set());
    expect(s.visible().map((x) => x.eventId)).toEqual(["evt-2"]);
    expect(s.snoozedCount()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Client DOM: speech session isolation (M5) and keyboard guard (M6)
// ---------------------------------------------------------------------------
let dom: InstalledDom;
let speech: typeof import("../../src/client/speech");
let keyboard: typeof import("../../src/client/keyboard");

describe("client DOM", () => {
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    speech = await import("../../src/client/speech");
    keyboard = await import("../../src/client/keyboard");
  });
  afterAll(() => dom.restore());

  type Ev = { results: Array<{ isFinal: boolean; 0: { transcript: string } }> };
  class FakeRec {
    static all: FakeRec[] = [];
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: ((e: Ev) => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    aborted = 0;
    stopped = 0;
    constructor() {
      FakeRec.all.push(this);
    }
    start() {}
    stop() {
      this.stopped++;
    }
    abort() {
      this.aborted++;
    }
  }
  const said = (text: string): Ev => ({ results: [{ isFinal: true, 0: { transcript: text } }] });

  function controls() {
    const mk = (tag: string) => document.createElement(tag) as unknown as MiniElement;
    return {
      btn: mk("button") as unknown as HTMLButtonElement,
      statusEl: mk("span") as unknown as HTMLElement,
      textEl: mk("span") as unknown as HTMLElement,
      inputEl: mk("textarea") as unknown as HTMLTextAreaElement,
    };
  }

  test("M5: a late onresult / onerror / onend after stop() never touches the field", () => {
    FakeRec.all = [];
    const c = controls();
    const ctrl = new speech.SpeechController({ ...c, getLang: () => "ja-JP", ctor: FakeRec as unknown as import("../../src/client/speech").SpeechCtor });
    ctrl.toggle();
    const rec = FakeRec.all[0]!;
    const late = { result: rec.onresult!, error: rec.onerror!, end: rec.onend! };
    rec.onresult!(said("first words"));
    expect(c.inputEl.value).toBe("first words");
    ctrl.stop();
    expect(rec.aborted).toBe(1); // abort() preferred over stop()
    expect(rec.onresult).toBeNull();
    expect(rec.onerror).toBeNull();
    expect(rec.onend).toBeNull();
    // A browser that already queued events still calls the handlers it captured.
    late.result(said("ghost words from the old session"));
    late.error({ error: "network" });
    late.end();
    expect(c.inputEl.value).toBe("first words");
    expect(ctrl.isListening).toBe(false);
  });

  test("M5: a replaced session's handlers are ignored while the new one writes", () => {
    FakeRec.all = [];
    const c = controls();
    const ctrl = new speech.SpeechController({ ...c, getLang: () => "en-US", ctor: FakeRec as unknown as import("../../src/client/speech").SpeechCtor });
    ctrl.toggle();
    const old = FakeRec.all[0]!;
    const oldResult = old.onresult!;
    ctrl.stop();
    c.inputEl.value = "";
    ctrl.toggle();
    const cur = FakeRec.all[1]!;
    oldResult(said("stale"));
    expect(c.inputEl.value).toBe("");
    cur.onresult!(said("fresh"));
    expect(c.inputEl.value).toBe("fresh");
    ctrl.stop();
  });

  function keys() {
    const commits: string[] = [];
    let undos = 0;
    keyboard.bindDeckKeys({
      sheetOpen: () => false,
      closeTopSheet: () => {},
      drawer: { isOpen: false, close: () => {} },
      fs: { isOpen: false } as never,
      fx: { lockTick: () => {} } as never,
      hasChoice: () => true,
      commit: (dir) => commits.push(dir),
      openViewer: () => false,
      navigate: () => {},
      undo: () => undos++,
    });
    const press = (key: string, mods: Partial<{ repeat: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => {
      const ev = Object.assign(new MiniEvent("keydown", { key }), { repeat: false, metaKey: false, ctrlKey: false, altKey: false, ...mods });
      (document as unknown as { dispatchEvent(e: MiniEvent): boolean }).dispatchEvent(ev);
      return ev;
    };
    return { commits, press, undos: () => undos };
  }

  test("M6: auto-repeat and ⌘/Ctrl/Alt+arrow never commit; plain arrows and ⌘Z / u undo still work", () => {
    const k = keys();
    k.press("ArrowRight", { repeat: true });
    const meta = k.press("ArrowLeft", { metaKey: true });
    k.press("ArrowLeft", { ctrlKey: true });
    k.press("ArrowUp", { altKey: true });
    expect(k.commits).toEqual([]);
    expect(meta.defaultPrevented).toBe(false); // the browser / OS shortcut is left alone
    k.press("ArrowRight");
    expect(k.commits).toEqual(["right"]);
    k.press("z", { metaKey: true });
    k.press("u");
    expect(k.undos()).toBe(2);
  });
});
