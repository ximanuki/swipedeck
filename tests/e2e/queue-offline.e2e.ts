// Real offline navigation, followed by a retry into the empty inbox.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { decodePngRgba } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME");

const { server } = startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false, ssePollMs: 300,
  inboxToken: randomUUID(), inboxStorePath: null, historyStorePath: null, lexiconPath: null,
  notifySettingsPath: null, questionGateEnabled: false, demoShareEnabled: false, publicUrl: null,
  allowedHosts: ["127.0.0.1"], botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => { throw new Error("Unexpected CLI call"); },
  log: () => {},
});
const origin = server.url.origin;
const browser = await chromium.launch({ executablePath, headless: true });
const output = process.env.SWIPEDECK_SHOTS_DIR ?? ".jade/queue-offline";
mkdirSync(output, { recursive: true });

// Check the painted result as well as DOM counts. A repeated raster of the
// header in a WebView does not add any elements to the accessibility tree.
async function inspect(page: Page, stage: "welcome" | "offline", name: string) {
  await page.locator(`#queueZero[data-stage="${stage}"]`).waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const selector of [".top", "#queueZero", "#dock", "#openSettings", "#openQueue", "#refreshQueue"]) {
    assert.equal(await page.locator(selector).count(), 1, selector);
    assert(await page.locator(selector).isVisible(), selector);
  }
  const layout = await page.evaluate(() => {
    function bounds(selector: string) {
      const el = document.querySelector<HTMLElement>(selector)!;
      const { top, bottom, left, right } = el.getBoundingClientRect();
      return { top, bottom, left, right, overflow: el.scrollHeight - el.clientHeight };
    }
    return {
      width: innerWidth, height: innerHeight, header: bounds(".top"), panel: bounds("#queueZero"), dock: bounds("#dock"),
      layers: [".top", "#arena"].map(id => getComputedStyle(document.querySelector(id)!).willChange),
      scroll: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
    };
  });
  const { header, panel, dock, width, height } = layout;
  assert.deepEqual(layout.scroll, [0, 0]);
  if (stage === "welcome") assert.deepEqual(layout.layers, ["transform", "transform"]);
  assert(header.top >= 0 && header.bottom <= panel.top && panel.bottom <= dock.top && dock.bottom <= height);
  for (const box of [header, panel, dock]) {
    assert(box.bottom > box.top && box.left >= 0 && box.right <= width && box.overflow === 0, JSON.stringify(box));
  }
  const shot = await page.screenshot({ animations: "disabled", scale: "css", path: join(output, name + ".png") });
  const { rgba } = decodePngRgba(shot);
  const pixels = Buffer.from(rgba);
  const stride = width * 4;
  const row = Math.floor((header.top + header.bottom) / 2);
  const strip = pixels.subarray((row - 4) * stride, (row + 4) * stride);
  assert.equal(pixels.indexOf(strip, Math.ceil(header.bottom) * stride), -1, "repeated header pixels");
  console.log(name, JSON.stringify(layout));
}

try {
  for (const mode of ["light", "dark"] as const) {
    const context = await browser.newContext({
      viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: "ja-JP", colorScheme: mode,
      userAgent: "Mozilla/5.0 (Linux; Android 15; wv) AppleWebKit/537.36 Version/4.0 Chrome/143.0 Mobile Safari/537.36",
    });
    try {
      await context.addInitScript(() => Object.assign(window, { SwipedeckAndroid: { getAppVersion: () => "0.6.1" } }));
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      const url = origin + "/?theme=standard&mode=" + mode;
      await page.goto(url);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await inspect(page, "welcome", "queue-" + mode);
      await page.close();
      await context.setOffline(true);
      const launch = await context.newPage();
      launch.setDefaultTimeout(15_000);
      const response = await launch.goto(url);
      assert(response?.fromServiceWorker(), "offline navigation must use the cached shell");
      await inspect(launch, "offline", "offline-" + mode);
      assert.equal(await launch.title(), "SwipeDuck");
      assert.match(await launch.locator("#qzSub").innerText(), /SwipeDuck/);
      assert.doesNotMatch(await launch.locator("body").innerText(), /swipedeck/i);
      // Retry off the network, then let the online event recover the deck.
      await Promise.all([
        launch.waitForEvent("requestfailed", request => new URL(request.url()).pathname === "/api/queue"),
        launch.locator("#qzRefresh").click(),
      ]);
      await launch.locator("#qzRefresh:enabled").waitFor();
      await context.setOffline(false);
      await inspect(launch, "welcome", "retry-" + mode);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}
