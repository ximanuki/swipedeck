// #411: the result of "send a test alert" (#arenaMsg) must be readable while the settings sheet is
// open. #arenaMsg lives inside .arena, which is below every sheet scrim and inert while one is open,
// so "readable" is asserted with hit testing: the banner is the element under its own points (that
// fails when something covers it and when it is inert), and a real tap dismisses it.
// Ephemeral 127.0.0.1 server, synthetic inbox, no Orca CLI; the push service is a no-op function.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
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

const tmp = mkdtempSync(join(tmpdir(), "sd-arena-msg-e2e-"));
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
assert(app.selfTest.ok, JSON.stringify(app.selfTest.checks));
const origin = server.url.origin;

const SENT = "試験通知を送りました。数秒で届きます。";
const FAILED = "試験通知を送れませんでした。";

/** Waits for the banner to say `text` and asserts that it is what a finger would hit. */
async function assertInFront(page: Page, text: string, where: string): Promise<void> {
  await page.locator("#arenaMsg").filter({ hasText: text }).waitFor({ state: "attached" });
  const probe = await page.evaluate(() => {
    const el = document.getElementById("arenaMsg")!;
    const r = el.getBoundingClientRect();
    const hits = [0.15, 0.5, 0.85].map((fx) => {
      const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height / 2);
      return top === el ? "banner" : top ? `${top.tagName}#${top.id}.${top.className}` : "nothing";
    });
    return { hits, inViewport: r.width > 0 && r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
  });
  assert.deepEqual(probe, { hits: ["banner", "banner", "banner"], inViewport: true }, `${where}: "${text}" is in front`);
  console.log(`PASS ${where}: "${text}" is in front`);
}

