// #411 PR1: in-page arrival rules (SPEC §5.3 / §7), chat arrival detection (§5.4),
// notification deep links and the service worker's notificationclick routing (§4.2).
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildArrivalNotifications,
  createArrivalAnnouncer,
  createChatArrivalTracker,
  decideArrival,
  pushCoverage,
  trackVisibleTab,
  withoutViewedChannel,
  type ArrivalDeps,
  type ArrivalItem,
  type ArrivalRegistration,
  type NotifyPermission,
  type PushCoverage,
} from "../../src/client/arrival";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { createDeepLinkRouter, parseOpenPath, parseOpenSearch, type DeepLinkDeps } from "../../src/client/deep-link";
import { setLocale, t } from "../../src/client/i18n";
import { ChatLog, type ChatRow } from "../../src/server/chat-log";
import { ChatReadStore, ChatUnreadService } from "../../src/server/chat-unread";
import { computeChatUnread, type ChatUnreadRow, type ChatUnreadSummary } from "../../src/shared/chat-unread";
import { cardOpenPath, chatOpenPath } from "../../src/shared/notify";

const KEY_A = "a".repeat(32);
const KEY_B = "b".repeat(32);

const card = (n: number, title = `質問 ${n}`): ArrivalItem => ({ kind: "card", cardId: `inbox:ask${n}`, agent: "Forge", title });
const chat = (channel = KEY_A, excerpt = "反映しました"): Extract<ArrivalItem, { kind: "chat" }> => ({ kind: "chat", agent: "Forge", channel, excerpt });

describe("arrival rules (SPEC §7)", () => {
  const cases: Array<[string, { visible: boolean; enabled: boolean; permission: NotifyPermission; push: PushCoverage }, { sound: boolean; osNotification: boolean }]> = [
    ["#1 visible, no push", { visible: true, enabled: true, permission: "granted", push: "none" }, { sound: true, osNotification: false }],
    ["#1 visible, push active", { visible: true, enabled: true, permission: "granted", push: "active" }, { sound: true, osNotification: false }],
    ["#2 hidden, push active", { visible: false, enabled: true, permission: "granted", push: "active" }, { sound: false, osNotification: false }],
    ["#3 hidden, no push", { visible: false, enabled: true, permission: "granted", push: "none" }, { sound: false, osNotification: true }],
    ["#3 hidden, server push off", { visible: false, enabled: true, permission: "granted", push: "unconfigured" }, { sound: false, osNotification: true }],
    ["#3 hidden, switch off", { visible: false, enabled: false, permission: "granted", push: "none" }, { sound: false, osNotification: false }],
    ["#3 hidden, permission denied", { visible: false, enabled: true, permission: "denied", push: "none" }, { sound: false, osNotification: false }],
    ["#3 hidden, permission not asked", { visible: false, enabled: true, permission: "default", push: "none" }, { sound: false, osNotification: false }],
    ["#7 iPhone Safari tab, visible", { visible: true, enabled: false, permission: "unsupported", push: "none" }, { sound: true, osNotification: false }],
    ["#7 iPhone Safari tab, hidden", { visible: false, enabled: true, permission: "unsupported", push: "none" }, { sound: false, osNotification: false }],
  ];
  for (const [name, env, expected] of cases) {
    test(name, () => expect(decideArrival(env)).toEqual(expected));
  }
});

function harness(overrides: {
  visible?: boolean;
  enabled?: boolean;
  permission?: NotifyPermission;
  subscribed?: boolean;
  serverKey?: string | null;
  noWorker?: boolean;
  otherTabVisible?: boolean;
  delivering?: boolean;
} = {}) {
  const shown: Array<{ title: string; options: NotificationOptions }> = [];
  const state = { sounds: 0, now: 10_000, visible: overrides.visible ?? false };
  const registration: ArrivalRegistration = {
    pushManager: { getSubscription: async () => (overrides.subscribed ? {} : null) },
    showNotification: async (title, options = {}) => {
      shown.push({ title, options });
    },
  };
  const deps: ArrivalDeps = {
    playSound: () => {
      state.sounds += 1;
    },
    visible: () => state.visible,
    otherTabVisible: async () => overrides.otherTabVisible ?? false,
    enabled: () => overrides.enabled ?? true,
    permission: () => overrides.permission ?? "granted",
    registration: async () => (overrides.noWorker ? undefined : registration),
    serverKey: () => (overrides.serverKey === undefined ? null : overrides.serverKey),
    pushDelivering: () => overrides.delivering,
    t,
    displayName: (agent) => agent,
    now: () => state.now,
  };
  return { shown, state, announcer: createArrivalAnnouncer(deps) };
}

