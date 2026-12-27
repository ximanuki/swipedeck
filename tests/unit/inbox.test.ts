import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { clarifyRow } from "../../src/shared/clarify-reasons";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App, type AppOptions } from "../../src/server/index";
import { GenericInbox, INBOX_WAIT_MAX_MS, normalizeAskInput, parseWaitTimeout, sanitizeAgentName } from "../../src/server/inbox";
import type { Runner } from "../../src/server/orca-adapter";
import { bearerToken, buildAllowedHosts, buildMediaPolicy, MediaRegistry, resolveInboxToken } from "../../src/server/security";
import type { Card, QueueResponse } from "../../src/shared/types";

const ORIGIN = "http://127.0.0.1:4177";
const TOKEN = "inbox-test-token-".padEnd(48, "k");
const SESSION = "s".repeat(43);
let dir: string;
let home: string;
let outside: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-inbox-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "sd-inbox-home-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "sd-inbox-out-")));
  writeFileSync(join(dir, "shot.png"), "PNGDATA-0123456789");
  writeFileSync(join(dir, "notes.txt"), "not media");
  mkdirSync(join(dir, ".env"));
  writeFileSync(join(dir, ".env", "secret.png"), "x");
  writeFileSync(join(outside, "other.png"), "x");
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".ssh", "id_ed25519.png"), "x");
  writeFileSync(join(home, "ok.png"), "home-png");
});
afterAll(() => {
  for (const d of [dir, home, outside]) rmSync(d, { recursive: true, force: true });
});

function makeApp(extra: Partial<AppOptions> = {}, logs: string[] = []): App {
  return createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ home, roots: [dir, home] }),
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

type Json = Record<string, any>;

function inboxReq(app: App, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}
function browserGet(app: App, path: string) {
  return app.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "127.0.0.1:4177" } }));
}
function browserPost(app: App, path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token, ...headers },
      body: JSON.stringify(body),
    }),
  );
}
async function createAsk(app: App, body: Json): Promise<Json> {
  const r = await inboxReq(app, "POST", "/api/inbox/asks", body);
  const j = (await r.json()) as Json;
  expect(r.status, JSON.stringify(j)).toBe(201);
  return j;
}
async function queue(app: App): Promise<QueueResponse> {
  const r = await browserGet(app, "/api/queue");
  expect(r.status).toBe(200);
  return (await r.json()) as QueueResponse;
}
function cardOf(q: QueueResponse, cardId: string): Card {
  const c = q.cards.find((x) => x.id === cardId);
  expect(c, cardId).toBeDefined();
  return c!;
}
const live = (card: Card) => ({ cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true });

const THREE_LAYER = {
  agent: "Claude Code",
  title: "本番 DB のマイグレーション方針",
  decide: "今夜の本番マイグレーションをどの方式で流すか",
  stopped: "リリース 2.3 の配布",
  reassurance: "ステージングでは 3 回とも成功しています",
  terms: [{ word: "ロールバック", note: "変更を取り消して元に戻すこと" }],
  context: "詳しい経緯: カラム追加とインデックス作成を含みます。",
  question: "どの方式で流しますか？",
  options: [
    { label: "段階的に流す", detail: "起きること: 3 回に分けて流す ／ 戻せる" },
    { label: "一括で流す", detail: "起きること: 一度に流す ／ 戻せない（本番データが書き換わる）" },
    { label: "延期する" },
  ],
  recommended: 0,
  session: "release-2.3 チャット",
  links: [
    { title: "PR", url: "https://example.com/pr/1" },
    { title: "bad", url: "javascript:alert(1)" },
  ],
};

