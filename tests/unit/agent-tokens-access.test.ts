// #421 U7: a scope says what a per-agent token may do, never whose data it sees. Every line of the inbox
// access table says whether the route is limited to the caller's own records or serves shared data, and
// every "own" line is checked here with a second agent. A new line without a check fails this file, and
// so does a route in the server that the table does not mention.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INBOX_ROUTE_ACCESS, inboxRouteAccess } from "../../src/server/inbox-access";
import { createApp } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, CSRF_HEADER } from "../../src/server/security";
import { ALL_AGENT_TOKEN_SCOPES } from "../../src/shared/agent-tokens";

const HOST = "agent-access.test";
const ORIGIN = `http://${HOST}`;
const CSRF = "u7-access-csrf-".padEnd(44, "c");
const LEGACY = "u7-access-legacy-".padEnd(44, "l");
const OPTIONS = [{ label: "Yes" }, { label: "No" }];
const EVENTS = "/api/inbox/clarify-events";
const SECRET = "Atlas private words";

const cleanups: Array<() => void> = [];
const captureEnv = process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH;
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  if (captureEnv === undefined) delete process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH;
  else process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = captureEnv;
});

type Json = Record<string, any>;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "sd-u7-access-"));
  const capturePath = join(dir, "clarify-events.jsonl");
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = capturePath;
  const app = createApp({
    providers: "inbox",
    liveEnabled: true,
    demoMode: false,
    token: CSRF,
    inboxToken: LEGACY,
    inboxStorePath: join(dir, "inbox.json"),
    historyStorePath: join(dir, "history.json"),
    lexiconPath: join(dir, "lexicon.md"),
    railPrefsPath: null,
    questionGatePath: null,
    questionGateEnabled: false,
    notifySettingsPath: null,
    agentActivityPath: null,
    metricsPath: null,
    agentTokensPath: join(dir, "agent-tokens.json"),
    agentTokensEnv: {},
    chatAttachmentsDir: join(dir, "chat-attachments"),
    allowedHosts: buildAllowedHosts(HOST),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    log: () => {},
  });
  cleanups.push(() => {
    app.inbox?.dispose();
    app.inboxChats?.dispose();
    app.agentTokens.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    const form = body instanceof FormData;
    const res = await app.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
          host: HOST,
          ...(token ? { authorization: `Bearer ${token}` } : { origin: ORIGIN, [CSRF_HEADER]: CSRF }),
          ...(body !== undefined && !form ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
      }),
    );
    const text = await res.text();
    let json: Json = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* attachment or empty */
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  const issue = (agent: string) => app.agentTokens.create({ agent, scopes: [...ALL_AGENT_TOKEN_SCOPES] }).token;
  const file = (content: string) => {
    const form = new FormData();
    form.set("file", new File([content], "note.txt", { type: "text/plain" }));
    return form;
  };
  const ask = async (token: string, body: Json = {}): Promise<Json> => {
    const r = await call(token, "POST", "/api/inbox/asks", { title: "T", question: "Q?", options: OPTIONS, ...body });
    expect(r.status).toBe(201);
    return r.json.ask;
  };
  /** The owner sends the card back with "I don't understand"; returns the id of the saved record. */
  const clarify = async (a: Json, note = "please rephrase"): Promise<string> => {
    const r = await call(null, "POST", "/api/clarify", { cardId: a.cardId, botName: a.agent, itemNumber: a.itemNumber, mode: "live", confirmLive: true, reason: "context", unknownTerms: [], note });
    expect(r.status).toBe(200);
    return records().at(-1)!.id;
  };
  const records = (): Json[] => readFileSync(capturePath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { app, capturePath, call, issue, file, ask, clarify, records };
}

type Ctx = ReturnType<typeof setup>;
interface Agents {
  forge: string;
  atlas: string;
}

/**
 * One cross-agent check per "own" line of the table: Forge calls the route while Atlas has data there, and
 * learns or changes nothing of it.
 */