describe("arrival announcer", () => {
  afterEach(() => setLocale("ja"));

  test("visible: one sound, no OS notification", async () => {
    const h = harness({ visible: true });
    await h.announcer.announce([card(1)]);
    expect(h.state.sounds).toBe(1);
    expect(h.shown).toEqual([]);
  });

  test("hidden without push: one showNotification with the shared tag and deep link (preview OFF by default)", async () => {
    setLocale("ja");
    const h = harness();
    await h.announcer.announce([card(1, "本番に反映してよいですか")]);
    expect(h.state.sounds).toBe(0);
    expect(h.shown).toEqual([{
      title: "Forge から新しい質問",
      options: { body: "判断待ち 1 件", tag: "card:inbox:ask1", icon: `/icons/icon-192.png?v=${ASSET_VERSION}`, data: { path: "/?open=card&id=inbox%3Aask1", shownAt: expect.any(Number) } },
    }]);
  });

  test("hidden with a working push subscription: nothing from the page", async () => {
    const h = harness({ subscribed: true, serverKey: "AAAA" });
    await h.announcer.announce([card(1), chat()]);
    expect(h.state.sounds).toBe(0);
    expect(h.shown).toEqual([]);
  });

  test("P2-10: hidden with a subscription the Web Push client reports as stale or over the limit: the page notifies", async () => {
    const off = harness({ subscribed: true, serverKey: "AAAA", delivering: false });
    await off.announcer.announce([card(1)]);
    expect(off.shown.length).toBe(1);
    const on = harness({ subscribed: true, serverKey: "AAAA", delivering: true });
    await on.announcer.announce([card(1)]);
    expect(on.shown).toEqual([]);
  });

  test("hidden with a subscription the server cannot use: the page notifies", async () => {
    const h = harness({ subscribed: true, serverKey: null });
    await h.announcer.announce([card(1)]);
    expect(h.shown.length).toBe(1);
  });

  test("switch off, permission missing or no service worker: nothing", async () => {
    for (const overrides of [{ enabled: false }, { permission: "denied" as const }, { permission: "unsupported" as const }, { noWorker: true }]) {
      const h = harness(overrides);
      await h.announcer.announce([card(1)]);
      expect(h.shown).toEqual([]);
      expect(h.state.sounds).toBe(0);
    }
  });

  test("#11 three at once: one sound while visible, one notification while hidden", async () => {
    const seen = harness({ visible: true });
    await seen.announcer.announce([card(1), card(2), card(3)]);
    expect(seen.state.sounds).toBe(1);
    expect(seen.shown).toEqual([]);

    setLocale("ja");
    const away = harness();
    await away.announcer.announce([card(1, "一つめ"), card(2), card(3)]);
    expect(away.state.sounds).toBe(0);
    expect(away.shown).toEqual([{
      title: "新しい質問 3 件",
      options: { body: "判断待ち 3 件", tag: "cards", icon: `/icons/icon-192.png?v=${ASSET_VERSION}`, data: { path: "/", shownAt: expect.any(Number) } },
    }]);
  });

  test("#12 a reply to the open conversation makes no sound and no notification", async () => {
    const h = harness({ visible: true });
    await h.announcer.announce(withoutViewedChannel([chat(KEY_A)], true, KEY_A));
    expect(h.state.sounds).toBe(0);
    expect(h.shown).toEqual([]);
    expect(withoutViewedChannel([chat(KEY_A), chat(KEY_B)], true, KEY_A).map((i) => i.channel)).toEqual([KEY_B]);
    // The same conversation left open in a hidden tab is not being read.
    expect(withoutViewedChannel([chat(KEY_A)], false, KEY_A).length).toBe(1);
  });

  test("a question and a reply that land together tick once; a later arrival ticks again", async () => {
    const h = harness({ visible: true });
    await h.announcer.announce([card(1)]);
    h.state.now += 400;
    await h.announcer.announce([chat()]);
    expect(h.state.sounds).toBe(1);
    h.state.now += 1500;
    await h.announcer.announce([chat()]);
    expect(h.state.sounds).toBe(2);
  });

  test("a hidden tab stays quiet while another tab of the app is on screen", async () => {
    const h = harness({ otherTabVisible: true });
    await h.announcer.announce([card(1), chat()]);
    expect(h.state.sounds).toBe(0);
    expect(h.shown).toEqual([]);
  });

  test("the visible-tab lock is held only while the page is visible", async () => {
    const held: Array<{ name: string }> = [];
    const locks = {
      request: async (name: string, _options: unknown, callback: () => Promise<void>) => {
        const lock = { name };
        held.push(lock);
        await callback();
        held.splice(held.indexOf(lock), 1);
      },
      query: async () => ({ held: [...held] }),
    } as unknown as LockManager;
    let visibility: DocumentVisibilityState = "visible";
    let change = () => {};
    const doc = {
      get visibilityState() {
        return visibility;
      },
      addEventListener: (_type: string, fn: () => void) => {
        change = fn;
      },
    } as unknown as Document;
    const anyVisible = trackVisibleTab(doc, locks);
    expect(await anyVisible()).toBe(true);
    change();
    expect(held.length).toBe(1);
    visibility = "hidden";
    change();
    await Bun.sleep(1);
    expect(await anyVisible()).toBe(false);
    visibility = "visible";
    change();
    expect(await anyVisible()).toBe(true);
    expect(await trackVisibleTab(doc, undefined)()).toBe(false);
  });

  test("no notification when the owner comes back while the worker is being resolved", async () => {
    const h = harness();
    const pending = h.announcer.announce([card(1)]);
    h.state.visible = true;
    await pending;
    expect(h.shown).toEqual([]);
  });
});

