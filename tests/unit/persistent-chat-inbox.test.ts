// #421 U4: Persistent Agent Chat Inbox — server persistence, offline queuing,
// since/nextCursor pagination, waitMs long-polling + cleanup, per-channel 50-queued cap,
// 128-channel registration cap, CSRF-protected owner channel deletion, quote-reply non-regression,
// and U1 owner-message extension point.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server";
import {
  decodeInboxCursor,
  encodeInboxCursor,
  INBOX_CHANNEL_LIVE_MS,
  INBOX_CHANNELS_MAX,
  InboxChats,
  parseInboxPollWaitMs,
  type InboxOwnerMessageEvent,
} from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { CHAT_CHANNEL_QUEUED_MAX, ChatLog } from "../../src/server/chat-log";
import { INBOX_WAIT_MAX_MS } from "../../src/server/inbox";
import type { AgentThread, ChatReceipt } from "../../src/shared/agent-chat";
import type { QueueResponse } from "../../src/shared/types";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sd-u4-inbox-"));
  dirs.push(dir);
  return dir;
}

function makeHarness(opts: { dir?: string; clock?: () => number; secret?: string } = {}) {
  const dir = opts.dir ?? makeDir();
  const secret = opts.secret ?? randomUUID() + randomUUID();
  const origin = "http://127.0.0.1";
  const logs: string[] = [];
  const app = createApp({
    demoMode: false,
    liveEnabled: true,
    demoShareEnabled: false,
    providers: "inbox",
    publicUrl: null,
    allowedHosts: ["127.0.0.1"],
    lexiconPath: null,
    historyStorePath: join(dir, "history.json"),
    inboxStorePath: join(dir, "inbox.json"),
    inboxToken: secret,
    inboxChatNow: opts.clock,
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] },
    log: (msg) => logs.push(msg),
    runner: async () => {
      throw new Error("no orca in persistent inbox tests");
    },
  });

  const call = async (
    path: string,
    body?: unknown,
    auth: "browser" | "agent" | "none" = "browser",
    extraHeaders: Record<string, string> = {},
    signal?: AbortSignal,
  ) => {
    const headers: Record<string, string> = {
      host: "127.0.0.1",
      ...(auth !== "agent" ? { origin } : {}),
      "content-type": "application/json",
      ...extraHeaders,
    };
    if (auth === "browser") headers["x-swipedeck-token"] = app.token;
    if (auth === "agent") headers.authorization = "Bearer " + secret;
    const req = new Request(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const res = await app.fetch(req);
    const text = await res.clone().text();
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { status: res.status, text, data };
  };

  const poll = (q: Record<string, unknown> = {}, signal?: AbortSignal) =>
    call("/api/inbox/chat", { agent: "Muse", session: "設計相談", action: "poll", channelId: "chan-u4-alpha", ...q }, "agent", {}, signal);

  const reply = (q: Record<string, unknown>) =>
    call("/api/inbox/chat", { agent: "Muse", action: "reply", channelId: "chan-u4-alpha", ...q }, "agent");

  const thread = async (q: Record<string, unknown> = {}) =>
    (await call("/api/agent/thread", { agent: "Muse", ...q })).data as AgentThread;

  const send = (q: Record<string, unknown>) =>
    call("/api/agent/message", { agent: "Muse", text: "オフライン送信テスト", requestId: "req-" + randomUUID().slice(0, 8), confirmSend: true, ...q });

  const dispose = () => {
    app.inboxChats?.dispose();
    app.inbox?.dispose();
  };

  return { dir, secret, app, logs, call, poll, reply, thread, send, dispose };
}

test("owner replaces the one badge, then toggles it off without another event", async () => {
  const h = makeHarness();
  try {
    await h.poll();
    const channel = (await h.thread()).selected!;
    const messageId = (await h.send({ channel })).data.message.id;
    const react = async (emoji: string, action = "add") => {
      const res = await h.call("/api/agent/reaction", { agent: "Muse", channel, messageId, emoji, action });
      expect(res.status).toBe(200);
      return res.data.message.reactions;
    };
    expect(await react("👀")).toEqual([{ by: "owner", emoji: "👀", at: expect.any(Number) }]);
    const next = await react("👍");
    expect(next).toEqual([{ by: "owner", emoji: "👍", at: expect.any(Number) }]);
    expect(await react("👀", "remove")).toEqual(next);
    expect(await react("👍", "remove")).toEqual([]);
    expect((await h.thread()).messages[0]?.reactions).toEqual([]);
    expect((await h.poll()).data.events.map((e: { emoji: string }) => e.emoji)).toEqual(["👀", "👍"]);
  } finally { h.dispose(); }
});

