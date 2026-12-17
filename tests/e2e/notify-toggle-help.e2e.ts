// #411 owner report: "新着通知のトグルはあるが、オンにできません" (Nothing Phone (2a), Android).
// When the switch cannot be turned on, tapping it must say why and what to do next, in plain words:
//   H1  Android app (WebView + SwipedeckAndroid bridge): no Web Push here. A tap points to the app's own
//       notification setting, and a button opens it through the bridge (`openSettings`).
//   H2  Android Chrome with notifications blocked for the site: the hint names Chrome's steps; a tap
//       brings the hint forward.
//   H3  Android Chrome, the permission prompt was dismissed (permission stays "default"): the switch
//       stays usable and says to choose "許可" next time (not "check your connection").
//   H4  No coloured tap highlight on the switch row.
//   H5  Allowed, but the browser's push service refuses to register (AbortError): say so plainly and
//       keep notifications while the tab is open (the switch reads ON for that), never a dead switch.
//   H6  PC browser (Mac; Dia is Chromium): the ready hint says a prompt appears only the first time;
//       a dismissed / auto-blocked prompt explains where to allow it.
// Screenshots (390 px; standard dark / light, terminal, onair) go to .jade/notify-toggle-fix/.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { browserKeys } from "../unit/helpers/web-push";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME");

const shots = resolve(import.meta.dir, "../../.jade/notify-toggle-fix");
const SHOOT = process.env.SWIPEDECK_SHOTS !== "0";
if (SHOOT) mkdirSync(shots, { recursive: true });

const tmp = mkdtempSync(join(tmpdir(), "sd-notify-help-e2e-"));
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 300,
  inboxToken: randomUUID(),
  inboxStorePath: null,
  historyStorePath: null,
  chatReadStatePath: null,
  lexiconPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  notifyCoalesceMs: 0,
  webPush: {
    path: join(tmp, "web-push-state"),
    subject: "mailto:operator@example.test",
    send: async () => new Response(null, { status: 201 }),
  },
  log: () => {},
});
assert(app.webPush, "Web Push is configured");
const origin = server.url.origin;

const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 15; A142) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
// The app's WebView adds "; wv" (the bridge, not the UA, is what the page checks).
const MAC_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const ANDROID_WEBVIEW = "Mozilla/5.0 (Linux; Android 15; A142; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36";
const deviceKeys = browserKeys();

const errors: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });

interface Setup { userAgent: string; bridge?: boolean; permission?: NotificationPermission; subscribeError?: string; viewport?: { width: number; height: number } }
async function phone(opts: Setup): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    locale: "ja-JP", reducedMotion: "reduce", viewport: opts.viewport ?? { width: 390, height: 844 }, deviceScaleFactor: 2,
    isMobile: !opts.viewport, hasTouch: !opts.viewport, userAgent: opts.userAgent,
  });
  await ctx.addInitScript(({ bridge, permission, keys, subscribeError }) => {
    const w = window as unknown as Record<string, unknown>;
    if (bridge) {
      w.__opened = 0;
      // The bridge of APK v0.5.0: voice, theme and "open the app's settings screen".
      w.SwipedeckAndroid = {
        isVoiceAvailable: () => false,
        startVoice: () => {},
        stopVoice: () => {},
        setThemeMode: () => {},
        openSettings: () => { w.__opened = (w.__opened as number) + 1; },
      };
    }
    if (permission) {
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => permission });
      // A dismissed prompt: Chrome resolves "default" and the permission stays "default".
      Notification.requestPermission = async () => permission;
    }
    const endpoint = "https://fcm.googleapis.com/fcm/send/e2e:token";
    PushManager.prototype.getSubscription = async () => null;
    PushManager.prototype.subscribe = async function () {
      if (Notification.permission !== "granted") throw new DOMException("Registration failed - permission denied", "NotAllowedError");
      if (subscribeError) throw new DOMException("Registration failed - push service not available", subscribeError);
      return { endpoint, expirationTime: null, options: { userVisibleOnly: true, applicationServerKey: null },
        toJSON: () => ({ endpoint, expirationTime: null, keys }), unsubscribe: async () => true } as unknown as PushSubscription;
    };
  }, { bridge: !!opts.bridge, permission: opts.permission, keys: deviceKeys, subscribeError: opts.subscribeError ?? "" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => { errors.push("dialog: " + d.message()); void d.dismiss(); });
  return { ctx, page };
}

