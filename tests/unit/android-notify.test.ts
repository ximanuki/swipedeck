// Unit tests for the Android native notification bridge controller, seen-state reporter,
// and WebView OS-notification suppression.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  createAndroidNotifySwitch,
  createAndroidSeenReporter,
  getAndroidNotifyBridge,
  isAndroidAppHost,
  pageNotificationsEnabled,
  parseAndroidNotifyState,
  type AndroidNotifyBridge,
  type AndroidNotifySwitchElements,
} from "../../src/client/android-notify";
import { createArrivalAnnouncer } from "../../src/client/arrival";
import { createChatUnreadController } from "../../src/client/chat-unread";
import { setNotificationPreference } from "../../src/client/feature-utils";
import { resetLocaleForTests, setLocale } from "../../src/client/i18n";
import type { ChatUnreadSummary } from "../../src/shared/chat-unread";
import { installMiniDom, MiniElement, type InstalledDom } from "./helpers/mini-dom";

const throwingHost = Object.defineProperty({}, "SwipedeckAndroid", {
  get() {
    throw new Error("Java object is gone");
  },
});

function makeElements(): AndroidNotifySwitchElements {
  return {
    notifyBtn: new MiniElement("button") as unknown as HTMLButtonElement,
    notifyLabel: new MiniElement("span") as unknown as HTMLElement,
    liveBtn: new MiniElement("button") as unknown as HTMLButtonElement,
    liveLabel: new MiniElement("span") as unknown as HTMLElement,
    hintEl: new MiniElement("p") as unknown as HTMLElement,
    osSettingsBtn: new MiniElement("button") as unknown as HTMLButtonElement,
    openAppBtn: new MiniElement("button") as unknown as HTMLButtonElement,
    forgetBtn: new MiniElement("button") as unknown as HTMLButtonElement,
    testBtn: new MiniElement("button") as unknown as HTMLButtonElement,
  };
}

function makeFakeBridge(initial = { enabled: false, live: false, permission: "default", canOpenOsSettings: true }) {
  const calls = {
    getState: 0,
    setEnabled: [] as boolean[],
    setLive: [] as boolean[],
    openOs: 0,
    openSettings: 0,
    seenCards: [] as string[],
    seenReplies: [] as string[],
  };
  let state = { ...initial };
  const bridge: AndroidNotifyBridge = {
    getNotificationState() {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.getState += 1;
      return JSON.stringify(state);
    },
    setNotificationsEnabled(enabled: boolean) {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.setEnabled.push(enabled);
    },
    setLiveMonitorEnabled(enabled: boolean) {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.setLive.push(enabled);
    },
    openOsNotificationSettings() {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.openOs += 1;
    },
    openSettings() {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.openSettings += 1;
    },
    reportSeenCards(json: string) {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.seenCards.push(json);
    },
    reportSeenReplies(json: string) {
      if (this !== bridge) throw new Error("Java bridge method must be invoked on the injected object");
      calls.seenReplies.push(json);
    },
  };
  return {
    bridge,
    calls,
    setState(next: typeof state) {
      state = { ...next };
    },
  };
}

let dom: InstalledDom | undefined;
const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;