describe("inbox auth boundary", () => {
  test("Bearer token is required on every /api/inbox method; Host and Origin are allowlisted", async () => {
    const logs: string[] = [];
    const app = makeApp({}, logs);
    const noAuth = await app.fetch(new Request(`${ORIGIN}/api/inbox/asks`, { headers: { host: "127.0.0.1:4177" } }));
    expect(noAuth.status).toBe(401);
    expect(((await noAuth.json()) as Json).code).toBe("unauthorized");
    for (const method of ["GET", "POST", "DELETE"]) {
      const path = method === "DELETE" ? "/api/inbox/asks/" + "a".repeat(24) : "/api/inbox/asks";
      const wrong = await inboxReq(app, method, path, method === "POST" ? { title: "x" } : undefined, { authorization: "Bearer " + "w".repeat(48) });
      expect(wrong.status, method).toBe(401);
      const missing = await inboxReq(app, method, path, method === "POST" ? { title: "x" } : undefined, { authorization: "" });
      expect(missing.status, method).toBe(401);
    }
    // The browser CSRF session token never opens the inbox.
    const csrfOnly = await inboxReq(app, "GET", "/api/inbox/asks", undefined, { authorization: "", "x-swipedeck-token": app.token });
    expect(csrfOnly.status).toBe(401);
    const badHost = await inboxReq(app, "GET", "/api/inbox/asks", undefined, { host: "evil.example:4177" });
    expect(badHost.status).toBe(403);
    expect(((await badHost.json()) as Json).code).toBe("bad_host");
    const badOrigin = await inboxReq(app, "GET", "/api/inbox/asks", undefined, { origin: "https://evil.example" });
    expect(badOrigin.status).toBe(403);
    expect(((await badOrigin.json()) as Json).code).toBe("bad_origin");
    // An allowlisted Origin with the token is fine; CLI clients send no Origin at all.
    expect((await inboxReq(app, "GET", "/api/inbox/asks", undefined, { origin: ORIGIN })).status).toBe(200);
    expect((await inboxReq(app, "GET", "/api/inbox/asks")).status).toBe(200);
    // ... and the inbox token never opens the browser routes (they still need the CSRF token).
    const decide = await app.fetch(
      new Request(`${ORIGIN}/api/decide`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ cardId: "inbox:x", direction: "right" }),
      }),
    );
    expect(decide.status).toBe(403);
    expect(((await decide.json()) as Json).code).toBe("csrf");
    expect(logs.some((l) => l.startsWith("[guard] GET /api/inbox/asks -> 401 unauthorized"))).toBe(true);
  });

  test("the inbox token never appears in index.html, /api/health, API responses or logs", async () => {
    const logs: string[] = [];
    const app = makeApp({}, logs);
    const html = await (await browserGet(app, "/")).text();
    expect(html).toContain(app.token);
    expect(html).not.toContain(TOKEN);
    const health = (await (await browserGet(app, "/api/health")).json()) as Json;
    expect(health.providers).toEqual({ orca: false, inbox: true });
    expect(health.inboxPending).toBe(0);
    expect(health.selfTest.checks.inboxAuth).toBe(true);
    expect(JSON.stringify(health)).not.toContain(TOKEN);
    const created = await createAsk(app, { title: "token leak check", agent: "Codex" });
    expect(JSON.stringify(created)).not.toContain(TOKEN);
    const unauthorized = await inboxReq(app, "GET", "/api/inbox/asks", undefined, { authorization: "Bearer nope" });
    const text = await unauthorized.text();
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("nope");
    expect(JSON.stringify(await queue(app))).not.toContain(TOKEN);
    expect(logs.length).toBeGreaterThan(0);
    for (const l of logs) expect(l).not.toContain(TOKEN);
  });

  test("bearerToken parses RFC 6750 tokens only", () => {
    expect(bearerToken("Bearer abc.DEF-_~+/=")).toBe("abc.DEF-_~+/=");
    expect(bearerToken("bearer   xyz")).toBe("xyz");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });

  test("the token file is minted once (256-bit, 0600 in a 0700 dir) and reused; env and option win", () => {
    const tdir = realpathSync(mkdtempSync(join(tmpdir(), "sd-token-")));
    try {
      const path = join(tdir, "state", "inbox-token");
      const env = {} as NodeJS.ProcessEnv;
      const first = resolveInboxToken({ path }, env);
      expect(first.created).toBe(true);
      expect(first.source).toBe("file");
      expect(first.token.length).toBeGreaterThanOrEqual(43);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(tdir, "state")).mode & 0o777).toBe(0o700);
      const again = resolveInboxToken({ path }, env);
      expect(again.token).toBe(first.token);
      expect(again.created).toBeUndefined();
      const envToken = "from-env-".padEnd(40, "e");
      expect(resolveInboxToken({ path }, { SWIPEDECK_INBOX_TOKEN: envToken } as NodeJS.ProcessEnv)).toEqual({ token: envToken, source: "env" });
      expect(resolveInboxToken({ token: "opt", path }, { SWIPEDECK_INBOX_TOKEN: envToken } as NodeJS.ProcessEnv).source).toBe("option");
      // SWIPEDECK_INBOX_TOKEN_FILE and SWIPEDECK_DATA_DIR pick the file when no path option is given.
      const viaDataDir = resolveInboxToken({}, { SWIPEDECK_DATA_DIR: join(tdir, "dd") } as NodeJS.ProcessEnv);
      expect(viaDataDir.path).toBe(join(tdir, "dd", "inbox-token"));
      expect(() => resolveInboxToken({ path: "relative/token" }, env)).toThrow("absolute");
      // createApp mints the file through the same path and keeps the token to itself.
      const app = makeApp({ inboxToken: undefined, inboxTokenPath: join(tdir, "app-token") });
      expect(existsSync(join(tdir, "app-token"))).toBe(true);
      expect(app.providers.inbox).toBe(true);
      expect(Object.values(app as unknown as Json).some((v) => v === readFileSync(join(tdir, "app-token"), "utf8").trim())).toBe(false);
    } finally {
      rmSync(tdir, { recursive: true, force: true });
    }
  });
});

