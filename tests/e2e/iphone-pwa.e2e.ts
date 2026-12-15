// iPhone geometry and Web Push enrollment. The browser sees only the app's
// synthetic queue. No APNs traffic, real inbox, installed bots or real profiles.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium, type Page } from "playwright-core";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME");
const browser = await chromium.launch({ executablePath, headless: true });
const origin = "https://inbox.example.test";
const errors: string[] = [];
let delivered = 0;
const examples = join(import.meta.dir, "../../assets");
const app = createApp({
  publicUrl: origin,
  allowedHosts: ["127.0.0.1", "inbox.example.test"],
  providers: "inbox",
  demoMode: false,
  liveEnabled: true,
  inboxToken: randomUUID(),
  inboxStorePath: null,
  historyStorePath: null,
  chatReadStatePath: null,
  lexiconPath: null,
  demoShareEnabled: false,
  mediaPolicy: { roots: [examples], denied: [] },
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  webPush: {
    path: null,
    subject: "mailto:operator@example.test",
    send: async (req) => {
      delivered++;
      assert.equal(req.body, null);
      return new Response(null, { status: 201 });
    },
  },
});
assert(app.selfTest.ok, JSON.stringify(app.selfTest.checks));
const ask = (extra = "") =>
  app.inbox!.create({
    agent: "Codex",
    title: "通信設定の確認",
    session: "iPhone",
    question: "再試行の設定が競合しています。どちらを優先しますか？" + extra,
    stopped: "短い切断には再試行、長い処理にはタイムアウトの延長が有効です。",
    media: [{ path: join(examples, "hero-banner-light.png"), name: "画面の比較.png" }],
    terms: [{ word: "ETag", note: "同時編集による上書きを防ぎます。" }],
    options: [
      { label: "短い切断の再試行を優先", effect: "一度のタイムアウトは15秒のままです。" },
      { label: "タイムアウトを延長", effect: "再試行を1回にします。" },
      { label: "全体を90秒に制限", effect: "残り時間で再試行を判断します。" },
      { label: "変更を保留して計測", effect: "現状の応答時間を調べます。" },
    ],
  });

