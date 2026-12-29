import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ClarifyCaptureStore, loadClarifyCaptureConfig, redactSecrets, type ClarifyCaptureRecord } from "../../src/server/clarify-capture";
import { formatClarifyMessage } from "../../src/server/card-core";
import { createApp, type App, type AppOptions } from "../../src/server/index";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import type { ClarifyPayload, ClarifyReason } from "../../src/shared/types";

const envKeys = [
  "SWIPEDECK_CLARIFY_CAPTURE_ENABLED", "SWIPEDECK_CLARIFY_CAPTURE_PATH", "SWIPEDECK_LEXICON_SYNC_BIN",
  "SWIPEDECK_LEXICON_SYNC_ARGS", "SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS", "SWIPEDECK_WIKI_WAKARAN_HINT", "SWIPEDECK_WIKI_CLI_NAME",
];
let dir: string;
let path: string;
let old: NodeJS.ProcessEnv;
beforeEach(() => {
  old = { ...process.env };
  for (const key of envKeys) delete process.env[key];
  dir = mkdtempSync("/tmp/sd-clarify-");
  path = join(dir, "private", "events.jsonl");
});
afterEach(() => {
  for (const key of envKeys) {
    if (old[key] === undefined) delete process.env[key];
    else process.env[key] = old[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

const event = {
  provider: "orca", cardId: "orca:example:123", source: "example#123", reason: "context",
  unknownTerms: ["word"], note: "why?", questionExcerpt: "Decide?",
} satisfies Parameters<ClarifyCaptureStore["capture"]>[0];
const store = () => new ClarifyCaptureStore(loadClarifyCaptureConfig({ SWIPEDECK_CLARIFY_CAPTURE_PATH: path }, dir));
const rows = (): ClarifyCaptureRecord[] => readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));

test("default off, opt-in paths, and malformed path", async () => {
  const off = new ClarifyCaptureStore(loadClarifyCaptureConfig({}, dir));
  expect(await off.capture(event)).toBeNull();
  expect(off.list()).toEqual({ enabled: false, events: [], total: 0 });
  expect(readdirSync(dir)).toEqual([]);
  expect(loadClarifyCaptureConfig({ SWIPEDECK_CLARIFY_CAPTURE_PATH: "a\0b" }, dir).enabled).toBe(false);
  for (const flag of ["1", "true"]) {
    expect(loadClarifyCaptureConfig({ SWIPEDECK_CLARIFY_CAPTURE_ENABLED: flag }, dir)).toEqual({ enabled: true, path: join(dir, "clarify-events.jsonl") });
  }
});

test("private serialized JSONL survives reopening with the four reason mappings and capped fields", async () => {
  const captures = store();
  const reasons = ["consequence", "context", "visual", "term"] as const;
  await Promise.all(reasons.map((reason) => captures.capture({
    ...event, reason, cardId: "a".repeat(150), source: "b".repeat(150), note: "c".repeat(1100),
    questionExcerpt: "q".repeat(270), unknownTerms: Array(25).fill("x".repeat(50)),
  })));
  expect(await captures.capture({ ...event, reason: "term", note: "", unknownTerms: [] })).toBeNull();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
  expect(readdirSync(dirname(path))).toEqual(["events.jsonl"]);
  const records = rows();
  expect(records.map((r) => r.reason)).toEqual([...reasons]);
  expect(records.map((r) => r.suggestedWikiKind)).toEqual(["decision", "context", "failure", "context"]);
  expect(store().list().events).toEqual(records.reverse());
  expect(new Set(records.map((r) => r.id)).size).toBe(4);
  for (const r of records) {
    expect(r.id).toMatch(/^clr_\d+_[a-f0-9]{8}$/);
    expect(new Date(r.createdAt).toISOString()).toBe(r.updatedAt);
    expect([r.cardId.length, r.source.length, r.note.length, r.questionExcerpt.length, r.unknownTerms.length]).toEqual([120, 120, 1000, 240, 20]);
    expect(r.unknownTerms.every((w) => w.length === 40)).toBe(true);
  }
});

test("credentials, quoted assignments and PEM material are redacted before clipping and writing", async () => {
  const tail = "1234567890abcdefghij";
  const secrets = [
    ...["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "sk-", "AIza", "xoxb-", "xoxp-", "xoxa-", "xoxs-"].map((p) => p + tail),
    "Bearer abc.def", "eyJabc.eyJ123.foo", "password=hidden", "passwd: hidden", "secret=hidden", "api_key=hidden",
    "token=hidden", "access-token: hidden", 'apiKey="hidden value"', "-----BEGIN PRIVATE KEY-----",
    "-----BEGIN RSA PRIVATE KEY-----\nsecret material\n-----END RSA PRIVATE KEY-----",
  ];
  for (const secret of secrets) expect(redactSecrets(secret)).toBe("[REDACTED]");
  await store().capture({
    ...event, note: "line\nnext\u0007 " + secrets.slice(0, -2).join(" "), cardId: secrets[0]!,
    unknownTerms: ["token=hidden", "xoxa-" + tail], source: "password=hidden",
    questionExcerpt: "x".repeat(230) + "ghp_" + tail,
  });
  const disk = readFileSync(path, "utf8");
  expect(disk).not.toMatch(/ghp_|1234567890|hidden|abc\.def|eyJ|\\u0007/);
  expect(rows()[0]!.note).toStartWith("line next [REDACTED]");
  expect(rows()[0]!.unknownTerms).toEqual(["[REDACTED]", "[REDACTED]"]);
});

test("repeated JWT prefixes redact in under 50 ms and preserve token boundaries", () => {
  const text = "eyJ".repeat(20000);
  const start = performance.now();
  const result = redactSecrets(text);
  expect(performance.now() - start).toBeLessThan(50);
  expect(result).toBe(text);
  expect(redactSecrets("(eyJabcd.abcd.efgh)")).toBe("([REDACTED])");
});

test("capture bounds raw input before redaction and trimming", async () => {
  await store().capture({ ...event, note: " ".repeat(8192) + "outside preview" });
  expect(rows()[0]!.note).toBe("");
});

test("entry cap drops oldest resolved first then oldest open, list clamps 1..200", async () => {
  const captures = store();
  const first = await captures.capture(event);
  const seed = Array.from({ length: 500 }, (_, i) => ({
    ...first, id: "clr_" + i + "_abcdef01", status: i === 2 ? "promoted" : i === 5 ? "dismissed" : "open",
  }));
  writeFileSync(path, seed.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await captures.capture(event);
  expect(rows().slice(0, 5).map((r) => r.id)).toEqual([0, 1, 3, 4, 5].map((i) => seed[i]!.id));
  await captures.capture(event);
  await captures.capture(event);
  expect(rows().slice(0, 4).map((r) => r.id)).toEqual([1, 3, 4, 6].map((i) => seed[i]!.id));
  expect(captures.list().total).toBe(500);
  expect(captures.list().events.length).toBe(50);
  expect(captures.list({ limit: 999 }).events.length).toBe(200);
  expect(captures.list({ limit: 0 }).events.length).toBe(1);
});

test("512 KiB cap counts UTF-8 and retains the newest open rows", async () => {
  const captures = store();
  const large = { ...event, note: "あ".repeat(1000), questionExcerpt: "字".repeat(240) };
  const first = await captures.capture(large);
  const seed = [];
  let bytes = 0;
  for (let i = 0; ; i++) {
    const line = JSON.stringify({ ...first, id: "clr_" + (1700000000000 + i) + "_abcdef01" }) + "\n";
    bytes += Buffer.byteLength(line);
    if (bytes > 512 * 1024) break;
    seed.push(line);
  }
  writeFileSync(path, seed.join(""));
  const newest = await captures.capture(large);
  expect(statSync(path).size).toBeLessThanOrEqual(512 * 1024);
  expect(rows().length).toBe(seed.length);
  expect(rows()[0]!.id).toBe("clr_1700000000001_abcdef01");
  expect(rows().at(-1)).toEqual(newest!);
});

test("file, dangling target and parent symlinks are refused without poisoning the queue", async () => {
  const captures = store();
  symlinkSync(dir, dirname(path));
  expect(() => captures.list()).toThrow(/symlink/);
  await expect(captures.capture(event)).rejects.toThrow(/symlink/);
  rmSync(dirname(path));
  await captures.capture(event);
  rmSync(path);
  const target = join(dir, "target");
  symlinkSync(target, path);
  await expect(captures.capture(event)).rejects.toThrow(/symlink/);
  writeFileSync(target, "untouched");
  expect(() => captures.list()).toThrow(/symlink/);
  await expect(captures.capture(event)).rejects.toThrow(/symlink/);
  expect(readFileSync(target, "utf8")).toBe("untouched");
});

const origin = "http://127.0.0.1:4177";
const token = "t".repeat(44);
const endpoint = "/api/inbox/clarify-events";
function makeApp(opts: AppOptions = {}) {
  return createApp({ providers: "inbox", inboxToken: token, inboxStorePath: null, lexiconPath: join(dir, "words.md"), ...opts });
}

function request(app: App, url: string, method = "GET", body?: unknown, auth = true) {
  const headers = new Headers({ host: "127.0.0.1:4177", "content-type": "application/json", origin, "x-swipedeck-token": app.token });
  if (auth && url !== "/api/clarify") headers.set("authorization", "Bearer " + token);
  return app.fetch(new Request(origin + url, { method, headers, body: JSON.stringify(body) }));
}

async function clarify(app: App, reason: ClarifyReason, note = "", unknownTerms: string[] = [], extra: Partial<ClarifyPayload> = {}) {
  const { ask } = app.inbox!.create({ agent: "Example", title: "Choice", question: "Try token=hidden today?", options: [{ label: "yes" }, { label: "no" }] });
  const payload = { cardId: ask.cardId, botName: ask.agent, itemNumber: ask.itemNumber, requestId: ask.id, mode: "live", confirmLive: true, reason, note, unknownTerms, ...extra };
  const response = await request(app, "/api/clarify", "POST", payload);
  expect(response.status).toBe(200);
  return { ask, payload };
}

test("capture disabled over HTTP, sync disabled status and no hint on either channel", async () => {
  const app = makeApp();
  const { ask } = await clarify(app, "visual");
  expect(await (await request(app, endpoint)).json()).toEqual({ enabled: false, events: [], total: 0 });
  expect((await request(app, endpoint + "/none", "PATCH", { status: "open" })).status).toBe(404);
  expect(await (await request(app, "/api/inbox/lexicon/sync-status")).json()).toMatchObject({ enabled: false });
  expect(await getAnswer(app, ask.id)).not.toContain("wakaran record");
  expect(formatClarifyMessage(buildSandboxDeck()[0]!, event).body).not.toContain("wakaran record");
  expect(readdirSync(dir)).toEqual([]);
});

test("live inbox records only successful unique clarifications, filters and validates authenticated changes", async () => {
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = path;
  const app = makeApp();
  const { payload } = await clarify(app, "term", "token=hidden", ["OIDC"]);
  expect((await request(app, "/api/clarify", "POST", payload)).status).toBe(200);
  await clarify(app, "term", "", ["SAML"]);
  await clarify(app, "context");
  await clarify(app, "consequence");
  await clarify(app, "visual");
  expect(rows().length).toBe(5);
  expect(readFileSync(path, "utf8")).not.toContain("hidden");
  const id = rows()[0]!.id;
  const target = endpoint + "/" + id;
  expect((await request(app, endpoint, "GET", undefined, false)).status).toBe(401);
  expect((await request(app, target, "PATCH", { status: "dismissed" }, false)).status).toBe(401);
  expect((await request(app, endpoint + "?reason=bad")).status).toBe(400);
  expect((await request(app, endpoint + "?status=bad")).status).toBe(400);
  expect(await (await request(app, endpoint + "?status=open&reason=term&limit=1")).json()).toEqual({ enabled: true, total: 2, events: [rows()[1]] });
  expect(rows()[0]).toMatchObject({ provider: "inbox", source: "Example#" + payload.itemNumber, cardId: payload.cardId, note: "[REDACTED]" });
  expect((await request(app, endpoint + "/missing", "PATCH", { status: "open" })).status).toBe(404);
  expect((await request(app, target, "PATCH", { status: "bad" })).status).toBe(400);
  for (const value of [
    "", "/absolute", "../bad", "records/../bad", "records/..\\bad", "records/%2e%2e/bad", "a\0b", "a".repeat(241), null, 2,
    "records/2026/foo\u202Ebar.md", "records/$(id).md", "records/a;b.md", "records//foo", "records/./foo",
    "records/a b", "records/a|b", "records/`id`", "records/\u2028", "records/\u2029", "records/a\nb",
  ]) {
    expect((await request(app, target, "PATCH", { status: "promoted", promotedRecordPath: value })).status).toBe(400);
  }
  const promotion = { status: "promoted", promotedRecordPath: "records/2026/learning.md" };
  const response = await request(app, target, "PATCH", promotion);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, event: { id, ...promotion } });
  expect(await (await request(app, endpoint + "?status=promoted")).json()).toEqual({ enabled: true, events: [rows()[0]], total: 1 });
  for (const status of ["dismissed", "open"] as const) {
    expect((await request(app, target, "PATCH", { status })).status).toBe(200);
    expect(rows()[0]!.status).toBe(status);
    expect(rows()[0]!.promotedRecordPath).toBeUndefined();
  }
});

test("corrupt JSONL rows are skipped on GET and removed on the next successful capture", async () => {
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = path;
  const logs: string[] = [];
  const app = makeApp({ log: (msg) => logs.push(msg) });
  await clarify(app, "visual");
  await clarify(app, "context");
  const [first, second] = rows();
  for (const bad of ['{"note":"private text"', JSON.stringify({ ...first, unknownTerms: "private text" })]) {
    writeFileSync(path, [JSON.stringify(first), bad, JSON.stringify(second)].join("\n") + "\n");
    const response = await request(app, endpoint);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true, total: 2, events: [second, first] });
    await clarify(app, "consequence");
    expect(rows()).toEqual([first, second, expect.objectContaining({ reason: "consequence" })]);
  }
  expect(logs.filter((msg) => msg.includes("skipped 1 invalid event"))).toHaveLength(4);
  expect(logs.join(" ")).not.toContain("private text");
});

