// Smaller answers (#568): gzip and 304 for the build's text files, gzip for the list JSON, and nothing
// else touched (attachments, media, ranges, the live stream).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptsGzip, etagMatches, GZIP_JSON_PATHS } from "../../src/server/compress";
import { createApp, serveOptions } from "../../src/server/index";
import { PAGE_CSP, SECURITY_HEADERS } from "../../src/server/security";

describe("Accept-Encoding and If-None-Match", () => {
  test("gzip only for a client that asks for it", () => {
    for (const yes of ["gzip", "gzip, deflate, br, zstd", "br;q=1.0, GZIP;q=0.5", "x-gzip", "*", "deflate, *;q=0.1", "gzip;q=1.000", "gzip ; q=0.001", "identity;q=0.5, gzip"]) {
      expect([yes, acceptsGzip(yes)]).toEqual([yes, true]);
    }
    for (const no of [null, "", "identity", "br", "gzip;q=0", "gzip;q=0.000", "gzip; Q=0", "*;q=0", "gzip;q=0, *", "gzip;q=oops", "gzip;q=0.5, identity", "gzipped"]) {
      expect([no, acceptsGzip(no)]).toEqual([no, false]);
    }
  });

  test("a list of tags, weak tags and * are all understood", () => {
    const tag = 'W/"abc"';
    for (const yes of ['W/"abc"', '"abc"', '"x", W/"abc"', '"x,y" , "abc"', "*", " * "]) expect([yes, etagMatches(yes, tag)]).toEqual([yes, true]);
    for (const no of [null, "", "abc", '"ab"', '"abc,x"', 'W/"x"', '"x", *']) expect([no, etagMatches(no, tag)]).toEqual([no, false]);
  });
});

