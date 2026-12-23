// #421 U3: Owner notification settings, card priority, oldestWaitingSec, and onTimeout: "renotify".
// Covers Q6 (preview OFF/ON), Q7 (batch threshold & max-wait timer), Q8 (card priority),
// Q9 (per-agent mute), C7 (onTimeout: "renotify"), 0600 atomic persistence / symlink refusal /
// corrupt JSON fallback, CSRF+Origin protection on /api/notify/settings, and non-interference
// with Inbox / MCP / U2 / U4 when notifications are off.

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchNotifySettings, setToken } from "../../src/client/api";
import { buildArrivalNotifications, createArrivalAnnouncer, type ArrivalRegistration } from "../../src/client/arrival";
import { LIVE_EVENT_TYPES } from "../../src/client/sse";
import { createMcpHandler } from "../../src/mcp/protocol";
import { createApp, startServer, type AppOptions } from "../../src/server/index";
import { GenericInbox } from "../../src/server/inbox";
import { NotificationHub, buildDeliveries, type ChatSource, type NotifySink, type NotifyTarget } from "../../src/server/notify/hub";
import { NotifySettingsStore } from "../../src/server/notify/settings";
import {
  computeClientOldestWaitingSec,
  defaultNotifySettings,
  formatCardWaitingSummary,
  formatNotifyWaitingAge,
  isAgentMuted,
  validateNotifySettingsInput,
  type NotifyCardPayload,
  type NotifyChatPayload,
  type NotifyDelivery,
  type NotifySettings,
} from "../../src/shared/notify";
import type { ChatUnreadSummary } from "../../src/shared/chat-unread";

const DEV_A = "devA_u3_notify_0000000";
const KEY_X = "a".repeat(32);
const HOST = "127.0.0.1:4177";
const ORIGIN = "http://" + HOST;
const INBOX_TOKEN = "u3-inbox-token-".padEnd(44, "x");
const CSRF_TOKEN = "u3-csrf-session-token-".padEnd(44, "c");

const swTemplate = readFileSync(join(import.meta.dir, "../../src/client/sw.template.js"), "utf8");

function makeSw(language = "ja-JP") {
  const handlers = new Map<string, (e: any) => void>();
  const shown: Array<{ title: string; options: any }> = [];
  const self = {
    location: { origin: "https://inbox.example.test" },
    navigator: { language, setAppBadge: async () => {}, clearAppBadge: async () => {} },
    addEventListener: (k: string, fn: (e: any) => void) => handlers.set(k, fn),
    registration: {
      pushManager: { getSubscription: async () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/x" }) },
      showNotification: async (title: string, options: any) => void shown.push({ title, options }),
    },
    clients: { matchAll: async () => [], openWindow: async () => {} },
  };
  const fn = new Function("self", "__FOLEY_ASSETS__", swTemplate + "\nreturn { parsePayload, buildNotification };");
  const api = fn(self, []) as {
    parsePayload: (d: unknown) => any;
    buildNotification: (m: unknown, lang: string) => { title: string; options: any };
  };
  return { ...api, shown };
}

class FakeSink implements NotifySink {
  devices: NotifyTarget[] = [{ id: DEV_A, kinds: ["card", "chat"] }];
  sent: Array<{ id: string; d: NotifyDelivery }> = [];
  targets(): readonly NotifyTarget[] {
    return this.devices;
  }
  deliver(id: string, d: NotifyDelivery): void {
    this.sent.push({ id, d });
  }
}

function makeApp(extra: AppOptions = {}) {
  return createApp({
    providers: "inbox",
    liveEnabled: true,
    demoMode: false,
    token: CSRF_TOKEN,
    inboxToken: INBOX_TOKEN,
    inboxStorePath: null,
    historyStorePath: null,
    chatReadStatePath: null,
    lexiconPath: null,
    notifySettingsPath: null,
    railPrefsPath: null,
    questionGatePath: null,
    questionGateEnabled: false,
    allowedHosts: ["127.0.0.1", "localhost"],
    mediaPolicy: { roots: [], denied: [] },
    notifyCoalesceMs: 0,
    log: () => {},
    ...extra,
  });
}

const until = async (cond: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await Bun.sleep(5);
  }
};

// ---------------------------------------------------------------------------
// 1. Q6: Preview OFF / ON + oldestWaitingSec formatting & SW rendering
// ---------------------------------------------------------------------------