test("failed capture never fails a sent clarification or logs its note", async () => {
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = path;
  symlinkSync(dir, dirname(path));
  const logs: string[] = [];
  const app = makeApp({ log: (msg) => logs.push(msg) });
  expect((await request(app, endpoint)).status).toBe(500);
  const { ask } = await clarify(app, "visual", "password=hidden");
  expect(app.inbox!.get(ask.id)!.status).toBe("clarify");
  expect(logs.join(" ")).toContain("could not save capture");
  expect(logs.join(" ")).not.toContain("hidden");
});

test("sandbox uses memory only even with both integrations enabled", async () => {
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = path;
  process.env.SWIPEDECK_LEXICON_SYNC_BIN = process.execPath;
  process.env.SWIPEDECK_LEXICON_SYNC_ARGS = JSON.stringify(["-e", "process.exit(1)"]);
  const app = makeApp({ demoMode: true });
  const card = buildSandboxDeck()[0]!;
  const response = await request(app, "/api/clarify", "POST", {
    cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true, reason: "term", unknownTerms: ["OIDC"],
  });
  expect(response.status).toBe(200);
  expect(app.sandboxLexicon.entries()[0]!.word).toBe("OIDC");
  await app.lexiconSync.flush();
  expect(app.lexiconSync.getStatus()).toMatchObject({ enabled: false, runCount: 0 });
  expect(existsSync(path)).toBe(false);
  expect(readdirSync(dir)).toEqual([]);
});

