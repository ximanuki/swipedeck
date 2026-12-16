// #421 U2 audit fixes: an option that says it cannot be undone is never applied at the deadline
// (wherever it says so), an answer given just before the deadline wins, and the owner is told when
// the default got there first. Test data only.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { clipTimeoutLabel, timeoutText, TIMEOUT_LABEL_MAX } from "../../src/client/card-view";
import { deadlineUndoWindow, UndoQueue, UNDO_WINDOW_MS, type Timers } from "../../src/client/undo";
import { createMcpHandler, readableFor } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App } from "../../src/server/index";
import { GenericInbox, INBOX_TIMEOUT_GRACE_MS, IRREVERSIBLE_WORDS, optionReversibility, timeoutPlan, TIMEOUT_AUTO_APPLY, type InboxAskView } from "../../src/server/inbox";
import { InboxProvider, inboxHistoryRecord } from "../../src/server/providers/inbox-provider";
import type { ProviderChangeEvent } from "../../src/server/providers/types";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "u2-audit-inbox-token-".padEnd(48, "t");
const SESSION = "a".repeat(43);
const T0 = 1_760_000_000_000;
let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-u2-audit-")));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeApp(): App {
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

function ownerPost(app: App, path: string, body: unknown) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify(body),
    }),
  );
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

function memBox(clock: { now: number }) {
  return new GenericInbox({ storePath: null, register: () => null, now: () => clock.now });
}

const SAFE = { label: "Wait", change: "Nothing happens yet" };
const IRREVERSIBLE_WARNING = 'onTimeout "recommended": the recommended option cannot be undone, so it is never applied without the owner; the card stops at the deadline instead ("stop")';

/** Every way of writing "cannot be undone" from the audit table (EVAL_421_U2 P1-1), each as the recommended option. */
const SAYS_IRREVERSIBLE: Array<[string, Json]> = [
  ["documented grammar + full stop", { label: "Publish", detail: "起きること: x ／ 戻せない（消える）。" }],
  ["戻せない。", { label: "Publish", detail: "起きること: x ／ 戻せない。" }],
  ["Irreversible.", { label: "Publish", detail: "起きること: x ／ Irreversible." }],
  ["戻せません", { label: "Publish", detail: "起きること: x ／ 戻せません" }],
  ["取り消せない", { label: "Publish", detail: "起きること: x ／ 取り消せない" }],
  ["Cannot be undone", { label: "Publish", detail: "起きること: x ／ Cannot be undone" }],
  ["Not reversible", { label: "Publish", detail: "起きること: x ／ Not reversible" }],
  ["sentence: 本番を消す。戻せない（復元不可）", { label: "Delete", detail: "起きること: 本番を消す。戻せない（復元不可）" }],
  ["comma separated", { label: "Delete", detail: "起きること: 本番を消す、戻せない（復元不可）" }],
  ["half-width slash separated", { label: "Delete", detail: "起きること: 本番を消す / 戻せない（復元不可）" }],
  ["label: 本番DBを削除（取り消せない）", { label: "本番DBを削除（取り消せない）" }],
  ["label: Delete prod (irreversible)", { label: "Delete prod (irreversible)" }],
  ["effect: 戻せない", { label: "Delete", effect: "本番のデータが消え、戻せない" }],
  ["cons: 取り消せない", { label: "Delete", change: "The data is deleted", cons: "一度消すと取り消せない" }],
  ["戻せない detail + reversible: unknown", { label: "Delete", detail: "戻せない（復元不可）", reversible: "unknown" }],
  ["why only, no reversible", { label: "Delete", change: "The data is deleted", why: "復元できない" }],
  ["reversible: false", { label: "Delete", change: "The data is deleted", reversible: false }],
  ["reversible: \"no\"", { label: "Delete", change: "The data is deleted", reversible: "no" }],
  ["戻せない grammar", { label: "Delete", detail: "起きること: x ／ 戻せない" }],
  ["戻せない（理由） grammar", { label: "Delete", detail: "起きること: x ／ 戻せない（復元不可）" }],
  ["can't be reverted", { label: "Ship", change: "Ships the release", cons: "It can't be reverted" }],
  ["元に戻らない", { label: "Ship", effect: "元に戻らない" }],
];

