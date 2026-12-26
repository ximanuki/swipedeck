// #411 PR2: server-side NotificationHub (new cards / chat replies detected with zero SSE streams),
// presence API, background polling switch and the `/api/summary` chat block.
// Every Orca call goes to an in-process fake runner (never the real `orca` CLI).
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RawAgentReadResult } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { createApp, type App, type AppOptions } from "../../src/server/index";
import {
  NOTIFY_COALESCE_MS,
  NOTIFY_PRESENCE_TTL_MS,
  NotificationHub,
  buildDeliveries,
  type ChatSource,
  type NotifyEvent,
  type NotifySink,
  type NotifyTarget,
  type OrcaPendingCard,
} from "../../src/server/notify/hub";
import type { RunResult, Runner } from "../../src/server/orca-adapter";
import type { ChatUnreadSummary } from "../../src/shared/chat-unread";
import {
  NOTIFY_PAYLOAD_MAX_BYTES,
  cardOpenPath,
  chatOpenPath,
  clipNotifyText,
  notifyPayloadBytes,
  type NotifyDelivery,
} from "../../src/shared/notify";

const DEV_A = "devA_phone_0000000000";
const DEV_B = "devB_laptop_000000000";
const KEY_X = "a".repeat(32);
const KEY_Y = "b".repeat(32);

class FakeSink implements NotifySink {
  devices: NotifyTarget[] = [];
  sent: Array<{ id: string; d: NotifyDelivery }> = [];
  mode: "ok" | "throw" | "reject" | "hang" = "ok";
  targets(): readonly NotifyTarget[] {
    return this.devices;
  }
  deliver(id: string, d: NotifyDelivery): void | Promise<void> {
    this.sent.push({ id, d });
    if (this.mode === "throw") throw new Error(`boom https://fcm.googleapis.com/fcm/send/${id}`);
    if (this.mode === "reject") return Promise.reject(new Error(`rejected ${id}`));
    if (this.mode === "hang") return new Promise<void>(() => {});
  }
  to(id: string) {
    return this.sent.filter((s) => s.id === id).map((s) => s.d);
  }
}

const both = (id: string): NotifyTarget => ({ id, kinds: ["card", "chat"] });
const orcaCard = (bot: string, n: number, eventId: string, title = `Item ${n}`): OrcaPendingCard => ({
  key: JSON.stringify([n, eventId]),
  cardId: `orca:${bot}:${n}`,
  agent: bot,
  title,
});
const snap = (entries: Array<[string, OrcaPendingCard[] | null]>) => new Map(entries);

function makeHub(sink: FakeSink, extra: Partial<ConstructorParameters<typeof NotificationHub>[0]> = {}) {
  const logs: string[] = [];
  let clock = 1_000_000;
  const switches: boolean[] = [];
  const hub = new NotificationHub({
    sink,
    coalesceMs: 60_000, // tests close windows explicitly with flushNow()
    now: () => clock,
    log: (m) => logs.push(m),
    onActiveChange: (a) => switches.push(a),
    ...extra,
  });
  return { hub, logs, switches, tick: (ms: number) => (clock += ms) };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await Bun.sleep(5);
  }
};

// ---------------------------------------------------------------------------
// Shared contract
// ---------------------------------------------------------------------------

describe("notify contract (shared)", () => {
  test("constants are fixed by the SPEC (2 s coalescing, 45 s presence)", () => {
    expect(NOTIFY_COALESCE_MS).toBe(2_000);
    expect(NOTIFY_PRESENCE_TTL_MS).toBe(45_000);
  });

  test("deep links only for valid ids; everything else falls back to /", () => {
    expect(cardOpenPath("inbox:abc_1")).toBe("/?open=card&id=inbox%3Aabc_1");
    expect(cardOpenPath("orca:Forge:12")).toBe("/?open=card&id=orca%3AForge%3A12");
    for (const bad of ["javascript:alert(1)", "orca:a/b:1", "orca:Forge:x", "inbox:", "inbox:a b", "", null, 5]) {
      expect(cardOpenPath(bad)).toBe("/");
    }
    expect(chatOpenPath("Forge", KEY_X)).toBe(`/?open=chat&agent=Forge&channel=${KEY_X}`);
    expect(chatOpenPath("Fo rge&x=1", KEY_X)).toBe(`/?open=chat&agent=Fo%20rge%26x%3D1&channel=${KEY_X}`);
    expect(chatOpenPath("Forge", "A".repeat(32))).toBe("/");
    expect(chatOpenPath("Forge", "a".repeat(31))).toBe("/");
    expect(chatOpenPath("", KEY_X)).toBe("/");
    expect(chatOpenPath("x".repeat(65), KEY_X)).toBe("/");
    expect(chatOpenPath("bad\nname", KEY_X)).toBe("/");
  });

  test("display text is single-line and clipped by code points", () => {
    expect(clipNotifyText("  a\n\tb\u2028c  ")).toBe("a b c");
    const long = "本".repeat(200);
    const clipped = clipNotifyText(long, 80);
    expect(Array.from(clipped)).toHaveLength(80);
    expect(clipped.endsWith("…")).toBe(true);
    expect(clipNotifyText("😀".repeat(100), 10)).toBe("😀".repeat(9) + "…");
  });
});

