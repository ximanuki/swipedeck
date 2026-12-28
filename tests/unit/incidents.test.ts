// Incident-report taps: the 15-key line, the append, the path guard, the switch, and that nobody is woken.
// Every file is in a temp directory of its own; the owner's real file is never named here.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIncident, IncidentPool, jstTimestamp } from "../../src/server/incidents";
import { createApp } from "../../src/server/index";
import type { RawEvent, Runner } from "../../src/server/orca-adapter";
import { buildMediaPolicy } from "../../src/server/security";

const KEYS = ["id", "ts", "bot", "item", "quote", "artifact", "trace_ref", "recovery", "cause_type", "cluster_hint", "stage", "severity", "severity_confirmed", "negative_flips", "wiki_record"];
const TOKEN = "incident-test-inbox-token-0123456789";
const HOST = "127.0.0.1:4177";

const tmp: string[] = [];
function tempDir(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "swipeduck-incidents-")));
  tmp.push(d);
  return d;
}
afterEach(() => {
  delete process.env.SWIPEDECK_INCIDENTS_PATH;
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true });
});
const lines = (path: string) => readFileSync(path, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as Record<string, unknown>);

type Options = Parameters<typeof createApp>[0];
function inboxApp(over: Options = {}) {
  return createApp({
    token: "ui-token", inboxToken: TOKEN, inboxStorePath: null, providers: "inbox", liveEnabled: true, demoMode: false, lexiconPath: null,
    runner: async () => { throw new Error("the Orca CLI must not run in this test"); }, ...over,
  });
}
type App = ReturnType<typeof createApp>;
const call = (a: App, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => a.fetch(new Request(`http://${HOST}${path}`, {
  method,
  headers: {
    host: HOST,
    ...(path.startsWith("/api/inbox") ? { authorization: `Bearer ${TOKEN}` } : { "x-swipedeck-token": a.token, origin: `http://${HOST}` }),
    ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers,
  },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
}));
async function ask(a: App, over: Record<string, unknown> = {}) {
  const res = await call(a, "POST", "/api/inbox/asks", { agent: "DemoBot", title: "一覧の更新", question: "進めてよいですか?", options: [{ label: "はい" }, { label: "いいえ" }], ...over });
  const { ask: made } = (await res.json()) as { ask: { id: string; cardId: string; itemNumber: number } };
  return { ...made, target: { cardId: made.cardId, botName: "DemoBot", itemNumber: made.itemNumber } };
}
const code = async (r: Response) => ((await r.json()) as { code: string }).code;

describe("the line", () => {
  const orca = { id: "orca:DemoBot:7", botName: "DemoBot", itemNumber: 7, eventId: "evt_1" };
  const at = Date.UTC(2026, 11, 27, 21, 15, 22, 987);
  const build = (over: Partial<Parameters<typeof buildIncident>[0]> = {}) => buildIncident({ card: orca, artifacts: [], ...over }, at);

  test("has exactly the 15 keys", () => expect(Object.keys(build())).toEqual(KEYS));
  test("time is written in +09:00", () => expect(jstTimestamp(at)).toBe("2026-12-28T06:15:22+09:00"));
  test("id carries the Japanese date and the ask", () => expect(build().id).toMatch(/^swipeduck-20261228-evt_1-[0-9a-f]{8}$/));
  test("ids of the same ask at the same moment differ", () => expect(build().id).not.toBe(build().id));
  test("an Orca item is a number", () => expect(build().item).toBe(7));
  test("an inbox card is not an Orca item", () => expect(build({ card: { ...orca, id: "inbox:abc" } }).item).toBeNull());
  test("a missing bot name is null", () => expect(build({ card: { ...orca, botName: "" } }).bot).toBeNull());
  test("the note is kept word for word", () => expect(build({ note: "  なんか\n\"変\"　 " }).quote).toBe("  なんか\n\"変\"　 "));
  test("no note is null", () => expect(build().quote).toBeNull());
  test("a blank note is null", () => expect(build({ note: " \n　" }).quote).toBeNull());
  test("no attachment is null", () => expect(build().artifact).toBeNull());
  test("no ask id is null", () => expect(build({ card: { ...orca, eventId: undefined } }).trace_ref).toBeNull());
  test("what nobody has looked into stays open", () =>
    expect(build()).toMatchObject({ recovery: null, cause_type: "unknown", cluster_hint: null, stage: "L1_pool", negative_flips: null, wiki_record: null }));
});

describe("the append", () => {
  const input = { card: { id: "orca:DemoBot:7", botName: "DemoBot", itemNumber: 7, eventId: "e1" }, artifacts: [] };

  test("makes the missing folders", () => {
    const file = join(tempDir(), "a", "b", "incidents.jsonl");
    new IncidentPool(file).record(input);
    expect(lines(file)).toHaveLength(1);
  });
  test("a new file is private to its owner", () => {
    const file = join(tempDir(), "incidents.jsonl");
    new IncidentPool(file).record(input);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
  test("keeps what is already there", () => {
    const file = join(tempDir(), "incidents.jsonl");
    writeFileSync(file, '{"id":"old"}\n');
    new IncidentPool(file).record(input);
    expect(lines(file).map((l) => l.id === "old")).toEqual([true, false]);
  });
  test("a last line without a newline is not run into", () => {
    const file = join(tempDir(), "incidents.jsonl");
    writeFileSync(file, '{"id":"old"}');
    new IncidentPool(file).record(input);
    expect(lines(file)).toHaveLength(2);
  });
  test("processes that write at the same time never mix their lines", async () => {
    const dir = tempDir();
    const file = join(dir, "incidents.jsonl");
    const script = `import { IncidentPool } from ${JSON.stringify(join(import.meta.dir, "../../src/server/incidents.ts"))};
      const pool = new IncidentPool(${JSON.stringify(file)});
      for (let i = 0; i < 100; i++) pool.record({ card: { id: "orca:DemoBot:7", botName: "DemoBot", itemNumber: 7, eventId: "e" + i }, note: "あ".repeat(3000), artifacts: [] });`;
    const runs = Array.from({ length: 4 }, () => Bun.spawn([process.execPath, "-e", script], { stdout: "ignore", stderr: "pipe" }));
    expect(await Promise.all(runs.map((r) => r.exited))).toEqual([0, 0, 0, 0]);
    const all = lines(file);
    expect(all).toHaveLength(400);
    expect(all.every((l) => Object.keys(l).join() === KEYS.join() && l.quote === "あ".repeat(3000))).toBe(true);
  });
});

describe("the path guard", () => {
  const input = { card: { id: "orca:DemoBot:7", botName: "DemoBot", itemNumber: 7, eventId: "e1" }, artifacts: [] };
  const refused = (path: string) => {
    const pool = new IncidentPool(path);
    expect(pool.enabled).toBe(false);
    expect(() => pool.record(input)).toThrow("not allowed");
  };
  function calibration() {
    const dir = join(tempDir(), "llm-wiki", "calibration");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  test("a file in llm-wiki/calibration is refused and not created", () => {
    const dir = calibration();
    refused(join(dir, "x.jsonl"));
    expect(readdirSync(dir)).toEqual([]);
  });
  test("a folder that does not exist yet is refused too", () => refused(join(tempDir(), "llm-wiki", "calibration", "x.jsonl")));
  test("other capital letters are refused", () => refused(join(tempDir(), "LLM-Wiki", "Calibration", "x.jsonl")));
  test("a link to the file is refused, and the file is untouched", () => {
    const real = join(calibration(), "x.jsonl");
    writeFileSync(real, "sealed\n");
    const link = join(tempDir(), "incidents.jsonl");
    symlinkSync(real, link);
    refused(link);
    expect(readFileSync(real, "utf8")).toBe("sealed\n");
  });
  test("a link to the folder is refused", () => {
    const link = join(tempDir(), "pool");
    symlinkSync(calibration(), link);
    refused(join(link, "x.jsonl"));
  });
  test("a link to a file that does not exist yet is refused", () => {
    const real = join(calibration(), "x.jsonl");
    const link = join(tempDir(), "incidents.jsonl");
    symlinkSync(real, link);
    refused(link);
    expect(existsSync(real)).toBe(false);
  });
  test("a relative path is refused", () => refused("incidents.jsonl"));
  test("a path with .. is refused", () => refused("/tmp/a/../incidents.jsonl"));
  test("an ordinary link is followed", () => {
    const real = join(tempDir(), "real.jsonl");
    writeFileSync(real, "");
    const link = join(tempDir(), "incidents.jsonl");
    symlinkSync(real, link);
    new IncidentPool(link).record(input);
    expect(lines(real)).toHaveLength(1);
  });
});

describe("the switch", () => {
  const health = async (a: App) => {
    const text = await (await call(a, "GET", "/api/health")).text();
    return { text, on: (JSON.parse(text) as { incidentsEnabled: unknown }).incidentsEnabled };
  };
  test("unset: off", async () => expect((await health(inboxApp())).on).toBe(false));
  test("empty: off", async () => { process.env.SWIPEDECK_INCIDENTS_PATH = ""; expect((await health(inboxApp())).on).toBe(false); });
  test("blank: off", async () => { process.env.SWIPEDECK_INCIDENTS_PATH = "  "; expect((await health(inboxApp())).on).toBe(false); });
  test("set: on, and the path is not shown", async () => {
    const dir = tempDir();
    process.env.SWIPEDECK_INCIDENTS_PATH = join(dir, "incidents.jsonl");
    const h = await health(inboxApp());
    expect(h.on).toBe(true);
    expect(h.text).not.toContain(dir);
  });
  test("a refused path: off", async () => expect((await health(inboxApp({ incidentsPath: "/tmp/llm-wiki/calibration/x.jsonl" }))).on).toBe(false));
  test("demo: off", async () => expect((await health(createApp({ demoMode: true, incidentsPath: join(tempDir(), "x.jsonl") }))).on).toBe(false));
  test("read-only: off", async () => expect((await health(inboxApp({ liveEnabled: false, incidentsPath: join(tempDir(), "x.jsonl") }))).on).toBe(false));
});

describe("POST /api/incidents", () => {
  const withFile = (over: Options = {}) => {
    const file = join(tempDir(), "incidents.jsonl");
    return { file, app: inboxApp({ incidentsPath: file, ...over }) };
  };

  test("one tap writes one line, without the path in the reply", async () => {
    const { file, app } = withFile();
    const card = await ask(app);
    const res = await call(app, "POST", "/api/incidents", { ...card.target, note: "なんか変" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { ok: boolean; id: string };
    expect(Object.keys(body)).toEqual(["ok", "id"]);
    expect(lines(file)).toEqual([expect.objectContaining({ id: body.id, bot: "DemoBot", item: null, quote: "なんか変", artifact: null, trace_ref: `ask:${card.id}` })]);
  });
  test("an empty tap is null", async () => {
    const { file, app } = withFile();
    await call(app, "POST", "/api/incidents", (await ask(app)).target);
    expect(lines(file)[0]!.quote).toBeNull();
  });
  test("50 taps at once are 50 whole lines", async () => {
    const { file, app } = withFile();
    const { target } = await ask(app);
    const all = await Promise.all(Array.from({ length: 50 }, (_, i) => call(app, "POST", "/api/incidents", { ...target, note: `n${i}`, severity: "critical" })));
    expect(all.every((r) => r.status === 201)).toBe(true);
    expect(new Set(lines(file).map((l) => l.quote)).size).toBe(50);
    expect(lines(file).every((l) => Object.keys(l).join() === KEYS.join() && l.severity === "critical")).toBe(true);
  });
  test("only attachments that could be served, and links, are recorded", async () => {
    const media = tempDir();
    writeFileSync(join(media, "shot.png"), "x");
    const { file, app } = withFile({ mediaPolicy: buildMediaPolicy({ roots: [media] }) });
    const card = await ask(app, { media: [{ path: join(media, "shot.png") }, { path: join(media, "gone.png") }], links: [{ url: "https://preview.example.test/" }] });
    await call(app, "POST", "/api/incidents", card.target);
    expect(lines(file)[0]!.artifact).toBe(`${join(media, "shot.png")}; https://preview.example.test/`);
  });
  test("fields a client makes up are not recorded", async () => {
    const { file, app } = withFile();
    await call(app, "POST", "/api/incidents", { ...(await ask(app)).target, item: 99, bot: "Other", cause_type: "selection_error", extra: 1 });
    expect(Object.keys(lines(file)[0]!)).toEqual(KEYS);
    expect(lines(file)[0]).toMatchObject({ bot: "DemoBot", item: null, cause_type: "unknown" });
  });
  test("unset: 404 and nothing is written", async () => {
    const app = inboxApp();
    const res = await call(app, "POST", "/api/incidents", (await ask(app)).target);
    expect([res.status, await code(res)]).toEqual([404, "incidents_disabled"]);
  });
  test("a refused path: 403 without the path", async () => {
    const app = inboxApp({ incidentsPath: "/tmp/llm-wiki/calibration/x.jsonl" });
    const res = await call(app, "POST", "/api/incidents", (await ask(app)).target);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("calibration");
  });
  test("a file that cannot be written: 500 without the path", async () => {
    const dir = tempDir();
    const app = inboxApp({ incidentsPath: dir });
    const res = await call(app, "POST", "/api/incidents", (await ask(app)).target);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain(dir);
  });
  test("a note that is not text: 400 naming note", async () => {
    const { file, app } = withFile();
    const res = await call(app, "POST", "/api/incidents", { ...(await ask(app)).target, note: 5 });
    expect([res.status, await code(res), existsSync(file)]).toEqual([400, "bad_note", false]);
  });
  test("a note that is too long: 400, never cut", async () => {
    const { file, app } = withFile();
    const res = await call(app, "POST", "/api/incidents", { ...(await ask(app)).target, note: "あ".repeat(4001) });
    expect([res.status, await code(res), existsSync(file)]).toEqual([400, "bad_note", false]);
  });
  const post = async (body: Record<string, unknown>) => {
    const { file, app } = withFile();
    const res = await call(app, "POST", "/api/incidents", { ...(await ask(app)).target, ...body });
    return { file, res };
  };
  for (const [name, body, severity, confirmed] of [
    ["left out", {}, null, false],
    ["null", { severity: null }, null, false],
    ["critical", { severity: "critical" }, "critical", true],
    ["structural", { severity: "structural" }, "structural", true],
    ["minor", { severity: "minor" }, "minor", true],
    ["null, with a client that says confirmed", { severity: null, severity_confirmed: true }, null, false],
    ["critical, with a client that says unconfirmed", { severity: "critical", severity_confirmed: false }, "critical", true],
  ] as const)
    test(`severity ${name}: ${severity} / ${confirmed}`, async () => {
      const { file, res } = await post(body);
      expect(res.status).toBe(201);
      expect(lines(file)).toHaveLength(1);
      expect(Object.keys(lines(file)[0]!)).toEqual(KEYS);
      expect([lines(file)[0]!.severity, lines(file)[0]!.severity_confirmed]).toEqual([severity, confirmed]);
    });
  for (const bad of ["", "   ", "CRITICAL", "high", 1, true, [], {}, ["critical"]])
    test(`severity ${JSON.stringify(bad)}: 400 naming severity, and nothing is written`, async () => {
      const { file, res } = await post({ severity: bad });
      const body = (await res.json()) as { code: string; error: string };
      expect([res.status, body.code, existsSync(file)]).toEqual([400, "bad_severity", false]);
      expect(body.error).toContain("severity");
    });
  test("a card that is not waiting: 409", async () => {
    const { file, app } = withFile();
    const res = await call(app, "POST", "/api/incidents", { cardId: "inbox:000000000000000000000000", botName: "DemoBot", itemNumber: 1 });
    expect([res.status, existsSync(file)]).toEqual([409, false]);
  });
  test("a question replaced meanwhile: 409", async () => {
    const { file, app } = withFile();
    const res = await call(app, "POST", "/api/incidents", { ...(await ask(app)).target, expectedAskEventId: "other" });
    expect([res.status, existsSync(file)]).toEqual([409, false]);
  });
  test("without the page's token: refused", async () => {
    const { file, app } = withFile();
    const res = await call(app, "POST", "/api/incidents", (await ask(app)).target, { "x-swipedeck-token": "wrong" });
    expect([res.status, existsSync(file)]).toEqual([403, false]);
  });
  test("GET: 405", async () => expect((await call(withFile().app, "GET", "/api/incidents")).status).toBe(405));
});

describe("the bot is left alone", () => {
  test("inbox: the card, the history and the live stream do not change", async () => {
    const pushed: unknown[] = [];
    const app = inboxApp({ incidentsPath: join(tempDir(), "x.jsonl"), notifySink: { send: (m: unknown) => void pushed.push(m) } as never });
    const card = await ask(app);
    const seen: unknown[] = [];
    app.providerRegistry.subscribe((e) => seen.push(e));
    const queue = async () => ((await (await call(app, "GET", "/api/queue?mode=live")).json()) as { cards: unknown }).cards;
    const stored = async () => (await call(app, "GET", `/api/inbox/asks/${card.id}`)).json();
    const before = [await queue(), await stored()];
    const quiet = pushed.length;
    expect((await call(app, "POST", "/api/incidents", { ...card.target, severity: "critical" })).status).toBe(201);
    await Bun.sleep(30);
    expect([await queue(), await stored()]).toEqual(before);
    expect(seen).toEqual([]);
    expect(pushed).toHaveLength(quiet);
    expect((await (await call(app, "GET", "/api/history?limit=20")).json() as { items: unknown[] }).items).toEqual([]);
  });

  test("Orca: no command runs, and the item number and ask are recorded", async () => {
    const ran: string[] = [];
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const item = { number: 7, title: "Sample item", status: "needs-you", owner: { name: "DemoBot" } };
    const events: RawEvent[] = [{ id: "evt_1", kind: "comment", at: 1, data: { ask: { context: "", questions: [{ prompt: "進めてよいですか?", options: [{ label: "はい" }, { label: "いいえ" }] }] } } }];
    const runner: Runner = async (args) => {
      ran.push(args.join(" "));
      const cmd = args.slice(0, 3).join(" ");
      if (cmd.startsWith("bot list")) return ok({ bots: [{ id: "b1", name: "DemoBot", paused: false }] });
      if (cmd === "bot item list") return ok(args.join(" ").includes("needs-you") ? { items: [item], counts: { needs_you: 1, in_progress: 0 } } : { items: [] });
      if (cmd === "bot item show") return ok({ item, events });
      return ok({ worktrees: [], items: [] });
    };
    const file = join(tempDir(), "x.jsonl");
    const app = inboxApp({ incidentsPath: file, providers: "orca", runner });
    expect((await call(app, "GET", "/api/queue?mode=live")).status).toBe(200);
    ran.length = 0;
    expect((await call(app, "POST", "/api/incidents", { cardId: "orca:DemoBot:7", botName: "DemoBot", itemNumber: 7, severity: "critical" })).status).toBe(201);
    await Bun.sleep(30);
    expect(ran).toEqual([]);
    expect(lines(file)[0]).toMatchObject({ bot: "DemoBot", item: 7, trace_ref: "ask:evt_1" });
  });
});