async function getAnswer(app: App, askId: string) {
  const response = await request(app, "/mcp", "POST", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_answer", arguments: { askId } },
  });
  const data = (await response.json()) as { result: { content: [{ text: string }] } };
  return data.result.content[0].text;
}

test("events with and without `reasons` are read together, and ?reason= matches either field", async () => {
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = path;
  const app = makeApp();
  await clarify(app, "context");
  const { reasons: _reasons, ...before } = rows()[0]!;
  await clarify(app, "context", "", [], { reasons: ["visual", "dense"], visualStyle: "video" });
  await clarify(app, "context", "", [], { reasons: ["dense"] });
  const [, shown, dense] = rows();
  expect(shown).toMatchObject({ reason: "visual", reasons: ["visual", "dense"], visualStyle: "video", suggestedWikiKind: "failure" });
  expect(dense).toMatchObject({ reason: "context", reasons: ["dense"], suggestedWikiKind: "context" });
  expect(dense).not.toHaveProperty("visualStyle");
  const bad = [{ ...dense, reasons: ["nope"] }, { ...dense, reasons: [] }, { ...dense, visualStyle: "hologram" }];
  writeFileSync(path, [before, shown, dense, ...bad].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const list = async (reason: string) => ((await (await request(app, `${endpoint}?reason=${reason}`)).json()) as { events: unknown[] }).events;
  expect(await list("dense")).toEqual([dense, shown]);
  expect(await list("context")).toEqual([dense, before]);
  expect(await list("remix")).toEqual([]);
});

test("Orca and MCP share opt-in gate, validated CLI and term-note rule", async () => {
  process.env.SWIPEDECK_WIKI_WAKARAN_HINT = "1";
  process.env.SWIPEDECK_WIKI_CLI_NAME = "unsafe; run";
  const app = makeApp();
  const card = buildSandboxDeck()[0]!;
  for (const [reason, kind] of [["context", "context"], ["visual", "failure"], ["consequence", "decision"], ["term", "context"]] as const) {
    const r = { reason, note: "why?", unknownTerms: ["OIDC"] };
    const body = formatClarifyMessage(card, r).body;
    expect(body.trim().split("\n").at(-1)).toStartWith("swipedeck: ");
    const { ask } = await clarify(app, reason, r.note, r.unknownTerms);
    for (const message of [body, await getAnswer(app, ask.id)]) {
      expect(message).toContain("llm-wiki wakaran record --reason " + reason + " --kind " + kind + " --terms 'OIDC'");
      expect(message).toContain("context/failure/decision/measurement");
      expect(message).toContain("verbatim quote and zero secrets");
    }
  }
  process.env.SWIPEDECK_WIKI_CLI_NAME = "wiki-local";
  expect(formatClarifyMessage(card, event).body).toContain("wiki-local wakaran record");
  const { ask } = await clarify(app, "term", "", ["OIDC"]);
  expect(await getAnswer(app, ask.id)).not.toContain("wakaran record");
  expect(formatClarifyMessage(card, { reason: "term", note: "", unknownTerms: ["OIDC"] }).body).not.toContain("wakaran record");
});

test("Orca capture follows successful delivery only, before a failed lexicon write", async () => {
  process.env.SWIPEDECK_CLARIFY_CAPTURE_PATH = path;
  process.env.SWIPEDECK_WIKI_WAKARAN_HINT = "true";
  const item = {
    number: 7, owner: { name: "Example" }, title: "Deploy", status: "needs_you",
    question: { eventId: "e7", text: "Deploy?", gist: "Deploy?", decisions: [{ question: "Deploy?", replies: [{ label: "Yes" }, { label: "No" }] }] },
  };
  let message = "";
  const app = makeApp({
    providers: "all",
    runner: async (args) => {
      const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
      if (args[1] === "list") return ok({ bots: [{ id: "1", name: "Example", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") return ok({ items: [item], counts: { needs_you: 1 } });
      if (args[2] === "show") return ok({ item, events: [] });
      if (args[0] === "orchestration" && args[1] === "send") {
        message = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
        return ok({});
      }
      throw new Error("unexpected command");
    },
  });
  await app.adapter.fetchQueue();
  const payload = { mode: "live", cardId: "orca:Example:7", botName: "Example", itemNumber: 7, reason: "visual", unknownTerms: ["preview"] };
  expect((await request(app, "/api/clarify", "POST", payload)).status).toBe(400);
  expect(existsSync(path)).toBe(false);
  symlinkSync(join(dir, "missing"), app.lexicon!.path!);
  const response = await request(app, "/api/clarify", "POST", { ...payload, confirmLive: true });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ sent: true, lexiconError: "lexicon is a symlink" });
  expect(message).toContain("wakaran record --reason visual --kind failure");
  expect(rows()[0]).toMatchObject({ provider: "orca", source: "Example#7", suggestedWikiKind: "failure" });
});

test("inbox bot terms and MCP fill schedule real writes only and recover after conflict", async () => {
  process.env.SWIPEDECK_LEXICON_SYNC_BIN = process.execPath;
  process.env.SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS = "0";
  process.env.SWIPEDECK_LEXICON_SYNC_ARGS = JSON.stringify(["-e", "process.exit(process.env.SWIPEDECK_SYNC_REASON === 'addUnknown' ? 2 : 0)"]);
  const app = makeApp();
  const sync = app.lexiconSync;
  try {
    await app.lexicon!.addUnknown(["one", "two"], "test");
    await sync.flush();
    expect(sync.getStatus()).toMatchObject({ status: "conflict", conflictCount: 1 });
    const created = await request(app, "/api/inbox/asks", "POST", {
      title: "Choice", question: "Use one?", options: [{ label: "yes" }, { label: "no" }], terms: [{ word: "one", note: "first" }],
    });
    expect(created.status).toBe(201);
    await sync.flush();
    expect(sync.getStatus()).toMatchObject({ status: "ok", lastError: null, lastReason: "backfillNotes", runCount: 2 });
    for (const note of ["second", "ignored"]) {
      const result = await request(app, "/mcp", "POST", {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fill_lexicon_note", arguments: { word: "two", note } },
      });
      expect(result.status).toBe(200);
      await sync.flush();
      expect(sync.getStatus().runCount).toBe(3);
    }
    expect(app.lexicon!.entries().map((e) => e.note)).toEqual(["first", "second"]);
  } finally {
    sync.dispose();
  }
});