describe("buildDeliveries (pure)", () => {
  const card = (cardId: string, extra: Partial<Extract<NotifyEvent, { kind: "card" }>> = {}): NotifyEvent => ({
    kind: "card",
    cardId,
    agent: "Forge",
    title: "本番に反映してよいですか",
    urgent: false,
    at: 1,
    ...extra,
  });

  test("one card: preview OFF by default, preview ON carries title, deep link, tag, topic and urgency", () => {
    const [hidden] = buildDeliveries([card("orca:Forge:7")], 4);
    expect(hidden!.payload).toEqual({ v: 1, kind: "card", count: 1, badge: 4, urgent: false, cardId: "orca:Forge:7", agent: "Forge" });
    const [d, ...rest] = buildDeliveries([card("orca:Forge:7")], 4, { showPreview: true });
    expect(rest).toHaveLength(0);
    expect(d!.payload).toEqual({ v: 1, kind: "card", count: 1, badge: 4, urgent: false, cardId: "orca:Forge:7", agent: "Forge", title: "本番に反映してよいですか" });
    expect(d!.tag).toBe("card:orca:Forge:7");
    expect(d!.path).toBe("/?open=card&id=orca%3AForge%3A7");
    expect(d!.topic).toBe("card");
    expect(d!.urgency).toBe("normal");
    expect(buildDeliveries([card("inbox:a1", { urgent: true })], 1)[0]!.urgency).toBe("high");
  });

  test("a burst of cards becomes one aggregated notification without per-card text", () => {
    const out = buildDeliveries([card("inbox:a1"), card("inbox:a2", { urgent: true }), card("orca:Forge:3"), card("inbox:a1")], 9);
    expect(out).toHaveLength(1);
    expect(out[0]!.payload).toEqual({ v: 1, kind: "card", count: 3, badge: 9, urgent: true });
    expect(out[0]!.tag).toBe("cards");
    expect(out[0]!.path).toBe("/");
    expect(out[0]!.urgency).toBe("high");
  });

  test("chat: one channel hides text/label by default, carries them with showPreview; several channels aggregate", () => {
    const chat = (channelKey: string, at = 1): NotifyEvent => ({ kind: "chat", agent: "Forge", channelKey, channelLabel: "デザイン確認", text: "修正を完了しました。", at });
    const [hidden] = buildDeliveries([chat(KEY_X)], 2);
    expect(hidden!.payload).toEqual({ v: 1, kind: "chat", count: 1, badge: 2, agent: "Forge", channel: KEY_X });
    const [one] = buildDeliveries([chat(KEY_X)], 2, { showPreview: true });
    expect(one!.payload).toEqual({ v: 1, kind: "chat", count: 1, badge: 2, agent: "Forge", channel: KEY_X, label: "デザイン確認", text: "修正を完了しました。" });
    expect(one!.tag).toBe(`chat:${KEY_X}`);
    expect(one!.path).toBe(`/?open=chat&agent=Forge&channel=${KEY_X}`);
    expect(one!.topic).toBe("chat");
    const many = buildDeliveries([chat(KEY_X), chat(KEY_Y), chat(KEY_X, 5)], 0);
    expect(many).toHaveLength(1);
    expect(many[0]!.payload).toEqual({ v: 1, kind: "chat", count: 2, badge: 0 });
    expect(many[0]!.tag).toBe("chats");
  });

  test("cards and chats in the same window: one notification per kind", () => {
    const out = buildDeliveries([card("inbox:a1"), { kind: "chat", agent: "Forge", channelKey: KEY_X, at: 1 }], 1);
    expect(out.map((d) => d.topic)).toEqual(["card", "chat"]);
  });

  test("payload stays under 1 KB even with long multibyte text; title / label clipped to 80", () => {
    const longJa = "長".repeat(500);
    const [c] = buildDeliveries([card("orca:" + "B".repeat(64) + ":123456789", { agent: "A".repeat(200), title: longJa })], 3, { showPreview: true });
    expect(Array.from((c!.payload as { title: string }).title)).toHaveLength(80);
    expect((c!.payload as { agent: string }).agent.length).toBeLessThanOrEqual(64);
    expect(notifyPayloadBytes(c!.payload)).toBeLessThanOrEqual(NOTIFY_PAYLOAD_MAX_BYTES);
    const [m] = buildDeliveries([{ kind: "chat", agent: "B".repeat(64), channelKey: KEY_X, channelLabel: "🦆".repeat(300), text: "語".repeat(300), at: 1 }], 3, { showPreview: true });
    expect(notifyPayloadBytes(m!.payload)).toBeLessThanOrEqual(NOTIFY_PAYLOAD_MAX_BYTES);
    expect((m!.payload as { channel: string }).channel).toBe(KEY_X);
  });

  test("an invalid card id never becomes a deep link", () => {
    const [d] = buildDeliveries([card("orca:a/b:1")], 0);
    expect(d!.path).toBe("/");
    expect(d!.tag).toBe("cards");
    expect(JSON.stringify(d!.payload)).not.toContain("a/b");
  });
});

// ---------------------------------------------------------------------------
// NotificationHub (direct)
// ---------------------------------------------------------------------------

