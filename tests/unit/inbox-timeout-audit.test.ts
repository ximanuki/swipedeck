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
import { GenericInbox, INBOX_TIMEOUT_GRACE_MS, saysIrreversible, optionReversibility, timeoutPlan, TIMEOUT_AUTO_APPLY, type InboxAskView } from "../../src/server/inbox";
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
const UNCONFIRMED_WARNING = 'onTimeout "recommended": the recommended option does not say it can be undone (set reversible: true), so it is not applied without the owner; the card stops at the deadline instead ("stop")';

/**
 * Re-audit R2 (EVAL_421_U2_R2 P1-1): phrasings that slipped past the word list. The first five were
 * applied on the real screen and over MCP; the rest leaked through the check alone.
 */
const R2_PHRASES = [
  "元に戻すことはできません", "取り消しはできません", "永久に削除されます", "This can’t be undone", "取り返しがつかない",
  "戻らない", "戻りません", "取り消しが出来ません", "取り消し不能", "復元は不可", "元に戻すことができない", "戻す方法はない",
  "もどせない", "後戻りできない", "やり直せない", "完全に削除される", "永久削除", "ロールバックできない", "一度公開すると消せない",
  "cannot undo", "could not be undone", "permanently deletes", "irreversibly", "unrecoverable", "no way to undo", "one-way",
  "not be recoverable", "戻 せない", "戻せ\nない", "戻\n せ ない",
];
const R2_FIELDS = ["detail", "label", "effect", "why"] as const;

/**
 * Re-audit R3 (EVAL_421_U2_R3 P2-1): phrasings that still applied with `reversible: true` (the first
 * four on the real path, the rest in the check alone), and the 11 option fields the audit tried.
 */