describe("P1-1: an option that says it cannot be undone is never applied at the deadline", () => {
  for (const [name, option] of SAYS_IRREVERSIBLE) {
    test(name, () => {
      const clock = { now: T0 };
      const box = memBox(clock);
      try {
        const created = box.create({ title: "Risky", question: "Go?", options: [option, SAFE], recommended: 0, timeoutSeconds: 10, onTimeout: "recommended" });
        expect(created.warnings).toEqual([IRREVERSIBLE_WARNING]);
        expect(box.card(created.ask.id)!.onTimeout).toEqual({ action: "stop", instead: "irreversible" });
        clock.now += 10_000 + INBOX_TIMEOUT_GRACE_MS;
        expect(box.sweepExpired()).toBe(1);
        const view = box.get(created.ask.id)!;
        expect(view.status).toBe("cancelled");
        expect(view.resolution!.answers).toBeUndefined();
        expect(view.resolution!.appliedDefault).toEqual({ action: "stop", requested: "recommended", instead: "irreversible" });
      } finally {
        box.dispose();
      }
    });
  }

  test("reversible: \"unknown\" never overrides a \"no\" from the detail grammar", () => {
    expect(optionReversibility({ label: "X", detail: "戻せない", reversible: "unknown" })).toBe("no");
    expect(optionReversibility({ label: "X", detail: "戻せる", reversible: false })).toBe("no");
  });

  test("an option that says nothing about undoing, or that it can be undone, is still applied (default policy)", () => {
    expect(TIMEOUT_AUTO_APPLY).toBe("unless_irreversible");
    for (const option of [
      { label: "Ship to beta", change: "Testers get the build" },
      { label: "Ship to beta", detail: "起きること: 配布する ／ 戻せる" },
      { label: "Ship to beta", change: "Testers get the build", reversible: true },
      { label: "元に戻す", change: "Restores yesterday's settings" },
    ]) {
      const plan = timeoutPlan("recommended", [{ prompt: "Go?", options: [option, SAFE], recommended: 0 }]);
      expect(plan.action).toBe("recommended");
    }
    expect(optionReversibility({ label: "Ship", reversible: true })).toBe("yes");
    expect(optionReversibility({ label: "Ship" })).toBe("unknown");
  });

  test("IRREVERSIBLE_WORDS covers Japanese and English phrasings", () => {
    for (const s of ["取り消せない", "取消せません", "戻せない", "元に戻りません", "復元不可", "復旧できない", "不可逆", "irreversible", "Not reversible", "cannot be undone", "can't be restored", "can not be reverted", "no way back"]) {
      expect(IRREVERSIBLE_WORDS.test(s)).toBe(true);
    }
    for (const s of ["戻せる", "元に戻す", "reversible", "can be undone", "取り消せる"]) {
      expect(IRREVERSIBLE_WORDS.test(s)).toBe(false);
    }
  });

  test("the stricter policy (explicit_reversible) applies only an option that says it can be undone", () => {
    const q = (option: Json) => [{ prompt: "Go?", options: [option, SAFE], recommended: 0 }];
    expect(timeoutPlan("recommended", q({ label: "Ship", change: "Ships" }), "", "explicit_reversible")).toEqual({ action: "stop", requested: "recommended", instead: "reversible_unconfirmed" });
    expect(timeoutPlan("recommended", q({ label: "Ship", reversible: true }), "", "explicit_reversible").action).toBe("recommended");
    expect(timeoutPlan("recommended", q({ label: "Ship", detail: "起きること: 配布 ／ 戻せる" }), "", "explicit_reversible").action).toBe("recommended");
    // Words that say it cannot be undone still win over reversible: true.
    expect(timeoutPlan("recommended", q({ label: "Ship (irreversible)", reversible: true }), "", "explicit_reversible").instead).toBe("irreversible");
    // The history and MCP say why.
    const view = {
      id: "x", cardId: "inbox:x", itemNumber: 1, agent: "A", title: "T", status: "cancelled", createdAt: T0, updatedAt: T0,
      context: "", questions: [], media: [], links: [],
      resolution: { status: "cancelled", summary: "s", reason: "expired", appliedDefault: { action: "stop", requested: "recommended", instead: "reversible_unconfirmed" }, answeredAt: T0 },
    } as unknown as InboxAskView;
    expect(inboxHistoryRecord(view)!.summary).toBe("期限切れ・止める（推奨案が戻せるか不明なため適用せず）");
    expect(readableFor(view as never)).toContain("does not say it can be undone");
  });
});

