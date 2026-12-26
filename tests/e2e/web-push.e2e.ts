// #411 PR3: Web Push end to end in a real Chromium with the real service worker.
//   AC-E5  CDP ServiceWorker.deliverPushMessage -> showNotification (tag card:<id>, data.path, one per tag)
//   AC-E6  notificationclick -> the open tab shows that card; with no tab a window opens on /?open=…
//   AC-E7  an independent WebCrypto (crypto.subtle) decryptor reads what ece.ts / the sender produced
//   AC-E8  settings states: server not configured, permission denied, ON -> OFF -> ON (1 -> 0 -> 1), key change
// Ephemeral 127.0.0.1 server, synthetic inbox, no Orca CLI. The push service is a capture function:
// nothing leaves the machine. The browser's PushManager is replaced by a stub that hands out a
// subscription whose keys the test holds (headless Chromium has no push service to subscribe with).
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type CDPSession, type Page, type Worker } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { encryptAes128gcm } from "../../src/server/notify/web-push/ece";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { browserKeys, decryptAes128gcm } from "../unit/helpers/web-push";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "sd-web-push-e2e-"));
const statePath = join(tmp, "web-push-state");
const pushed: Request[] = [];
const deviceKeys = browserKeys();
// Short token on purpose: the hygiene scan flags endpoint-shaped strings with long tokens.
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/e2e:token";

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 300,
  inboxToken: randomUUID(),
  inboxStorePath: null,
  notifySettingsPath: null, // the default would read the owner's own settings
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
    path: statePath,
    subject: "mailto:operator@example.test",
    send: async (req) => {
      pushed.push(req);
      return new Response(null, { status: 201 });
    },
  },
  log: () => {},
});
assert(app.selfTest.ok, JSON.stringify(app.selfTest.checks));
assert(app.webPush, "Web Push is configured");
const origin = server.url.origin;

function ask(title: string): string {
  const made = app.inbox!.create({
    agent: "Forge",
    title,
    session: "web-push",
    question: "本文はロック画面に出しません: " + title,
    stopped: "確認を待っています。",
    options: [
      { label: "進める", effect: "そのまま続けます。" },
      { label: "止める", effect: "ここで止めます。" },
    ],
  }) as { id?: string; ask?: { id: string } };
  const id = made.id ?? made.ask?.id;
  assert(id, "inbox ask id: " + JSON.stringify(made));
  return `inbox:${id}`;
}

const errors: string[] = [];
function watch(page: Page): void {
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
}

interface StubOptions { keys: { p256dh: string; auth: string }; endpoint: string; permission?: NotificationPermission }
/** Page-side PushManager stand-in: one subscription per tab session, keys held by the test. */
async function stubPush(context: BrowserContext, opts: StubOptions): Promise<void> {
  await context.addInitScript(({ keys, endpoint, permission }: StubOptions) => {
    const w = window as unknown as { __hidden: boolean };
    w.__hidden = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (w.__hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => w.__hidden });
    if (permission) Object.defineProperty(Notification, "permission", { configurable: true, get: () => permission });
    const STORE = "e2e-subscription-key";
    const make = (key: number[]) => ({
      endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: new Uint8Array(key).buffer },
      toJSON: () => ({ endpoint, expirationTime: null, keys }),
      unsubscribe: async () => {
        sessionStorage.removeItem(STORE);
        return true;
      },
    });
    PushManager.prototype.getSubscription = async function () {
      const saved = sessionStorage.getItem(STORE);
      return saved ? make(JSON.parse(saved)) as unknown as PushSubscription : null;
    };
    PushManager.prototype.subscribe = async function (o?: PushSubscriptionOptionsInit) {
      if (Notification.permission !== "granted") throw new DOMException("Registration failed - permission denied", "NotAllowedError");
      if (!o?.userVisibleOnly || !o.applicationServerKey) throw new TypeError("userVisibleOnly and applicationServerKey are required");
      const key = [...new Uint8Array(o.applicationServerKey as ArrayBuffer)];
      sessionStorage.setItem(STORE, JSON.stringify(key));
      return make(key) as unknown as PushSubscription;
    };
  }, opts);
}

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    (window as unknown as { __hidden: boolean }).__hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

