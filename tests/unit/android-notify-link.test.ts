// #411 PR4: the web side of the Android notification integration — native settings bridge and
// notification deep links.

import { describe, expect, test } from "bun:test";
import {
  createAndroidNotifySwitch,
  createAndroidSeenReporter,
  getAndroidNotifyBridge,
  parseAndroidNotifyState,
  type AndroidNotifyBridge,
} from "../../src/client/android-notify";
import {
  createDeepLinkRouter,
  parseOpenPath,
  parseOpenSearch,
  type DeepLinkDeps,
  type DeepLinkNotice,
} from "../../src/client/deep-link";
import { createArrivalAnnouncer, type ArrivalRegistration } from "../../src/client/arrival";
import { pageNotificationsEnabled } from "../../src/client/android-notify";
import { cardOpenPath, chatOpenPath } from "../../src/shared/notify";

const KEY = "0123456789abcdef0123456789abcdef";

function fakeBridge(initial: { enabled: boolean; permission: string; live: boolean }) {
  let state = { ...initial };
  const calls: string[] = [];
  const bridge: AndroidNotifyBridge = {
    getNotificationState: () => JSON.stringify(state),
    setNotificationsEnabled: (on) => void calls.push(`enabled:${on}`),
    setLiveMonitorEnabled: (on) => void calls.push(`live:${on}`),
  };
  return { bridge, calls, set: (next: typeof state) => { state = { ...next }; return JSON.stringify(state); } };
}

