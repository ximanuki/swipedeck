// #411: follow-ups to the PR1 review (EVAL_411_PR1.md, P2-1 … P2-6), on top of PR2 + PR3.
//   P2-1 the reply opening shown on a lock screen: code and images become placeholders, markup and
//        invisible / bidi characters go
//   P2-2 a device with a push subscription gets replies by push (PR2 hub + PR3 sender), including a
//        first-release iPhone once it re-enrolls with its keys
//   P2-3 a `?open=` URL only moves the view; only a notification tap may wake a snooze or mark read
//   P2-5 a visible tab that cannot load does not hold the other tabs back
//   P2-6 Web Locks that throw, and the deep-link keys alone leave the address bar
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trackVisibleTab } from "../../src/client/arrival";
import {
  consumeTapMarker,
  createDeepLinkRouter,
  TAP_MARKER_CACHE,
  TAP_MARKER_MAX_AGE_MS,
  TAP_MARKER_URL,
  type DeepLinkDeps,
} from "../../src/client/deep-link";
import { ChatLog, type ChatRow } from "../../src/server/chat-log";
import { ChatReadStore, ChatUnreadService } from "../../src/server/chat-unread";
import { createApp } from "../../src/server/index";
import { notifyPlainText } from "../../src/server/summary";
import { clipNotifyText } from "../../src/shared/notify";
import { browserKeys, decryptAes128gcm } from "./helpers/web-push";

const KEY_A = "a".repeat(32);

describe("P2-1: lock-screen excerpt", () => {
  test("fenced code and images become short placeholders; their contents never appear", () => {
    const secret = "設定しました\n```env\nOPENAI_API_KEY=sk-live-abcdef1234567890\n```\n確認してください";
    expect(notifyPlainText(secret)).toBe("設定しました （コード） 確認してください");
    expect(notifyPlainText("```\n閉じていない秘密\nもう一行")).toBe("（コード）");
    expect(notifyPlainText("~~~~sh\nexport TOKEN=x\n~~~~\nあと")).toBe("（コード） あと");
    expect(notifyPlainText("<pre>secret\nline</pre>後")).toBe("（コード） 後");
    expect(notifyPlainText("見て ![](https://x.example/a.png?token=SECRET) と ![図](a.png) と ![参照][r]"))
      .toBe("見て （画像） と （画像） と （画像）");
    expect(notifyPlainText('写真 <img src="https://x.example/p.png?sig=1" alt="p"> です')).toBe("写真 （画像） です");
  });

  test("emphasis, strike-through, HTML tags, tables and list markers go; text and inline code stay", () => {
    expect(notifyPlainText("*重要* ~~旧~~ <b>太字</b> | a | b |")).toBe("重要 旧 太字 a b");
    expect(notifyPlainText("| h1 | h2 |\n|---|:--:|\n| a | b |")).toBe("h1 h2 a b");
    expect(notifyPlainText("**本番**への反映が終わりました。`v2` です。")).toBe("本番への反映が終わりました。v2 です。");
    expect(notifyPlainText("[資料](https://x.example/doc?sig=1) を参照 <https://a.example>")).toBe("資料 を参照 https://a.example");
    expect(notifyPlainText("snake_case_name と 2*3*4 はそのまま")).toBe("snake_case_name と 2*3*4 はそのまま");
    expect(notifyPlainText("- 項目1\n1. 項目2\n> 引用\n---")).toBe("項目1 項目2 引用");
  });

  test("clipNotifyText drops bidi controls, zero-width and other format characters (ZWJ emoji stay)", () => {
    const bidi = "‮abc‬ ⁦x⁩ ‎y‏ ؜z";
    expect(clipNotifyText(bidi)).toBe("abc x y z");
    expect(clipNotifyText("ゼロ​幅﻿ ソフト­ハイフン")).toBe("ゼロ幅 ソフトハイフン");
    expect(clipNotifyText("担当 👩‍💻 です")).toBe("担当 👩‍💻 です");
    // Length is counted after the invisible characters are gone.
    expect(Array.from(clipNotifyText("​".repeat(50) + "字".repeat(100))).length).toBe(80);
  });

  test("the unread summary carries the cleaned opening; the change signature ignores it", () => {
    const log = new ChatLog(null);
    const row = (n: number, role: "owner" | "agent", text: string): ChatRow => ({
      id: `req-p21-${String(n).padStart(8, "0")}`, agent: "Forge", channel: KEY_A, title: "", source: "inbox",
      role, text, at: n, status: "received",
    });
    log.save(row(1, "owner", "鍵を設定して"), row(2, "agent", "‮設定しました\n```env\nAPI_KEY=sk-live-1234\n```\n![](https://x.example/s.png?token=T)"));
    const service = new ChatUnreadService({ log, readStore: new ChatReadStore(null), orca: null });
    const excerpt = service.summary().byChannel[KEY_A]!.excerpt!;
    expect(excerpt).toBe("設定しました （コード） （画像）");
    expect(excerpt).not.toContain("sk-live");
    expect(excerpt).not.toContain("token");
    const before = service.signature();
    expect(before).not.toContain("設定");
    expect(service.signature()).toBe(before);
  });
});

