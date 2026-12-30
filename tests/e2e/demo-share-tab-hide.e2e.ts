// #658 / #542: In demo mode (SWIPEDUCK_DEMO=1), hide the unusable Guest demo tab and tab switcher
// inside Settings -> Connection -> Connect phone via QR, never request /api/demo-share/status,
// and preserve the full 2-tab Guest demo share flow in live mode (SWIPEDUCK_DEMO=0).
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Response } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { NetworkInterfaceMap } from "../../src/server/demo-share";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const PUBLIC = join(ROOT, "public");
const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c): c is string => !!c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

function v4(address: string): NetworkInterfaceInfo {
  return {
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal: false,
    cidr: `${address}/24`,
  };
}

const tmp = mkdtempSync(join(tmpdir(), "sd-demo-share-tab-e2e-"));
const lexiconPath = join(tmp, "LEXICON.md");
writeFileSync(lexiconPath, "# Lexicon\n", "utf8");
const demoSrv = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  publicDir: PUBLIC,
  allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  log: () => {},
});

const lanIfaces: NetworkInterfaceMap = { en0: [v4("192.168.10.24")] };
const liveSrv = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 400,
  inboxToken: randomUUID(),
  inboxStorePath: null,
  historyStorePath: null,
  chatReadStatePath: null,
  lexiconPath,
  railPrefsPath: null,
  questionGatePath: null,
  questionGateEnabled: false,
  notifySettingsPath: join(tmp, "notify-settings.json"),
  demoShareEnabled: true,
  demoShareOptions: { loopbackOnly: true, getInterfaces: () => lanIfaces, registerSignals: false },
  publicUrl: null,
  publicDir: PUBLIC,
  allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});

const demoBase = `http://127.0.0.1:${demoSrv.server.port}`;
const liveBase = `http://127.0.0.1:${liveSrv.server.port}`;
const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-gpu"] });