describe("push coverage", () => {
  const key = Buffer.from([4, 1, 2, 3]);
  const encoded = key.toString("base64url");
  const reg = (subscription: unknown) => ({ pushManager: { getSubscription: async () => subscription as never } });
  const withKey = (bytes: Buffer) => ({ options: { applicationServerKey: new Uint8Array(bytes).buffer } });

  test("classifies the subscription against the key the server advertises", async () => {
    expect(await pushCoverage({}, encoded)).toBe("none");
    expect(await pushCoverage(reg(null), encoded)).toBe("none");
    expect(await pushCoverage(reg(withKey(key)), encoded)).toBe("active");
    expect(await pushCoverage(reg(withKey(Buffer.from([4, 9, 9, 9]))), encoded)).toBe("unconfigured");
    expect(await pushCoverage(reg(withKey(key)), null)).toBe("unconfigured");
    expect(await pushCoverage(reg(withKey(key)), undefined)).toBe("active");
    expect(await pushCoverage(reg({ options: { applicationServerKey: null } }), encoded)).toBe("active");
    expect(await pushCoverage({ pushManager: { getSubscription: async () => { throw new Error("blocked"); } } }, encoded)).toBe("none");
    // P2-10: a matching subscription the client reports as not delivering (stale, device limit…)
    // does not silence the hidden tab; unknown (still checking) keeps the old assumption.
    expect(await pushCoverage(reg(withKey(key)), encoded, false)).toBe("inactive");
    expect(await pushCoverage(reg(withKey(key)), encoded, true)).toBe("active");
    expect(await pushCoverage(reg(withKey(key)), encoded, undefined)).toBe("active");
    expect(decideArrival({ visible: false, enabled: true, permission: "granted", push: "inactive" }).osNotification).toBe(true);
  });
});

