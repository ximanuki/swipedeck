// Fonts survive a new release of the app (#568), in a real browser with the real service worker.
//   V1  first visit fetches the fonts once
//   V2  the next release loads its own script and styles, and no font at all
//   V3  coming from a release that kept fonts in its own cache: they are carried over, that cache goes
//   V4  offline, the new release opens with its fonts
//   V5  a font replaced under the same name is fetched again, and only that one
// One address in front of three servers (three releases of the same files) counts what is really sent.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { constants, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { ASSET_VERSION } from "../../src/client/build-meta";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c) => c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");

/** The font the opening screen is set in. */
const FONT = "higure.woff2";
const PUBLIC = resolve(import.meta.dir, "../../public");
const tmp = mkdtempSync(join(tmpdir(), "sd-font-cache-"));
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);

/** A copy of the built files under another version, optionally with one font replaced by another. */
function release(version: string, replace?: { font: string; by: string }): string {
  const dir = join(tmp, version);
  cpSync(PUBLIC, dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
  let sw = readFileSync(join(dir, "sw.js"), "utf8");
  if (replace) {
    const old = hash(join(dir, "brand", replace.font));
    cpSync(join(PUBLIC, "brand", replace.by), join(dir, "brand", replace.font));
    sw = sw.replace(`/brand/${replace.font}=${old}`, `/brand/${replace.font}=${hash(join(dir, "brand", replace.font))}`);
  }
  writeFileSync(join(dir, "sw.js"), sw.replaceAll(ASSET_VERSION, version));
  for (const file of ["index.html", "dist/app.js"]) {
    writeFileSync(join(dir, file), readFileSync(join(dir, file), "utf8").replaceAll(ASSET_VERSION, version));
  }
  return dir;
}

function serve(publicDir: string) {
  return startServer({
    host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false, publicDir,
    inboxToken: randomUUID(), inboxStorePath: null, notifySettingsPath: null, historyStorePath: null, lexiconPath: null,
    demoShareEnabled: false, publicUrl: null, allowedHosts: buildAllowedHosts(""), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }), log: () => {},
  });
}

const VERSIONS = ["1".repeat(10), "2".repeat(10), "3".repeat(10), "4".repeat(10)] as const;
let upstream = "";
let sent: string[] = [];
const front = Bun.serve({
  port: 0, hostname: "127.0.0.1", idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    headers.delete("host");
    if (headers.has("origin")) headers.set("origin", upstream);
    const res = await fetch(upstream + url.pathname + url.search, { method: req.method, headers, body: req.body, signal: req.signal });
    if (!url.pathname.startsWith("/api/")) sent.push(url.pathname + (url.pathname.endsWith(".js") || url.pathname.endsWith(".css") ? url.search : ""));
    const out = new Headers(res.headers);
    out.delete("content-encoding");
    out.delete("content-length");
    // The browser's own cache must not hide a font that the worker asks for again.
    if (url.pathname.startsWith("/brand/")) out.set("cache-control", "no-store");
    // Only the event stream is passed on piece by piece; a file goes out whole.
    const stream = res.headers.get("content-type")?.includes("event-stream");
    const body = res.status === 204 || res.status === 304 ? null : stream ? res.body : await res.arrayBuffer();
    return new Response(body, { status: res.status, headers: out });
  },
});
const origin = `http://127.0.0.1:${front.port}`;
const fontsSent = () => sent.filter((p) => p.endsWith(".woff2")).sort();