const OWN_CHECKS: Record<string, (t: Ctx, agents: Agents) => Promise<void>> = {
  "GET /api/inbox/health": async (t, { forge, atlas }) => {
    await t.ask(atlas);
    const r = await t.call(forge, "GET", "/api/inbox/health");
    expect([r.status, r.json.inboxPending]).toEqual([200, 0]);
    expect(r.text).not.toContain("Atlas");
  },
  "GET /api/inbox/metrics": async (t, { forge, atlas }) => {
    await t.ask(atlas);
    const r = await t.call(forge, "GET", "/api/inbox/metrics?window=all");
    expect([r.status, r.json.counts.created]).toEqual([200, 0]);
    expect(r.text).not.toContain("Atlas");
    expect((await t.call(forge, "GET", "/api/inbox/metrics?agent=Atlas")).status).toBe(403);
  },
  "POST /api/inbox/chat": async (t, { forge, atlas }) => {
    const theirs = await t.ask(atlas);
    const poll = (token: string, extra: Json) => t.call(token, "POST", "/api/inbox/chat", { action: "poll", channelId: "channel-0001", ...extra });
    expect((await poll(atlas, { agent: "Atlas" })).status).toBe(200);
    expect((await poll(forge, { agent: "Atlas" })).status).toBe(403);
    expect((await poll(forge, { askId: theirs.id })).status).toBe(403);
    for (const resolveTarget of [true, false]) {
      expect((await poll(forge, { action: "react", agent: "Atlas", emoji: "👍", messageId: "message-0001", resolveTarget })).status).toBe(403);
    }
  },
  "POST /api/inbox/attachment": async (t, { forge, atlas }) => {
    const mine = (await t.call(forge, "POST", "/api/inbox/attachment", t.file("forge file"))).json.attachment.id;
    expect((await t.call(forge, "GET", `/api/inbox/attachments/${mine}`)).status).toBe(200);
    expect((await t.call(atlas, "GET", `/api/inbox/attachments/${mine}`)).status).toBe(403);
  },
  "GET /api/inbox/attachments/:id": async (t, { forge, atlas }) => {
    const theirs = (await t.call(atlas, "POST", "/api/inbox/attachment", t.file(SECRET))).json.attachment.id;
    const r = await t.call(forge, "GET", `/api/inbox/attachments/${theirs}`);
    expect(r.status).toBe(403);
    expect(r.text).not.toContain(SECRET);
  },
  "HEAD /api/inbox/attachments/:id": async (t, { forge, atlas }) => {
    const theirs = (await t.call(atlas, "POST", "/api/inbox/attachment", t.file(SECRET))).json.attachment.id;
    expect((await t.call(forge, "HEAD", `/api/inbox/attachments/${theirs}`)).status).toBe(403);
  },
  "GET /api/inbox/asks": async (t, { forge, atlas }) => {
    await t.ask(atlas, { title: SECRET });
    const r = await t.call(forge, "GET", "/api/inbox/asks?status=all&includeListText=1");
    expect([r.status, r.json.asks]).toEqual([200, []]);
    expect(r.text).not.toContain("Atlas");
    expect((await t.call(forge, "GET", "/api/inbox/asks?agent=Atlas")).status).toBe(403);
  },
  "POST /api/inbox/asks": async (t, { forge }) => {
    const r = await t.call(forge, "POST", "/api/inbox/asks", { agent: "Atlas", question: "Q?", options: OPTIONS });
    expect([r.status, t.app.inbox!.pendingCount]).toEqual([403, 0]);
  },
  "GET /api/inbox/asks/:id": async (t, { forge, atlas }) => {
    const theirs = await t.ask(atlas, { title: SECRET });
    const r = await t.call(forge, "GET", `/api/inbox/asks/${theirs.id}`);
    expect(r.status).toBe(403);
    expect(r.text).not.toContain(SECRET);
  },
  "DELETE /api/inbox/asks/:id": async (t, { forge, atlas }) => {
    const theirs = await t.ask(atlas);
    expect((await t.call(forge, "DELETE", `/api/inbox/asks/${theirs.id}`)).status).toBe(403);
    expect(t.app.inbox!.get(theirs.id)!.status).toBe("pending");
  },
  "GET /api/inbox/asks/:id/wait": async (t, { forge, atlas }) => {
    const theirs = await t.ask(atlas, { title: SECRET });
    const r = await t.call(forge, "GET", `/api/inbox/asks/${theirs.id}/wait?timeoutMs=1`);
    expect(r.status).toBe(403);
    expect(r.text).not.toContain(SECRET);
  },
  "GET /api/inbox/clarify-events": async (t, { forge, atlas }) => {
    await t.clarify(await t.ask(atlas, { question: SECRET }));
    const r = await t.call(forge, "GET", EVENTS);
    expect([r.status, r.json]).toEqual([200, { enabled: true, events: [], total: 0 }]);
  },
  "PATCH /api/inbox/clarify-events/:id": async (t, { forge, atlas }) => {
    const theirs = await t.clarify(await t.ask(atlas));
    expect((await t.call(forge, "PATCH", `${EVENTS}/${theirs}`, { status: "dismissed" })).status).toBe(404);
    expect(t.records()[0]!.status).toBe("open");
  },
};

