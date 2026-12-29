// iPhone geometry and Web Push enrollment. The browser sees only the app's
// synthetic queue. No APNs traffic, real inbox, installed bots or real profiles.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium, type Page } from "playwright-core";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { BUILT_IN_QUICK_REPLIES } from "../../src/shared/quick-replies";
import { browserKeys, decryptAes128gcm } from "../unit/helpers/web-push";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless: true });
const origin = "https://inbox.example.test";
const errors: string[] = [];
const deliveries: Request[] = [];
let registrationOffline = false;
// Simulated server answers for the polish checks (P2-1, P2-2, P2-5).
let refusePush: "" | "push_origin" | "bad_origin" | "too_many_devices" = "";
let serverPushOff = false;
const registrationWrites: boolean[] = [];
// The subscription keys the simulated iPhone hands out (#411 PR3: payloads are encrypted to them).
const deviceKeys = browserKeys();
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
  // The hub's 2 s batching window is a product choice; the checks below want each arrival at once.
  notifyCoalesceMs: 0,
  notifySettingsPath: null,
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

type PhoneMock = { home: boolean; enrolled?: boolean; lateWorker?: boolean; permission?: NotificationPermission; keys?: { p256dh: string; auth: string } };
async function phone(installed: boolean | PhoneMock, viewport = { width: 390, height: 746 }, touch = true) {
  const mock: PhoneMock = typeof installed === "boolean" ? { home: installed } : installed;
  const p = await browser.newPage({
    locale: "ja-JP",
    hasTouch: touch,
    isMobile: touch,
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
        const status = refusePush === "too_many_devices" ? 409 : 403;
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
  await p.addInitScript(({ home, enrolled, lateWorker, permission, keys }: PhoneMock) => {
    if (enrolled) sessionStorage.setItem("mock-enrolled", "yes");
    Object.defineProperty(navigator, "standalone", { value: home });
    Object.defineProperty(window, "Notification", { value: { permission: permission ?? "default" } });
    function restore(options: PushSubscriptionOptions) {
      return {
        endpoint: "https://web.push.apple.com/mock-browser",
        options,
        toJSON: () => ({ endpoint: "https://web.push.apple.com/mock-browser", expirationTime: null, keys }),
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
  }, { ...mock, keys: { p256dh: deviceKeys.p256dh, auth: deviceKeys.auth } });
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
  assert.equal(await p.title(), "SwipeDuck");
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
  // The resize refits the card and may replace the option nodes: re-resolve
  // the option on every attempt instead of holding a stale element handle.
  await p.waitForFunction(() => {
    document.querySelector('#card [data-testid="opt-down"]')?.scrollIntoView({ block: "nearest" });
    return (document.querySelector<HTMLElement>("#card .card-scroll")?.scrollTop ?? 0) > 0;
  });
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
  await p.locator("#phonePushHint").filter({ hasText: "新しい質問や返信が届くと通知します" }).waitFor();
  const settle = async () => {
    await Bun.sleep(20);
    await app.webPush!.idle();
  };
  // Presence: while the app is on screen this device gets no push (the page shows the card itself).
  await p.waitForFunction(() => !!localStorage.getItem("swipedeck.push.id"));
  await Bun.sleep(100);
  ask(" 2");
  await settle();
  assert.equal(deliveries.length, 0, "no push to a device that is looking at the app");
  // Backgrounded (the app was closed or another app came forward): the next question is pushed.
  await Promise.all([
    p.waitForResponse((r) => new URL(r.url()).pathname === "/api/notify/presence" && r.request().postDataJSON().visible === false),
    p.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }),
  ]);
  // The title assertion below exercises opt-in previews, which are off by default.
  app.notifySettings.update({ showPreview: true });
  ask(" 3");
  await settle();
  assert.equal(deliveries.length, 1);
  // Assert outside of the send callback: WebPush catches transport exceptions.
  const pushed = deliveries[0]!;
  assert.equal(pushed.headers.get("content-encoding"), "aes128gcm");
  assert.equal(pushed.headers.get("ttl"), "86400");
  const plain = JSON.parse(decryptAes128gcm(new Uint8Array(await pushed.arrayBuffer()), deviceKeys).toString("utf8"));
  assert.deepEqual(
    { v: plain.v, kind: plain.kind, agent: plain.agent, title: plain.title, cardId: typeof plain.cardId },
    { v: 1, kind: "card", agent: "Codex", title: "通信設定の確認", cardId: "string" },
  );
  assert.doesNotMatch(JSON.stringify(plain), /再試行の設定が競合/, "the question body never leaves the server");
  await p.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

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
  assert.equal(app.inbox!.pendingCount, 3);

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
  assert.equal(app.inbox!.pendingCount, 3);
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
    // iPhone Pro Max landscape: wider than 899px, still a touch device.
    { width: 932, height: 430 },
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
  // A desktop (fine pointer) keeps its compact type: the rule is for phones and touch devices.
  const desk = await phone(true, { width: 1280, height: 800 }, false);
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
    // A proxy that rewrites Host to an allowed one but keeps an unlisted Origin.
    ["bad_origin", "このアドレスからは通知を登録できません"],
    ["too_many_devices", "上限（32台）"],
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

  // Visual audit: experimental badge, 44px tap tracks, readable help text,
  // reset contrast and a landscape sheet that stays on screen.
  const relLum = (rgb: number[]) => {
    const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: number[], b: number[]) => { const [x, y] = [relLum(a), relLum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
  const tapTrack = (page: Page, sels: string[]) =>
    page.evaluate((list) => list.flatMap((sel) => [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.getClientRects().length).map((b) => {
      const r = b.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const hit = (x: number, y: number) => b.contains(document.elementFromPoint(x, y));
      return { sel, w: r.width, ok: [-21.5, 21.5].every((d) => hit(cx, cy + d)) && (r.width < 44 || [-21.5, 21.5].every((d) => hit(cx + d, cy))) };
    })), sels);
  for (const vp of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
    const vs = await phone(true, vp);
    await render(vs, "standard");
    await vs.locator("#openSettings").tap();
    await vs.waitForSelector("#settingsNotify:enabled");
    assert(await vs.locator("#phonePushBadge").isVisible(), "the alert row shows the experimental badge");
    assert.equal(await vs.locator("#phonePushBadge").innerText(), "実験的");
    const badgeInk = await vs.locator("#phonePushBadge").evaluate((e) => getComputedStyle(e).color);
    assert.match(badgeInk, /rgb\(/);
    const hint = await vs.locator("#phonePushHint").evaluate((e) => ({ weight: Number(getComputedStyle(e).fontWeight) }));
    assert(hint.weight < 500, "normal help text is not bold " + JSON.stringify(hint));
    await vs.locator("#fontScaleSeg").scrollIntoViewIfNeeded();
    const seg = await tapTrack(vs, ["#fontScaleSeg button", "#densitySeg button", "#languageSeg button", "#settingsClose"]);
    assert(seg.length === 10 && seg.every((r) => r.ok), JSON.stringify(vp) + " settings tap tracks " + JSON.stringify(seg));
    assert((await vs.locator("#fontScaleSeg button").evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().width))).every((w) => w >= 44));
    const reset = await vs.locator("#railPrefsReset").evaluate((b) => {
      const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
      // Text over the sheet: blend the text alpha onto the sheet colour.
      const sheet = parse(getComputedStyle(document.getElementById("settingsSheet")!).backgroundColor);
      const ink = parse(getComputedStyle(b).color);
      return { disabled: (b as HTMLButtonElement).disabled, sheet, ink, opacity: getComputedStyle(b).opacity };
    });
    const isSrgb = reset.ink.length >= 3 && reset.ink[0]! <= 1;
    const inkRgb = isSrgb ? reset.ink.slice(0, 3).map((v) => v * 255) : reset.ink.slice(0, 3);
    const alpha = (isSrgb ? reset.ink[3] : reset.ink[3]) ?? 1;
    const sheet = reset.sheet.slice(0, 3);
    const blended = inkRgb.map((v, i) => v * alpha + sheet[i]! * (1 - alpha));
    const ratio = contrast(blended, sheet);
    assert(reset.opacity === "1" && ratio >= 4.5, "disabled reset text >= 4.5:1, got " + ratio.toFixed(2));
    console.log(JSON.stringify(vp), "badge, 44px settings tracks, reset", ratio.toFixed(2) + ":1");
    await vs.locator("#settingsClose").tap();
    await vs.locator("#openNoteDock").tap();
    await vs.locator("#commentInput").waitFor();
    // The chips are one row that scrolls sideways: each is pressed where it is after the row brought it into view.
    const drawer = await tapTrack(vs, ["#drawerClose", "#commentAttach", "[data-testid=prompt-toggle]"]);
    for (let i = 0; i < BUILT_IN_QUICK_REPLIES.length; i++) {
      const chip = `[data-testid=quick-chip-${i}]`;
      await vs.locator(chip).evaluate((e) => e.scrollIntoView({ inline: "center", block: "nearest", behavior: "instant" }));
      drawer.push(...(await tapTrack(vs, [chip])));
    }
    assert(drawer.length === 3 + BUILT_IN_QUICK_REPLIES.length && drawer.every((r) => r.ok), JSON.stringify(vp) + " comment tap tracks " + JSON.stringify(drawer));
    await vs.close();
  }
  const land = await phone(true, { width: 844, height: 390 });
  await render(land, "standard");
  await land.locator("#openNoteDock").tap();
  await land.locator("#commentInput").waitFor();
  await land.waitForTimeout(300);
  const sheetBox = await land.locator("#drawer").evaluate((d) => {
    const r = d.getBoundingClientRect();
    const buttons = [...d.querySelectorAll<HTMLElement>(".dr-actions .btn")].filter((b) => b.getClientRects().length);
    const cta = { top: Math.min(...buttons.map((b) => b.getBoundingClientRect().top)), bottom: Math.max(...buttons.map((b) => b.getBoundingClientRect().bottom)) };
    return { top: r.top, bottom: innerHeight - r.bottom, ctaTop: cta.top, ctaGap: innerHeight - cta.bottom };
  });
  // The sheet starts below the top edge and its reply buttons stay visible above the Home indicator.
  assert(sheetBox.top >= 8 && sheetBox.bottom >= 0 && sheetBox.ctaGap >= 21 && sheetBox.ctaTop > sheetBox.top,
    "landscape sheet stays on screen " + JSON.stringify(sheetBox));
  await land.close();

  // R2 P1-1: with --sab 0 the check above passes on padding alone. A physical iPhone
  // adds a 21px Home indicator inset, which used to push the pinned reply row over the input.
  for (const vp of [{ width: 812, height: 375 }, { width: 844, height: 390 }]) {
    const lp = await phone(true, vp);
    await render(lp, "standard");
    await lp.evaluate(() => {
      document.documentElement.style.setProperty("--sat", "0px");
      document.documentElement.style.setProperty("--sab", "21px");
      window.dispatchEvent(new Event("resize"));
    });
    await lp.locator("#openNoteDock").tap();
    await lp.locator("#commentInput").waitFor();
    await lp.waitForTimeout(300);
    const geo = await lp.locator("#drawer").evaluate((d) => {
      const box = (sel: string) => {
        const r = d.querySelector(sel)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const sheet = d.getBoundingClientRect();
      const buttons = [...d.querySelectorAll<HTMLElement>(".dr-actions .btn")]
        .filter((b) => b.getClientRects().length)
        .map((b) => b.getBoundingClientRect());
      return {
        sab: getComputedStyle(d).getPropertyValue("--sab").trim(),
        scrollTop: d.scrollTop,
        viewport: innerHeight,
        sheet: { top: sheet.top, bottom: sheet.bottom },
        composer: box("#commentComposer"),
        input: box("#commentInput"),
        attach: box("#commentAttach"),
        actions: box(".dr-actions"),
        buttons: { top: Math.min(...buttons.map((r) => r.top)), bottom: Math.max(...buttons.map((r) => r.bottom)) },
      };
    });
    const why = JSON.stringify({ vp, ...geo });
    const overlap = (a: typeof geo.input, b: typeof geo.input) =>
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    assert.equal(geo.sab, "21px", why);
    assert.equal(geo.scrollTop, 0, "measured as opened, before any scrolling " + why);
    assert(geo.sheet.top >= 8, "sheet stays below the top edge " + why);
    assert.equal(overlap(geo.composer, geo.actions), 0, "reply row must not cover the input box " + why);
    assert.equal(overlap(geo.input, geo.actions), 0, "reply row must not cover the textarea " + why);
    assert.equal(overlap(geo.attach, geo.actions), 0, "reply row must not cover the attachment button " + why);
    assert(geo.composer.top >= geo.sheet.top, "the input box is not scrolled out of the sheet " + why);
    assert(geo.buttons.bottom <= geo.viewport - 21, "reply buttons clear the Home indicator " + why);
    console.log(JSON.stringify(vp), "sab 21: input", geo.composer.top.toFixed(1) + "-" + geo.composer.bottom.toFixed(1),
      "reply row from", geo.actions.top.toFixed(1), "clearance", (geo.actions.top - geo.composer.bottom).toFixed(1) + "px");
    // R3 Nit-1: with the keyboard up, scrolling to the field and typing into it
    // both leave the whole input box and the attachment button above the reply row.
    await lp.locator("#commentInput").focus();
    await lp.setViewportSize({ width: vp.width, height: 190 });
    for (const how of ["scrollIntoView", "typing"] as const) {
      await lp.locator("#drawer").evaluate((d) => { d.scrollTop = 0; });
      if (how === "typing") await lp.keyboard.type("a");
      else await lp.locator("#commentInput").evaluate((e) => e.scrollIntoView({ block: "nearest" }));
      await lp.waitForTimeout(300);
      const kb = await lp.locator("#drawer").evaluate((d) => {
        const box = (sel: string) => d.querySelector(sel)!.getBoundingClientRect();
        return {
          scrollTop: d.scrollTop,
          sheetTop: d.getBoundingClientRect().top,
          inputTop: box("#commentInput").top,
          composerBottom: box("#commentComposer").bottom,
          attachBottom: box("#commentAttach").bottom,
          actionsTop: box(".dr-actions").top,
        };
      });
      const where = JSON.stringify({ vp, how, ...kb });
      assert(kb.inputTop >= kb.sheetTop, "the textarea stays inside the sheet " + where);
      assert(kb.composerBottom <= kb.actionsTop, "reply row must not cover the input box's bottom edge " + where);
      assert(kb.attachBottom <= kb.actionsTop, "reply row must not cover the attachment button " + where);
    }
    await lp.close();
  }

  // iOS permission revoked while the browser still holds an old subscription:
  // nothing can be shown, so the switch must not read ON.
  const denied = await phone({ home: true, enrolled: true, permission: "denied" });
  await render(denied, "standard");
  await denied.locator("#openSettings").tap();
  await denied.locator("#phonePushHint").filter({ hasText: "通知を許可してください" }).waitFor();
  assert.equal(await denied.locator("#settingsNotify").getAttribute("aria-checked"), "false");
  assert.equal(await denied.locator("#settingsNotifyLabel").textContent(), "OFF");
  // R2 P2-2: the switch is unavailable, but the leftover enrollment can still be removed.
  // A failed attempt keeps the handle and the control; the retry deletes it on the server.
  assert(await denied.locator("#settingsNotify").isDisabled());
  const forget = denied.locator("#phonePushForget");
  await forget.waitFor();
  assert.equal(await forget.innerText(), "この端末の登録を解除");
  assert((await forget.boundingBox())!.height >= 44);
  const beforeForget = registrationWrites.length;
  registrationOffline = true;
  await forget.tap();
  await denied.locator("#phonePushHint").filter({ hasText: "解除が完了していません" }).waitFor();
  assert.equal(await denied.locator("#settingsNotify").getAttribute("aria-checked"), "false");
  assert.equal(await denied.evaluate(() => sessionStorage.getItem("mock-enrolled")), "yes");
  assert(await forget.isVisible());
  registrationOffline = false;
  const [removal] = await Promise.all([
    denied.waitForResponse((r) => new URL(r.url()).pathname === "/api/web-push"),
    forget.tap(),
  ]);
  assert.equal(removal.status(), 200);
  await forget.waitFor({ state: "hidden" });
  assert.deepEqual(registrationWrites.slice(beforeForget), [false, false]);
  assert.equal(await denied.evaluate(() => sessionStorage.getItem("mock-enrolled")), null);
  assert.equal(await denied.locator("#settingsNotify").getAttribute("aria-checked"), "false");
  await denied.locator("#phonePushHint").filter({ hasText: "通知を許可してください" }).waitFor();
  await denied.close();

  // R2 P2-3: an existing subscription whose resync is refused for its address
  // must not read ON next to "cannot be enabled from this address".
  for (const code of ["push_origin", "bad_origin"] as const) {
    refusePush = code;
    const ep = await phone({ home: true, enrolled: true });
    await render(ep, "standard");
    await ep.locator("#openSettings").tap();
    await ep.locator("#phonePushHint").filter({ hasText: "このアドレスからは通知を登録できません" }).waitFor();
    assert.deepEqual(
      await ep.locator("#settingsNotify").evaluate((b) => ({
        checked: b.getAttribute("aria-checked"),
        disabled: (b as HTMLButtonElement).disabled || b.getAttribute("aria-disabled") === "true",
        state: b.dataset.pushState,
        label: document.getElementById("settingsNotifyLabel")!.textContent,
      })),
      { checked: "false", disabled: true, state: "origin", label: "OFF" },
      code,
    );
    assert(await ep.locator("#phonePushForget").isHidden());
    await ep.close();
  }
  // R3 P2-1: a resync refused by the device limit also reads OFF, and the grant
  // is released so a later tap can enroll again once a slot is free.
  refusePush = "too_many_devices";
  const fp = await phone({ home: true, enrolled: true });
  await render(fp, "standard");
  await fp.locator("#openSettings").tap();
  await fp.locator("#phonePushHint").filter({ hasText: "上限（32台）" }).waitFor();
  assert.deepEqual(
    await fp.locator("#settingsNotify").evaluate((b) => ({
      checked: b.getAttribute("aria-checked"),
      disabled: (b as HTMLButtonElement).disabled || b.getAttribute("aria-disabled") === "true",
      state: b.dataset.pushState,
      label: document.getElementById("settingsNotifyLabel")!.textContent,
    })),
    { checked: "false", disabled: true, state: "full", label: "OFF" },
  );
  assert.equal(await fp.evaluate(() => sessionStorage.getItem("mock-enrolled")), null, "release the refused browser grant");
  await fp.close();
  refusePush = "";

  // P2-5: device still enrolled, server Web Push turned off. Truthful OFF + disabled look + reason.
  serverPushOff = true;
  const off = await phone({ home: true, enrolled: true });
  for (const theme of ["onair", "mist", "standard"]) {
    await render(off, theme);
    await off.locator("#openSettings").tap();
    await off.locator("#phonePushHint").filter({ hasText: "サーバー側で通知が無効" }).waitFor();
    // The startup health check already wrote the hint (#411 PR3), so wait for the sheet to finish opening.
    await off.waitForFunction(() => {
      let opacity = 1;
      for (let e: Element | null = document.getElementById("settingsNotifyLabel"); e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
      return opacity === 1;
    });
    // R2 P2-1: the state label is muted by colour, never by an ancestor's opacity.
    const painted = await off.locator("#settingsNotifyLabel").evaluate((label) => {
      const chain: Element[] = [];
      for (let e: Element | null = label; e; e = e.parentElement) chain.unshift(e);
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const paint = (color: string) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      let bg = paint("#fff");
      let opacity = 1;
      for (const e of chain) {
        bg = paint(getComputedStyle(e).backgroundColor);
        opacity *= Number(getComputedStyle(e).opacity);
      }
      return { bg, ink: paint(getComputedStyle(label).color), opacity };
    });
    const labelRatio = contrast(painted.ink, painted.bg);
    assert(painted.opacity === 1 && labelRatio >= 4.5, theme + ": server-off label >= 4.5:1 " + JSON.stringify({ ...painted, labelRatio }));
    console.log(theme, "server-off label", labelRatio.toFixed(2) + ":1");
    if (theme !== "standard") await off.locator("#settingsClose").tap();
  }
  const offState = await off.locator("#settingsNotify").evaluate((b) => ({
    checked: b.getAttribute("aria-checked"),
    disabled: (b as HTMLButtonElement).disabled || b.getAttribute("aria-disabled") === "true",
    state: b.dataset.pushState,
    opacity: Number(getComputedStyle(b.querySelector(".st-switch")!).opacity),
    label: document.getElementById("settingsNotifyLabel")!.textContent,
    labelShown: getComputedStyle(document.getElementById("settingsNotifyLabel")!).display !== "none",
    titleDim: Number(getComputedStyle(b.querySelector(".st-item-title")!).opacity),
    badge: !document.getElementById("phonePushBadge")!.hidden,
  }));
  assert.deepEqual(
    { ...offState, opacity: offState.opacity < 0.6, titleDim: offState.titleDim < 0.6 },
    { checked: "false", disabled: true, state: "serverOff", opacity: true, label: "無効", labelShown: true, titleDim: true, badge: true },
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
    "PASS iPhone: 4 choices, terms (44px track), scroll, 16px inputs at 390x844/375x667/844x390, late worker, refused origin/limit, server-off switch, private QR, home-screen help, opt-in, reopen, presence, encrypted push, notification click, draft, recovery and opt-out (simulated push service)",
  );
} finally {
  app.webPush?.dispose();
  app.events.closeAll();
  await browser.close();
}
