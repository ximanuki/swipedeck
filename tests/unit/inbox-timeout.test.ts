// U2 (#421): what an unanswered card does at its deadline (`onTimeout`), and the deadline clean-up around it.
//   AC1  a card with a deadline, past it: the agent reads "expired" and the default that was applied.
//   AC2  a card without onTimeout behaves as before: past its deadline it keeps waiting.
//   AC3  the history keeps the expiry and the applied default.
//   AC4  an old client that sends none of the new fields still works (cancelOnTimeout, old store records).
//   Q4   onTimeout "recommended" without an explicit recommendation is refused with 400.
//   Q5   a recommended option that cannot be undone is never applied at the deadline: the card stops instead.
// Synthetic questions only.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { remainingParts } from "../../src/client/feature-utils";
import { createMcpHandler } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App, type AppOptions } from "../../src/server/index";
import { GenericInbox, INBOX_TIMEOUT_GRACE_MS, timeoutPlan, type InboxChange } from "../../src/server/inbox";
import { inboxHistoryRecord } from "../../src/server/providers/inbox-provider";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

type Json = Record<string, any>;

const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "u2-timeout-inbox-token-".padEnd(48, "t");
const SESSION = "u".repeat(43);
const T0 = 1_760_000_000_000;
let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-u2-timeout-")));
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
    log: () => {},
    ...extra,
  });
}

function inboxReq(app: App, method: string, path: string, body?: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

function ownerGet(app: App, path: string) {
  return app.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "127.0.0.1:4177", "x-swipedeck-token": app.token } }));
}

function appFetchFor(app: App): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const headers = new Headers(req.headers);
    headers.set("host", "127.0.0.1:4177");
    return app.fetch(new Request(req, { headers }));
  }) as typeof fetch;
}

function call(h: ReturnType<typeof createMcpHandler>, name: string, args: Json): Promise<Json> {
  return h.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as Promise<Json>;
}

/** Two options with outcomes; option 1 ("B") is the explicit recommendation, marked reversible so the deadline may apply it. */
const REC_ASK = {
  title: "Pick the release channel",
  agent: "Tester",
  decide: "Which channel the test build goes to",
  question: "Which channel?",
  options: [
    { label: "A", change: "The build goes to channel A" },
    { label: "B", change: "The build goes to channel B", reversible: true },
  ],
  recommended: 1,
};

function memBox(clock: { now: number }, extra: { storePath?: string | null; log?: (m: string) => void } = {}) {
  return new GenericInbox({ storePath: extra.storePath ?? null, register: () => null, now: () => clock.now, log: extra.log, sweepBackoffBaseMs: 1_000, sweepBackoffMaxMs: 8_000 });
}

