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
import { INBOX_TIMEOUT_GRACE_MS } from "../../src/server/inbox";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { surfaces as designSurfaces } from "../../src/client/surfaces";
import { browserKeys } from "../unit/helpers/web-push";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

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

  // Long bot names on the expired-card error banner must never crush the message text or overflow the banner.
  {
    const longPage = await ctx.newPage();
    longPage.setDefaultTimeout(12_000);
    longPage.on("pageerror", (e) => errors.push(e.message));

    const triggerExpiredNotice = async (agent: string, width: number, height: number) => {
      await longPage.setViewportSize({ width, height });
      const created = app.inbox!.create({
        agent,
        title: `期限テスト (${agent.slice(0, 12)})`,
        session: "timeout-layout",
        question: "週報をいつ出しますか？",
        stopped: "回答待ちです。",
        timeoutSeconds: 600,
        onTimeout: "recommended",
        recommended: 0,
        options: [
          { label: "月曜の朝", effect: "月曜に送ります。" },
          { label: "金曜の夕方", effect: "金曜に送ります。" },
        ],
      }) as { id?: string; ask?: { id: string } };
      const askId = created.id ?? created.ask?.id;
      assert(askId, "created expired-test ask");

      await longPage.goto(origin + "/", { waitUntil: "domcontentloaded" });
      await longPage.waitForSelector("body[data-ready] #card");
      await longPage.locator('#card [data-testid^="opt-"]', { hasText: "金曜の夕方" }).first().click();
      await longPage.locator('#card [data-testid="card-confirm-btn"]').click();
      await longPage.locator("#undoSecs").waitFor({ timeout: 4_000 });
      const swept = app.inbox!.sweepExpired(Date.now() + 600_000 + INBOX_TIMEOUT_GRACE_MS);
      assert(swept >= 1, `expected expired ask to sweep for ${agent}`);
      await longPage.locator("#sendNowBtn").evaluate((el) => (el as HTMLButtonElement).click());
      const msg = longPage.locator("#arenaMsg");
      await msg.filter({ hasText: "届いていません" }).waitFor({ timeout: 8_000 });
      const btn = longPage.locator("#arenaMsg .arena-msg-action");
      await btn.waitFor({ state: "visible", timeout: 4_000 });
      return await longPage.evaluate(() => {
        const banner = document.getElementById("arenaMsg")!;
        const text = banner.querySelector<HTMLElement>(".msg-text")!;
        const action = banner.querySelector<HTMLElement>(".arena-msg-action")!;
        const br = banner.getBoundingClientRect();
        const tr = text.getBoundingClientRect();
        const ar = action.getBoundingClientRect();
        const doc = document.documentElement;
        return {
          bannerHeight: Math.round(br.height),
          bannerLeft: Math.round(br.left),
          bannerRight: Math.round(br.right),
          textWidth: Math.round(tr.width),
          actionLeft: Math.round(ar.left),
          actionRight: Math.round(ar.right),
          actionHeight: Math.round(ar.height),
          actionLabel: action.textContent ?? "",
          horizontalOverflow: doc.scrollWidth > doc.clientWidth + 1,
          buttonOverflowsBanner: ar.right > br.right + 1 || ar.left < br.left - 1,
          buttonOutOfViewport: ar.right > window.innerWidth + 1 || ar.left < -1,
        };
      });
    };

    const jpLong = "週報とりまとめ担当エージェント";
    const jpMetrics = await triggerExpiredNotice(jpLong, 360, 800);
    assert.equal(jpMetrics.actionLabel, `${jpLong} に伝える`);
    assert.equal(jpMetrics.horizontalOverflow, false, `360px JA long bot overflow: ${JSON.stringify(jpMetrics)}`);
    assert.equal(jpMetrics.buttonOverflowsBanner, false, `360px JA long bot button overflow: ${JSON.stringify(jpMetrics)}`);
    assert(jpMetrics.textWidth >= 220, `360px JA long bot crushed textWidth=${jpMetrics.textWidth} (< 220)`);
    assert(jpMetrics.bannerHeight <= 185, `360px JA long bot tall bannerHeight=${jpMetrics.bannerHeight} (> 185)`);
    assert(jpMetrics.actionHeight >= 44, `360px JA long bot button height=${jpMetrics.actionHeight} (< 44)`);
    console.log(`PASS 360px long JA bot banner: height=${jpMetrics.bannerHeight}px, textWidth=${jpMetrics.textWidth}px`);

    const enLong = "Quarterly Report Review Assistant";
    const enMetrics = await triggerExpiredNotice(enLong, 393, 852);
    assert.equal(enMetrics.actionLabel, `${enLong} に伝える`);
    assert.equal(enMetrics.horizontalOverflow, false, `393px EN long bot overflow: ${JSON.stringify(enMetrics)}`);
    assert.equal(enMetrics.buttonOverflowsBanner, false, `393px EN long bot button overflow: ${JSON.stringify(enMetrics)}`);
    assert(enMetrics.textWidth >= 220, `393px EN long bot crushed textWidth=${enMetrics.textWidth} (< 220)`);
    assert(enMetrics.bannerHeight <= 185, `393px EN long bot tall bannerHeight=${enMetrics.bannerHeight} (> 185)`);
    console.log(`PASS 393px long EN bot banner: height=${enMetrics.bannerHeight}px, textWidth=${enMetrics.textWidth}px`);

    const extremeBot = "QuarterlyReportReviewAndReleaseVerificationAutomationAssistant64";
    assert.equal(extremeBot.length, 64);
    const extremeMetrics = await triggerExpiredNotice(extremeBot, 320, 640);
    assert.equal(extremeMetrics.actionLabel, `${extremeBot} に伝える`);
    assert.equal(extremeMetrics.horizontalOverflow, false, `320px 64-char bot overflow: ${JSON.stringify(extremeMetrics)}`);
    assert.equal(extremeMetrics.buttonOverflowsBanner, false, `320px 64-char bot button overflow: ${JSON.stringify(extremeMetrics)}`);
    assert.equal(extremeMetrics.buttonOutOfViewport, false, `320px 64-char bot viewport overflow: ${JSON.stringify(extremeMetrics)}`);
    assert(extremeMetrics.textWidth >= 200, `320px 64-char bot crushed textWidth=${extremeMetrics.textWidth} (< 200)`);
    assert(extremeMetrics.actionHeight >= 44, `320px 64-char bot button height=${extremeMetrics.actionHeight} (< 44)`);
    console.log(`PASS 320px 64-char bot banner: height=${extremeMetrics.bannerHeight}px, textWidth=${extremeMetrics.textWidth}px, actionHeight=${extremeMetrics.actionHeight}px`);

    // Verify no overflow across standard Light/Dark and all 14 themes at 320px/360px/412px/1280px.
    const themeConfigs: Array<{ design: string | null; mode: "light" | "dark" }> = [
      { design: null, mode: "light" },
      { design: null, mode: "dark" },
      ...designSurfaces.map((s) => ({ design: s.id, mode: s.mode as "light" | "dark" })),
    ];
    for (const width of [320, 360, 412, 1280]) {
      await longPage.setViewportSize({ width, height: 800 });
      for (const cfg of themeConfigs) {
        const res = await longPage.evaluate(({ design, mode }) => {
          const root = document.documentElement;
          if (design === null) root.removeAttribute("data-design");
          else root.setAttribute("data-design", design);
          root.setAttribute("data-mode", mode);
          const banner = document.getElementById("arenaMsg")!;
          const text = banner.querySelector<HTMLElement>(".msg-text")!;
          const action = banner.querySelector<HTMLElement>(".arena-msg-action")!;
          const br = banner.getBoundingClientRect();
          const tr = text.getBoundingClientRect();
          const ar = action.getBoundingClientRect();
          return {
            horizontalOverflow: root.scrollWidth > root.clientWidth + 1,
            buttonOverflowsBanner: ar.right > br.right + 1 || ar.left < br.left - 1,
            textWidth: Math.round(tr.width),
            actionHeight: Math.round(ar.height),
          };
        }, cfg);
        assert.equal(res.horizontalOverflow, false, `${cfg.design ?? "standard"}/${cfg.mode} @${width}px horizontalOverflow`);
        assert.equal(res.buttonOverflowsBanner, false, `${cfg.design ?? "standard"}/${cfg.mode} @${width}px buttonOverflowsBanner`);
        assert(res.textWidth >= 150, `${cfg.design ?? "standard"}/${cfg.mode} @${width}px textWidth=${res.textWidth}`);
        assert(res.actionHeight >= 44, `${cfg.design ?? "standard"}/${cfg.mode} @${width}px actionHeight=${res.actionHeight}`);
      }
    }
    console.log("PASS 64-char bot banner verified across standard Light/Dark and all 14 themes at 320/360/412/1280px");
    await longPage.close();
  }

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