describe("NotificationHub", () => {
  test("idle without devices; activates on the first device and stops on the last", () => {
    const sink = new FakeSink();
    const { hub, switches } = makeHub(sink);
    expect(hub.syncTargets()).toBe(false);
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "a1", cardId: "inbox:a1", agent: "Forge", itemNumber: 1, title: "t" });
    expect(hub.queuedCount).toBe(0);
    sink.devices = [both(DEV_A)];
    expect(hub.syncTargets()).toBe(true);
    sink.devices = [];
    expect(hub.syncTargets()).toBe(false);
    expect(switches).toEqual([true, false]);
  });

  test("Orca: first snapshot is the baseline; a new ask notifies exactly once", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const { hub } = makeHub(sink);
    hub.syncTargets();
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1")]]]));
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1"), orcaCard("Forge", 2, "e2", "本番に反映してよいですか")]]]));
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", cardId: "orca:Forge:2", agent: "Forge", badge: 2 });
    expect((sink.sent[0]!.d.payload as { title?: string }).title).toBeUndefined();
    // Re-polling the same asks never re-announces.
    for (let i = 0; i < 3; i++) hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1"), orcaCard("Forge", 2, "e2")]]]));
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
  });

  test("Orca: transient gaps (empty bot list, failed read, item missing for a poll) never re-announce", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const { hub } = makeHub(sink);
    hub.syncTargets();
    const full = () => snap([["Forge", [orcaCard("Forge", 1, "e1"), orcaCard("Forge", 2, "e2")]], ["Atlas", [orcaCard("Atlas", 9, "e9")]]]);
    hub.observeOrca(full());
    hub.observeOrca(snap([])); // bot list briefly empty
    hub.observeOrca(full());
    hub.observeOrca(snap([["Forge", null], ["Atlas", null]])); // every list failed
    hub.observeOrca(full());
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1")]], ["Atlas", [orcaCard("Atlas", 9, "e9")]]])); // #2 missing once
    hub.observeOrca(full());
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
    expect(hub.orcaPendingCount).toBe(3);
  });

  test("Orca: a new ask on the same item and a bot added after the baseline both notify", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const { hub } = makeHub(sink);
    hub.syncTargets();
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1")]]]));
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1b")]]]));
    hub.flushNow();
    expect(sink.sent.map((s) => (s.d.payload as { cardId?: string }).cardId)).toEqual(["orca:Forge:1"]);
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1b")]], ["Nova", [orcaCard("Nova", 4, "n4")]]]));
    hub.flushNow();
    expect(sink.sent.map((s) => (s.d.payload as { cardId?: string }).cardId)).toEqual(["orca:Forge:1", "orca:Nova:4"]);
  });

  test("Orca: a bot whose first read failed only records once it recovers", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const { hub } = makeHub(sink);
    hub.syncTargets();
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1")]], ["Nova", null]]));
    hub.observeOrca(snap([["Forge", [orcaCard("Forge", 1, "e1")]], ["Nova", [orcaCard("Nova", 4, "n4")]]]));
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
  });

  test("inbox: one ask_created -> one card event (inbox:), duplicates ignored; urgency looked up at flush", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const urgentAsked: string[] = [];
    const { hub } = makeHub(sink, { inboxPending: () => 5, cardUrgent: (id) => (urgentAsked.push(id), true) });
    hub.syncTargets();
    const ev = { type: "ask_created" as const, source: "inbox" as const, askId: "q1", cardId: "inbox:q1", agent: "Codex", itemNumber: 3, title: "PR を出しますか" };
    hub.onProviderEvent(ev);
    hub.onProviderEvent(ev);
    expect(urgentAsked).toEqual([]); // never inside the producer's emit
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.d.payload).toMatchObject({ v: 1, kind: "card", count: 1, badge: 5, urgent: true, cardId: "inbox:q1", agent: "Codex" });
    expect((sink.sent[0]!.d.payload as { title?: string }).title).toBeUndefined();
    expect(sink.sent[0]!.d.urgency).toBe("high");
    expect(urgentAsked).toEqual(["inbox:q1"]);
  });

  test("coalescing: 3 arrivals inside the window -> one send with count 3 (real timer)", async () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const hub = new NotificationHub({ sink, coalesceMs: 40 });
    hub.syncTargets();
    for (const id of ["a1", "a2", "a3"]) {
      hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: id, cardId: `inbox:${id}`, agent: "Forge", itemNumber: 1, title: id });
      await Bun.sleep(5);
    }
    expect(sink.sent).toHaveLength(0);
    await until(() => sink.sent.length > 0);
    await Bun.sleep(60);
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", count: 3 });
    // A later arrival opens a new window.
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "a4", cardId: "inbox:a4", agent: "Forge", itemNumber: 2, title: "a4" });
    await until(() => sink.sent.length === 2);
    expect(sink.sent[1]!.d.payload).toMatchObject({ count: 1, cardId: "inbox:a4" });
    hub.dispose();
  });

  test("presence: a visible device is skipped for 45 s, others still receive; visible:false releases at once", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A), both(DEV_B)];
    const { hub, tick } = makeHub(sink);
    hub.syncTargets();
    let n = 0;
    const arrive = () => {
      n++;
      hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: `p${n}`, cardId: `inbox:p${n}`, agent: "Forge", itemNumber: n, title: "t" });
      hub.flushNow();
    };
    expect(hub.setPresence(DEV_A, true)).toBe(true);
    arrive();
    expect(sink.to(DEV_A)).toHaveLength(0);
    expect(sink.to(DEV_B)).toHaveLength(1);
    tick(44_999);
    arrive();
    expect(sink.to(DEV_A)).toHaveLength(0);
    tick(1_001 + 1_000); // 46 s after the heartbeat
    arrive();
    expect(sink.to(DEV_A)).toHaveLength(1);
    hub.setPresence(DEV_A, true);
    arrive();
    expect(sink.to(DEV_A)).toHaveLength(1);
    expect(hub.setPresence(DEV_A, false)).toBe(true);
    arrive();
    expect(sink.to(DEV_A)).toHaveLength(2);
    expect(sink.to(DEV_B)).toHaveLength(5);
  });

  test("presence: unknown or malformed ids are never tracked (bounded by the device list)", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const { hub } = makeHub(sink);
    hub.syncTargets();
    expect(hub.setPresence("devZ_unknown_00000000", true)).toBe(false);
    expect(hub.setPresence("short", true)).toBe(false);
    expect(hub.setPresence("../../etc/passwd/xxxxx", true)).toBe(false);
    expect(hub.setPresence(42, true)).toBe(false);
    expect(hub.isPresent("devZ_unknown_00000000")).toBe(false);
    // A device that unsubscribes loses its presence.
    hub.setPresence(DEV_A, true);
    expect(hub.isPresent(DEV_A)).toBe(true);
    sink.devices = [];
    hub.syncTargets();
    expect(hub.isPresent(DEV_A)).toBe(false);
  });

  test("kinds filter (D1 data model): a device only gets the kinds it subscribed to", () => {
    const sink = new FakeSink();
    sink.devices = [{ id: DEV_A, kinds: ["card"] }, { id: DEV_B, kinds: ["chat"] }];
    let summary: ChatUnreadSummary = { ok: true, totalUnread: 0, byAgent: {}, byChannel: {}, latest: null };
    const chat: ChatSource = { summary: () => summary, latestReply: () => ({ agent: "Forge", label: "相談", text: "了解" }) };
    const { hub } = makeHub(sink, { chat });
    hub.syncTargets();
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "k1", cardId: "inbox:k1", agent: "Forge", itemNumber: 1, title: "t" });
    summary = { ...summary, totalUnread: 1, byChannel: { [KEY_X]: { unreadCount: 1, latestAt: 10 } } };
    hub.checkChat();
    hub.flushNow();
    expect(sink.to(DEV_A).map((d) => d.topic)).toEqual(["card"]);
    expect(sink.to(DEV_B).map((d) => d.topic)).toEqual(["chat"]);
  });

  test("chat: baseline at activation, only a newer unread reply notifies, once per reply", () => {
    const sink = new FakeSink();
    let summary: ChatUnreadSummary = {
      ok: true,
      totalUnread: 1,
      byAgent: {},
      byChannel: { [KEY_X]: { unreadCount: 1, latestAt: 100 } },
      latest: null,
    };
    const chat: ChatSource = { summary: () => summary, latestReply: (k) => ({ agent: "Forge", label: k === KEY_X ? "X" : "Y", text: "返信" }) };
    const { hub } = makeHub(sink, { chat });
    sink.devices = [both(DEV_A)];
    hub.syncTargets();
    hub.checkChat();
    hub.flushNow();
    expect(sink.sent).toHaveLength(0); // already unread before the subscription
    summary = { ...summary, byChannel: { [KEY_X]: { unreadCount: 2, latestAt: 200 } } };
    hub.checkChat();
    hub.checkChat();
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "chat", channel: KEY_X, agent: "Forge" });
    expect((sink.sent[0]!.d.payload as { text?: string }).text).toBeUndefined();
    // Read (channel leaves byChannel), then a new reply on it -> notifies again.
    summary = { ...summary, byChannel: {} };
    hub.checkChat();
    summary = { ...summary, byChannel: { [KEY_X]: { unreadCount: 1, latestAt: 300 } } };
    hub.checkChat();
    hub.flushNow();
    expect(sink.sent).toHaveLength(2);
  });

  test("a throwing, rejecting or hanging sender never throws into the hub; logs carry no secrets", async () => {
    for (const mode of ["throw", "reject", "hang"] as const) {
      const sink = new FakeSink();
      sink.mode = mode;
      sink.devices = [both(DEV_A)];
      const { hub, logs } = makeHub(sink);
      hub.syncTargets();
      hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "s1", cardId: "inbox:s1", agent: "Forge", itemNumber: 1, title: "秘密の題名" });
      expect(() => hub.flushNow()).not.toThrow();
      await Bun.sleep(5);
      expect(sink.sent).toHaveLength(1);
      for (const l of logs) {
        expect(l).not.toContain(DEV_A);
        expect(l).not.toContain("fcm.googleapis.com");
        expect(l).not.toContain("秘密の題名");
      }
      if (mode !== "hang") expect(logs).toContain("[notify] delivery failed");
    }
  });

  test("dispose stops monitoring and drops the open window", () => {
    const sink = new FakeSink();
    sink.devices = [both(DEV_A)];
    const { hub, switches } = makeHub(sink);
    hub.syncTargets();
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "d1", cardId: "inbox:d1", agent: "Forge", itemNumber: 1, title: "t" });
    hub.dispose();
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
    expect(switches).toEqual([true, false]);
    expect(hub.syncTargets()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// createApp integration (fake orca runner, zero SSE streams)
// ---------------------------------------------------------------------------

const ORIGIN = "http://127.0.0.1:4177";
const INBOX_TOKEN = "notify-hub-test-token-".padEnd(48, "n");
const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

interface OrcaFixture {
  bots: Array<{ id: string; name: string; paused: boolean }>;
  items: Record<string, Array<Record<string, unknown>>>;
  failList: Set<string>;
  chats: Array<{ id: string; title: string; home: boolean }>;
  reads: Record<string, RawAgentReadResult>;
  calls: string[][];
}

const apps: App[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) {
    app.notifyHub?.dispose();
    app.events.closeAll();
    app.inbox?.dispose();
  }
});