async function openSettingsAt(page: Page, theme: { id: string; mode: string }): Promise<void> {
  const q = theme.mode ? `?theme=${theme.id}&mode=${theme.mode}` : `?theme=${theme.id}`;
  await page.goto(origin + "/" + q, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").tap();
  await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
}

const pushState = (page: Page) => page.locator("#settingsNotify").evaluate((b) => (b as HTMLElement).dataset.pushState);
/** Waits for a settled state: the settings sheet checks again when it opens, so the first match may be mid-check. */
async function waitState(page: Page, want: string): Promise<void> {
  await page.waitForFunction((s) => {
    const b = document.getElementById("settingsNotify") as HTMLButtonElement | null;
    return b?.dataset.pushState === s && !b.disabled && b.getAttribute("aria-busy") !== "true";
  }, want);
}
/** Brings the switch, its hint and the buttons under it into view for a screenshot. */
async function frame(page: Page): Promise<void> {
  await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    const row = document.getElementById("settingsNotify")!;
    body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - 120;
  });
  await page.waitForTimeout(150);
}
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOOT) return;
  await frame(page);
  await page.screenshot({ path: join(shots, name), animations: "disabled" });
}

const themes = [
  { id: "standard", mode: "dark", tag: "standard-dark" },
  { id: "standard", mode: "light", tag: "standard-light" },
  { id: "terminal", mode: "", tag: "terminal" },
  { id: "onair", mode: "", tag: "onair" },
];