async function openSettings(page: Page): Promise<void> {
  if (await page.locator("#settingsBackdrop").isVisible()) await page.locator("#settingsClose").click();
  await page.locator("#openSettings").click();
  await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
}
const hint = (page: Page, text: string) => page.locator("#phonePushHint").filter({ hasText: text }).waitFor();
const switchState = (page: Page) =>
  page.locator("#settingsNotify").evaluate((b) => ({ checked: b.getAttribute("aria-checked"), state: (b as HTMLElement).dataset.pushState }));

async function waitPushed(n: number): Promise<Request> {
  const until = Date.now() + 10_000;
  while (pushed.length < n) {
    if (Date.now() > until) assert.fail(`expected ${n} push request(s), got ${pushed.length}`);
    await Bun.sleep(25);
  }
  await app.webPush!.idle();
  return pushed[n - 1]!;
}

interface Shown { title: string; body: string; tag: string; path: string | undefined; badge: string; icon: string }
const notifications = (worker: Worker): Promise<Shown[]> =>
  worker.evaluate(async () => {
    const reg = (self as unknown as { registration: ServiceWorkerRegistration }).registration;
    return (await reg.getNotifications()).map((n) => ({
      title: n.title, body: n.body, tag: n.tag, path: (n.data as { path?: string } | null)?.path,
      badge: (n as Notification & { badge: string }).badge, icon: n.icon,
    }));
  });
/**
 * Records, inside the real worker, every notification its push handler shows (after the real
 * `showNotification` resolved). Headless Chrome does not reliably keep every shown notification in
 * `getNotifications()` (observed on macOS under load: shown, no close event, missing from the list),
 * so what the worker showed is read from this record; the list is used where it is the point
 * (one notification per tag).
 */
async function recordShown(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const scope = self as unknown as { __shown?: unknown[]; registration: ServiceWorkerRegistration };
    if (scope.__shown) return;
    scope.__shown = [];
    const real = scope.registration.showNotification.bind(scope.registration);
    scope.registration.showNotification = async (title: string, options?: NotificationOptions) => {
      await real(title, options);
      const o = (options ?? {}) as NotificationOptions & { badge?: string };
      scope.__shown!.push({ title, body: o.body ?? "", tag: o.tag ?? "", path: (o.data as { path?: string } | undefined)?.path, badge: o.badge ?? "", icon: o.icon ?? "" });
    };
  });
}
const shownLog = (worker: Worker): Promise<Shown[]> =>
  worker.evaluate(() => {
    const log = (self as unknown as { __shown?: Shown[] }).__shown;
    if (!log) throw new Error("the worker restarted: the show record is gone");
    return log;
  });

/** Waits until the worker has shown `count` notifications with `tag` (all of them since the start). */
async function waitForShown(worker: Worker, tag: string, count = 1): Promise<Shown[]> {
  const until = Date.now() + 10_000;
  for (;;) {
    const list = (await shownLog(worker)).filter((n) => n.tag === tag);
    if (list.length >= count) return list;
    if (Date.now() > until) assert.fail(`expected ${count} notification(s) with tag ${tag}, the worker showed ${JSON.stringify(await shownLog(worker))}`);
    await Bun.sleep(50);
  }
}

/** Delivers already-decrypted push data the way the browser's push service hands it to the worker. */
async function deliver(cdp: CDPSession, registrationId: string, data: string): Promise<void> {
  await cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data });
}

/**
 * Fires `notificationclick` for a shown notification inside the real worker. A synthetic event has
 * no user activation, so focus and openWindow are stubbed in the worker scope (recorded); the
 * routing and the postMessage to the page are the shipped code. When headless Chrome has dropped the
 * notification from its list (see recordShown), the worker's click handler gets the recorded data.
 */
