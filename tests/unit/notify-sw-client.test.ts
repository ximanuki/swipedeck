// #411 PR3: the service worker's push handling (schema check, D2 wording, tags, safe tap paths)
// and the page-side Web Push client (capability routing, what localStorage may hold).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setToken } from "../../src/client/api";
import { hasKey, resetLocaleForTests, setLocale, t } from "../../src/client/i18n";
import { androidCanOpenSettings, hasAndroidBridge, notifyCapability, openAndroidAppSettings, PUSH_ID_KEY, WebPushClient, type CapabilityEnv, type Note } from "../../src/client/web-push-client";
import { buildDeliveries } from "../../src/server/notify/hub";
import { cardOpenPath, chatOpenPath } from "../../src/shared/notify";

const ORIGIN = "https://inbox.example.test";
const template = readFileSync(join(import.meta.dir, "../../src/client/sw.template.js"), "utf8");

interface FakeTab { url: string; visibilityState?: string; focused?: boolean; posted: unknown[]; focus?: () => Promise<void> }

/** Evaluates the worker template against a fake `self`; returns its helpers and recorded effects. */
function worker(opts: { endpoint?: string | null; tabs?: FakeTab[]; language?: string } = {}) {
  const handlers = new Map<string, (e: any) => void>();
  const shown: Array<{ title: string; options: any }> = [];
  const badges: Array<number | "clear"> = [];
  const opened: string[] = [];
  const tabs = opts.tabs ?? [];
  const self = {
    location: { origin: ORIGIN },
    navigator: {
      language: opts.language ?? "ja-JP",
      setAppBadge: async (n: number) => void badges.push(n),
      clearAppBadge: async () => void badges.push("clear"),
    },
    addEventListener: (k: string, fn: (e: any) => void) => handlers.set(k, fn),
    registration: {
      pushManager: { getSubscription: async () => (opts.endpoint === null ? null : { endpoint: opts.endpoint ?? "https://fcm.googleapis.com/fcm/send/x" }) },
      showNotification: async (title: string, options: any) => void shown.push({ title, options }),
    },
    clients: {
      matchAll: async () => tabs.map((t) => ({ ...t, postMessage: (m: unknown) => t.posted.push(m), focus: t.focus ?? (async () => {}) })),
      openWindow: async (u: string) => void opened.push(u),
    },
  };
  const fn = new Function("self", "__FOLEY_ASSETS__", template + "\nreturn { parsePayload, buildNotification, safePath };");
  const api = fn(self, []) as {
    parsePayload: (d: unknown) => any;
    buildNotification: (m: unknown, lang: string) => { title: string; options: any };
    safePath: (p: unknown) => string | null;
  };
  const push = async (data: unknown) => {
    let work: Promise<unknown> | undefined;
    handlers.get("push")!({ data, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  const click = async (data: unknown) => {
    let work: Promise<unknown> | undefined;
    handlers.get("notificationclick")!({ notification: { data, close() {} }, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  return { ...api, push, click, shown, badges, opened, tabs };
}
const data = (v: unknown) => ({ text: () => (typeof v === "string" ? v : JSON.stringify(v)) });

const cardMsg = { v: 1, kind: "card", count: 1, badge: 3, urgent: false, cardId: "orca:Forge:12", agent: "Forge", title: "本番に反映してよいですか" };
const chatMsg = { v: 1, kind: "chat", count: 1, badge: 3, agent: "Forge", channel: "0123456789abcdef0123456789abcdef", text: "確認しました。次はテストです" };

describe("service worker push (AC-C5)", () => {
  test("parsePayload accepts exactly the hub's payloads", () => {
    const w = worker();
    for (const d of buildDeliveries(
      [
        { kind: "card", cardId: "inbox:abc", agent: "Codex", title: "題名", urgent: true, at: 1 },
        { kind: "chat", agent: "Forge Bot", channelKey: "f".repeat(32), channelLabel: "side", text: "返信", at: 1 },
      ],
      4,
    )) {
      expect(w.parsePayload(data(d.payload))).toEqual(d.payload);
    }
    expect(w.parsePayload(data({ v: 1, kind: "card", count: 3, badge: 0, urgent: false }))).not.toBeNull();
    expect(w.parsePayload(data({ v: 1, kind: "test" }))).toEqual({ v: 1, kind: "test" });
  });

  test("anything outside the schema is refused", () => {
    const w = worker();
    for (const bad of [
      null,
      { text: () => "not json" },
      { text: () => { throw Error("x"); } },
      data([]),
      data({ ...cardMsg, v: 2 }),
      data({ ...cardMsg, kind: "other" }),
      data({ ...cardMsg, extra: 1 }),
      data({ ...cardMsg, url: "https://evil.example/" }),
      data({ ...cardMsg, cardId: "javascript:alert(1)" }),
      data({ ...cardMsg, cardId: "orca:a/b:1" }),
      data({ ...cardMsg, count: 2 }),
      data({ ...cardMsg, count: 0 }),
      data({ ...cardMsg, badge: -1 }),
      data({ ...cardMsg, urgent: "no" }),
      data({ ...cardMsg, title: "x".repeat(81) }),
      data({ ...cardMsg, title: "line\nbreak" }),
      data({ ...cardMsg, title: "rtl‮override" }),
      data({ ...cardMsg, agent: "" }),
      data({ ...cardMsg, agent: "a".repeat(65) }),
      data({ ...cardMsg, agent: undefined }),
      data({ ...chatMsg, channel: "0123456789ABCDEF0123456789ABCDEF" }),
      data({ ...chatMsg, channel: "0".repeat(31) }),
      data({ ...chatMsg, channel: "0".repeat(33) }),
      data({ ...chatMsg, text: 5 }),
      data({ v: 1, kind: "test", badge: 1 }),
      data(JSON.stringify({ ...cardMsg, title: "あ".repeat(80) }) + " ".repeat(1024)),
    ]) {
      expect(w.parsePayload(bad)).toBeNull();
    }
  });

  test("D2 wording: sender + question title / sender + reply opening; waiting summary; fixed text otherwise", () => {
    const w = worker();
    const card = w.buildNotification(w.parsePayload(data(cardMsg)), "ja-JP");
    expect(card.title).toBe("Forge から新しい質問");
    expect(card.options.body).toBe("本番に反映してよいですか · 判断待ち 3 件");
    expect(card.options.tag).toBe("card:orca:Forge:12");
    expect(card.options.data.path).toBe(cardOpenPath("orca:Forge:12"));
    expect(card.options.renotify).toBe(false);
    expect(card.options.requireInteraction).toBe(false);
    const single = w.buildNotification(w.parsePayload(data({ ...cardMsg, badge: 1 })), "ja-JP");
    expect(single.options.body).toBe("本番に反映してよいですか");
    const urgent = w.buildNotification(w.parsePayload(data({ ...cardMsg, urgent: true })), "ja");
    expect(urgent.options.requireInteraction).toBe(true);
    const reply = w.buildNotification(w.parsePayload(data(chatMsg)), "en-US");
    expect(reply.title).toBe("Reply from Forge");
    expect(reply.options.body).toBe("確認しました。次はテストです");
    expect(reply.options.tag).toBe("chat:" + chatMsg.channel);
    expect(reply.options.data.path).toBe(chatOpenPath("Forge", chatMsg.channel));
    const many = w.buildNotification(w.parsePayload(data({ v: 1, kind: "card", count: 3, badge: 3, urgent: false })), "ja");
    expect([many.title, many.options.tag, many.options.data.path]).toEqual(["新しい質問 3 件", "cards", undefined]);
    const chats = w.buildNotification(w.parsePayload(data({ v: 1, kind: "chat", count: 2, badge: 0 })), "ja");
    expect([chats.title, chats.options.tag]).toEqual(["新しい返信 2 件", "chats"]);
    const fixed = w.buildNotification(null, "ja-JP");
    expect([fixed.title, fixed.options.body, fixed.options.tag, fixed.options.data.path]).toEqual(["SwipeDuck", "新しい質問が届きました。", "swipedeck-inbox", undefined]);
    const space = w.buildNotification(w.parsePayload(data({ ...cardMsg, cardId: "orca:Forge Bot:7", agent: "Forge Bot" })), "ja");
    expect(space.options.data.path).toBe("/?open=card&id=orca%3AForge%20Bot%3A7");
  });

  test("safePath: only same-origin card / chat deep links", () => {
    const w = worker();
    for (const ok of [cardOpenPath("inbox:abc"), cardOpenPath("orca:Forge:12"), chatOpenPath("Forge", "0".repeat(32))]) expect(w.safePath(ok)).toBe(ok);
    for (const bad of [
      "https://evil.example/",
      "//evil.example/?open=card&id=inbox%3Aa",
      "/\\evil.example",
      "javascript:alert(1)",
      "/?open=card&id=inbox%3Aa&next=https://evil.example",
      "/?open=chat&agent=F&channel=" + "0".repeat(31),
      "/?open=other",
      "/settings",
      "/?open=card&id=" + "a".repeat(2100),
      42,
      null,
    ]) {
      expect(w.safePath(bad)).toBeNull();
    }
  });

  test("push: shows the notification and sets the badge; a focused window on a non-Apple browser takes over instead", async () => {
    const w = worker();
    await w.push(data(cardMsg));
    expect(w.shown.map((s) => s.options.tag)).toEqual(["card:orca:Forge:12"]);
    expect(w.badges).toEqual([3]);
    const tab: FakeTab = { url: ORIGIN + "/", visibilityState: "visible", focused: true, posted: [] };
    const focused = worker({ tabs: [tab] });
    await focused.push(data(cardMsg));
    expect(focused.shown).toEqual([]);
    expect(tab.posted).toEqual([{ type: "swipedeck:arrival" }]);
    // Apple: always shown (a silent push would end the subscription).
    const appleTab: FakeTab = { ...tab, posted: [] };
    const apple = worker({ endpoint: "https://web.push.apple.com/x", tabs: [appleTab] });
    await apple.push(data(cardMsg));
    expect(apple.shown.length).toBe(1);
    expect(appleTab.posted).toEqual([]);
    // The test message always shows; a zero badge clears.
    const t2 = worker({ tabs: [{ ...tab, posted: [] }] });
    await t2.push(data({ v: 1, kind: "test" }));
    expect(t2.shown.map((s) => s.options.tag)).toEqual(["test"]);
    await t2.push(data({ v: 1, kind: "chat", count: 2, badge: 0 }));
    expect(t2.badges).toEqual(["clear"]);
    // Garbage: fixed text, never the supplied string.
    const g = worker();
    await g.push(data("private text"));
    expect(g.shown[0]!.options.body).toBe("新しい質問が届きました。");
  });

  test("notificationclick: focuses an app window and posts the checked path, else opens it; foreign paths open the inbox", async () => {
    const tab: FakeTab = { url: ORIGIN + "/?theme=onair", visibilityState: "visible", posted: [] };
    const w = worker({ tabs: [tab] });
    await w.click({ path: cardOpenPath("inbox:abc") });
    expect(tab.posted).toEqual([{ type: "swipedeck:open", path: cardOpenPath("inbox:abc") }]);
    await w.click({ path: "https://evil.example/" });
    expect(tab.posted[1]).toEqual({ type: "swipedeck:open-inbox" });
    const none = worker({ tabs: [{ url: "https://other.example/", posted: [] }] });
    await none.click({ path: chatOpenPath("Forge", "0".repeat(32)) });
    await none.click({ path: "//evil.example" });
    expect(none.opened).toEqual([ORIGIN + chatOpenPath("Forge", "0".repeat(32)), ORIGIN + "/"]);
  });
});

describe("capability routing (AC-C6)", () => {
  const base: CapabilityEnv = { androidBridge: false, secure: true, appleMobile: false, standalone: false, serviceWorker: true, pushManager: true, notification: true };
  test("table", () => {
    expect(notifyCapability(base)).toBe("push");
    expect(notifyCapability({ ...base, androidBridge: true })).toBe("android-app");
    expect(notifyCapability({ ...base, androidBridge: true, pushManager: true, notification: true })).toBe("android-app");
    // P2-8: today's app has a bridge without the (PR4) notification methods; it still counts.
    expect(hasAndroidBridge({ SwipedeckAndroid: { setThemeMode() {} } })).toBe(true);
    expect(hasAndroidBridge({ SwipedeckAndroid: { getNotificationState() {}, openSettings() {} } })).toBe(true);
    expect(hasAndroidBridge({})).toBe(false);
    expect(hasAndroidBridge({ SwipedeckAndroid: null })).toBe(false);
    expect(hasAndroidBridge({ SwipedeckAndroid: "x" })).toBe(false);
    expect(hasAndroidBridge(undefined)).toBe(false);
    expect(notifyCapability({ ...base, appleMobile: true })).toBe("ios-needs-install");
    expect(notifyCapability({ ...base, appleMobile: true, standalone: true })).toBe("push");
    expect(notifyCapability({ ...base, secure: false })).toBe("needs-https");
    expect(notifyCapability({ ...base, pushManager: false })).toBe("page-only");
    expect(notifyCapability({ ...base, notification: false })).toBe("unsupported");
    expect(notifyCapability({ ...base, serviceWorker: false })).toBe("unsupported");
  });
});

describe("Android app: the way to its own notification setting (#411 owner report)", () => {
  test("only a bridge with openSettings can open the app's settings screen", () => {
    expect(androidCanOpenSettings({ SwipedeckAndroid: { setThemeMode() {}, openSettings() {} } })).toBe(true);
    expect(androidCanOpenSettings({ SwipedeckAndroid: { setThemeMode() {} } })).toBe(false);
    expect(androidCanOpenSettings({ SwipedeckAndroid: { openSettings: "x" } })).toBe(false);
    expect(androidCanOpenSettings({})).toBe(false);
    expect(androidCanOpenSettings(undefined)).toBe(false);
  });
  test("openAndroidAppSettings calls the bridge once, and reports an older app", () => {
    let calls = 0;
    expect(openAndroidAppSettings({ SwipedeckAndroid: { openSettings: () => { calls++; } } })).toBe(true);
    expect(calls).toBe(1);
    expect(openAndroidAppSettings({ SwipedeckAndroid: { setThemeMode() {} } })).toBe(false);
    expect(openAndroidAppSettings({})).toBe(false);
  });
  test("bridge exceptions from a detached WebView are caught and return false", () => {
    const throwingGetter = Object.defineProperty({}, "SwipedeckAndroid", {
      get() { throw new Error("Java object is gone"); },
    });
    expect(androidCanOpenSettings(throwingGetter)).toBe(false);
    expect(openAndroidAppSettings(throwingGetter)).toBe(false);
    const throwingOpen = {
      SwipedeckAndroid: {
        openSettings() { throw new Error("Activity finished"); },
      },
    };
    expect(androidCanOpenSettings(throwingOpen)).toBe(true);
    expect(openAndroidAppSettings(throwingOpen)).toBe(false);
  });
});

describe("WebPushClient storage (AC-C7) and the Android app", () => {
  const names = ["navigator", "window", "location", "Notification", "localStorage", "fetch", "isSecureContext"] as const;
  const saved = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
  afterEach(() => {
    for (const [n, d] of saved) {
      if (d) Object.defineProperty(globalThis, n, d);
      else delete (globalThis as Record<string, unknown>)[n];
    }
    setToken("");
  });
  const stub = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const health = { webPushKey: Buffer.alloc(65, 4).toString("base64url"), liveEnabled: true, demoMode: false } as any;

  function browser(opts: { android?: boolean } = {}) {
    const store = new Map<string, string>();
    const posts: Array<{ url: string; body: any }> = [];
    const endpoint = "https://fcm.googleapis.com/fcm/send/device-secret-token";
    const keys = { p256dh: "BPublicKeyOfTheBrowser_secret", auth: "authSecretValue" };
    let current: any = null;
    let subscribes = 0;
    const pushManager = {
      getSubscription: async () => current,
      subscribe: async (o: any) => {
        subscribes++;
        current = { endpoint, options: o, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => ((current = null), true) };
        return current;
      },
    };
    stub("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", serviceWorker: { getRegistration: async () => ({ active: {}, pushManager }), ready: Promise.resolve(null) } });
    stub("window", { matchMedia: () => ({ matches: false }), ...(opts.android ? { SwipedeckAndroid: { getNotificationState: () => "{}" } } : {}) });
    stub("location", { protocol: "https:" });
    stub("isSecureContext", true);
    stub("Notification", { permission: "granted" });
    stub("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    stub("fetch", async (url: string, init: any) => {
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      return Response.json(body.enabled ? { ok: true, id: "Dev1ce_id_0000000000AB", stale: false } : { ok: true });
    });
    setToken("unit");
    return { store, posts, endpoint, keys, subscribes: () => subscribes };
  }

  test("the server gets endpoint + keys; localStorage keeps only the opaque device id", async () => {
    const b = browser();
    const client = new WebPushClient(() => {}, { apple: false });
    await client.refresh(health);
    expect(client.current).toBe("ready");
    expect(await client.toggle()).toBe(true);
    expect(client.current).toBe("on");
    const enrollBody = b.posts.find((p) => p.body.enabled)!.body;
    expect(enrollBody.subscription).toEqual({ endpoint: b.endpoint, keys: b.keys });
    expect(enrollBody.platform).toBe("desktop");
    expect(b.store.get(PUSH_ID_KEY)).toBe("Dev1ce_id_0000000000AB");
    const values = [...b.store.values()].join("\n");
    for (const secret of [b.endpoint, "device-secret-token", b.keys.p256dh, b.keys.auth]) expect(values.includes(secret)).toBe(false);
    // Reconcile on the next health probe re-sends the same subscription (no prompt).
    await client.refresh(health);
    expect(b.subscribes()).toBe(1);
    expect(b.posts.filter((p) => p.body.enabled).length).toBe(2);
    // Off: server removal by endpoint, id forgotten.
    expect(await client.toggle()).toBe(true);
    expect(b.posts.at(-1)!.body).toEqual({ endpoint: b.endpoint, enabled: false });
    expect(b.store.has(PUSH_ID_KEY)).toBe(false);
  });

  test("a stale device reads 'renew'; the Android app never subscribes", async () => {
    const b = browser();
    const client = new WebPushClient(() => {}, { apple: false });
    await client.refresh(health);
    await client.toggle();
    stub("fetch", async () => Response.json({ ok: true, id: "Dev1ce_id_0000000000AB", stale: true }));
    await client.refresh(health);
    expect(client.current).toBe("renew");
    expect(client.hintKey()).toBe("phonePush.renew");

    const a = browser({ android: true });
    const app = new WebPushClient(() => {}, { apple: false });
    await app.refresh(health);
    expect(app.current).toBe("android");
    expect(await app.toggle()).toBe(false);
    expect(a.subscribes()).toBe(0);
    expect(a.posts).toEqual([]);
  });

  test("desktop without server Web Push falls back to open-tab notifications", async () => {
    browser();
    const client = new WebPushClient(() => {}, { apple: false });
    await client.refresh({ ...health, webPushKey: undefined });
    expect(client.current).toBe("setup");
    expect(client.pageFallback).toBe(true);
    expect(client.hintKey()).toBe("webPush.setup");
    const iphone = new WebPushClient(() => {}, { apple: true });
    await iphone.refresh({ ...health, webPushKey: undefined });
    // An iPhone Safari tab is told to add the app to the Home Screen (never the desktop fallback).
    expect(iphone.pageFallback).toBe(false);
    expect(iphone.hintKey()).toBe("phonePush.install");
  });

  test("a worker that never activates does not hold the desktop switch (blocked or disabled service workers)", async () => {
    browser();
    const never = new Promise<never>(() => {});
    stub("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", serviceWorker: { getRegistration: async () => undefined, ready: never } });
    // Server without Web Push: answered at once from the current registration, no wait for `ready`.
    const off = new WebPushClient(() => {}, { apple: false });
    const started = Date.now();
    await off.refresh({ ...health, webPushKey: undefined });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(off.current).toBe("setup");
    expect(off.pageFallback).toBe(true);
    // Server with Web Push but no worker here: open-tab notifications after the bounded wait.
    const { activeRegistration } = await import("../../src/client/web-push-client");
    expect(await activeRegistration({ getRegistration: async () => undefined, ready: never } as any, 5)).toBeUndefined();
  });

  test("iPhone/iPad PWA recovers from pushFailed when settings reopens, and resolves phonePush.dismissed in JA/EN", async () => {
    const b = browser();
    let failMode: "abort" | "dismiss" | "none" = "abort";
    const endpoint = "https://web.push.apple.com/token";
    const keys = { p256dh: "BPublicKeyApple", auth: "authApple" };
    let current: any = null;
    const pushManager = {
      getSubscription: async () => current,
      subscribe: async (o: any) => {
        if (failMode === "abort") throw new DOMException("Registration failed - push service not available", "AbortError");
        if (failMode === "dismiss") throw new DOMException("Permission dismissed", "NotAllowedError");
        current = { endpoint, options: o, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => ((current = null), true) };
        return current;
      },
    };
    stub("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      serviceWorker: { getRegistration: async () => ({ active: {}, pushManager }), ready: Promise.resolve({ active: {}, pushManager }) },
    });
    stub("window", { matchMedia: () => ({ matches: true }) });
    stub("Notification", { permission: "granted" });

    const client = new WebPushClient(() => {}, { apple: true });
    await client.refresh(health);
    expect(client.current).toBe("ready");
    expect(await client.toggle()).toBe(false);
    expect(client.current).toBe("pushFailed");
    expect(client.pageFallback).toBe(false);
    expect(client.unavailable).toBe(true);

    // Reopening settings calls refresh(health): apple PWA must return to "ready" so the owner can retry.
    await client.refresh(health);
    expect(client.current).toBe("ready");
    expect(client.unavailable).toBe(false);

    // Dismissed prompt on iPhone PWA resolves phonePush.dismissed cleanly in both JA and EN.
    failMode = "dismiss";
    stub("Notification", { permission: "default" });
    expect(await client.toggle()).toBe(false);
    expect(client.current).toBe("dismissed");
    expect(client.unavailable).toBe(false);
    expect(client.hintKey()).toBe("phonePush.dismissed");
    try {
      setLocale("ja", { persist: false });
      expect(t(client.hintKey())).toContain("許可");
      expect(t(client.hintKey())).not.toBe("phonePush.dismissed");
      setLocale("en", { persist: false });
      expect(t(client.hintKey())).toContain("Allow");
      expect(t(client.hintKey())).not.toBe("phonePush.dismissed");
    } finally {
      resetLocaleForTests();
    }

    // Retry succeeds once Apple push service accepts the subscription.
    failMode = "none";
    stub("Notification", { permission: "granted" });
    expect(await client.toggle()).toBe(true);
    expect(client.current).toBe("on");
    expect(b.posts.some((p) => p.body.platform === "ios-pwa")).toBe(true);
  });

  test("sendTest() refuses to send and syncs state to denied when permission was revoked while settings stayed open", async () => {
    const b = browser();
    let redraws = 0;
    const client = new WebPushClient(() => { redraws++; }, { apple: false });
    await client.refresh(health);
    expect(await client.toggle()).toBe(true);
    expect(client.current).toBe("on");

    b.posts.length = 0;
    redraws = 0;
    stub("Notification", { permission: "denied" });
    expect(await client.sendTest()).toBe(false);
    expect(b.posts).toEqual([]);
    expect(client.current).toBe("denied");
    expect(redraws).toBeGreaterThan(0);
  });

  test("hintKey() resolves to an existing JA and EN dictionary entry for every reachable platform and Note", () => {
    const allNotes: Note[] = [
      "checking", "install", "demo", "https", "setup", "serverOff", "denied", "unsupported",
      "pageOnly", "android", "renew", "ready", "on", "retry", "syncError", "stopping",
      "origin", "full", "dismissed", "pushFailed",
    ];
    const platforms = [
      { apple: true, androidUA: false, canOpenSettings: false },
      { apple: false, androidUA: false, canOpenSettings: false },
      { apple: false, androidUA: true, canOpenSettings: false },
      { apple: false, androidUA: true, canOpenSettings: true },
    ];
    try {
      for (const p of platforms) {
        stub("navigator", {
          userAgent: p.apple
            ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"
            : p.androidUA
              ? "Mozilla/5.0 (Linux; Android 15; A142) Chrome/143.0.0.0 Mobile Safari/537.36"
              : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0.0.0 Safari/537.36",
        });
        stub("window", p.canOpenSettings ? { SwipedeckAndroid: { openSettings() {} } } : {});
        for (const revoked of [false, true]) {
          stub("Notification", { permission: revoked ? "denied" : "granted" });
          const client = new WebPushClient(() => {}, { apple: p.apple });
          for (const note of allNotes) {
            // iOS PWA never routes to Android app or desktop pageOnly.
            if (p.apple && (note === "android" || note === "pageOnly")) continue;
            (client as unknown as { state: Note }).state = note;
            const key = client.hintKey();
            expect(hasKey(key), `${JSON.stringify(p)} revoked=${revoked} note=${note} -> ${key}`).toBe(true);
            setLocale("ja", { persist: false });
            const jaText = t(key);
            expect(jaText.length).toBeGreaterThan(0);
            expect(jaText).not.toBe(key);
            setLocale("en", { persist: false });
            const enText = t(key);
            expect(enText.length).toBeGreaterThan(0);
            expect(enText).not.toBe(key);
          }
        }
      }
    } finally {
      resetLocaleForTests();
    }
  });
});

describe("#411 PR3 notification badge artwork", () => {
  test("badge-96.png is a 96px white silhouette on transparency, generated deterministically and cached by the shell", async () => {
    const { renderBadge } = await import("../../scripts/build");
    const { inflateSync } = await import("node:zlib");
    const png = renderBadge(96);
    expect(png.equals(renderBadge(96))).toBe(true);
    expect(png.equals(readFileSync(join(import.meta.dir, "../../public/icons/badge-96.png")))).toBe(true);
    // IHDR: 96x96, 8-bit RGBA
    expect(png.readUInt32BE(16)).toBe(96);
    expect(png.readUInt32BE(20)).toBe(96);
    expect([png[24], png[25]]).toEqual([8, 6]);
    let off = 8;
    const idat: Buffer[] = [];
    while (off < png.length) {
      const len = png.readUInt32BE(off);
      if (png.toString("ascii", off + 4, off + 8) === "IDAT") idat.push(png.subarray(off + 8, off + 8 + len));
      off += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idat));
    let opaque = 0;
    let clear = 0;
    for (let y = 0; y < 96; y++) {
      for (let x = 0; x < 96; x++) {
        const i = y * (96 * 4 + 1) + 1 + x * 4;
        const a = raw[i + 3]!;
        if (a === 0) clear++;
        else {
          expect([raw[i], raw[i + 1], raw[i + 2]]).toEqual([255, 255, 255]);
          if (a === 255) opaque++;
        }
      }
    }
    expect(opaque).toBeGreaterThan(1000);
    expect(clear).toBeGreaterThan(96 * 96 / 2);
    expect(template).toContain('"/icons/badge-96.png?v=__ASSET_VER__"');
  });
});