describe("inbox media boundary", () => {
  test("only allowed media under the roots is attached; secrets, .env, traversal and outside paths never are", async () => {
    const app = makeApp();
    const created = await createAsk(app, {
      agent: "OpenClaw",
      title: "スクショ確認",
      media: [
        { path: join(dir, "shot.png"), name: "now.png" },
        { path: join(home, ".ssh", "id_ed25519.png") },
        { path: join(dir, ".env", "secret.png") },
        { path: `${dir}/../${dir.split("/").pop()}/shot.png` },
        { path: join(outside, "other.png") },
        { path: join(dir, "notes.txt") },
        { path: "relative.png" },
        { path: join(dir, "missing.png") },
      ],
    });
    expect(created.ask.media.map((m: Json) => m.attached)).toEqual([true, false, false, false, false, false, false, false]);
    expect(created.warnings.join(" ")).toContain("[1], [2], [3], [4], [5], [6], [7]");
    // Non-leaking: no reason per file (missing vs denied would be a file-existence oracle).
    expect(created.warnings.join(" ")).not.toMatch(/denied|missing|ssh|dotenv|traversal/);
    // Paths are never echoed back.
    expect(JSON.stringify(created)).not.toContain(dir);
    const q = await queue(app);
    const card = cardOf(q, created.cardId);
    expect(card.media).toHaveLength(1);
    expect(card.kind).toBe("review");
    expect(card.media[0]!.url).toMatch(/^\/api\/media\/[0-9a-f]{32}$/);
    expect(JSON.stringify(q)).not.toContain(dir);
    const served = await browserGet(app, card.media[0]!.url!);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(await served.text()).toBe("PNGDATA-0123456789");
    expect(app.registry.size).toBe(1);
  });
});