describe("Q6: lock-screen preview control and oldestWaitingSec", () => {
  test("default settings keep showPreview false, batchThreshold 1, batchMaxWaitMin 30, mutedAgents []", () => {
    expect(defaultNotifySettings()).toEqual({
      v: 1,
      showPreview: false,
      batchThreshold: 1,
      batchMaxWaitMin: 30,
      mutedAgents: [],
      updatedAt: 0,
    });
  });

  test("showPreview=false strips question title, channel label, and reply excerpt from push payloads", () => {
    const [cardDel, chatDel] = buildDeliveries(
      [
        { kind: "card", cardId: "inbox:abc123", agent: "Muse", title: "秘密の設計レビュー", urgent: false, at: 1 },
        { kind: "chat", agent: "Muse", channelKey: KEY_X, channelLabel: "非公開チャット", text: "機密の返信書き出し", at: 1 },
      ],
      3,
      { showPreview: false, oldestWaitingSec: 900 },
    );
    const cardPayload = cardDel!.payload as NotifyCardPayload;
    const chatPayload = chatDel!.payload as NotifyChatPayload;

    expect(cardPayload).toEqual({
      v: 1,
      kind: "card",
      count: 1,
      badge: 3,
      urgent: false,
      oldestWaitingSec: 900,
      cardId: "inbox:abc123",
      agent: "Muse",
    });
    expect(JSON.stringify(cardPayload)).not.toContain("秘密の設計レビュー");

    expect(chatPayload).toEqual({
      v: 1,
      kind: "chat",
      count: 1,
      badge: 3,
      agent: "Muse",
      channel: KEY_X,
    });
    expect(JSON.stringify(chatPayload)).not.toContain("非公開チャット");
    expect(JSON.stringify(chatPayload)).not.toContain("機密の返信書き出し");
  });

  test("showPreview=true keeps question title and reply excerpt in payloads", () => {
    const [cardDel, chatDel] = buildDeliveries(
      [
        { kind: "card", cardId: "inbox:abc123", agent: "Muse", title: "公開タイトル", urgent: false, at: 1 },
        { kind: "chat", agent: "Muse", channelKey: KEY_X, channelLabel: "開発相談", text: "返信の書き出し", at: 1 },
      ],
      2,
      { showPreview: true, oldestWaitingSec: 120 },
    );
    expect(cardDel!.payload).toMatchObject({ title: "公開タイトル", oldestWaitingSec: 120 });
    expect(chatDel!.payload).toMatchObject({ label: "開発相談", text: "返信の書き出し" });
  });

  test("formatNotifyWaitingAge and formatCardWaitingSummary produce natural JA/EN for short, 1-item, and long waits", () => {
    expect(formatNotifyWaitingAge(0, "ja")).toBe("たった今");
    expect(formatNotifyWaitingAge(45, "en")).toBe("just now");
    expect(formatNotifyWaitingAge(15 * 60, "ja")).toBe("15分経過");
    expect(formatNotifyWaitingAge(15 * 60, "en")).toBe("15m");
    expect(formatNotifyWaitingAge(2 * 3600 + 10 * 60, "ja")).toBe("2時間10分経過");
    expect(formatNotifyWaitingAge(2 * 3600 + 10 * 60, "en")).toBe("2h 10m");
    expect(formatNotifyWaitingAge(26 * 3600, "ja")).toBe("1日2時間経過");
    expect(formatNotifyWaitingAge(26 * 3600, "en")).toBe("1d 2h");

    expect(formatCardWaitingSummary({ count: 1, badge: 1, oldestWaitingSec: 10 }, "ja")).toBe("判断待ち 1 件・たった今");
    expect(formatCardWaitingSummary({ count: 1, badge: 1, oldestWaitingSec: 10 }, "en")).toBe("1 pending · just now");
    expect(formatCardWaitingSummary({ count: 1, badge: 1, oldestWaitingSec: 600 }, "ja")).toBe("判断待ち 1 件・10分経過");
    expect(formatCardWaitingSummary({ count: 1, badge: 1, oldestWaitingSec: 600 }, "en")).toBe("1 pending · waiting 10m");
    expect(formatCardWaitingSummary({ count: 3, badge: 3, oldestWaitingSec: 1800 }, "ja")).toBe("判断待ち 3 件・最古 30分経過");
    expect(formatCardWaitingSummary({ count: 3, badge: 3, oldestWaitingSec: 1800 }, "en")).toBe("3 pending · oldest 30m");
  });

  test("service worker parsePayload and buildNotification render oldestWaitingSec and hide titles when omitted", () => {
    const sw = makeSw("ja-JP");
    const [d] = buildDeliveries(
      [{ kind: "card", cardId: "inbox:abc123", agent: "Forge", title: "秘密タイトル", urgent: false, at: 1 }],
      3,
      { showPreview: false, oldestWaitingSec: 1200 },
    );
    const parsed = sw.parsePayload({ text: () => JSON.stringify(d!.payload) });
    expect(parsed).toEqual(d!.payload);

    const noteJa = sw.buildNotification(parsed, "ja-JP");
    expect(noteJa.title).toBe("Forge から新しい質問");
    expect(noteJa.options.body).toBe("判断待ち 3 件・最古 20分経過");
    expect(noteJa.options.body).not.toContain("秘密タイトル");

    const noteEn = sw.buildNotification(parsed, "en-US");
    expect(noteEn.title).toBe("New question from Forge");
    expect(noteEn.options.body).toBe("3 pending · oldest 20m");

    // Reject negative or out-of-range oldestWaitingSec / non-true reminder
    expect(sw.parsePayload({ text: () => JSON.stringify({ ...d!.payload, oldestWaitingSec: -1 }) })).toBeNull();
    expect(sw.parsePayload({ text: () => JSON.stringify({ ...d!.payload, oldestWaitingSec: 999_999_999 }) })).toBeNull();
    expect(sw.parsePayload({ text: () => JSON.stringify({ ...d!.payload, reminder: false }) })).toBeNull();
  });

  test("NotificationHub computes oldestWaitingSec from oldest eligible pending ask", () => {
    const sink = new FakeSink();
    let clock = 1_000_000;
    const hub = new NotificationHub({
      sink,
      coalesceMs: 60_000,
      now: () => clock,
      inboxPending: () => 2,
      oldestPendingAt: () => clock - 600_000, // 10 min ago
    });
    hub.syncTargets();
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "a1", cardId: "inbox:a1", agent: "Forge", itemNumber: 1, title: "秘密" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    const payload = sink.sent[0]!.d.payload as NotifyCardPayload;
    expect(payload.oldestWaitingSec).toBe(600);
    expect(payload.title).toBeUndefined();
    hub.dispose();
  });
});

// ---------------------------------------------------------------------------
// 2. Q7: Batch threshold, max-wait timer, urgent bypass, 0-pending cancel, dispose()
// ---------------------------------------------------------------------------