function harness(extra: Partial<AppOptions> = {}, opts: { providers?: AppOptions["providers"] } = {}) {
  const fx: OrcaFixture = {
    bots: [{ id: "forge-1", name: "Forge", paused: false }],
    items: { Forge: [{ number: 1, status: "needs-you", title: "既存の質問", owner: { name: "Forge" }, question: { eventId: "ev-1" } }] },
    failList: new Set(),
    chats: [{ id: "chat-side", title: "デザイン確認", home: false }],
    reads: {},
    calls: [],
  };
  const runner: Runner = async (args) => {
    fx.calls.push(args);
    const head = args.slice(0, 2).join(" ");
    if (head === "bot list") return ok({ bots: fx.bots });
    if (head === "bot chats") return ok({ bot: "Forge", chats: fx.chats });
    if (head === "bot item" && args[2] === "list") {
      const bot = args[args.indexOf("--bot") + 1]!;
      if (fx.failList.has(bot)) return { code: 1, stdout: "", stderr: "transient" };
      const items = fx.items[bot] ?? [];
      return ok({ items, counts: { needs_you: items.length } });
    }
    if (head === "bot item" && args[2] === "show") {
      const n = Number(args[3]);
      const item = Object.values(fx.items).flat().find((it) => it.number === n) ?? { number: n };
      return ok({ item, events: [] });
    }
    if (head === "agent read") return ok(fx.reads[args[2]!] ?? { orcaSessionId: args[2], kind: "chat", state: "done", entries: [] });
    if (head === "agent send") return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
    if (head === "worktree ps") return ok({ worktrees: [] });
    if (head === "bot work") return ok({ items: [] });
    throw new Error("unexpected CLI: " + args.join(" "));
  };
  const sink = new FakeSink();
  const app = createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    demoMode: false,
    liveEnabled: true,
    demoShareEnabled: false,
    providers: opts.providers ?? "all",
    publicUrl: null,
    allowedHosts: ["127.0.0.1:4177", "127.0.0.1"],
    lexiconPath: null,
    historyStorePath: null,
    chatReadStatePath: null,
    chatUnreadSyncCooldownMs: 0,
    inboxStorePath: null,
    notifySettingsPath: null,
    inboxToken: INBOX_TOKEN,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] },
    runner,
    ssePollMs: 20,
    notifySink: sink,
    notifyCoalesceMs: 30,
    ...extra,
  });
  apps.push(app);
  const call = async (path: string, o: { method?: string; body?: unknown; auth?: "browser" | "agent" | "none" } = {}) => {
    const method = o.method ?? (o.body === undefined ? "GET" : "POST");
    const headers: Record<string, string> = { host: "127.0.0.1:4177", origin: ORIGIN };
    if (o.body !== undefined) headers["content-type"] = "application/json";
    if ((o.auth ?? "browser") === "browser") headers["x-swipedeck-token"] = app.token;
    if (o.auth === "agent") {
      headers.authorization = `Bearer ${INBOX_TOKEN}`;
      delete headers.origin;
    }
    const res = await app.fetch(new Request(ORIGIN + path, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined }));
    return { status: res.status, data: (await res.json()) as any };
  };
  const subscribe = (...ids: string[]) => {
    sink.devices = ids.map(both);
    app.notifyHub!.syncTargets();
  };
  return { app, fx, sink, call, subscribe };
}