afterEach(() => {
  resetLocaleForTests();
  dom?.restore();
  dom = undefined;
  if (origLocalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
  else (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
});

describe("bridge detection and state parsing", () => {
  test("requires all three native notification methods and rejects partial or legacy hosts", () => {
    const { bridge } = makeFakeBridge();
    expect(getAndroidNotifyBridge({ SwipedeckAndroid: bridge })).toBe(bridge);
    expect(getAndroidNotifyBridge({})).toBeNull();
    expect(getAndroidNotifyBridge(undefined)).toBeNull();
    expect(getAndroidNotifyBridge(throwingHost)).toBeNull();
    expect(isAndroidAppHost(throwingHost)).toBe(true);
    expect(isAndroidAppHost({ SwipedeckMedia: {} })).toBe(true);
    expect(isAndroidAppHost({})).toBe(false);

    for (const missing of ["getNotificationState", "setNotificationsEnabled", "setLiveMonitorEnabled"] as const) {
      const partial = { ...bridge, [missing]: undefined };
      expect(getAndroidNotifyBridge({ SwipedeckAndroid: partial }), missing).toBeNull();
    }
  });

  test("rejects malformed or out-of-contract native state JSON and enforces live=false when disabled", () => {
    expect(parseAndroidNotifyState("")).toBeNull();
    expect(parseAndroidNotifyState("not-json")).toBeNull();
    expect(parseAndroidNotifyState("[]")).toBeNull();
    expect(parseAndroidNotifyState('{"enabled":true,"live":false,"permission":"unknown"}')).toBeNull();
    expect(parseAndroidNotifyState('{"enabled":"yes","live":false,"permission":"granted"}')).toBeNull();
    expect(parseAndroidNotifyState('{"enabled":false,"live":true,"permission":"granted"}')).toEqual({
      enabled: false,
      live: false,
      permission: "granted",
      canOpenOsSettings: true,
    });
    expect(parseAndroidNotifyState('{"enabled":true,"live":true,"permission":"granted","canOpenOsSettings":false}')).toEqual({
      enabled: true,
      live: true,
      permission: "granted",
      canOpenOsSettings: false,
    });
  });
});

describe("native notification switch controller", () => {
  test("invokes bridge methods as members, syncs switches bidirectionally, and handles permission denial", () => {
    dom = installMiniDom();
    setLocale("ja", { persist: false });
    const { bridge, calls, setState } = makeFakeBridge({
      enabled: false,
      live: false,
      permission: "default",
      canOpenOsSettings: true,
    });
    const host: Record<string, unknown> = { SwipedeckAndroid: bridge };
    let changes = 0;
    let denials = 0;
    const ctrl = createAndroidNotifySwitch(
      bridge,
      {
        onChange: () => {
          changes += 1;
        },
        onDenied: () => {
          denials += 1;
        },
      },
      host,
    );
    const els = makeElements();
    ctrl.sync(els);

    expect(els.notifyBtn.hidden).toBe(false);
    expect(els.notifyBtn.getAttribute("aria-checked")).toBe("false");
    expect(els.liveBtn.hidden).toBe(false);
    expect(els.liveBtn.disabled).toBe(true);
    expect(els.liveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(els.openAppBtn.hidden).toBe(true);
    expect(els.osSettingsBtn.hidden).toBe(true);
    expect(els.hintEl.hidden).toBe(true);

    // Toggling live while notifications are off is a no-op.
    expect(ctrl.toggleLive()).toBe(false);
    expect(calls.setLive).toEqual([]);

    // Request enabling notifications -> native answers denied via push callback.
    expect(ctrl.toggle()).toBe(true);
    expect(calls.setEnabled).toEqual([true]);
    const deniedState = { enabled: false, live: false, permission: "denied" as const, canOpenOsSettings: true };
    setState(deniedState);
    (host.__swipedeckAndroidNotifyState as (raw: string) => void)(JSON.stringify(deniedState));
    expect(changes).toBe(1);
    expect(denials).toBe(1);

    ctrl.sync(els);
    expect(els.notifyBtn.dataset.pushState).toBe("androidDenied");
    expect(els.hintEl.hidden).toBe(false);
    expect(els.osSettingsBtn.hidden).toBe(false);
    expect(ctrl.openOsSettings()).toBe(true);
    expect(calls.openOs).toBe(1);

    // Native pushes granted + enabled + live on -> both switches reflect ON.
    const onState = { enabled: true, live: true, permission: "granted" as const, canOpenOsSettings: true };
    setState(onState);
    (host.__swipedeckAndroidNotifyState as (raw: string) => void)(JSON.stringify(onState));
    ctrl.sync(els);
    expect(els.notifyBtn.getAttribute("aria-checked")).toBe("true");
    expect(els.notifyLabel.textContent).toBe("ON");
    expect(els.liveBtn.disabled).toBe(false);
    expect(els.liveBtn.getAttribute("aria-checked")).toBe("true");
    expect(els.liveLabel.textContent).toBe("ON");
    expect(els.osSettingsBtn.hidden).toBe(true);
    expect(els.hintEl.hidden).toBe(true);

    expect(ctrl.toggleLive()).toBe(true);
    expect(calls.setLive).toEqual([false]);
  });
});

describe("seen-state reporter and WebView notification suppression", () => {
  test("opening a channel preserves server and remaining reply sequences in the optimistic report", async () => {
    const { bridge, calls } = makeFakeBridge();
    const reporter = createAndroidSeenReporter({ SwipedeckAndroid: bridge });
    const controller = createChatUnreadController({ isDemo: () => false, onChange: reporter.replies });
    const a = "a".repeat(32);
    const b = "b".repeat(32);
    const summary: ChatUnreadSummary = {
      ok: true,
      totalUnread: 2,
      serverSeq: 42,
      latestSeqByChannel: { [a]: 41, [b]: 40 },
      byAgent: { Forge: { unreadCount: 2, unreadChannels: [a, b], latestChannelKey: a, latestAt: 5001 } },
      byChannel: {
        [a]: { unreadCount: 1, latestAt: 5001 },
        [b]: { unreadCount: 1, latestAt: 5000 },
      },
      latest: { agent: "Forge", channelKey: a, at: 5001 },
    };
    const requests = spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(summary))
      .mockResolvedValue(Response.error());
    try {
      const initial = await controller.refresh();
      controller.noteChannelViewed(a);
      expect(calls.seenReplies).toHaveLength(2);
      expect(JSON.parse(calls.seenReplies[1]!)).toEqual({
        serverSeq: 42,
        channels: { [b]: { at: 5000, seq: 40 } },
      });
      expect(controller.getSummary().latestSeqByChannel).toEqual({ [b]: 40 });
      expect(initial.latestSeqByChannel).toEqual({ [a]: 41, [b]: 40 });
    } finally {
      requests.mockRestore();
    }
  });

  test("reports bounded seen cards and unread replies with serverSeq, and no-ops on legacy hosts", () => {
    const { bridge, calls } = makeFakeBridge();
    const reporter = createAndroidSeenReporter({ SwipedeckAndroid: bridge });
    reporter.cards([{ id: "inbox:1" }, { id: "orca:Forge:2" }], true);
    expect(JSON.parse(calls.seenCards[0]!)).toEqual({
      ids: ["inbox:1", "orca:Forge:2"],
      complete: true,
    });

    const chA = "a".repeat(32);
    const chB = "b".repeat(32);
    const summary: ChatUnreadSummary = {
      ok: true,
      totalUnread: 1,
      serverSeq: 42,
      latestSeqByChannel: { [chA]: 42, [chB]: 40 },
      byAgent: { Forge: { unreadCount: 1, unreadChannels: [chA], latestChannelKey: chA, latestAt: 10_000 } },
      byChannel: {
        [chA]: { unreadCount: 1, latestAt: 10_000 },
        [chB]: { unreadCount: 0, latestAt: 9_000 },
      },
      latest: { agent: "Forge", channelKey: chA, at: 10_000 },
    };
    reporter.replies(summary);
    expect(JSON.parse(calls.seenReplies[0]!)).toEqual({
      serverSeq: 42,
      channels: { [chA]: { at: 10_000, seq: 42 } },
    });

    // Legacy APK and browser hosts silently no-op.
    const legacyReporter = createAndroidSeenReporter({ SwipedeckAndroid: { openSettings() {} } });
    expect(() => legacyReporter.cards([{ id: "inbox:1" }], true)).not.toThrow();
    expect(() => legacyReporter.replies(summary)).not.toThrow();
    const browserReporter = createAndroidSeenReporter({});
    expect(() => browserReporter.cards([{ id: "inbox:1" }], true)).not.toThrow();
  });

  test("suppresses WebView OS notifications even when localStorage is enabled and permission is granted", async () => {
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };
    setNotificationPreference(true);

    // Browser obeys localStorage preference; any Android app host (old, new, or detached) always suppresses Web OS alerts.
    expect(pageNotificationsEnabled({})).toBe(true);
    expect(pageNotificationsEnabled({ SwipedeckAndroid: { openSettings() {} } })).toBe(false);
    expect(pageNotificationsEnabled({ SwipedeckAndroid: makeFakeBridge().bridge })).toBe(false);
    expect(pageNotificationsEnabled({ SwipedeckMedia: {} })).toBe(false);
    expect(pageNotificationsEnabled(throwingHost)).toBe(false);

    // Verify end-to-end with ArrivalAnnouncer: hidden WebView calls showNotification 0 times, visible still plays sound.
    const shown: string[] = [];
    let sounds = 0;
    let visible = false;
    const androidHost = { SwipedeckAndroid: makeFakeBridge().bridge };
    const announcer = createArrivalAnnouncer({
      playSound: () => {
        sounds += 1;
      },
      visible: () => visible,
      otherTabVisible: async () => false,
      enabled: () => pageNotificationsEnabled(androidHost),
      permission: () => "granted",
      registration: async () => ({
        showNotification: async (title: string) => {
          shown.push(title);
        },
      }),
      serverKey: () => null,
      t: (k) => k,
      displayName: (a) => a,
      now: () => 1_000,
    });

    await announcer.announce([{ kind: "card", cardId: "inbox:1", agent: "Forge", title: "Review" }]);
    expect(shown).toEqual([]);
    expect(sounds).toBe(0);

    visible = true;
    await announcer.announce([{ kind: "card", cardId: "inbox:1", agent: "Forge", title: "Review" }]);
    expect(shown).toEqual([]);
    expect(sounds).toBe(1);
    announcer.dispose();
  });
});