/** Shared by design: the owner's lexicon and the state of its sync. Adding to this list is a decision. */
const SHARED = ["GET /api/inbox/lexicon", "GET /api/inbox/lexicon/sync-status", "PATCH /api/inbox/lexicon", "POST /api/inbox/lexicon"];

const lines = (reach: string) =>
  INBOX_ROUTE_ACCESS.flatMap((r) => Object.entries(r.methods).filter(([, v]) => v === reach).map(([method]) => `${method} ${r.path}`)).sort();

describe("the inbox access table", () => {
  test("says for every route and method whether it is the caller's own data or shared", () => {
    for (const route of INBOX_ROUTE_ACCESS) {
      expect([route.path, route.scopes.length > 0]).toEqual([route.path, true]);
      expect([route.path, Object.keys(route.methods).length > 0]).toEqual([route.path, true]);
      for (const reach of Object.values(route.methods)) expect([route.path, ["own", "shared"].includes(reach)]).toEqual([route.path, true]);
    }
    expect(lines("own")).toEqual(Object.keys(OWN_CHECKS).sort());
    expect(lines("shared")).toEqual(SHARED);
  });

  test("covers every route the server handles", () => {
    const source = readFileSync(resolve(import.meta.dir, "../../src/server/index.ts"), "utf8");
    const handler = source.slice(source.indexOf("async function inboxRoute("), source.indexOf("async function route("));
    expect(handler.length).toBeGreaterThan(1000);
    // String paths, prefixes and regular expressions alike; `([^/]+)` is one id.
    const found = [...handler.matchAll(/\/api\/inbox\/[^"'`$\s]*/g)]
      .map((m) => m[0])
      .concat([...handler.matchAll(/\/\^((?:\\\/[^\s,;]+)+?)\$\//g)].flatMap((m) => {
        const path = m[1]!.replace(/\\\//g, "/").replaceAll("([^/]+)", ":id");
        const optional = /^(.*)\((\/[a-z-]+)\)\?$/.exec(path);
        return optional ? [optional[1]!, optional[1]! + optional[2]!] : [path];
      }))
      .map((p) => (p.endsWith("/") ? `${p}:id` : p))
      .filter((p) => !p.includes("*") && !p.endsWith(".") && !p.endsWith(")"));
    const known = INBOX_ROUTE_ACCESS.map((r) => r.path as string);
    expect(known.filter((p) => !found.includes(p))).toEqual([]);
    expect([...new Set(found)].filter((p) => !known.includes(p))).toEqual([]);
  });

  test("a route or method missing from the table is closed", async () => {
    const t = setup();
    const forge = t.issue("Forge");
    for (const path of ["/api/inbox/later", "/api/inbox/asks/a/b/c", "/api/inbox/clarify-events/", `${EVENTS}/a/b`]) {
      expect([path, inboxRouteAccess(path)]).toEqual([path, null]);
      expect([path, (await t.call(forge, "GET", path)).status]).toEqual([path, 404]);
    }
    const r = await t.call(forge, "POST", EVENTS, {});
    expect([r.status, r.headers.get("allow")]).toEqual([405, "GET"]);
    expect((await t.call(forge, "PUT", "/api/inbox/asks", {})).status).toBe(405);
  });

  for (const [line, check] of Object.entries(OWN_CHECKS)) {
    test(`own data only: ${line}`, async () => {
      const t = setup();
      await check(t, { forge: t.issue("Forge"), atlas: t.issue("Atlas") });
    });
  }
});

test("a card id: 403 for another agent's card, 404 for one that does not exist, on read, wait and withdraw", async () => {
  const t = setup();
  const forge = t.issue("Forge");
  const theirs = await t.ask(t.issue("Atlas"));
  for (const [method, suffix] of [["GET", ""], ["GET", "/wait?timeoutMs=1"], ["DELETE", ""]] as const) {
    const foreign = await t.call(forge, method, `/api/inbox/asks/${theirs.id}${suffix}`);
    expect([method, suffix, foreign.status, foreign.json.code]).toEqual([method, suffix, 403, "agent_mismatch"]);
    const unknown = await t.call(forge, method, `/api/inbox/asks/no-such-card${suffix}`);
    expect([method, suffix, unknown.status, unknown.json.code]).toEqual([method, suffix, 404, "not_found"]);
  }
});

describe("clarify records with a per-agent token", () => {
  test("a secondary reason matches only the caller's records before counting and limiting", async () => {
    const t = setup();
    const [forge, atlas] = [t.issue("Forge"), t.issue("Atlas")];
    for (const token of [forge, atlas]) {
      const a = await t.ask(token);
      const r = await t.call(null, "POST", "/api/clarify", {
        cardId: a.cardId, botName: a.agent, itemNumber: a.itemNumber, mode: "live", confirmLive: true,
        reason: "visual", reasons: ["visual", "dense"], visualStyle: "video", unknownTerms: [],
      });
      expect(r.status).toBe(200);
    }
    const r = await t.call(forge, "GET", `${EVENTS}?status=open&reason=dense&limit=1`);
    expect([r.status, r.json.total, r.json.events]).toEqual([200, 1, [t.records()[0]]]);
    expect(r.text).not.toContain("Atlas");
  });

  test("list, filters, count and limit see only the caller's own records", async () => {
    const t = setup();
    const [forge, atlas] = [t.issue("Forge"), t.issue("Atlas")];
    const mine = [await t.clarify(await t.ask(forge)), await t.clarify(await t.ask(forge))];
    for (let i = 0; i < 3; i++) await t.clarify(await t.ask(atlas, { question: `${SECRET} ${i}` }), SECRET);

    for (const query of ["", "?limit=200", "?status=open", "?reason=context", "?status=open&reason=context&limit=50", "?agent=Atlas", "?source=Atlas"]) {
      const r = await t.call(forge, "GET", EVENTS + query);
      expect([query, r.status, r.json.total, r.json.events.map((e: Json) => e.id)]).toEqual([query, 200, 2, mine.toReversed()]);
      expect(r.text).not.toContain("Atlas");
    }
    // The newest records are all Atlas's: the limit must not hide Forge's or hint at the others.
    const one = await t.call(forge, "GET", `${EVENTS}?limit=1`);
    expect([one.json.total, one.json.events.map((e: Json) => e.id)]).toEqual([2, [mine[1]]]);
    expect((await t.call(atlas, "GET", EVENTS)).json.total).toBe(3);
  });

  test("another agent's record id answers exactly like an id that does not exist, and nothing changes", async () => {
    const t = setup();
    const [forge, atlas] = [t.issue("Forge"), t.issue("Atlas")];
    const mine = await t.clarify(await t.ask(forge));
    const theirs = await t.clarify(await t.ask(atlas, { question: SECRET }), SECRET);
    const before = readFileSync(t.capturePath, "utf8");
    const unknown = theirs.replace(/[a-f0-9]{8}$/, (hex) => (hex === "00000000" ? "00000001" : "00000000"));

    for (const body of [{ status: "dismissed" }, { status: "open" }, { status: "promoted", promotedRecordPath: "records/x.md" }, { status: "bad" }, { status: "promoted", promotedRecordPath: "../x" }]) {
      const [a, b] = [await t.call(forge, "PATCH", `${EVENTS}/${theirs}`, body), await t.call(forge, "PATCH", `${EVENTS}/${unknown}`, body)];
      expect([a.status, a.text]).toEqual([b.status, b.text]);
      expect([400, 404]).toContain(a.status);
    }
    for (const method of ["GET", "DELETE", "PUT"]) {
      const [a, b] = [await t.call(forge, method, `${EVENTS}/${theirs}`), await t.call(forge, method, `${EVENTS}/${unknown}`)];
      expect([a.status, a.text]).toEqual([b.status, b.text]);
    }
    expect(readFileSync(t.capturePath, "utf8")).toBe(before);

    const ok = await t.call(forge, "PATCH", `${EVENTS}/${mine}`, { status: "promoted", promotedRecordPath: "records/x.md" });
    expect([ok.status, ok.json.event.id, ok.json.event.status]).toEqual([200, mine, "promoted"]);
    expect(t.records().map((e) => e.status)).toEqual(["promoted", "open"]);
  });

  test("the shared key still reads and changes every record", async () => {
    const t = setup();
    const ids = [await t.clarify(await t.ask(t.issue("Forge"))), await t.clarify(await t.ask(t.issue("Atlas")))];
    const all = await t.call(LEGACY, "GET", EVENTS);
    expect([all.json.total, all.json.events.map((e: Json) => e.id)]).toEqual([2, ids.toReversed()]);
    for (const id of ids) expect((await t.call(LEGACY, "PATCH", `${EVENTS}/${id}`, { status: "dismissed" })).status).toBe(200);
    expect((await t.call(LEGACY, "GET", `${EVENTS}?status=dismissed`)).json.total).toBe(2);
  });

  test("the owner of a record follows the agent identity, not the spelling or a look-alike", async () => {
    const t = setup();
    const kimi = t.issue("Kimi");
    const own = await t.clarify(await t.ask(LEGACY, { agent: "\uFF2B\uFF29\uFF2D\uFF29" }));
    for (const agent of ["Kimi2", "Kim", "\u041Aimi" /* Cyrillic Ka */]) await t.clarify(await t.ask(LEGACY, { agent }));
    expect((await t.call(kimi, "GET", EVENTS)).json.events.map((e: Json) => e.id)).toEqual([own]);

    // Records that name no agent (the card was already gone) or a different kind of source belong to nobody.
    const [base] = t.records();
    const sources = ["Kimi", "Kimi#", "#1", "inbox:Kimi#1", "Kimi#1#x", "[REDACTED]#1", "Kimi #7"];
    writeFileSync(t.capturePath, sources.map((source, i) => JSON.stringify({ ...base, id: `clr_1_0000000${i}`, source })).join("\n") + "\n");
    expect((await t.call(kimi, "GET", EVENTS)).json.events.map((e: Json) => e.source)).toEqual(["Kimi #7"]);
    expect((await t.call(LEGACY, "GET", EVENTS)).json.total).toBe(sources.length);
  });

  test("the lexicon sync status is shared and names no agent", async () => {
    const t = setup();
    const [forge, atlas] = [t.issue("Forge"), t.issue("Atlas")];
    await t.clarify(await t.ask(atlas));
    const r = await t.call(forge, "GET", "/api/inbox/lexicon/sync-status");
    expect(r.status).toBe(200);
    expect(r.text).toBe((await t.call(LEGACY, "GET", "/api/inbox/lexicon/sync-status")).text);
    expect(r.text).not.toContain("Atlas");
  });
});