async function tap(worker: Worker, tag: string, noTabs = false): Promise<string[]> {
  return worker.evaluate(async ({ tag: want, noTabs: empty }) => {
    const scope = self as unknown as {
      clients: { matchAll: (o: unknown) => Promise<unknown[]>; openWindow: (url: string) => Promise<unknown> };
      registration: ServiceWorkerRegistration;
      WindowClient: { prototype: { focus: () => Promise<unknown> } };
      NotificationEvent: new (type: string, init: unknown) => Event;
      dispatchEvent(e: Event): boolean;
      handleNotificationClick(n: { data: unknown }): Promise<void>;
      __shown?: Array<{ tag: string; path?: string }>;
    };
    const notification = (await scope.registration.getNotifications()).find((n) => n.tag === want);
    const recorded = [...(scope.__shown ?? [])].reverse().find((n) => n.tag === want);
    if (!notification && !recorded) throw new Error("the worker never showed tag " + want);
    const opened: string[] = [];
    const { matchAll, openWindow } = scope.clients;
    const focus = scope.WindowClient.prototype.focus;
    scope.WindowClient.prototype.focus = async function () { opened.push("focus"); return this; };
    scope.clients.openWindow = async (url: string) => void opened.push(url);
    if (empty) scope.clients.matchAll = async () => [];
    let work: Promise<unknown> | undefined;
    if (notification) {
      const event = new scope.NotificationEvent("notificationclick", { notification });
      Object.defineProperty(event, "waitUntil", { value: (p: Promise<unknown>) => { work = p; } });
      scope.dispatchEvent(event);
    } else {
      work = scope.handleNotificationClick({ data: recorded!.path ? { path: recorded!.path } : {} });
    }
    try {
      if (!work) throw new Error("notificationclick handler did not run");
      await work;
    } finally {
      scope.clients.matchAll = matchAll;
      scope.clients.openWindow = openWindow;
      scope.WindowClient.prototype.focus = focus;
    }
    return opened;
  }, { tag, noTabs });
}

/**
 * RFC 8291 receiver written with crypto.subtle only (ECDH, HKDF, AES-GCM), independent of node:crypto.
 * `jwk` is the subscription's private key; `auth` its auth secret (base64url).
 */
