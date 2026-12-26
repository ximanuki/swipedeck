// Exercise the real settings sheet and arrival path with a WebView bridge installed before startup.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import type { AndroidNotifyState } from "../../src/client/android-notify";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME");

const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false, ssePollMs: 300,
  inboxToken: randomUUID(), inboxStorePath: null, historyStorePath: null, lexiconPath: null,
  notifySettingsPath: null, questionGateEnabled: false, demoShareEnabled: false, publicUrl: null,
  allowedHosts: ["127.0.0.1"], botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => { throw new Error("Unexpected CLI call"); },
  log: () => {},
});
const origin = server.url.origin;
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
const errors: string[] = [];
type Host = "app" | "partial" | "old" | "legacy" | "browser";
type TestWindow = Window & {
  calls: string[];
  shown: number;
  deliver(state: AndroidNotifyState): void;
  __swipedeckAndroidNotifyState(raw: string): void;
  __swipedeckOpen(path: string): boolean;
};

let count = 0;
function ask() {
  const title = `Question ${++count}`;
  const result = app.inbox!.create({
    agent: "Atlas", title, question: title,
    options: [{ label: "Yes", effect: "Proceed" }, { label: "No", effect: "Stop" }],
  });
  assert(result.ask?.id);
  return "inbox:" + result.ask.id;
}