describe("notification text", () => {
  afterEach(() => setLocale("ja"));
  const name = (agent: string) => agent;

  test("question: sender + waiting summary by default, sender + title when showPreview is true", () => {
    setLocale("en");
    expect(buildArrivalNotifications([card(1, "Deploy to production?")], t, name)[0]).toMatchObject({
      title: "New question from Forge",
      body: "1 pending",
    });
    expect(buildArrivalNotifications([card(1, "Deploy to production?")], t, name, { showPreview: true })[0]).toMatchObject({
      title: "New question from Forge",
      body: "Deploy to production?",
    });
  });

  test("reply: sender + opening when showPreview is true, at most 80 characters, deep link to the channel", () => {
    setLocale("ja");
    const [n] = buildArrivalNotifications([chat(KEY_A, "あ".repeat(200))], t, name, { showPreview: true });
    expect(n!.title).toBe("Forge から返信");
    expect(Array.from(n!.body).length).toBe(80);
    expect(n!.body.endsWith("…")).toBe(true);
    expect(n!.tag).toBe(`chat:${KEY_A}`);
    expect(n!.path).toBe(`/?open=chat&agent=Forge&channel=${KEY_A}`);
  });

  test("a reply without text uses fixed copy", () => {
    setLocale("ja");
    expect(buildArrivalNotifications([chat(KEY_A, "")], t, name, { showPreview: true })[0]!.body).toBe("新しい返信が届きました");
    setLocale("en");
    expect(buildArrivalNotifications([chat(KEY_A, "")], t, name, { showPreview: true })[0]!.body).toBe("A new reply arrived");
  });

  test("replies in several conversations become one notification", () => {
    setLocale("ja");
    expect(buildArrivalNotifications([chat(KEY_A, "新しい方"), chat(KEY_B, "前の方")], t, name, { showPreview: true })).toEqual([
      { title: "新しい返信 2 件", body: "Forge: 新しい方（ほか 1 件）", tag: "chats", path: "/" },
    ]);
  });

  test("uses the display name on the lock screen and the raw agent name in the link", () => {
    const [n] = buildArrivalNotifications([chat(KEY_A)], t, () => "鍛冶屋");
    expect(n!.title).toContain("鍛冶屋");
    expect(n!.path).toContain("agent=Forge");
  });

  test("line breaks in a title never reach the notification", () => {
    expect(buildArrivalNotifications([card(1, "一行目\n二行目")], t, name, { showPreview: true })[0]!.body).toBe("一行目 二行目");
  });
});

describe("chat arrival detection (SPEC §5.4)", () => {
  const row = (channel: string, role: "owner" | "agent", at: number): ChatUnreadRow => ({
    id: `${role}-${channel.slice(0, 4)}-${at}`, agent: "Forge", channel, title: "", role, at, status: "received",
  });
  const summaryOf = (rows: ChatUnreadRow[], read: Record<string, number> = {}) => computeChatUnread(rows, read);
  const owners = [row(KEY_A, "owner", 1), row(KEY_B, "owner", 1)];

  test("replies already unread when the page opens are the baseline", () => {
    const tracker = createChatArrivalTracker();
    expect(tracker.observe(summaryOf([...owners, row(KEY_A, "agent", 10)]))).toEqual([]);
    expect(tracker.observe(summaryOf([...owners, row(KEY_A, "agent", 10)]))).toEqual([]);
  });

  test("a newer reply is announced once, for its channel only", () => {
    const tracker = createChatArrivalTracker();
    const first = [...owners, row(KEY_A, "agent", 10)];
    tracker.observe(summaryOf(first));
    const next = summaryOf([...first, row(KEY_B, "agent", 20)]);
    expect(tracker.observe(next)).toEqual([{ kind: "chat", agent: "Forge", channel: KEY_B, excerpt: "" }]);
    expect(tracker.observe(next)).toEqual([]);
  });

  test("a second reply in an unread channel is a new arrival", () => {
    const tracker = createChatArrivalTracker();
    tracker.observe(summaryOf([...owners, row(KEY_A, "agent", 10)]));
    expect(tracker.observe(summaryOf([...owners, row(KEY_A, "agent", 10), row(KEY_A, "agent", 30)])).map((i) => i.channel)).toEqual([KEY_A]);
  });

  test("reading a channel, or a stale summary bringing it back, announces nothing", () => {
    const tracker = createChatArrivalTracker();
    const rows = [...owners, row(KEY_A, "agent", 10)];
    tracker.observe(summaryOf(rows));
    expect(tracker.observe(summaryOf(rows, { [KEY_A]: 10 }))).toEqual([]);
    expect(tracker.observe(summaryOf(rows))).toEqual([]);
  });

  test("the first reply after an empty baseline is an arrival", () => {
    const tracker = createChatArrivalTracker();
    tracker.observe(summaryOf(owners));
    expect(tracker.observe(summaryOf([...owners, row(KEY_A, "agent", 5)])).length).toBe(1);
  });

  test("several channels come newest first, with their excerpts", () => {
    const tracker = createChatArrivalTracker();
    tracker.observe(summaryOf(owners));
    const summary: ChatUnreadSummary = summaryOf([...owners, row(KEY_A, "agent", 10), row(KEY_B, "agent", 20)]);
    summary.byChannel[KEY_B]!.excerpt = "B の返信";
    expect(tracker.observe(summary)).toEqual([
      { kind: "chat", agent: "Forge", channel: KEY_B, excerpt: "B の返信" },
      { kind: "chat", agent: "Forge", channel: KEY_A, excerpt: "" },
    ]);
  });
});

