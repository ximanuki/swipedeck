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
import { chromium } from "playwright-core";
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

  console.log("PASS demo-share-tab-hide: demoMode=true hides tab+switcher with 0 /api/demo-share requests (JA/EN x 390/1440, 0px overflow); demoMode=false keeps 2-tab Guest demo share HTTP 200 intact; server 403 preserved.");
} finally {
  liveSrv.app.demoShare?.stop();
  liveSrv.app.events.closeAll();
  demoSrv.app.events.closeAll();
  await browser.close();
  void liveSrv.server.stop(true);
  void demoSrv.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
