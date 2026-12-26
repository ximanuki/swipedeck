import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, renameSync, mkdirSync, truncateSync } from "node:fs";
import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp, serveOptions } from "../../src/server/index";

const host = "deck.test:9443";
const origin = "https://" + host;
const paths = ["/api/android/release", "/api/android/apk/8"];
const bytes = Buffer.from("PK\x03\x04test");
const meta = { applicationId: "com.ximanuki.swipedeck", versionCode: 8, versionName: "0.7",
  sizeBytes: bytes.length, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  releaseNotes: "One\nTwo" };
let dir: string;
let app: ReturnType<typeof createApp>;
let cookie: string;
const logs: string[] = [];
function start(androidUpdateDir?: string, publicDir?: string) {
  app?.inbox?.dispose();
  app = createApp({ androidUpdateDir, publicDir, allowedHosts: [host, "other.test"], providers: "inbox",
    inboxStorePath: null, inboxToken: "a".repeat(48), log: line => logs.push(line) });
}
function request(path: string, headers = {}, method = "GET", base = origin) {
  return app.fetch(new Request(base + path, { headers: { host, cookie, ...headers }, method }));
}
function publish(data: object) { writeFileSync(join(dir, "release.json"), JSON.stringify(data)); }
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "sd-android-"));
  publish(meta);
  writeFileSync(join(dir, "8.apk"), bytes);
  start(dir);
  cookie = (await request("/")).headers.get("set-cookie")!.split(";")[0]!;
});
afterEach(() => {
  app.inbox?.dispose();
  rmSync(dir, { force: true, recursive: true });
});
async function status(result: Promise<Response>, code: number) {
  const response = await result;
  expect(response.status).toBe(code);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  if (code >= 400) expect(await response.text()).toBe("");
  return response;
}
test("off unless explicitly configured outside public", async () => {
  for (const root of [undefined, "", join(dir, "missing"), join(dir, "8.apk")]) {
    start(root);
    for (const path of paths) await status(request(path), 404);
  }
  writeFileSync(join(dir, "index.html"), "");
  start(dir, dir);
  for (const path of paths) await status(request(path), 404);
  const nested = join(dir, "nested");
  mkdirSync(nested);
  renameSync(join(dir, "8.apk"), join(nested, "8.apk"));
  renameSync(join(dir, "release.json"), join(nested, "release.json"));
  start(nested, dir);
  for (const path of paths) await status(request(path), 404);
  symlinkSync(nested, join(dir, "alias"));
  start(join(dir, "alias"), dir);
  for (const path of paths) await status(request(path), 404);
});
test("strict host, exact origin and session only, GET only", async () => {
  for (const path of paths) {
    for (const headers of [{ cookie: "" }, { cookie: "swipedeck_session=bad" },
      { cookie: "", authorization: "Bearer " + "a".repeat(48) }, { authorization: "Bearer agent" }]) {
      await status(request(path, headers), 401);
    }
    await status(request(path, { host: "evil.test" }), 403);
    for (const o of ["https://other.test", "https://deck.test", "http://" + host, origin + "/", "null", ""]) {
      await status(request(path, { origin: o }), 403);
    }
    for (const method of ["POST", "PUT", "HEAD", "OPTIONS", "DELETE"]) await status(request(path, {}, method), 405);
  }
  expect(logs.join("")).not.toContain(cookie);
  expect(logs.join("")).not.toContain(dir);
});
test("session is Secure on HTTPS including TLS termination, local HTTP still works", async () => {
  expect((await request("/")).headers.get("set-cookie")).toContain("; Secure");
  expect((await request("/", {}, "GET", "http://" + host)).headers.get("set-cookie")).not.toContain("; Secure");
  expect((await request("/", { "x-forwarded-proto": "https" }, "GET", "http://" + host)).headers.get("set-cookie")).toContain("; Secure");
});
test("returns only validated metadata, current bytes by descriptor, no gzip or redirect", async () => {
  publish({ ...meta, apkUrl: "/elsewhere", private: dir });
  const headers = { origin, "accept-encoding": "gzip" };
  const release = await status(request(paths[0]!, headers), 200);
  expect(await release.json()).toEqual({ ...meta, apkUrl: paths[1]! });
  const apk = await status(request(paths[1]!, headers), 200);
  renameSync(join(dir, "8.apk"), join(dir, "old"));
  writeFileSync(join(dir, "8.apk"), "replaced");
  expect(apk.headers.get("content-type")).toBe("application/vnd.android.package-archive");
  expect(apk.headers.get("content-length")).toBe(String(bytes.length));
  expect(apk.headers.get("content-encoding")).toBeNull();
  expect(apk.headers.get("location")).toBeNull();
  expect(Buffer.from(await apk.arrayBuffer())).toEqual(bytes);
});
test("no user-controlled path or noncanonical version", async () => {
  for (const code of ["", "0", "-1", "08", "8.0", "8e0", "9", "%38", "8?x", "8/", "8.apk", "..%2f8", "%2e%2e%2fsecret"]) {
    await status(request("/api/android/apk/" + code), 404);
  }
});
test("bad fields, stale size, missing files and symlinks disable both routes", async () => {
  for (const patch of [{ applicationId: "bad" }, { versionName: "" }, { versionCode: "8" }, { versionCode: 0 },
    { versionCode: 1.5 }, { sizeBytes: 0 }, { sizeBytes: 2 }, { sha256: "A".repeat(64) }, { sha256: "a" },
    { releaseNotes: {} }, { releaseNotes: "x\0" }]) {
    publish({ ...meta, ...patch });
    for (const path of paths) await status(request(path), 404);
  }
  publish(meta);
  for (const name of ["8.apk", "release.json"]) {
    const file = join(dir, name);
    renameSync(file, file + ".bak");
    for (const path of paths) await status(request(path), 404);
    const other = mkdtempSync(join(tmpdir(), "sd-outside-"));
    const outside = join(other, name);
    renameSync(file + ".bak", outside);
    symlinkSync(outside, file);
    for (const path of paths) await status(request(path), 404);
    renameSync(outside, file);
    rmSync(other, { recursive: true, force: true });
  }
});

