import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildAllowedHosts,
  buildMediaPolicy,
  checkMediaPath,
  DEFAULT_ALLOWED_HOSTS,
  guardRequest,
  hostnameFromHostHeader,
  isAllowedOrigin,
  isInside,
  isLoopbackHost,
  MAX_MEDIA_FILE_BYTES,
  MAX_MEDIA_REGISTRY_ENTRIES,
  MEDIA_TYPES,
  MediaRegistry,
  parseRange,
  tokensEqual,
} from "../../src/server/security";

const allowed = buildAllowedHosts("deck.example.invalid, 198.18.0.1, extra.example");
const TOKEN = "t".repeat(43);

function req(method: string, headers: Record<string, string>): Request {
  return new Request("http://127.0.0.1:4177/api/decide", { method, headers });
}

describe("Host / Origin allowlist", () => {
  test("parses host headers", () => {
    expect(hostnameFromHostHeader("127.0.0.1:4177")).toBe("127.0.0.1");
    expect(hostnameFromHostHeader("[::1]:4177")).toBe("[::1]");
    expect(hostnameFromHostHeader("Deck.Example.Invalid")).toBe("deck.example.invalid");
    expect(hostnameFromHostHeader("evil.com@127.0.0.1")).toBeNull();
    expect(hostnameFromHostHeader("a:b:c")).toBeNull();
    expect(hostnameFromHostHeader(null)).toBeNull();
  });
  test("defaults are loopback-only; SWIPEDECK_ALLOWED_HOSTS adds extra hosts", () => {
    expect([...DEFAULT_ALLOWED_HOSTS]).toEqual(["localhost", "127.0.0.1", "[::1]", "::1"]);
    const loopbackOnly = buildAllowedHosts("");
    for (const h of ["localhost", "127.0.0.1", "[::1]", "::1"]) expect(loopbackOnly.has(h)).toBe(true);
    expect(loopbackOnly.has("deck.example.invalid")).toBe(false);
    expect(loopbackOnly.has("198.18.0.1")).toBe(false);

    for (const h of ["localhost", "127.0.0.1", "[::1]", "::1", "deck.example.invalid", "198.18.0.1", "extra.example"]) {
      expect(allowed.has(h)).toBe(true);
    }
    expect(allowed.has("evil.example")).toBe(false);
  });
  test("isLoopbackHost identifies loopback vs non-loopback bind addresses", () => {
    for (const h of ["127.0.0.1", "localhost", "::1", "[::1]"]) expect(isLoopbackHost(h)).toBe(true);
    for (const h of ["0.0.0.0", "::", "198.18.0.1", "deck.example.invalid"]) expect(isLoopbackHost(h)).toBe(false);
  });
  test("origins", () => {
    expect(isAllowedOrigin("https://deck.example.invalid:8443", allowed)).toBe(true);
    expect(isAllowedOrigin("http://198.18.0.1:4177", allowed)).toBe(true);
    expect(isAllowedOrigin("http://localhost:4177", allowed)).toBe(true);
    expect(isAllowedOrigin("https://evil.example", allowed)).toBe(false);
    expect(isAllowedOrigin("null", allowed)).toBe(false);
    expect(isAllowedOrigin("file://", allowed)).toBe(false);
    expect(isAllowedOrigin("https://localhost.evil.example", allowed)).toBe(false);
  });
});

describe("guardRequest", () => {
  test("blocks a rebinding Host", () => {
    expect(guardRequest(req("GET", { host: "evil.example:4177" }), allowed, TOKEN)?.code).toBe("bad_host");
  });
  test("GET with allowed host passes without token", () => {
    expect(guardRequest(req("GET", { host: "127.0.0.1:4177" }), allowed, TOKEN)).toBeNull();
  });
  test("mutating methods need allowed Origin and the CSRF token", () => {
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(guardRequest(req(m, { host: "127.0.0.1:4177", origin: "http://127.0.0.1:4177" }), allowed, TOKEN)?.code).toBe("csrf");
      expect(guardRequest(req(m, { host: "127.0.0.1:4177", origin: "http://127.0.0.1:4177", "x-swipedeck-token": "wrong" }), allowed, TOKEN)?.code).toBe("csrf");
      expect(guardRequest(req(m, { host: "127.0.0.1:4177", origin: "https://evil.example", "x-swipedeck-token": TOKEN }), allowed, TOKEN)?.code).toBe("bad_origin");
      expect(guardRequest(req(m, { host: "127.0.0.1:4177", "x-swipedeck-token": TOKEN }), allowed, TOKEN)?.code).toBe("bad_origin");
      expect(guardRequest(req(m, { host: "127.0.0.1:4177", "sec-fetch-site": "same-origin", "x-swipedeck-token": TOKEN }), allowed, TOKEN)).toBeNull();
      expect(guardRequest(req(m, { host: "127.0.0.1:4177", origin: "http://127.0.0.1:4177", "x-swipedeck-token": TOKEN }), allowed, TOKEN)).toBeNull();
    }
  });
  test("tokensEqual is strict", () => {
    expect(tokensEqual(TOKEN, TOKEN)).toBe(true);
    expect(tokensEqual(TOKEN, TOKEN + "x")).toBe(false);
    expect(tokensEqual(TOKEN, "")).toBe(false);
    expect(tokensEqual(TOKEN, null)).toBe(false);
  });
});