describe("unread summary excerpt", () => {
  const serviceWith = (rows: ChatRow[]) => {
    const log = new ChatLog(null);
    log.save(...rows);
    return new ChatUnreadService({ log, readStore: new ChatReadStore(null), orca: null });
  };
  const row = (n: number, role: "owner" | "agent", text: string): ChatRow => ({
    id: `req-excerpt-${String(n).padStart(8, "0")}`, agent: "Forge", channel: KEY_A, title: "", source: "inbox",
    role, text, at: n, status: "received",
  });

  test("carries the newest unread agent reply as plain text", () => {
    const service = serviceWith([
      row(1, "owner", "お願いします"),
      row(2, "agent", "古い返信"),
      row(3, "agent", "## 完了\n\n**本番**に `v2` を反映しました。[詳細](https://example.com/log)"),
      row(4, "owner", "ありがとう"),
    ]);
    expect(service.summary().byChannel[KEY_A]).toEqual({ unreadCount: 2, latestAt: 3, excerpt: "完了 本番に v2 を反映しました。詳細" });
  });

  test("is clipped to 80 characters", () => {
    const service = serviceWith([row(1, "owner", "お願い"), row(2, "agent", "字".repeat(500))]);
    expect(Array.from(service.summary().byChannel[KEY_A]!.excerpt!).length).toBe(80);
  });

  test("is absent for a reply that has no text", () => {
    const service = serviceWith([row(1, "owner", "お願い"), row(2, "agent", "")]);
    expect(service.summary().byChannel[KEY_A]).toEqual({ unreadCount: 1, latestAt: 2 });
  });
});

describe("deep link parsing (AC-C3)", () => {
  test("accepts a card or a chat", () => {
    expect(parseOpenPath("/?open=card&id=inbox%3Aabc")).toEqual({ kind: "card", cardId: "inbox:abc" });
    expect(parseOpenPath("/?open=card&id=orca%3AForge%3A12")).toEqual({ kind: "card", cardId: "orca:Forge:12" });
    expect(parseOpenPath(`/?open=chat&agent=Forge&channel=${KEY_A}`)).toEqual({ kind: "chat", agent: "Forge", channel: KEY_A });
  });

  test("round-trips the paths that notifications carry", () => {
    // Bot names may contain spaces (BOT_NAME_RE).
    expect(parseOpenPath(cardOpenPath("orca:Code Review:7"))).toEqual({ kind: "card", cardId: "orca:Code Review:7" });
    expect(parseOpenPath(cardOpenPath("orca:鍛冶屋:7"))).toEqual({ kind: "card", cardId: "orca:鍛冶屋:7" });
    expect(parseOpenPath(chatOpenPath("A & B/?#", KEY_B))).toEqual({ kind: "chat", agent: "A & B/?#", channel: KEY_B });
  });

  const rejected = [
    "/?open=card&id=javascript:alert(1)",
    "/?open=card&id=orca:a/b:1",
    "/?open=card&id=",
    "/?open=card",
    "/?open=card&id=inbox%3Aa&id=inbox%3Ab",
    `/?open=chat&agent=Forge&channel=${"a".repeat(31)}`,
    `/?open=chat&agent=Forge&channel=${"a".repeat(33)}`,
    `/?open=chat&agent=Forge&channel=${"A".repeat(32)}`,
    `/?open=chat&channel=${KEY_A}`,
    `/?open=chat&agent=%0AForge&channel=${KEY_A}`,
    "/?open=settings",
    "/?theme=onair",
    "/",
    "https://evil.example/?open=card&id=inbox%3Aabc",
    "//evil.example/?open=card&id=inbox%3Aabc",
  ];
  for (const path of rejected) {
    test(`rejects ${path}`, () => expect(parseOpenPath(path)).toBeNull());
  }

  test("rejects non-strings", () => {
    for (const value of [undefined, null, 1, {}]) expect(parseOpenPath(value)).toBeNull();
    expect(parseOpenSearch("?open=card&id=" + "a".repeat(3000))).toBeNull();
  });
});