test("real HTTP response keeps Content-Length without gzip, redirects or chunked transfer", async () => {
  const local = createApp({ providers: "inbox", inboxStorePath: null, androidUpdateDir: dir, allowedHosts: ["127.0.0.1"] });
  const server = Bun.serve(serveOptions(local, "127.0.0.1", 0));
  try {
    const home = await fetch(server.url);
    const session = home.headers.get("set-cookie")!.split(";")[0]!;
    await home.body?.cancel();
    const response = await fetch(new URL(paths[1]!, server.url), {
      headers: { cookie: session, "accept-encoding": "gzip" }, redirect: "error", decompress: false,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(String(bytes.length));
    expect(response.headers.get("transfer-encoding")).toBeNull();
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  } finally {
    local.inbox?.dispose();
    await server.stop(true);
  }
});

test("rejects unauthorized requests before opening either distribution file", async () => {
  truncateSync(join(dir, "release.json"), 50 * 1024 * 1024);
  const opened = spyOn(fs, "open");
  try {
    for (const path of paths) {
      await status(request(path, { cookie: "" }), 401);
      await status(request(path, { authorization: "Bearer invalid" }), 401);
      await status(request(path, { host: "evil.test" }), 403);
      await status(request(path, { origin: "https://other.test" }), 403);
    }
    expect(opened).not.toHaveBeenCalled();
    await status(request(paths[0]!), 404);
    expect(opened).toHaveBeenCalledTimes(1);
  } finally {
    opened.mockRestore();
  }
});

test("64 KiB manifest and 128 MiB APK are inclusive upper bounds", async () => {
  const manifest = join(dir, "release.json");
  const apk = join(dir, "8.apk");
  const max = 128 * 1024 * 1024;
  const json = JSON.stringify({ ...meta, sizeBytes: max }).padEnd(64 * 1024);
  writeFileSync(manifest, json);
  truncateSync(apk, max);
  await status(request(paths[0]!), 200);
  writeFileSync(manifest, json + " ");
  for (const path of paths) await status(request(path), 404);
  publish({ ...meta, sizeBytes: max + 1 });
  truncateSync(apk, max + 1);
  for (const path of paths) await status(request(path), 404);
});
