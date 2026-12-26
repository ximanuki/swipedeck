// Unit tests for Android reply notifications (/api/summary chat preview, redaction,
// mutedAgents unmute floor across restarts) and deep-link opening (including spaces in bot names).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeepLinkRouter, parseOpenPath, parseOpenTarget } from "../../src/client/deep-link";
import { OrcaChats } from "../../src/server/agent-channels";
import { ChatLog, messageView, type ChatRow } from "../../src/server/chat-log";
import { repairReplyTimes } from "../../src/server/chat-reply-repair";
import { ChatReadStore, ChatUnreadService } from "../../src/server/chat-unread";
import { createApp } from "../../src/server/index";
import { NotifySettingsStore } from "../../src/server/notify/settings";
import { OrcaAdapter } from "../../src/server/orca-adapter";
import { buildSummaryChat, SUMMARY_CHAT_MAX_BYTES } from "../../src/server/summary";
import { CHAT_READ_STATE_MAX_BYTES, CHAT_READ_STATE_MAX_ENTRIES, CHAT_READ_STATE_VERSION, computeChatUnread, isValidChannelKey } from "../../src/shared/chat-unread";
import { NOTIFY_SETTINGS_MAX_BYTES, NOTIFY_TITLE_MAX, sanitizeNotifySettings } from "../../src/shared/notify";
import type { SummaryResponse } from "../../src/shared/types";

const HOST = "127.0.0.1:4177";
const ORIGIN = `http://${HOST}`;
const INBOX_TOKEN = "android-reply-notify-test-token-32chars00";
const CSRF_TOKEN = "csrf-android-reply-notify-test-token-1234";

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), "swipedeck-reply-notify-"));
}

function makeApp(extra: Parameters<typeof createApp>[0] = {}) {
  return createApp({
    providers: "inbox",
    liveEnabled: true,
    demoMode: false,
    token: CSRF_TOKEN,
    inboxToken: INBOX_TOKEN,
    inboxStorePath: null,
    historyStorePath: null,
    chatReadStatePath: null,
    inboxChannelsPath: null,
    agentActivityPath: null,
    lexiconPath: null,
    notifySettingsPath: null,
    railPrefsPath: null,
    questionGatePath: null,
    questionGateEnabled: false,
    metricsPath: null,
    allowedHosts: ["127.0.0.1", "localhost"],
    webPush: null,
    ...extra,
  });
}

async function createReply(
  app: ReturnType<typeof createApp>,
  csrf: string,
  opts: { agent: string; channelId: string; session: string; reqId: string; repId: string; text: string; channelKey?: string },
): Promise<string> {
  const agentHeaders = { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" };
  const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": csrf, "content-type": "application/json" };
  let targetChannel = opts.channelKey;
  if (!targetChannel) {
    const poll = await app.fetch(
      new Request(`${ORIGIN}/api/inbox/chat`, {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({ agent: opts.agent, session: opts.session, action: "poll", channelId: opts.channelId }),
      }),
    );
    expect(poll.status).toBe(200);
    const thread = (await (
      await app.fetch(
        new Request(`${ORIGIN}/api/agent/thread`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ agent: opts.agent }),
        }),
      )
    ).json()) as { selected: string; channels?: Array<{ key: string; title: string }> };
    targetChannel = thread.channels?.find((c) => c.title === opts.session)?.key ?? thread.selected;
  }
  const msg = await app.fetch(
    new Request(`${ORIGIN}/api/agent/message`, {
      method: "POST",
      headers: browserHeaders,
      body: JSON.stringify({ agent: opts.agent, channel: targetChannel, text: "確認お願い", requestId: opts.reqId, confirmSend: true }),
    }),
  );
  expect(msg.status).toBe(200);
  const rep = await app.fetch(
    new Request(`${ORIGIN}/api/inbox/chat`, {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({
        agent: opts.agent,
        session: opts.session,
        action: "reply",
        channelId: opts.channelId,
        replyTo: opts.reqId,
        text: opts.text,
        requestId: opts.repId,
      }),
    }),
  );
  expect(rep.status).toBe(200);
  return targetChannel;
}

async function getSummary(app: ReturnType<typeof createApp>): Promise<SummaryResponse> {
  const res = await app.fetch(new Request(`${ORIGIN}/api/summary`, { headers: { host: HOST } }));
  expect(res.status).toBe(200);
  return (await res.json()) as SummaryResponse;
}