async function subtleDecrypt(page: Page, body: Uint8Array, jwk: JsonWebKey, auth: string): Promise<string> {
  return page.evaluate(async ({ bytes, jwk: privateJwk, auth: authB64 }) => {
    const b64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
    const enc = (s: string) => new TextEncoder().encode(s);
    const cat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) { out.set(p, o); o += p.length; }
      return out;
    };
    const hkdf = async (ikm: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bits: number) =>
      new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info },
        await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), bits));
    const msg = Uint8Array.from(bytes);
    const salt = msg.slice(0, 16);
    const rs = new DataView(msg.buffer, 16, 4).getUint32(0);
    const idlen = msg[20]!;
    const asPublic = msg.slice(21, 21 + idlen);
    const record = msg.slice(21 + idlen);
    if (rs !== 4096 || idlen !== 65 || record.length > rs) throw new Error("unexpected header");
    const priv = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const pub = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const uaPublic = b64(privateJwk.x!).length === 32
      ? cat(new Uint8Array([4]), b64(privateJwk.x!), b64(privateJwk.y!))
      : new Uint8Array();
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256));
    const ikm = await hkdf(secret, b64(authB64), cat(enc("WebPush: info\0"), uaPublic, asPublic), 256);
    const cek = await hkdf(ikm, salt, enc("Content-Encoding: aes128gcm\0"), 128);
    const nonce = await hkdf(ikm, salt, enc("Content-Encoding: nonce\0"), 96);
    const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
    const padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, key, record));
    let end = padded.length - 1;
    while (end >= 0 && padded[end] === 0) end--;
    if (padded[end] !== 2) throw new Error("missing last-record delimiter");
    return new TextDecoder().decode(padded.slice(0, end));
  }, { bytes: [...body], jwk, auth });
}

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  // ---------------------------------------------------------------------------------------------
  // AC-E8 (1/3): server without Web Push -> the settings hint says server setup is needed.
  {
    const ctx = await browser.newContext({ locale: "ja-JP", reducedMotion: "reduce" });
    await ctx.grantPermissions(["notifications"], { origin });
    await stubPush(ctx, { keys: deviceKeys, endpoint: ENDPOINT });
    const page = await ctx.newPage();
    watch(page);
    await page.route("**/api/health", async (route) => {
      const res = await route.fetch();
      const health = await res.json();
      delete health.webPushKey;
      await route.fulfill({ response: res, json: health });
    });
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    await openSettings(page);
    await hint(page, "サーバー側の設定が必要です");
    assert(await page.locator("#settingsNotify").isEnabled(), "the open-tab switch stays usable");
    assert(await page.locator("#pushTest").isHidden());
    assert.equal(app.webPush!.size, 0);
    await ctx.close();
    console.log("PASS AC-E8 server not configured: setup hint, open-tab switch");
  }

  // AC-E8 (2/3): notifications blocked for the site -> "not allowed".
  {
    const ctx = await browser.newContext({ locale: "ja-JP", reducedMotion: "reduce" });
    await stubPush(ctx, { keys: deviceKeys, endpoint: ENDPOINT, permission: "denied" });
    const page = await ctx.newPage();
    watch(page);
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    await openSettings(page);
    await hint(page, "ブロックされています");
    assert.equal((await switchState(page)).checked, "false");
    assert.equal(app.webPush!.size, 0);
    await ctx.close();
    console.log("PASS AC-E8 permission denied: not-allowed hint, OFF");
  }

  // ---------------------------------------------------------------------------------------------
  const ctx = await browser.newContext({ locale: "ja-JP", reducedMotion: "reduce", viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(["notifications"], { origin });
  await stubPush(ctx, { keys: deviceKeys, endpoint: ENDPOINT });
  const first = ask("最初の質問");
  const page = await ctx.newPage();
  watch(page);
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #card");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
  assert.equal(await page.locator("#card").getAttribute("data-card-id"), first);

  // AC-E8 (3/3): ON -> OFF -> ON, the server's enrollment count follows 1 -> 0 -> 1.
  await openSettings(page);
  await hint(page, "ブラウザを閉じていても新着を通知します");
  const toggle = page.locator("#settingsNotify");
  const sizes: number[] = [app.webPush!.size];
  for (const want of ["true", "false", "true"]) {
    await toggle.click();
    await page.waitForSelector(`#settingsNotify:enabled[aria-checked="${want}"]`);
    sizes.push(app.webPush!.size);
  }
  assert.deepEqual(sizes, [0, 1, 0, 1]);
  await hint(page, "新しい質問や返信が届くと通知します");
  assert(await page.locator("#pushTest").isVisible(), "the test button shows while ON");
  const deviceId = await page.evaluate(() => localStorage.getItem("swipedeck.push.id"));
  assert.match(deviceId ?? "", /^[A-Za-z0-9_-]{22}$/);
  // The state file holds the subscription keys and the VAPID key: owner-only.
  assert.equal(statSync(statePath).mode & 0o777, 0o600, "web-push-state is 0600");
  console.log("PASS AC-E8 ON/OFF/ON: server count", sizes.slice(1).join(" -> "), "; state file 0600");

  // CDP: the worker registration the push service would wake.
  const cdp = await ctx.newCDPSession(page);
  const registrations = new Promise<string>((resolve) => {
    cdp.on("ServiceWorker.workerRegistrationUpdated", (e: { registrations: Array<{ registrationId: string; scopeURL: string; isDeleted: boolean }> }) => {
      const reg = e.registrations.find((r) => r.scopeURL === origin + "/" && !r.isDeleted);
      if (reg) resolve(reg.registrationId);
    });
  });
  await cdp.send("ServiceWorker.enable");
  const registrationId = await registrations;
  await recordShown(worker);

  // Test notification: the button -> /api/notify/test -> encrypted {v:1,kind:"test"} -> shown.
  await page.locator("#pushTest").click();
  await page.getByText("試験通知を送りました").first().waitFor({ state: "attached" });
  const testReq = await waitPushed(1);
  assert.equal(testReq.headers.get("content-encoding"), "aes128gcm");
  assert.equal(testReq.headers.get("content-type"), "application/octet-stream");
  assert.match(testReq.headers.get("authorization") ?? "", /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  const testBody = new Uint8Array(await testReq.arrayBuffer());
  const testPlain = decryptAes128gcm(testBody, deviceKeys).toString("utf8");
  assert.deepEqual(JSON.parse(testPlain), { v: 1, kind: "test" });
  await deliver(cdp, registrationId, testPlain);
  const testShown = await waitForShown(worker, "test");
  assert.equal(testShown.length, 1);
  assert.deepEqual(
    { title: testShown[0]!.title, body: testShown[0]!.body, tag: testShown[0]!.tag },
    { title: "SwipeDuck", body: "通知のテストです。この端末に届いています。", tag: "test" },
  );
  assert.match(testShown[0]!.badge, /\/icons\/badge-96\.png\?v=[0-9a-f]{10}$/);
  assert.match(testShown[0]!.icon, /\/icons\/icon-192\.png\?v=[0-9a-f]{10}$/);
  console.log("PASS test notification: encrypted, shown with the badge icon");

  // AC-E7: the sender's real output, decrypted by crypto.subtle (independent of node:crypto).
  const jwk = deviceKeys.ecdh.getPrivateKey();
  const pub = deviceKeys.ecdh.getPublicKey();
  const privateJwk: JsonWebKey = {
    kty: "EC", crv: "P-256",
    d: jwk.toString("base64url"),
    x: pub.subarray(1, 33).toString("base64url"),
    y: pub.subarray(33, 65).toString("base64url"),
  };
  assert.equal(await subtleDecrypt(page, testBody, privateJwk, deviceKeys.auth), testPlain);
  // …and ece.ts directly, against a key pair the browser generated itself (never leaves the page).
  const ua = await page.evaluate(async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    (window as unknown as { __uaJwk: JsonWebKey }).__uaJwk = jwk;
    const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return { pub: [...raw], auth: b64(auth) };
  });
  const original = JSON.stringify({ v: 1, kind: "chat", count: 1, badge: 3, agent: "AtlasBot", channel: "0123456789abcdef0123456789abcdef", label: "ホーム", text: "本番への反映が終わりました。" });
  const sealed = encryptAes128gcm({
    plaintext: new TextEncoder().encode(original),
    uaPublic: Uint8Array.from(ua.pub),
    authSecret: Buffer.from(ua.auth, "base64url"),
  });
  const uaJwk = await page.evaluate(() => (window as unknown as { __uaJwk: JsonWebKey }).__uaJwk);
  assert.equal(await subtleDecrypt(page, sealed, uaJwk, ua.auth), original);
  console.log("PASS AC-E7 WebCrypto round trip: sender output and ece.ts both decrypt to the original JSON");

  // AC-E5: a question while the app is in the background -> encrypted card push -> one notification
  // with tag card:<id> and the deep link; delivering the same tag again keeps one notification.
  await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/notify/presence" && r.request().postDataJSON().visible === false),
    setHidden(page, true),
  ]);
  const away = ask("本番に反映してよいですか");
  const cardReq = await waitPushed(2);
  assert.equal(cardReq.headers.get("urgency"), "normal");
  assert.equal(cardReq.headers.get("ttl"), "86400");
  const cardBody = new Uint8Array(await cardReq.arrayBuffer());
  const cardPlain = await subtleDecrypt(page, cardBody, privateJwk, deviceKeys.auth);
  assert.equal(cardPlain, decryptAes128gcm(cardBody, deviceKeys).toString("utf8"));
  const card = JSON.parse(cardPlain);
  assert.equal(card.v, 1);
  assert.equal(card.kind, "card");
  assert.equal(card.count, 1);
  assert.equal(card.badge, 2);
  assert.equal(card.urgent, false);
  assert.equal(card.cardId, away);
  assert.equal(card.agent, "Forge");
  assert.equal(card.title, undefined, "Q6 default showPreview=false omits title from push payload");
  assert.equal(typeof card.oldestWaitingSec, "number");
  assert.doesNotMatch(cardPlain, /本番に反映してよいですか/, "question title stays off lock screen when showPreview is false");
  assert.doesNotMatch(cardPlain, /本文はロック画面に出しません/, "the question body never leaves the server");
  // The open tab (now hidden) may also have shown its own alert for this card: same tag, so the
  // push replaces it and the device shows one notification for the card either way.
  const cardPath = `/?open=card&id=${encodeURIComponent(away)}`;
  await deliver(cdp, registrationId, cardPlain);
  const shown = await waitForShown(worker, `card:${away}`);
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.title, "Forge から新しい質問");
  assert.match(shown[0]!.body, /^判断待ち 2 件・/);
  assert.doesNotMatch(shown[0]!.body, /本番に反映してよいですか/);
  assert.equal(shown[0]!.tag, `card:${away}`);
  assert.equal(shown[0]!.path, cardPath);
  // The same card again: shown with the same tag, so the device keeps one notification for it.
  await deliver(cdp, registrationId, cardPlain);
  assert.equal((await waitForShown(worker, `card:${away}`, 2)).length, 2);
  await Bun.sleep(300);
  assert((await notifications(worker)).filter((n) => n.tag === `card:${away}`).length <= 1, "one notification per tag");
  console.log("PASS AC-E5 push -> showNotification: tag card:<id>, data.path, one per tag");

  // Payloads that fail the worker's schema check, and an empty push: the fixed wording, no link.
  await deliver(cdp, registrationId, JSON.stringify({ ...card, body: "余計なフィールド" }));
  const fixed = await waitForShown(worker, "swipedeck-inbox");
  assert.deepEqual(fixed.map((n) => ({ body: n.body, path: n.path })), [{ body: "新しい質問が届きました。", path: undefined }]);
  await deliver(cdp, registrationId, "");
  assert.deepEqual((await waitForShown(worker, "swipedeck-inbox", 2)).map((n) => n.body), ["新しい質問が届きました。", "新しい質問が届きました。"]);
  console.log("PASS schema check: unexpected fields and empty pushes fall back to the fixed text");

  // AC-E6: tap -> the open tab is focused and shows that card; with no tab, a window opens on the link.
  await setHidden(page, false);
  // An open sheet holds deep links back (PR1 rule); the owner is looking at the deck.
  await page.locator("#settingsClose").click();
  await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === true);
  assert.notEqual(await page.locator("#card").getAttribute("data-card-id"), away);
  assert.deepEqual(await tap(worker, `card:${away}`), ["focus"]);
  await page.locator(`#card[data-card-id="${away}"]`).waitFor();
  assert.equal(new URL(page.url()).search, "");
  // No tab: another card's push (a fresh tag; the tapped one's close may still be landing in Chrome).
  const otherId = "inbox:e2e-other";
  const otherPath = `/?open=card&id=${encodeURIComponent(otherId)}`;
  await deliver(cdp, registrationId, JSON.stringify({ ...card, cardId: otherId, title: "別の質問" }));
  const other = (await waitForShown(worker, `card:${otherId}`))[0]!;
  assert.deepEqual({ tag: other.tag, path: other.path }, { tag: `card:${otherId}`, path: otherPath });
  assert.deepEqual(await tap(worker, `card:${otherId}`, true), [origin + otherPath]);
  console.log("PASS AC-E6 tap: focus + card in view; no tab -> openWindow(/?open=card…)");

  // AC-E8: the server's VAPID key changed -> the device must register again.
  await page.route("**/api/health", async (route) => {
    const res = await route.fetch();
    const health = await res.json();
    health.webPushKey = "B" + health.webPushKey.slice(1, -2) + (health.webPushKey.endsWith("AA") ? "BB" : "AA");
    await route.fulfill({ response: res, json: health });
  });
  await openSettings(page);
  await hint(page, "通知の登録を更新する必要があります");
  assert.equal((await switchState(page)).state, "renew");
  await page.unroute("**/api/health");
  console.log("PASS AC-E8 key change: renew hint");

  assert.deepEqual(errors, []);
  console.log(`PASS web-push e2e (${pushed.length} encrypted pushes captured, none sent to a real push service)`);
  await ctx.close();
} finally {
  app.webPush?.dispose();
  app.events.closeAll();
  server.stop(true);
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