describe("Android notification settings bridge", () => {
  test("is detected only when all three methods exist (older APKs keep the browser path)", () => {
    expect(getAndroidNotifyBridge({})).toBeNull();
    expect(getAndroidNotifyBridge({ SwipedeckAndroid: { isVoiceAvailable: () => true } })).toBeNull();
    expect(getAndroidNotifyBridge({ SwipedeckAndroid: { getNotificationState: () => "" } })).toBeNull();
    const { bridge } = fakeBridge({ enabled: false, permission: "default", live: false });
    expect(getAndroidNotifyBridge({ SwipedeckAndroid: bridge })).toBe(bridge);
  });

  test("parses only the exact state shape", () => {
    expect(parseAndroidNotifyState('{"enabled":true,"permission":"granted","live":false,"chat":true}'))
      .toEqual({ enabled: true, permission: "granted", live: false });
    for (const bad of ["", "nope", "null", "{}", '{"enabled":"yes","permission":"granted","live":false}', '{"enabled":true,"permission":"maybe","live":false}', undefined, 1]) {
      expect(parseAndroidNotifyState(bad)).toBeNull();
    }
  });

  test("shows the native state and follows pushes from the native side", () => {
    const fake = fakeBridge({ enabled: true, permission: "granted", live: true });
    const host: { __swipedeckAndroidNotifyState?: (raw: string) => void } = {};
    let changes = 0;
    const sw = createAndroidNotifySwitch(fake.bridge, { onChange: () => { changes++; }, onDenied: () => {} }, host);
    expect(sw.state()).toEqual({ enabled: true, permission: "granted", live: true });
    host.__swipedeckAndroidNotifyState!(fake.set({ enabled: false, permission: "granted", live: false }));
    expect(sw.state().enabled).toBe(false);
    expect(changes).toBe(1);
    host.__swipedeckAndroidNotifyState!("garbage");
    expect(changes).toBe(1);
  });

  test("the switch flips the native value, re-reading it first", () => {
    const fake = fakeBridge({ enabled: false, permission: "default", live: false });
    const sw = createAndroidNotifySwitch(fake.bridge, { onChange: () => {}, onDenied: () => {} }, {});
    sw.toggle();
    // Changed meanwhile on the native setup screen: the next tap must turn it off.
    fake.set({ enabled: true, permission: "granted", live: false });
    sw.toggle();
    expect(fake.calls).toEqual(["enabled:true", "enabled:false"]);
  });

  test("the live switch does nothing while notifications are off", () => {
    const fake = fakeBridge({ enabled: false, permission: "granted", live: false });
    const sw = createAndroidNotifySwitch(fake.bridge, { onChange: () => {}, onDenied: () => {} }, {});
    sw.toggleLive();
    expect(fake.calls).toEqual([]);
    fake.set({ enabled: true, permission: "granted", live: false });
    sw.toggleLive();
    expect(fake.calls).toEqual(["live:true"]);
  });

  test("a refused permission dialog is reported once, only after the owner asked to turn it on", () => {
    const fake = fakeBridge({ enabled: false, permission: "default", live: false });
    const host: { __swipedeckAndroidNotifyState?: (raw: string) => void } = {};
    let denied = 0;
    const sw = createAndroidNotifySwitch(fake.bridge, { onChange: () => {}, onDenied: () => { denied++; } }, host);
    const deniedState = JSON.stringify({ enabled: false, permission: "denied", live: false });
    host.__swipedeckAndroidNotifyState!(deniedState);
    expect(denied).toBe(0);
    fake.set({ enabled: false, permission: "default", live: false });
    sw.toggle();
    fake.set({ enabled: false, permission: "denied", live: false });
    host.__swipedeckAndroidNotifyState!(deniedState);
    host.__swipedeckAndroidNotifyState!(deniedState);
    expect(denied).toBe(1);
  });

  test("reports the loaded cards and unread replies to apps that take them, and nothing otherwise", () => {
    const calls: string[] = [];
    const bridge = {
      reportSeenCards(this: unknown, json: string) { calls.push(`${this === bridge}:cards:${json}`); },
      reportSeenReplies(this: unknown, json: string) { calls.push(`${this === bridge}:replies:${json}`); },
    };
    const reporter = createAndroidSeenReporter({ SwipedeckAndroid: bridge });
    reporter.cards([{ id: "inbox:a" }, { id: "orca:Forge:12" }]);
    reporter.replies({ [KEY]: { latestAt: 1000 } });
    reporter.replies({});
    expect(calls).toEqual([
      'true:cards:["inbox:a","orca:Forge:12"]',
      `true:replies:{"${KEY}":1000}`,
      "true:replies:{}",
    ]);
    for (const host of [{}, { SwipedeckAndroid: null }, { SwipedeckAndroid: { isVoiceAvailable: () => true } }]) {
      const silent = createAndroidSeenReporter(host);
      expect(() => { silent.cards([{ id: "inbox:a" }]); silent.replies({}); }).not.toThrow();
    }
  });

  test("a hidden page never posts an OS notification inside the Android app", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = { SwipedeckAndroid: g.SwipedeckAndroid, localStorage: Object.getOwnPropertyDescriptor(g, "localStorage") };
    let shown = 0;
    const registration: ArrivalRegistration = {
      pushManager: { getSubscription: async () => null },
      showNotification: async () => void shown++,
    };
    const announcer = createArrivalAnnouncer({
      playSound: () => {},
      visible: () => false,
      otherTabVisible: async () => false,
      enabled: () => pageNotificationsEnabled(),
      permission: () => "granted",
      registration: async () => registration,
      serverKey: () => null,
      t: (key) => key,
      displayName: (agent) => agent,
      now: () => 0,
    });
    const card = { kind: "card" as const, cardId: "inbox:a", agent: "Forge", title: "t" };
    try {
      Object.defineProperty(g, "localStorage", { configurable: true, value: { getItem: () => "1", setItem: () => {}, removeItem: () => {} } });
      delete g.SwipedeckAndroid;
      await announcer.announce([card]);
      expect(shown).toBe(1);
      g.SwipedeckAndroid = fakeBridge({ enabled: true, permission: "granted", live: false }).bridge;
      await announcer.announce([card]);
      expect(shown).toBe(1);
    } finally {
      if (saved.SwipedeckAndroid === undefined) delete g.SwipedeckAndroid; else g.SwipedeckAndroid = saved.SwipedeckAndroid;
      if (saved.localStorage) Object.defineProperty(g, "localStorage", saved.localStorage); else delete g.localStorage;
    }
  });
});