describe("deep link router", () => {
  function router(opts: { blocked?: boolean; cards?: string[]; agents?: string[] } = {}) {
    const log: string[] = [];
    const state = { blocked: opts.blocked ?? false, cards: new Set(opts.cards ?? []) };
    const deps: DeepLinkDeps = {
      isBlocked: () => state.blocked,
      refresh: () => void log.push("refresh"),
      showCard: (id) => {
        if (!state.cards.has(id)) return false;
        log.push(`card ${id}`);
        return true;
      },
      openChat: async (agent, channel) => {
        if (!(opts.agents ?? []).includes(agent)) return false;
        log.push(`chat ${agent} ${channel}`);
        return true;
      },
      notice: (key) => void log.push(key),
    };
    return { log, state, links: createDeepLinkRouter(deps) };
  }

  test("a cold-start link waits for the first load and leaves a clean URL", () => {
    const h = router({ cards: ["inbox:abc"] });
    const replaced: string[] = [];
    h.links.takeFromLocation({ search: "?open=card&id=inbox%3Aabc", pathname: "/" }, { replaceState: (_d, _u, url) => void replaced.push(url) });
    expect(replaced).toEqual(["/"]);
    expect(h.log).toEqual([]);
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.log).toEqual(["card inbox:abc"]);
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.log).toEqual(["card inbox:abc"]);
  });

  test("an invalid link is removed from the URL and does nothing", () => {
    const h = router();
    const replaced: string[] = [];
    h.links.takeFromLocation({ search: "?open=card&id=javascript:alert(1)", pathname: "/" }, { replaceState: (_d, _u, url) => void replaced.push(url) });
    expect(replaced).toEqual(["/"]);
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.log).toEqual([]);
  });

  test("a URL without ?open= is left alone", () => {
    const h = router();
    const replaced: string[] = [];
    h.links.takeFromLocation({ search: "?theme=onair", pathname: "/" }, { replaceState: (_d, _u, url) => void replaced.push(url) });
    expect(replaced).toEqual([]);
  });

  test("a card missing from the loaded queue is fetched once more before it is called gone", () => {
    const h = router();
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.links.open("/?open=card&id=inbox%3Anew")).toBe(true);
    expect(h.log).toEqual(["refresh"]);
    h.state.cards.add("inbox:new");
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.log).toEqual(["refresh", "card inbox:new"]);
  });

  test("a fetch that was already running at tap time cannot call the card gone", () => {
    const h = router();
    h.links.loadSucceeded(h.links.loadStarted());
    const inFlight = h.links.loadStarted();
    h.links.open("/?open=card&id=inbox%3Anew");
    h.links.loadSucceeded(inFlight);
    expect(h.log).not.toContain("deeplink.cardMissing");
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.log.at(-1)).toBe("deeplink.cardMissing");
  });

  test("AC-C4: while the owner is busy the request is dropped, not replayed later", () => {
    const h = router({ cards: ["inbox:abc"], agents: ["Forge"] });
    h.links.loadSucceeded(h.links.loadStarted());
    h.state.blocked = true;
    h.links.open("/?open=card&id=inbox%3Aabc");
    h.links.open(`/?open=chat&agent=Forge&channel=${KEY_A}`);
    expect(h.log).toEqual(["deeplink.busy", "deeplink.busy"]);
    h.state.blocked = false;
    h.links.loadSucceeded(h.links.loadStarted());
    expect(h.log).toEqual(["deeplink.busy", "deeplink.busy"]);
  });

  test("an agent that is not in the bot list is refused", async () => {
    const h = router({ agents: ["Forge"] });
    h.links.loadSucceeded(h.links.loadStarted());
    h.links.open(`/?open=chat&agent=Nobody&channel=${KEY_A}`);
    await Bun.sleep(1);
    expect(h.log).toEqual(["deeplink.chatMissing"]);
    h.links.open(`/?open=chat&agent=Forge&channel=${KEY_A}`);
    await Bun.sleep(1);
    expect(h.log).toEqual(["deeplink.chatMissing", `chat Forge ${KEY_A}`]);
  });
});