async function dismissByTap(page: Page): Promise<void> {
  await page.locator("#arenaMsg").tap();
  await page.locator("#arenaMsg").waitFor({ state: "hidden" });
  const hiddenState = await page.evaluate(() => {
    const el = document.getElementById("arenaMsg")!;
    return { hidden: el.hidden, display: getComputedStyle(el).display };
  });
  assert.deepEqual(hiddenState, { hidden: true, display: "none" }, "hidden banner must stay display:none");
}

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  const ctx = await browser.newContext({ locale: "ja-JP", reducedMotion: "reduce", viewport: { width: 390, height: 844 }, hasTouch: true });
  await ctx.grantPermissions(["notifications"], { origin });
  await ctx.addInitScript((keys: { p256dh: string; auth: string }) => {
    const w = window as unknown as { __permission?: NotificationPermission };
    Object.defineProperty(Notification, "permission", { configurable: true, get: () => w.__permission ?? (sessionStorage.getItem("e2e-permission") as NotificationPermission | null) ?? "granted" });
    let key: ArrayBuffer | null = null;
    const make = () => ({
      endpoint: "https://fcm.googleapis.com/fcm/send/e2e:token",
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: key },
      toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/e2e:token", expirationTime: null, keys }),
      unsubscribe: async () => ((key = null), true),
    });
    PushManager.prototype.getSubscription = async () => (key ? make() as unknown as PushSubscription : null);
    PushManager.prototype.subscribe = async (o?: PushSubscriptionOptionsInit) => {
      key = o!.applicationServerKey as ArrayBuffer;
      return make() as unknown as PushSubscription;
    };
  }, browserKeys());
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // What /api/notify/test does next: answer at once, fail, or wait until the test releases it.
  let respond: () => Promise<boolean> = async () => true;
  await page.route("**/api/notify/test", async (route) => {
    if (await respond()) await route.fulfill({ json: { ok: true } });
    else await route.fulfill({ status: 500, json: { ok: false } });
  });

  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.locator("#openSettings").click();
  await page.locator("#settingsNotify:enabled[aria-checked='false']").click();
  await page.locator("#pushTest").waitFor();
  const settings = page.locator("#settingsBackdrop");
  // Closing a surface opened from settings returns to settings asynchronously.
  const ensureSettings = () => settings.waitFor({ timeout: 2_000 }).catch(() => page.locator("#openSettings").click());

  // Sent, settings open.
  await page.locator("#pushTest").tap();
  await assertInFront(page, SENT, "settings, sent");
  assert.equal(await page.locator("#pushTest").evaluate((b) => getComputedStyle(b).getPropertyValue("-webkit-tap-highlight-color")), "rgba(0, 0, 0, 0)", "no tap highlight on the button");
  assert.equal(await page.locator("#arenaMsg").evaluate((b) => getComputedStyle(b).getPropertyValue("-webkit-tap-highlight-color")), "rgba(0, 0, 0, 0)", "no tap highlight on the banner");
  const overHeight = await page.locator("#arenaMsg").evaluate((b) => b.getBoundingClientRect().height);
  assert(overHeight >= 44, `overlay banner height should be >= 44px (got ${overHeight})`);
  for (const design of ["terminal", "eight"] as const) {
    const prev = await page.evaluate((d) => {
      const p = document.documentElement.getAttribute("data-design");
      document.documentElement.setAttribute("data-design", d);
      return p;
    }, design);
    await page.waitForFunction(() => getComputedStyle(document.getElementById("arenaMsg")!).borderRadius === "0px", undefined, { timeout: 1_500 });
    const radius = await page.evaluate((p) => {
      const r = getComputedStyle(document.getElementById("arenaMsg")!).borderRadius;
      if (p === null) document.documentElement.removeAttribute("data-design");
      else document.documentElement.setAttribute("data-design", p);
      return r;
    }, prev);
    assert.equal(radius, "0px", `${design} theme overlay banner must have 0px border-radius`);
  }
  console.log(`PASS settings, sent: height=${overHeight}px (>= 44), terminal/eight borderRadius=0px`);
  await dismissByTap(page);
  assert(await settings.isVisible(), "dismissing the banner leaves settings open");
  console.log("PASS settings, sent: a tap dismisses the banner and settings stays open");

  // Send failure, settings open.
  respond = async () => false;
  await page.locator("#pushTest").tap();
  await assertInFront(page, FAILED, "settings, send failed");
  await dismissByTap(page);

  // The same banner while another surface is on top: a sheet opened from settings, and a native
  // modal <dialog> (top layer, makes everything outside it inert). The answer is held until the
  // surface is open.
  const surfaces = [
    { name: "lexicon sheet", open: "#settingsOpenLexicon", surface: "#lexBackdrop", dialog: false },
    { name: "history sheet", open: "#settingsOpenHistory", surface: "#historyBackdrop", dialog: false },
    { name: "guide dialog", open: "#settingsGuide", surface: "#guideDialog", dialog: true },
  ];
  for (const s of surfaces) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    respond = () => gate.then(() => false);
    await ensureSettings();
    await page.locator("#pushTest:enabled").tap();
    await page.locator(s.open).evaluate((b) => (b as HTMLElement).click());
    await page.locator(s.surface).waitFor();
    release();
    await assertInFront(page, FAILED, s.name);
    await dismissByTap(page);
    assert(await page.locator(s.surface).isVisible(), `${s.name} stays open after the dismiss`);
    await page.evaluate(({ surface, dialog }) => {
      const el = document.querySelector<HTMLElement>(surface)!;
      if (dialog) (el as HTMLDialogElement).close();
      else el.querySelector<HTMLElement>("[id$=Close]")!.click();
    }, s);
    await page.locator(s.surface).waitFor({ state: "hidden" });
  }

  // A banner that outlives its surface goes back to the deck instead of disappearing with it.
  {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    respond = () => gate.then(() => false);
    await ensureSettings();
    await page.locator("#pushTest:enabled").tap();
    await page.locator("#settingsGuide").evaluate((b) => (b as HTMLElement).click());
    await page.locator("#guideDialog").waitFor();
    release();
    await assertInFront(page, FAILED, "guide dialog, before it closes");
    await page.locator("#guideDialog").evaluate((d) => (d as HTMLDialogElement).close());
    if (await settings.isVisible()) {
      await assertInFront(page, FAILED, "settings, after the dialog above it closed");
      await page.locator("#settingsClose").evaluate((b) => (b as HTMLElement).click());
    }
    await settings.waitFor({ state: "hidden" });
    await assertInFront(page, FAILED, "deck, after every sheet closed");
    await page.waitForFunction(() => document.getElementById("arenaMsg")?.parentElement?.id === "arena");
    for (const design of ["terminal", "eight"] as const) {
      const prev = await page.evaluate((d) => {
        const p = document.documentElement.getAttribute("data-design");
        document.documentElement.setAttribute("data-design", d);
        return p;
      }, design);
      await page.waitForFunction(() => getComputedStyle(document.getElementById("arenaMsg")!).borderRadius === "0px", undefined, { timeout: 1_500 });
      const radius = await page.evaluate((p) => {
        const r = getComputedStyle(document.getElementById("arenaMsg")!).borderRadius;
        if (p === null) document.documentElement.removeAttribute("data-design");
        else document.documentElement.setAttribute("data-design", p);
        return r;
      }, prev);
      assert.equal(radius, "0px", `${design} theme deck banner must have 0px border-radius`);
    }
    console.log("PASS deck: the banner is back inside #arena (terminal/eight borderRadius=0px)");
  }

  // Permission blocked: there is no test button; the reason is the hint inside the sheet.
  await page.evaluate(() => sessionStorage.setItem("e2e-permission", "denied"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").click();
  const hint = page.locator("#phonePushHint").filter({ hasText: "ブロックされています" });
  await hint.waitFor();
  assert(await page.locator("#pushTest").isHidden(), "no test button without permission");
  await hint.scrollIntoViewIfNeeded();
  assert(await hint.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.left + 4, r.top + r.height / 2) === el;
  }), "the not-allowed hint is in front");
  console.log("PASS settings, permission denied: no test button, the not-allowed hint is in front");

  assert.deepEqual(errors, []);
  console.log("PASS arena-msg overlay e2e");
  await ctx.close();
} finally {
  app.webPush?.dispose();
  app.events.closeAll();
  server.stop(true);
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