const failures: string[] = [];
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await Promise.race([run(), new Promise((_, no) => setTimeout(() => no(new Error("no end after 60 s")), 60_000).unref())]);
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(err as Error).message.split("\n").slice(0, 14).join(" ")}`);
  }
}
const ready = async (page: Page) => {
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.evaluate(() => document.fonts.ready.then(() => 1));
};
const appCaches = (page: Page) => page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("swipedeck-")).sort());
/** Until the worker of `version` has started and cleared the caches of the versions before it. */
async function settled(page: Page, version: string): Promise<void> {
  for (const end = Date.now() + 12_000; ;) {
    const versions = (await appCaches(page)).filter((k) => /^swipedeck-[0-9a-f]{10}$/.test(k));
    const active = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return !!navigator.serviceWorker.controller && r?.active?.state === "activated" && !r.installing && !r.waiting;
    });
    if (active && versions.join() === `swipedeck-${version}`) return;
    if (Date.now() > end) throw new Error(`release ${version} did not take over: ${versions.join(" ")}`);
    await page.waitForTimeout(100);
  }
}
/** Opens the page until the worker of `version` is the one that answers, then once more under it. */
async function moveTo(page: Page, version: string): Promise<void> {
  await page.goto(origin, { waitUntil: "load" });
  await ready(page);
  await settled(page, version);
  await page.goto(origin, { waitUntil: "load" });
  await ready(page);
}

const servers = [release(VERSIONS[0]), release(VERSIONS[1]), release(VERSIONS[2]), release(VERSIONS[3], { font: FONT, by: "inter.woff2" })].map(serve);
const use = (n: number) => { upstream = servers[n]!.server.url.origin; };
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: "ja-JP" });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);

  await check("V1 the first visit fetches the fonts, the next one does not", async () => {
    use(0);
    await moveTo(page, VERSIONS[0]);
    assert.ok(fontsSent().includes("/brand/" + FONT), `fonts on the first visit: ${fontsSent().join(" ")}`);
    sent = [];
    await page.goto(origin, { waitUntil: "load" });
    await ready(page);
    assert.deepEqual(fontsSent(), []);
  });

  await check("V2 a new release brings its script and styles, and no font", async () => {
    use(1);
    sent = [];
    await moveTo(page, VERSIONS[1]);
    assert.ok(sent.includes(`/dist/app.js?v=${VERSIONS[1]}`) && sent.includes(`/styles.css?v=${VERSIONS[1]}`), "the new version is loaded");
    assert.deepEqual(fontsSent(), []);
    assert.deepEqual(await appCaches(page), [`swipedeck-${VERSIONS[1]}`, "swipedeck-fonts"]);
  });

  await check("V3 fonts kept by an older kind of release are carried over", async () => {
    // Put the fonts where releases before #568 had them: in the version's own cache.
    await page.evaluate(async (name) => {
      const [fonts, old] = [await caches.open("swipedeck-fonts"), await caches.open(name)];
      for (const key of await fonts.keys()) await old.put(new URL(key.url).pathname, (await fonts.match(key))!);
      await caches.delete("swipedeck-fonts");
    }, `swipedeck-${VERSIONS[1]}`);
    use(2);
    // The page that finds the new release runs under the old worker; its successor takes over.
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => 1));
    await settled(page, VERSIONS[2]);
    sent = [];
    await moveTo(page, VERSIONS[2]);
    assert.deepEqual(fontsSent(), []);
    assert.deepEqual(await appCaches(page), [`swipedeck-${VERSIONS[2]}`, "swipedeck-fonts"]);
  });

  await check("V4 offline, the new release opens with its fonts", async () => {
    await context.setOffline(true);
    await page.goto(origin, { waitUntil: "load" });
    const face = await page.evaluate(async (font) => {
      const res = await fetch("/brand/" + font);
      return { size: (await res.arrayBuffer()).byteLength, app: !!document.getElementById("app") };
    }, FONT);
    assert.deepEqual(face, { size: readFileSync(join(PUBLIC, "brand", FONT)).length, app: true });
    await context.setOffline(false);
  });

  await check("V5 a replaced font is fetched again, and only that one", async () => {
    use(3);
    sent = [];
    await moveTo(page, VERSIONS[3]);
    assert.deepEqual([...new Set(fontsSent())], ["/brand/" + FONT]);
    const size = await page.evaluate(async (font) => (await (await fetch("/brand/" + font)).arrayBuffer()).byteLength, FONT);
    assert.equal(size, readFileSync(join(PUBLIC, "brand/inter.woff2")).length);
  });
  await context.close();
} finally {
  await browser.close();
  void front.stop(true);
  for (const { app, server } of servers) {
    app.inbox?.dispose();
    void server.stop(true);
  }
  rmSync(tmp, { recursive: true, force: true });
}
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nfont cache: all passed");