describe("AC1: past the deadline the agent reads 'expired' and the applied default", () => {
  test("recommended: status answered, via default, reason expired, appliedDefault with the chosen option (HTTP)", async () => {
    const app = makeApp();
    try {
      const res = await inboxReq(app, "POST", "/api/inbox/asks", { ...REC_ASK, timeoutSeconds: 60, onTimeout: "recommended" });
      expect(res.status).toBe(201);
      const created = (await res.json()) as Json;
      expect(created.warnings).toEqual([]);
      expect(created.ask.onTimeout).toBe("recommended");
      // Before the deadline nothing happens; nor in the grace after it (a last-moment answer may still arrive).
      expect(app.inbox!.sweepExpired(Date.now() + 30_000)).toBe(0);
      expect(app.inbox!.sweepExpired(Date.now() + 61_000)).toBe(0);
      expect(created.ask.defaultAt).toBe(created.ask.expiresAt + INBOX_TIMEOUT_GRACE_MS);
      expect(app.inbox!.sweepExpired(Date.now() + 61_000 + INBOX_TIMEOUT_GRACE_MS)).toBe(1);
      const got = (await (await inboxReq(app, "GET", `/api/inbox/asks/${created.id}`)).json()) as Json;
      expect(got.ask.status).toBe("answered");
      const r = got.ask.resolution;
      expect(r.reason).toBe("expired");
      expect(r.via).toBe("default");
      expect(r.held).toBe(false);
      expect(r.answers).toEqual([{ q: 0, prompt: "Which channel?", option: 1, label: "B", kind: "reply" }]);
      expect(r.appliedDefault).toEqual({ action: "recommended", requested: "recommended", answers: r.answers });
      expect(r.summary).toContain("期限切れ");
      expect(r.summary).toContain("B");
      // The long-poll returns the same thing at once.
      const waited = (await (await inboxReq(app, "GET", `/api/inbox/asks/${created.id}/wait?timeoutMs=10`)).json()) as Json;
      expect(waited.status).toBe("answered");
      expect(waited.ask.resolution.reason).toBe("expired");
    } finally {
      app.inbox?.dispose();
    }
  });

  test("stop: status cancelled, reason expired, appliedDefault stop; the card leaves the deck; waiters wake", async () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    const events: InboxChange[] = [];
    box.onChange((e) => events.push(e));
    try {
      const a = box.create({ ...REC_ASK, timeoutSeconds: 10, onTimeout: "stop" }).ask;
      expect(box.pendingCards().map((c) => c.id)).toEqual([a.cardId]);
      const woke = box.waitForResolution(a.id, 60_000);
      clock.now += 10_000;
      expect(box.sweepExpired()).toBe(1);
      const done = await woke;
      expect(done!.status).toBe("cancelled");
      expect(done!.ask.resolution).toMatchObject({ status: "cancelled", reason: "expired", appliedDefault: { action: "stop", requested: "stop" } });
      expect(done!.ask.resolution!.summary).toContain("止めて");
      expect(box.pendingCards()).toEqual([]);
      // ask_resolved keeps its shape and gains reason.
      const resolved = events.find((e) => e.type === "ask_resolved");
      expect(resolved).toEqual({ type: "ask_resolved", askId: a.id, cardId: a.cardId, agent: "Tester", itemNumber: a.itemNumber, title: a.title, status: "cancelled", reason: "expired" });
    } finally {
      box.dispose();
    }
  });

  test("the background timer settles the ask by itself (no read needed); recommended waits out the grace", async () => {
    // The clock can be moved ahead after creation; the next create re-arms the timer from it.
    let offset = 0;
    const box = new GenericInbox({ storePath: null, register: () => null, now: () => Date.now() + offset });
    try {
      // expiresAt is raised to now + 5 s at least; read nothing until the timer fired.
      const stop = box.create({ ...REC_ASK, title: "Stop", expiresAt: Date.now() + 5_000, onTimeout: "stop" }).ask;
      const rec = box.create({ ...REC_ASK, title: "Rec", expiresAt: Date.now() + 5_000, onTimeout: "recommended" }).ask;
      const statusOf = (id: string) => (box as unknown as { asks: Map<string, { status: string }> }).asks.get(id)!.status;
      const end = Date.now() + 8_000;
      while (statusOf(stop.id) === "pending" && Date.now() < end) await Bun.sleep(50);
      expect(statusOf(stop.id)).toBe("cancelled");
      // At the deadline the recommended one is still open for the owner's last-moment answer.
      expect(statusOf(rec.id)).toBe("pending");
      // Jump past most of the grace; arming again (a create with a default) uses the new time.
      offset = INBOX_TIMEOUT_GRACE_MS - 1_000;
      box.create({ ...REC_ASK, title: "Re-arm", timeoutSeconds: 600, onTimeout: "stop" });
      const end2 = Date.now() + 4_000;
      while (statusOf(rec.id) === "pending" && Date.now() < end2) await Bun.sleep(50);
      expect(statusOf(rec.id)).toBe("answered");
    } finally {
      box.dispose();
    }
  }, 15_000);

  test("an answer that arrives in the grace after the deadline wins over the recommended default", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const a = box.create({ ...REC_ASK, timeoutSeconds: 10, onTimeout: "recommended" }).ask;
      clock.now += 10_000 + 4_000;
      expect(box.sweepExpired()).toBe(0);
      const card = box.card(a.id)!;
      box.decide({ cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, direction: "left", mode: "live", confirmLive: true });
      const view = box.get(a.id)!;
      expect(view.status).toBe("answered");
      expect(view.resolution!.reason).toBeUndefined();
      expect(view.resolution!.answers![0]!.label).toBe("A");
      clock.now += INBOX_TIMEOUT_GRACE_MS;
      expect(box.sweepExpired()).toBe(0);
      expect(box.get(a.id)!.resolution!.answers![0]!.label).toBe("A");
    } finally {
      box.dispose();
    }
  });

  test("MCP: get_answer says it expired and which default applied; list_asks filters cancelled", async () => {
    const app = makeApp();
    const h = createMcpHandler({ baseUrl: ORIGIN, readToken: () => TOKEN, version: "0", fetch: appFetchFor(app) });
    try {
      const stop = await call(h, "ask_owner", { ...REC_ASK, title: "Stop me", wait: false, timeoutSeconds: 60, onTimeout: "stop" });
      const rec = await call(h, "ask_owner", { ...REC_ASK, title: "Go recommended", wait: false, timeoutSeconds: 60, onTimeout: "recommended" });
      const stopId = stop.result.structuredContent.askId;
      const recId = rec.result.structuredContent.askId;
      expect(stop.result.structuredContent.onTimeout).toBe("stop");
      expect(typeof stop.result.structuredContent.expiresAt).toBe("number");
      app.inbox!.sweepExpired(Date.now() + 61_000 + INBOX_TIMEOUT_GRACE_MS);

      const s = (await call(h, "get_answer", { askId: stopId })).result;
      expect(s.structuredContent.status).toBe("cancelled");
      expect(s.structuredContent.reason).toBe("expired");
      expect(s.structuredContent.appliedDefault).toEqual({ action: "stop", requested: "stop" });
      expect(s.content[0].text).toContain('expired — the deadline passed without an answer; the card\'s default is "stop"');

      const r = (await call(h, "get_answer", { askId: recId })).result;
      expect(r.structuredContent.status).toBe("answered");
      expect(r.structuredContent.via).toBe("default");
      expect(r.structuredContent.answers[0].label).toBe("B");
      expect(r.content[0].text).toContain("did NOT answer before the deadline");

      const listed = (await call(h, "list_asks", { status: "cancelled" })).result.structuredContent;
      expect(listed.asks.map((x: Json) => x.askId)).toEqual([stopId]);
      expect(listed.asks[0].answerSummary).toBe("Expired (no answer): stop");
      const all = (await call(h, "list_asks", { status: "all" })).result.structuredContent;
      expect(all.asks.find((x: Json) => x.askId === recId).answerSummary).toBe("Expired: recommended applied — B");
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("AC2: without onTimeout the card keeps waiting", () => {
  test("a card with a deadline but no onTimeout stays pending past it, on the deck, with no onTimeout anywhere", async () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const created = box.create({ ...REC_ASK, timeoutSeconds: 10 });
      expect(created.warnings).toEqual([]);
      expect(created.ask.onTimeout).toBeUndefined();
      expect(box.card(created.ask.id)!.onTimeout).toBeUndefined();
      clock.now += 3_600_000;
      expect(box.sweepExpired()).toBe(0);
      expect(box.get(created.ask.id)!.status).toBe("pending");
      expect(box.get(created.ask.id)!.resolution).toBeNull();
      expect(box.pendingCards()).toHaveLength(1);
      // Nothing armed a timer for it.
      expect((box as unknown as { expiryTimer: unknown }).expiryTimer).toBeNull();
    } finally {
      box.dispose();
    }
  });

  test("onTimeout without any deadline is dropped with a warning (the card waits)", () => {
    const box = memBox({ now: T0 });
    try {
      const created = box.create({ ...REC_ASK, onTimeout: "stop" });
      expect(created.warnings).toEqual(['onTimeout "stop" ignored: the card has no deadline (send expiresAt or timeoutSeconds)']);
      expect(created.ask.onTimeout).toBeUndefined();
    } finally {
      box.dispose();
    }
  });
});

describe("AC3: the history keeps the expiry and the applied default", () => {
  test("GET /api/history shows each default on its own line", async () => {
    const app = makeApp();
    try {
      for (const [title, onTimeout] of [["Rec", "recommended"], ["Stop", "stop"], ["Cancel", "cancel"]] as const) {
        expect((await inboxReq(app, "POST", "/api/inbox/asks", { ...REC_ASK, title, timeoutSeconds: 60, onTimeout })).status).toBe(201);
      }
      app.inbox!.sweepExpired(Date.now() + 61_000 + INBOX_TIMEOUT_GRACE_MS);
      const res = await ownerGet(app, "/api/history?limit=10");
      expect(res.status).toBe(200);
      const items = ((await res.json()) as Json).items as Json[];
      const by = (title: string) => items.find((i) => i.title === title)!;
      expect(by("Rec")).toMatchObject({ kind: "decide", summary: "期限切れ・推奨案で進行: B" });
      expect(by("Stop")).toMatchObject({ kind: "cancelled", summary: "期限切れ・止める（未回答）" });
      expect(by("Cancel")).toMatchObject({ kind: "cancelled", summary: "期限切れ・取り下げ（未回答）" });
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("AC4: old clients and old records", () => {
  test("cancelOnTimeout: true alone works as before (cancelled, same wording) and now also says why", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const created = box.create({ title: "Legacy", timeoutSeconds: 10, cancelOnTimeout: true });
      expect(created.warnings).toEqual([]);
      expect(created.ask.cancelOnExpiry).toBe(true);
      expect(created.ask.onTimeout).toBe("cancel");
      clock.now += 10_000;
      expect(box.sweepExpired()).toBe(1);
      const r = box.get(created.ask.id)!.resolution!;
      expect(r.status).toBe("cancelled");
      expect(r.summary).toBe("期限切れにより自動的に取り下げられました（オーナーは未回答）。");
      expect(r.appliedDefault).toEqual({ action: "cancel", requested: "cancel" });
    } finally {
      box.dispose();
    }
  });

  test("a store written before onTimeout: a reason-less cancelled record reads as a withdrawal; a pending cancelOnExpiry record is swept on load", () => {
    const sub = join(dir, "legacy-store");
    mkdirSync(sub, { recursive: true, mode: 0o700 });
    const storePath = join(sub, "inbox.json");
    const base = { agent: "Tester", context: "", terms: [], questions: [], media: [], links: [], doneMeans: "", createdAt: T0 - 60_000, updatedAt: T0 - 60_000 };
    writeFileSync(
      storePath,
      JSON.stringify({
        v: 1,
        nextItemNumber: 3,
        asks: [
          { ...base, id: "a".repeat(24), itemNumber: 1, title: "Old expired", expiresAt: T0 - 30_000, cancelOnExpiry: true, status: "cancelled", resolution: { status: "cancelled", summary: "期限切れにより自動的に取り下げられました（オーナーは未回答）。", answeredAt: T0 - 30_000 } },
          { ...base, id: "b".repeat(24), itemNumber: 2, title: "Old pending", expiresAt: T0 - 1_000, cancelOnExpiry: true, status: "pending" },
        ],
      }),
      { mode: 0o600 },
    );
    const box = memBox({ now: T0 }, { storePath });
    try {
      const old = box.get("a".repeat(24))!;
      expect(old.resolution!.reason).toBeUndefined();
      expect(inboxHistoryRecord(old)).toMatchObject({ kind: "cancelled", summary: "取り下げ（未回答）" });
      const swept = box.get("b".repeat(24))!;
      expect(swept.status).toBe("cancelled");
      expect(swept.onTimeout).toBe("cancel");
      expect(swept.resolution).toMatchObject({ reason: "expired", appliedDefault: { action: "cancel", requested: "cancel" } });
    } finally {
      box.dispose();
    }
  });

  test("an old client's ask (no new fields) answered by the owner looks exactly as before: no reason, no appliedDefault", async () => {
    const app = makeApp();
    try {
      const created = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "Plain", question: "OK?", options: [{ label: "Yes" }, { label: "No" }] })).json()) as Json;
      expect(Object.keys(created.ask)).not.toContain("onTimeout");
      app.inbox!.cancel(created.id);
      const r = app.inbox!.get(created.id)!.resolution!;
      expect(r.reason).toBeUndefined();
      expect(r.appliedDefault).toBeUndefined();
      expect(r.summary).toBe("エージェントが問いを取り下げました（オーナーは未回答）。");
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("Q4: onTimeout 'recommended' needs an explicit recommendation (400 otherwise)", () => {
  const cases: Array<[string, Json]> = [
    ["no options", { title: "Open question", question: "What do you think?" }],
    ["options without recommended", { title: "No rec", question: "Which?", options: [{ label: "A" }, { label: "B" }] }],
    [
      "only some questions recommended",
      {
        title: "Two questions",
        questions: [
          { prompt: "First?", options: [{ label: "A" }, { label: "B" }], recommended: 0 },
          { prompt: "Second?", options: [{ label: "C" }, { label: "D" }] },
        ],
      },
    ],
    ["a card that hides its recommendation", { ...REC_ASK, links: [{ kind: "creative-review", title: "Review", url: "https://example.com/review" }] }],
  ];
  for (const [name, body] of cases) {
    test(name, async () => {
      const app = makeApp();
      try {
        const res = await inboxReq(app, "POST", "/api/inbox/asks", { ...body, timeoutSeconds: 60, onTimeout: "recommended" });
        expect(res.status).toBe(400);
        const j = (await res.json()) as Json;
        expect(j.code).toBe("bad_on_timeout");
        expect(j.error).toContain('onTimeout: "recommended"');
        expect(app.inbox!.list("all")).toEqual([]);
      } finally {
        app.inbox?.dispose();
      }
    });
  }

  test("the multi-question message names the question; other bad values and conflicts are 400 too", async () => {
    const app = makeApp();
    try {
      const two = cases[2]![1];
      const j = (await (await inboxReq(app, "POST", "/api/inbox/asks", { ...two, timeoutSeconds: 60, onTimeout: "recommended" })).json()) as Json;
      expect(j.error).toContain("questions[1] has none");
      const badValue = await inboxReq(app, "POST", "/api/inbox/asks", { ...REC_ASK, timeoutSeconds: 60, onTimeout: "later" });
      expect(badValue.status).toBe(400);
      expect(((await badValue.json()) as Json).error).toBe('onTimeout must be one of "stop", "recommended", "renotify", "cancel"');
      const conflict = await inboxReq(app, "POST", "/api/inbox/asks", { ...REC_ASK, timeoutSeconds: 60, onTimeout: "recommended", cancelOnTimeout: true });
      expect(conflict.status).toBe(400);
      // onTimeout "cancel" + cancelOnTimeout: true agree.
      expect((await inboxReq(app, "POST", "/api/inbox/asks", { ...REC_ASK, timeoutSeconds: 60, onTimeout: "cancel", cancelOnTimeout: true })).status).toBe(201);
    } finally {
      app.inbox?.dispose();
    }
  });

  test("every question recommended: accepted, and the card names each recommended label", () => {
    const box = memBox({ now: T0 });
    try {
      const a = box.create({
        title: "Two questions",
        timeoutSeconds: 60,
        onTimeout: "recommended",
        questions: [
          { prompt: "First?", options: [{ label: "A", reversible: true }, { label: "B" }], recommended: 0 },
          { prompt: "Second?", options: [{ label: "C" }, { label: "D", reversible: true }], recommended: 1 },
        ],
      }).ask;
      expect(box.card(a.id)!.onTimeout).toEqual({ action: "recommended", labels: ["A", "D"] });
    } finally {
      box.dispose();
    }
  });
});

describe("Q5: an option that cannot be undone is never applied at the deadline", () => {
  for (const [name, option] of [
    ["reversible: false + why", { label: "Delete", reversible: false, why: "the files are gone for good", change: "The test folder is deleted" }],
    ["the 戻せない detail grammar", { label: "Publish", detail: "起きること: 公開する ／ 戻せない（公開後は取り消せない）" }],
  ] as const) {
    test(name, () => {
      const clock = { now: T0 };
      const box = memBox(clock);
      try {
        const created = box.create({ title: "Risky", question: "Go?", options: [option, { label: "Wait", change: "Nothing happens yet" }], recommended: 0, timeoutSeconds: 10, onTimeout: "recommended" });
        expect(created.warnings).toEqual(['onTimeout "recommended": the recommended option cannot be undone, so it is never applied without the owner; the card stops at the deadline instead ("stop")']);
        expect(box.card(created.ask.id)!.onTimeout).toEqual({ action: "stop", instead: "irreversible" });
        clock.now += 10_000 + INBOX_TIMEOUT_GRACE_MS;
        expect(box.sweepExpired()).toBe(1);
        const view = box.get(created.ask.id)!;
        expect(view.status).toBe("cancelled");
        expect(view.resolution!.answers).toBeUndefined();
        expect(view.resolution!.appliedDefault).toEqual({ action: "stop", requested: "recommended", instead: "irreversible" });
        expect(view.resolution!.summary).toContain("取り消せない");
        expect(inboxHistoryRecord(view)!.summary).toBe("期限切れ・止める（推奨案は取り消せないため適用せず）");
      } finally {
        box.dispose();
      }
    });
  }

  test("timeoutPlan: an irreversible recommendation on any question stops the whole card", () => {
    const plan = timeoutPlan("recommended", [
      { prompt: "1", options: [{ label: "A" }], recommended: 0 },
      { prompt: "2", options: [{ label: "B", reversible: false }], recommended: 0 },
    ]);
    expect(plan).toEqual({ action: "stop", requested: "recommended", instead: "irreversible" });
  });
});

describe("renotify sends one reminder at the deadline and keeps the card pending (U3 C7)", () => {
  test("no warning at creation, emits ask_renotify once at the deadline, keeps card pending", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    const events: Array<{ type: string; askId: string }> = [];
    box.onChange((e) => events.push({ type: e.type, askId: e.askId }));
    try {
      const created = box.create({ ...REC_ASK, timeoutSeconds: 10, onTimeout: "renotify" });
      expect(created.warnings).toEqual([]);
      expect(created.ask.onTimeout).toBe("renotify");
      expect(box.card(created.ask.id)!.onTimeout).toEqual({ action: "renotify" });
      clock.now += 10_000;
      expect(box.sweepExpired()).toBe(1);
      const view = box.get(created.ask.id)!;
      expect(view.status).toBe("pending");
      expect(view.renotifiedAt).toBe(T0 + 10_000);
      expect(view.resolution).toBeNull();
      expect(events.filter((e) => e.type === "ask_renotify")).toEqual([{ type: "ask_renotify", askId: created.ask.id }]);
      // Subsequent sweeps never loop or re-emit.
      clock.now += 60_000;
      expect(box.sweepExpired()).toBe(0);
      expect(events.filter((e) => e.type === "ask_renotify")).toHaveLength(1);
    } finally {
      box.dispose();
    }
  });
});

describe("idempotencyKey: never 409; a different question under the same key is a warning", () => {
  test("same content: deduplicated, no warning; different content: deduplicated with a warning; expired-and-stopped: a new card", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const first = box.create({ ...REC_ASK, idempotencyKey: "k-1", timeoutSeconds: 10, onTimeout: "stop" });
      clock.now += 1_000;
      // A retry recomputes the deadline from timeoutSeconds: still the same question.
      const retry = box.create({ ...REC_ASK, idempotencyKey: "k-1", timeoutSeconds: 10, onTimeout: "stop" });
      expect(retry.deduplicated).toBe(true);
      expect(retry.warnings).toEqual([]);
      const other = box.create({ ...REC_ASK, title: "Another question", idempotencyKey: "k-1", timeoutSeconds: 10, onTimeout: "stop" });
      expect(other.deduplicated).toBe(true);
      expect(other.ask.id).toBe(first.ask.id);
      expect(other.ask.title).toBe(REC_ASK.title);
      expect(other.warnings).toHaveLength(1);
      expect(other.warnings[0]).toContain(`idempotencyKey matched ask #${first.ask.itemNumber} (pending) whose content differs`);
      clock.now += 10_000;
      box.sweepExpired();
      expect(box.get(first.ask.id)!.status).toBe("cancelled");
      const again = box.create({ ...REC_ASK, idempotencyKey: "k-1", timeoutSeconds: 10, onTimeout: "stop" });
      expect(again.deduplicated).toBe(false);
      expect(again.ask.id).not.toBe(first.ask.id);
    } finally {
      box.dispose();
    }
  });

  test("an ask answered by the recommended default still matches its key (status answered)", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const first = box.create({ ...REC_ASK, idempotencyKey: "k-2", timeoutSeconds: 10, onTimeout: "recommended" });
      clock.now += 10_000 + INBOX_TIMEOUT_GRACE_MS;
      box.sweepExpired();
      const replay = box.create({ ...REC_ASK, idempotencyKey: "k-2", timeoutSeconds: 10, onTimeout: "recommended" });
      expect(replay.deduplicated).toBe(true);
      expect(replay.ask.id).toBe(first.ask.id);
      expect(replay.ask.status).toBe("answered");
    } finally {
      box.dispose();
    }
  });
});

