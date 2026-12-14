import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, sanitizeLogValue, type App } from "../../src/server/index";
import { collectMedia, mediaKind, type Runner } from "../../src/server/orca-adapter";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ORIGIN = "http://127.0.0.1:4177";
let dir: string;
let app: App;
/** Same server with the optional offline preview (SWIPEDECK_DEMO=1). */
let demo: App;
const calls: string[][] = [];

const runner: Runner = async (args) => {
  calls.push(args);
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "BuildBot", paused: false, chats: { count: 1 } }] });
  if (args[2] === "list") return ok({ items: [{ number: 5, title: "t", question: { decisions: [] } }], counts: { needs_you: 1 } });
  if (args[2] === "show") return ok({ item: { number: 5, owner: { name: "BuildBot" }, title: "t", question: { decisions: [] } }, events: [{ data: { images: [{ path: join(dir, "clip.mp4"), name: "clip.mp4" }] } }] });
  return { code: 0, stdout: "{}", stderr: "" };
};

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-srv-")));
  writeFileSync(join(dir, "clip.mp4"), "0123456789");
  const opts = {
    publicDir: resolve(import.meta.dir, "../../public"),
    runner,
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    // Never the owner's real ~/.agents/owner-lexicon/LEXICON.md.
    lexiconPath: join(dir, "LEXICON.md"),
    // Never the owner's real ~/.orca/bots: no Orca here, so every bot gets the initial tile.
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
  };
  app = createApp(opts);
  demo = createApp({ ...opts, demoMode: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function get(path: string, headers: Record<string, string> = {}, target: App = app) {
  return target.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "127.0.0.1:4177", ...headers } }));
}
function postJson(path: string, body: unknown, headers: Record<string, string> = {}, target: App = app) {
  return target.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": target.token, ...headers },
      body: JSON.stringify(body),
    }),
  );
}

