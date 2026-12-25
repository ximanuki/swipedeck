// Unit tests for Android reply notifications (/api/summary chat preview, redaction,
// mutedAgents unmute floor across restarts) and deep-link opening (including spaces in bot names).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeepLinkRouter, parseOpenPath } from "../../src/client/deep-link";
import { createApp } from "../../src/server/index";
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
    expect(summary.chat?.complete).toBe(false);
    expect(summary.chat?.channels?.length).toBe(32);
    // Newest channel is first and matches latest
    expect(summary.chat?.channels?.[0]?.channelKey).toBe(summary.chat?.latest?.channelKey);
    expect(Buffer.byteLength(JSON.stringify(summary.chat), "utf8")).toBeLessThanOrEqual(20 * 1024);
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

  test("src/client/main.ts wires window.__swipedeckOpen to deepLinks.open with trusted flag", async () => {
    const mainTs = await Bun.file(join(import.meta.dir, "../../src/client/main.ts")).text();
    expect(mainTs).toContain(".__swipedeckOpen = (path, trusted = true) => deepLinks.open(path, { trusted: trusted !== false })");
  });
});