test("reaction events wake pending polls once per add, support cursor/ack and reverse HTTP + MCP", async () => {
  const h = makeHarness();
  try {
    await h.poll();
    const channel = (await h.thread()).selected!;
    const messageId = (await h.send({ channel })).data.message.id;
    await h.poll({ ack: [messageId] });
    const waiting = h.poll({ waitMs: 2000 });
    await Bun.sleep(25);
    const body = { agent: "Muse", channel, messageId, emoji: "🔥", action: "add" };
    for (let n = 0; n < 2; n++) expect((await h.call("/api/agent/reaction", body)).status).toBe(200);
    const result = (await waiting).data;
    expect(result.messages).toEqual([]);
    expect(result.events).toEqual([{ type: "reaction", messageId, emoji: "🔥", id: expect.any(String),
      at: expect.any(Number), excerpt: "オフライン送信テスト" }]);
    expect((await h.poll({ since: result.nextCursor })).data.events).toBeUndefined();
    await h.poll({ ack: [result.events[0].id] });
    expect((await h.thread()).messages).toHaveLength(1);
    const reverse = { action: "react", messageId, emoji: "🔥" };
    expect((await h.reply({ ...reverse, emoji: "not emoji" })).status).toBe(400);
    expect((await h.reply({ ...reverse, remove: "yes" })).status).toBe(400);
    expect((await h.reply({ ...reverse, channelId: "wrong-channel" })).status).toBe(404);
    expect((await h.reply(reverse)).status).toBe(200);
    expect((await h.thread()).messages[0]?.reactions?.map(r => r.by)).toEqual(["agent"]);
    expect((await h.reply({ ...reverse, remove: true })).status).toBe(200);
    await h.call("/api/agent/reaction", { ...body, action: "remove" });
    expect((await h.poll()).data.events).toBeUndefined();
    const tool = async (args: object) => (await h.call("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "react_chat", arguments: { agent: "Muse", emoji: "👍", ...args } } }, "agent",
      { accept: "application/json, text/event-stream" })).data;
    expect((await tool({ emoji: "bad" })).error.code).toBe(-32602);
    expect((await tool({ messageId, emoji: "👀" })).result.isError).toBe(false);
    expect((await h.thread()).messages[0]?.reactions?.map(r => r.emoji)).toEqual(["👀"]);
    expect((await tool({})).result.isError).toBe(false);
    expect((await tool({ messageId, action: "remove", emoji: "👀" })).result.isError).toBe(false);
    expect((await h.thread()).messages[0]?.reactions).toEqual([{ by: "agent", emoji: "👍", at: expect.any(Number) }]);
    await h.poll({ channelId: "another-session" });
    expect((await tool({})).result.isError).toBe(true);
    expect((await tool({ channel: "chan-u4-alpha", messageId, action: "remove" })).result.isError).toBe(false);
    expect((await h.thread({ channel })).messages[0]?.reactions).toEqual([]);
  } finally { h.dispose(); }
});