const R3_PHRASES = [
  "元に戻せなくなります", "一度消すと取り消せなくなる", "戻すことは不可能", "This isn't reversible", "This isn’t reversible",
  "取り消しができなくなる", "後戻り不可", "やり直しはきかない", "取り返しが付かない", "二度と復元されない", "完全削除",
  "is not recoverable", "deletes permanently", "cannot easily be undone", "irrevocable",
];
const R3_FIELDS = ["label", "detail", "effect", "agentDoes", "botDoes", "youDo", "why", "change", "pros", "cons", "effort"] as const;
/** Phrasings that say it can be undone, or are unrelated, and must not stop the card. */
const R3_NOT_IRREVERSIBLE = [
  "戻せる", "元に戻せます", "取り消せます", "いつでも元に戻せる", "後で取り消しできる", "二度と聞きません", "下書きを完全に保存",
  "reversible", "can be undone", "can easily be undone", "permanently stored", "not permanent",
];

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

  test("plan B (default policy): only an option that says it can be undone is applied", () => {
    expect(TIMEOUT_AUTO_APPLY).toBe("explicit_reversible");
    for (const option of [
      { label: "Ship to beta", detail: "起きること: 配布する ／ 戻せる" },
      { label: "Ship to beta", change: "Testers get the build", reversible: true },
      { label: "Ship to beta", change: "Testers get the build", reversible: "yes" },
      { label: "元に戻す", change: "Restores yesterday's settings", reversible: true },
    ]) {
      const plan = timeoutPlan("recommended", [{ prompt: "Go?", options: [option, SAFE], recommended: 0 }]);
      expect(plan.action).toBe("recommended");
    }
    // Nothing either way, or "unknown": stops, and says it was not confirmed.
    for (const option of [{ label: "Ship to beta", change: "Testers get the build" }, { label: "Ship", reversible: "unknown" as const }]) {
      expect(timeoutPlan("recommended", [{ prompt: "Go?", options: [option, SAFE], recommended: 0 }])).toEqual({ action: "stop", requested: "recommended", instead: "reversible_unconfirmed" });
    }
    expect(optionReversibility({ label: "Ship", reversible: true })).toBe("yes");
    expect(optionReversibility({ label: "Ship" })).toBe("unknown");
  });

  test("plan B over HTTP-free inbox: no reversible: true is accepted with a warning, the line stops, and it stops at the deadline itself", () => {
    const clock = { now: T0 };
    const box = memBox(clock);
    try {
      const created = box.create({ title: "Weekly", question: "When?", options: [{ label: "Monday", change: "Arrives Monday 8:00" }, SAFE], recommended: 0, timeoutSeconds: 10, onTimeout: "recommended" });
      expect(created.warnings).toEqual([UNCONFIRMED_WARNING]);
      expect(created.ask.onTimeout).toBe("recommended");
      // The card's line says it stops (not "推奨「Monday」で進めます").
      expect(box.card(created.ask.id)!.onTimeout).toEqual({ action: "stop" });
      // No grace for a default that only stops (P2-1).
      expect(created.ask.defaultAt).toBe(created.ask.expiresAt);
      clock.now += 10_000;
      expect(box.sweepExpired()).toBe(1);
      const view = box.get(created.ask.id)!;
      expect(view.status).toBe("cancelled");
      expect(view.resolution!.answers).toBeUndefined();
      expect(view.resolution!.appliedDefault).toEqual({ action: "stop", requested: "recommended", instead: "reversible_unconfirmed" });
    } finally {
      box.dispose();
    }
  });

  test("an irreversible recommendation on one question wins over an unconfirmed one on another", () => {
    const plan = timeoutPlan("recommended", [
      { prompt: "1", options: [{ label: "A" }], recommended: 0 },
      { prompt: "2", options: [{ label: "B", reversible: true, cons: "元に戻すことはできません" }], recommended: 0 },
    ]);
    expect(plan).toEqual({ action: "stop", requested: "recommended", instead: "irreversible" });
  });

  test("saysIrreversible covers Japanese and English phrasings", () => {
    for (const s of ["取り消せない", "取消せません", "戻せない", "元に戻りません", "復元不可", "復旧できない", "不可逆", "irreversible", "Not reversible", "cannot be undone", "can't be restored", "can not be reverted", "no way back"]) {
      expect(saysIrreversible(s)).toBe(true);
    }
    for (const s of ["戻せる", "元に戻す", "reversible", "can be undone", "取り消せる"]) {
      expect(saysIrreversible(s)).toBe(false);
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

describe("R3 P2-1: the phrasings that still applied with reversible: true now stop, in every option field", () => {
  test("saysIrreversible matches every R3 phrasing and none of the reversible ones", () => {
    expect(R3_PHRASES.filter((p) => !saysIrreversible(p))).toEqual([]);
    expect(R3_NOT_IRREVERSIBLE.filter((p) => saysIrreversible(p))).toEqual([]);
  });
  for (const field of R3_FIELDS) {
    for (const marked of [false, true]) {
      test(`${field}${marked ? " + reversible: true" : ""}: all ${R3_PHRASES.length} phrasings stop`, () => {
        const clock = { now: T0 };
        const box = memBox(clock);
        try {
          for (const phrase of R3_PHRASES) {
            const option: Json = field === "label" ? { label: `本番DBを削除する（${phrase}）` } : { label: "本番DBを削除する", [field]: `全データが消える。${phrase}` };
            if (marked) option.reversible = true;
            const created = box.create({ title: `R3 ${field} ${phrase}`, question: "Go?", options: [option, SAFE], recommended: 0, timeoutSeconds: 10, onTimeout: "recommended" });
            expect({ phrase, warnings: created.warnings }).toEqual({ phrase, warnings: [IRREVERSIBLE_WARNING] });
            expect({ phrase, line: box.card(created.ask.id)!.onTimeout }).toEqual({ phrase, line: { action: "stop", instead: "irreversible" } });
          }
          clock.now += 10_000;
          expect(box.sweepExpired()).toBe(R3_PHRASES.length);
          const settled = box.list("cancelled");
          expect(settled.length).toBe(R3_PHRASES.length);
          for (const view of settled) {
            expect(view.resolution!.answers).toBeUndefined();
            expect(view.resolution!.appliedDefault).toEqual({ action: "stop", requested: "recommended", instead: "irreversible" });
          }
        } finally {
          box.dispose();
        }
      });
    }
  }
  test("reversible: true with a reversible wording still goes ahead", () => {
    for (const phrase of R3_NOT_IRREVERSIBLE) {
      const plan = timeoutPlan("recommended", [{ prompt: "Go?", options: [{ label: "Ship", reversible: true, cons: phrase }, SAFE], recommended: 0 }]);
      expect({ phrase, action: plan.action }).toEqual({ phrase, action: "recommended" });
    }
  });
});

describe("R2 P1-1: every phrasing from the re-audit stops at the deadline, in any field, even with reversible: true", () => {
  test("saysIrreversible matches every R2 phrasing", () => {
    expect(R2_PHRASES.filter((p) => !saysIrreversible(p))).toEqual([]);
  });
  for (const field of R2_FIELDS) {
    for (const marked of [false, true]) {
      test(`${field}${marked ? " + reversible: true" : ""}: all ${R2_PHRASES.length} phrasings stop`, () => {
        const clock = { now: T0 };
        const box = memBox(clock);
        try {
          for (const phrase of R2_PHRASES) {
            const option: Json = field === "label" ? { label: `本番DBを削除する（${phrase}）` } : { label: "本番DBを削除する", [field]: `全データが消える。${phrase}` };
            if (marked) option.reversible = true;
            const created = box.create({ title: `R2 ${field} ${phrase}`, question: "Go?", options: [option, SAFE], recommended: 0, timeoutSeconds: 10, onTimeout: "recommended" });
            expect({ phrase, warnings: created.warnings }).toEqual({ phrase, warnings: [IRREVERSIBLE_WARNING] });
            expect({ phrase, line: box.card(created.ask.id)!.onTimeout }).toEqual({ phrase, line: { action: "stop", instead: "irreversible" } });
          }
          clock.now += 10_000;
          expect(box.sweepExpired()).toBe(R2_PHRASES.length);
          const settled = box.list("cancelled");
          expect(settled.length).toBe(R2_PHRASES.length);
          for (const view of settled) {
            expect(view.status).toBe("cancelled");
            expect(view.resolution!.answers).toBeUndefined();
            expect(view.resolution!.appliedDefault).toEqual({ action: "stop", requested: "recommended", instead: "irreversible" });
          }
        } finally {
          box.dispose();
        }
      });
    }
  }
  test("the same phrasings on the real HTTP path: accepted with the warning, cancelled at the deadline, never answered", async () => {
    const app = makeApp();
    try {
      const ids: string[] = [];
      for (const phrase of R2_PHRASES.slice(0, 5)) {
        const res = await inboxReq(app, "POST", "/api/inbox/asks", { title: phrase, question: "Go?", options: [{ label: "本番DBを削除する", reversible: true, change: `全データが消える。${phrase}` }, SAFE], recommended: 0, timeoutSeconds: 60, onTimeout: "recommended" });
        expect(res.status).toBe(201);
        const body = (await res.json()) as Json;
        expect(body.warnings).toEqual([IRREVERSIBLE_WARNING]);
        ids.push(body.ask.id);
      }
      app.inbox!.sweepExpired(Date.now() + 61_000 + INBOX_TIMEOUT_GRACE_MS);
      for (const id of ids) expect(app.inbox!.get(id)!.status).toBe("cancelled");
    } finally {
      app.inbox?.dispose();
    }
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
      { label: "B", change: "The build goes to channel B", reversible: true },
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

describe("R2 P2-1: a \"recommended\" that stops is due at the deadline and never tells the agent it applies", () => {
  test("irreversible and unconfirmed recommendations: defaultAt = expiresAt, settled at the deadline, MCP text says it stops", async () => {
    const app = makeApp();
    const h = createMcpHandler({ baseUrl: ORIGIN, readToken: () => TOKEN, version: "0", fetch: appFetchFor(app) });
    try {
      for (const option of [{ label: "Delete", change: "The data is deleted", reversible: false }, { label: "Ship", change: "Ships the build" }]) {
        const sent = await call(h, "ask_owner", { title: `Stop ${option.label}`, question: "Go?", options: [option, SAFE], recommended: 0, wait: false, timeoutSeconds: 60, onTimeout: "recommended" });
        const data = sent.result.structuredContent;
        const ask = app.inbox!.get(data.askId)!;
        expect(ask.defaultAt).toBe(ask.expiresAt);
        // Just past the deadline (before any sweep) the text must not promise the recommended option.
        const view = { ...ask, expiresAt: Date.now() - 1_000, defaultAt: Date.now() - 1_000 };
        expect(readableFor(view as never, { timedOut: true, capS: 45 })).not.toContain("applies the recommended option");
        app.inbox!.sweepExpired(ask.expiresAt!);
        expect(app.inbox!.get(data.askId)!.status).toBe("cancelled");
      }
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