describe("list status 'cancelled'", () => {
  test("GET /api/inbox/asks?status=cancelled returns withdrawn asks only; an unknown status is 400", async () => {
    const app = makeApp();
    try {
      const keep = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "Keep" })).json()) as Json;
      const drop = (await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "Drop" })).json()) as Json;
      app.inbox!.cancel(drop.id);
      const res = (await (await inboxReq(app, "GET", "/api/inbox/asks?status=cancelled")).json()) as Json;
      expect(res.asks.map((a: Json) => a.id)).toEqual([drop.id]);
      const pending = (await (await inboxReq(app, "GET", "/api/inbox/asks?status=pending")).json()) as Json;
      expect(pending.asks.map((a: Json) => a.id)).toEqual([keep.id]);
      const bad = await inboxReq(app, "GET", "/api/inbox/asks?status=expired");
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as Json).error).toBe("status must be pending, answered, cancelled, or all");
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("write failures back off for every kind of default", () => {
  for (const onTimeout of ["recommended", "stop"] as const) {
    test(`${onTimeout}: a failed write keeps the ask pending, backs off, then settles once the disk works`, () => {
      if (process.getuid?.() === 0) return; // root ignores directory permissions
      const sub = join(dir, `ro-${onTimeout}`);
      mkdirSync(sub, { recursive: true, mode: 0o700 });
      const clock = { now: T0 };
      const logs: string[] = [];
      const box = memBox(clock, { storePath: join(sub, "inbox.json"), log: (m) => logs.push(m) });
      try {
        const a = box.create({ ...REC_ASK, timeoutSeconds: 10, onTimeout }).ask;
        chmodSync(sub, 0o500);
        clock.now += 10_000 + (onTimeout === "recommended" ? INBOX_TIMEOUT_GRACE_MS : 0);
        expect(box.sweepExpired()).toBe(0);
        expect(box.get(a.id)!.status).toBe("pending");
        expect(logs.some((l) => l.includes("expiry sweep failed") && l.includes("backing off 1000ms"))).toBe(true);
        const internals = box as unknown as { sweepBackoffUntil: number; sweepFailureBackoffMs: number };
        expect(internals.sweepBackoffUntil).toBe(clock.now + 1_000);
        // Inside the backoff window no write is attempted.
        const before = logs.length;
        clock.now += 500;
        expect(box.sweepExpired()).toBe(0);
        expect(logs.length).toBe(before);
        // Second failure doubles the wait.
        clock.now += 600;
        box.sweepExpired();
        expect(internals.sweepFailureBackoffMs).toBe(2_000);
        chmodSync(sub, 0o700);
        clock.now += 2_100;
        expect(box.sweepExpired()).toBe(1);
        expect(box.get(a.id)!.status).toBe(onTimeout === "recommended" ? "answered" : "cancelled");
        expect(internals.sweepFailureBackoffMs).toBe(0);
      } finally {
        chmodSync(sub, 0o700);
        box.dispose();
      }
    });
  }
});

describe("card countdown on the 'if no reply' line: always units, numbers first", () => {
  const parts = (ms: number, locale: "ja" | "en" = "ja") => {
    const p = remainingParts(T0 + ms, locale, T0);
    return p && `${p.prefix}${p.units.map(([n, u]) => `${n}${u}`).join(" ")}${p.suffix}`;
  };
  test("days, hours, minutes and seconds use the same two-level unit form", () => {
    expect(parts(2 * 86_400_000 + 3 * 3600_000)).toBe("残り 2日 3時間");
    expect(parts(2 * 3600_000 - 60_000)).toBe("残り 1時間 59分");
    expect(parts(3600_000 + 5 * 60_000)).toBe("残り 1時間 05分");
    expect(parts(30 * 60_000)).toBe("残り 30分 00秒");
    expect(parts(29 * 60_000 + 5_000)).toBe("残り 29分 05秒");
    expect(parts(45_000)).toBe("残り 45秒");
    expect(parts(2 * 3600_000 - 60_000, "en")).toBe("1h 59m left");
    expect(parts(0)).toBeNull();
  });
});