describe("service worker notificationclick", () => {
  const origin = "https://inbox.example.test";
  const source = readFileSync(join(import.meta.dir, "../../src/client/sw.template.js"), "utf8")
    .replaceAll("__ASSET_VER__", "test")
    .replaceAll("__FOLEY_ASSETS__", "[]");

  function worker(tabs: Array<{ url: string; visibilityState?: string }>) {
    const handlers = new Map<string, (event: any) => void>();
    const opened: string[] = [];
    const delivered: Array<{ url: string; message: unknown }> = [];
    const shown: Array<{ title: string; options: any }> = [];
    const self = {
      location: { origin },
      navigator: { language: "ja-JP" },
      addEventListener: (type: string, fn: (event: any) => void) => handlers.set(type, fn),
      registration: {
        showNotification: async (title: string, options: any) => void shown.push({ title, options }),
      },
      clients: {
        matchAll: async () => tabs.map((tab) => ({
          ...tab,
          focus: async () => {},
          postMessage: (message: unknown) => void delivered.push({ url: tab.url, message }),
        })),
        openWindow: async (url: string) => void opened.push(url),
      },
    };
    new Function("self", source)(self);
    const fire = async (type: string, event: Record<string, unknown>) => {
      let work: Promise<unknown> | undefined;
      handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => void (work = p) });
      await work;
    };
    const click = (data: unknown) => fire("notificationclick", { notification: { close() {}, data } });
    return { opened, delivered, shown, fire, click };
  }

  const cardPath = "/?open=card&id=orca%3AForge%3A12";
  const chatPath = `/?open=chat&agent=${encodeURIComponent("鍛冶屋 2")}&channel=${KEY_A}`;

  for (const path of [cardPath, chatPath, "/?open=card&id=inbox%3Aabc"]) {
    test(`hands ${path} to the open tab`, async () => {
      const w = worker([{ url: origin + "/" }]);
      await w.click({ path });
      expect(w.delivered).toEqual([{ url: origin + "/", message: { type: "swipedeck:open", path } }]);
      expect(w.opened).toEqual([]);
    });
    test(`opens a window at ${path} when no tab exists`, async () => {
      const w = worker([{ url: origin + "/unrelated" }]);
      await w.click({ path });
      expect(w.opened).toEqual([origin + path]);
    });
  }

  test("prefers the tab that is on screen", async () => {
    const w = worker([{ url: origin + "/", visibilityState: "hidden" }, { url: origin + "/?theme=onair", visibilityState: "visible" }]);
    await w.click({ path: cardPath });
    expect(w.delivered.map((d) => d.url)).toEqual([origin + "/?theme=onair"]);
  });

  const unsafe: unknown[] = [
    undefined, null, {}, { path: 7 }, { path: "/" },
    { path: "https://evil.example/" }, { path: "//evil.example" }, { path: "/\\evil.example" },
    { path: "/api/decide" }, { path: "/?open=card&id=a&next=https://evil.example" },
    { path: `/?open=chat&agent=Forge&channel=${"A".repeat(32)}` },
    { path: "/?open=card&id=" + "a".repeat(3000) },
  ];
  unsafe.forEach((data, i) => {
    test(`opens only the inbox for unusable data #${i}`, async () => {
      const closed = worker([]);
      await closed.click(data);
      expect(closed.opened).toEqual([origin + "/"]);
      const open = worker([{ url: origin + "/" }]);
      await open.click(data);
      expect(open.delivered).toEqual([{ url: origin + "/", message: { type: "swipedeck:open-inbox" } }]);
    });
  });

  test("a push without payload still shows the fixed copy and carries no path", async () => {
    const w = worker([]);
    await w.fire("push", { data: { text: () => `{"path":"${cardPath}"}` } });
    // PR3: the shared notification options add the status-bar badge and an empty data object.
    expect(w.shown).toEqual([{ title: "SwipeDeck", options: { body: "新しい質問が届きました。", tag: "swipedeck-inbox", icon: "/icons/icon-192.png?v=test", badge: "/icons/badge-96.png?v=test", renotify: false, data: { shownAt: expect.any(Number) } } }]);
  });
});

describe("notification API usage (AC-C1)", () => {
  test("src/client never calls the Notification constructor", () => {
    const root = join(import.meta.dir, "../../src/client");
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.(ts|js)$/.test(file))
      .filter((file) => /new\s+Notification\s*\(/.test(readFileSync(join(root, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});