describe("media boundary", () => {
  let base: string;
  let root: string;
  let outside: string;
  let fakeHome: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "sd-sec-")));
    root = join(base, "root");
    outside = join(base, "outside");
    fakeHome = join(root, "home");
    for (const d of [root, outside, join(root, "sub"), join(fakeHome, ".ssh"), join(fakeHome, ".claude"), join(fakeHome, ".config"), join(root, ".env.d")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(root, "sub", "ok.png"), "png");
    writeFileSync(join(root, "sub", "clip.mp4"), "0123456789");
    writeFileSync(join(root, "sub", "notes.txt"), "txt");
    writeFileSync(join(outside, "secret.png"), "secret");
    writeFileSync(join(fakeHome, ".ssh", "id.png"), "key");
    writeFileSync(join(fakeHome, ".claude", "c.png"), "c");
    writeFileSync(join(fakeHome, ".config", "x.png"), "c");
    writeFileSync(join(root, ".env.d", "a.png"), "e");
    writeFileSync(join(root, ".env"), "SECRET=1");
    symlinkSync(join(outside, "secret.png"), join(root, "sub", "escape.png"));
    symlinkSync(outside, join(root, "linkdir"));
    symlinkSync(join(fakeHome, ".ssh", "id.png"), join(root, "sub", "ssh-link.png"));
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const policy = () => buildMediaPolicy({ home: fakeHome, roots: [root] });

  test("accepts a regular file under an allowed root", () => {
    const r = checkMediaPath(join(root, "sub", "ok.png"), policy());
    expect(r.ok).toBe(true);
  });
  test("MEDIA_TYPES allowlists all supported audio extensions and checkMediaPath accepts audio files", () => {
    const expectedAudio: Record<string, string> = {
      ".mp3": "audio/mpeg",
      ".wav": "audio/wav",
      ".m4a": "audio/mp4",
      ".aac": "audio/aac",
      ".ogg": "audio/ogg",
      ".opus": "audio/opus",
      ".flac": "audio/flac",
      ".weba": "audio/webm",
    };
    for (const [ext, mime] of Object.entries(expectedAudio)) {
      expect(MEDIA_TYPES[ext]).toBe(mime);
      const p = join(root, "sub", `sample${ext}`);
      writeFileSync(p, "AUDIO");
      expect(checkMediaPath(p, policy()).ok, ext).toBe(true);
    }
  });
  test("rejects relative paths, traversal and NUL", () => {
    expect(checkMediaPath("sub/ok.png", policy())).toMatchObject({ ok: false, reason: "not_absolute" });
    expect(checkMediaPath(`${root}/sub/../sub/ok.png`, policy())).toMatchObject({ ok: false, reason: "traversal" });
    expect(checkMediaPath(`${root}/sub/../../outside/secret.png`, policy())).toMatchObject({ ok: false, reason: "traversal" });
    expect(checkMediaPath(`${root}/sub/ok.png\0.png`, policy())).toMatchObject({ ok: false, reason: "nul" });
  });
  test("rejects symlink escapes (file and directory)", () => {
    expect(checkMediaPath(join(root, "sub", "escape.png"), policy())).toMatchObject({ ok: false, reason: "outside_root" });
    expect(checkMediaPath(join(root, "linkdir", "secret.png"), policy())).toMatchObject({ ok: false, reason: "outside_root" });
  });
  test("rejects credential directories even under an allowed root, and via symlink", () => {
    expect(checkMediaPath(join(fakeHome, ".ssh", "id.png"), policy())).toMatchObject({ ok: false, reason: "denied_dir" });
    expect(checkMediaPath(join(fakeHome, ".claude", "c.png"), policy())).toMatchObject({ ok: false, reason: "denied_dir" });
    expect(checkMediaPath(join(fakeHome, ".config", "x.png"), policy())).toMatchObject({ ok: false, reason: "denied_dir" });
    expect(checkMediaPath(join(root, "sub", "ssh-link.png"), policy())).toMatchObject({ ok: false, reason: "denied_dir" });
  });
  test("rejects .env files/dirs, unknown types and directories", () => {
    expect(checkMediaPath(join(root, ".env"), policy()).ok).toBe(false);
    expect(checkMediaPath(join(root, ".env.d", "a.png"), policy())).toMatchObject({ ok: false, reason: "dotenv" });
    expect(checkMediaPath(join(root, "sub", "notes.txt"), policy())).toMatchObject({ ok: false, reason: "type" });
    expect(checkMediaPath(join(root, "sub"), policy())).toMatchObject({ ok: false, reason: "not_file" });
  });
  test("isInside matches case-insensitively on macOS/Windows and case-sensitively on Linux", () => {
    expect(isInside("/tmp/Root/Sub/file.png", "/tmp/root", true)).toBe(true);
    expect(isInside("/tmp/Root/Sub/file.png", "/tmp/root", false)).toBe(false);
    expect(isInside("/tmp/root/Sub/file.png", "/tmp/root", false)).toBe(true);
    expect(isInside("/tmp/root-other/file.png", "/tmp/root", false)).toBe(false);
  });
  test("real home credential dirs are denied and default roots stay narrow", () => {
    const p = buildMediaPolicy();
    const home = process.env.HOME!;
    for (const d of [".ssh", ".aws", ".claude", ".codex", ".gemini", ".config"]) expect(p.denied).toContain(join(home, d));
    expect(p.roots).not.toContain(join(home, "Projects"));
    expect(p.roots).not.toContain(join(home, ".orca"));
  });
  test("registry mints opaque ids, never exposes paths, refuses bad ids", () => {
    const reg = new MediaRegistry(policy());
    const a = reg.register(join(root, "sub", "ok.png"))!;
    expect(a.id).toMatch(/^[0-9a-f]{32}$/);
    expect(a.id).not.toContain("ok");
    expect(reg.register(join(root, "sub", "ok.png"))!.id).toBe(a.id);
    expect(reg.register(join(root, "sub", "escape.png"))).toBeNull();
    expect(reg.resolve(a.id)!.realPath).toBe(join(root, "sub", "ok.png"));
    expect(reg.resolve("../../etc/passwd")).toBeNull();
    expect(reg.resolve("f".repeat(32))).toBeNull();
    const b = new MediaRegistry(policy()).register(join(root, "sub", "ok.png"))!;
    expect(b.id).not.toBe(a.id);
  });
  test("registry re-validates at serve time (file swapped for a symlink)", () => {
    const victim = join(root, "sub", "swap.png");
    writeFileSync(victim, "x");
    const reg = new MediaRegistry(policy());
    const e = reg.register(victim)!;
    rmSync(victim);
    symlinkSync(join(outside, "secret.png"), victim);
    expect(reg.resolve(e.id)).toBeNull();
  });
  test("registry enforces maxEntries oldest-first eviction and maxBytes size cap", () => {
    expect(MAX_MEDIA_REGISTRY_ENTRIES).toBe(1024);
    expect(MAX_MEDIA_FILE_BYTES).toBe(100 * 1024 * 1024);
    const f1 = join(root, "sub", "evict-1.png");
    const f2 = join(root, "sub", "evict-2.png");
    const f3 = join(root, "sub", "evict-3.png");
    const big = join(root, "sub", "too-big.png");
    writeFileSync(f1, "a");
    writeFileSync(f2, "b");
    writeFileSync(f3, "c");
    writeFileSync(big, "x".repeat(64));

    const reg = new MediaRegistry(policy(), { maxEntries: 2, maxBytes: 16 });
    const e1 = reg.register(f1)!;
    const e2 = reg.register(f2)!;
    expect(reg.size).toBe(2);
    expect(reg.register(big)).toBeNull();
    expect(checkMediaPath(big, policy(), 16)).toMatchObject({ ok: false, reason: "too_large" });

    // Re-registering e1 refreshes it so e2 is evicted first when e3 arrives.
    expect(reg.register(f1)!.id).toBe(e1.id);
    const e3 = reg.register(f3)!;
    expect(reg.size).toBe(2);
    expect(reg.resolve(e2.id)).toBeNull();
    expect(reg.resolve(e1.id)!.realPath).toBe(f1);
    expect(reg.resolve(e3.id)!.realPath).toBe(f3);

    // Growing an already-registered file past maxBytes fails at serve time too.
    writeFileSync(f3, "z".repeat(32));
    expect(reg.resolve(e3.id)).toBeNull();
  });
});

describe("parseRange", () => {
  test("ranges", () => {
    expect(parseRange(null, 10)).toBeNull();
    expect(parseRange("bytes=0-3", 10)).toEqual({ start: 0, end: 3 });
    expect(parseRange("bytes=5-", 10)).toEqual({ start: 5, end: 9 });
    expect(parseRange("bytes=-4", 10)).toEqual({ start: 6, end: 9 });
    expect(parseRange("bytes=0-999", 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=10-", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=5-2", 10)).toBe("unsatisfiable");
    expect(parseRange("bytes=0-1,3-4", 10)).toBeNull();
    expect(parseRange("items=0-1", 10)).toBeNull();
  });
});
