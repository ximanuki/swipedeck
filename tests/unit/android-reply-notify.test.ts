// Unit tests for Android reply notifications (/api/summary chat preview, redaction,
// mutedAgents unmute floor across restarts) and deep-link opening (including spaces in bot names).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeepLinkRouter, parseOpenPath } from "../../src/client/deep-link";
import { createApp } from "../../src/server/index";
import { NOTIFY_TITLE_MAX } from "../../src/shared/notify";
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
  opts: { agent: string; channelId: string; session: string; reqId: string; repId: string; text: string },
): Promise<string> {
  const agentHeaders = { host: HOST, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" };
  const browserHeaders = { host: HOST, origin: ORIGIN, "x-swipedeck-token": csrf, "content-type": "application/json" };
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
  ).json()) as { selected: string };
  const msg = await app.fetch(
    new Request(`${ORIGIN}/api/agent/message`, {
      method: "POST",
      headers: browserHeaders,
      body: JSON.stringify({ agent: opts.agent, channel: thread.selected, text: "確認お願い", requestId: opts.reqId, confirmSend: true }),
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
  return thread.selected;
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

      // Replies accumulate while muted
      await createReply(app1, app1.token, {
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

      // A brand-new reply arriving after unmuting IS included
      const chKey = await createReply(app2, app2.token, {
        agent: "Muted Bot",
        channelId: "ch-muted-1",
        session: "秘密チャット",
        reqId: "req-muted-03",
        repId: "rep-muted-03",
        text: "解除後の新しい返信",
      });
      const afterNewReply = await getSummary(app2);
      expect(afterNewReply.chat?.totalUnread).toBe(1);
      expect(afterNewReply.chat?.latest).toMatchObject({
        agent: "Muted Bot",
        channelKey: chKey,
        channelLabel: "秘密チャット",
        text: "解除後の新しい返信",
      });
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

  test("src/client/main.ts wires window.__swipedeckOpen to deepLinks.open", async () => {
    const mainTs = await Bun.file(join(import.meta.dir, "../../src/client/main.ts")).text();
    expect(mainTs).toContain(".__swipedeckOpen = (path) => deepLinks.open(path)");
  });
});
