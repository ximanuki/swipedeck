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
const deliveries: Request[] = [];
let registrationOffline = false;
// Simulated server answers for the polish checks (P2-1, P2-2, P2-5).
let refusePush: "" | "push_origin" | "push_limit" = "";
let serverPushOff = false;
const registrationWrites: boolean[] = [];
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
      deliveries.push(req);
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

type PhoneMock = { home: boolean; enrolled?: boolean; lateWorker?: boolean };
async function phone(installed: boolean | PhoneMock, viewport = { width: 390, height: 746 }) {
  const mock: PhoneMock = typeof installed === "boolean" ? { home: installed } : installed;
  const p = await browser.newPage({
    locale: "ja-JP",
    hasTouch: true,
    isMobile: true,
    viewport,
    deviceScaleFactor: 2,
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
    if (u.pathname === "/api/web-push") {
      registrationWrites.push(r.postDataJSON().enabled);
      if (registrationOffline) {
        return route.fulfill({ status: 503, json: { ok: false, code: "push_store" } });
      }
      if (refusePush) {
        const status = refusePush === "push_origin" ? 403 : 409;
        return route.fulfill({ status, json: { ok: false, code: refusePush, error: refusePush } });
      }
    }
    if (u.pathname === "/api/health" && serverPushOff) {
      const health = await (await app.fetch(new Request(u, { headers: { host: u.host } }))).json();
      delete health.webPushKey;
      return route.fulfill({ status: 200, json: health });
    }
    const headers = new Headers(r.headers());
    headers.set("host", u.host);
    const response = await app.fetch(new Request(u, { method: r.method(), headers, body: r.postData() ?? undefined }));
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await p.addInitScript(({ home, enrolled, lateWorker }: PhoneMock) => {
    if (enrolled) sessionStorage.setItem("mock-enrolled", "yes");
    Object.defineProperty(navigator, "standalone", { value: home });
    Object.defineProperty(window, "Notification", { value: { permission: "default" } });
    function restore(options: PushSubscriptionOptions) {
      return {
        endpoint: "https://web.push.apple.com/mock-browser",
        options,
        unsubscribe: async () => {
          sessionStorage.removeItem("mock-enrolled");
          current = null;
          return true;
        },
      };
    }
    let current: ReturnType<typeof restore> | null = sessionStorage.getItem("mock-enrolled")
      ? restore({ userVisibleOnly: true, applicationServerKey: null })
      : null;
    const registration = {
      active: lateWorker ? null : (true as true | null),
      pushManager: {
        getSubscription: async () => current,
        subscribe: async (options: PushSubscriptionOptions) => {
          if (!navigator.userActivation.isActive || !options.userVisibleOnly || !options.applicationServerKey)
            throw Error("missing user gesture or server key");
          if (current) throw Error("duplicate subscription");
          sessionStorage.setItem("mock-enrolled", "yes");
          current = restore(options);
          return current;
        },
      },
    };
    // A first launch or an update: the worker activates a moment later and
    // only `ready` reports it. getRegistration() still has no active worker.
    const ready = new Promise((resolve) => {
      if (!lateWorker) return resolve(registration);
      setTimeout(() => {
        registration.active = true;
        (window as unknown as { lateWorkerActivated: boolean }).lateWorkerActivated = true;
        resolve(registration);
      }, 1200);
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: Object.assign(new EventTarget(), {
        register: async () => registration,
        getRegistration: async () => (lateWorker ? { ...registration, active: null } : registration),
        ready,
      }),
    });
  }, mock);
  return p;
}

async function render(p: Page, theme: string) {
  const url = origin + "/?theme=" + theme;
  await p.goto(url, { waitUntil: "domcontentloaded" });
  await p.waitForSelector("body[data-ready] #card .opts");
  const inset = await p.evaluate(async () => {
    const app = document.getElementById("app")!;
    // Resolve the pre-change style so a CSS transition is observable.
    void app.offsetHeight;
    document.documentElement.style.setProperty("--sat", "47px");
    const immediate = getComputedStyle(app).paddingTop;
    await document.fonts.ready;
    window.dispatchEvent(new Event("resize"));
    return immediate;
  });
  assert.equal(inset, "47px", "the safe-area inset must not animate under reduced motion");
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
    // P2-10: a centered 44px tap track like the 原文 pill, not the 34–40px visible box.
    const termHits = await terms.evaluate((b) => {
      const r = b.getBoundingClientRect();
      const cx = r.left + Math.min(r.width / 2, 22), cy = r.top + r.height / 2;
      return { h: r.height, hits: [-21.5, -18, 0, 18, 21.5].map((dy) => b.contains(document.elementFromPoint(cx, cy + dy))) };
    });
    assert(termHits.hits.every(Boolean), theme + ": glossary toggle needs a 44px tap track " + JSON.stringify(termHits));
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
  async function observeWrite(action: () => Promise<unknown>, status: number) {
    const [response] = await Promise.all([
      p.waitForResponse((r) => new URL(r.url()).pathname === "/api/web-push"),
      action(),
    ]);
    assert.equal(response.status(), status);
    await response.finished();
  }
  const toggle = p.locator("#settingsNotify");
  await p.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
  await p.waitForSelector("#settingsNotify:enabled");
  assert.equal(app.webPush?.active, false);
  await observeWrite(() => toggle.tap(), 200);
  await p.waitForSelector('#settingsNotify:enabled[aria-checked="true"]');
  assert.equal(app.webPush?.active, true);
  // Reopening settings must reuse the same grant, and never duplicate delivery.
  await p.locator("#settingsClose").tap();
  await observeWrite(() => p.locator("#openSettings").tap(), 200);
  await p.waitForSelector('#settingsNotify:enabled[aria-checked="true"]');
  await p.locator("#phonePushHint").filter({ hasText: "新しい質問が届くと通知します" }).waitFor();
  ask(" 2");
  assert.equal(deliveries.length, 1);
  // Assert outside of the send callback: WebPush catches transport exceptions.
  assert.equal(deliveries[0]!.body, null);

  const workerClick = async (sender: string) =>
    p.evaluate((source) => {
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "swipedeck:open-inbox" },
          origin: source,
        }),
      );
    }, sender);
  await workerClick("https://another.example.test");
  assert(await p.locator("#settingsBackdrop").isVisible());
  await workerClick(origin);
  const opened = await p.locator("#settingsBackdrop").isHidden();
  assert(opened, "Notification tap should show the inbox when settings is open");
  assert.equal(app.inbox!.pendingCount, 2);

  // A failed resync cannot turn a live subscription into a disabled OFF switch.
  registrationOffline = true;
  await observeWrite(() => p.locator("#openSettings").tap(), 503);
  await p.waitForFunction(() => document.getElementById("phonePushHint")?.textContent?.includes("確認できません"));
  const canCancel = (await toggle.isEnabled()) && (await toggle.getAttribute("aria-checked")) === "true";
  console.log(
    "Notification tap revealed inbox:",
    opened,
    "Active subscription can be revoked after sync error:",
    canCancel,
  );
  assert(canCancel, "Allow opt-out while the server cannot confirm an existing subscription");
  await observeWrite(() => toggle.tap(), 503);
  await p.locator("#phonePushHint").filter({ hasText: "解除" }).waitFor();
  assert.equal(app.webPush!.active, true);
  const beforeRetry = registrationWrites.length;
  // Keep the browser grant until server removal is confirmed. Reload while
  // offline, then reconnect without accidentally re-enabling or prompting.
  await observeWrite(() => p.reload(), 503);
  registrationOffline = false;
  await observeWrite(() => p.evaluate(() => window.dispatchEvent(new Event("online"))), 200);
  await p.waitForFunction(() => sessionStorage.getItem("mock-enrolled") === null);
  assert.deepEqual(registrationWrites.slice(beforeRetry), [false, false]);
  assert.equal(app.webPush!.active, false);
  await p.locator("#openSettings").tap();
  await p.waitForSelector('#settingsNotify:enabled[aria-checked="false"]');
  await toggle.tap();
  await p.waitForSelector('#settingsNotify:enabled[aria-checked="true"]');
  assert.equal(app.webPush?.active, true);
  await toggle.tap();
  await p.waitForSelector('#settingsNotify:enabled[aria-checked="false"]');
  assert.equal(app.webPush?.active, false);
  // A notification must not dismiss an editor or send an in-progress reply.
  await p.locator("#settingsClose").tap();
  await p.locator("#openNoteDock").tap();
  const comment = p.locator("#commentInput");
  await comment.fill("計測結果も記録してください");
  await Promise.all([
    p.waitForResponse((r) => new URL(r.url()).pathname === "/api/queue"),
    workerClick(origin),
  ]);
  assert(await comment.isVisible());
  assert.equal(await comment.inputValue(), "計測結果も記録してください");
  assert.equal(app.inbox!.pendingCount, 2);
  await p.close();

  // P1-1: iOS zooms on focus below 16px. Scan every typed control at iPhone sizes.
  const scanInputs = (page: Page) =>
    page.evaluate(() => {
      const skip = new Set(["checkbox", "radio", "range", "color", "file", "button", "submit", "reset", "image", "hidden"]);
      // Controls the app creates later (clarify terms, lexicon rows, rename fields, selects) share the rule.
      const probe = document.createElement("div");
      const search = Object.assign(document.createElement("input"), { type: "search" });
      probe.append(document.createElement("input"), search, document.createElement("textarea"), document.createElement("select"));
      document.body.append(probe);
      const all = [...document.querySelectorAll<HTMLElement>("input, textarea, select")].filter(
        (e) => !(e instanceof HTMLInputElement) || !skip.has(e.type),
      );
      const rows = all.map((e) => ({ id: e.id || e.getAttribute("data-testid") || e.className || e.tagName, px: parseFloat(getComputedStyle(e).fontSize) }));
      probe.remove();
      return { count: rows.length, small: rows.filter((r) => !(r.px >= 16)) };
    });
  for (const vp of [
    { width: 390, height: 844 },
    { width: 375, height: 667 },
    { width: 844, height: 390 },
  ]) {
    const zp = await phone(true, vp);
    await render(zp, "standard");
    // Open the sheets that build inputs on demand.
    await zp.evaluate(() => document.getElementById("openClarify")?.click());
    await zp.locator("#termInput").waitFor({ state: "attached" });
    const scan = await scanInputs(zp);
    assert(scan.count >= 25, "expected the full set of typed controls, got " + scan.count);
    assert.deepEqual(scan.small, [], JSON.stringify(vp) + ": controls below 16px zoom iOS on focus");
    const meta = await zp.locator('meta[name="viewport"]').getAttribute("content");
    assert.doesNotMatch(meta ?? "", /maximum-scale|user-scalable\s*=\s*(no|0)/, "pinch zoom must stay available");
    console.log(JSON.stringify(vp), "all", scan.count, "typed controls >= 16px");
    await zp.close();
  }
  // Desktop keeps its compact type: the rule is scoped to phone widths.
  const desk = await phone(true, { width: 1280, height: 800 });
  await render(desk, "standard");
  assert.equal(await desk.locator("#termInput").evaluate((e) => getComputedStyle(e).fontSize), "14px");
  await desk.close();

  // P2-6: right after install or an update the worker activates late. Wait for it.
  const late = await phone({ home: true, lateWorker: true });
  await render(late, "standard");
  await late.locator("#openSettings").tap();
  await late.waitForSelector("#settingsNotify:enabled", { timeout: 6000 });
  assert(await late.evaluate(() => (window as unknown as { lateWorkerActivated?: boolean }).lateWorkerActivated === true));
  assert.doesNotMatch((await late.locator("#phonePushHint").innerText()) ?? "", /確認できません/);
  await late.close();

  // P2-1 / P2-2: a server refusal is explained and the unused grant is released.
  for (const [code, text] of [
    ["push_origin", "このアドレスからは通知を登録できません"],
    ["push_limit", "上限（20台）"],
  ] as const) {
    refusePush = code;
    const rp = await phone(true);
    await render(rp, "standard");
    await rp.locator("#openSettings").tap();
    await rp.waitForSelector("#settingsNotify:enabled");
    await Promise.all([rp.waitForResponse((r) => new URL(r.url()).pathname === "/api/web-push"), rp.locator("#settingsNotify").tap()]);
    await rp.locator("#phonePushHint").filter({ hasText: text }).waitFor();
    assert.equal(await rp.locator("#settingsNotify").getAttribute("aria-checked"), "false");
    assert.equal(await rp.evaluate(() => sessionStorage.getItem("mock-enrolled")), null, code + ": release the unused browser grant");
    await rp.close();
  }
  refusePush = "";

  // P2-5: device still enrolled, server Web Push turned off. Truthful OFF + disabled look + reason.
  serverPushOff = true;
  const off = await phone({ home: true, enrolled: true });
  await render(off, "standard");
  await off.locator("#openSettings").tap();
  await off.locator("#phonePushHint").filter({ hasText: "サーバー側で通知が無効" }).waitFor();
  const offState = await off.locator("#settingsNotify").evaluate((b) => ({
    checked: b.getAttribute("aria-checked"),
    disabled: (b as HTMLButtonElement).disabled,
    state: b.dataset.pushState,
    opacity: Number(getComputedStyle(b.querySelector(".st-switch-wrap")!).opacity),
    label: document.getElementById("settingsNotifyLabel")!.textContent,
  }));
  assert.deepEqual(
    { ...offState, opacity: offState.opacity < 0.6 },
    { checked: "false", disabled: true, state: "serverOff", opacity: true, label: "OFF" },
  );
  // The browser enrollment is kept so alerts resume when the server turns them back on.
  assert.equal(await off.evaluate(() => sessionStorage.getItem("mock-enrolled")), "yes");
  await off.close();
  serverPushOff = false;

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
  assert.doesNotMatch(await tab.locator("#qrPanelLive").innerText(), /Tailscale/);
  assert.match(await tab.locator("#qrLiveTailscaleNotice").innerText(), /共有しない/);
  await tab.locator("#qrIphone").filter({ hasText: "ホーム画面に追加" }).waitFor();
  assert.equal(deliveries.length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS iPhone: 4 choices, terms (44px track), scroll, 16px inputs at 390x844/375x667/844x390, late worker, refused origin/limit, server-off switch, private QR, home-screen help, opt-in, reopen, notification click, draft, recovery and opt-out (simulated push service)",
  );
} finally {
  app.webPush?.dispose();
  app.events.closeAll();
  await browser.close();
}
