// Unit tests for Android reply notifications (/api/summary chat preview, redaction,
// mutedAgents unmute floor across restarts) and deep-link opening (including spaces in bot names).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeepLinkRouter, parseOpenPath } from "../../src/client/deep-link";
import { createApp } from "../../src/server/index";
import { NotifySettingsStore } from "../../src/server/notify/settings";
import { buildSummaryChat, SUMMARY_CHAT_MAX_BYTES } from "../../src/server/summary";
import { NOTIFY_TITLE_MAX, sanitizeNotifySettings } from "../../src/shared/notify";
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
      expect(whileMuted.chat).toEqual({ totalUnread: 0, latest: null });
      expect(JSON.stringify(whileMuted)).not.toContain("Muted Bot");

      // Unmute via settings update: accumulated replies from while muted must NOT appear in /api/summary
      app1.notifySettings.update({ mutedAgents: [] });
      const rightAfterUnmute = await getSummary(app1);
      expect(rightAfterUnmute.chat).toEqual({ totalUnread: 0, latest: null });

      // Simulate server restart: accumulated replies must STILL stay suppressed
      const app2 = makeApp(common);
      const afterRestart = await getSummary(app2);
      expect(afterRestart.chat).toEqual({ totalUnread: 0, latest: null });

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
      expect(afterNewReply.chat?.latest).toMatchObject({
        agent: "Muted Bot",
        channelKey: chKey,
        channelLabel: "秘密チャット",
        text: "解除後の新しい返信",
      });
      expect(afterNewReply.chat?.channels).toHaveLength(1);
      expect(afterNewReply.chat?.complete).toBe(true);

      // P3-1 backward compatibility: older sanitizeNotifySettings reads notify-settings.json containing unmutedAt cleanly
      const rawDisk = JSON.parse(readFileSync(join(dir, "notify-settings.json"), "utf8")) as Record<string, unknown>;
      expect(rawDisk.unmutedAt).toBeDefined();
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

  test("P3-2: NotifySettingsStore shrinks future unmutedAt on clock rollback, persists safely, and unblocks new replies", () => {
    const dir = makeTempDir();
    try {
      const path = join(dir, "notify-settings.json");
      let clock = 500_000;
      const store1 = new NotifySettingsStore({ path, now: () => clock });
      store1.update({ mutedAgents: ["ClockBot"] });
      // Unmute while clock is erroneously in the future.
      store1.update({ mutedAgents: [] });
      expect(store1.unmutedAtFor("ClockBot")).toBe(500_000);

      // Clock rolls back to 10_000: unmutedAtFor shrinks to 10_000 and persists without breaking sanitizeNotifySettings.
      clock = 10_000;
      expect(store1.unmutedAtFor("ClockBot")).toBe(10_000);
      const rawDisk = JSON.parse(readFileSync(path, "utf8")) as { unmutedAt?: Record<string, number> };
      expect(rawDisk.unmutedAt?.clockbot).toBe(10_000);
      expect(sanitizeNotifySettings(rawDisk).ok).toBe(true);

      // Next reply at 10_500 is NOT suppressed even as clock advances to 11_000.
      clock = 11_000;
      expect(store1.unmutedAtFor("ClockBot")).toBe(10_000);
      expect(10_500 > store1.unmutedAtFor("ClockBot")).toBe(true);

      // Reload after restart with future value on disk also clamps on load().
      clock = 5_000;
      const store2 = new NotifySettingsStore({ path, now: () => clock });
      expect(store2.unmutedAtFor("ClockBot")).toBe(5_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unmuting then rolling server clock back keeps accumulated muted replies suppressed across restarts and lets new replies through", async () => {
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

      // Accumulate 5 unread replies while muted at +1h future clock.
      let sharedChannel: string | undefined;
      for (let i = 1; i <= 5; i++) {
        clock += 1_000;
        sharedChannel = await createReply(app1, app1.token, {
          agent: "ClockBot",
          channelId: "ch-rollback-mute",
          session: "ミュート中チャット",
          reqId: `req-rb-m-${i}`,
          repId: `rep-rb-m-${i}`,
          text: `ミュート中の過去返信${i}`,
          channelKey: sharedChannel,
        });
      }
      expect((await getSummary(app1)).chat).toEqual({ totalUnread: 0, latest: null });

      // Unmute at +1h clock: still 0 unread in /api/summary.
      clock += 1_000;
      app1.notifySettings.update({ mutedAgents: [] });
      expect((await getSummary(app1)).chat).toEqual({ totalUnread: 0, latest: null });

      // Roll server clock back by 1 hour: accumulated muted replies must STILL stay suppressed (0 unread).
      clock -= 3_600_000;
      const afterRollback = await getSummary(app1);
      expect(afterRollback.chat).toEqual({ totalUnread: 0, latest: null });

      // Older sanitizeNotifySettings reads notify-settings.json containing unmutedFutureCap cleanly.
      const rawDisk = JSON.parse(readFileSync(join(dir, "notify-settings.json"), "utf8")) as Record<string, unknown>;
      expect(rawDisk.unmutedFutureCap).toBeDefined();
      expect(sanitizeNotifySettings(rawDisk).ok).toBe(true);

      // Server restart reloads unmutedAt + unmutedFutureCap and still suppresses the 5 muted replies.
      const app2 = makeApp(common);
      expect((await getSummary(app2)).chat).toEqual({ totalUnread: 0, latest: null });

      // A brand-new reply arriving at the post-rollback clock appears as totalUnread=1 with its own text.
      clock += 2_000;
      const freshChannel = await createReply(app2, app2.token, {
        agent: "ClockBot",
        channelId: "ch-rollback-fresh",
        session: "戻し後チャット",
        reqId: "req-rb-fresh-1",
        repId: "rep-rb-fresh-1",
        text: "戻し後の新着返信",
      });
      clock += 10;
      const afterFresh = await getSummary(app2);
      expect(afterFresh.chat?.totalUnread).toBe(1);
      expect(afterFresh.chat?.channels).toHaveLength(1);
      expect(afterFresh.chat?.latest).toMatchObject({
        agent: "ClockBot",
        channelKey: freshChannel,
        text: "戻し後の新着返信",
      });
      expect(JSON.stringify(afterFresh.chat)).not.toContain("ミュート中の過去返信");

      // Re-muting and unmuting after clock catches up clears stale unmutedFutureCap for that agent.
      clock += 3_700_000;
      app2.notifySettings.update({ mutedAgents: ["ClockBot"] });
      clock += 1_000;
      app2.notifySettings.update({ mutedAgents: [] });
      const rawAfterReUnmute = JSON.parse(readFileSync(join(dir, "notify-settings.json"), "utf8")) as Record<string, unknown>;
      expect(rawAfterReUnmute.unmutedFutureCap).toBeUndefined();
    } finally {
      Date.now = realNow;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with 35 future unread channels after clock rollback, /api/summary prioritizes non-future new replies at the front", async () => {
    const realNow = Date.now;
    let clock = realNow() + 3_600_000;
    Date.now = () => clock;
    try {
      const app = makeApp();
      app.notifySettings.update({ showPreview: true });

      // Create 35 unread channels while clock is +1h ahead.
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

      // Roll clock back 1 hour and send 10 new replies.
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
      // All 10 post-rollback replies must lead channels (newest-first) ahead of future-dated ones.
      expect(after10.chat?.channels?.slice(0, 10).map((c) => c.channelKey)).toEqual(freshKeys.slice().reverse());
      expect(after10.chat?.latest?.channelKey).toBe(freshKeys[9]);

      // Send 25 more post-rollback replies (35 total post-rollback): all 32 listed + overflowLatestAt are non-future.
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
      for (const ch of after35.chat?.channels ?? []) {
        expect(ch.agent.startsWith("FreshBot")).toBe(true);
        expect(ch.at).toBeLessThanOrEqual(after35.serverTime);
      }
      expect(after35.chat?.overflowLatestAt).toBeDefined();
      expect(after35.chat!.overflowLatestAt!).toBeLessThanOrEqual(after35.serverTime);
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
});
