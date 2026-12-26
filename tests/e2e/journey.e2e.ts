// From a cold start to a verified receipt. The only "live" provider is an
// ephemeral test inbox on loopback. No accounts, filesystem inbox or agents.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { startServer, serveOptions } from "../../src/server/index";
import { ASSET_VERSION } from "../../src/client/build-meta";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless: true });
const host = "127.0.0.1";
const config = { host, port: 0, demoShareEnabled: false, historyStorePath: null, inboxStorePath: null,
  lexiconPath: null, log: () => {} };
const inbox = startServer({ ...config, providers: "inbox", liveEnabled: true, demoMode: false, inboxToken: crypto.randomUUID() });
const demo = startServer({ ...config, demoMode: true, liveEnabled: false });
const mobile = { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, locale: "ja-JP" };
const errors: string[] = [];
const watch = (page: Page) => {
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
};
const stage = (page: Page, name: string) => page.waitForSelector('#queueZero[data-stage="' + name + '"]:visible');
const deck = (page: Page) => page.locator('#card').getAttribute("data-card-id");
const tap = async (page: Page, selector: string) => {
  await page.locator(selector).tap();
};

async function arrival() {
  const page = await browser.newPage({ ...mobile, serviceWorkers: "block" });
  watch(page);
  let mode = "offline", sends = 0;
  const calls: string[] = [];
  await page.route("**/api/queue*", async (r) => {
    if (mode === "offline") {
      await new Promise((done) => setTimeout(done, 620));
      return r.fulfill({ status: 503, json: { ok: false, error: "temporarily unavailable" } });
    }
    if (mode === "partial") {
      const res = await r.fetch();
      return r.fulfill({ json: { ...await res.json(), errors: ["one provider is down"] } });
    }
    return r.continue();
  });
  await page.route("**/api/decide", async (r) => {
    sends++;
    calls.push(r.request().postDataJSON().requestId);
    const res = await r.fetch();
    assert.ok(res.ok());
    // The application accepted this once, but a proxy returned HTML to the UI.
    await r.fulfill({ status: 200, contentType: "text/html", body: "<title>Connection lost</title>" });
  });
  await page.goto(`http://${host}:${inbox.server.port}/?theme=mist`, { waitUntil: "domcontentloaded" });
  await stage(page, "loading");
  await stage(page, "offline");
  assert.equal(await page.locator("#tryInbox").isVisible(), false);
  mode = "partial";
  await tap(page, "#qzRefresh");
  await stage(page, "partial");
  assert.equal(await page.textContent("#emptyReason"), "one provider is down");
  mode = "ok";
  await tap(page, "#qzRefresh");
  await stage(page, "welcome");
  await tap(page, "#emptyGuide");
  await page.waitForSelector("#guideDialog[open]");
  const cdp = await page.context().newCDPSession(page);
  const box = (await page.locator(".practice-tile").boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", delta = 0) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ id: 1, x: x + delta, y }] });
  await finger("touchStart");
  for (const dx of [-15, -40, -65, -95]) await finger("touchMove", dx);
  await finger("touchEnd");
  await page.waitForSelector('#practicePad[data-result="left"]');
  await tap(page, "[data-practice=right]");
  assert.equal(await page.locator("#practicePad").getAttribute("data-result"), "right");
  const handle = (await page.locator("#guideTitle").boundingBox())!;
  const pull = async (distance: number) => {
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    for (let i = 0; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: i === 0 ? "touchStart" : "touchMove",
        touchPoints: [{ x, y: y + i * distance / 6, id: 42 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await pull(25);
  await page.waitForTimeout(530);
  assert.equal(await page.locator("#guideDialog").isVisible(), true);
  await pull(155);
  await page.waitForSelector("#guideDialog", { state: "hidden" });
  assert.equal(sends, 0);
  await tap(page, "#tryInbox");
  await page.waitForSelector("#card:visible");
  const id = await deck(page);
  assert.match(id!, /^inbox:/);
  await tap(page, "[data-testid=opt-left]");
  mode = "offline";
  await tap(page, "#refreshQueue");
  await page.waitForSelector("#queueRetry:visible");
  assert.equal(await deck(page), id);
  assert.equal(await page.getAttribute("[data-testid=opt-left]", "aria-selected"), "true");
  mode = "ok";
  await tap(page, "#queueRetry");
  await page.waitForSelector("#queueRetry", { state: "hidden" });
  await tap(page, "[data-testid=card-confirm-btn]");
  await stage(page, "pending");
  assert.equal(await page.locator(".qz-stats").isVisible(), false);
  await tap(page, "#undoLabel");
  await page.waitForSelector("#pendingDialog[open]");
  assert.equal(await page.locator("#pendingItems button").count(), 1);
  await tap(page, "#pendingItems button");
  await page.waitForSelector("#pendingDialog", { state: "hidden" });
  await page.waitForSelector("#card:visible");
  assert.equal(await deck(page), id);
  assert.equal(sends, 0);
  await tap(page, "[data-testid=card-confirm-btn]");
  await stage(page, "pending");
  await tap(page, "#sendNowBtn");
  await stage(page, "verifying");
  await stage(page, "done");
  assert.equal(sends, 1);
  assert.ok(calls[0]);
  assert.equal(await page.textContent("#qzDone"), "1");
  let failed = true;
  await page.route("**/api/history*", async (r) => {
    if (!failed) return r.continue();
    failed = false;
    return r.fulfill({ status: 502, json: { ok: false, error: "Offline" } });
  });
  await tap(page, "#qzHistory");
  await tap(page, "#historyList .hist-empty button");
  await page.waitForSelector("#historyList .hist-row");
  await page.locator("#historySearch").fill("No matching answer");
  await tap(page, "#historyList .hist-empty button");
  assert.equal(await page.inputValue("#historySearch"), "");
  assert.equal(await page.locator("#historyList .hist-row").count(), 1);
  await page.context().close();
  console.log("✓ Recovery, practice, Undo and a single verified delivery after a broken 200 response");
}

async function keyboard() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "en-US", serviceWorkers: "block" });
  watch(page);
  await page.goto(`http://${host}:${demo.server.port}/?theme=daily`);
  await page.waitForSelector("#card:visible");
  const first = await deck(page);
  const press = (key: string) => page.keyboard.press(key);
  await press("?");
  await page.waitForSelector("#guideDialog[open]");
  await press("ArrowLeft");
  await press("Escape");
  await page.waitForSelector("#guideDialog", { state: "hidden" });
  await press("Control+k");
  assert.ok(await page.locator("#queueSearch:focus").count());
  await page.keyboard.type("DesignBot");
  const results = page.locator("#queueItems .nav-row");
  assert.equal(await results.count(), 2);
  const target = await results.last().getAttribute("data-id");
  await press("ArrowDown");
  await press("ArrowDown");
  await press("ArrowRight");
  assert.equal(await page.getAttribute("#queueItems button:focus", "data-id"), target);
  assert.equal(await deck(page), first);
  await press("Escape");
  await press("ArrowUp");
  await press("Enter");
  assert.equal(await deck(page), target);
  assert.equal(await page.locator("#undoToast").isVisible(), false);
  await press("/");
  await press("Escape");
  assert.equal(await page.inputValue("#queueSearch"), "");
  await press("Escape");
  assert.ok(await page.locator("#card:focus").count());
  await press("i");
  await page.waitForSelector("#reader:visible");
  await page.locator("#openSettings").click();
  await page.locator("#settingsGuide").click();
  await press("Escape");
  assert.ok(await page.locator("#settingsGuide:focus").count());
  await press("Escape");
  await page.waitForSelector("#settingsBackdrop", { state: "hidden" });
  assert.equal(await deck(page), target);
  await page.context().close();
  console.log("✓ Desktop keys, search navigation, focus restoration and nested dialogs");
}

async function rememberedStandard() {
  const page = await browser.newPage({ ...mobile, serviceWorkers: "block" });
  watch(page);
  await page.goto(`http://${host}:${demo.server.port}/?scheme=sage&mode=light`);
  await page.waitForSelector("#card:visible");
  const select = async (name: string) => {
    await tap(page, "#showDesign");
    await tap(page, '[data-design-choice="' + name + '"]');
  };
  await select("mist");
  await page.reload();
  await page.waitForSelector('html[data-design="mist"] #card:visible');
  await select("standard");
  await page.waitForSelector('html[data-scheme="sage"][data-mode="light"] #card:visible');
  await page.reload();
  await page.waitForSelector('html[data-scheme="sage"][data-mode="light"] #card:visible');
  assert.equal(await page.getAttribute("html","data-design"), null);
  await page.context().close();
  console.log("✓ A round trip through Mist and reload preserves Standard's palette");
}

async function rotateAndCancel() {
  const page = await browser.newPage({ ...mobile, reducedMotion: "reduce", serviceWorkers: "block" });
  watch(page);
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST") posts++; });
  await page.goto(`http://${host}:${demo.server.port}/?theme=terminal`);
  await page.waitForSelector("#card:visible");
  await tap(page, "[data-testid=opt-left]");
  const id = await deck(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForSelector("#card .split-question");
  assert.equal(await page.locator(".split-response .is-selected").getAttribute("data-dir"), "left");
  assert.equal(id, await deck(page));
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction((old) => document.getElementById("card")!.dataset.cardId !== old, id);
  await page.keyboard.press("ArrowLeft");
  await page.waitForSelector("#pendingMore:visible");
  await page.waitForSelector("#card .card-media-strip");
  const parts = await page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    return [rect(".l1-decide").right < rect(".opts").left, rect(".l1-decide").bottom <= rect(".card-bottom-row").top];
  });
  assert.deepEqual(parts, [true, true]);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForSelector(".split-response", { state: "detached" });
  assert.ok(await page.evaluate(() => {
    const box = (key: string) => document.querySelector(key)!.getBoundingClientRect();
    return box(".card-confirm-bar").bottom <= box("#undoToast").top && box("#undoToast").bottom <= box("#dock").top &&
      !!document.getElementById("undoSecs")!.dataset.short;
  }));
  // The latest reply disappears between pressing and releasing Send now.
  // Its earlier neighbour must still be in the outbox and cancellable.
  await page.waitForSelector("#undoToast:not([data-guard])");
  const prior = await page.getAttribute("#undoToast", "data-pending-id");
  await page.dispatchEvent("#sendNowBtn", "pointerdown", { isPrimary: true, button: 0 });
  await page.keyboard.press("u");
  assert.notEqual(await page.getAttribute("#undoToast", "data-pending-id"), prior);
  await page.locator("#sendNowBtn").evaluate((b) => (b as HTMLButtonElement).click());
  assert.ok(await page.locator("#undoToast").isVisible());
  await page.keyboard.press("u");
  await page.waitForSelector("#undoToast", { state: "hidden" });
  assert.equal(await deck(page), id);
  assert.equal(posts, 0);
  await page.context().close();
  console.log("✓ Rotation keeps the selection, pending actions stay in view and a stale press sends nothing");
}

async function pwa() {
  // A synthetic sibling route on the same origin must never overwrite the launch page.
  const requests: string[] = [];
  const opts = serveOptions(demo.app, host, 0);
  const server = Bun.serve({ ...opts, async fetch(req) {
    const path = new URL(req.url).pathname;
    requests.push(path);
    if (path === "/Review.html") return new Response("<title>Review</title>", { headers: { "Content-Type": "text/html" } });
    return demo.app.fetch(req);
  }});
  const origin = `http://${host}:${server.port}`;
  const page = await browser.newPage({ ...mobile, reducedMotion: "reduce" });
  watch(page);
  try {
    await page.goto(origin + "/Review.html");
    await page.evaluate(async () => { await caches.open("unrelated-app"); await caches.open("swipedeck-0123456789"); });
    await page.goto(origin + "/?theme=mist");
    await page.waitForSelector("#card:visible");
    await page.waitForFunction(() => navigator.serviceWorker.controller != null);
    await page.waitForFunction(() => performance.getEntriesByType("resource").filter((r) => r.name.includes("/foley/")).length >= 8);
    const wavs = requests.filter((k) => k.startsWith("/foley/"));
    assert.equal(wavs.length, 8);
    assert.equal(new Set(wavs).size, 8);
    assert.ok(wavs.every((k) => k.startsWith("/foley/pearl-") || k === "/foley/touch-sheet.wav"));
    await page.goto(origin + "/Review.html");
    assert.equal(await page.title(), "Review");
    // Opaque auth values never cross the test boundary.
    const status = await page.evaluate(async (cacheId) => {
      const cache = await caches.open(cacheId);
      const html = await (await cache.match("/"))?.text() ?? "";
      const urls = (await cache.keys()).map((r) => new URL(r.url).pathname);
      return {
        isolated: (await caches.keys()).includes("unrelated-app") && !(await caches.keys()).includes("swipedeck-0123456789"),
        app: html.includes("id=\"card\"") && !html.includes("swipedeck-token"),
        forbidden: urls.some((s) => s.startsWith("/api/") || s === "/Review.html" || s === "/mcp"),
      };
    }, "swipedeck-" + ASSET_VERSION);
    assert.deepEqual(status, { isolated: true, app: true, forbidden: false });
    await server.stop(true);
    await page.goto(origin + "/?theme=mist", { waitUntil: "domcontentloaded" });
    await stage(page, "offline");
    assert.equal(await page.locator("#card").isVisible(), false);
    const back = Bun.serve({ ...opts, port: Number(new URL(origin).port) });
    try {
      await tap(page, "#qzRefresh");
      await page.waitForSelector("#card:visible");
      assert.equal(await deck(page), "sandbox:release-93-v2");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { back.stop(true); }
    console.log("✓ PWA isolated app shell, eight selected cues, offline launch and recovery");
  } finally {
    await page.context().close();
    server.stop(true);
  }
}

try {
  await arrival();
  await keyboard();
  await rememberedStandard();
  await rotateAndCancel();
  await pwa();
  assert.deepEqual(errors, []);
} finally {
  inbox.server.stop(true);
  demo.server.stop(true);
  await browser.close();
}