try {
  // H1: the Android app. Before the fix the switch was disabled: a tap did nothing at all.
  {
    const { ctx, page } = await phone({ userAgent: ANDROID_WEBVIEW, bridge: true });
    await openSettingsAt(page, themes[0]!);
    await waitState(page, "android");
    const hint = page.locator("#phonePushHint");
    assert.match(await hint.innerText(), /このアプリ/, "the hint says this is about the app");
    assert.match(await hint.innerText(), /アプリの通知設定を開く/, "the hint names the button to press");
    assert.match(await hint.innerText(), /通知を有効にする/, "the hint names the setting in the app");
    assert.match(await hint.innerText(), /Chrome/, "the hint says Chrome can use this switch");
    // The row answers a tap (not a dead, disabled control) and says it is unavailable to assistive tech.
    const row = page.locator("#settingsNotify");
    // Playwright reads aria-disabled as "disabled"; the DOM property is what decides whether a tap fires.
    assert.equal(await row.evaluate((b) => (b as HTMLButtonElement).disabled), false, "the switch row answers a tap");
    assert.equal(await row.getAttribute("aria-disabled"), "true");
    assert.equal(await row.getAttribute("aria-checked"), "false");
    await row.tap({ force: true });
    await page.waitForSelector("#phonePushHint[data-nudge]");
    assert.equal(await page.evaluate(() => (window as unknown as { __opened: number }).__opened), 0, "the switch itself does not leave the page");
    const open = page.locator("#notifyOpenApp");
    await open.waitFor();
    assert.equal(await open.innerText(), "アプリの通知設定を開く");
    assert((await open.boundingBox())!.height >= 44, "44 px touch target");
    await open.tap();
    await page.waitForFunction(() => (window as unknown as { __opened: number }).__opened === 1);
    assert.equal(app.webPush!.size, 0, "the app never enrolls for Web Push");
    // H4: no coloured highlight while tapping the row or the button.
    const highlight = await page.evaluate(() => [
      getComputedStyle(document.getElementById("settingsNotify")!).getPropertyValue("-webkit-tap-highlight-color"),
      getComputedStyle(document.getElementById("notifyOpenApp")!).getPropertyValue("-webkit-tap-highlight-color"),
    ]);
    for (const c of highlight) assert.match(c, /rgba\(0, 0, 0, 0\)|transparent/, "tap highlight: " + c);
    await ctx.close();
    console.log("PASS H1 Android app: tap explains, button opens the app's notification setting; H4 no tap highlight");
  }

  // H1b: an older app without openSettings: the hint gives the way by hand.
  {
    const { ctx, page } = await phone({ userAgent: ANDROID_WEBVIEW, bridge: true });
    await page.addInitScript(() => { delete (window as unknown as { SwipedeckAndroid: { openSettings?: unknown } }).SwipedeckAndroid.openSettings; });
    await openSettingsAt(page, themes[0]!);
    await waitState(page, "android");
    assert.match(await page.locator("#phonePushHint").innerText(), /長押し/);
    assert(await page.locator("#notifyOpenApp").isHidden(), "no button when the app cannot open its settings");
    await ctx.close();
    console.log("PASS H1b older Android app: manual way, no button");
  }

  // H2: Android Chrome, notifications blocked for the site.
  {
    const { ctx, page } = await phone({ userAgent: ANDROID_CHROME, permission: "denied" });
    await openSettingsAt(page, themes[0]!);
    await waitState(page, "denied");
    const text = await page.locator("#phonePushHint").innerText();
    assert.match(text, /Chrome/, text);
    assert.match(text, /ブロック/, text);
    assert.match(text, /権限/, text);
    assert.match(text, /読み込み直/, text);
    const row = page.locator("#settingsNotify");
    assert.equal(await row.getAttribute("aria-disabled"), "true");
    await row.tap({ force: true });
    await page.waitForSelector("#phonePushHint[data-nudge]");
    assert.equal(await pushState(page), "denied");
    await ctx.close();
    console.log("PASS H2 Android Chrome blocked: Chrome steps, tap brings the hint forward");
  }

  // H3: Android Chrome, the prompt was dismissed (permission stays "default").
  {
    const { ctx, page } = await phone({ userAgent: ANDROID_CHROME, permission: "default" });
    await openSettingsAt(page, themes[0]!);
    await waitState(page, "ready");
    await page.locator("#settingsNotify").tap();
    await waitState(page, "dismissed");
    const text = await page.locator("#phonePushHint").innerText();
    assert.match(text, /許可/, text);
    assert.doesNotMatch(text, /接続/, "not a connection problem: " + text);
    const row = page.locator("#settingsNotify");
    assert.equal(await row.getAttribute("aria-disabled"), "false", "the switch can be tried again");
    assert.equal(await row.getAttribute("aria-checked"), "false");
    assert.equal(app.webPush!.size, 0);
    await ctx.close();
    console.log("PASS H3 dismissed prompt: switch stays usable, says to choose 許可");
  }

  // H5: allowed, but the push service refuses to register.
  {
    const { ctx, page } = await phone({ userAgent: ANDROID_CHROME, permission: "granted", subscribeError: "AbortError" });
    await openSettingsAt(page, themes[0]!);
    await waitState(page, "ready");
    await page.locator("#settingsNotify").tap();
    await waitState(page, "pushFailed");
    const text = await page.locator("#phonePushHint").innerText();
    assert.match(text, /登録に失敗/, text);
    assert.match(text, /開いている間だけ/, text);
    const row = page.locator("#settingsNotify");
    assert.equal(await row.getAttribute("aria-disabled"), "false");
    assert.equal(await row.getAttribute("aria-checked"), "true", "open-tab notifications are on");
    assert.equal(await page.evaluate(() => localStorage.getItem("swipedeck.notify")), "1");
    assert.equal(app.webPush!.size, 0);
    await ctx.close();
    console.log("PASS H5 push service refused: plain reason, open-tab notifications ON");
  }

  // H6: PC browser (Mac, Chromium such as Dia or Chrome).
  {
    const { ctx, page } = await phone({ userAgent: MAC_DESKTOP, permission: "default", viewport: { width: 1280, height: 860 } });
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    await page.locator("#openSettings").click();
    await waitState(page, "ready");
    assert.match(await page.locator("#phonePushHint").innerText(), /確認は出ずに/, "says no prompt appears when already allowed");
    await page.locator("#settingsNotify").click();
    await waitState(page, "dismissed");
    const text = await page.locator("#phonePushHint").innerText();
    assert.match(text, /アドレス欄の左のマーク/, text);
    assert.doesNotMatch(text, /Chrome→|「アプリ」/, "no Android steps on a PC: " + text);
    await ctx.close();
    console.log("PASS H6 PC browser: first-time-only prompt explained, dismissed prompt explained");
  }

  // H7: square-corner themes (terminal, eight) keep 0px border-radius on notify controls and nudged hint.
  for (const squareTheme of [{ id: "terminal", mode: "" }, { id: "eight", mode: "" }]) {
    const { ctx, page } = await phone({ userAgent: ANDROID_WEBVIEW, bridge: true });
    await openSettingsAt(page, squareTheme);
    await waitState(page, "android");
    for (let i = 0; i < 3 && !(await page.locator("#phonePushHint[data-nudge]").count()); i++) {
      await waitState(page, "android");
      await page.locator("#settingsNotify").tap({ force: true });
      await page.waitForTimeout(300);
    }
    await page.waitForSelector("#phonePushHint[data-nudge]");
    const radii = await page.evaluate(() => ({
      openApp: getComputedStyle(document.getElementById("notifyOpenApp")!).borderRadius,
      hint: getComputedStyle(document.getElementById("phonePushHint")!).borderRadius,
      forget: getComputedStyle(document.getElementById("phonePushForget")!).borderRadius,
      test: getComputedStyle(document.getElementById("pushTest")!).borderRadius,
    }));
    assert.equal(radii.openApp, "0px", `${squareTheme.id} #notifyOpenApp borderRadius: ${radii.openApp}`);
    assert.equal(radii.hint, "0px", `${squareTheme.id} #phonePushHint[data-nudge] borderRadius: ${radii.hint}`);
    assert.equal(radii.forget, "0px", `${squareTheme.id} #phonePushForget borderRadius: ${radii.forget}`);
    assert.equal(radii.test, "0px", `${squareTheme.id} #pushTest borderRadius: ${radii.test}`);
    await ctx.close();
    console.log(`PASS H7 ${squareTheme.id}: square 0px corners on notifyOpenApp, nudged hint, forget, test`);
  }

  // Screenshots: the app (after a tap) and blocked Chrome, in four looks.
  if (SHOOT) {
    for (const theme of themes) {
      {
        const { ctx, page } = await phone({ userAgent: ANDROID_WEBVIEW, bridge: true });
        await openSettingsAt(page, theme);
        await waitState(page, "android");
        // The sheet re-checks right after opening; tap again if the first tap met that check.
        for (let i = 0; i < 3 && !(await page.locator("#phonePushHint[data-nudge]").count()); i++) {
          await waitState(page, "android");
          await page.locator("#settingsNotify").tap({ force: true });
          await page.waitForTimeout(300);
        }
        await page.waitForSelector("#phonePushHint[data-nudge]");
        await shot(page, `${theme.tag}-1-android-app.png`);
        await ctx.close();
      }
      {
        const { ctx, page } = await phone({ userAgent: ANDROID_CHROME, permission: "denied" });
        await openSettingsAt(page, theme);
        await waitState(page, "denied");
        await shot(page, `${theme.tag}-2-chrome-blocked.png`);
        await ctx.close();
      }
      {
        const { ctx, page } = await phone({ userAgent: ANDROID_CHROME, permission: "default" });
        await openSettingsAt(page, theme);
        await waitState(page, "ready");
        await page.locator("#settingsNotify").tap();
        await waitState(page, "dismissed");
        await shot(page, `${theme.tag}-3-chrome-dismissed.png`);
        await ctx.close();
      }
    }
    console.log("PASS screenshots ->", shots);
  }

  assert.deepEqual(errors, [], "page errors: " + errors.join("\n"));
  console.log("PASS notify-toggle-help");
} finally {
  await browser.close();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