describe("createApp wiring", () => {
  test("a sender with no devices: hub idle, no background polling, zero CLI calls", async () => {
    const { app, fx } = harness();
    expect(app.notifyHub).not.toBeNull();
    expect(app.notifyHub!.isActive).toBe(false);
    await Bun.sleep(60);
    expect(app.events.pollerActive).toBe(false);
    expect(fx.calls).toEqual([]);
  });

  test("no sender (D6: contact not configured) -> no hub, presence 404", async () => {
    const { app, call } = harness({ notifySink: null });
    expect(app.notifyHub).toBeNull();
    const r = await call("/api/notify/presence", { body: { id: DEV_A, visible: true } });
    expect(r.status).toBe(404);
    expect(r.data.code).toBe("notify_disabled");
  });

  test("demo mode, LIVE off and providers off never create a hub, even with a sender", async () => {
    const demo = harness({ demoMode: true });
    expect(demo.app.notifyHub).toBeNull();
    expect((await demo.call("/api/notify/presence", { body: { id: DEV_A, visible: true } })).status).toBe(404);
    const off = harness({ liveEnabled: false });
    expect(off.app.notifyHub).toBeNull();
    expect(off.fx.calls).toEqual([]);
  });

  test("zero SSE streams: Orca new ask detected by the background poll; stops when the last device leaves", async () => {
    const { app, fx, sink, subscribe } = harness();
    expect(app.events.clientCount).toBe(0);
    subscribe(DEV_A);
    expect(app.events.backgroundPolling).toBe(true);
    await until(() => app.events.pollerActive && fx.calls.filter((c) => c[2] === "list").length >= 2);
    // Baseline: the already-waiting #1 is never announced.
    await Bun.sleep(80);
    expect(sink.sent).toHaveLength(0);
    // Background polls are light: no fleet-wide `worktree ps`.
    expect(fx.calls.some((c) => c[0] === "worktree")).toBe(false);
    fx.items.Forge!.push({ number: 2, status: "needs-you", title: "本番に反映してよいですか", owner: { name: "Forge" }, question: { eventId: "ev-2" } });
    await until(() => sink.sent.length >= 1);
    await Bun.sleep(100);
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.id).toBe(DEV_A);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", count: 1, cardId: "orca:Forge:2", agent: "Forge", badge: 2 });
    expect((sink.sent[0]!.d.payload as { title?: string }).title).toBeUndefined();
    expect(sink.sent[0]!.d.path).toBe("/?open=card&id=orca%3AForge%3A2");
    // Still zero streams the whole time.
    expect(app.events.clientCount).toBe(0);

    // Comment / in-progress churn on existing asks never notifies.
    fx.items.Forge![0]!.lastEventId = "comment-9";
    fx.items.Forge![1]!.lastEventId = "comment-10";
    await Bun.sleep(100);
    expect(sink.sent).toHaveLength(1);

    // Transient empty bot list, then back: no re-announcement.
    const bots = fx.bots;
    fx.bots = [];
    await Bun.sleep(80);
    fx.bots = bots;
    await Bun.sleep(80);
    // One failed list, then back.
    fx.failList.add("Forge");
    await Bun.sleep(80);
    fx.failList.delete("Forge");
    await Bun.sleep(80);
    expect(sink.sent).toHaveLength(1);

    // Last device leaves: the poller stops (no streams) and CLI calls stop.
    subscribe();
    expect(app.events.backgroundPolling).toBe(false);
    await until(() => !app.events.pollerActive);
    await Bun.sleep(30);
    const after = fx.calls.length;
    await Bun.sleep(100);
    expect(fx.calls.length).toBe(after);
  });

  test("an SSE stream closing does not stop background monitoring", async () => {
    const { app, fx, sink, call, subscribe } = harness();
    subscribe(DEV_A);
    const ctl = new AbortController();
    const res = await app.fetch(new Request(`${ORIGIN}/api/events`, { headers: { host: "127.0.0.1:4177" }, signal: ctl.signal }));
    expect(res.status).toBe(200);
    await until(() => app.events.clientCount === 1);
    ctl.abort();
    await until(() => app.events.clientCount === 0);
    expect(app.events.pollerActive).toBe(true);
    await Bun.sleep(60);
    fx.items.Forge!.push({ number: 3, status: "needs-you", title: "新しい質問", owner: { name: "Forge" }, question: { eventId: "ev-3" } });
    await until(() => sink.sent.length === 1);
    expect((sink.sent[0]!.d.payload as { cardId: string }).cardId).toBe("orca:Forge:3");
    void call;
  });

  test("inbox ask -> one card notification (inbox:); asks created before the subscription are not announced", async () => {
    const { sink, call, subscribe } = harness({}, { providers: "inbox" });
    const before = await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: "前からある質問", question: "どうしますか？" } });
    expect(before.status).toBe(201);
    subscribe(DEV_A);
    const r = await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: "PR を出しますか", question: "出しますか？" } });
    expect(r.status).toBe(201);
    await until(() => sink.sent.length === 1);
    await Bun.sleep(60);
    expect(sink.sent).toHaveLength(1);
    const p = sink.sent[0]!.d.payload as { cardId: string; title?: string; agent: string; badge: number };
    expect(p.cardId.startsWith("inbox:")).toBe(true);
    expect(p.cardId).toBe(r.data.ask.cardId);
    expect(p.title).toBeUndefined();
    expect(p.agent).toBe("Codex");
    expect(p.badge).toBe(2);
  });

  test("a hanging sender never delays the agent's ask (POST /api/inbox/asks)", async () => {
    const { sink, call, subscribe } = harness({ notifyCoalesceMs: 0 }, { providers: "inbox" });
    sink.mode = "hang";
    subscribe(DEV_A);
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const r = await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: `質問 ${i}`, question: "どうしますか？" } });
      expect(r.status).toBe(201);
      expect(performance.now() - t0).toBeLessThan(1000);
      await Bun.sleep(10);
    }
    expect(sink.sent.length).toBeGreaterThanOrEqual(1);
  });

  test("coalescing through the API: 3 inbox asks in a burst -> one send with count 3", async () => {
    const { sink, call, subscribe } = harness({ notifyCoalesceMs: 150 }, { providers: "inbox" });
    subscribe(DEV_A);
    await Promise.all(
      [1, 2, 3].map((i) => call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: `質問 ${i}`, question: "？" } })),
    );
    await until(() => sink.sent.length >= 1);
    await Bun.sleep(200);
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", count: 3, badge: 3 });
    expect(sink.sent[0]!.d.tag).toBe("cards");
  });

  test("zero SSE streams: an Orca chat reply (accepted owner message) is detected by the background sync", async () => {
    const { app, fx, sink, call, subscribe } = harness();
    const thread = (await call("/api/agent/thread", { body: { agent: "Forge" } })).data;
    const side = thread.channels.find((c: { title: string }) => c.title === "デザイン確認");
    expect(side).toBeTruthy();
    const sent = await call("/api/agent/message", {
      body: { agent: "Forge", channel: side.key, text: "進捗を教えて", requestId: "req-notify-01", confirmSend: true },
    });
    expect(sent.data.message.status).toBe("accepted");
    subscribe(DEV_A);
    expect(app.events.clientCount).toBe(0);
    await Bun.sleep(60);
    expect(sink.sent).toHaveLength(0);
    app.notifySettings.update({ showPreview: true });
    fx.reads["chat-side"] = {
      orcaSessionId: "chat-side",
      kind: "chat",
      state: "done",
      entries: [
        { kind: "message", role: "user", text: "進捗を教えて" },
        { kind: "message", role: "assistant", text: "**デザイン確認**の修正を完了しました。\n次は本番です。" },
      ],
    } as RawAgentReadResult;
    await until(() => sink.sent.some((s) => s.d.topic === "chat"));
    await Bun.sleep(100);
    const chats = sink.sent.filter((s) => s.d.topic === "chat");
    expect(chats).toHaveLength(1);
    expect(chats[0]!.d.payload).toMatchObject({ kind: "chat", count: 1, agent: "Forge", channel: side.key, label: "デザイン確認" });
    expect((chats[0]!.d.payload as { text: string }).text).toBe("デザイン確認の修正を完了しました。 次は本番です。");
    expect(chats[0]!.d.path).toBe(`/?open=chat&agent=Forge&channel=${side.key}`);
    expect(app.events.clientCount).toBe(0);

    // Reading the channel never notifies.
    const before = sink.sent.length;
    expect((await call("/api/agent/read", { body: { channelKey: side.key } })).status).toBe(200);
    await call("/api/agent/thread", { body: { agent: "Forge", channel: side.key } });
    await Bun.sleep(100);
    expect(sink.sent.length).toBe(before);
  });

  test("inbox chat reply -> exactly one chat notification; reading it does not notify", async () => {
    const { sink, call, subscribe } = harness({}, { providers: "inbox" });
    const chId = "inbox-ch-notify";
    await call("/api/inbox/chat", { auth: "agent", body: { agent: "RelayBot", session: "相談A", action: "poll", channelId: chId } });
    const thread = (await call("/api/agent/thread", { body: { agent: "RelayBot" } })).data;
    const channelKey = thread.selected as string;
    await call("/api/agent/message", { body: { agent: "RelayBot", channel: channelKey, text: "確認よろしく", requestId: "req-inbox-n1", confirmSend: true } });
    subscribe(DEV_A);
    const rep = await call("/api/inbox/chat", {
      auth: "agent",
      body: { agent: "RelayBot", session: "相談A", action: "reply", channelId: chId, replyTo: "req-inbox-n1", text: "了解しました！", requestId: "rep-inbox-n1" },
    });
    expect(rep.status).toBe(200);
    await until(() => sink.sent.length === 1);
    await Bun.sleep(60);
    expect(sink.sent).toHaveLength(1);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "chat", agent: "RelayBot", channel: channelKey });
    expect((sink.sent[0]!.d.payload as { text?: string }).text).toBeUndefined();
    await call("/api/agent/read", { body: { channelKey } });
    await Bun.sleep(60);
    expect(sink.sent).toHaveLength(1);
  });

  test("POST /api/notify/presence: CSRF/Origin guarded, validated, and suppresses only that device", async () => {
    const { app, sink, call, subscribe } = harness({}, { providers: "inbox" });
    subscribe(DEV_A, DEV_B);
    // No CSRF token -> 403.
    expect((await call("/api/notify/presence", { body: { id: DEV_A, visible: true }, auth: "none" })).status).toBe(403);
    // Foreign Origin -> 403.
    const foreign = await app.fetch(
      new Request(`${ORIGIN}/api/notify/presence`, {
        method: "POST",
        headers: { host: "127.0.0.1:4177", origin: "https://evil.example", "content-type": "application/json", "x-swipedeck-token": app.token },
        body: JSON.stringify({ id: DEV_A, visible: true }),
      }),
    );
    expect(foreign.status).toBe(403);
    expect((await call("/api/notify/presence", { method: "GET" })).status).toBe(405);
    for (const body of [{ id: DEV_A }, { id: "x", visible: true }, { id: DEV_A, visible: "yes" }, [DEV_A]]) {
      const r = await call("/api/notify/presence", { body });
      expect(r.status).toBe(400);
      // A non-object body is already refused by the shared JSON reader.
      expect(Array.isArray(body) ? "bad_body" : "bad_presence").toBe(r.data.code);
    }
    const unknown = await call("/api/notify/presence", { body: { id: "devZ_unknown_00000000", visible: true } });
    expect(unknown.data).toEqual({ ok: true, tracked: false });
    const okRes = await call("/api/notify/presence", { body: { id: DEV_A, visible: true } });
    expect(okRes.status).toBe(200);
    expect(okRes.data).toEqual({ ok: true, tracked: true });
    await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: "見ている端末には送らない", question: "？" } });
    await until(() => sink.sent.length >= 1);
    await Bun.sleep(60);
    expect(sink.to(DEV_A)).toHaveLength(0);
    expect(sink.to(DEV_B)).toHaveLength(1);
    await call("/api/notify/presence", { body: { id: DEV_A, visible: false } });
    await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: "閉じたら届く", question: "？" } });
    await until(() => sink.to(DEV_A).length === 1);
    expect(sink.to(DEV_B)).toHaveLength(2);
  });

  test("presence expires after 45 s on the injected clock (46 s later the device gets notifications)", async () => {
    let clock = 5_000_000;
    const { sink, call, subscribe } = harness({ notifyNow: () => clock }, { providers: "inbox" });
    subscribe(DEV_A);
    await call("/api/notify/presence", { body: { id: DEV_A, visible: true } });
    clock += 45_000 - 1;
    await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: "a", question: "？" } });
    await Bun.sleep(80);
    expect(sink.to(DEV_A)).toHaveLength(0);
    clock += 1_001 + 1_000;
    await call("/api/inbox/asks", { auth: "agent", body: { agent: "Codex", title: "b", question: "？" } });
    await until(() => sink.to(DEV_A).length === 1);
  });
});