describe("P2-2: replies reach a device that has push (PR2 hub + PR3 sender)", () => {
  test("a first-release iPhone (v1 state, cards only) re-enrolls with keys and then gets the encrypted reply", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-p22-"));
    try {
      const path = join(dir, "web-push-state");
      const endpoint = "https://web.push.apple.com/p22-device";
      const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
      writeFileSync(path, JSON.stringify({ privateKey: pem, endpoints: [endpoint] }), { mode: 0o600 });
      const sent: Request[] = [];
      const host = "phone.example.test";
      const origin = "https://" + host;
      const inboxToken = "p22-inbox-credential";
      const app = createApp({
        providers: "inbox",
        token: "p22-session",
        inboxToken,
        inboxStorePath: null,
        lexiconPath: null,
        historyStorePath: null,
        chatReadStatePath: null,
        notifySettingsPath: null,
        publicUrl: origin,
        mediaPolicy: { roots: [], denied: [] },
        notifyCoalesceMs: 0,
        log: () => {},
        webPush: { path, subject: "mailto:notify@example.test", send: async (r) => (sent.push(r), new Response(null, { status: 201 })) },
      });
      try {
        const call = async (p: string, body: unknown, agent = false) => {
          const headers: Record<string, string> = { host, "content-type": "application/json" };
          if (agent) headers.authorization = `Bearer ${inboxToken}`;
          else Object.assign(headers, { origin, "x-swipedeck-token": "p22-session" });
          const res = await app.fetch(new Request(origin + p, { method: "POST", headers, body: JSON.stringify(body) }));
          return { status: res.status, data: (await res.json()) as any };
        };
        // Migrated from v1: cards only, no keys (payload-free).
        expect(app.webPush!.targets().map((t) => t.kinds)).toEqual([["card"]]);
        // The page's next health check re-sends the subscription, now with its keys.
        const keys = browserKeys();
        const enrolled = await call("/api/web-push", {
          enabled: true, key: app.webPush!.publicKey, subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, platform: "ios-pwa",
        });
        expect(enrolled.status).toBe(200);
        expect(app.webPush!.size).toBe(1);
        expect(app.webPush!.targets().map((t) => t.kinds)).toEqual([["card", "chat"]]);
        expect(JSON.parse(readFileSync(path, "utf8")).subscriptions[0].keys).toEqual({ p256dh: keys.p256dh, auth: keys.auth });

        // Enable preview (Q6 default is false) to verify code/secret redaction in reply excerpts.
        app.notifySettings.update({ showPreview: true });
        // An inbox conversation the owner started; the agent replies with a secret in a code block.
        const chId = "p22-channel";
        await call("/api/inbox/chat", { agent: "RelayBot", session: "相談", action: "poll", channelId: chId }, true);
        const channel = (await call("/api/agent/thread", { agent: "RelayBot" })).data.selected as string;
        await call("/api/agent/message", { agent: "RelayBot", channel, text: "鍵を設定して", requestId: "req-p22-1", confirmSend: true });
        const reply = await call("/api/inbox/chat", {
          agent: "RelayBot", session: "相談", action: "reply", channelId: chId, replyTo: "req-p22-1",
          text: "‮設定しました。\n```env\nAPI_KEY=sk-live-0000\n```", requestId: "rep-p22-1",
        }, true);
        expect(reply.status).toBe(200);
        for (let i = 0; i < 100 && !sent.length; i++) await Bun.sleep(10);
        await app.webPush!.idle();
        expect(sent).toHaveLength(1);
        expect(sent[0]!.headers.get("Topic")).toBe("chat");
        const plain = decryptAes128gcm(new Uint8Array(await sent[0]!.arrayBuffer()), keys).toString("utf8");
        expect(JSON.parse(plain)).toEqual({ v: 1, kind: "chat", count: 1, badge: 0, agent: "RelayBot", channel, label: "相談", text: "設定しました。 （コード）" });
        expect(plain).not.toContain("sk-live");
      } finally {
        app.webPush?.dispose();
        app.events.closeAll();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("P2-3: a link only moves the view; a notification tap may change state", () => {
  function router(opts: { cards?: string[]; snoozed?: string[]; agents?: string[] } = {}) {
    const log: string[] = [];
    const deps: DeepLinkDeps = {
      isBlocked: () => false,
      refresh: () => void log.push("refresh"),
      showCard: (id, trusted) => {
        if (!(opts.cards ?? []).includes(id)) return false;
        if ((opts.snoozed ?? []).includes(id) && !trusted) return "snoozed";
        log.push(`card ${id} ${trusted ? "tap" : "link"}`);
        return true;
      },
      openChat: async (agent, channel, trusted) => {
        if (!(opts.agents ?? []).includes(agent)) return false;
        log.push(`chat ${agent} ${channel} ${trusted ? "tap" : "link"}`);
        return true;
      },
      notice: (key) => void log.push(key),
    };
    return { log, links: createDeepLinkRouter(deps) };
  }
  const location = (search: string, hash = "") => ({ pathname: "/", search, hash });
  const history = () => {
    const urls: string[] = [];
    return { urls, replaceState: (_d: unknown, _u: string, url: string) => void urls.push(url) };
  };

  test("a page URL: view only; a snoozed card stays snoozed and the owner is told", async () => {
    const { log, links } = router({ cards: ["inbox:a"], snoozed: ["inbox:a"] });
    const h = history();
    links.takeFromLocation(location("?open=card&id=inbox%3Aa"), h);
    links.loadSucceeded(links.loadStarted());
    expect(log).toEqual(["deeplink.snoozed"]);
    expect(h.urls).toEqual(["/"]);
  });

  test("a page URL for a chat opens it without the right to mark it read", async () => {
    const { log, links } = router({ agents: ["Forge"] });
    links.takeFromLocation(location(`?open=chat&agent=Forge&channel=${KEY_A}`), history());
    links.loadSucceeded(links.loadStarted());
    await Bun.sleep(0);
    expect(log).toEqual([`chat Forge ${KEY_A} link`]);
  });

  test("the service worker hand-over (a tap with the app open) is trusted", async () => {
    const { log, links } = router({ cards: ["inbox:a"], snoozed: ["inbox:a"], agents: ["Forge"] });
    links.loadSucceeded(links.loadStarted());
    expect(links.open("/?open=card&id=inbox%3Aa")).toBe(true);
    expect(links.open(`/?open=chat&agent=Forge&channel=${KEY_A}`)).toBe(true);
    await Bun.sleep(0);
    expect(log).toEqual(["card inbox:a tap", `chat Forge ${KEY_A} tap`]);
  });

  test("a cold start from a tap: the URL is trusted only when the worker's marker vouches for it", async () => {
    const path = "/?open=card&id=inbox%3Aa";
    let answer!: (v: boolean) => void;
    const asked: string[] = [];
    const { log, links } = router({ cards: ["inbox:a"], snoozed: ["inbox:a"] });
    links.takeFromLocation(location("?open=card&id=inbox%3Aa"), history(), (p) => {
      asked.push(p);
      return new Promise<boolean>((resolve) => { answer = resolve; });
    });
    links.loadSucceeded(links.loadStarted());
    // Undecided: nothing runs yet (neither a view-only open nor a wake-up).
    expect(log).toEqual([]);
    answer(true);
    await Bun.sleep(0);
    expect(asked).toEqual([path]);
    expect(log).toEqual(["card inbox:a tap"]);

    const other = router({ cards: ["inbox:a"], snoozed: ["inbox:a"] });
    other.links.takeFromLocation(location("?open=card&id=inbox%3Aa"), history(), async () => false);
    other.links.loadSucceeded(other.links.loadStarted());
    await Bun.sleep(0);
    expect(other.log).toEqual(["deeplink.snoozed"]);
  });

  test("P2-6: only the deep-link keys leave the address bar; other query keys and the hash stay", () => {
    const { links } = router();
    const h = history();
    links.takeFromLocation(location("?theme=mist&open=card&id=inbox%3Aa&agent=x&channel=y", "#top"), h);
    expect(h.urls).toEqual(["/?theme=mist#top"]);
    links.takeFromLocation(location("?theme=mist"), h);
    expect(h.urls).toHaveLength(1);
  });

  function fakeCaches(entries = new Map<string, string>()) {
    return {
      entries,
      open: async (name: string) => {
        expect(name).toBe(TAP_MARKER_CACHE);
        return {
          match: async (url: string) => (entries.has(url) ? new Response(entries.get(url)) : undefined),
          delete: async (url: string) => entries.delete(url),
          put: async (url: string, res: Response) => void entries.set(url, await res.text()),
        };
      },
    };
  }

  test("consumeTapMarker: same path and fresh -> true once; another path, an old marker or none -> false", async () => {
    const path = "/?open=card&id=inbox%3Aa";
    const now = 1_700_000_000_000;
    const store = fakeCaches();
    store.entries.set(TAP_MARKER_URL, JSON.stringify({ path, at: now - 1000 }));
    expect(await consumeTapMarker(path, store as unknown as CacheStorage, now)).toBe(true);
    expect(store.entries.size).toBe(0);
    expect(await consumeTapMarker(path, store as unknown as CacheStorage, now)).toBe(false);
    store.entries.set(TAP_MARKER_URL, JSON.stringify({ path: "/?open=card&id=inbox%3Ab", at: now }));
    expect(await consumeTapMarker(path, store as unknown as CacheStorage, now)).toBe(false);
    expect(store.entries.size).toBe(0);
    store.entries.set(TAP_MARKER_URL, JSON.stringify({ path, at: now - TAP_MARKER_MAX_AGE_MS - 1 }));
    expect(await consumeTapMarker(path, store as unknown as CacheStorage, now)).toBe(false);
    store.entries.set(TAP_MARKER_URL, "not json");
    expect(await consumeTapMarker(path, store as unknown as CacheStorage, now)).toBe(false);
    expect(await consumeTapMarker(path, undefined, now)).toBe(false);
  });

  test("the service worker writes the marker only when it opens a window on a link", async () => {
    const template = readFileSync(join(import.meta.dir, "../../src/client/sw.template.js"), "utf8");
    const run = async (tabs: Array<{ url: string }>, path: string | null) => {
      const handlers = new Map<string, (e: any) => void>();
      const opened: string[] = [];
      const store = fakeCaches();
      const self = {
        location: { origin: "https://inbox.example.test" },
        navigator: { language: "ja-JP" },
        addEventListener: (k: string, fn: (e: any) => void) => handlers.set(k, fn),
        registration: { showNotification: async () => {} },
        clients: {
          matchAll: async () => tabs.map((t) => ({ ...t, visibilityState: "visible", focus: async () => {}, postMessage: () => {} })),
          openWindow: async (u: string) => void opened.push(u),
        },
      };
      new Function("self", "__FOLEY_ASSETS__", "caches", template)(self, [], store);
      let work: Promise<unknown> | undefined;
      handlers.get("notificationclick")!({ notification: { data: path ? { path } : {}, close() {} }, waitUntil: (p: Promise<unknown>) => (work = p) });
      await work;
      return { opened, marker: store.entries.get(TAP_MARKER_URL) };
    };
    const path = "/?open=card&id=inbox%3Aa";
    const before = Date.now();
    const cold = await run([], path);
    expect(cold.opened).toEqual(["https://inbox.example.test" + path]);
    const mark = JSON.parse(cold.marker!);
    expect(mark.path).toBe(path);
    expect(mark.at).toBeGreaterThanOrEqual(before);
    // An open tab gets the path by postMessage (trusted already): no marker.
    expect((await run([{ url: "https://inbox.example.test/" }], path)).marker).toBeUndefined();
    // No usable path: the inbox opens, nothing is vouched for.
    expect(await run([], "https://evil.example/")).toEqual({ opened: ["https://inbox.example.test/"], marker: undefined });
  });
});

describe("P2-5 / P2-6: the visible-tab lock", () => {
  function fakeLocks(opts: { throwOnRequest?: boolean } = {}) {
    const held: string[] = [];
    let requests = 0;
    return {
      get requests() { return requests; },
      held,
      request: (name: string, _o: unknown, cb: () => Promise<void>) => {
        requests++;
        if (opts.throwOnRequest) throw new Error("non-standard locks");
        held.push(name);
        return cb().then(() => void held.splice(held.indexOf(name), 1));
      },
      query: async () => ({ held: held.map((name) => ({ name })) }),
    };
  }
  const doc = () => {
    const listeners: Array<() => void> = [];
    return {
      visibilityState: "visible" as DocumentVisibilityState,
      addEventListener: (_k: string, fn: () => void) => void listeners.push(fn),
      fire() { for (const fn of listeners) fn(); },
    };
  };

  test("a visible tab holds the lock only while it can announce (loaded, not failing)", async () => {
    const d = doc();
    const locks = fakeLocks();
    let ready = false;
    const probe = trackVisibleTab(d as unknown as Document, locks as unknown as LockManager, () => ready);
    expect(locks.requests).toBe(0);
    expect(await probe()).toBe(false);
    ready = true;
    probe.sync();
    expect(await probe()).toBe(true);
    // The queue starts failing: the lock goes, so a hidden tab notifies instead.
    ready = false;
    probe.sync();
    await Bun.sleep(0);
    expect(await probe()).toBe(false);
    ready = true;
    probe.sync();
    d.visibilityState = "hidden";
    d.fire();
    await Bun.sleep(0);
    expect(await probe()).toBe(false);
  });

  test("a LockManager whose request throws synchronously behaves like no Web Locks", async () => {
    const locks = fakeLocks({ throwOnRequest: true });
    const probe = trackVisibleTab(doc() as unknown as Document, locks as unknown as LockManager);
    expect(locks.requests).toBe(1);
    expect(await probe()).toBe(false);
    const none = trackVisibleTab(doc() as unknown as Document, undefined);
    none.sync();
    expect(await none()).toBe(false);
  });
});