describe("inbox card lifecycle", () => {
  test("3-layer card: structured fields become layers, links are sanitized, session becomes the pill", async () => {
    const app = makeApp();
    const created = await createAsk(app, THREE_LAYER);
    expect(created.id).toMatch(/^[0-9a-f]{24}$/);
    expect(created.cardId).toBe(`inbox:${created.id}`);
    expect(created.itemNumber).toBe(1);
    expect(created.warnings[0]).toContain("1 link(s) dropped");
    const q = await queue(app);
    const card = cardOf(q, created.cardId);
    expect(card.botName).toBe("Claude Code");
    expect(card.source).toBe("live");
    expect(card.layers.plain).toBe(true);
    expect(card.layers.decide).toBe(THREE_LAYER.decide);
    expect(card.layers.stopped).toBe(THREE_LAYER.stopped);
    expect(card.layers.reassurance).toBe(THREE_LAYER.reassurance);
    expect(card.layers.terms.find((t) => t.word === "ロールバック")?.note).toBe("変更を取り消して元に戻すこと");
    expect(card.layers.original).toContain("決めること: ");
    expect(card.layers.original).toContain(THREE_LAYER.context);
    expect(card.kind).toBe("multi");
    expect(card.mode).toBe("dynamic");
    expect(card.choices.right!.label).toBe("段階的に流す");
    expect(card.choices.left!.label).toBe("一括で流す");
    expect(card.choices.up!.label).toBe("延期する");
    expect(card.choices.down).toBeNull();
    expect(card.risk.irreversible).toBe(true);
    expect(card.chatTitle).toBe("release-2.3 チャット");
    expect(card.chatKind).toBe("inbox");
    expect(card.links).toEqual([{ kind: "link", title: "PR", url: "https://example.com/pr/1" }]);
    expect(q.bots).toEqual([expect.objectContaining({ name: "Claude Code", needsYou: 1, led: "needs-you" })]);
    expect(q.errors).toEqual([]);
    const bots = (await (await browserGet(app, "/api/bots")).json()) as Json;
    expect(bots.bots[0].name).toBe("Claude Code");
  });

  test("decide: confirmLive is required, the answer and note reach the agent without the Orca directive", async () => {
    const app = makeApp();
    const created = await createAsk(app, { agent: "Codex", title: "命名", question: "どちらの名前に？", options: [{ label: "alpha" }, { label: "beta" }], recommended: 1 });
    const card = cardOf(await queue(app), created.cardId);
    expect(card.kind).toBe("confirm");
    expect(card.choices.right!.label).toBe("beta");
    const noConfirm = await browserPost(app, "/api/decide", { ...live(card), confirmLive: false, direction: "right" });
    expect(noConfirm.status).toBe(400);
    expect(((await noConfirm.json()) as Json).code).toBe("confirm_live");
    const wrongItem = await browserPost(app, "/api/decide", { ...live(card), itemNumber: 99, direction: "right" });
    expect(wrongItem.status).toBe(409);
    const wall = await browserPost(app, "/api/decide", { ...live(card), direction: "down" });
    expect(((await wall.json()) as Json).code).toBe("wall");
    const r = await browserPost(app, "/api/decide", { ...live(card), direction: "right", note: "急ぎで" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as Json).sent).toBe(true);
    const ask = ((await (await inboxReq(app, "GET", `/api/inbox/asks/${created.id}`)).json()) as Json).ask;
    expect(ask.status).toBe("answered");
    expect(ask.resolution.answers).toEqual([{ q: 0, prompt: "どちらの名前に？", option: 1, label: "beta", kind: "reply" }]);
    expect(ask.resolution.note).toBe("急ぎで");
    expect(ask.resolution.via).toBe("swipe-right");
    expect(ask.resolution.held).toBe(false);
    expect(ask.resolution.summary).toContain("どちらの名前に？ → beta");
    expect(ask.resolution.summary).toContain("ひとこと: 急ぎで");
    expect(ask.resolution.summary).not.toContain("orca bot item");
    expect(ask.resolution.summary).not.toContain("受信 Bot への最優先手順");
    expect((await queue(app)).cards.some((c) => c.id === created.cardId)).toBe(false);
    const again = await browserPost(app, "/api/decide", { ...live(card), direction: "right" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as Json).code).toBe("already_resolved");
  });

  test("multi-question sequence card is answered in one message", async () => {
    const app = makeApp();
    const created = await createAsk(app, {
      agent: "Hermes",
      title: "公開の段取り",
      questions: [
        { prompt: "公開日は？", options: [{ label: "今日" }, { label: "明日" }] },
        { prompt: "告知は？", options: [{ label: "する" }, { label: "しない" }, { label: "後で決める" }, { label: "社内だけ" }, { label: "保留" }], recommended: 2 },
      ],
    });
    const card = cardOf(await queue(app), created.cardId);
    expect(card.kind).toBe("sequence");
    expect(card.questions).toHaveLength(2);
    expect(card.questions[1]!.choices.right!.label).toBe("後で決める");
    expect(card.questions[1]!.more.map((m) => m.label)).toEqual(["保留"]);
    const partial = await browserPost(app, "/api/decide", { ...live(card), direction: "right" });
    expect(((await partial.json()) as Json).code).toBe("incomplete");
    const r = await browserPost(app, "/api/decide", { ...live(card), answers: [{ q: 0, dir: "left" }, { q: 1, more: 0 }] });
    expect(r.status).toBe(200);
    const ask = ((await (await inboxReq(app, "GET", `/api/inbox/asks/${created.id}`)).json()) as Json).ask;
    expect(ask.resolution.via).toBe("sequence");
    expect(ask.resolution.answers.map((a: Json) => [a.q, a.option, a.label])).toEqual([
      [0, 1, "明日"],
      [1, 4, "保留"],
    ]);
  });

  test("red irreversible choice needs the hold (confirmIrreversible: true)", async () => {
    const app = makeApp();
    const created = await createAsk(app, THREE_LAYER);
    const card = cardOf(await queue(app), created.cardId);
    const r = await browserPost(app, "/api/decide", { ...live(card), direction: "left" });
    expect(r.status).toBe(400);
    expect(((await r.json()) as Json).code).toBe("hold_required");
    expect(app.inbox!.get(created.id)!.status).toBe("pending");
    const held = await browserPost(app, "/api/decide", { ...live(card), direction: "left", confirmIrreversible: true });
    expect(held.status).toBe(200);
    const ask = app.inbox!.get(created.id)!;
    expect(ask.resolution!.held).toBe(true);
    expect(ask.resolution!.answers![0]!.label).toBe("一括で流す");
    expect(ask.resolution!.summary).toContain("押さえて確定");
  });

  test("分からん (clarify) adds unknown words to LEXICON.md with the agent as source and wakes the waiter", async () => {
    const app = makeApp();
    const created = await createAsk(app, { agent: "Claude Code", title: "認証方式", question: "OIDC にしますか？", options: [{ label: "する" }, { label: "しない" }] });
    const card = cardOf(await queue(app), created.cardId);
    const waiting = inboxReq(app, "GET", `/api/inbox/asks/${created.id}/wait?timeoutMs=5000`);
    await Bun.sleep(20);
    expect(app.inbox!.waiterCount).toBe(1);
    const r = await browserPost(app, "/api/clarify", { ...live(card), reason: "term", unknownTerms: ["OIDC"], note: "やさしく" });
    expect(r.status).toBe(200);
    const j = (await r.json()) as Json;
    expect(j.lexiconAdded).toEqual(["OIDC"]);
    const w = (await (await waiting).json()) as Json;
    expect(w.status).toBe("clarify");
    expect(w.ask.resolution.clarify).toMatchObject({ reason: "term", reasons: ["term"], lang: "ja", reasonText: "言葉が難しい", unknownTerms: ["OIDC"], note: "やさしく" });
    expect(w.ask.resolution.clarify.request).toEndWith(clarifyRow("term").ja.step);
    expect(w.ask.resolution.summary).not.toContain("orca bot item");
    expect(app.inbox!.waiterCount).toBe(0);
    const lex = readFileSync(join(dir, "LEXICON.md"), "utf8");
    expect(lex).toContain("**OIDC**");
    expect(lex).toContain(`出典 Claude Code#${created.itemNumber}`);
    // The next card from any agent glosses the word from the lexicon.
    const next = await createAsk(app, { agent: "Codex", title: "OIDC の設定", question: "OIDC を有効にしますか？", options: [{ label: "はい" }, { label: "いいえ" }] });
    const nextCard = cardOf(await queue(app), next.cardId);
    expect(nextCard.layers.terms.some((t) => t.word === "OIDC" && t.source === "lexicon")).toBe(true);
  });

  test("comment resolves the ask with the text and chips", async () => {
    const app = makeApp();
    const created = await createAsk(app, { agent: "Cursor", title: "レビュー" });
    const card = cardOf(await queue(app), created.cardId);
    expect(card.kind).toBe("open");
    expect(card.choices.right!.label).toBe("調べて進めて");
    const r = await browserPost(app, "/api/comment", { ...live(card), text: "README も直して", chips: ["急ぎ"] });
    expect(r.status).toBe(200);
    const ask = app.inbox!.get(created.id)!;
    expect(ask.status).toBe("comment");
    expect(ask.resolution!.comment).toEqual({ text: "README も直して", chips: ["急ぎ"] });
    expect(ask.resolution!.summary).toContain("オーナーが SwipeDuck で");
  });

  test("DELETE withdraws a pending card (gone from the queue); unknown ids are 404", async () => {
    const app = makeApp();
    const created = await createAsk(app, { agent: "OpenCode", title: "取り下げテスト" });
    expect((await queue(app)).cards).toHaveLength(1);
    const del = await inboxReq(app, "DELETE", `/api/inbox/asks/${created.id}`);
    expect(del.status).toBe(200);
    expect(((await del.json()) as Json).ask.status).toBe("cancelled");
    expect((await queue(app)).cards).toHaveLength(0);
    expect((await queue(app)).bots).toHaveLength(0);
    // Idempotent; a settled ask stays as it is.
    expect(((await (await inboxReq(app, "DELETE", `/api/inbox/asks/${created.id}`)).json()) as Json).ask.status).toBe("cancelled");
    expect((await inboxReq(app, "DELETE", `/api/inbox/asks/${"b".repeat(24)}`)).status).toBe(404);
    expect((await inboxReq(app, "GET", "/api/inbox/asks/not-an-id")).status).toBe(404);
    expect((await inboxReq(app, "GET", "/api/inbox/asks/..%2F..%2Fetc")).status).toBe(404);
    const list = (await (await inboxReq(app, "GET", "/api/inbox/asks?status=all")).json()) as Json;
    expect(list.asks).toHaveLength(1);
    expect(((await (await inboxReq(app, "GET", "/api/inbox/asks")).json()) as Json).asks).toHaveLength(0);
    expect((await inboxReq(app, "GET", "/api/inbox/asks?status=weird")).status).toBe(400);
  });

  test("long-poll: timeout returns pending, aborts and settles leave no waiter behind", async () => {
    const app = makeApp();
    const created = await createAsk(app, { title: "待ち" });
    const t0 = Date.now();
    const w = (await (await inboxReq(app, "GET", `/api/inbox/asks/${created.id}/wait?timeoutMs=60`)).json()) as Json;
    expect(w).toMatchObject({ ok: true, status: "pending" });
    expect(Date.now() - t0).toBeLessThan(2000);
    const ctl = new AbortController();
    const p = app.inbox!.waitForResolution(created.id, 60_000, ctl.signal);
    expect(app.inbox!.waiterCount).toBe(1);
    ctl.abort();
    expect((await p)!.status).toBe("pending");
    expect(app.inbox!.waiterCount).toBe(0);
    const p2 = app.inbox!.waitForResolution(created.id, 60_000);
    app.inbox!.cancel(created.id);
    expect((await p2)!.status).toBe("cancelled");
    expect(app.inbox!.waiterCount).toBe(0);
    // Already settled: immediate.
    expect((await app.inbox!.waitForResolution(created.id, 60_000))!.status).toBe("cancelled");
    expect(await app.inbox!.waitForResolution("c".repeat(24), 10)).toBeNull();
    expect(parseWaitTimeout(null)).toBe(60_000);
    expect(parseWaitTimeout("999999999")).toBe(INBOX_WAIT_MAX_MS);
    expect(parseWaitTimeout("-5")).toBe(0);
    expect(() => parseWaitTimeout("abc")).toThrow();
  });

  test("pending asks, media and the item-number counter survive a restart (0600 store, atomic writes)", async () => {
    const sdir = realpathSync(mkdtempSync(join(tmpdir(), "sd-store-")));
    try {
      const store = join(sdir, "state", "inbox.json");
      const a1 = makeApp({ inboxStorePath: store });
      const first = await createAsk(a1, { agent: "Claude Code", title: "残る問い", media: [{ path: join(home, "ok.png") }], question: "進めますか？", options: [{ label: "はい" }, { label: "いいえ" }] });
      const second = await createAsk(a1, { agent: "Codex", title: "答える問い" });
      const c2 = cardOf(await queue(a1), second.cardId);
      expect((await browserPost(a1, "/api/decide", { ...live(c2), direction: "right" })).status).toBe(200);
      expect(statSync(store).mode & 0o777).toBe(0o600);
      expect(statSync(join(sdir, "state")).mode & 0o777).toBe(0o700);
      // Restart: a fresh app on the same store.
      const a2 = makeApp({ inboxStorePath: store });
      const q = await queue(a2);
      expect(q.cards.map((c) => c.id)).toEqual([first.cardId]);
      const media = q.cards[0]!.media[0]!;
      expect((await browserGet(a2, media.url!)).status).toBe(200);
      expect(a2.inbox!.get(second.id)!.status).toBe("answered");
      const third = await createAsk(a2, { title: "3 番目" });
      expect(third.itemNumber).toBe(3);
      // Answering after the restart wakes nothing stale and persists again.
      const c1 = cardOf(q, first.cardId);
      expect((await browserPost(a2, "/api/decide", { ...live(c1), direction: "left" })).status).toBe(200);
      const a3 = makeApp({ inboxStorePath: store });
      expect(a3.inbox!.get(first.id)!.resolution!.answers![0]!.label).toBe("いいえ");
      expect((await createAsk(a3, { title: "4 番目" })).itemNumber).toBe(4);
      // Never reuses numbers even when the stored counter is ahead of every ask.
      const raw = JSON.parse(readFileSync(store, "utf8"));
      raw.nextItemNumber = 40;
      writeFileSync(store, JSON.stringify(raw));
      expect((await createAsk(makeApp({ inboxStorePath: store }), { title: "40 番目" })).itemNumber).toBe(40);
      // An unreadable store is moved aside, never overwritten.
      writeFileSync(store, "{not json");
      const a4 = makeApp({ inboxStorePath: store });
      expect(a4.inbox!.pendingCount).toBe(0);
      expect(readdirSync(join(sdir, "state")).some((f) => f.startsWith("inbox.json.unreadable-"))).toBe(true);
    } finally {
      rmSync(sdir, { recursive: true, force: true });
    }
  });

  test("input validation: server-minted ids only, clear field errors, sanitized agent names", async () => {
    const app = makeApp();
    const bad = async (body: unknown, re: RegExp) => {
      const r = await inboxReq(app, "POST", "/api/inbox/asks", body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(((await r.json()) as Json).error).toMatch(re);
    };
    await bad({}, /title is required/);
    await bad({ title: "x", id: "mine" }, /assigned by the server/);
    await bad({ title: "x", question: "q", questions: [] }, /not both/);
    await bad({ title: "x", questions: Array.from({ length: 9 }, () => ({ prompt: "p" })) }, /at most 8/);
    await bad({ title: "x", options: [{ label: "a" }], recommended: 3 }, /recommended/);
    await bad({ title: "x", options: [{ label: "" }] }, /label/);
    await bad({ title: "x", terms: [{ word: "a=b", note: "n" }] }, /must not contain/);
    await bad({ title: "x".repeat(201) }, /exceeds 200/);
    await bad({ title: "x", media: "nope" }, /media must be an array/);
    expect((await inboxReq(app, "POST", "/api/inbox/asks", "[]")).status).toBe(400);
    const notJson = await app.fetch(new Request(`${ORIGIN}/api/inbox/asks`, { method: "POST", headers: { host: "127.0.0.1:4177", authorization: `Bearer ${TOKEN}`, "content-type": "text/plain" }, body: "x" }));
    expect(notJson.status).toBe(415);
    expect(sanitizeAgentName("Claude Code")).toBe("Claude Code");
    expect(sanitizeAgentName("経理くん")).toBe("経理くん");
    expect(sanitizeAgentName("<script>Bot")).toBe("script Bot");
    expect(sanitizeAgentName("../../etc")).toBe("etc");
    expect(sanitizeAgentName("   ")).toBe("Agent");
    expect(sanitizeAgentName(42)).toBe("Agent");
    expect(sanitizeAgentName(undefined, "BuildBot")).toBe("BuildBot");
    // Options without a question ask the decision itself.
    const n = normalizeAskInput({ title: "T", decide: "どれにする", options: [{ label: "a" }, { label: "b" }] });
    expect(n.questions[0]!.prompt).toBe("どれにする");
    expect(n.context.startsWith("決めること: どれにする")).toBe(true);
    // A raw `決めること:` line in context never overrides the structured field.
    const app2 = makeApp();
    const c = await createAsk(app2, { title: "T", decide: "構造化の決定", context: "決めること: 本文の決定" });
    expect(cardOf(await queue(app2), c.cardId).layers.decide).toBe("構造化の決定");
  });

  test("a direct GenericInbox keeps memory-only stores off disk", () => {
    const registry = new MediaRegistry(buildMediaPolicy({ roots: [dir] }));
    const box = new GenericInbox({ storePath: null, register: (p, name) => registry.register(p, name) });
    expect(box.storePath).toBeNull();
    const { ask } = box.create({ title: "mem" });
    expect(ask.agent).toBe("Agent");
    expect(box.pendingCount).toBe(1);
  });
});

describe("providers", () => {
  test("auto without the Orca CLI serves the inbox with 200 (no 502 orca_unavailable)", async () => {
    const prev = process.env.SWIPEDECK_ORCA_BIN;
    process.env.SWIPEDECK_ORCA_BIN = join(dir, "no-such-orca-binary");
    try {
      const app = makeApp({ providers: "auto" });
      expect(app.providers).toEqual({ orca: false, inbox: true });
      const empty = await browserGet(app, "/api/queue");
      expect(empty.status).toBe(200);
      expect(((await empty.json()) as Json).cards).toEqual([]);
      expect((await browserGet(app, "/api/bots")).status).toBe(200);
      await createAsk(app, { agent: "Hermes", title: "Orca なしでも動く" });
      const q = await queue(app);
      expect(q.cards).toHaveLength(1);
      expect(q.errors).toEqual([]);
      const orcaDecide = await browserPost(app, "/api/decide", { cardId: "orca:BuildBot:5", botName: "BuildBot", itemNumber: 5, direction: "right", mode: "live", confirmLive: true });
      expect(orcaDecide.status).toBe(403);
      expect(((await orcaDecide.json()) as Json).code).toBe("orca_disabled");
      const health = (await (await browserGet(app, "/api/health")).json()) as Json;
      expect(health.providers).toEqual({ orca: false, inbox: true });
      expect(health.inboxPending).toBe(1);
    } finally {
      if (prev === undefined) delete process.env.SWIPEDECK_ORCA_BIN;
      else process.env.SWIPEDECK_ORCA_BIN = prev;
    }
  });

  test("auto with Orca merges cards and bots (same name adds up); an Orca outage keeps inbox cards", async () => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    let orcaDown = false;
    const runner: Runner = async (args) => {
      if (orcaDown) return { code: 3, stdout: "", stderr: "orca down" };
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "BuildBot", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") return ok({ items: [{ number: 5, title: "t", question: { decisions: [] } }], counts: { needs_you: 1 } });
      if (args[2] === "show") return ok({ item: { number: 5, owner: { name: "BuildBot" }, title: "t", question: { decisions: [] } }, events: [] });
      return { code: 0, stdout: "{}", stderr: "" };
    };
    const logs: string[] = [];
    const app = makeApp({ providers: "auto", runner }, logs);
    expect(app.providers).toEqual({ orca: true, inbox: true });
    // No inbox cards: an Orca failure is still a 502 (unchanged behaviour).
    orcaDown = true;
    expect((await browserGet(app, "/api/queue")).status).toBe(502);
    expect((await browserGet(app, "/api/bots")).status).toBe(502);
    orcaDown = false;
    await createAsk(app, { agent: "BuildBot", title: "同名のエージェント" });
    await createAsk(app, { agent: "Codex", title: "別のエージェント" });
    const q = await queue(app);
    expect(q.cards.map((c) => c.id.split(":")[0])).toEqual(["orca", "inbox", "inbox"]);
    expect(q.bots.map((b) => [b.name, b.needsYou])).toEqual([
      ["BuildBot", 2],
      ["Codex", 1],
    ]);
    orcaDown = true;
    const degraded = await browserGet(app, "/api/queue");
    expect(degraded.status).toBe(200);
    const dj = (await degraded.json()) as QueueResponse;
    expect(dj.cards).toHaveLength(2);
    expect(dj.errors[0]).toStartWith("orca: ");
    expect((await browserGet(app, "/api/bots")).status).toBe(200);
    expect(logs.some((l) => l.startsWith("[orca] /api/queue degraded"))).toBe(true);
  });

  test("explicit modes: orca turns the inbox off, demo mode runs neither", async () => {
    const app = makeApp({ providers: "orca", runner: async () => ({ code: 3, stdout: "", stderr: "x" }) });
    expect(app.providers).toEqual({ orca: true, inbox: false });
    expect(app.inbox).toBeNull();
    const r = await inboxReq(app, "GET", "/api/inbox/asks");
    expect(r.status).toBe(403);
    expect(((await r.json()) as Json).code).toBe("inbox_disabled");
    const demo = makeApp({ providers: "all", demoMode: true });
    expect(demo.providers).toEqual({ orca: false, inbox: false });
    expect(((await (await browserGet(demo, "/api/queue")).json()) as Json).cards).toHaveLength(8);
    const all = makeApp({ providers: "all" });
    expect(all.providers).toEqual({ orca: true, inbox: true });
  });
});