describe("GET /api/summary chat block", () => {
  test("live: chat block reports unread replies; existing fields unchanged", async () => {
    const { app, call } = harness({}, { providers: "inbox" });
    const empty = await call("/api/summary");
    expect(empty.status).toBe(200);
    expect(empty.data.chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 0 });
    for (const k of ["ok", "pendingCount", "urgentCount", "topCards", "activeWork", "serverTime"]) expect(k in empty.data).toBe(true);

    const chId = "inbox-ch-summary";
    await call("/api/inbox/chat", { auth: "agent", body: { agent: "RelayBot", session: "相談B", action: "poll", channelId: chId } });
    const thread = (await call("/api/agent/thread", { body: { agent: "RelayBot" } })).data;
    const channelKey = thread.selected as string;
    await call("/api/agent/message", { body: { agent: "RelayBot", channel: channelKey, text: "どう？", requestId: "req-sum-01", confirmSend: true } });
    await call("/api/inbox/chat", {
      auth: "agent",
      body: { agent: "RelayBot", session: "相談B", action: "reply", channelId: chId, replyTo: "req-sum-01", text: "完了です", requestId: "rep-sum-01" },
    });
    // Default showPreview=false omits channelLabel on /api/summary (U3 Q6)
    const s = await call("/api/summary");
    expect(s.data.chat.totalUnread).toBe(1);
    expect(s.data.chat.latest).toMatchObject({ agent: "RelayBot", channelKey });
    expect(s.data.chat.latest.channelLabel).toBeUndefined();
    expect(typeof s.data.chat.latest.at).toBe("number");

    // Enabling showPreview=true restores channelLabel
    app.notifySettings.update({ showPreview: true });
    const sPreview = await call("/api/summary");
    expect(sPreview.data.chat.latest).toMatchObject({ agent: "RelayBot", channelKey, channelLabel: "相談B" });
  });

  test("demo: chat.totalUnread === 0", async () => {
    const { call } = harness({ demoMode: true });
    const s = await call("/api/summary");
    expect(s.status).toBe(200);
    expect(s.data.chat).toEqual({ totalUnread: 0, latest: null });
    const forced = await call("/api/summary?mode=demo");
    expect(forced.data.chat.totalUnread).toBe(0);
  });
});