describe("P2-1: an Erabo card that needs the owner's own choice refuses onTimeout: \"recommended\" (400)", () => {
  const chapter = (question: Json) => ({
    erabo: {
      question: {
        id: "q1",
        title: "Which release path?",
        options: [
          { id: "a", title: "Ship now", desc: "Ship today", recommended: true, reversible: true },
          { id: "b", title: "Wait", desc: "Ship next week", reversible: true },
        ],
        ...question,
      },
    },
  });
  for (const [name, question] of [
    ["requireExplicit: true", { requireExplicit: true }],
    ["preselect: false", { preselect: false }],
    ["riskNote (公開すると取り消せません)", { riskNote: "公開すると取り消せません" }],
    [
      "an option whose reversible is not true (\"unknown\")",
      {
        options: [
          { id: "a", title: "Ship now", desc: "Ship today", recommended: true, reversible: "unknown" },
          { id: "b", title: "Wait", desc: "Ship next week", reversible: true },
        ],
      },
    ],
  ] as const) {
    test(name, async () => {
      const app = makeApp();
      try {
        const res = await inboxReq(app, "POST", "/api/inbox/asks", { ...chapter(question), timeoutSeconds: 60, onTimeout: "recommended" });
        expect(res.status).toBe(400);
        const body = (await res.json()) as Json;
        expect(body.code).toBe("bad_on_timeout");
        expect(body.error).toContain("Erabo card that needs the owner's own choice");
        // "stop" is fine on the same card.
        expect((await inboxReq(app, "POST", "/api/inbox/asks", { ...chapter(question), timeoutSeconds: 60, onTimeout: "stop" })).status).toBe(201);
      } finally {
        app.inbox?.dispose();
      }
    });
  }

  test("a plain Erabo card with a recommendation and reversible options is accepted", async () => {
    const app = makeApp();
    try {
      const res = await inboxReq(app, "POST", "/api/inbox/asks", { ...chapter({}), timeoutSeconds: 60, onTimeout: "recommended" });
      expect(res.status).toBe(201);
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("P1-2: the owner's last-moment answer and the recommended default", () => {
  const ASK = {
    title: "Pick the release channel",
    agent: "Tester",
    question: "Which channel?",
    options: [
      { label: "A", change: "The build goes to channel A" },
      { label: "B", change: "The build goes to channel B" },
    ],
    recommended: 1,
  };

  test("the default waits INBOX_TIMEOUT_GRACE_MS after the deadline; stop and cancel do not", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const rec = box.create({ ...ASK, timeoutSeconds: 10, onTimeout: "recommended" }).ask;
      const stop = box.create({ ...ASK, title: "Stop", timeoutSeconds: 10, onTimeout: "stop" }).ask;
      expect(rec.defaultAt).toBe(rec.expiresAt! + INBOX_TIMEOUT_GRACE_MS);
      expect(stop.defaultAt).toBe(stop.expiresAt);
      clock.now += 10_000;
      expect(box.sweepExpired()).toBe(1);
      expect(box.get(stop.id)!.status).toBe("cancelled");
      expect(box.get(rec.id)!.status).toBe("pending");
      clock.now += INBOX_TIMEOUT_GRACE_MS - 1;
      expect(box.sweepExpired()).toBe(0);
      clock.now += 1;
      expect(box.sweepExpired()).toBe(1);
      expect(box.get(rec.id)!.status).toBe("answered");
      expect(box.get(rec.id)!.defaultAt).toBeUndefined();
    } finally {
      box.dispose();
    }
  });

  test("an answer after the default: 409 expired_default (recommended applied) / expired_stopped, over HTTP with and without the expected target", async () => {
    const app = makeApp();
    try {
      const make = async (title: string, onTimeout: string) => ((await (await inboxReq(app, "POST", "/api/inbox/asks", { ...ASK, title, timeoutSeconds: 60, onTimeout })).json()) as Json).ask;
      const rec = await make("Rec", "recommended");
      const stop = await make("Stop", "stop");
      app.inbox!.sweepExpired(Date.now() + 61_000 + INBOX_TIMEOUT_GRACE_MS);
      for (const [ask, code] of [[rec, "expired_default"], [stop, "expired_stopped"]] as const) {
        const base = { cardId: ask.cardId, botName: "Tester", itemNumber: ask.itemNumber, direction: "left", mode: "live", confirmLive: true };
        for (const body of [base, { ...base, expectedCardId: ask.cardId, expectedBot: "Tester", expectedItemNumber: ask.itemNumber, expectedAskId: ask.id }]) {
          const res = await ownerPost(app, "/api/decide", body);
          expect(res.status).toBe(409);
          const err = (await res.json()) as Json;
          expect(err.code).toBe(code);
          if (code === "expired_default") expect(err.error).toContain("(B)");
        }
      }
      // The answer the default made is unchanged.
      expect(app.inbox!.get(rec.id)!.resolution!.answers![0]!.label).toBe("B");
    } finally {
      app.inbox?.dispose();
    }
  });

  test("ask_resolved on the provider stream carries reason: \"expired\"", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    const provider = new InboxProvider(box, "");
    const events: ProviderChangeEvent[] = [];
    const off = provider.onChange((e) => events.push(e));
    try {
      box.create({ ...ASK, timeoutSeconds: 10, onTimeout: "stop" });
      clock.now += 10_000;
      box.sweepExpired();
      const resolved = events.find((e) => e.type === "ask_resolved");
      expect(resolved).toMatchObject({ type: "ask_resolved", source: "inbox", status: "cancelled", reason: "expired" });
    } finally {
      off();
      box.dispose();
    }
  });

  test("MCP: in the grace the agent is told the default is still to come, and get_answer reads it after", async () => {
    const app = makeApp();
    const h = createMcpHandler({ baseUrl: ORIGIN, readToken: () => TOKEN, version: "0", fetch: appFetchFor(app) });
    try {
      const sent = await call(h, "ask_owner", { ...ASK, wait: false, timeoutSeconds: 60, onTimeout: "recommended" });
      const id = sent.result.structuredContent.askId;
      expect(typeof sent.result.structuredContent.defaultAt).toBe("number");
      // Pretend the deadline passed: the readable text explains the grace.
      const view = { ...app.inbox!.get(id)!, expiresAt: Date.now() - 1_000, defaultAt: Date.now() + 9_000 };
      const text = readableFor(view as never, { timedOut: true, capS: 45 });
      expect(text).toContain("the deadline has passed");
      expect(text).toContain("get_answer");
      app.inbox!.sweepExpired(Date.now() + 61_000 + INBOX_TIMEOUT_GRACE_MS);
      const r = (await call(h, "get_answer", { askId: id })).result.structuredContent;
      expect(r.status).toBe("answered");
      expect(r.via).toBe("default");
      expect(r.defaultAt).toBeUndefined();
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("P2-2: MCP cancelOnTimeout under 5 s also records reason: \"expired\"", () => {
  test("timeoutSeconds 2 + cancelOnTimeout: cancelled with reason expired and appliedDefault cancel", async () => {
    const app = makeApp();
    const h = createMcpHandler({ baseUrl: ORIGIN, readToken: () => TOKEN, version: "0", fetch: appFetchFor(app) });
    try {
      const out = (await call(h, "ask_owner", { title: "Short", question: "Go?", options: [{ label: "Yes" }, { label: "No" }], timeoutSeconds: 2, cancelOnTimeout: true })).result.structuredContent;
      expect(out.status).toBe("cancelled");
      expect(out.reason).toBe("expired");
      expect(out.appliedDefault).toEqual({ action: "cancel", requested: "cancel" });
      const view = app.inbox!.get(out.askId)!;
      expect(inboxHistoryRecord(view)!.summary).toBe("期限切れ・取り下げ（未回答）");
    } finally {
      app.inbox?.dispose();
    }
  }, 10_000);

  test("DELETE without a reason is the agent's own withdrawal; an unknown reason is 400", async () => {
    const app = makeApp();
    try {
      const a = ((await (await inboxReq(app, "POST", "/api/inbox/asks", { title: "Drop" })).json()) as Json).ask;
      expect((await inboxReq(app, "DELETE", `/api/inbox/asks/${a.id}?reason=bored`)).status).toBe(400);
      const res = (await (await inboxReq(app, "DELETE", `/api/inbox/asks/${a.id}`)).json()) as Json;
      expect(res.ask.status).toBe("cancelled");
      expect(res.ask.resolution.reason).toBeUndefined();
    } finally {
      app.inbox?.dispose();
    }
  });
});

describe("client: the undo window of a card with a deadline default", () => {
  test("min(8 s, time left − 1 s); 0 under 1 s; untouched without onTimeout", () => {
    const now = 1_000_000;
    const card = (left: number, onTimeout?: unknown) => ({ expiresAt: now + left, ...(onTimeout ? { onTimeout } : {}) });
    expect(deadlineUndoWindow(card(60_000, { action: "recommended" }), now)).toBe(UNDO_WINDOW_MS);
    expect(deadlineUndoWindow(card(4_000, { action: "recommended" }), now)).toBe(3_000);
    expect(deadlineUndoWindow(card(1_000, { action: "stop" }), now)).toBe(0);
    expect(deadlineUndoWindow(card(999, { action: "stop" }), now)).toBe(0);
    expect(deadlineUndoWindow(card(-5_000, { action: "stop" }), now)).toBe(0);
    expect(deadlineUndoWindow(card(4_000), now)).toBeUndefined();
    expect(deadlineUndoWindow(null, now)).toBeUndefined();
  });

  test("UndoQueue.schedule honours a shorter window per entry, never a longer one", async () => {
    let clock = 0;
    const timers: Array<{ at: number; fn: () => void; id: number }> = [];
    let seq = 0;
    const fake: Timers = {
      now: () => clock,
      set: (fn, ms) => {
        const id = ++seq;
        timers.push({ at: clock + ms, fn, id });
        return id;
      },
      clear: (h) => {
        const i = timers.findIndex((x) => x.id === h);
        if (i >= 0) timers.splice(i, 1);
      },
    };
    const delivered: string[] = [];
    const q = new UndoQueue<string>({ deliver: async (p) => void delivered.push(p), timers: fake });
    const advance = async (ms: number) => {
      clock += ms;
      for (const t of timers.filter((x) => x.at <= clock)) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
      await Promise.resolve();
      await Promise.resolve();
    };
    q.schedule("short", { delayMs: 3_000 });
    q.schedule("now", { delayMs: 0 });
    q.schedule("capped", { delayMs: 60_000 });
    q.schedule("normal");
    await advance(0);
    expect(delivered).toEqual(["now"]);
    await advance(3_000);
    expect(delivered).toEqual(["now", "short"]);
    await advance(5_000);
    expect(delivered.sort()).toEqual(["capped", "normal", "now", "short"]);
  });
});

describe("P2-3: long option names are cut on the 'if no reply' line", () => {
  test("each label is at most TIMEOUT_LABEL_MAX characters, ending in …", () => {
    const long = "とても長い選択肢の名前".repeat(30);
    const clipped = clipTimeoutLabel(long);
    expect(Array.from(clipped).length).toBe(TIMEOUT_LABEL_MAX);
    expect(clipped.endsWith("…")).toBe(true);
    expect(clipTimeoutLabel("Short")).toBe("Short");
    expect(clipTimeoutLabel("x".repeat(TIMEOUT_LABEL_MAX))).toBe("x".repeat(TIMEOUT_LABEL_MAX));
    const text = timeoutText({ action: "recommended", labels: [long] });
    expect(text).toContain("…");
    expect(Array.from(text).length).toBeLessThan(TIMEOUT_LABEL_MAX + 20);
    expect(timeoutText({ action: "recommended", labels: [long] }, false)).toContain(long);
  });
});