describe("GET /api/summary chat reply preview & redaction", () => {
  test("showPreview=false (default) omits reply text, channelLabel, and card title/ask", async () => {
    const app = makeApp();
    app.inbox!.create({ agent: "Forge", title: "SECRET_CARD_TITLE", decide: "SECRET_CARD_BODY", options: [{ label: "OK" }] });
    const channelKey = await createReply(app, app.token, {
      agent: "Forge",
      channelId: "ch-priv-1",
      session: "SECRET_CHAT_NAME",
      reqId: "req-priv-1",
      repId: "rep-priv-1",
      text: "SECRET_REPLY_BODY",
    });

    const summary = await getSummary(app);
    expect(summary.chat?.totalUnread).toBe(1);
    expect(summary.chat?.latest).toMatchObject({ agent: "Forge", channelKey });
    expect(summary.chat?.latest?.channelLabel).toBeUndefined();
    expect(summary.chat?.latest?.text).toBeUndefined();
    const raw = JSON.stringify(summary);
    expect(raw).not.toContain("SECRET_CARD_TITLE");
    expect(raw).not.toContain("SECRET_CARD_BODY");
    expect(raw).not.toContain("SECRET_CHAT_NAME");
    expect(raw).not.toContain("SECRET_REPLY_BODY");

    // GET /api/agent/unread exposes monotonic serverSeq and per-channel latestSeq for foreground seen-sync.
    const unreadRes = await app.fetch(new Request(`${ORIGIN}/api/agent/unread?sync=0`, { headers: { host: HOST } }));
    expect(unreadRes.status).toBe(200);
    const unreadJson = (await unreadRes.json()) as { serverSeq?: number; latestSeqByChannel?: Record<string, number> };
    expect(unreadJson.serverSeq).toBe(1);
    expect(unreadJson.latestSeqByChannel?.[channelKey]).toBe(1);
  });

  test("showPreview=true sends clipped notifyPlainText with code and image placeholders", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: true });
    const channelKey = await createReply(app, app.token, {
      agent: "Forge",
      channelId: "ch-prev-1",
      session: "相談B",
      reqId: "req-prev-1",
      repId: "rep-prev-1",
      text: "確認しました\n```ts\nconst SECRET_KEY = 'abc';\n```\nと ![図](https://example.invalid/signed.png?sig=SECRET_SIG) です",
    });

    const summary = await getSummary(app);
    expect(summary.chat?.latest).toMatchObject({
      agent: "Forge",
      channelKey,
      channelLabel: "相談B",
      text: "確認しました （コード） と （画像） です",
    });
    expect(summary.chat?.latest?.text).not.toContain("SECRET_KEY");
    expect(summary.chat?.latest?.text).not.toContain("SECRET_SIG");
  });

  test("showPreview=true clips long reply text and channelLabel to NOTIFY_TITLE_MAX code points", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: true });
    await createReply(app, app.token, {
      agent: "Forge",
      channelId: "ch-clip-1",
      session: "あ".repeat(120),
      reqId: "req-clip-1",
      repId: "rep-clip-1",
      text: "返信内容\u202E" + "🦆".repeat(120),
    });

    const summary = await getSummary(app);
    const label = summary.chat?.latest?.channelLabel ?? "";
    const text = summary.chat?.latest?.text ?? "";
    expect(Array.from(label).length).toBeLessThanOrEqual(NOTIFY_TITLE_MAX);
    expect(Array.from(text).length).toBeLessThanOrEqual(NOTIFY_TITLE_MAX);
    expect(text).not.toContain("\u202E");
    expect(text.endsWith("…")).toBe(true);
  });

  test("mutedAgents excludes muted bot replies and unmuting does not release accumulated replies (even after restart)", async () => {
    const dir = makeTempDir();
    try {
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: join(dir, "notify-settings.json"),
      };
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: ["Muted Bot"] });

      // Replies accumulate UNREAD while muted (reuse channelKey so we never mark earlier replies read)
      const mutedChannelKey = await createReply(app1, app1.token, {
        agent: "Muted Bot",
        channelId: "ch-muted-1",
        session: "秘密チャット",
        reqId: "req-muted-01",
        repId: "rep-muted-01",
        text: "ミュート中の返信1",
      });
      await createReply(app1, app1.token, {
        agent: "Muted Bot",
        channelId: "ch-muted-1",
        session: "秘密チャット",
        reqId: "req-muted-02",
        repId: "rep-muted-02",
        text: "ミュート中の返信2",
        channelKey: mutedChannelKey,
      });

      const whileMuted = await getSummary(app1);
      expect(whileMuted.chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 2 });
      expect(JSON.stringify(whileMuted)).not.toContain("Muted Bot");

      // Unmute via settings update: accumulated replies from while muted must NOT appear in /api/summary
      app1.notifySettings.update({ mutedAgents: [] });
      const rightAfterUnmute = await getSummary(app1);
      expect(rightAfterUnmute.chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 2 });

      // Simulate server restart: accumulated replies must STILL stay suppressed
      const app2 = makeApp(common);
      const afterRestart = await getSummary(app2);
      expect(afterRestart.chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 2 });

      // A brand-new reply arriving after unmuting IS included and totalUnread counts ONLY post-unmute replies (1, not 3)
      const chKey = await createReply(app2, app2.token, {
        agent: "Muted Bot",
        channelId: "ch-muted-1",
        session: "秘密チャット",
        reqId: "req-muted-03",
        repId: "rep-muted-03",
        text: "解除後の新しい返信",
        channelKey: mutedChannelKey,
      });
      const afterNewReply = await getSummary(app2);
      expect(afterNewReply.chat?.totalUnread).toBe(1);
      expect(afterNewReply.chat?.serverSeq).toBe(3);
      expect(afterNewReply.chat?.latest).toMatchObject({
        agent: "Muted Bot",
        channelKey: chKey,
        channelLabel: "秘密チャット",
        text: "解除後の新しい返信",
        seq: 3,
      });
      expect(afterNewReply.chat?.channels).toHaveLength(1);
      expect(afterNewReply.chat?.complete).toBe(true);

      // Backward compatibility: older sanitizeNotifySettings reads notify-settings.json containing unmutedSeq cleanly
      const rawDisk = JSON.parse(readFileSync(join(dir, "notify-settings.json"), "utf8")) as Record<string, unknown>;
      expect(rawDisk.unmutedSeq).toEqual({ "muted bot": 2 });
      const parsedByOlder = sanitizeNotifySettings(rawDisk);
      expect(parsedByOlder.ok).toBe(true);
      if (parsedByOlder.ok) {
        expect(Object.keys(parsedByOlder.settings).sort()).toEqual([
          "batchMaxWaitMin",
          "batchThreshold",
          "mutedAgents",
          "showPreview",
          "updatedAt",
          "v",
        ]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("P1-1 & P2-2 #2: multiple bots and multiple channels all appear in summary.chat.channels newest-first with showPreview & mutedAgents applied per row", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: true, mutedAgents: ["MutedBot"] });

    const chA = await createReply(app, app.token, {
      agent: "Bot A",
      channelId: "ch-multi-a",
      session: "相談A",
      reqId: "req-multi-a1",
      repId: "rep-multi-a1",
      text: "A の返信\n```\nsecret\n```",
    });
    await Bun.sleep(5);
    const chMuted = await createReply(app, app.token, {
      agent: "MutedBot",
      channelId: "ch-multi-m",
      session: "非通知チャット",
      reqId: "req-multi-m1",
      repId: "rep-multi-m1",
      text: "ミュート返信",
    });
    await Bun.sleep(5);
    const chB1 = await createReply(app, app.token, {
      agent: "Bot B",
      channelId: "ch-multi-b1",
      session: "相談B1",
      reqId: "req-multi-b1",
      repId: "rep-multi-b1",
      text: "B1 の返信 ![img](https://example.invalid/a.png)",
    });
    await Bun.sleep(5);
    const chB2 = await createReply(app, app.token, {
      agent: "Bot B",
      channelId: "ch-multi-b2",
      session: "相談B2",
      reqId: "req-multi-b2",
      repId: "rep-multi-b2",
      text: "B2 の最新返信",
    });

    const summary = await getSummary(app);
    expect(summary.chat?.totalUnread).toBe(3);
    expect(summary.chat?.complete).toBe(true);
    // latest must be the NEWEST eligible channel (B2), never oldest (A)
    expect(summary.chat?.latest).toMatchObject({ agent: "Bot B", channelKey: chB2, channelLabel: "相談B2", text: "B2 の最新返信" });
    expect(summary.chat?.channels?.map((c) => c.channelKey)).toEqual([chB2, chB1, chA]);
    expect(summary.chat?.channels?.map((c) => c.text)).toEqual([
      "B2 の最新返信",
      "B1 の返信 （画像）",
      "A の返信 （コード）",
    ]);
    expect(JSON.stringify(summary.chat)).not.toContain(chMuted);
    expect(JSON.stringify(summary.chat)).not.toContain("MutedBot");

    // Switching showPreview=false masks channelLabel and text on EVERY row in channels
    app.notifySettings.update({ showPreview: false });
    const masked = await getSummary(app);
    expect(masked.chat?.channels?.map((c) => c.channelKey)).toEqual([chB2, chB1, chA]);
    for (const item of masked.chat?.channels ?? []) {
      expect(item.channelLabel).toBeUndefined();
      expect(item.text).toBeUndefined();
    }
    expect(JSON.stringify(masked.chat)).not.toContain("相談");
    expect(JSON.stringify(masked.chat)).not.toContain("返信");
  });

  test("P1-1: summary.chat.channels enforces channel count/byte cap, reports complete=false when truncated, and preserves pending budget", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: true });
    // Create 35 distinct unread channels (> SUMMARY_CHAT_CHANNELS_MAX = 32)
    const keys: string[] = [];
    for (let i = 0; i < 35; i++) {
      const ch = await createReply(app, app.token, {
        agent: `Bot${i}`,
        channelId: `ch-cap-${i}`,
        session: `session-${i}`,
        reqId: `req-cap-${String(i).padStart(3, "0")}`,
        repId: `rep-cap-${String(i).padStart(3, "0")}`,
        text: `reply-${i}`,
      });
      keys.push(ch);
    }

    const summary = await getSummary(app);
    expect(summary.chat?.totalUnread).toBe(35);
    expect(summary.chat?.totalChannels).toBe(35);
    expect(summary.chat?.complete).toBe(false);
    expect(summary.chat?.channels?.length).toBe(32);
    expect(typeof summary.chat?.overflowLatestAt).toBe("number");
    expect(summary.chat!.overflowLatestAt!).toBeGreaterThan(0);
    // Newest channel is first and matches latest
    expect(summary.chat?.channels?.[0]?.channelKey).toBe(summary.chat?.latest?.channelKey);
    expect(Buffer.byteLength(JSON.stringify(summary.chat?.channels), "utf8")).toBeLessThanOrEqual(SUMMARY_CHAT_MAX_BYTES);
  });

  test("P2-3 & P3-4: 32 Japanese preview channels exceeding 16 KiB shed text before channelLabel and keep all 32 channels complete", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: true });
    const longLabel = "相".repeat(80);
    const longText = "返".repeat(80);
    for (let i = 0; i < 32; i++) {
      await createReply(app, app.token, {
        agent: `Bot${String(i).padStart(2, "0")}`,
        channelId: `ch-jp-${String(i).padStart(3, "0")}`,
        session: `${i}${longLabel}`,
        reqId: `req-jp-${String(i).padStart(3, "0")}`,
        repId: `rep-jp-${String(i).padStart(3, "0")}`,
        text: `${i}${longText}`,
      });
    }

    const summary = await getSummary(app);
    const channels = summary.chat?.channels ?? [];
    expect(channels).toHaveLength(32);
    expect(summary.chat?.totalChannels).toBe(32);
    expect(summary.chat?.complete).toBe(true);
    expect(summary.chat?.overflowLatestAt).toBeUndefined();
    // Raw 32 x (~586 B) would be ~18.7 KiB; 16 KiB budget must actively cap the payload.
    expect(Buffer.byteLength(JSON.stringify(channels), "utf8")).toBeLessThanOrEqual(SUMMARY_CHAT_MAX_BYTES);
    expect(channels[0]?.text).toBeDefined();
    expect(channels[0]?.channelLabel).toBeDefined();
    // Oldest channels shed `text` first while keeping `channelLabel`.
    expect(channels[31]?.text).toBeUndefined();
    expect(channels[31]?.channelLabel).toBeDefined();
  });

  test("P2-3: buildSummaryChat separates totalChannels from totalUnread and sheds text -> channelLabel -> tail channels", () => {
    const cands = Array.from({ length: 34 }, (_, i) => ({
      agent: `Bot${i}`,
      channelKey: i.toString(16).padStart(32, "0"),
      at: 10_000 - i * 10,
      unreadCount: i === 0 ? 5 : 1,
      channelLabel: "名".repeat(60),
      text: "文".repeat(60),
    }));
    const chat = buildSummaryChat(cands, { showPreview: true });
    expect(chat.totalUnread).toBe(38);
    expect(chat.totalChannels).toBe(34);
    expect(chat.channels).toHaveLength(32);
    expect(chat.complete).toBe(false);
    expect(chat.overflowLatestAt).toBe(cands[32]!.at);
    expect(Buffer.byteLength(JSON.stringify(chat.channels), "utf8")).toBeLessThanOrEqual(SUMMARY_CHAT_MAX_BYTES);

    // Extremely tight byte cap sheds ALL text before shedding channelLabel, while keeping skeletons.
    const tight = buildSummaryChat(cands.slice(0, 4), { showPreview: true, maxBytes: 700 });
    expect(tight.channels).toHaveLength(4);
    expect(tight.complete).toBe(true);
    expect(tight.channels?.every((c) => c.text === undefined)).toBe(true);
    expect(tight.channels?.[0]?.channelLabel).toBeDefined();
    expect(tight.channels?.[3]?.channelLabel).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(tight.channels), "utf8")).toBeLessThanOrEqual(700);

    // showPreview=false never emits channelLabel or text.
    const hidden = buildSummaryChat(cands.slice(0, 4), { showPreview: false });
    expect(hidden.channels?.every((c) => c.text === undefined && c.channelLabel === undefined)).toBe(true);
  });

  test("ChatLog assigns strictly monotonic seq across inbox, Orca sync/report, 500-row rotation, restart, rollback, and preserves v0.6.1 legacy rows", async () => {
    const dir = makeTempDir();
    try {
      const path = join(dir, "history.json.messages");
      const chA = "a".repeat(32);
      const chB = "b".repeat(32);
      // Seed v0.6.1 ledger (no lastSeq, no row.seq) with a misdated Orca reply so repairReplyTimes updates it.
      const legacyOwner1: ChatRow = {
        id: "req-leg-0001", agent: "OrcaBot", channel: chA, title: "Home", source: "orca",
        role: "owner", transport: "agent", status: "received", text: "first", at: 1_000,
      };
      const legacyOwner2: ChatRow = {
        id: "req-leg-0002", agent: "OrcaBot", channel: chA, title: "Home", source: "orca",
        role: "owner", transport: "agent", status: "received", text: "second", at: 2_000,
      };
      const legacyReply1: ChatRow = {
        id: "rep-leg-0001", agent: "OrcaBot", channel: chA, title: "Home", source: "orca",
        role: "agent", replyTo: legacyOwner1.id, status: "received", text: "old-reply", at: 5_000,
      };
      const legacyReply2: ChatRow = {
        id: "rep-leg-0002", agent: "OrcaBot", channel: chA, title: "Home", source: "orca",
        role: "agent", replyTo: legacyOwner2.id, status: "received", text: "later-reply", at: 3_000,
      };
      writeFileSync(path, JSON.stringify({ v: 1, rows: [legacyOwner1, legacyOwner2, legacyReply1, legacyReply2] }) + "\n");

      const log1 = new ChatLog(path);
      expect(log1.currentSeq()).toBe(0);
      expect(log1.find(legacyReply1.id)?.seq).toBeUndefined();

      // Updating existing v0.6.1 legacy rows (e.g. repairReplyTimes or spanOf backfill) must NEVER allocate a new seq.
      const repaired = repairReplyTimes(log1, path, () => 9_000);
      expect(repaired?.fixes.length).toBe(1);
      expect(log1.currentSeq()).toBe(0);
      expect(log1.find(legacyReply1.id)?.seq).toBeUndefined();
      log1.save({ ...log1.find(legacyReply2.id)!, replySpan: { from: 0, count: 1 } });
      expect(log1.currentSeq()).toBe(0);
      expect(log1.find(legacyReply2.id)?.seq).toBeUndefined();

      // New agent replies get 1, 2, ... while owner rows get no seq; messageView never leaks seq.
      log1.save({
        id: "req-own-0001", agent: "BotA", channel: chB, title: "ChatB", source: "inbox",
        role: "owner", status: "received", text: "hello", at: 10_000,
      });
      expect(log1.currentSeq()).toBe(0);

      log1.save({
        id: "rep-new-0001", agent: "BotA", channel: chB, title: "ChatB", source: "inbox",
        role: "agent", status: "received", text: "reply 1", at: 10_001,
      });
      expect(log1.currentSeq()).toBe(1);
      expect(log1.find("rep-new-0001")?.seq).toBe(1);
      expect("seq" in messageView(log1.find("rep-new-0001")!)).toBe(false);

      // OrcaChats.placeReport & OrcaChats.sync both assign strictly monotonic seq.
      const noopRun = async () => ({ ok: true, code: 0, stdout: "", stderr: "" });
      const orca = new OrcaChats(new OrcaAdapter(noopRun, () => null), noopRun, null, { now: () => 500 });
      const route = { channel: { key: chA, title: "Home", home: true, source: "orca" as const, state: "open" as const }, chatId: "chat-home", botId: "bot-1" };
      const placed = orca.placeReport("OrcaBot", route, log1, ["report 1", "report 2"]);
      expect(placed).toHaveLength(2);
      expect(log1.find(placed[0]!.id)?.seq).toBe(2);
      expect(log1.find(placed[1]!.id)?.seq).toBe(3);
      expect(log1.currentSeq()).toBe(3);

      // OrcaChats.sync with a pending owner prompt assigns seq=4 to the synced reply.
      log1.save({
        id: "req-orca-0001", agent: "OrcaBot", channel: chA, title: "Home", source: "orca",
        role: "owner", transport: "agent", status: "accepted", text: "sync prompt", at: 10_500,
      });
      await orca.sync("OrcaBot", route, log1, {
        journal: {
          state: "done",
          entries: [
            { kind: "message", role: "user", text: "sync prompt" },
            { kind: "message", role: "assistant", text: "synced reply" },
          ],
        },
      });
      const syncedReply = log1.forChannel(chA).find((r) => r.role === "agent" && r.text === "synced reply");
      expect(syncedReply?.seq).toBe(4);
      expect(log1.currentSeq()).toBe(4);

      // Failed commit (channel_queue_full) must NOT advance currentSeq.
      const queuedRows: ChatRow[] = Array.from({ length: 51 }, (_, i) => ({
        id: `req-q-${String(i).padStart(4, "0")}`, agent: "BotA", channel: chB, title: "ChatB", source: "inbox",
        role: "owner", status: "queued", text: "q", at: 11_000 + i,
      }));
      expect(() =>
        log1.save(...queuedRows, {
          id: "rep-abort-01", agent: "BotA", channel: chB, title: "ChatB", source: "inbox",
          role: "agent", status: "received", text: "must rollback", at: 12_000,
        }),
      ).toThrow();
      expect(log1.currentSeq()).toBe(4);

      // Rotate past LIMIT=500 rows with owner rows (in batches <= 500) so ALL agent rows (seq 1..4) are evicted from rows[].
      for (let batch = 0; batch < 2; batch++) {
        const fillerOwners: ChatRow[] = Array.from({ length: 260 }, (_, i) => ({
          id: `req-fill-${batch}-${String(i).padStart(4, "0")}`, agent: "BotA", channel: chB, title: "ChatB", source: "inbox",
          role: "owner", status: "received", text: "f", at: 20_000 + batch * 1_000 + i,
        }));
        log1.save(...fillerOwners);
      }
      expect(log1.all().every((r) => r.seq === undefined)).toBe(true);
      expect(log1.currentSeq()).toBe(4);

      // Reload after restart: lastSeq=4 must be restored from disk even though rows[] has zero seq entries!
      const log2 = new ChatLog(path);
      expect(log2.currentSeq()).toBe(4);
      log2.save({
        id: "rep-after-rot", agent: "BotA", channel: chB, title: "ChatB", source: "inbox",
        role: "agent", status: "received", text: "after rotation", at: 1_000,
      });
      expect(log2.find("rep-after-rot")?.seq).toBe(5);
      expect(log2.currentSeq()).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("empty /api/summary always returns serverSeq=0 so Android can distinguish seq-capable servers", async () => {
    const app = makeApp();
    const empty = await getSummary(app);
    expect(empty.chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 0 });
  });

  test("R5 #1: 5 muted bots -> unmute -> -60m clock rollback -> restart -> +30m -> +70m catch-up stays 0 unread permanently", async () => {
    const dir = makeTempDir();
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: join(dir, "notify-settings.json"),
      };
      const bots = ["Muted1", "Muted2", "Muted3", "Muted4", "Muted5"];
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: bots });

      for (let i = 0; i < bots.length; i++) {
        clock += 1_000;
        await createReply(app1, app1.token, {
          agent: bots[i]!,
          channelId: `ch-r5-1-${i}`,
          session: `muted-session-${i}`,
          reqId: `req-r5-1-${i}`,
          repId: `rep-r5-1-${i}`,
          text: `muted${i + 1}`,
        });
      }
      expect((await getSummary(app1)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 5 });

      // Unmute all 5 bots at +1h clock.
      clock += 1_000;
      app1.notifySettings.update({ mutedAgents: [] });
      expect((await getSummary(app1)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 5 });

      // Roll server clock back 60 minutes and restart.
      clock -= 3_600_000;
      const app2 = makeApp(common);
      expect((await getSummary(app2)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 5 });

      // +30 minutes: still 0.
      clock += 1_800_000;
      expect((await getSummary(app2)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 5 });

      // +70 minutes (past all original reply timestamps!): MUST STILL be 0 permanently.
      clock += 2_400_000;
      expect((await getSummary(app2)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 5 });
    } finally {
      Date.now = realNow;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R5 #2: unmute -> -60m clock rollback -> restart -> new replies in the SAME channel appear immediately with strict seq", async () => {
    const dir = makeTempDir();
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: join(dir, "notify-settings.json"),
      };
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: ["ClockBot"] });

      // Reply arrives in sharedChannel while muted at +1h clock.
      clock += 1_000;
      const sharedChannel = await createReply(app1, app1.token, {
        agent: "ClockBot",
        channelId: "ch-r5-2-same",
        session: "同一チャット",
        reqId: "req-r5-2-muted",
        repId: "rep-r5-2-muted",
        text: "ミュート中の返信",
      });

      // Unmute, roll clock back 60m, restart.
      clock += 1_000;
      app1.notifySettings.update({ mutedAgents: [] });
      clock -= 3_600_000;
      const app2 = makeApp(common);
      expect((await getSummary(app2)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 1 });

      // 1 minute after rollback, a NEW reply arrives in the SAME channel (max(now, lastAt+1) gives a future `at`!).
      clock += 60_000;
      await createReply(app2, app2.token, {
        agent: "ClockBot",
        channelId: "ch-r5-2-same",
        session: "同一チャット",
        reqId: "req-r5-2-fresh1",
        repId: "rep-r5-2-fresh1",
        text: "戻し後の同一チャット新着1",
        channelKey: sharedChannel,
      });

      // Immediately visible as 1 unread (NOT 0, NOT 2) with seq=2.
      const after1 = await getSummary(app2);
      expect(after1.chat?.totalUnread).toBe(1);
      expect(after1.chat?.serverSeq).toBe(2);
      expect(after1.chat?.channels).toHaveLength(1);
      expect(after1.chat?.latest).toMatchObject({
        agent: "ClockBot",
        channelKey: sharedChannel,
        text: "戻し後の同一チャット新着1",
        seq: 2,
      });
      expect(JSON.stringify(after1.chat)).not.toContain("ミュート中の返信");

      // 2nd new reply in the SAME channel while clock is still rolled back -> totalUnread=2, seq=3.
      clock += 1_000;
      await createReply(app2, app2.token, {
        agent: "ClockBot",
        channelId: "ch-r5-2-same",
        session: "同一チャット",
        reqId: "req-r5-2-fresh2",
        repId: "rep-r5-2-fresh2",
        text: "戻し後の同一チャット新着2",
        channelKey: sharedChannel,
      });
      const after2 = await getSummary(app2);
      expect(after2.chat?.totalUnread).toBe(2);
      expect(after2.chat?.serverSeq).toBe(3);
      expect(after2.chat?.latest?.seq).toBe(3);
      expect(after2.chat?.latest?.text).toBe("戻し後の同一チャット新着2");

      // Clock catches up +70m: muted reply still excluded (stays 2, never jumps to 3).
      clock += 4_200_000;
      const afterCatchup = await getSummary(app2);
      expect(afterCatchup.chat?.totalUnread).toBe(2);
      expect(afterCatchup.chat?.latest?.seq).toBe(3);
    } finally {
      Date.now = realNow;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("v0.6.1 legacy seq=0 reply while muted stays suppressed after unmute (unmutedSeq=0) while seq=1 alerts", async () => {
    const dir = makeTempDir();
    try {
      const historyPath = join(dir, "history.json");
      const msgPath = `${historyPath}.messages`;
      const chKey = "c".repeat(32);
      // Seed v0.6.1 ledger with an unread agent reply lacking `seq` (treated as seq=0).
      writeFileSync(
        msgPath,
        JSON.stringify({
          v: 1,
          rows: [
            { id: "req-v61-01", agent: "LegacyBot", channel: chKey, title: "旧チャット", source: "inbox", role: "owner", status: "received", text: "hi", at: 1_000 },
            { id: "rep-v61-01", agent: "LegacyBot", channel: chKey, title: "旧チャット", source: "inbox", role: "agent", replyTo: "req-v61-01", status: "received", text: "旧返信", at: 2_000 },
          ],
        }) + "\n",
      );
      const notifyPath = join(dir, "notify-settings.json");
      writeFileSync(notifyPath, JSON.stringify({ v: 1, showPreview: true, batchThreshold: 1, batchMaxWaitMin: 30, mutedAgents: ["LegacyBot"], updatedAt: 1_500 }) + "\n");

      const app = makeApp({
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      });

      // Unmute while currentSeq === 0 -> unmutedSeq["legacybot"] = 0 suppresses legacy seq=0 reply.
      app.notifySettings.update({ mutedAgents: [] });
      expect(app.notifySettings.unmutedSeqFor("LegacyBot")).toBe(0);
      expect((await getSummary(app)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 0 });

      // Reload from disk: unmutedSeq=0 must survive sanitizeUnmutedSeq (0 must not be dropped!).
      const reloaded = new NotifySettingsStore({ path: notifyPath });
      expect(reloaded.unmutedSeqFor("LegacyBot")).toBe(0);
      expect(reloaded.isSuppressedByUnmute("LegacyBot", 0)).toBe(true);
      expect(reloaded.isSuppressedByUnmute("LegacyBot", 1)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("P3-2: re-muting removes unmutedSeq entry and 200x60-char bot names stay under 32 KiB without 413", () => {
    const dir = makeTempDir();
    try {
      const path = join(dir, "notify-settings.json");
      let seq = 10;
      const store = new NotifySettingsStore({ path, currentChatSeq: () => seq });

      // Single bot mute -> unmute -> re-mute removes unmutedSeq key from disk.
      store.update({ mutedAgents: ["CleanupBot"] });
      store.update({ mutedAgents: [] });
      expect(store.unmutedSeqFor("CleanupBot")).toBe(10);
      expect((JSON.parse(readFileSync(path, "utf8")) as { unmutedSeq?: Record<string, number> }).unmutedSeq?.cleanupbot).toBe(10);
      store.update({ mutedAgents: ["CleanupBot"] });
      expect(store.unmutedSeqFor("CleanupBot")).toBeUndefined();
      expect((JSON.parse(readFileSync(path, "utf8")) as { unmutedSeq?: Record<string, number> }).unmutedSeq).toBeUndefined();

      // 200 bots with 60-char names: mute -> unmute -> re-mute -> unmute never hits 413 (> 32 KiB).
      const longBots = Array.from({ length: 200 }, (_, i) => `Bot${String(i).padStart(3, "0")}_${"x".repeat(53)}`);
      expect(longBots[0]!.length).toBe(60);
      store.update({ mutedAgents: longBots });
      seq = 500;
      store.update({ mutedAgents: [] });
      const rawUnmuted = readFileSync(path, "utf8");
      expect(Buffer.byteLength(rawUnmuted, "utf8")).toBeLessThan(NOTIFY_SETTINGS_MAX_BYTES);
      expect(sanitizeNotifySettings(JSON.parse(rawUnmuted)).ok).toBe(true);

      // Re-muting all 200 clears unmutedSeq completely and stays well below 32 KiB.
      store.update({ mutedAgents: longBots });
      const rawRemuted = readFileSync(path, "utf8");
      expect(Buffer.byteLength(rawRemuted, "utf8")).toBeLessThan(NOTIFY_SETTINGS_MAX_BYTES);
      expect((JSON.parse(rawRemuted) as { unmutedSeq?: Record<string, number> }).unmutedSeq).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with 35 future unread channels after clock rollback, /api/summary orders strictly by seq desc and reports overflowLatestSeq", async () => {
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const app = makeApp();
      app.notifySettings.update({ showPreview: true });

      // Create 35 unread channels while clock is +1h ahead (seq 1..35).
      for (let i = 0; i < 35; i++) {
        clock += 100;
        await createReply(app, app.token, {
          agent: `FutureBot${i}`,
          channelId: `ch-fut-${i}`,
          session: `future-${i}`,
          reqId: `req-fut-${String(i).padStart(3, "0")}`,
          repId: `rep-fut-${String(i).padStart(3, "0")}`,
          text: `future-${i}`,
        });
      }
      const beforeRollback = await getSummary(app);
      expect(beforeRollback.chat?.totalChannels).toBe(35);
      expect(beforeRollback.chat?.channels).toHaveLength(32);
      expect(beforeRollback.chat?.complete).toBe(false);
      expect(beforeRollback.chat?.serverSeq).toBe(35);
      expect(beforeRollback.chat?.overflowLatestSeq).toBe(3);

      // Roll clock back 1 hour and send 10 new replies (seq 36..45).
      clock -= 3_600_000;
      const freshKeys: string[] = [];
      for (let i = 0; i < 10; i++) {
        clock += 100;
        freshKeys.push(
          await createReply(app, app.token, {
            agent: `FreshBot${i}`,
            channelId: `ch-fresh-${i}`,
            session: `fresh-${i}`,
            reqId: `req-fresh-${String(i).padStart(3, "0")}`,
            repId: `rep-fresh-${String(i).padStart(3, "0")}`,
            text: `fresh-${i}`,
          }),
        );
      }

      const after10 = await getSummary(app);
      expect(after10.chat?.totalChannels).toBe(45);
      expect(after10.chat?.channels).toHaveLength(32);
      expect(after10.chat?.complete).toBe(false);
      expect(after10.chat?.serverSeq).toBe(45);
      expect(after10.chat?.overflowLatestSeq).toBe(13);
      // All 10 post-rollback replies lead channels (seq 45..36) ahead of future-dated ones (seq 35..14).
      expect(after10.chat?.channels?.slice(0, 10).map((c) => c.channelKey)).toEqual(freshKeys.slice().reverse());
      expect(after10.chat?.channels?.slice(0, 10).map((c) => c.seq)).toEqual([45, 44, 43, 42, 41, 40, 39, 38, 37, 36]);
      expect(after10.chat?.latest?.channelKey).toBe(freshKeys[9]);

      // Send 25 more post-rollback replies (seq 46..70): top 32 are seq 70..39, overflowLatestSeq is 38.
      for (let i = 10; i < 35; i++) {
        clock += 100;
        freshKeys.push(
          await createReply(app, app.token, {
            agent: `FreshBot${i}`,
            channelId: `ch-fresh-${i}`,
            session: `fresh-${i}`,
            reqId: `req-fresh-${String(i).padStart(3, "0")}`,
            repId: `rep-fresh-${String(i).padStart(3, "0")}`,
            text: `fresh-${i}`,
          }),
        );
      }
      clock += 10;
      const after35 = await getSummary(app);
      expect(after35.chat?.channels).toHaveLength(32);
      expect(after35.chat?.complete).toBe(false);
      expect(after35.chat?.serverSeq).toBe(70);
      expect(after35.chat?.overflowLatestSeq).toBe(38);
      for (const ch of after35.chat?.channels ?? []) {
        expect(ch.agent.startsWith("FreshBot")).toBe(true);
      }
    } finally {
      Date.now = realNow;
    }
  });

  test("R5 #4 & #5 real createApp: 45-channel rollback+catchup+read keeps serverSeq=45 and 2-channel rollback+same-chat reply leads with seq=3", async () => {
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      // R5 #4: 45 unread channels (seq 1..45) -> -59m -> +70m -> mark top 15 read -> remaining 30 have seq 30..1 <= 45.
      const app4 = makeApp();
      app4.notifySettings.update({ showPreview: true });
      const keys: string[] = [];
      for (let i = 1; i <= 45; i++) {
        clock += 1_000;
        keys.push(
          await createReply(app4, app4.token, {
            agent: `Bot${i}`,
            channelId: `ch-r5-4-${i}`,
            session: `s-${i}`,
            reqId: `req-r5-4-${String(i).padStart(3, "0")}`,
            repId: `rep-r5-4-${String(i).padStart(3, "0")}`,
            text: `msg-${i}`,
          }),
        );
      }
      const base45 = await getSummary(app4);
      expect(base45.chat?.serverSeq).toBe(45);
      expect(base45.chat?.overflowLatestSeq).toBe(13);

      clock -= 59 * 60_000;
      expect((await getSummary(app4)).chat?.serverSeq).toBe(45);
      clock += 70 * 60_000;
      // Mark top 15 (seq 45..31) read via /api/agent/read.
      const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": app4.token, "content-type": "application/json" };
      for (let i = 45; i >= 31; i--) {
        const res = await app4.fetch(
          new Request(`${ORIGIN}/api/agent/read`, {
            method: "POST",
            headers: browserHeaders,
            body: JSON.stringify({ channelKey: keys[i - 1]! }),
          }),
        );
        expect(res.status).toBe(200);
      }
      const afterRead = await getSummary(app4);
      expect(afterRead.chat?.serverSeq).toBe(45);
      expect(afterRead.chat?.complete).toBe(true);
      expect(afterRead.chat?.channels).toHaveLength(30);
      expect(afterRead.chat?.channels?.every((c) => (c.seq ?? 0) <= 45)).toBe(true);

      // R5 #5: 2 unread channels (ch1 at T-5m seq=1, ch2 at T-1s seq=2) -> -29m -> new reply in ch1 -> at=(T-5m)+1 < ch2.at, seq=3 leads!
      const app5 = makeApp();
      app5.notifySettings.update({ showPreview: true });
      const t = realNow() + 3_600_000;
      clock = t - 300_000;
      const ch1 = await createReply(app5, app5.token, {
        agent: "Bot1",
        channelId: "ch-r5-5-1",
        session: "s1",
        reqId: "req-r5-5-1a",
        repId: "rep-r5-5-1a",
        text: "old-1",
      });
      clock = t - 1_000;
      const ch2 = await createReply(app5, app5.token, {
        agent: "Bot2",
        channelId: "ch-r5-5-2",
        session: "s2",
        reqId: "req-r5-5-2a",
        repId: "rep-r5-5-2a",
        text: "old-2",
      });
      const base2 = await getSummary(app5);
      expect(base2.chat?.serverSeq).toBe(2);
      expect(base2.chat?.channels?.map((c) => c.channelKey)).toEqual([ch2, ch1]);

      // Roll back 29m and send new reply to existing unread ch1.
      clock = t - 29 * 60_000;
      await createReply(app5, app5.token, {
        agent: "Bot1",
        channelId: "ch-r5-5-1",
        session: "s1",
        reqId: "req-r5-5-1b",
        repId: "rep-r5-5-1b",
        text: "new-1-after-rollback",
        channelKey: ch1,
      });
      const afterNew = await getSummary(app5);
      expect(afterNew.chat?.serverSeq).toBe(3);
      expect(afterNew.chat?.channels?.map((c) => c.channelKey)).toEqual([ch1, ch2]);
      expect(afterNew.chat?.channels?.[0]?.seq).toBe(3);
      expect(afterNew.chat?.channels?.[0]?.at).toBeLessThan(afterNew.chat!.channels![1]!.at);
      expect(afterNew.chat?.channels?.[0]?.text).toBe("new-1-after-rollback");
    } finally {
      Date.now = realNow;
    }
  });

  test("P3-6: toggling showPreview=false while /api/summary awaits async unread sync masks the response", async () => {
    const app = makeApp();
    app.notifySettings.update({ showPreview: true });
    await createReply(app, app.token, {
      agent: "Forge",
      channelId: "ch-race-1",
      session: "RACE_SECRET_LABEL",
      reqId: "req-race-01",
      repId: "rep-race-01",
      text: "RACE_SECRET_TEXT",
    });

    // Simulate showPreview turning off while chatUnread.getUnread() is awaiting Orca sync
    const origGetUnread = app.chatUnread.getUnread.bind(app.chatUnread);
    app.chatUnread.getUnread = async () => {
      const res = await origGetUnread();
      app.notifySettings.update({ showPreview: false });
      return res;
    };

    const summary = await getSummary(app);
    expect(summary.chat?.latest?.channelLabel).toBeUndefined();
    expect(summary.chat?.latest?.text).toBeUndefined();
    expect(JSON.stringify(summary)).not.toContain("RACE_SECRET_");
  });

  test("R6 P2-1 Inbox real createApp: read after 5m -> -60m clock rollback -> reply 2 (seq=2) stays unread 1 across +70m and clears on re-read", async () => {
    const dir = makeTempDir();
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const app = makeApp({
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: join(dir, "notify-settings.json"),
      });
      app.notifySettings.update({ showPreview: true });
      const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": app.token, "content-type": "application/json" };

      // Reply 1 (seq=1) at T
      const ch = await createReply(app, app.token, {
        agent: "InboxBot",
        channelId: "ch-p2-1-inbox",
        session: "確認スレ",
        reqId: "req-p2-1-a",
        repId: "rep-p2-1-a",
        text: "返信1",
      });
      expect((await getSummary(app)).chat?.totalUnread).toBe(1);

      // Read 5 minutes later -> readAt = T + 5m, readSeq = 1
      clock += 5 * 60_000;
      const read1 = await app.fetch(
        new Request(`${ORIGIN}/api/agent/read`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ channelKey: ch }),
        }),
      );
      expect(read1.status).toBe(200);
      expect((await getSummary(app)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 1 });

      // Server clock rolls back 60 minutes -> reply 2 arrives in the SAME channel (seq=2, at < readAt)
      clock -= 60 * 60_000;
      await createReply(app, app.token, {
        agent: "InboxBot",
        channelId: "ch-p2-1-inbox",
        session: "確認スレ",
        reqId: "req-p2-1-b",
        repId: "rep-p2-1-b",
        text: "戻し後の返信2",
        channelKey: ch,
      });

      const afterRollback = await getSummary(app);
      expect(afterRollback.chat?.totalUnread).toBe(1);
      expect(afterRollback.chat?.serverSeq).toBe(2);
      expect(afterRollback.chat?.latest).toMatchObject({
        agent: "InboxBot",
        channelKey: ch,
        seq: 2,
        text: "戻し後の返信2",
      });
      expect(app.chatUnread.summary().totalUnread).toBe(1);

      // +70 minutes later (clock catches up past readAt): still 1 unread with seq=2
      clock += 70 * 60_000;
      const afterCatchup = await getSummary(app);
      expect(afterCatchup.chat?.totalUnread).toBe(1);
      expect(afterCatchup.chat?.latest?.seq).toBe(2);

      // Re-reading clears to 0
      const read2 = await app.fetch(
        new Request(`${ORIGIN}/api/agent/read`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ channelKey: ch }),
        }),
      );
      expect(read2.status).toBe(200);
      expect((await getSummary(app)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 2 });
    } finally {
      Date.now = realNow;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R6 P2-1 Orca real OrcaChats.sync + ChatUnreadService: read -> -60m clock rollback -> send & reply (seq=2) is unread 1", async () => {
    const dir = makeTempDir();
    try {
      let clock = 1_760_000_000_000;
      const ch = "d".repeat(32);
      const log = new ChatLog(join(dir, "history.json.messages"));
      const readStore = new ChatReadStore(join(dir, "chat-read-state.json"));
      const noopRun = async () => ({ ok: true, code: 0, stdout: "", stderr: "" });
      const orca = new OrcaChats(new OrcaAdapter(noopRun, () => null), noopRun, null, { now: () => clock });
      const service = new ChatUnreadService({ log, readStore, orca, now: () => clock });
      const route = {
        channel: { key: ch, title: "Home", home: true, source: "orca" as const, state: "open" as const },
        chatId: "chat-home",
        botId: "bot-orca",
      };

      // Turn 1: send & sync reply 1 (seq=1)
      log.save({
        id: "req-orca-r6-1", agent: "OrcaBot", channel: ch, title: "Home", source: "orca",
        role: "owner", transport: "agent", status: "accepted", text: "first prompt", at: clock,
      });
      clock += 1_000;
      await orca.sync("OrcaBot", route, log, {
        journal: {
          state: "done",
          entries: [
            { kind: "message", role: "user", text: "first prompt" },
            { kind: "message", role: "assistant", text: "first reply" },
          ],
        },
      });
      expect(service.summary().totalUnread).toBe(1);
      expect(log.currentSeq()).toBe(1);

      // Mark read at clock + 5m
      clock += 5 * 60_000;
      service.markRead({ channelKey: ch });
      expect(service.summary().totalUnread).toBe(0);

      // Roll clock back 60m -> send & sync reply 2 (seq=2, at ~60m earlier than readAt!)
      clock -= 60 * 60_000;
      log.save({
        id: "req-orca-r6-2", agent: "OrcaBot", channel: ch, title: "Home", source: "orca",
        role: "owner", transport: "agent", status: "accepted", text: "second prompt", at: clock,
      });
      clock += 1_000;
      await orca.sync("OrcaBot", route, log, {
        journal: {
          state: "done",
          entries: [
            { kind: "message", role: "user", text: "first prompt" },
            { kind: "message", role: "assistant", text: "first reply" },
            { kind: "message", role: "user", text: "second prompt" },
            { kind: "message", role: "assistant", text: "second reply" },
          ],
        },
      });
      const reply2 = log.forChannel(ch).find((r) => r.role === "agent" && r.text === "second reply");
      expect(reply2?.seq).toBe(2);
      expect(reply2!.at).toBeLessThan(readStore.get(ch));
      expect(service.summary().totalUnread).toBe(1);

      // Re-reading while clock is still rolled back clears unread to 0
      service.markRead({ channelKey: ch });
      expect(service.summary().totalUnread).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R6 P2-1 explicit past readAt covers only older replies and preserves concurrently arrived newer reply as unread", () => {
    const ch = "e".repeat(32);
    const log = new ChatLog(null);
    const readStore = new ChatReadStore(null);
    const service = new ChatUnreadService({ log, readStore, orca: null, now: () => 5_000 });
    log.save(
      { id: "req-past-1", agent: "BotA", channel: ch, title: "T", source: "inbox", role: "owner", status: "received", text: "q1", at: 1_000 },
      { id: "rep-past-1", agent: "BotA", channel: ch, title: "T", source: "inbox", role: "agent", status: "received", text: "a1", at: 1_500 },
      { id: "rep-past-2", agent: "BotA", channel: ch, title: "T", source: "inbox", role: "agent", status: "received", text: "a2", at: 3_000 },
    );
    expect(service.summary().totalUnread).toBe(2);

    // Explicit readAt=1_500 covers rep-past-1 (seq=1) but MUST NOT mark rep-past-2 (seq=2) read.
    const res = service.markRead({ channelKey: ch, readAt: 1_500 });
    expect(readStore.getSeq(ch)).toBe(1);
    expect(res.unread.totalUnread).toBe(1);
  });

  test("R6 P2-1 ledger deletion shrinks persisted readSeq so 1st new reply (seq=1) is unread immediately", async () => {
    const dir = makeTempDir();
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const historyPath = join(dir, "history.json");
      const msgPath = `${historyPath}.messages`;
      const readPath = join(dir, "chat-read-state.json");
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: readPath,
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: join(dir, "notify-settings.json"),
      };
      const app1 = makeApp(common);
      const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": app1.token, "content-type": "application/json" };

      // Send 30 replies on the same channel so seq reaches 30, then mark read (readSeq=30).
      let ch: string | undefined;
      for (let i = 1; i <= 30; i++) {
        clock += 100;
        ch = await createReply(app1, app1.token, {
          agent: "ResetBot",
          channelId: "ch-p2-1-reset",
          session: "初期化確認",
          reqId: `req-rst-${String(i).padStart(2, "0")}`,
          repId: `rep-rst-${String(i).padStart(2, "0")}`,
          text: `msg-${i}`,
          channelKey: ch,
        });
      }
      const markRes = await app1.fetch(
        new Request(`${ORIGIN}/api/agent/read`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ channelKey: ch }),
        }),
      );
      expect(markRes.status).toBe(200);
      expect(app1.chatUnread.readStore.getSeq(ch!)).toBe(30);

      // Delete ONLY history.json.messages (simulating ledger reset), roll clock back 60m, and restart.
      unlinkSync(msgPath);
      clock -= 60 * 60_000;
      const app2 = makeApp(common);
      expect(app2.chatUnread.readStore.getSeq(ch!)).toBe(0);
      const persistedAfterReset = JSON.parse(readFileSync(readPath, "utf8")) as { readSeq?: Record<string, number> };
      expect(persistedAfterReset.readSeq?.[ch!]).toBe(0);

      // 1st new reply (seq=1) must immediately be unread=1 in both ChatUnreadService and /api/summary!
      await createReply(app2, app2.token, {
        agent: "ResetBot",
        channelId: "ch-p2-1-reset",
        session: "初期化確認",
        reqId: "req-rst-after-1",
        repId: "rep-rst-after-1",
        text: "初期化後1件目",
        channelKey: ch,
      });
      const summary = await getSummary(app2);
      expect(summary.chat?.totalUnread).toBe(1);
      expect(summary.chat?.latest?.seq).toBe(1);
      expect(app2.chatUnread.summary().totalUnread).toBe(1);
    } finally {
      Date.now = realNow;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R6 P2-1 v0.6.1 compatibility: loads legacy file without readSeq and legacy v0.6.1 parser reads new file with readSeq", () => {
    const dir = makeTempDir();
    try {
      const chA = "a".repeat(32);
      const chB = "b".repeat(32);
      const path = join(dir, "chat-read-state.json");

      // 1) Legacy v0.6.1 file (no readSeq) loads cleanly and falls back to timestamp comparison.
      writeFileSync(path, JSON.stringify({ v: 1, readAt: { [chA]: 5_000 } }) + "\n", { mode: 0o600 });
      const legacyLoaded = new ChatReadStore(path);
      expect(legacyLoaded.get(chA)).toBe(5_000);
      expect(legacyLoaded.getSeq(chA)).toBeUndefined();
      const legacySummary = computeChatUnread(
        [
          { id: "o1", agent: "Bot", channel: chA, title: "T", role: "owner", at: 1_000, status: "received" },
          { id: "a1", agent: "Bot", channel: chA, title: "T", role: "agent", at: 5_000, status: "received" },
          { id: "a2", agent: "Bot", channel: chA, title: "T", role: "agent", at: 6_000, status: "received" },
        ],
        legacyLoaded.snapshot(),
        legacyLoaded.seqSnapshot(),
      );
      expect(legacySummary.totalUnread).toBe(1);

      // 2) New file containing readSeq is accepted cleanly by the exact v0.6.1 parseReadState parser.
      legacyLoaded.markRead(chB, 9_000, 12);
      const rawNew = readFileSync(path, "utf8");
      expect(Buffer.byteLength(rawNew, "utf8")).toBeLessThan(CHAT_READ_STATE_MAX_BYTES);
      expect((JSON.parse(rawNew) as { readSeq?: Record<string, number> }).readSeq).toEqual({ [chB]: 12 });

      // Exact v0.6.1 parser logic (verifies forward-compatibility if user downgrades to v0.6.1)
      const parseV061ReadState = (raw: string): Record<string, number> | null => {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        const obj = parsed as Record<string, unknown>;
        if (obj.v !== CHAT_READ_STATE_VERSION) return null;
        const map = obj.readAt;
        if (!map || typeof map !== "object" || Array.isArray(map)) return null;
        const entries = Object.entries(map as Record<string, unknown>);
        if (entries.length > CHAT_READ_STATE_MAX_ENTRIES * 2) return null;
        const clean: Record<string, number> = {};
        for (const [k, v] of entries) {
          if (!isValidChannelKey(k) || typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
          clean[k] = Math.floor(v);
        }
        return clean;
      };
      expect(parseV061ReadState(rawNew)).toEqual({ [chA]: 5_000, [chB]: 9_000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R6 P2-2 ledger deletion after unmuting 30 replies shrinks persisted unmutedSeq so 1st and 30th new replies alert immediately", async () => {
    const dir = makeTempDir();
    try {
      const historyPath = join(dir, "history.json");
      const msgPath = `${historyPath}.messages`;
      const notifyPath = join(dir, "notify-settings.json");
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      };
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: ["MutedResetBot"] });

      // Accumulate 30 replies while muted, then unmute -> unmutedSeq["mutedresetbot"] === 30.
      let ch: string | undefined;
      for (let i = 1; i <= 30; i++) {
        ch = await createReply(app1, app1.token, {
          agent: "MutedResetBot",
          channelId: "ch-p2-2-reset",
          session: "ミュート復旧",
          reqId: `req-mr-${String(i).padStart(2, "0")}`,
          repId: `rep-mr-${String(i).padStart(2, "0")}`,
          text: `muted-${i}`,
          channelKey: ch,
        });
      }
      app1.notifySettings.update({ mutedAgents: [] });
      expect(app1.notifySettings.unmutedSeqFor("MutedResetBot")).toBe(30);
      expect((await getSummary(app1)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 30 });

      // Delete ONLY history.json.messages and restart createApp with the same notify-settings.json.
      unlinkSync(msgPath);
      const app2 = makeApp(common);
      expect(app2.notifySettings.unmutedSeqFor("MutedResetBot")).toBe(0);
      const persisted = JSON.parse(readFileSync(notifyPath, "utf8")) as { unmutedSeq?: Record<string, number> };
      expect(persisted.unmutedSeq?.mutedresetbot).toBe(0);

      // 1st new reply (seq=1) MUST alert immediately (totalUnread=1), and replies up to 30th MUST NEVER vanish!
      let ch2: string | undefined;
      for (let i = 1; i <= 30; i++) {
        ch2 = await createReply(app2, app2.token, {
          agent: "MutedResetBot",
          channelId: "ch-p2-2-after",
          session: "復旧後",
          reqId: `req-mr-new-${String(i).padStart(2, "0")}`,
          repId: `rep-mr-new-${String(i).padStart(2, "0")}`,
          text: `fresh-${i}`,
          channelKey: ch2,
        });
        if (i === 1 || i === 30) {
          const s = await getSummary(app2);
          expect(s.chat?.totalUnread).toBe(i);
          expect(s.chat?.serverSeq).toBe(i);
          expect(s.chat?.latest?.seq).toBe(i);
          expect(s.chat?.latest?.text).toBe(`fresh-${i}`);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R6 P2-2 v0.6.1 round-trip rotation (500 seq-less rows) suppresses legacy seq=0 rows and notifies 1st new reply (seq=1)", async () => {
    const dir = makeTempDir();
    try {
      const historyPath = join(dir, "history.json");
      const msgPath = `${historyPath}.messages`;
      const notifyPath = join(dir, "notify-settings.json");
      const ch = "f".repeat(32);
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      };
      // Persisted unmutedSeq=30 from new version before user temporarily rolled back to v0.6.1.
      writeFileSync(
        notifyPath,
        JSON.stringify({
          v: 1,
          showPreview: true,
          batchThreshold: 1,
          batchMaxWaitMin: 30,
          mutedAgents: [],
          updatedAt: 5_000,
          unmutedSeq: { roundtripbot: 30 },
        }) + "\n",
      );
      // v0.6.1 rotated ledger to 500 seq-less rows (so currentSeq() === 0).
      const legacyRows: ChatRow[] = [
        { id: "req-rt-owner-000", agent: "RoundTripBot", channel: ch, title: "旧スレ", source: "inbox", role: "owner", status: "received", text: "hi", at: 1_000 },
        ...Array.from({ length: 499 }, (_, i) => ({
          id: `rep-rt-old-${String(i).padStart(3, "0")}`,
          agent: "RoundTripBot",
          channel: ch,
          title: "旧スレ",
          source: "inbox" as const,
          role: "agent" as const,
          status: "received" as const,
          text: `old-${i}`,
          at: 2_000 + i,
        })),
      ];
      writeFileSync(msgPath, JSON.stringify({ v: 1, rows: legacyRows }) + "\n");

      const app = makeApp(common);
      expect(app.notifySettings.unmutedSeqFor("RoundTripBot")).toBe(0);
      // All 499 legacy seq=0 rows stay suppressed (0 burst!).
      expect((await getSummary(app)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 0 });

      // 1st new reply (seq=1) alerts immediately!
      await createReply(app, app.token, {
        agent: "RoundTripBot",
        channelId: "ch-p2-2-rt",
        session: "新スレ",
        reqId: "req-rt-new-1",
        repId: "rep-rt-new-1",
        text: "新着1件目",
      });
      const afterNew = await getSummary(app);
      expect(afterNew.chat?.totalUnread).toBe(1);
      expect(afterNew.chat?.serverSeq).toBe(1);
      expect(afterNew.chat?.latest?.seq).toBe(1);
      expect(afterNew.chat?.latest?.text).toBe("新着1件目");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R6 P3-2 corrupt ledger omits serverSeq and preserves unmutedSeq & readSeq until backup is restored", async () => {
    const dir = makeTempDir();
    try {
      const historyPath = join(dir, "history.json");
      const msgPath = `${historyPath}.messages`;
      const readPath = join(dir, "chat-read-state.json");
      const notifyPath = join(dir, "notify-settings.json");
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: readPath,
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      };
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: ["MutedCorruptBot"] });
      const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": app1.token, "content-type": "application/json" };

      // 10 muted replies on MutedCorruptBot (seq 1..10), then unmute -> unmutedSeq=10
      let mutedCh: string | undefined;
      for (let i = 1; i <= 10; i++) {
        mutedCh = await createReply(app1, app1.token, {
          agent: "MutedCorruptBot",
          channelId: "ch-p3-2-muted",
          session: "ミュート保護",
          reqId: `req-c-m-${i}`,
          repId: `rep-c-m-${i}`,
          text: `muted-${i}`,
          channelKey: mutedCh,
        });
      }
      app1.notifySettings.update({ mutedAgents: [] });
      expect(app1.notifySettings.unmutedSeqFor("MutedCorruptBot")).toBe(10);

      // 10 normal replies on ReadCorruptBot (seq 11..20), then mark read -> readSeq=20
      let readCh: string | undefined;
      for (let i = 1; i <= 10; i++) {
        readCh = await createReply(app1, app1.token, {
          agent: "ReadCorruptBot",
          channelId: "ch-p3-2-read",
          session: "既読保護",
          reqId: `req-c-r-${i}`,
          repId: `rep-c-r-${i}`,
          text: `read-${i}`,
          channelKey: readCh,
        });
      }
      const markRes = await app1.fetch(
        new Request(`${ORIGIN}/api/agent/read`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ channelKey: readCh }),
        }),
      );
      expect(markRes.status).toBe(200);
      expect((await getSummary(app1)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 20 });

      // Back up valid ledger, then corrupt history.json.messages and restart.
      const backup = readFileSync(msgPath, "utf8");
      writeFileSync(msgPath, "{not-valid-json");

      const corruptApp = makeApp(common);
      const whileCorrupt = await getSummary(corruptApp);
      // P3-2: serverSeq MUST be omitted while ledger is corrupt so Android keeps its baselineSeq intact.
      expect(whileCorrupt.chat).toEqual({ totalUnread: 0, latest: null });
      expect("serverSeq" in (whileCorrupt.chat ?? {})).toBe(false);
      // P3-2: unmutedSeq and readSeq MUST NOT be shrunk/destroyed while ledger is corrupt.
      expect(corruptApp.notifySettings.unmutedSeqFor("MutedCorruptBot")).toBe(10);
      expect(corruptApp.chatUnread.readStore.getSeq(readCh!)).toBe(20);
      expect((JSON.parse(readFileSync(notifyPath, "utf8")) as { unmutedSeq?: Record<string, number> }).unmutedSeq?.mutedcorruptbot).toBe(10);
      expect((JSON.parse(readFileSync(readPath, "utf8")) as { readSeq?: Record<string, number> }).readSeq?.[readCh!]).toBe(20);

      // Restore valid backup and restart: 0 burst of existing read/muted replies, and seq=21 alerts immediately!
      writeFileSync(msgPath, backup);
      const restoredApp = makeApp(common);
      expect((await getSummary(restoredApp)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 20 });

      await createReply(restoredApp, restoredApp.token, {
        agent: "ReadCorruptBot",
        channelId: "ch-p3-2-read",
        session: "既読保護",
        reqId: "req-c-after",
        repId: "rep-c-after",
        text: "復旧後新着",
        channelKey: readCh,
      });
      const afterRestoreNew = await getSummary(restoredApp);
      expect(afterRestoreNew.chat?.totalUnread).toBe(1);
      expect(afterRestoreNew.chat?.serverSeq).toBe(21);
      expect(afterRestoreNew.chat?.latest?.seq).toBe(21);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R7 P2-1 SWIPEDECK_LIVE=0 startup (messageLogPath=null) preserves unmutedSeq and does not release muted replies on next live startup", async () => {
    const dir = makeTempDir();
    try {
      const notifyPath = join(dir, "notify-settings.json");
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      };
      const mutedBots = ["MutedB1", "MutedB2", "MutedB3"];
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: mutedBots });

      // 3 replies across muted bots (seq 1..3) + 1 unread reply on OtherBot (seq 4)
      for (let i = 0; i < mutedBots.length; i++) {
        await createReply(app1, app1.token, {
          agent: mutedBots[i]!,
          channelId: `ch-r7-m-${i}`,
          session: `muted-${i}`,
          reqId: `req-r7-m-${i}`,
          repId: `rep-r7-m-${i}`,
          text: `muted-msg-${i + 1}`,
        });
      }
      const otherCh = await createReply(app1, app1.token, {
        agent: "OtherBot",
        channelId: "ch-r7-other",
        session: "other-session",
        reqId: "req-r7-other",
        repId: "rep-r7-other",
        text: "other-unread",
      });

      // Unmute all 3 muted bots -> unmutedSeq === 4 for each, only OtherBot (1 unread) appears in /api/summary
      app1.notifySettings.update({ mutedAgents: [] });
      for (const bot of mutedBots) {
        expect(app1.notifySettings.unmutedSeqFor(bot)).toBe(4);
      }
      const beforeLiveOff = await getSummary(app1);
      expect(beforeLiveOff.chat?.totalUnread).toBe(1);
      expect(beforeLiveOff.chat?.channels?.map((c) => c.channelKey)).toEqual([otherCh]);

      // Boot once with liveEnabled: false (SWIPEDECK_LIVE=0 -> messageLogPath === null) using the same dataDir
      const liveOffApp = makeApp({ ...common, liveEnabled: false });
      for (const bot of mutedBots) {
        expect(liveOffApp.notifySettings.unmutedSeqFor(bot)).toBe(4);
      }
      const persistedAfterLiveOff = JSON.parse(readFileSync(notifyPath, "utf8")) as { unmutedSeq?: Record<string, number> };
      expect(persistedAfterLiveOff.unmutedSeq).toEqual({ mutedb1: 4, mutedb2: 4, mutedb3: 4 });

      // Return to normal liveEnabled: true startup -> /api/summary MUST still contain ONLY OtherBot's 1 unread reply
      const app2 = makeApp(common);
      const afterLiveBackOn = await getSummary(app2);
      expect(afterLiveBackOn.chat?.totalUnread).toBe(1);
      expect(afterLiveBackOn.chat?.serverSeq).toBe(4);
      expect(afterLiveBackOn.chat?.channels).toHaveLength(1);
      expect(afterLiveBackOn.chat?.latest).toMatchObject({
        agent: "OtherBot",
        channelKey: otherCh,
        seq: 4,
        text: "other-unread",
      });
      expect(JSON.stringify(afterLiveBackOn.chat)).not.toContain("muted-msg-");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("R7 P3-4 /api/agent/thread (markChannelViewed) persists readSeq so reply 2 after -60m clock rollback is unread 1", async () => {
    const dir = makeTempDir();
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const app = makeApp({
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: join(dir, "history.json"),
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: join(dir, "notify-settings.json"),
      });
      app.notifySettings.update({ showPreview: true });
      const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": app.token, "content-type": "application/json" };

      // Reply 1 (seq=1) at T
      const ch = await createReply(app, app.token, {
        agent: "ThreadBot",
        channelId: "ch-r7-thread",
        session: "スレッド既読",
        reqId: "req-r7-th-1",
        repId: "rep-r7-th-1",
        text: "返信1",
      });
      expect((await getSummary(app)).chat?.totalUnread).toBe(1);

      // 5 minutes later, mark read via POST /api/agent/thread (markChannelViewed, NOT /api/agent/read)
      clock += 5 * 60_000;
      const viewRes = await app.fetch(
        new Request(`${ORIGIN}/api/agent/thread`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({ agent: "ThreadBot", channel: ch }),
        }),
      );
      expect(viewRes.status).toBe(200);
      expect(app.chatUnread.readStore.getSeq(ch)).toBe(1);
      expect((await getSummary(app)).chat).toEqual({ totalUnread: 0, latest: null, serverSeq: 1 });

      // Roll server clock back 60 minutes -> Reply 2 (seq=2) arrives in the same channel
      clock -= 60 * 60_000;
      await createReply(app, app.token, {
        agent: "ThreadBot",
        channelId: "ch-r7-thread",
        session: "スレッド既読",
        reqId: "req-r7-th-2",
        repId: "rep-r7-th-2",
        text: "thread既読後の返信2",
        channelKey: ch,
      });

      const afterRollback = await getSummary(app);
      expect(afterRollback.chat?.totalUnread).toBe(1);
      expect(afterRollback.chat?.serverSeq).toBe(2);
      expect(afterRollback.chat?.latest).toMatchObject({
        agent: "ThreadBot",
        channelKey: ch,
        seq: 2,
        text: "thread既読後の返信2",
      });
    } finally {
      Date.now = realNow;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unmuting a bot while the chat ledger is corrupt preserves suppression after ledger recovery", async () => {
    const dir = makeTempDir();
    try {
      const historyPath = join(dir, "history.json");
      const msgPath = `${historyPath}.messages`;
      const notifyPath = join(dir, "notify-settings.json");
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      };
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: ["MutedBotA"] });

      // Accumulate 4 unread chats on MutedBotA (seq 1..4) and 1 unread chat on ActiveBotB (seq 5).
      let lastBotACh = "";
      for (let i = 1; i <= 4; i++) {
        lastBotACh = await createReply(app1, app1.token, {
          agent: "MutedBotA",
          channelId: `ch-corrupt-unmute-a-${i}`,
          session: `muted-chat-${i}`,
          reqId: `req-cu-a-${i}`,
          repId: `rep-cu-a-${i}`,
          text: `muted-reply-${i}`,
        });
      }
      const botBCh = await createReply(app1, app1.token, {
        agent: "ActiveBotB",
        channelId: "ch-corrupt-unmute-b-1",
        session: "active-chat-b",
        reqId: "req-cu-b-1",
        repId: "rep-cu-b-1",
        text: "active-bot-b-reply",
      });
      expect((await getSummary(app1)).chat?.totalUnread).toBe(1);
      expect((await getSummary(app1)).chat?.channels?.map((c) => c.channelKey)).toEqual([botBCh]);

      // Back up the valid ledger, corrupt it on disk, and restart.
      const backup = readFileSync(msgPath, "utf8");
      writeFileSync(msgPath, "{corrupt-ledger-json");

      const corruptApp = makeApp(common);
      const browserHeaders = {
        host: HOST,
        origin: ORIGIN,
        "x-swipedeck-token": corruptApp.token,
        "content-type": "application/json",
      };

      // Writes to the corrupt ledger fail cleanly with 503 chat_storage.
      const blockedMsg = await corruptApp.fetch(
        new Request(`${ORIGIN}/api/agent/message`, {
          method: "POST",
          headers: browserHeaders,
          body: JSON.stringify({
            agent: "MutedBotA",
            channel: lastBotACh,
            text: "write while corrupt",
            requestId: "req-cu-blocked-1",
            confirmSend: true,
          }),
        }),
      );
      expect(blockedMsg.status).toBe(503);

      // Unmute MutedBotA via HTTP API while ledger is corrupt -> saves Number.MAX_SAFE_INTEGER.
      const unmuteRes = await corruptApp.fetch(
        new Request(`${ORIGIN}/api/notify/settings`, {
          method: "PUT",
          headers: browserHeaders,
          body: JSON.stringify({ mutedAgents: [] }),
        }),
      );
      expect(unmuteRes.status).toBe(200);
      expect(corruptApp.notifySettings.unmutedSeqFor("MutedBotA")).toBe(Number.MAX_SAFE_INTEGER);
      const diskWhileCorrupt = JSON.parse(readFileSync(notifyPath, "utf8")) as Record<string, unknown>;
      expect((diskWhileCorrupt.unmutedSeq as Record<string, number>)?.mutedbota).toBe(Number.MAX_SAFE_INTEGER);
      expect(sanitizeNotifySettings(diskWhileCorrupt).ok).toBe(true);

      // Re-muting while corrupt removes the watermark; unmuting again restores Number.MAX_SAFE_INTEGER.
      const remuteRes = await corruptApp.fetch(
        new Request(`${ORIGIN}/api/notify/settings`, {
          method: "PUT",
          headers: browserHeaders,
          body: JSON.stringify({ mutedAgents: ["MutedBotA"] }),
        }),
      );
      expect(remuteRes.status).toBe(200);
      expect(corruptApp.notifySettings.unmutedSeqFor("MutedBotA")).toBeUndefined();

      const unmuteAgainRes = await corruptApp.fetch(
        new Request(`${ORIGIN}/api/notify/settings`, {
          method: "PUT",
          headers: browserHeaders,
          body: JSON.stringify({ mutedAgents: [] }),
        }),
      );
      expect(unmuteAgainRes.status).toBe(200);
      expect(corruptApp.notifySettings.unmutedSeqFor("MutedBotA")).toBe(Number.MAX_SAFE_INTEGER);

      // Restore healthy ledger and restart -> startup reconciliation shrinks unmutedSeq to currentSeq (5).
      writeFileSync(msgPath, backup);
      const recoveredApp = makeApp(common);
      expect(recoveredApp.notifySettings.unmutedSeqFor("MutedBotA")).toBe(5);
      const diskAfterRecovery = JSON.parse(readFileSync(notifyPath, "utf8")) as { unmutedSeq?: Record<string, number> };
      expect(diskAfterRecovery.unmutedSeq?.mutedbota).toBe(5);

      // None of MutedBotA's 4 accumulated muted chats leak into /api/summary; ActiveBotB stays unread.
      const summaryAfterRecovery = await getSummary(recoveredApp);
      expect(summaryAfterRecovery.chat?.totalUnread).toBe(1);
      expect(summaryAfterRecovery.chat?.serverSeq).toBe(5);
      expect(summaryAfterRecovery.chat?.channels?.map((c) => c.channelKey)).toEqual([botBCh]);
      expect(JSON.stringify(summaryAfterRecovery.chat)).not.toContain("muted-reply-");

      // A single new reply to MutedBotA after recovery (seq=6) becomes the only new notification target for MutedBotA.
      await createReply(recoveredApp, recoveredApp.token, {
        agent: "MutedBotA",
        channelId: "ch-corrupt-unmute-a-4",
        session: "muted-chat-4",
        reqId: "req-cu-a-after",
        repId: "rep-cu-a-after",
        text: "fresh-reply-after-recovery",
        channelKey: lastBotACh,
      });
      const summaryAfterNew = await getSummary(recoveredApp);
      expect(summaryAfterNew.chat?.totalUnread).toBe(2);
      expect(summaryAfterNew.chat?.serverSeq).toBe(6);
      expect(summaryAfterNew.chat?.channels?.map((c) => c.channelKey)).toEqual([lastBotACh, botBCh]);
      expect(summaryAfterNew.chat?.latest).toMatchObject({
        agent: "MutedBotA",
        channelKey: lastBotACh,
        text: "fresh-reply-after-recovery",
        seq: 6,
      });
      expect(JSON.stringify(summaryAfterNew.chat)).not.toContain("muted-reply-");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unmuting a bot while live mode is disabled preserves suppression once live mode resumes", async () => {
    const dir = makeTempDir();
    try {
      const historyPath = join(dir, "history.json");
      const notifyPath = join(dir, "notify-settings.json");
      const common = {
        inboxStorePath: join(dir, "inbox.json"),
        historyStorePath: historyPath,
        chatReadStatePath: join(dir, "chat-read-state.json"),
        inboxChannelsPath: join(dir, "inbox-channels.json"),
        notifySettingsPath: notifyPath,
      };
      const app1 = makeApp(common);
      app1.notifySettings.update({ showPreview: true, mutedAgents: ["MutedBotA"] });

      let lastBotACh = "";
      for (let i = 1; i <= 4; i++) {
        lastBotACh = await createReply(app1, app1.token, {
          agent: "MutedBotA",
          channelId: `ch-liveoff-unmute-a-${i}`,
          session: `muted-lo-${i}`,
          reqId: `req-lo-a-${i}`,
          repId: `rep-lo-a-${i}`,
          text: `muted-liveoff-${i}`,
        });
      }
      const botBCh = await createReply(app1, app1.token, {
        agent: "ActiveBotB",
        channelId: "ch-liveoff-unmute-b-1",
        session: "active-lo-b",
        reqId: "req-lo-b-1",
        repId: "rep-lo-b-1",
        text: "active-liveoff-b",
      });

      // Boot with liveEnabled: false (SWIPEDECK_LIVE=0) and unmute MutedBotA -> persists Number.MAX_SAFE_INTEGER.
      const liveOffApp = makeApp({ ...common, liveEnabled: false });
      liveOffApp.notifySettings.update({ mutedAgents: [] });
      expect(liveOffApp.notifySettings.unmutedSeqFor("MutedBotA")).toBe(Number.MAX_SAFE_INTEGER);
      const diskLiveOff = JSON.parse(readFileSync(notifyPath, "utf8")) as { unmutedSeq?: Record<string, number> };
      expect(diskLiveOff.unmutedSeq?.mutedbota).toBe(Number.MAX_SAFE_INTEGER);

      // Resume live mode -> reconciles to currentSeq (5), suppressing the 4 accumulated chats.
      const resumedApp = makeApp(common);
      expect(resumedApp.notifySettings.unmutedSeqFor("MutedBotA")).toBe(5);
      const summary = await getSummary(resumedApp);
      expect(summary.chat?.totalUnread).toBe(1);
      expect(summary.chat?.channels?.map((c) => c.channelKey)).toEqual([botBCh]);
      expect(JSON.stringify(summary.chat)).not.toContain("muted-liveoff-");

      // A new reply after resuming notifies cleanly.
      await createReply(resumedApp, resumedApp.token, {
        agent: "MutedBotA",
        channelId: "ch-liveoff-unmute-a-4",
        session: "muted-lo-4",
        reqId: "req-lo-a-after",
        repId: "rep-lo-a-after",
        text: "fresh-after-live-resume",
        channelKey: lastBotACh,
      });
      const afterNew = await getSummary(resumedApp);
      expect(afterNew.chat?.totalUnread).toBe(2);
      expect(afterNew.chat?.latest).toMatchObject({ agent: "MutedBotA", channelKey: lastBotACh, seq: 6 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("deep-link router with spaces in bot names and missing cards", () => {
  const key = "0123456789abcdef0123456789abcdef";

  test("parseOpenPath accepts card and chat targets whose bot names contain spaces", () => {
    expect(parseOpenPath("/?open=card&id=orca%3AMy%20Bot%3A12")).toEqual({ kind: "card", cardId: "orca:My Bot:12" });
    expect(parseOpenPath(`/?open=chat&agent=My%20Bot&channel=${key}`)).toEqual({ kind: "chat", agent: "My Bot", channel: key });
    expect(parseOpenPath("/?open=card&id=orca%3A%E8%A8%AD%E8%A8%88%20%E4%BF%82%3A7")).toEqual({ kind: "card", cardId: "orca:設計 係:7" });
  });

  test("parseOpenPath rejects arbitrary URLs, path traversal, and invalid ids", () => {
    for (const bad of [
      "https://evil.example/?open=card&id=inbox:abc",
      "javascript:alert(1)",
      "/?open=card&id=../../etc",
      "/?open=card&id=orca:a/b:1",
      `/?open=chat&agent=%20%20%20&channel=${key}`,
      "/?open=chat&agent=Forge&channel=not-hex",
    ]) {
      expect(parseOpenPath(bad)).toBeNull();
    }
  });

  test("createDeepLinkRouter.open handles missing card without throwing and notifies deeplink.cardMissing", () => {
    const notices: string[] = [];
    let refreshed = 0;
    const router = createDeepLinkRouter({
      isBlocked: () => false,
      refresh: () => {
        refreshed++;
      },
      showCard: () => false,
      openChat: async () => false,
      notice: (k) => notices.push(k),
    });
    const first = router.loadStarted();
    router.loadSucceeded(first);
    expect(router.open("/?open=card&id=orca%3AMy%20Bot%3A99")).toBe(true);
    expect(refreshed).toBe(1);
    const second = router.loadStarted();
    router.loadSucceeded(second);
    expect(notices).toEqual(["deeplink.cardMissing"]);
  });

  test("P1-2: createDeepLinkRouter passes deferred retry handle on busy notice without auto-replaying on next load", () => {
    let blocked = true;
    const opened: string[] = [];
    let deferred: { open: () => void } | undefined;
    const router = createDeepLinkRouter({
      isBlocked: () => blocked,
      refresh: () => {},
      showCard: (id, trusted) => {
        opened.push(`card:${id}:${trusted}`);
        return true;
      },
      openChat: async (agent, channel, trusted) => {
        opened.push(`chat:${agent}:${channel}:${trusted}`);
        return true;
      },
      notice: (k, d) => {
        if (k === "deeplink.busy") deferred = d;
      },
    });
    router.loadSucceeded(router.loadStarted());
    expect(router.open(`/?open=chat&agent=My%20Bot&channel=${key}`)).toBe(true);
    expect(opened).toEqual([]);
    expect(deferred).toBeDefined();

    // Unblocking and finishing a background load must NOT auto-replay (preserves AC-C4).
    blocked = false;
    router.loadSucceeded(router.loadStarted());
    expect(opened).toEqual([]);

    // Explicit user click on deferred banner opens the target with original trust preserved.
    deferred!.open();
    expect(opened).toEqual([`chat:My Bot:${key}:true`]);
  });

  test("P3-2 & P3-3: createDeepLinkRouter.open respects explicit trusted=false for untrusted intents", () => {
    const seen: Array<{ id: string; trusted: boolean }> = [];
    const router = createDeepLinkRouter({
      isBlocked: () => false,
      refresh: () => {},
      showCard: (id, trusted) => {
        seen.push({ id, trusted });
        return trusted ? true : "snoozed";
      },
      openChat: async () => true,
      notice: () => {},
    });
    router.loadSucceeded(router.loadStarted());
    expect(router.open("/?open=card&id=inbox%3Aabc", { trusted: false })).toBe(true);
    expect(router.open("/?open=card&id=inbox%3Aabc", { trusted: true })).toBe(true);
    expect(seen).toEqual([
      { id: "inbox:abc", trusted: false },
      { id: "inbox:abc", trusted: true },
    ]);
  });

  test("P3-5: createDeepLinkRouter passes target to isBlocked so same-chat draft tap succeeds while other-chat stays blocked", () => {
    const otherKey = "fedcba9876543210fedcba9876543210";
    const notices: string[] = [];
    const opened: string[] = [];
    const router = createDeepLinkRouter({
      isBlocked: (target) => !(target?.kind === "chat" && target.channel === key),
      refresh: () => {},
      showCard: () => true,
      openChat: async (agent, channel) => {
        opened.push(`${agent}:${channel}`);
        return true;
      },
      notice: (k) => notices.push(k),
    });
    router.loadSucceeded(router.loadStarted());

    // Tapping the currently viewed chat (even with draft) is NOT blocked and emits no busy notice.
    expect(router.open(`/?open=chat&agent=My%20Bot&channel=${key}`)).toBe(true);
    expect(opened).toEqual([`My Bot:${key}`]);
    expect(notices).toEqual([]);

    // Tapping a different chat or a card stays blocked and emits deeplink.busy.
    expect(router.open(`/?open=chat&agent=Other&channel=${otherKey}`)).toBe(true);
    expect(router.open("/?open=card&id=inbox%3Aabc")).toBe(true);
    expect(notices).toEqual(["deeplink.busy", "deeplink.busy"]);
  });

  test("src/client/main.ts wires window.__swipedeckOpen to deepLinks.open with trusted flag", async () => {
    const mainTs = await Bun.file(join(import.meta.dir, "../../src/client/main.ts")).text();
    expect(mainTs).toContain(".__swipedeckOpen = (path, trusted = true) => deepLinks.open(path, { trusted: trusted !== false })");
  });

  test("parseOpenPath and parseOpenTarget strictly validate aggregate cards and chats targets", () => {
    expect(parseOpenPath("/?open=cards")).toEqual({ kind: "cards" });
    expect(parseOpenPath("/?open=chats")).toEqual({ kind: "chats" });
    expect(parseOpenTarget("/?open=cards")).toEqual({ kind: "cards" });
    expect(parseOpenTarget("/?open=chats")).toEqual({ kind: "chats" });
    expect(parseOpenTarget({ kind: "cards" })).toEqual({ kind: "cards" });
    expect(parseOpenTarget({ kind: "chats" })).toEqual({ kind: "chats" });
    expect(parseOpenTarget({ kind: "card", cardId: "orca:My Bot:12" })).toEqual({ kind: "card", cardId: "orca:My Bot:12" });
    expect(parseOpenTarget({ kind: "chat", agent: "My Bot", channel: key })).toEqual({ kind: "chat", agent: "My Bot", channel: key });

    for (const bad of [
      "/?open=cards&extra=1",
      "/?open=chats&agent=Forge",
      "/?open=cards&id=inbox:1",
      { kind: "cards", extra: true },
      { kind: "chats", url: "https://evil.example/" },
      { kind: "card", cardId: "javascript:alert(1)" },
      { kind: "chat", agent: "   ", channel: key },
      { kind: "unknown" },
      [],
      null,
      123,
    ]) {
      expect(parseOpenTarget(bad)).toBeNull();
    }
  });

  test("createDeepLinkRouter defers aggregate cards and chats while busy and executes them on explicit action", async () => {
    let blocked = true;
    const events: string[] = [];
    const deferredActions: Array<() => void> = [];
    const router = createDeepLinkRouter({
      isBlocked: () => blocked,
      isHardBlocked: () => false,
      refresh: () => events.push("refresh"),
      showCard: () => true,
      openChat: async () => true,
      showCards: (alreadyFresh) => events.push(`showCards:${Boolean(alreadyFresh)}`),
      openChats: async (trusted, forced) => {
        events.push(`openChats:${trusted}:${Boolean(forced)}`);
        return true;
      },
      notice: (k, d) => {
        events.push(`notice:${k}`);
        if (d) deferredActions.push(d.open);
      },
    });
    router.loadSucceeded(router.loadStarted());

    expect(router.open({ kind: "cards" }, { trusted: true })).toBe(true);
    expect(router.open({ kind: "chats" }, { trusted: true })).toBe(true);
    expect(events).toEqual(["notice:deeplink.busy", "notice:deeplink.busy"]);
    expect(deferredActions).toHaveLength(2);

    // Explicit deferred clicks execute even while soft-blocked (preserving drafts in memory).
    deferredActions[0]!();
    deferredActions[1]!();
    await Promise.resolve();
    expect(events).toEqual([
      "notice:deeplink.busy",
      "notice:deeplink.busy",
      "showCards:false",
      "openChats:true:true",
    ]);

    // When not busy, aggregate targets run immediately without notice.
    blocked = false;
    events.length = 0;
    expect(router.open("/?open=cards", { trusted: true })).toBe(true);
    expect(router.open("/?open=chats", { trusted: true })).toBe(true);
    await Promise.resolve();
    expect(events).toEqual(["showCards:false", "openChats:true:false"]);
  });
});