describe("hygiene", () => {
  test("PR2 sources never touch the iPhone files reserved for #408 and keep runtime deps at zero", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dir, "../../package.json"), "utf8"));
    expect(pkg.dependencies).toEqual({});
    const hub = readFileSync(resolve(import.meta.dir, "../../src/server/notify/hub.ts"), "utf8");
    expect(hub).not.toMatch(/web-push|iphone-push|fetch\(/);
    expect(hub).not.toContain("innerHTML");
  });
});

describe("OrcaAdapter pending snapshot (legacy lists without the ask id)", () => {
  test("history is read once per revision; comments keep the identity, a new ask changes it, an answer removes it", async () => {
    const { OrcaAdapter } = await import("../../src/server/orca-adapter");
    let revision = "r1";
    let events: Array<Record<string, unknown>> = [{ id: "ask-1", data: { ask: { questions: [{ question: "進めますか？", replies: [{ label: "はい" }] }] } } }];
    let shows = 0;
    const runner: Runner = async (args) => {
      const head = args.slice(0, 2).join(" ");
      if (head === "bot list") return ok({ bots: [{ id: "f", name: "Forge", paused: false }] });
      if (head === "bot item" && args[2] === "list") {
        return ok({ items: [{ number: 5, status: "needs-you", title: "旧形式の質問", owner: { name: "Forge" }, lastEventId: revision }], counts: { needs_you: 1 } });
      }
      if (head === "bot item" && args[2] === "show") {
        shows++;
        return ok({ item: { number: 5, status: "needs-you", title: "旧形式の質問", owner: { name: "Forge" } }, events });
      }
      if (head === "worktree ps") return ok({ worktrees: [] });
      throw new Error("unexpected CLI: " + args.join(" "));
    };
    const adapter = new OrcaAdapter(runner, () => null as never);
    const seen: Array<Map<string, OrcaPendingCard[] | null>> = [];
    adapter.onPendingCards = (s) => seen.push(new Map(s) as Map<string, OrcaPendingCard[] | null>);
    const keys = () => (seen.at(-1)!.get("Forge") ?? []).map((c) => c.key);

    await adapter.fingerprint({ light: true });
    expect(keys()).toEqual([JSON.stringify([5, "ask-1"])]);
    expect(seen.at(-1)!.get("Forge")![0]).toMatchObject({ cardId: "orca:Forge:5", agent: "Forge", title: "旧形式の質問" });
    await adapter.fingerprint({ light: true });
    expect(shows).toBe(1); // same revision: cached

    revision = "r2";
    events = [...events, { id: "c-1", data: { text: "コメント" } }];
    await adapter.fingerprint({ light: true });
    expect(shows).toBe(2);
    expect(keys()).toEqual([JSON.stringify([5, "ask-1"])]);

    revision = "r3";
    events = [...events, { id: "ans-1", data: { answers: "ask-1" } }];
    await adapter.fingerprint({ light: true });
    expect(keys()).toEqual([]);

    revision = "r4";
    events = [...events, { id: "ask-2", data: { ask: { questions: [{ question: "次は？", replies: [{ label: "はい" }] }] } } }];
    await adapter.fingerprint({ light: true });
    expect(keys()).toEqual([JSON.stringify([5, "ask-2"])]);

    // Without an observer the fingerprint never reads item histories.
    adapter.onPendingCards = undefined;
    revision = "r5";
    const before = shows;
    await adapter.fingerprint();
    expect(shows).toBe(before);
  });

  test("light fingerprints skip `worktree ps`; full ones still run it", async () => {
    const { OrcaAdapter } = await import("../../src/server/orca-adapter");
    const calls: string[] = [];
    const runner: Runner = async (args) => {
      calls.push(args.slice(0, 2).join(" "));
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "f", name: "Forge", paused: false }] });
      if (args[0] === "worktree") return ok({ worktrees: [] });
      return ok({ items: [], counts: {} });
    };
    const adapter = new OrcaAdapter(runner, () => null as never);
    await adapter.fingerprint({ light: true });
    expect(calls).not.toContain("worktree ps");
    await adapter.fingerprint();
    expect(calls).toContain("worktree ps");
  });
});