describe("notification deep-link parsing", () => {
  test("accepts card and chat links, including the ones the server builds", () => {
    expect(parseOpenPath("/?open=card&id=inbox%3Aabc")).toEqual({ kind: "card", cardId: "inbox:abc" });
    expect(parseOpenPath("/?open=card&id=orca%3AForge%3A12")).toEqual({ kind: "card", cardId: "orca:Forge:12" });
    expect(parseOpenPath(`/?open=chat&agent=Forge&channel=${KEY}`)).toEqual({ kind: "chat", agent: "Forge", channel: KEY });
    expect(parseOpenPath(cardOpenPath("orca:設計係:7"))).toEqual({ kind: "card", cardId: "orca:設計係:7" });
    expect(parseOpenPath(chatOpenPath("リレー & Bot", KEY))).toEqual({ kind: "chat", agent: "リレー & Bot", channel: KEY });
  });

  test.each([
    "/?open=card&id=javascript:alert(1)",
    "/?open=card&id=orca:a/b:1",
    "/?open=card&id=../../x",
    "/?open=card",
    "/?open=card&id=inbox:a&id=inbox:b",
    "/?open=card&id=inbox:abc%0A",
    `/?open=chat&agent=Forge&channel=${KEY.slice(1)}`,
    `/?open=chat&agent=Forge&channel=${KEY}0`,
    `/?open=chat&agent=Forge&channel=${KEY.toUpperCase()}`,
    `/?open=chat&agent=&channel=${KEY}`,
    `/?open=chat&agent=${"a".repeat(65)}&channel=${KEY}`,
    "/?open=settings",
    "/?id=inbox:abc",
    "https://evil.example/?open=card&id=inbox:abc",
    "//evil.example/?open=card&id=inbox:abc",
    `/?open=card&id=inbox:${"a".repeat(3000)}`,
  ])("rejects %s", (path) => {
    expect(parseOpenPath(path)).toBeNull();
  });

  // Same vectors as OpenTargetTest.whitespaceAndLengthFollowTheJsRules on the Android side (except card
  // ids with whitespace, see below).
  test("whitespace and length rules the Android app mirrors", () => {
    const card = (bot: string) => parseOpenSearch(new URLSearchParams({ open: "card", id: `orca:${bot}:1` }).toString());
    const chat = (agent: string) => parseOpenSearch(new URLSearchParams({ open: "chat", agent, channel: KEY }).toString());
    // Card ids follow the server's bot names, which may contain spaces (`orca:Forge Bot:7`, #411 PR1),
    // so the page accepts whitespace inside the bot segment. OpenTarget.kt still refuses it (the PR2
    // rule it was written against): an Android notification for such a bot does not open yet.
    expect(card("Forge Bot")).toEqual({ kind: "card", cardId: "orca:Forge Bot:1" });
    for (const ch of "\t\n\u000B\u000C\r         　﻿") {
      expect(chat(ch)).toBeNull();
    }
    for (const ch of "᠎​⁠") {
      expect(card(`a${ch}b`)).not.toBeNull();
      expect(chat(ch)).not.toBeNull();
    }
    expect(card("🦆".repeat(32))).not.toBeNull();
    expect(card("🦆".repeat(33))).toBeNull();
    expect(card("a".repeat(64))).not.toBeNull();
    expect(card("a".repeat(65))).toBeNull();
  });

  test("rejects non-strings", () => {
    for (const value of [null, undefined, 4, {}]) expect(parseOpenPath(value)).toBeNull();
    expect(parseOpenSearch("")).toBeNull();
  });
});