try {
  // 1. SWIPEDUCK_DEMO=1 (demoMode: true): JA/EN x 390x844 & 1440x900
  const viewports = [
    { width: 390, height: 844, isMobile: true, hasTouch: true },
    { width: 1440, height: 900, isMobile: false, hasTouch: false },
  ] as const;

  for (const lang of ["ja", "en"] as const) {
    for (const vp of viewports) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: lang === "ja" ? "ja-JP" : "en-US",
        reducedMotion: "reduce",
        serviceWorkers: "block",
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
      });
      await ctx.addInitScript((code) => localStorage.setItem("swipedeck.lang", code), lang);
      const page = await ctx.newPage();
      page.setDefaultTimeout(12_000);

      const demoShareRequests: string[] = [];
      const badResponses: string[] = [];
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];

      page.on("request", (req) => {
        if (req.url().includes("/api/demo-share")) demoShareRequests.push(`${req.method()} ${req.url()}`);
      });
      page.on("response", (res) => {
        if (res.status() >= 400) badResponses.push(`${res.status()} ${res.url()}`);
      });
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => pageErrors.push(err.message));

      try {
        await page.goto(demoBase, { waitUntil: "load" });
        await page.waitForFunction(() => document.body.dataset.ready === "1");

        await page.locator("[data-testid=open-settings-btn]").click();
        await page.waitForSelector("#settingsBackdrop:not([hidden])");

        const qrSummary = page.locator("[data-testid=settings-qr-guide-summary]");
        await qrSummary.scrollIntoViewIfNeeded();
        await qrSummary.click();
        await page.waitForSelector("[data-testid=settings-qr-svg] svg.qr-svg");

        // Guest demo tab and the redundant 1-tab switcher are hidden; Live QR panel is visible
        assert.equal(await page.locator("[data-testid=qr-tabs]").isVisible(), false, `${lang} ${vp.width}: #qrTabs must be hidden`);
        assert.equal(await page.locator("[data-testid=qr-tab-demo]").isVisible(), false, `${lang} ${vp.width}: #qrTabDemo must be hidden`);
        assert.equal(await page.locator("[data-testid=qr-panel-demo]").isVisible(), false, `${lang} ${vp.width}: #qrPanelDemo must be hidden`);
        assert.equal(await page.locator("[data-testid=qr-panel-live]").isVisible(), true, `${lang} ${vp.width}: #qrPanelLive must be visible`);
        assert.equal(await page.locator("[data-testid=settings-qr-svg] svg.qr-svg").isVisible(), true, `${lang} ${vp.width}: live QR SVG must be visible`);
        assert.equal(await page.textContent("[data-testid=settings-qr-url]"), demoBase, `${lang} ${vp.width}: live QR URL matches origin`);

        const hiddenFlags = await page.evaluate(() => ({
          tabsHidden: document.getElementById("qrTabs")?.hidden ?? false,
          demoTabHidden: document.getElementById("qrTabDemo")?.hidden ?? false,
          demoPanelHidden: document.getElementById("qrPanelDemo")?.hidden ?? false,
          livePanelHidden: document.getElementById("qrPanelLive")?.hidden ?? true,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          sheetOverflow:
            (document.getElementById("settingsSheet")?.scrollWidth ?? 0) -
            (document.getElementById("settingsSheet")?.clientWidth ?? 0),
        }));
        assert.equal(hiddenFlags.tabsHidden, true, `${lang} ${vp.width}: #qrTabs.hidden`);
        assert.equal(hiddenFlags.demoTabHidden, true, `${lang} ${vp.width}: #qrTabDemo.hidden`);
        assert.equal(hiddenFlags.demoPanelHidden, true, `${lang} ${vp.width}: #qrPanelDemo.hidden`);
        assert.equal(hiddenFlags.livePanelHidden, false, `${lang} ${vp.width}: #qrPanelLive.hidden`);
        assert.ok(hiddenFlags.docOverflow <= 0, `${lang} ${vp.width}: doc horizontal overflow ${hiddenFlags.docOverflow}px`);
        assert.ok(hiddenFlags.sheetOverflow <= 0, `${lang} ${vp.width}: settings sheet overflow ${hiddenFlags.sheetOverflow}px`);

        // Switching language while open must preserve hidden state and emit zero /api/demo-share requests
        const otherLang = lang === "ja" ? "en" : "ja";
        await page.locator(`[data-lang-opt="${otherLang}"]`).click();
        await page.waitForTimeout(100);
        assert.equal(await page.locator("[data-testid=qr-tabs]").isVisible(), false, `${lang}->${otherLang} ${vp.width}: #qrTabs stays hidden`);
        assert.equal(await page.locator("[data-testid=qr-tab-demo]").isVisible(), false, `${lang}->${otherLang} ${vp.width}: #qrTabDemo stays hidden`);

        assert.deepEqual(demoShareRequests, [], `${lang} ${vp.width}: zero /api/demo-share/* requests`);
        assert.deepEqual(badResponses, [], `${lang} ${vp.width}: zero HTTP 4xx/5xx responses`);
        assert.deepEqual(consoleErrors, [], `${lang} ${vp.width}: zero console errors`);
        assert.deepEqual(pageErrors, [], `${lang} ${vp.width}: zero page errors`);
      } finally {
        await ctx.close();
      }
    }
  }

  // Server-side defense-in-depth: direct GET /api/demo-share/status on demo server still returns 403
  const directRes = await fetch(`${demoBase}/api/demo-share/status`);
  assert.equal(directRes.status, 403, `demo server direct GET /api/demo-share/status must stay 403 (got ${directRes.status})`);
  assert.equal(((await directRes.json()) as { code: string }).code, "demo_share_disabled");

  // 2. SWIPEDUCK_DEMO=0 (demoMode: false): 2 tabs visible, Guest demo status HTTP 200, start/stop intact
  const liveCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    reducedMotion: "reduce",
    serviceWorkers: "block",
    isMobile: true,
    hasTouch: true,
  });
  await liveCtx.addInitScript(() => localStorage.setItem("swipedeck.lang", "ja"));
  const livePage = await liveCtx.newPage();
  livePage.setDefaultTimeout(12_000);

  const liveStatusResponses: number[] = [];
  const liveBadResponses: string[] = [];
  const liveConsoleErrors: string[] = [];
  const livePageErrors: string[] = [];

  livePage.on("response", (res) => {
    if (res.url().endsWith("/api/demo-share/status")) liveStatusResponses.push(res.status());
    if (res.status() >= 400) liveBadResponses.push(`${res.status()} ${res.url()}`);
  });
  livePage.on("console", (msg) => {
    if (msg.type() === "error") liveConsoleErrors.push(msg.text());
  });
  livePage.on("pageerror", (err) => livePageErrors.push(err.message));

  try {
    await livePage.goto(liveBase, { waitUntil: "load" });
    await livePage.waitForFunction(() => document.body.dataset.ready === "1");

    await livePage.locator("[data-testid=open-settings-btn]").click();
    await livePage.waitForSelector("#settingsBackdrop:not([hidden])");
    await livePage.locator("[data-testid=settings-qr-guide-summary]").click();
    await livePage.waitForSelector("[data-testid=settings-qr-svg] svg.qr-svg");

    assert.equal(await livePage.locator("[data-testid=qr-tabs]").isVisible(), true, "live: #qrTabs visible");
    assert.equal(await livePage.locator("[data-testid=qr-tab-live]").isVisible(), true, "live: #qrTabLive visible");
    assert.equal(await livePage.locator("[data-testid=qr-tab-demo]").isVisible(), true, "live: #qrTabDemo visible");
    assert.equal(await livePage.locator("[data-testid=qr-panel-live]").isVisible(), true, "live: #qrPanelLive visible");

    const [statusRes] = await Promise.all([
      livePage.waitForResponse((r) => r.url().endsWith("/api/demo-share/status")),
      livePage.locator("[data-testid=qr-tab-demo]").click(),
    ]);
    assert.equal(statusRes.status(), 200, `live: expected /api/demo-share/status HTTP 200 (got ${statusRes.status()})`);
    await livePage.waitForSelector("[data-testid=qr-panel-demo]:not([hidden])");
    await livePage.waitForSelector("[data-testid=qr-demo-start]:not([disabled])");
    assert.ok(liveStatusResponses.includes(200), `live: expected /api/demo-share/status HTTP 200 (got ${JSON.stringify(liveStatusResponses)})`);

    await livePage.locator("[data-testid=qr-demo-start]").click();
    await livePage.waitForSelector("[data-testid=qr-demo-active]:not([hidden])");
    await livePage.waitForSelector("[data-testid=qr-demo-svg] svg.qr-svg");

    await livePage.locator("[data-testid=qr-demo-stop]").click();
    await livePage.waitForSelector("[data-testid=qr-demo-idle]:not([hidden])");
    assert.equal(liveSrv.app.demoShare?.status().active, false, "live: guest demo stopped cleanly");

    assert.deepEqual(liveBadResponses, [], "live: zero HTTP 4xx/5xx responses");
    assert.deepEqual(liveConsoleErrors, [], "live: zero console errors");
    assert.deepEqual(livePageErrors, [], "live: zero page errors");
  } finally {
    await liveCtx.close();
  }

  // 3. Delayed startup (2s delay on /api/health & /api/queue), opening Settings -> Connection -> QR
  //    immediately after DOMContentLoaded without waiting for ready:
  //    3a. Demo server: #qrTabs / #qrTabDemo stay hidden throughout, 0 /api/demo-share/* requests (0 HTTP 403)
  const delayDemoCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    reducedMotion: "reduce",
    serviceWorkers: "block",
    isMobile: true,
    hasTouch: true,
  });
  await delayDemoCtx.addInitScript(() => localStorage.setItem("swipedeck.lang", "ja"));
  const delayDemoPage = await delayDemoCtx.newPage();
  delayDemoPage.setDefaultTimeout(12_000);

  const liveOnly = (url: string) => /\/api\/(demo-share|agent-tokens)(?:[/?]|$)/.test(url);
  const delayDemoRequests: string[] = [];
  const delayDemoBadRes: string[] = [];
  const delayDemoPageErrs: string[] = [];
  let demoHealthSettled = false;

  await delayDemoPage.route("**/api/health*", async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue().catch(() => {});
  });
  await delayDemoPage.route("**/api/queue*", async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue().catch(() => {});
  });
  delayDemoPage.on("request", (req) => {
    if (liveOnly(req.url())) delayDemoRequests.push(`${req.method()} ${req.url()}`);
  });
  delayDemoPage.on("response", (res) => {
    if (res.url().includes("/api/health")) demoHealthSettled = true;
    if (res.status() >= 400) delayDemoBadRes.push(`${res.status()} ${res.url()}`);
  });
  delayDemoPage.on("pageerror", (err) => delayDemoPageErrs.push(err.message));

  try {
    await delayDemoPage.goto(demoBase, { waitUntil: "domcontentloaded" });
    await delayDemoPage.locator("[data-testid=open-settings-btn]").click();
    await delayDemoPage.waitForSelector("#settingsBackdrop:not([hidden])");
    const qrSummary = delayDemoPage.locator("[data-testid=settings-qr-guide-summary]");
    await qrSummary.scrollIntoViewIfNeeded();
    await qrSummary.click();
    await delayDemoPage.waitForSelector("#settingsQrGuide[open]");

    // Confirm we actually inspected before delayed /api/health and /api/queue settled
    assert.equal(demoHealthSettled, false, "delayed-demo: must inspect before /api/health settles");
    assert.notEqual(
      await delayDemoPage.evaluate(() => document.body.dataset.ready ?? null),
      "1",
      "delayed-demo: must inspect before document.body.dataset.ready=1",
    );
    assert.equal(await delayDemoPage.locator("[data-testid=qr-tabs]").isVisible(), false, "delayed-demo (before health): #qrTabs hidden");
    assert.equal(await delayDemoPage.locator("[data-testid=qr-tab-demo]").isVisible(), false, "delayed-demo (before health): #qrTabDemo hidden");
    assert.equal(await delayDemoPage.locator("[data-testid=qr-panel-demo]").isVisible(), false, "delayed-demo (before health): #qrPanelDemo hidden");
    assert.equal(await delayDemoPage.locator("[data-testid=qr-panel-live]").isVisible(), true, "delayed-demo (before health): #qrPanelLive visible");

    // Even programmatic click/keydown on hidden tab controls during startup delay must emit 0 requests
    await delayDemoPage.evaluate(() => {
      document.getElementById("qrTabDemo")?.click();
      document.getElementById("qrTabs")?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    // Expanding the token panel has its own list refresh, independent of opening settings.
    await delayDemoPage.locator("[data-testid=settings-agent-tokens-summary]").click();
    await delayDemoPage.waitForSelector("#settingsAgentTokens[open]");
    await delayDemoPage.waitForTimeout(100);
    assert.equal(demoHealthSettled, false, "delayed-demo: token panel opened before health");
    assert.deepEqual(delayDemoRequests, [], "delayed-demo (during delay): zero live-only requests");

    // Wait for delayed /api/health and /api/queue to settle, verify hidden state holds
    await delayDemoPage.waitForFunction(() => document.body.dataset.ready === "1");
    await delayDemoPage.waitForSelector("[data-testid=settings-qr-svg] svg.qr-svg");
    await delayDemoPage.waitForSelector("#settingsStatus:not([aria-busy])", { state: "attached" });
    assert.equal(demoHealthSettled, true, "delayed-demo: /api/health settled");
    assert.equal(await delayDemoPage.locator("[data-testid=qr-tabs]").isVisible(), false, "delayed-demo (after health): #qrTabs stays hidden");
    assert.equal(await delayDemoPage.locator("[data-testid=qr-tab-demo]").isVisible(), false, "delayed-demo (after health): #qrTabDemo stays hidden");
    assert.equal(await delayDemoPage.locator("[data-testid=qr-panel-demo]").isVisible(), false, "delayed-demo (after health): #qrPanelDemo stays hidden");
    assert.deepEqual(delayDemoRequests, [], "delayed-demo: zero live-only requests total");
    assert.deepEqual(delayDemoBadRes, [], "delayed-demo: zero HTTP 4xx/5xx responses");
    assert.deepEqual(delayDemoPageErrs, [], "delayed-demo: zero page errors");
  } finally {
    await delayDemoPage.unrouteAll({ behavior: "ignoreErrors" });
    await delayDemoCtx.close();
  }

  //    3b. Live server with 2s delay on /api/health & /api/queue:
  //        hidden while unconfirmed -> 2 tabs appear after delay resolves -> Guest demo tab HTTP 200
  const delayLiveCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    reducedMotion: "reduce",
    serviceWorkers: "block",
    isMobile: true,
    hasTouch: true,
  });
  await delayLiveCtx.addInitScript(() => localStorage.setItem("swipedeck.lang", "ja"));
  const delayLivePage = await delayLiveCtx.newPage();
  delayLivePage.setDefaultTimeout(12_000);

  const delayLiveRequestsBeforeHealth: string[] = [];
  const delayLiveBadRes: string[] = [];
  const delayLiveConsoleErrs: string[] = [];
  const delayLivePageErrs: string[] = [];
  const liveHealth: Response[] = [];
  const tokenResponses: number[] = [];

  await delayLivePage.route("**/api/health*", async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue().catch(() => {});
  });
  await delayLivePage.route("**/api/queue*", async (route) => {
    await new Promise((r) => setTimeout(r, 2000));
    await route.continue().catch(() => {});
  });
  delayLivePage.on("request", (req) => {
    if (!liveHealth.length && liveOnly(req.url())) {
      delayLiveRequestsBeforeHealth.push(`${req.method()} ${req.url()}`);
    }
  });
  delayLivePage.on("response", (res) => {
    if (res.url().includes("/api/health")) liveHealth.push(res);
    if (res.request().method() === "GET" && res.url().endsWith("/api/agent-tokens")) tokenResponses.push(res.status());
    if (res.status() >= 400) delayLiveBadRes.push(`${res.status()} ${res.url()}`);
  });
  delayLivePage.on("console", (msg) => {
    if (msg.type() === "error") delayLiveConsoleErrs.push(msg.text());
  });
  delayLivePage.on("pageerror", (err) => delayLivePageErrs.push(err.message));

  try {
    await delayLivePage.goto(liveBase, { waitUntil: "domcontentloaded" });
    await delayLivePage.locator("[data-testid=open-settings-btn]").click();
    await delayLivePage.waitForSelector("#settingsBackdrop:not([hidden])");
    const qrSummary = delayLivePage.locator("[data-testid=settings-qr-guide-summary]");
    await qrSummary.scrollIntoViewIfNeeded();
    await qrSummary.click();
    await delayLivePage.waitForSelector("#settingsQrGuide[open]");

    // Fail-closed while /api/health is still delayed
    assert.equal(liveHealth.length, 0, "delayed-live: must inspect before /api/health settles");
    assert.equal(await delayLivePage.locator("[data-testid=qr-tabs]").isVisible(), false, "delayed-live (before health): #qrTabs fail-closed hidden");
    assert.equal(await delayLivePage.locator("[data-testid=qr-tab-demo]").isVisible(), false, "delayed-live (before health): #qrTabDemo fail-closed hidden");
    assert.deepEqual(delayLiveRequestsBeforeHealth, [], "delayed-live (before health): zero live-only requests");

    // Once delayed /api/health resolves with demoMode=false, 2 tabs appear and Guest demo returns HTTP 200
    await Promise.all([
      delayLivePage.waitForResponse((r) => r.request().method() === "GET" && r.url().endsWith("/api/agent-tokens")),
      delayLivePage.waitForSelector("[data-testid=qr-tabs]:not([hidden])"),
      delayLivePage.waitForFunction(() => document.body.dataset.ready === "1"),
      delayLivePage.waitForSelector("#settingsStatus:not([aria-busy])", { state: "attached" }),
    ]);
    assert.ok(liveHealth.length, "delayed-live: /api/health settled");
    assert.equal((await liveHealth[0]!.json()).demoMode, false);
    assert.deepEqual(delayLiveRequestsBeforeHealth, [], "delayed-live: no live-only requests before health");
    assert.deepEqual(tokenResponses, [200], "delayed-live: one GET /api/agent-tokens after health");
    assert.equal(await delayLivePage.locator("[data-testid=qr-tabs]").isVisible(), true, "delayed-live (after health): #qrTabs visible");
    assert.equal(await delayLivePage.locator("[data-testid=qr-tab-live]").isVisible(), true, "delayed-live (after health): #qrTabLive visible");
    assert.equal(await delayLivePage.locator("[data-testid=qr-tab-demo]").isVisible(), true, "delayed-live (after health): #qrTabDemo visible");

    const [delayedStatusRes] = await Promise.all([
      delayLivePage.waitForResponse((r) => r.request().method() === "GET" && r.url().endsWith("/api/demo-share/status")),
      delayLivePage.locator("[data-testid=qr-tab-demo]").click(),
    ]);
    assert.equal(delayedStatusRes.status(), 200, `delayed-live: /api/demo-share/status expected HTTP 200 (got ${delayedStatusRes.status()})`);
    await delayLivePage.waitForSelector("[data-testid=qr-panel-demo]:not([hidden])");
    await delayLivePage.waitForSelector("[data-testid=qr-demo-start]:not([disabled])");
    assert.deepEqual(delayLiveBadRes, [], "delayed-live: zero HTTP 4xx/5xx responses");
    assert.deepEqual(delayLiveConsoleErrs, [], "delayed-live: zero console errors");
    assert.deepEqual(delayLivePageErrs, [], "delayed-live: zero page errors");
  } finally {
    await delayLivePage.unrouteAll({ behavior: "ignoreErrors" });
    await delayLiveCtx.close();
  }

  console.log("PASS demo-share-tab-hide: demoMode=true hides tab+switcher with 0 /api/demo-share requests (JA/EN x 390/1440, 0px overflow); delayed-startup fail-closed verified for demo (0 live-only requests) and live (2 tabs, tokens + share status GET 200 after health), 0 HTTP 4xx/5xx in both; server 403 preserved.");
} finally {
  liveSrv.app.demoShare?.stop();
  liveSrv.app.events.closeAll();
  demoSrv.app.events.closeAll();
  await browser.close();
  void liveSrv.server.stop(true);
  void demoSrv.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