async function open(host: Host, width = 412, theme = "standard", lang = "ja", mode = "light") {
  const phone = width < 900;
  const page = await browser.newPage({
    viewport: { width, height: width === 360 ? 800 : phone ? 915 : 900 },
    isMobile: phone, hasTouch: phone, locale: lang, reducedMotion: "reduce",
    ...(host === "browser" ? {} : { userAgent: "Mozilla/5.0 (Linux; Android 15; wv) AppleWebKit/537.36 Version/4.0 Chrome/143.0 Mobile Safari/537.36" }),
  });
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().grantPermissions(["notifications"], { origin });
  await page.addInitScript((kind) => {
    const w = window as unknown as TestWindow;
    w.calls = [];
    w.shown = 0;
    localStorage.setItem("swipedeck.notify", "1");
    ServiceWorkerRegistration.prototype.showNotification = async () => { w.shown++; };
    if (kind === "browser") return;
    let state: AndroidNotifyState = { enabled: true, live: true, permission: "granted", canOpenOsSettings: true };
    w.deliver = (next) => {
      state = next;
      w.__swipedeckAndroidNotifyState(JSON.stringify(state));
    };
    const bridge = {
      ...(kind === "legacy" ? {} : { openSettings() { w.calls.push("app"); } }),
      getNotificationState() { return JSON.stringify(state); },
      setNotificationsEnabled(enabled: boolean) {
        w.calls.push("notify:" + enabled);
        queueMicrotask(() => w.deliver({ ...state, enabled, live: false }));
      },
      setLiveMonitorEnabled(live: boolean) {
        w.calls.push("live:" + live);
        queueMicrotask(() => w.deliver({ ...state, live }));
      },
      openOsNotificationSettings() { w.calls.push("os"); },
    };
    const { setLiveMonitorEnabled, ...partial } = bridge;
    Object.assign(window, { SwipedeckAndroid: kind === "app" ? bridge : kind === "partial" ? partial
      : kind === "old" ? { openSettings: bridge.openSettings } : {} });
  }, host);
  await page.goto(`${origin}/?theme=${theme}&mode=${mode}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #card");
  await page.locator("#openSettings").click();
  await page.locator("#settingsSheet").waitFor();
  return page;
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).calls);
async function switches(page: Page, enabled: boolean, live: boolean) {
  const row = page.locator("#settingsNotifyLive");
  assert.equal(await page.locator("#settingsNotify").getAttribute("aria-checked"), String(enabled));
  assert.equal(await row.getAttribute("aria-checked"), String(live));
  assert.equal(await row.getAttribute("aria-disabled"), String(!enabled));
  assert.equal(await row.isDisabled(), !enabled);
}

async function arrival(page: Page, browserControl: boolean) {
  await page.locator("#settingsClose").click();
  await page.locator("#settingsBackdrop").waitFor({ state: "hidden" });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.deepEqual(await page.evaluate(() => [Notification.permission, localStorage.getItem("swipedeck.notify")]), ["granted", "1"]);
  const id = ask();
  await page.waitForFunction((n) => document.querySelector("#qCount")?.textContent === String(n), count);
  if (browserControl) await page.waitForFunction(() => (window as unknown as TestWindow).shown > 0);
  else await page.waitForTimeout(600); // Allow the other-tab visibility probe to complete.
  assert.equal(await page.evaluate(() => (window as unknown as TestWindow).shown), browserControl ? 1 : 0);
  return id;
}

try {
  ask();
  for (const width of [412, 360, 1440]) {
    for (const [theme, mode] of [["standard", "light"], ["standard", "dark"], ["eight", "dark"], ["terminal", "dark"]] as const) {
      for (const lang of ["ja", "en"]) {
        const page = await open("app", width, theme, lang, mode);
        const notify = page.locator("#settingsNotify");
        const live = page.locator("#settingsNotifyLive");
        const os = page.locator("#notifyOpenOsSettings");
        assert(await notify.isVisible() && await live.isVisible());
        assert(await os.isHidden() && await page.locator("#notifyOpenApp").isHidden() && await page.locator("#notifyBatchRow").isHidden());
        await switches(page, true, true);
        await live.click();
        await switches(page, true, false);
        await notify.click();
        await switches(page, false, false);
        await notify.click();
        await switches(page, true, false);
        await page.evaluate(() => (window as unknown as TestWindow).deliver({
          enabled: false, live: false, permission: "denied", canOpenOsSettings: true,
        }));
        await switches(page, false, false);
        assert.equal(await os.innerText(), lang === "ja" ? "端末の通知設定を開く" : "Open Android notification settings");
        assert(await page.locator("#phonePushHint").isVisible());
        await os.click();
        assert.deepEqual(await calls(page), ["live:false", "notify:false", "notify:true", "os"]);
        for (const target of [live, os]) {
          const box = (await target.boundingBox())!;
          assert(box.width >= 44 && box.height >= (target === live ? 58 : 44));
          assert(box.x >= 0 && box.x + box.width <= width);
          assert.equal(await target.evaluate((e) => getComputedStyle(e).getPropertyValue("-webkit-tap-highlight-color")), "rgba(0, 0, 0, 0)");
          if (theme !== "standard") assert.equal(await target.evaluate((e) => getComputedStyle(e).borderRadius), "0px");
        }
        await page.evaluate(() => (window as unknown as TestWindow).deliver({
          enabled: true, live: true, permission: "granted", canOpenOsSettings: true,
        }));
        await switches(page, true, true);
        assert(await os.isHidden());
        await page.close();
      }
    }
    console.log(`PASS ${width}px: ja/en x light/dark/eight/terminal, switches, denial, recovery, tap targets`);
  }

  for (const host of ["old", "partial", "legacy", "browser", "app"] as const) {
    const page = await open(host);
    const button = host === "old" || host === "partial";
    assert.equal(await page.locator("#settingsNotify").isVisible(), host === "browser" || host === "app");
    assert.equal(await page.locator("#settingsNotifyLive").isVisible(), host === "app");
    assert.equal(await page.locator("#notifyOpenApp").isVisible(), button);
    assert.equal(await page.locator("#phonePushHint").isVisible(), host === "legacy" || host === "browser");
    assert.equal(await page.locator("#notifyBatchRow").isVisible(), host === "browser");
    assert(await page.locator("#notifyOpenOsSettings").isHidden());
    if (button) {
      await page.locator("#notifyOpenApp").tap();
      assert.deepEqual(await calls(page), ["app"]);
    }
    const id = await arrival(page, host === "browser");
    if (host === "app") {
      await page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        Reflect.deleteProperty(document, "hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.locator("#openNoteDock").click();
      const input = page.locator("#commentInput");
      await input.fill("書きかけ");
      await page.evaluate((id) => (window as unknown as TestWindow).__swipedeckOpen("/?open=card&id=" + encodeURIComponent(id)), id);
      await page.getByText("入力や操作の途中のため、通知の内容は開きませんでした").first().waitFor({ state: "attached" });
      assert(await input.isVisible());
      assert.equal(await input.inputValue(), "書きかけ");
    }
    await page.close();
    console.log(`PASS ${host}: controls and hidden arrival (showNotification=${host === "browser" ? 1 : 0})`);
  }
  assert.deepEqual(errors, []);
  console.log("PASS android-notify-settings: native tap preserves draft, no page errors");
} finally {
  await browser.close();
  app.events.closeAll();
  await server.stop(true);
}