describe("notification deep-link router", () => {
  function harness(over: Partial<DeepLinkDeps> = {}) {
    const log: string[] = [];
    const notices: DeepLinkNotice[] = [];
    const cards = new Set<string>();
    const state = { blocked: false };
    const router = createDeepLinkRouter({
      isBlocked: () => state.blocked,
      refresh: () => void log.push("refresh"),
      showCard: (id) => { if (!cards.has(id)) return false; log.push(`card:${id}`); return true; },
      openChat: async (agent, channel) => { log.push(`chat:${agent}:${channel}`); return agent === "Forge"; },
      notice: (key) => void notices.push(key),
      ...over,
    });
    const load = () => router.loadSucceeded(router.loadStarted());
    return { router, log, notices, cards, state, load };
  }
  const card = "/?open=card&id=inbox%3Aabc";

  test("a URL target waits for the first load, then opens once; the query is removed at once", () => {
    const h = harness();
    const urls: string[] = [];
    h.router.takeFromLocation({ search: "?open=card&id=inbox%3Aabc", pathname: "/" }, { replaceState: (_d, _u, url) => void urls.push(url) });
    expect(urls).toEqual(["/"]);
    expect(h.log).toEqual([]);
    h.cards.add("inbox:abc");
    h.load();
    h.load();
    expect(h.log).toEqual(["card:inbox:abc"]);
  });

  test("an invalid URL target is dropped and still cleaned out of the address", () => {
    const h = harness();
    const urls: string[] = [];
    h.router.takeFromLocation({ search: "?open=card&id=javascript:x", pathname: "/" }, { replaceState: (_d, _u, url) => void urls.push(url) });
    h.load();
    expect(urls).toEqual(["/"]);
    expect(h.log).toEqual([]);
    expect(h.notices).toEqual([]);
  });

  test("a URL without ?open is left alone", () => {
    const h = harness();
    const urls: string[] = [];
    h.router.takeFromLocation({ search: "?theme=dark", pathname: "/" }, { replaceState: (_d, _u, url) => void urls.push(url) });
    expect(urls).toEqual([]);
  });

  test("a card already on the deck opens without a reload", () => {
    const h = harness();
    h.load();
    h.cards.add("inbox:abc");
    expect(h.router.open(card)).toBe(true);
    expect(h.log).toEqual(["card:inbox:abc"]);
  });

  test("a card newer than the page state is fetched first; a load already in flight does not declare it gone", () => {
    const h = harness();
    h.load();
    const inFlight = h.router.loadStarted();
    expect(h.router.open(card)).toBe(true);
    expect(h.log).toEqual(["refresh"]);
    h.router.loadSucceeded(inFlight);
    expect(h.notices).toEqual([]);
    h.cards.add("inbox:abc");
    h.load();
    expect(h.log).toEqual(["refresh", "refresh", "card:inbox:abc"]);
  });

  test("a card missing from a fetch that began after the tap is reported as answered or expired", () => {
    const h = harness();
    h.load();
    h.router.open(card);
    h.load();
    expect(h.notices).toEqual(["deeplink.cardMissing"]);
    h.load();
    expect(h.notices).toHaveLength(1);
  });

  test("does not navigate while the owner is in the middle of something, and does not retry later", () => {
    const h = harness();
    h.load();
    h.cards.add("inbox:abc");
    h.state.blocked = true;
    expect(h.router.open(card)).toBe(true);
    expect(h.router.open(`/?open=chat&agent=Forge&channel=${KEY}`)).toBe(true);
    expect(h.log).toEqual([]);
    expect(h.notices).toEqual(["deeplink.busy", "deeplink.busy"]);
    h.state.blocked = false;
    h.load();
    expect(h.log).toEqual([]);
  });

  test("opens a chat, and reports an agent this deck does not know", async () => {
    const h = harness();
    h.load();
    h.router.open(`/?open=chat&agent=Forge&channel=${KEY}`);
    h.router.open(`/?open=chat&agent=Stranger&channel=${KEY}`);
    await Bun.sleep(1);
    expect(h.log).toEqual([`chat:Forge:${KEY}`, `chat:Stranger:${KEY}`]);
    expect(h.notices).toEqual(["deeplink.chatMissing"]);
  });

  test("returns false for a path it does not accept, so the app can fall back to a navigation", () => {
    const h = harness();
    expect(h.router.open("/?open=card&id=javascript:x")).toBe(false);
  });
});