describe("server", () => {
  test("health + self-test", async () => {
    const r = await get("/api/health");
    const j = (await r.json()) as { selfTest: { checks: Record<string, boolean> } };
    expect(j.selfTest.checks.hostAllowlist).toBe(true);
    expect(j.selfTest.checks.credentialDenylist).toBe(true);
    expect(j.selfTest.checks.traversalBlocked).toBe(true);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });
  test("index injects the session token and sends a CSP", async () => {
    const r = await get("/");
    const html = await r.text();
    expect(html).toContain(`content="${app.token}"`);
    expect(r.headers.get("content-security-policy")).toContain("default-src 'self'");
  });
  test("static files are confined to public/", async () => {
    expect((await get("/styles.css")).status).toBe(200);
    expect((await get("/../package.json")).status).toBe(404);
    expect((await get("/%2e%2e/package.json")).status).toBe(404);
    expect((await get("/sw.js")).headers.get("cache-control")).toBe("no-cache");
  });
  test("the SANDBOX deck's synthetic UI specimen PNG is served as image/png", async () => {
    const r = await get("/api/sandbox-media/demo-screen-specimen");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
  });
  test("bad Host is refused everywhere", async () => {
    expect((await get("/api/queue", { host: "evil.example:4177" })).status).toBe(403);
    expect((await get("/", { host: "evil.example" })).status).toBe(403);
  });
  test("demoMode serves the sample deck as LIVE and never touches Orca", async () => {
    calls.length = 0;
    expect(demo.demoMode).toBe(true);
    const j = (await (await get("/api/queue", {}, demo)).json()) as { cards: Array<{ id: string }>; mode: string };
    expect(j.mode).toBe("live");
    expect(j.cards).toHaveLength(8);
    expect(j.cards.every((c) => c.id.startsWith("sandbox:"))).toBe(true);
    // An explicit ?mode=live still answers from the sample deck in demo mode.
    expect(((await (await get("/api/queue?mode=live", {}, demo)).json()) as { cards: unknown[] }).cards).toHaveLength(8);
    expect(((await (await get("/api/bots", {}, demo)).json()) as { mode: string }).mode).toBe("live");
    const lx = (await (await get("/api/lexicon", {}, demo)).json()) as { mode: string; persistent: boolean };
    expect([lx.mode, lx.persistent]).toEqual(["live", false]);
    const d = await postJson("/api/decide", { cardId: "sandbox:1", botName: "BuildBot", itemNumber: 101, direction: "right", mode: "live", confirmLive: true }, {}, demo);
    const dj = (await d.json()) as { sandbox: boolean; sent: boolean };
    expect([dj.sandbox, dj.sent]).toEqual([true, false]);
    expect(demo.sandboxLog.at(-1)!.cardId).toBe("sandbox:1");
    expect(calls).toHaveLength(0);
    expect(((await (await get("/api/health", {}, demo)).json()) as { demoMode: boolean }).demoMode).toBe(true);
  });
  test("by default the server is strictly LIVE: ?mode= may be omitted and sandbox is refused", async () => {
    expect(app.demoMode).toBe(false);
    calls.length = 0;
    const j = (await (await get("/api/queue")).json()) as { cards: Array<{ id: string }>; mode: string };
    expect(j.mode).toBe("live");
    expect(j.cards.map((c) => c.id)).toEqual(["orca:BuildBot:5"]);
    expect(calls.some((c) => c[0] === "bot" && c[1] === "list")).toBe(true);
    expect(((await (await get("/api/bots")).json()) as { mode: string; bots: Array<{ name: string }> }).bots.map((b) => b.name)).toEqual(["BuildBot"]);
    const lx = (await (await get("/api/lexicon")).json()) as { mode: string; persistent: boolean };
    expect([lx.mode, lx.persistent]).toEqual(["live", true]);
    for (const path of ["/api/queue?mode=sandbox", "/api/bots?mode=sandbox", "/api/lexicon?mode=sandbox"]) {
      const r = await get(path);
      expect(r.status, path).toBe(400);
      expect(((await r.json()) as { code: string }).code).toBe("demo_disabled");
    }
    expect((await get("/api/queue?mode=bogus")).status).toBe(400);
    calls.length = 0;
    const sb = await postJson("/api/decide", { cardId: "sandbox:1", botName: "BuildBot", itemNumber: 101, direction: "right", mode: "sandbox" });
    expect(sb.status).toBe(400);
    expect(((await sb.json()) as { code: string }).code).toBe("demo_disabled");
    // No mode at all means LIVE, which still needs confirmLive (never a silent simulation).
    const none = await postJson("/api/decide", { cardId: "orca:BuildBot:5", botName: "BuildBot", itemNumber: 5, direction: "right" });
    expect(none.status).toBe(400);
    expect(((await none.json()) as { code: string }).code).toBe("confirm_live");
    expect(calls.filter((c) => c[0] === "orchestration")).toHaveLength(0);
    expect(app.sandboxLog).toHaveLength(0);
  });
  test("mutating routes need the CSRF token, an allowed origin and JSON", async () => {
    const body = { cardId: "sandbox:1", botName: "BuildBot", itemNumber: 101, direction: "right", mode: "live", confirmLive: true };
    expect((await postJson("/api/decide", body, { "x-swipedeck-token": "nope" })).status).toBe(403);
    expect((await postJson("/api/decide", body, { origin: "https://evil.example" })).status).toBe(403);
    expect((await postJson("/api/comment", body, { "content-type": "text/plain" })).status).toBe(415);
  });
  test("live queue exposes media only via opaque ids, with Range support", async () => {
    const j = (await (await get("/api/queue?mode=live")).json()) as { cards: Array<{ media: Array<{ url: string }> }> };
    const url = j.cards[0]!.media[0]!.url;
    expect(url).toMatch(/^\/api\/media\/[0-9a-f]{32}$/);
    expect(JSON.stringify(j)).not.toContain(dir);
    const full = await get(url);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("video/mp4");
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    const part = await get(url, { range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    expect((await get(url, { range: "bytes=50-" })).status).toBe(416);
    expect((await get("/api/media/" + "a".repeat(32))).status).toBe(404);
    expect((await get("/api/media/..%2f..%2fetc%2fpasswd")).status).toBe(404);
  });
  test("mediaKind classifies audio/video/svg/image and collectMedia has no arbitrary count limit", () => {
    expect(mediaKind("audio/wav")).toBe("audio/wav".startsWith("audio/") ? "audio" : "file");
    expect(mediaKind("audio/mpeg")).toBe("audio");
    expect(mediaKind("audio/ogg")).toBe("audio");
    expect(mediaKind("video/mp4")).toBe("video");
    expect(mediaKind("image/svg+xml")).toBe("svg");
    expect(mediaKind("image/png")).toBe("image");
    expect(mediaKind("application/pdf")).toBe("pdf");
    expect(mediaKind("application/octet-stream")).toBe("file");

    const files = Array.from({ length: 12 }, (_, i) => ({
      path: `/tmp/item-${i}.${i % 3 === 0 ? "png" : i % 3 === 1 ? "mp4" : "wav"}`,
      name: `item-${i}`,
    }));
    const collected = collectMedia([{ data: { files } }], (p) => ({
      id: p.replace(/[^a-z0-9]/gi, ""),
      mime: p.endsWith(".mp4") ? "video/mp4" : p.endsWith(".wav") ? "audio/wav" : "image/png",
      size: 1024,
    }));
    expect(collected).toHaveLength(12);
    expect(collected.filter((m) => m.kind === "audio")).toHaveLength(4);
    expect(collected.filter((m) => m.kind === "video")).toHaveLength(4);
    expect(collected.filter((m) => m.kind === "image")).toHaveLength(4);
  });
  test("/api/sandbox-media/:id serves 6-item mixed sandbox card assets with 200, 206 Range and 416", async () => {
    const mediaCard = buildSandboxDeck().find((c) => c.id === "sandbox:design-103-v2")!;
    expect(mediaCard.media).toHaveLength(6);
    expect(mediaCard.media.map((m) => m.kind)).toEqual(["image", "svg", "svg", "image", "video", "audio"]);

    for (const [id, mime] of [
      ["demo-screen-specimen", "image/png"],
      ["specimen-grid", "image/svg+xml"],
      ["specimen-kerning", "image/svg+xml"],
      ["specimen-contrast", "image/png"],
      ["demo-video", "video/mp4"],
      ["demo-audio", "audio/wav"],
    ] as const) {
      const full = await get(`/api/sandbox-media/${id}`);
      expect(full.status, id).toBe(200);
      expect(full.headers.get("content-type"), id).toBe(mime);
      expect(full.headers.get("accept-ranges"), id).toBe("bytes");
      if (mime === "image/svg+xml") {
        const csp = full.headers.get("content-security-policy") ?? "";
        expect(csp, `${id} svg CSP`).toContain("default-src 'none'");
        expect(csp, `${id} svg sandbox`).toContain("sandbox");
      }
      const total = Number(full.headers.get("content-length"));
      expect(total, id).toBeGreaterThan(64);
      const buf = new Uint8Array(await full.arrayBuffer());
      expect(buf.byteLength, id).toBe(total);

      const part = await get(`/api/sandbox-media/${id}`, { range: "bytes=0-31" });
      expect(part.status, `${id} 206`).toBe(206);
      expect(part.headers.get("content-range"), `${id} content-range`).toBe(`bytes 0-31/${total}`);
      expect(Number(part.headers.get("content-length")), `${id} partial len`).toBe(32);
      expect((await part.arrayBuffer()).byteLength).toBe(32);

      const oob = await get(`/api/sandbox-media/${id}`, { range: `bytes=${total + 10}-` });
      expect(oob.status, `${id} 416`).toBe(416);
    }
    expect((await get("/api/sandbox-media/nonexistent")).status).toBe(404);
  });
  test("live decide needs confirmLive and then runs orchestration send", async () => {
    await get("/api/queue?mode=live");
    calls.length = 0;
    const base = { cardId: "orca:BuildBot:5", botName: "BuildBot", itemNumber: 5, direction: "right", mode: "live" };
    expect((await postJson("/api/decide", base)).status).toBe(400);
    expect(calls).toHaveLength(0);
    const r = await postJson("/api/decide", { ...base, confirmLive: true });
    expect(r.status).toBe(200);
    // M3: the item is re-read once right before the single send.
    expect(calls).toHaveLength(2);
    expect(calls[0]!.slice(0, 4)).toEqual(["bot", "item", "show", "5"]);
    expect(calls[1]!.slice(0, 6)).toEqual(["orchestration", "send", "--from", "swipedeck", "--to", "bot:BuildBot"]);
  });
  test("after a LIVE send the same ask is not listed again (二重表示ガード)", async () => {
    const j = (await (await get("/api/queue?mode=live")).json()) as { cards: unknown[]; awaitingBot: number };
    expect(j.cards).toHaveLength(0);
    expect(j.awaitingBot).toBe(1);
  });
  test("demo decisions follow the LIVE rules and log the message LIVE would send", async () => {
    calls.length = 0;
    const base = { cardId: "sandbox:design-103", botName: "DesignBot", itemNumber: 103, mode: "live", confirmLive: true };
    const post = (b: unknown) => postJson("/api/decide", b, {}, demo);
    const partial = await post({ ...base, direction: "right" });
    expect(partial.status).toBe(400);
    expect(((await partial.json()) as { code: string }).code).toBe("incomplete");
    const okRes = await post({ ...base, answers: [{ q: 0, dir: "right" }, { q: 1, dir: "left" }], note: "急ぎで" });
    expect(okRes.status).toBe(200);
    const last = demo.sandboxLog.at(-1)!;
    expect(last.body).toContain("ひとこと: 急ぎで");
    expect(last.body).toMatch(/"via":"sequence"/);
    const hard = { cardId: "sandbox:release-93-v2", botName: "ReleaseBot", itemNumber: 93, mode: "live", confirmLive: true, direction: "right" };
    expect(((await (await post(hard)).json()) as { code: string }).code).toBe("hold_required");
    expect((await post({ ...hard, confirmIrreversible: true })).status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});

describe("server error logging", () => {
  test("sanitizeLogValue strips line breaks / tabs and caps at 80 chars", () => {
    expect(sanitizeLogValue("orca:Bot:1\r\n[decide] spoofed\tline")).toBe("orca:Bot:1[decide] spoofedline");
    expect(sanitizeLogValue("x".repeat(200))).toHaveLength(80);
    expect(sanitizeLogValue(undefined)).toBe("");
    expect(sanitizeLogValue(42)).toBe("42");
  });
  test("decide / comment / clarify log lines carry sanitized, capped cardId, direction and reason", async () => {
    const logs: string[] = [];
    const logDir = realpathSync(mkdtempSync(join(tmpdir(), "sd-log2-")));
    const token = "s".repeat(43);
    const logApp = createApp({
      publicDir: resolve(import.meta.dir, "../../public"),
      runner,
      mediaPolicy: buildMediaPolicy({ roots: [logDir] }),
      allowedHosts: buildAllowedHosts(""),
      token,
      lexiconPath: join(logDir, "LEXICON.md"),
      botAvatars: new BotAvatars({ botsDir: join(logDir, "no-bots"), assetsDir: join(logDir, "no-assets") }),
      log: (m) => logs.push(m),
      demoMode: true,
    });
    const post = (path: string, body: unknown) =>
      logApp.fetch(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": token },
          body: JSON.stringify(body),
        }),
      );
    try {
      const evilId = `sandbox:1\n[decide] live orca:Fake:1 right sent=true\t${"y".repeat(200)}`;
      expect((await post("/api/decide", { cardId: evilId, botName: "BuildBot", itemNumber: 1, direction: "down", mode: "live", confirmLive: true })).status).toBe(200);
      expect((await post("/api/comment", { cardId: evilId, botName: "BuildBot", itemNumber: 1, text: "hi", chips: [], mode: "live", confirmLive: true })).status).toBe(200);
      expect((await post("/api/clarify", { cardId: evilId, botName: "BuildBot", itemNumber: 1, reason: "visual", unknownTerms: [], mode: "live", confirmLive: true })).status).toBe(200);
      const lines = logs.filter((l) => /^\[(decide|comment|clarify)\]/.test(l));
      expect(lines).toHaveLength(3);
      for (const l of lines) {
        expect(l).not.toMatch(/[\r\n\t]/);
        expect(l).not.toContain("y".repeat(81));
        expect(l).toStartWith(`[${l.slice(1, l.indexOf("]"))}] demo sandbox:1[decide] live`);
      }
      expect(lines[0]).toContain(" down sent=false");
      expect(lines[2]).toContain(" visual sent=false");
    } finally {
      rmSync(logDir, { recursive: true, force: true });
    }
  });
  test("DispatchError (502 orca_failed) and guard 403s are logged without the session token", async () => {
    const logDir = realpathSync(mkdtempSync(join(tmpdir(), "sd-log-")));
    const logs: string[] = [];
    const failing: Runner = async (args) => {
      if (args[0] === "orchestration") return { code: 1, stdout: "", stderr: "orca: send rejected" };
      return runner(args);
    };
    const token = "t".repeat(43);
    const logApp = createApp({
      publicDir: resolve(import.meta.dir, "../../public"),
      runner: failing,
      mediaPolicy: buildMediaPolicy({ roots: [logDir] }),
      allowedHosts: buildAllowedHosts(""),
      token,
      lexiconPath: join(logDir, "LEXICON.md"),
      botAvatars: new BotAvatars({ botsDir: join(logDir, "no-bots"), assetsDir: join(logDir, "no-assets") }),
      log: (m) => logs.push(m),
    });
    try {
      const q = (await (await logApp.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers: { host: "127.0.0.1:4177" } }))).json()) as { cards: Array<{ id: string }> };
      expect(q.cards[0]!.id).toBe("orca:BuildBot:5");
      const r = await logApp.fetch(
        new Request(`${ORIGIN}/api/comment?secret=${token}`, {
          method: "POST",
          headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": token },
          body: JSON.stringify({ cardId: "orca:BuildBot:5", botName: "BuildBot", itemNumber: 5, text: "hi", chips: [], mode: "live", confirmLive: true }),
        }),
      );
      expect(r.status).toBe(502);
      expect(((await r.json()) as { code: string }).code).toBe("orca_failed");
      const dispatchLog = logs.find((l) => l.startsWith("[dispatch]"));
      expect(dispatchLog).toBe("[dispatch] POST /api/comment -> 502 orca_failed: orca send failed: orca: send rejected");

      const g = await logApp.fetch(
        new Request(`${ORIGIN}/api/decide`, {
          method: "POST",
          headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": "wrong-" + token },
          body: "{}",
        }),
      );
      expect(g.status).toBe(403);
      expect(logs).toContain("[guard] POST /api/decide -> 403 csrf: Missing or invalid X-SwipeDeck-Token");
      expect((await logApp.fetch(new Request(`${ORIGIN}/api/queue`, { headers: { host: "evil.example" } }))).status).toBe(403);
      expect(logs).toContain("[guard] GET /api/queue -> 403 bad_host: Host is not allowed");
      for (const l of logs) expect(l).not.toContain(token);
    } finally {
      rmSync(logDir, { recursive: true, force: true });
    }
  });
});