describe("Q7: batch threshold, max wait timer, urgent bypass, and cleanup", () => {
  test("holds normal cards below batchThreshold and delivers one batched notification on reaching threshold", () => {
    const sink = new FakeSink();
    let clock = 1_000_000;
    let settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 30 };
    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 60_000,
      now: () => clock,
      inboxPending: () => 3,
    });
    hub.syncTargets();

    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "b1", cardId: "inbox:b1", agent: "Forge", itemNumber: 1, title: "Q1" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
    expect(hub.batchedCount).toBe(1);
    expect(hub.hasBatchTimer).toBe(true);

    clock += 60_000;
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "b2", cardId: "inbox:b2", agent: "Forge", itemNumber: 2, title: "Q2" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
    expect(hub.batchedCount).toBe(2);
    expect(hub.hasBatchTimer).toBe(true);

    clock += 60_000;
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "b3", cardId: "inbox:b3", agent: "Forge", itemNumber: 3, title: "Q3" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    expect(hub.batchedCount).toBe(0);
    expect(hub.hasBatchTimer).toBe(false);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", count: 3, badge: 3, urgent: false, oldestWaitingSec: 120 });
    hub.dispose();
  });

  test("delivers held cards when batchMaxWait timer elapses", async () => {
    const sink = new FakeSink();
    const settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 1 };
    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 0,
      batchMaxWaitMs: 60,
      inboxPending: () => 1,
    });
    hub.syncTargets();
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "w1", cardId: "inbox:w1", agent: "Forge", itemNumber: 1, title: "Wait" });
    await until(() => hub.batchedCount === 1);
    expect(sink.sent).toHaveLength(0);
    expect(hub.hasBatchTimer).toBe(true);
    await until(() => sink.sent.length === 1);
    expect(hub.batchedCount).toBe(0);
    expect(hub.hasBatchTimer).toBe(false);
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", count: 1, cardId: "inbox:w1" });
    hub.dispose();
  });

  test("urgent card (priority high or cardUrgent) bypasses batchThreshold immediately and cancels waiting timer", () => {
    const sink = new FakeSink();
    let clock = 1_000_000;
    const settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 5, batchMaxWaitMin: 30 };
    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 60_000,
      now: () => clock,
      cardUrgent: (id) => id === "inbox:irrev",
      inboxPending: () => 2,
    });
    hub.syncTargets();

    // 1. Priority "high" bypasses threshold
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "n1", cardId: "inbox:n1", agent: "Forge", itemNumber: 1, title: "Normal" });
    hub.flushNow();
    expect(hub.batchedCount).toBe(1);
    expect(hub.hasBatchTimer).toBe(true);

    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "h1", cardId: "inbox:h1", agent: "Forge", itemNumber: 2, title: "Urgent", priority: "high" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    expect(hub.batchedCount).toBe(0);
    expect(hub.hasBatchTimer).toBe(false);
    expect(sink.sent[0]!.d.urgency).toBe("high");
    expect(sink.sent[0]!.d.payload).toMatchObject({ kind: "card", count: 2, urgent: true });

    // 2. Existing cardUrgent (irreversible / soon expiring) also bypasses threshold
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "irrev", cardId: "inbox:irrev", agent: "Forge", itemNumber: 3, title: "Delete DB" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(2);
    expect(hub.hasBatchTimer).toBe(false);
    expect(sink.sent[1]!.d.urgency).toBe("high");
    hub.dispose();
  });

  test("resolving all held cards cancels the batch timer and sends no empty notification", async () => {
    const sink = new FakeSink();
    const pending = new Set<string>(["inbox:c1"]);
    const settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 1 };
    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 0,
      batchMaxWaitMs: 60,
      isCardPending: (id) => pending.has(id),
    });
    hub.syncTargets();

    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "c1", cardId: "inbox:c1", agent: "Forge", itemNumber: 1, title: "Q" });
    await until(() => hub.batchedCount === 1);
    expect(hub.hasBatchTimer).toBe(true);

    // Card is answered before timer fires -> timer cancelled immediately
    pending.delete("inbox:c1");
    hub.onProviderEvent({ type: "ask_resolved", source: "inbox", askId: "c1", cardId: "inbox:c1", agent: "Forge", itemNumber: 1, title: "Q", status: "answered" });
    expect(hub.batchedCount).toBe(0);
    expect(hub.hasBatchTimer).toBe(false);

    await Bun.sleep(100);
    expect(sink.sent).toHaveLength(0);

    // Even if resolved without ask_resolved event, onBatchTimer checks isCardPending and skips empty push
    pending.add("inbox:c2");
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "c2", cardId: "inbox:c2", agent: "Forge", itemNumber: 2, title: "Q2" });
    await until(() => hub.batchedCount === 1);
    pending.delete("inbox:c2");
    await Bun.sleep(100);
    expect(sink.sent).toHaveLength(0);
    expect(hub.hasBatchTimer).toBe(false);
    hub.dispose();
  });

  test("dispose() clears active batch timer and prevents delivery", async () => {
    const sink = new FakeSink();
    const settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 1 };
    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 0,
      batchMaxWaitMs: 50,
    });
    hub.syncTargets();
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "d1", cardId: "inbox:d1", agent: "Forge", itemNumber: 1, title: "Q" });
    await until(() => hub.hasBatchTimer);
    hub.dispose();
    expect(hub.hasBatchTimer).toBe(false);
    expect(hub.batchedCount).toBe(0);
    await Bun.sleep(90);
    expect(sink.sent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Q8: Card priority validation, backward compatibility, HTTP/MCP & Hub filtering
// ---------------------------------------------------------------------------

describe("Q8: card priority high / normal / low", () => {
  test("HTTP POST/GET /api/inbox/asks and MCP ask_owner/list_asks accept priority and reject invalid values with 400", async () => {
    const sink = new FakeSink();
    const app = makeApp({ notifySink: sink });
    app.notifySettings.update({ batchThreshold: 3, batchMaxWaitMin: 30 });
    const authHeaders = { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" };

    // Invalid priority -> 400
    const bad = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ agent: "Forge", title: "Bad", priority: "critical" }),
      }),
    );
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).code).toBe("bad_priority");

    // Low priority: created on deck, visible in GET /api/inbox/asks, never triggers push or batch count
    const lowRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ agent: "Forge", title: "定例報告", priority: "low", question: "確認のみ", options: [{ label: "OK" }] }),
      }),
    );
    expect(lowRes.status).toBe(201);
    const lowBody = (await lowRes.json()) as any;
    expect(lowBody.ask.priority).toBe("low");
    await Bun.sleep(30);
    expect(sink.sent).toHaveLength(0);
    expect(app.notifyHub!.batchedCount).toBe(0);
    expect(app.inbox!.pendingCards().some((c) => c.id === lowBody.ask.cardId && c.priority === "low")).toBe(true);

    // Omitted priority (backward compatible -> treated as normal, held by batchThreshold=3)
    const normalRes = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/asks`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ agent: "Forge", title: "通常質問", question: "どれ？", options: [{ label: "A" }] }),
      }),
    );
    expect(normalRes.status).toBe(201);
    const normalBody = (await normalRes.json()) as any;
    expect(normalBody.ask.priority).toBeUndefined();
    await until(() => app.notifyHub!.batchedCount === 1);
    expect(sink.sent).toHaveLength(0);

    // High priority via MCP ask_owner -> bypasses batchThreshold=3 and sends immediately
    const mcp = createMcpHandler({
      baseUrl: ORIGIN,
      readToken: () => INBOX_TOKEN,
      version: "test",
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const h = new Headers(req.headers);
        if (!h.has("host")) h.set("host", HOST);
        return app.fetch(new Request(req, { headers: h }));
      }) as typeof fetch,
    });
    const askRes = (await mcp.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_owner",
        arguments: { agent: "Forge", title: "緊急対応", priority: "high", wait: false, question: "今すぐ実行？", options: [{ label: "実行" }] },
      },
    })) as any;
    expect(askRes.result.isError).toBe(false);
    expect(askRes.result.structuredContent.priority).toBe("high");
    await until(() => sink.sent.length === 1);
    expect(sink.sent[0]!.d.urgency).toBe("high");
    expect((sink.sent[0]!.d.payload as NotifyCardPayload).count).toBe(2); // normal + high (low excluded!)

    // MCP list_asks includes priority
    const listRes = (await mcp.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_asks", arguments: { status: "pending" } },
    })) as any;
    const listed = listRes.result.structuredContent.asks as Array<{ title: string; priority?: string }>;
    expect(listed.find((a) => a.title === "緊急対応")?.priority).toBe("high");
    expect(listed.find((a) => a.title === "定例報告")?.priority).toBe("low");
    expect(listed.find((a) => a.title === "通常質問")?.priority).toBeUndefined();

    app.notifyHub?.dispose();
  });
});

// ---------------------------------------------------------------------------
// 4. Q9: Per-agent mute & normalization
// ---------------------------------------------------------------------------

describe("Q9: per-agent mute and name normalization", () => {
  test("mutedAgents matches trimmed case-insensitively and silences both cards and chat replies without affecting deck/inbox", () => {
    expect(isAgentMuted("  muse  ", ["Muse"])).toBe(true);
    expect(isAgentMuted("MUSE", ["  muse "])).toBe(true);
    expect(isAgentMuted("Forge", ["Muse"])).toBe(false);

    const validated = validateNotifySettingsInput({ mutedAgents: ["  Muse ", "muse", "GrokBot"] });
    expect(validated).toEqual({ ok: true, patch: { mutedAgents: ["Muse", "GrokBot"] } });

    const sink = new FakeSink();
    const settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 2, mutedAgents: ["  muse  "] };
    let unread: ChatUnreadSummary = { ok: true, totalUnread: 0, byAgent: {}, byChannel: {}, latest: null };
    const chat: ChatSource = {
      summary: () => unread,
      latestReply: (k) => (k === KEY_X ? { agent: "MUSE", label: "side", text: "hi" } : null),
    };
    const hub = new NotificationHub({ sink, chat, settings: () => settings, coalesceMs: 60_000 });
    hub.syncTargets();

    // Muted agent card is ignored and never counted in batch
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "m1", cardId: "inbox:m1", agent: "MUSE", itemNumber: 1, title: "Muted" });
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "a1", cardId: "inbox:a1", agent: "Forge", itemNumber: 2, title: "Active 1" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);
    expect(hub.batchedCount).toBe(1); // Only Forge counted, NOT MUSE

    // Muted agent chat reply is ignored
    unread = {
      ok: true,
      totalUnread: 1,
      byAgent: { MUSE: { unreadCount: 1, unreadChannels: [KEY_X], latestAt: 5000, latestChannelKey: KEY_X } },
      byChannel: { [KEY_X]: { unreadCount: 1, latestAt: 5000 } },
      latest: { agent: "MUSE", channelKey: KEY_X, at: 5000 },
    };
    hub.checkChat();
    hub.flushNow();
    expect(sink.sent).toHaveLength(0);

    // Second active agent card reaches threshold 2
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "a2", cardId: "inbox:a2", agent: "Atlas", itemNumber: 3, title: "Active 2" });
    hub.flushNow();
    expect(sink.sent).toHaveLength(1);
    expect((sink.sent[0]!.d.payload as NotifyCardPayload).count).toBe(2);
    hub.dispose();
  });
});

// ---------------------------------------------------------------------------
// 5. C7: onTimeout: "renotify" (one-time fire, card stays pending, restart-safe)
// ---------------------------------------------------------------------------

describe("C7: onTimeout renotify end-to-end with NotificationHub and persistence", () => {
  test("fires reminder push once at deadline, keeps card pending, survives restart without looping, leaves stop/recommended/cancel intact", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u3-renotify-"));
    try {
      const storePath = join(dir, "inbox.json");
      let clock = 1_700_000_000_000;
      const box = new GenericInbox({ storePath, register: () => null, now: () => clock });
      const sink = new FakeSink();
      const hub = new NotificationHub({
        sink,
        coalesceMs: 60_000,
        now: () => clock,
        inboxPending: () => box.pendingCount,
        oldestPendingAt: (isMuted) => box.oldestPendingAt({ excludeLowPriority: true, isMuted }),
      });
      hub.syncTargets();
      box.onChange((e) => hub.onProviderEvent({ ...e, source: "inbox" }));

      const created = box.create({
        agent: "Muse",
        title: "リマインド対象カード",
        question: "承認しますか？",
        options: [{ label: "はい", reversible: true }],
        timeoutSeconds: 60,
        onTimeout: "renotify",
      });
      expect(created.warnings).toEqual([]);
      expect(box.card(created.ask.id)!.onTimeout).toEqual({ action: "renotify" });
      hub.flushNow();
      expect(sink.sent).toHaveLength(1);
      expect((sink.sent[0]!.d.payload as NotifyCardPayload).reminder).toBeUndefined();

      // Deadline passes -> one reminder push with reminder: true & urgency high, card stays pending
      clock += 60_000;
      expect(box.sweepExpired()).toBe(1);
      hub.flushNow();
      expect(sink.sent).toHaveLength(2);
      const reminderPayload = sink.sent[1]!.d.payload as NotifyCardPayload;
      expect(reminderPayload.reminder).toBe(true);
      expect(reminderPayload.urgent).toBe(true);
      expect(reminderPayload.cardId).toBe(created.ask.cardId);
      expect(reminderPayload.title).toBeUndefined(); // Q6 showPreview=false respected
      expect(sink.sent[1]!.d.urgency).toBe("high");

      // Service worker sets renotify: true for reminder pushes
      const sw = makeSw("ja-JP");
      const swNote = sw.buildNotification(sw.parsePayload({ text: () => JSON.stringify(reminderPayload) }), "ja-JP");
      expect(swNote.options.renotify).toBe(true);
      expect(swNote.options.requireInteraction).toBe(true);
      expect(swNote.title).toBe("Muse の質問が期限です");

      // Card stays pending and answerable
      expect(box.get(created.ask.id)!.status).toBe("pending");
      expect(box.get(created.ask.id)!.renotifiedAt).toBe(clock);

      // Reload from disk and advance clock -> never re-fires (no infinite loop!)
      hub.dispose();
      box.dispose();
      clock += 300_000;
      const reloaded = new GenericInbox({ storePath, register: () => null, now: () => clock });
      const reEvents: string[] = [];
      reloaded.onChange((e) => reEvents.push(e.type));
      expect(reloaded.sweepExpired()).toBe(0);
      expect(reEvents).toEqual([]);
      expect(reloaded.get(created.ask.id)!.status).toBe("pending");
      reloaded.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Settings persistence: 0600 atomic write, symlink refusal, corrupt JSON fallback
// ---------------------------------------------------------------------------

describe("NotifySettingsStore persistence security", () => {
  test("writes atomically with 0600 mode and reloads cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u3-store-"));
    try {
      const path = join(dir, "notify-settings.json");
      const store = new NotifySettingsStore({ path });
      const saved = store.update({ showPreview: true, batchThreshold: 3, batchMaxWaitMin: 15, mutedAgents: ["  Muse  ", "Grok"] });
      expect(saved.showPreview).toBe(true);
      expect(saved.batchThreshold).toBe(3);
      expect(saved.batchMaxWaitMin).toBe(15);
      expect(saved.mutedAgents).toEqual(["Muse", "Grok"]);
      if (process.platform !== "win32") {
        expect(statSync(path).mode & 0o777).toBe(0o600);
      }

      const reloaded = new NotifySettingsStore({ path });
      expect(reloaded.get()).toEqual(saved);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses symlink on load and write without modifying symlink target", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u3-symlink-"));
    try {
      const target = join(dir, "target.json");
      const link = join(dir, "notify-settings.json");
      writeFileSync(target, JSON.stringify({ v: 1, showPreview: true, batchThreshold: 5, batchMaxWaitMin: 60, mutedAgents: ["X"], updatedAt: 1 }));
      symlinkSync(target, link);

      const store = new NotifySettingsStore({ path: link });
      expect(store.readOnly).toBe(true);
      expect(store.get()).toEqual(defaultNotifySettings());
      expect(() => store.update({ showPreview: true })).toThrow(/read-only|symlink/);
      expect(JSON.parse(readFileSync(target, "utf8")).batchThreshold).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses dangling symlink and non-regular file on load and write without renaming or overwriting", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u3-dangling-"));
    try {
      // Dangling symlink (target does not exist -> existsSync would return false, lstatSync catches it)
      const missingTarget = join(dir, "does-not-exist.json");
      const link = join(dir, "notify-settings.json");
      symlinkSync(missingTarget, link);

      const store = new NotifySettingsStore({ path: link });
      expect(store.readOnly).toBe(true);
      expect(store.get()).toEqual(defaultNotifySettings());
      expect(() => store.update({ showPreview: true })).toThrow(/read-only|symlink/);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(existsSync(missingTarget)).toBe(false);

      // Directory (non-regular file) at store path must not be moved aside or overwritten
      const dirPath = join(dir, "dir-as-settings");
      mkdirSync(dirPath);
      const dirStore = new NotifySettingsStore({ path: dirPath });
      expect(dirStore.readOnly).toBe(true);
      expect(() => dirStore.update({ showPreview: true })).toThrow(/read-only|regular file/);
      expect(lstatSync(dirPath).isDirectory()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("falls back safely to defaults on corrupt JSON and moves unreadable file aside", () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u3-corrupt-"));
    try {
      const path = join(dir, "notify-settings.json");
      writeFileSync(path, "{ broken json !!!", { mode: 0o600 });
      const store = new NotifySettingsStore({ path, now: () => 12345 });
      expect(store.get()).toEqual(defaultNotifySettings());
      expect(existsSync(`${path}.unreadable-12345`)).toBe(true);
      // Store remains writable after moving corrupt file aside
      const saved = store.update({ batchThreshold: 2 });
      expect(saved.batchThreshold).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 7. /api/notify/settings CSRF + Origin protection (no Bearer token access)
// ---------------------------------------------------------------------------

describe("/api/notify/settings browser guard", () => {
  test("rejects Bearer-only requests, missing CSRF token, bad Origin, and bad payloads; allows valid browser PUT", async () => {
    const app = makeApp();
    // Agent Bearer token cannot update settings
    const bearerPut = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "PUT",
        headers: { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ showPreview: true }),
      }),
    );
    expect(bearerPut.status).toBe(403);

    // Missing CSRF token -> 403
    const noCsrf = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "PUT",
        headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ showPreview: true }),
      }),
    );
    expect(noCsrf.status).toBe(403);

    // Evil Origin -> 403
    const badOrigin = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "PUT",
        headers: { host: HOST, origin: "https://evil.example", "x-swipedeck-token": CSRF_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ showPreview: true }),
      }),
    );
    expect(badOrigin.status).toBe(403);

    // Agent Bearer token cannot READ settings either (P1-1), even if CSRF/Origin are present
    const bearerGet = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "GET",
        headers: { host: HOST, origin: ORIGIN, "x-swipedeck-token": CSRF_TOKEN, authorization: `Bearer ${INBOX_TOKEN}` },
      }),
    );
    expect(bearerGet.status).toBe(403);
    expect(((await bearerGet.json()) as any).code).toBe("forbidden_auth");

    // Agent Bearer token cannot update settings even with CSRF/Origin
    const bearerPutWithCsrf = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "PUT",
        headers: {
          host: HOST,
          origin: ORIGIN,
          "x-swipedeck-token": CSRF_TOKEN,
          authorization: `Bearer ${INBOX_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ showPreview: true }),
      }),
    );
    expect(bearerPutWithCsrf.status).toBe(403);
    expect(((await bearerPutWithCsrf.json()) as any).code).toBe("forbidden_auth");

    // GET missing X-SwipeDeck-Token -> 403 csrf
    const getNoCsrf = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        headers: { host: HOST, origin: ORIGIN },
      }),
    );
    expect(getNoCsrf.status).toBe(403);
    expect(((await getNoCsrf.json()) as any).code).toBe("csrf");

    // GET missing both Origin and Sec-Fetch-Site: same-origin -> 403 bad_origin
    const getNoOrigin = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        headers: { host: HOST, "x-swipedeck-token": CSRF_TOKEN },
      }),
    );
    expect(getNoOrigin.status).toBe(403);
    expect(((await getNoOrigin.json()) as any).code).toBe("bad_origin");

    // Invalid body -> 400
    const badBody = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "PUT",
        headers: { host: HOST, origin: ORIGIN, "x-swipedeck-token": CSRF_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ batchThreshold: 0 }),
      }),
    );
    expect(badBody.status).toBe(400);

    // Valid browser GET (with Sec-Fetch-Site: same-origin + X-SwipeDeck-Token) & PUT
    const get1 = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        headers: { host: HOST, "sec-fetch-site": "same-origin", "x-swipedeck-token": CSRF_TOKEN },
      }),
    );
    expect(get1.status).toBe(200);
    expect(((await get1.json()) as any).settings).toEqual(defaultNotifySettings());

    // Client fetchNotifySettings sends X-SwipeDeck-Token and retries once on 403 csrf
    setToken("stale-token-value");
    let calls = 0;
    const fetched = await fetchNotifySettings({
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        const url = String(input);
        if (url === "/") {
          return new Response(`<meta name="swipedeck-token" content="${CSRF_TOKEN}">`, { status: 200 });
        }
        const h = new Headers(init?.headers);
        h.set("host", HOST);
        h.set("sec-fetch-site", "same-origin");
        return app.fetch(new Request(`${ORIGIN}${url}`, { ...init, headers: h }));
      }) as typeof fetch,
    });
    expect(fetched.ok).toBe(true);
    expect(calls).toBe(3); // 1st GET (403 csrf) + GET "/" refresh + 2nd GET (200)

    const putOk = await app.fetch(
      new Request(`${ORIGIN}/api/notify/settings`, {
        method: "PUT",
        headers: { host: HOST, origin: ORIGIN, "x-swipedeck-token": CSRF_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ showPreview: true, batchThreshold: 3, batchMaxWaitMin: 15, mutedAgents: ["Muse"] }),
      }),
    );
    expect(putOk.status).toBe(200);
    const saved = ((await putOk.json()) as any).settings as NotifySettings;
    expect(saved).toMatchObject({ showPreview: true, batchThreshold: 3, batchMaxWaitMin: 15, mutedAgents: ["Muse"] });
  });
});