async function phone(installed: boolean) {
  const p = await browser.newPage({
    locale: "ja-JP",
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 746 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(7000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/*", async (route) => {
    const r = route.request(),
      u = new URL(r.url());
    if (u.origin !== origin) {
      errors.push("unexpected request to " + u.origin);
      return route.abort();
    }
    if (u.pathname === "/api/events")
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: ": fixture\n\n" });
    const headers = new Headers(r.headers());
    headers.set("host", u.host);
    const response = await app.fetch(new Request(u, { method: r.method(), headers, body: r.postData() ?? undefined }));
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await p.addInitScript((home: boolean) => {
    Object.defineProperty(navigator, "standalone", { value: home });
    Object.defineProperty(window, "Notification", { value: { permission: "default" } });
    let current: { endpoint: string; options: PushSubscriptionOptions; unsubscribe: () => Promise<boolean> } | null =
      null;
    const registration = {
      active: true,
      pushManager: {
        getSubscription: async () => current,
        subscribe: async (options: PushSubscriptionOptions) => {
          if (!navigator.userActivation.isActive || !options.userVisibleOnly || !options.applicationServerKey)
            throw Error("missing user gesture or server key");
          if (current) throw Error("duplicate subscription");
          current = {
            endpoint: "https://web.push.apple.com/mock-browser",
            options,
            unsubscribe: async () => {
              current = null;
              return true;
            },
          };
          return current;
        },
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        register: async () => registration,
        getRegistration: async () => registration,
        addEventListener: () => {},
      },
    });
  }, installed);
  return p;
}

async function render(p: Page, theme: string) {
  const url = origin + "/?theme=" + theme;
  await p.goto(url, { waitUntil: "domcontentloaded" });
  await p.waitForSelector("body[data-ready] #card .opts");
  await p.evaluate(async () => {
    document.documentElement.style.setProperty("--sat", "47px");
    await document.fonts.ready;
    window.dispatchEvent(new Event("resize"));
  });
  assert.equal(p.url(), url);
  assert.match(await p.title(), /swipedeck/i);
}

try {
  ask();
  const p = await phone(true);
  for (const theme of ["standard", "onair", "mist"]) {
    await render(p, theme);
    const rects = await p.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll")!.getBoundingClientRect();
      return [...document.querySelectorAll("#card .direction-set .opt")].map((e) => {
        const r = e.getBoundingClientRect();
        return { height: r.height, visible: r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1 };
      });
    });
    assert.equal(rects.length, 4);
    assert(
      rects.every((r) => r.visible && r.height >= 44),
      theme + JSON.stringify(rects),
    );
    console.log(theme, "all four choices visible");
    const terms = p.locator("#card .terms-toggle");
    await terms.tap();
    assert(await p.locator("#activeTerms").isVisible());
    // The expanded definition list must follow its toggle. With a long
    // glossary the opposite order puts the close control below the fold.
    assert(
      await terms.evaluate((button) => {
        const list = document.querySelector<HTMLElement>("#card #activeTerms")!;
        return button.getBoundingClientRect().bottom <= list.getBoundingClientRect().top + 1;
      }),
      theme + ": glossary must open below its button",
    );
    await terms.tap();
    assert(await p.locator("#activeTerms").isHidden());
    await p.locator('[data-testid="opt-down"]').tap();
    assert(await p.locator('[data-testid="opt-down"]').evaluate((e) => e.classList.contains("is-selected")));
    assert.equal(app.inbox!.pendingCount, 1);
  }
  await p.setViewportSize({ width: 320, height: 500 });
  await p.waitForSelector('#card[data-overflow="true"] .card-scroll');
  await p.locator('[data-testid="opt-down"]').scrollIntoViewIfNeeded();
  assert(await p.locator("#card .card-scroll").evaluate((e) => e.scrollTop > 0));
  assert.equal(app.inbox!.pendingCount, 1);
  await p.setViewportSize({ width: 390, height: 746 });
  await p.locator("#openSettings").tap();
  const toggle = p.locator("#settingsNotify");
  await p.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
  await p.waitForSelector("#settingsNotify:enabled");
  assert.equal(app.webPush?.active, false);
  await toggle.tap();
  await p.waitForSelector('#settingsNotify[aria-checked="true"]');
  assert.equal(app.webPush?.active, true);
  // Reopening settings must reuse the same grant, and never duplicate delivery.
  await p.locator("#settingsClose").tap();
  await p.locator("#openSettings").tap();
  await p.locator("#phonePushHint").filter({ hasText: "新しい質問が届くと通知します" }).waitFor();
  ask(" 2");
  assert.equal(delivered, 1);
  await toggle.tap();
  await p.waitForSelector('#settingsNotify[aria-checked="false"]');
  assert.equal(app.webPush?.active, false);
  await p.close();

  const tab = await phone(false);
  await render(tab, "onair");
  await tab.locator("#openSettings").tap();
  await tab
    .getByText(/Safariの共有メニュー/)
    .first()
    .waitFor();
  assert(await tab.locator("#settingsNotify").isDisabled());
  await tab.locator("#settingsQrGuide summary").tap();
  await tab.locator("#settingsQrSvg[data-state=ready] svg").waitFor();
  assert.equal(await tab.locator("#settingsQrUrl").innerText(), origin);
  await tab.locator("#qrIphone").filter({ hasText: "ホーム画面に追加" }).waitFor();
  assert.equal(delivered, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS iPhone: 4 choices, terms, scroll, private QR, home-screen help, opt-in, reopen, opt-out (simulated push service)",
  );
} finally {
  app.webPush?.dispose();
  app.events.closeAll();
  await browser.close();
}