describe("served answers", () => {
  const dir = mkdtempSync(join(tmpdir(), "swipedeck-compress-"));
  const publicDir = join(dir, "public");
  const js = "console.log('版 1');\n".repeat(400);
  const wav = new Uint8Array(4096).fill(7);
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  let app: ReturnType<typeof createApp>;
  let server: ReturnType<typeof Bun.serve>;
  /** As a browser: what comes over the wire, not decoded. */
  const get = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, decompress: false, headers: { "accept-encoding": "gzip, br", ...headers } } as RequestInit);
  const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());
  const text = async (r: Response) => new TextDecoder().decode(Bun.gunzipSync(await bytes(r) as Uint8Array<ArrayBuffer>));

  beforeAll(() => {
    mkdirSync(join(publicDir, "dist"), { recursive: true });
    writeFileSync(join(publicDir, "index.html"), `<meta name="swipedeck-token" content="__SWIPEDECK_TOKEN__">${"<p>画面</p>".repeat(300)}`);
    writeFileSync(join(publicDir, "dist", "app.js"), js);
    writeFileSync(join(publicDir, "small.css"), "a{}");
    writeFileSync(join(publicDir, "sw.js"), js);
    writeFileSync(join(publicDir, "a.wav"), wav);
    writeFileSync(join(publicDir, "font.woff2"), wav);
    writeFileSync(join(publicDir, "icon.svg"), `<svg>${" ".repeat(3000)}</svg>`);
    app = createApp({
      publicDir, demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null, lexiconPath: join(dir, "LEXICON.md"),
      historyStorePath: null, inboxStorePath: null, inboxToken: "t".repeat(40), adapterOptions: { from: "test-sender" }, log: () => {},
      runner: async (args) => ok(args[1] === "list" ? { bots: Array.from({ length: 30 }, (_, i) => ({ id: `b${i}`, name: `Bot${i}` })) } : { items: [], counts: {} }),
    });
    server = Bun.serve(serveOptions(app, "127.0.0.1", 0));
  });
  afterAll(async () => {
    app.inbox?.dispose();
    app.chatUnread.dispose();
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a build file is sent compressed, then only confirmed", async () => {
    const first = await get("/dist/app.js?v=1");
    expect(first.headers.get("content-encoding")).toBe("gzip");
    expect(first.headers.get("vary")).toBe("Accept-Encoding");
    expect(first.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(first.headers.get("cache-control")).toBe("public, max-age=300");
    const etag = first.headers.get("etag")!;
    expect(await text(first)).toBe(js);
    for (const tag of [etag, `"other", ${etag}`, etag.replace("W/", ""), "*"]) {
      const again = await get("/dist/app.js?v=1", { "if-none-match": tag });
      expect([tag, again.status, (await bytes(again)).length]).toEqual([tag, 304, 0]);
      expect(again.headers.get("etag")).toBe(etag);
      expect(again.headers.get("vary")).toBe("Accept-Encoding");
      expect(again.headers.get("cache-control")).toBe("public, max-age=300");
      expect(again.headers.get("content-encoding")).toBeNull();
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(again.headers.get(k)).toBe(v);
    }
    expect((await get("/dist/app.js", { "if-none-match": '"other"' })).status).toBe(200);
    // The service worker's own headers stay on both answers.
    const sw = await get("/sw.js");
    for (const r of [sw, await get("/sw.js", { "if-none-match": sw.headers.get("etag")! })]) {
      expect(r.headers.get("cache-control")).toBe("no-cache");
      expect(r.headers.get("service-worker-allowed")).toBe("/");
    }
  });

  test("a client that cannot read gzip gets the file as it is", async () => {
    for (const enc of ["identity", "gzip;q=0", "br"]) {
      const r = await get("/dist/app.js", { "accept-encoding": enc });
      expect([enc, r.headers.get("content-encoding"), r.headers.get("vary")]).toEqual([enc, null, "Accept-Encoding"]);
      expect(new TextDecoder().decode(await bytes(r))).toBe(js);
      const q = await get("/api/queue?mode=live", { "accept-encoding": enc });
      expect([enc, q.headers.get("content-encoding")]).toEqual([enc, null]);
      expect((await q.json() as { bots: unknown[] }).bots).toHaveLength(30);
    }
  });

  test("a replaced file is served at once, compressed and plain", async () => {
    const path = join(publicDir, "dist", "chunk.js");
    writeFileSync(path, "1".repeat(2000));
    const old = await get("/dist/chunk.js");
    expect(await text(old)).toBe("1".repeat(2000));
    // The same size and the same second: only the content differs.
    writeFileSync(path + ".new", "2".repeat(2000));
    renameSync(path + ".new", path);
    const fresh = await get("/dist/chunk.js", { "if-none-match": old.headers.get("etag")! });
    expect(fresh.status).toBe(200);
    expect(await text(fresh)).toBe("2".repeat(2000));
  });

  test("sounds, fonts and images are never compressed, and a range is served as before", async () => {
    for (const path of ["/a.wav", "/font.woff2", "/icon.svg", "/small.css"]) {
      const r = await get(path);
      expect([path, r.status, r.headers.get("content-encoding")]).toEqual([path, 200, null]);
      expect((await get(path, { "if-none-match": r.headers.get("etag")! })).status).toBe(304);
    }
    const r = await get("/dist/app.js", { range: "bytes=0-9", "if-none-match": "*" });
    expect(r.headers.get("content-encoding")).toBeNull();
    expect(new TextDecoder().decode(await bytes(r)).startsWith(js.slice(0, 10))).toBe(true);
  });

  test("the page is compressed but always sent whole, with its policy and its token", async () => {
    for (const path of ["/", "/index.html", "/?share=x"]) {
      const r = await get(path, { "if-none-match": "*" });
      expect([path, r.status, r.headers.get("content-encoding"), r.headers.get("etag")]).toEqual([path, 200, "gzip", null]);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("content-security-policy")).toBe(PAGE_CSP);
      expect(r.headers.get("set-cookie")).toContain("HttpOnly");
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k)).toBe(v);
      expect(await text(r)).toContain(`content="${app.token}"`);
    }
  });

  test("only the lists are compressed; none of them holds a token", async () => {
    const r = await get("/api/queue?mode=live");
    expect(r.headers.get("content-encoding")).toBe("gzip");
    expect(r.headers.get("vary")).toBe("Accept-Encoding");
    expect(r.headers.get("cache-control")).toBe("no-store");
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k)).toBe(v);
    expect((JSON.parse(await text(r)) as { bots: unknown[] }).bots).toHaveLength(30);
    for (const path of GZIP_JSON_PATHS) {
      const res = path === "/api/agent/thread"
        ? await get(path, { "content-type": "application/json", origin: `http://127.0.0.1:${server.port}`, "x-swipedeck-token": app.token }, { method: "POST", body: JSON.stringify({ agent: "Bot1" }) })
        : await get(path);
      expect([path, res.status]).toEqual([path, 200]);
      const body = res.headers.get("content-encoding") ? await text(res) : new TextDecoder().decode(await bytes(res));
      expect(body.includes(app.token) || body.includes("t".repeat(40))).toBe(false);
      expect(body.includes(/=([^;]+)/.exec((await get("/")).headers.get("set-cookie")!)![1]!)).toBe(false);
    }
    // Anything else stays as it is, whatever its size.
    for (const path of ["/api/health", "/api/connect-qr", "/api/history/none", "/api/events"]) {
      const ac = new AbortController();
      const res = await get(path, {}, { signal: ac.signal });
      expect([path, res.headers.get("content-encoding"), res.headers.get("vary")]).toEqual([path, null, null]);
      ac.abort();
    }
  });

  test("a plain fetch (the CLI, the MCP bridge) reads the same data", async () => {
    const r = await fetch(`http://127.0.0.1:${server.port}/api/summary`);
    expect(((await r.json()) as { ok: boolean }).ok).toBe(true);
  });
});