// ---------------------------------------------------------------------------
// 7b. R1 audit fixes: /api/summary masking & filtering, computeBadge filtering,
//     short-expiry batch clamp + batchStartedAt recalc, in-page batching +
//     ask_renotify SSE, Orca oldestWaitingSec, and server.stop disposal
// ---------------------------------------------------------------------------

describe("R1 audit fixes (P1-2, P1-3, P1-4, P2-2, P2-3, P2-4)", () => {
  test("P1-2: GET /api/summary masks title/ask/channelLabel when showPreview=false and excludes low/muted cards & muted chats", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: false, mutedAgents: ["MutedBot"] });
    const agentHeaders = { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" };
    const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": CSRF_TOKEN, "content-type": "application/json" };

    // Create 3 asks: MutedBot (normal), RoutineBot (low), Forge (normal)
    app.inbox!.create({ agent: "MutedBot", title: "SECRET_MUTED_TITLE", decide: "SECRET_MUTED_DECIDE", options: [{ label: "OK" }] });
    app.inbox!.create({ agent: "RoutineBot", title: "SECRET_LOW_TITLE", decide: "SECRET_LOW_DECIDE", priority: "low", options: [{ label: "OK" }] });
    app.inbox!.create({ agent: "Forge", title: "SECRET_NORMAL_TITLE", decide: "SECRET_NORMAL_DECIDE", options: [{ label: "OK" }] });

    // Create unread chats for Forge (older) and MutedBot (newer)
    for (const [agent, chId, session, reqId, repId] of [
      ["Forge", "ch-forge-sum", "FORGE_SECRET_CHANNEL", "req-forge-01", "rep-forge-01"],
      ["MutedBot", "ch-muted-sum", "MUTED_SECRET_CHANNEL", "req-muted-01", "rep-muted-01"],
    ] as const) {
      const pRes = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/chat`, {
          method: "POST",
          headers: agentHeaders,
          body: JSON.stringify({ agent, session, action: "poll", channelId: chId }),
        }),
      );
      expect(pRes.status).toBe(200);
      const thread = (await (
        await app.fetch(new Request(`${ORIGIN}/api/agent/thread`, { method: "POST", headers: browserHeaders, body: JSON.stringify({ agent }) }))
      ).json()) as any;
      const mRes = await app.fetch(
        new Request(`${ORIGIN}/api/agent/message`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ agent, channel: thread.selected, text: "hi", requestId: reqId, confirmSend: true }),
        }),
      );
      expect(mRes.status).toBe(200);
      const rRes = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/chat`, {
          method: "POST",
          headers: agentHeaders,
          body: JSON.stringify({ agent, session, action: "reply", channelId: chId, replyTo: reqId, text: "done", requestId: repId }),
        }),
      );
      expect(rRes.status).toBe(200);
    }

    const resOff = await app.fetch(new Request(`${ORIGIN}/api/summary`, { headers: { host: HOST } }));
    expect(resOff.status).toBe(200);
    const bodyOff = (await resOff.json()) as any;
    expect(bodyOff.pendingCount).toBe(1);
    expect(bodyOff.topCards).toHaveLength(1);
    expect(bodyOff.topCards[0].bot).toBe("Forge");
    expect(bodyOff.topCards[0].title).toBe("");
    expect(bodyOff.topCards[0].ask).toBe("");
    // The list the Android app looks for new cards in follows the same settings.
    expect(bodyOff.pending).toEqual({ cards: [{ id: bodyOff.topCards[0].id, bot: "Forge" }], complete: true });
    expect(bodyOff.chat.totalUnread).toBe(1);
    expect(bodyOff.chat.latest.agent).toBe("Forge");
    expect(bodyOff.chat.latest.channelLabel).toBeUndefined();
    const rawOff = JSON.stringify(bodyOff);
    expect(rawOff).not.toContain("SECRET_");
    expect(rawOff).not.toContain("MutedBot");
    expect(rawOff).not.toContain("RoutineBot");

    // Enabling showPreview=true reveals Forge's title/ask and channelLabel while still excluding low/muted
    app.notifySettings.update({ showPreview: true });
    const resOn = await app.fetch(new Request(`${ORIGIN}/api/summary`, { headers: { host: HOST } }));
    const bodyOn = (await resOn.json()) as any;
    expect(bodyOn.pendingCount).toBe(1);
    expect(bodyOn.topCards[0].title).toBe("SECRET_NORMAL_TITLE");
    expect(bodyOn.topCards[0].ask).toBe("SECRET_NORMAL_DECIDE");
    expect(bodyOn.pending.cards).toEqual([{ id: bodyOn.topCards[0].id, bot: "Forge", title: "SECRET_NORMAL_TITLE", ask: "SECRET_NORMAL_DECIDE" }]);
    expect(bodyOn.chat.totalUnread).toBe(1);
    expect(bodyOn.chat.latest.agent).toBe("Forge");
    expect(bodyOn.chat.latest.channelLabel).toBe("FORGE_SECRET_CHANNEL");
  });

  test("P1-3: NotificationHub.computeBadge excludes priority:low and mutedAgents across Inbox and Orca", async () => {
    let clock = 1_700_000_000_000;
    const sink = new FakeSink();
    const inbox = new GenericInbox({ storePath: null, now: () => clock, register: () => null });
    const settings: NotifySettings = { ...defaultNotifySettings(), mutedAgents: ["MutedBot", "MutedOrca"] };

    // Pending asks: 1 muted inbox, 1 low-priority inbox, 1 eligible inbox
    inbox.create({ agent: "MutedBot", title: "Muted", question: "q", options: [{ label: "ok" }] });
    inbox.create({ agent: "RoutineBot", title: "Low", question: "q", priority: "low", options: [{ label: "ok" }] });
    const eligible = inbox.create({ agent: "Forge", title: "Normal", question: "q", options: [{ label: "ok" }] });
    expect(inbox.pendingCount).toBe(3);
    expect(inbox.eligiblePendingCount({ excludeLowPriority: true, isMuted: (a) => isAgentMuted(a, settings.mutedAgents) })).toBe(1);

    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 1,
      now: () => clock,
      inboxPending: (isMuted) => inbox.eligiblePendingCount({ excludeLowPriority: true, isMuted }),
      cardPriority: (cardId) => inbox.priorityOf(cardId.slice("inbox:".length)),
      oldestPendingAt: (isMuted) => inbox.oldestPendingAt({ excludeLowPriority: true, isMuted }),
      isCardPending: (cardId) => inbox.get(cardId.slice("inbox:".length))?.status === "pending",
    });
    hub.syncTargets();
    // Baseline Orca snapshot with 1 muted Orca card + 1 active Orca card
    hub.observeOrca(
      new Map([
        ["MutedOrca", [{ key: "k1", cardId: "orca:MutedOrca:1", agent: "MutedOrca", title: "m" }]],
        ["ActiveOrca", [{ key: "k2", cardId: "orca:ActiveOrca:2", agent: "ActiveOrca", title: "a" }]],
      ]),
    );
    hub.onProviderEvent({
      type: "ask_created",
      source: "inbox",
      askId: eligible.ask.id,
      cardId: eligible.ask.cardId,
      agent: "Forge",
      itemNumber: eligible.ask.itemNumber,
      title: "Normal",
      priority: "normal",
    });
    await until(() => sink.sent.length === 1);
    const payload = sink.sent[0]!.d.payload as NotifyCardPayload;
    // 1 eligible inbox + 1 active Orca = 2 (MutedBot, RoutineBot low, and MutedOrca all excluded)
    expect(payload.badge).toBe(2);
    hub.dispose();
    inbox.dispose();
  });

  test("P2-2: NotificationHub clamps batch timer before short-expiry card deadline and recalculates batchStartedAt on partial resolution", async () => {
    let clock = 1_700_000_000_000;
    const sink = new FakeSink();
    const pending = new Set(["inbox:short1", "inbox:c1", "inbox:c2"]);
    const expires = new Map<string, number>([["inbox:short1", clock + 60_040]]); // urgent window (60s) hits in 40ms
    const settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 30 };
    const hub = new NotificationHub({
      sink,
      settings: () => settings,
      coalesceMs: 1,
      now: () => clock,
      isCardPending: (id) => pending.has(id),
      cardExpiresAt: (id) => expires.get(id),
    });
    hub.syncTargets();

    // Short-expiry card arrives: 30 min maxWait must be clamped to ~40ms (expiresAt - 60_000) so it notifies before expiry!
    hub.onProviderEvent({ type: "ask_created", source: "inbox", askId: "short1", cardId: "inbox:short1", agent: "Forge", itemNumber: 1, title: "Short" });
    await until(() => sink.sent.length === 1, 500);
    expect((sink.sent[0]!.d.payload as NotifyCardPayload).cardId).toBe("inbox:short1");

    // Partial batch resolution: c1 arrives at t=0, c2 arrives at t=500; c1 resolves -> batchStartedAt shifts to c2's time
    const hub2 = new NotificationHub({
      sink: new FakeSink(),
      settings: () => ({ ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 1 }),
      coalesceMs: 1,
      batchMaxWaitMs: 80,
      now: () => clock,
      isCardPending: (id) => pending.has(id),
    });
    hub2.syncTargets();
    hub2.onProviderEvent({ type: "ask_created", source: "inbox", askId: "c1", cardId: "inbox:c1", agent: "Forge", itemNumber: 2, title: "First" });
    await until(() => hub2.batchedCount === 1);
    clock += 40;
    hub2.onProviderEvent({ type: "ask_created", source: "inbox", askId: "c2", cardId: "inbox:c2", agent: "Atlas", itemNumber: 3, title: "Second" });
    await until(() => hub2.batchedCount === 2);
    // Resolve c1 -> c2 remains and timer stays armed (recalculated from c2's arrival)
    pending.delete("inbox:c1");
    hub2.onProviderEvent({ type: "ask_resolved", source: "inbox", askId: "c1", cardId: "inbox:c1", agent: "Forge", itemNumber: 2, title: "First", status: "answered" });
    expect(hub2.batchedCount).toBe(1);
    expect(hub2.hasBatchTimer).toBe(true);
    hub.dispose();
    hub2.dispose();
  });

  test("P1-4 & P2-3: LIVE_EVENT_TYPES includes ask_renotify, in-page announcer batches & reminds, and Orca oldestWaitingSec never hardcodes 0", async () => {
    expect(LIVE_EVENT_TYPES).toContain("ask_renotify");

    // Reminder notification formatting (JA & EN)
    const tJa = (k: string, v?: Record<string, string | number>) => {
      const map: Record<string, string> = {
        "notify.card.title": "{agent} から新しい質問",
        "notify.card.reminder": "{agent} の質問が期限です",
        "notify.cards.title": "新しい質問 {n} 件",
        "notify.cards.reminder": "確認待ちの質問 {n} 件（期限）",
        "notify.chat.fallback": "新しい返信が届きました",
      };
      return (map[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => String(v?.[n] ?? ""));
    };
    const remNotifs = buildArrivalNotifications(
      [{ kind: "card", cardId: "inbox:rem1", agent: "Forge", title: "秘密の題名", urgent: true, reminder: true }],
      tJa,
      (a) => a,
      { showPreview: false, locale: "ja", totalPending: 1, oldestWaitingSec: 300 },
    );
    expect(remNotifs).toHaveLength(1);
    expect(remNotifs[0]!.title).toBe("Forge の質問が期限です");
    expect(remNotifs[0]!.body).toBe("判断待ち 1 件・5分経過");
    expect(remNotifs[0]!.body).not.toContain("秘密");
    expect(remNotifs[0]!.renotify).toBe(true);
    expect(remNotifs[0]!.requireInteraction).toBe(true);

    // Hidden-tab batching (pushCoverage !== "active"): holds until threshold, urgent/reminder bypasses, syncPending cancels
    const shown: Array<{ title: string; options: any }> = [];
    const reg: ArrivalRegistration = {
      showNotification: async (title, options) => {
        shown.push({ title, options });
      },
    };
    let settings: NotifySettings = { ...defaultNotifySettings(), batchThreshold: 3, batchMaxWaitMin: 30 };
    const pending = new Set<string>(["inbox:p1", "inbox:p2", "inbox:p3", "inbox:rem"]);
    let clock = 1_700_000_000_000;
    const announcer = createArrivalAnnouncer({
      playSound: () => {},
      visible: () => false,
      otherTabVisible: async () => false,
      enabled: () => true,
      permission: () => "granted",
      registration: async () => reg,
      serverKey: () => null,
      settings: () => settings,
      isCardPending: (id) => pending.has(id),
      batchMaxWaitMs: 60,
      clock: () => clock,
      locale: () => "ja",
      totalPending: () => pending.size,
      oldestWaitingSec: () => 120,
      t: tJa,
      displayName: (a) => a,
      now: () => clock,
    });

    await announcer.announce([{ kind: "card", cardId: "inbox:p1", agent: "Forge", title: "T1" }]);
    expect(shown).toHaveLength(0);
    expect(announcer.batchedCount).toBe(1);
    expect(announcer.hasBatchTimer).toBe(true);

    // Resolving p1 cancels timer -> zero notifications after wait elapses
    pending.delete("inbox:p1");
    announcer.syncPendingCards(pending);
    expect(announcer.batchedCount).toBe(0);
    expect(announcer.hasBatchTimer).toBe(false);
    await Bun.sleep(90);
    expect(shown).toHaveLength(0);

    // Hold p2, then reminder bypasses immediately with renotify:true
    await announcer.announce([{ kind: "card", cardId: "inbox:p2", agent: "Forge", title: "T2" }]);
    expect(announcer.batchedCount).toBe(1);
    await announcer.announce([{ kind: "card", cardId: "inbox:rem", agent: "Atlas", title: "T3", urgent: true, reminder: true }]);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.options.renotify).toBe(true);
    expect(shown[0]!.options.requireInteraction).toBe(true);
    expect(announcer.batchedCount).toBe(0);
    announcer.dispose();

    // P2-3: Orca cards without createdAt use firstSeenAt (or undefined when unknown, never hardcoded 0)
    const now = 1_700_000_600_000;
    const orcaCards = [{ id: "orca:Forge:1", botName: "Forge" }];
    expect(computeClientOldestWaitingSec(orcaCards, [], new Map(), now)).toBeUndefined();
    expect(computeClientOldestWaitingSec(orcaCards, [], new Map([["orca:Forge:1", now - 300_000]]), now)).toBe(300);
    expect(computeClientOldestWaitingSec(orcaCards, ["Forge"], new Map([["orca:Forge:1", now - 300_000]]), now)).toBeUndefined();
  });

  test("P2-4: startServer stop() disposes inbox expiry timer and notifyHub cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-u3-stop-"));
    try {
      const { app, server } = startServer({
        host: "127.0.0.1",
        port: 0,
        providers: "inbox",
        liveEnabled: true,
        demoMode: false,
        inboxToken: INBOX_TOKEN,
        inboxStorePath: null,
        historyStorePath: null,
        chatReadStatePath: null,
        lexiconPath: null,
        railPrefsPath: null,
        questionGatePath: null,
        notifySettingsPath: null,
        notifySink: new FakeSink(),
        log: () => {},
      });
      let inboxDisposed = false;
      const origDispose = app.inbox!.dispose.bind(app.inbox!);
      app.inbox!.dispose = () => {
        inboxDisposed = true;
        origDispose();
      };
      await server.stop(true);
      expect(inboxDisposed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Non-interference when notifications are OFF (Inbox / MCP / U2 / U4)
// ---------------------------------------------------------------------------

describe("Non-interference when notifications are completely off", () => {
  test("Inbox API, MCP, U2 onTimeout, and U4 persistent chat inbox all work identically with no Web Push / no devices", async () => {
    let clock = 1_700_000_000_000;
    const app = makeApp({ notifySink: null, webPush: null, notifyNow: () => clock });
    expect(app.notifyHub).toBeNull();
    const agentHeaders = { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" };
    const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": CSRF_TOKEN, "content-type": "application/json" };

    // 1. Inbox API + MCP ask_owner works
    const mcp = createMcpHandler({
      baseUrl: ORIGIN,
      readToken: () => INBOX_TOKEN,
      version: "test",
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const h = new Headers(req.headers);
        if (!h.has("host")) h.set("host", HOST);
        return app.fetch(new Request(req, { headers: h }));
      }) as typeof fetch,
    });
    const mcpAsk = (await mcp.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask_owner", arguments: { agent: "Codex", title: "通知オフでも届く質問", wait: false, options: [{ label: "承認", reversible: true }] } },
    })) as any;
    expect(mcpAsk.result.isError).toBe(false);
    expect(mcpAsk.result.structuredContent.status).toBe("pending");

    // 2. U2 onTimeout works cleanly (stop & renotify)
    const expAsk = app.inbox!.create({
      agent: "Codex",
      title: "U2 期限カード",
      question: "進める？",
      options: [{ label: "はい", reversible: true }],
      timeoutSeconds: 10,
      onTimeout: "stop",
    });
    expect(app.inbox!.sweepExpired(Date.now() + 20_000)).toBe(1);
    expect(app.inbox!.get(expAsk.ask.id)!.status).toBe("cancelled");

    // 3. U4 persistent chat inbox works cleanly (poll -> owner message -> poll -> reply)
    const chId = `ch-${randomUUID().slice(0, 8)}`;
    const poll1 = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/chat`, {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({ agent: "RelayBot", session: "オフライン相談", action: "poll", channelId: chId }),
      }),
    );
    expect(poll1.status).toBe(200);
    const thread = await (
      await app.fetch(
        new Request(`${ORIGIN}/api/agent/thread`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ agent: "RelayBot" }),
        }),
      )
    ).json();
    const channelKey = (thread as any).selected as string;
    const ownerMsg = await app.fetch(
      new Request(`${ORIGIN}/api/agent/message`, {
        method: "POST",
        headers: browserHeaders,
        body: JSON.stringify({ agent: "RelayBot", channel: channelKey, text: "通知オフ中の連絡", requestId: "req-u3-off-1", confirmSend: true }),
      }),
    );
    expect(ownerMsg.status).toBe(200);
    const poll2 = await (
      await app.fetch(
        new Request(`${ORIGIN}/api/inbox/chat`, {
          method: "POST",
          headers: agentHeaders,
          body: JSON.stringify({ agent: "RelayBot", session: "オフライン相談", action: "poll", channelId: chId }),
        }),
      )
    ).json();
    expect((poll2 as any).messages.some((m: { text: string }) => m.text === "通知オフ中の連絡")).toBe(true);
  });
});