describe("#421 U4: Persistent Agent Chat Inbox", () => {
  test("AC1 + AC2 + AC3: offline send survives server restart, delayed pickup replies once, isolated from cards and other channels", async () => {
    const dir = makeDir();
    const secret = randomUUID() + randomUUID();
    let now = 1_700_000_000_000;

    // 1. Initial server: create pending card, register two channels on same/other agents.
    const s1 = makeHarness({ dir, secret, clock: () => now });
    const { ask } = s1.app.inbox!.create({
      agent: "Muse",
      title: "配色レビュー",
      question: "A案とB案どちらにしますか？",
      options: [{ label: "A案" }, { label: "B案" }],
    });
    const regA = await s1.poll({ askId: ask.id, channelId: "chan-u4-alpha", session: "設計相談" });
    expect(regA.status).toBe(200);
    expect(regA.data.messages).toEqual([]);
    expect(typeof regA.data.nextCursor).toBe("string");

    const regB = await s1.poll({ channelId: "chan-u4-beta", session: "別件スレッド" });
    expect(regB.status).toBe(200);

    // File exists with strict 0600 permissions and never leaks raw channelId to browser responses.
    const channelsFile = join(dir, "inbox-channels.json");
    expect(existsSync(channelsFile)).toBe(true);
    expect(statSync(channelsFile).mode & 0o777).toBe(0o600);

    const t1 = await s1.thread({ cardId: ask.cardId, eventId: ask.id });
    expect(t1.selected).toBeTruthy();
    expect(JSON.stringify(t1)).not.toContain("chan-u4-alpha");
    expect(JSON.stringify(t1)).not.toContain("chan-u4-beta");
    const channelAKey = t1.selected!;
    expect(t1.channels.find((c) => c.key === channelAKey)?.connected).toBe(true);
    expect(t1.channels.find((c) => c.key === channelAKey)?.removable).toBe(true);

    // 2. Advance past 90s live window: channel stays registered & sendable, rail shows offline (NOT online).
    now += INBOX_CHANNEL_LIVE_MS + 1_000;
    const qOffline = (await s1.call("/api/queue")).data as QueueResponse;
    // Muse still has a pending ask card, so let's check channel status directly.
    const tOffline = await s1.thread({ channel: channelAKey });
    expect(tOffline.channels.find((c) => c.key === channelAKey)?.connected).toBe(false);
    expect(tOffline.channels.find((c) => c.key === channelAKey)?.state).toBe("open");

    // Send a message while agent is offline -> durably saved as `queued`.
    const sendRes = await s1.send({ channel: channelAKey, text: "オフライン中に送ったテスト文", requestId: "req-offline-0001" });
    expect(sendRes.status).toBe(200);
    expect((sendRes.data as ChatReceipt).message.status).toBe("queued");
    expect(qOffline.cards).toHaveLength(1);
    s1.dispose();

    // 3. Restart server from the same directory!
    now += 5_000;
    const s2 = makeHarness({ dir, secret, clock: () => now });
    // Right after restart, restored channel is disconnected (`connected: false`) yet message is preserved!
    const tAfterRestart = await s2.thread({ channel: channelAKey });
    expect(tAfterRestart.channels.find((c) => c.key === channelAKey)?.connected).toBe(false);
    expect(tAfterRestart.messages).toHaveLength(1);
    expect(tAfterRestart.messages[0]!.id).toBe("req-offline-0001");
    expect(tAfterRestart.messages[0]!.status).toBe("queued");
    expect(tAfterRestart.messages[0]!.replied).toBeUndefined();

    // Owner can even send a 2nd message right after restart before agent ever reconnects.
    const sendRes2 = await s2.send({ channel: channelAKey, text: "再起動直後の追記", requestId: "req-offline-0002" });
    expect(sendRes2.status).toBe(200);

    // 4. Other conversation never sees channel A's messages.
    const pollB = await s2.poll({ channelId: "chan-u4-beta" });
    expect(pollB.data.messages).toEqual([]);

    // 5. Agent reconnects on channel A -> picks up both queued messages, channel becomes connected.
    const pollA = await s2.poll({ channelId: "chan-u4-alpha" });
    expect(pollA.status).toBe(200);
    expect(pollA.data.messages.map((m: any) => m.id)).toEqual(["req-offline-0001", "req-offline-0002"]);
    expect((await s2.thread({ channel: channelAKey })).channels.find((c) => c.key === channelAKey)?.connected).toBe(true);

    // Ack message 1 only -> Stage 2 (`received`, `replied: undefined`); message 2 stays Stage 1 (`queued`).
    await s2.poll({ channelId: "chan-u4-alpha", ack: ["req-offline-0001"] });
    const tStage2 = await s2.thread({ channel: channelAKey });
    const m1Stage2 = tStage2.messages.find((m) => m.id === "req-offline-0001")!;
    const m2Stage1 = tStage2.messages.find((m) => m.id === "req-offline-0002")!;
    expect(m1Stage2.status).toBe("received");
    expect(m1Stage2.replied).toBeUndefined();
    expect(m2Stage1.status).toBe("queued");

    // Reply to message 1 (with replay dedup check) -> Stage 3 (`received`, `replied: true`) and exactly 1 reply.
    const repPayload = { replyTo: "req-offline-0001", text: "受け取りました。進めます。", requestId: "rep-once-0001" };
    expect((await s2.reply(repPayload)).status).toBe(200);
    expect((await s2.reply(repPayload)).status).toBe(200); // idempotent replay
    expect((await s2.reply({ ...repPayload, text: "別テキスト" })).status).toBe(409); // conflict rejected

    // Replying on channel B to channel A's message fails with 404.
    expect((await s2.reply({ ...repPayload, channelId: "chan-u4-beta", requestId: "rep-wrong-chan" })).status).toBe(404);

    const tStage3 = await s2.thread({ channel: channelAKey });
    const m1Stage3 = tStage3.messages.find((m) => m.id === "req-offline-0001")!;
    expect(m1Stage3.status).toBe("received");
    expect(m1Stage3.replied).toBe(true);
    expect(tStage3.messages.filter((m) => m.role === "agent")).toHaveLength(1);
    expect(tStage3.messages.find((m) => m.role === "agent")?.text).toBe("受け取りました。進めます。");

    // Card remains pending & history stays empty (strict isolation from card answers).
    expect(s2.app.inbox!.get(ask.id)?.status).toBe("pending");
    expect((await s2.call("/api/history")).data.items).toEqual([]);
    // Zero sensitive values in logs.
    expect(s2.logs.join(" ")).not.toContain(secret);
    expect(s2.logs.join(" ")).not.toContain("オフライン中に送った");
    s2.dispose();
  });

  test("since / nextCursor boundaries, monotonic ordering, cross-channel rejection, and legacy poll compatibility", async () => {
    const h = makeHarness();
    const p0 = await h.poll({ channelId: "chan-cursor-01", session: "Cursor" });
    expect(p0.status).toBe(200);
    expect(p0.data.messages).toEqual([]);
    const c0 = p0.data.nextCursor as string;
    expect(c0.startsWith("v1.")).toBe(true);

    // Polling with c0 on empty channel returns [] and echoes cursor.
    const p0Again = await h.poll({ channelId: "chan-cursor-01", since: c0 });
    expect(p0Again.data.messages).toEqual([]);
    expect(p0Again.data.nextCursor).toBe(c0);

    const t = await h.thread();
    const chKey = t.selected!;

    // Register channel 2 to test cross-channel cursor rejection.
    const pOther = await h.poll({ channelId: "chan-cursor-02", session: "Other" });
    const cOther = pOther.data.nextCursor as string;
    expect((await h.poll({ channelId: "chan-cursor-01", since: cOther })).status).toBe(400);

    // Invalid cursors rejected with 400 bad_cursor.
    for (const bad of ["", "invalid", "v2.abc", "v1.!!!", 123, "v1." + "a".repeat(300)]) {
      const r = await h.poll({ channelId: "chan-cursor-01", since: bad });
      expect(r.status).toBe(400);
      expect(r.data.code).toBe("bad_cursor");
    }

    // Send 3 rapid messages back-to-back (potentially same ms).
    await h.send({ channel: chKey, text: "msg-1", requestId: "req-cur-zzz1" });
    await h.send({ channel: chKey, text: "msg-2", requestId: "req-cur-aaa2" });
    await h.send({ channel: chKey, text: "msg-3", requestId: "req-cur-mmm3" });

    // Poll with c0 returns all 3 in exact arrival order (monotonic timestamps).
    const p1 = await h.poll({ channelId: "chan-cursor-01", since: c0 });
    expect(p1.data.messages.map((m: any) => m.id)).toEqual(["req-cur-zzz1", "req-cur-aaa2", "req-cur-mmm3"]);
    const c1 = p1.data.nextCursor as string;
    expect(c1).not.toBe(c0);

    // Subsequent poll with c1 returns [] even before ack (no busy-loop duplicates).
    const p2 = await h.poll({ channelId: "chan-cursor-01", since: c1 });
    expect(p2.data.messages).toEqual([]);
    expect(p2.data.nextCursor).toBe(c1);

    // Legacy client omitting `since` STILL sees all unacked queued messages!
    const pLegacy = await h.poll({ channelId: "chan-cursor-01" });
    expect(pLegacy.data.messages.map((m: any) => m.id)).toEqual(["req-cur-zzz1", "req-cur-aaa2", "req-cur-mmm3"]);

    // New 4th message arrives -> cursor poll returns ONLY msg-4.
    await h.send({ channel: chKey, text: "msg-4", requestId: "req-cur-0004" });
    const p3 = await h.poll({ channelId: "chan-cursor-01", since: c1 });
    expect(p3.data.messages.map((m: any) => m.id)).toEqual(["req-cur-0004"]);

    // Pure encode/decode helpers round-trip and reject bad payloads.
    const encoded = encodeInboxCursor(chKey, 12345, "req-cur-0004");
    expect(decodeInboxCursor(encoded, chKey)).toEqual({ at: 12345, id: "req-cur-0004" });
    expect(() => decodeInboxCursor(encoded, "f".repeat(32))).toThrow();
    h.dispose();
  });

  test("waitMs long-polling: wakes immediately on new message, times out cleanly, cleans up on abort and dispose", async () => {
    const h = makeHarness();
    const init = await h.poll({ channelId: "chan-wait-01", session: "LongPoll" });
    const c0 = init.data.nextCursor as string;
    const chKey = (await h.thread()).selected!;

    // Validation bounds.
    expect(parseInboxPollWaitMs(undefined)).toBe(0);
    expect(parseInboxPollWaitMs(0)).toBe(0);
    expect(parseInboxPollWaitMs(INBOX_WAIT_MAX_MS + 99_999)).toBe(INBOX_WAIT_MAX_MS);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "500", null]) {
      expect(() => parseInboxPollWaitMs(bad)).toThrow();
    }
    for (const bad of [-1, null, "500", true]) {
      const r = await h.poll({ channelId: "chan-wait-01", waitMs: bad });
      expect(r.status).toBe(400);
      expect(r.data.code).toBe("bad_wait_ms");
    }

    // 1. Timeout with no new message returns cleanly and leaves 0 active waiters.
    const t0 = performance.now();
    const timedOut = await h.poll({ channelId: "chan-wait-01", since: c0, waitMs: 60 });
    const elapsedTimeout = performance.now() - t0;
    expect(timedOut.status).toBe(200);
    expect(timedOut.data.messages).toEqual([]);
    expect(timedOut.data.nextCursor).toBe(c0);
    expect(elapsedTimeout).toBeGreaterThanOrEqual(45);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(0);

    // 2. New message arriving during waitMs wakes the long-poll immediately.
    const tWakeStart = performance.now();
    const waitingPromise = h.poll({ channelId: "chan-wait-01", since: c0, waitMs: 10_000 });
    await Bun.sleep(30);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(1);
    await h.send({ channel: chKey, text: "即座に起こすメッセージ", requestId: "req-wake-0001" });
    const woken = await waitingPromise;
    const elapsedWake = performance.now() - tWakeStart;
    expect(woken.status).toBe(200);
    expect(woken.data.messages.map((m: any) => m.id)).toEqual(["req-wake-0001"]);
    expect(elapsedWake).toBeLessThan(2_000);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(0);
    const c1 = woken.data.nextCursor as string;

    // 3. Immediate return when a queued message is already waiting (no delay).
    const tImm = performance.now();
    const immediate = await h.poll({ channelId: "chan-wait-01", waitMs: 10_000 });
    expect(immediate.data.messages.map((m: any) => m.id)).toEqual(["req-wake-0001"]);
    expect(performance.now() - tImm).toBeLessThan(500);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(0);

    // 4. Client abort cleans up waiter and timer immediately.
    const ac = new AbortController();
    const abortedPoll = h.poll({ channelId: "chan-wait-01", since: c1, waitMs: 30_000 }, ac.signal);
    await Bun.sleep(25);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(1);
    ac.abort();
    const abortedRes = await abortedPoll;
    expect(abortedRes.status).toBe(200);
    expect(abortedRes.data.messages).toEqual([]);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(0);

    // 5. Server shutdown (`dispose()`) wakes and cleans up all waiters immediately.
    const shutdownPoll = h.poll({ channelId: "chan-wait-01", since: c1, waitMs: 30_000 });
    await Bun.sleep(25);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(1);
    h.dispose();
    const shutdownRes = await shutdownPoll;
    expect(shutdownRes.status).toBe(200);
    expect(h.app.inboxChats!.activeWaiterCount).toBe(0);
  });

  test("per-channel 50-queued cap isolates stalled conversations without blocking other channels", async () => {
    const h = makeHarness();
    await h.poll({ channelId: "chan-cap-a001", session: "Channel A" });
    await h.poll({ channelId: "chan-cap-b002", session: "Channel B" });
    const t = await h.thread();
    const chA = t.channels.find((c) => c.title === "Channel A")!.key;
    const chB = t.channels.find((c) => c.title === "Channel B")!.key;

    // Fill Channel A to exactly 50 queued messages.
    for (let i = 1; i <= CHAT_CHANNEL_QUEUED_MAX; i++) {
      const res = await h.send({ channel: chA, text: `msg-${i}`, requestId: `req-capa-${String(i).padStart(4, "0")}` });
      expect(res.status).toBe(200);
    }

    // 51st message on Channel A is rejected with 409 channel_queue_full.
    const overflow = await h.send({ channel: chA, text: "msg-51", requestId: "req-capa-0051" });
    expect(overflow.status).toBe(409);
    expect(overflow.data.code).toBe("channel_queue_full");

    // A rejected replacement must not lose the existing badge or reserve a partial event.
    const messageId = "req-capa-0001";
    expect((await h.reply({ channelId: "chan-cap-a001", action: "react", messageId, emoji: "👀" })).status).toBe(200);
    const full = await h.call("/api/agent/reaction", { agent: "Muse", channel: chA, messageId, emoji: "👍", action: "add" });
    expect(full.status).toBe(409);
    expect(full.data.code).toBe("channel_queue_full");
    expect((await h.thread({ channel: chA })).messages.find(m => m.id === messageId)?.reactions?.map(r => r.emoji)).toEqual(["👀"]);

    // Channel B is completely unaffected!
    const otherOk = await h.send({ channel: chB, text: "still works", requestId: "req-capb-0001" });
    expect(otherOk.status).toBe(200);

    // Acking 1 message on Channel A frees space for a new send.
    await h.poll({ channelId: "chan-cap-a001", ack: ["req-capa-0001"] });
    const afterAck = await h.send({ channel: chA, text: "msg-51-ok", requestId: "req-capa-0051" });
    expect(afterAck.status).toBe(200);
    h.dispose();
  });

  test("128-channel registration cap, CSRF-protected owner deletion, and Bearer rejection", async () => {
    const h = makeHarness();
    // Register 128 channels.
    for (let i = 0; i < INBOX_CHANNELS_MAX; i++) {
      const r = await h.poll({ channelId: `chan-lim-${String(i).padStart(4, "0")}`, session: `Session ${i}` });
      expect(r.status).toBe(200);
    }
    // 129th fails with 429 channel_limit.
    const over = await h.poll({ channelId: "chan-lim-over", session: "Overflow" });
    expect(over.status).toBe(429);
    expect(over.data.code).toBe("channel_limit");

    // Re-polling an existing channel still works at cap.
    expect((await h.poll({ channelId: "chan-lim-0000", session: "Session 0" })).status).toBe(200);

    const t = await h.thread();
    const targetKey = t.channels[0]!.key;

    // Queue a message on targetKey before deleting to ensure undelivered queued rows are also cleaned up.
    expect((await h.send({ channel: targetKey, text: "pending before delete", requestId: "req-del-0001" })).status).toBe(200);

    // Security: Bearer auth or missing CSRF or bad Origin CANNOT delete registered channels!
    expect((await h.call("/api/agent/channel/delete", { agent: "Muse", channel: targetKey }, "agent")).status).toBe(403);
    expect((await h.call("/api/agent/channel/delete", { agent: "Muse", channel: targetKey }, "none")).status).toBe(403);
    expect(
      (await h.call("/api/agent/channel/delete", { agent: "Muse", channel: targetKey }, "browser", { origin: "https://evil.example" })).status,
    ).toBe(403);
    // Foreign agent name returns 404.
    expect((await h.call("/api/agent/channel/delete", { agent: "OtherBot", channel: targetKey }, "browser")).status).toBe(404);

    // Valid browser CSRF + Origin deletes cleanly.
    const del = await h.call("/api/agent/channel/delete", { agent: "Muse", channel: targetKey }, "browser");
    expect(del.status).toBe(200);
    expect(del.data).toEqual({ ok: true, deleted: true });

    // Deleting again returns 404; sending to deleted channel fails with 409 chat_closed.
    expect((await h.call("/api/agent/channel/delete", { agent: "Muse", channel: targetKey }, "browser")).status).toBe(404);
    expect((await h.send({ channel: targetKey, text: "after delete", requestId: "req-del-0002" })).status).toBe(409);

    // Slot is now free -> 129th channel can register!
    expect((await h.poll({ channelId: "chan-lim-over", session: "NowFits" })).status).toBe(200);
    h.dispose();
  });

  test("quote-reply (#414) non-regression on offline persistent inbox channel across server restart", async () => {
    const dir = makeDir();
    const secret = randomUUID() + randomUUID();
    let now = 1_700_000_000_000;

    const s1 = makeHarness({ dir, secret, clock: () => now });
    await s1.poll({ channelId: "chan-quote-u4", session: "QuoteTest" });
    const chKey = (await s1.thread()).selected!;
    await s1.send({ channel: chKey, text: "最初の相談", requestId: "req-q-0001" });
    await s1.reply({ channelId: "chan-quote-u4", replyTo: "req-q-0001", text: "元の返信内容です", requestId: "rep-q-0001" });
    const t1 = await s1.thread({ channel: chKey });
    const replyMsgId = t1.messages.find((m) => m.role === "agent")!.id;

    // Agent goes offline (>90s) -> owner sends a quote reply!
    now += INBOX_CHANNEL_LIVE_MS + 5_000;
    const quotedSend = await s1.send({
      channel: chKey,
      text: "この部分を修正してください",
      requestId: "req-q-0002",
      quote: { messageId: replyMsgId },
    });
    expect(quotedSend.status).toBe(200);
    expect((quotedSend.data as ChatReceipt).message.quote?.messageId).toBe(replyMsgId);
    expect((quotedSend.data as ChatReceipt).message.quote?.snippet).toBe("元の返信内容です");
    s1.dispose();

    // Server restarts -> agent polls and receives the quote metadata intact!
    const s2 = makeHarness({ dir, secret, clock: () => now + 2_000 });
    const polled = await s2.poll({ channelId: "chan-quote-u4" });
    expect(polled.data.messages).toHaveLength(1);
    expect(polled.data.messages[0]!.id).toBe("req-q-0002");
    expect(polled.data.messages[0]!.quote).toMatchObject({
      messageId: replyMsgId,
      role: "agent",
      snippet: "元の返信内容です",
    });
    s2.dispose();
  });

  test("U1 extension point (lookup + onOwnerMessage) and corrupt store fail-closed", async () => {
    const dir = makeDir();
    const h = makeHarness({ dir });
    const events: InboxOwnerMessageEvent[] = [];
    const unsub = h.app.inboxChats!.onOwnerMessage((ev) => events.push(ev));

    await h.poll({ channelId: "chan-u1-hook", session: "HookTest" });
    const chKey = (await h.thread()).selected!;
    const info = h.app.inboxChats!.lookup(chKey);
    expect(info).toMatchObject({ channelKey: chKey, agent: "Muse", channelId: "chan-u1-hook", connected: true });

    await h.send({ channel: chKey, text: "秘密の本文はイベントに含めない", requestId: "req-u1-0001" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      messageId: "req-u1-0001",
      agent: "Muse",
      channelKey: chKey,
      channelId: "chan-u1-hook",
    });
    expect(JSON.stringify(events[0])).not.toContain("秘密の本文");
    unsub();
    h.dispose();

    // Corrupt inbox-channels.json fails closed (503) without overwriting corrupt file.
    const corruptPath = join(dir, "inbox-channels.json");
    writeFileSync(corruptPath, "{not valid json", { mode: 0o600 });
    const hCorrupt = makeHarness({ dir });
    const resCorrupt = await hCorrupt.poll({ channelId: "chan-after-corrupt" });
    expect(resCorrupt.status).toBe(503);
    expect(resCorrupt.data.code).toBe("channel_storage");
    expect(readFileSync(corruptPath, "utf8")).toBe("{not valid json");
    hCorrupt.dispose();

    // Symlink inbox-channels.json also fails closed.
    const symDir = makeDir();
    const realTarget = join(symDir, "target.json");
    const symPath = join(symDir, "inbox-channels.json");
    writeFileSync(realTarget, JSON.stringify({ v: 1, channels: [] }));
    symlinkSync(realTarget, symPath);
    const symInbox = new InboxChats(h.app.inbox!, new ChatLog(null), Date.now, null, { storePath: symPath });
    expect(() => symInbox.handle({ agent: "Muse", action: "poll", channelId: "chan-sym-01" })).toThrow();
    symInbox.dispose();
  });
});
