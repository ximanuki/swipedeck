import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import type { AgentThread, ChatChannel } from "../../src/shared/agent-chat";
import type { ChatUnreadSummary } from "../../src/shared/chat-unread";
import {
  buildSessionSwitcherModel,
  findNewDividerIndex,
  formatSessionTime,
  parseShortTitle,
} from "../../src/client/session-switcher-model";

const TIME_LABELS_JA = {
  now: "たった今",
  min: (n: number) => `${n}分前`,
  yesterday: "昨日",
  day: (n: number) => `${n}日前`,
};

const TIME_LABELS_EN = {
  now: "Just now",
  min: (n: number) => `${n}m`,
  yesterday: "Yesterday",
  day: (n: number) => `${n}d`,
};

describe("session-switcher-model", () => {
  test("parseShortTitle extracts tags/projects generically and preserves verbatim fullTitle", () => {
    const a = parseShortTitle("StudioBot: CI auto-merge workflow setup (Item #404)", {
      agent: "StudioBot",
      fallbackHome: "ホーム",
      fallbackDefault: "メッセージ",
    });
    expect(a.title).toBe("CI auto-merge workflow setup");
    expect(a.tag).toBe("#404");
    expect(a.project).toBeUndefined();
    expect(a.fullTitle).toBe("StudioBot: CI auto-merge workflow setup (Item #404)");

    const b = parseShortTitle("example.org: Admin console layout plan (Board #310)", {
      agent: "StudioBot",
      fallbackHome: "ホーム",
      fallbackDefault: "メッセージ",
    });
    expect(b.title).toBe("Admin console layout plan");
    expect(b.project).toBe("example.org");
    expect(b.tag).toBe("#310");

    const c = parseShortTitle("【取り消し済み】Old migration thread", {
      agent: "StudioBot",
      fallbackHome: "ホーム",
      fallbackDefault: "メッセージ",
    });
    expect(c.title).toBe("Old migration thread");
    expect(c.fullTitle).toBe("【取り消し済み】Old migration thread");

    const d = parseShortTitle("", {
      agent: "StudioBot",
      home: true,
      fallbackHome: "ホーム",
      fallbackDefault: "メッセージ",
    });
    expect(d.title).toBe("ホーム");
    expect(d.fullTitle).toBe("ホーム");
  });

  test("buildSessionSwitcherModel pins Home, sorts recent newest-first, separates closed, and orders unreadOthers", () => {
    const now = 1_770_000_000_000;
    const channels: ChatChannel[] = [
      { key: "k-old", source: "orca", title: "Older topic", state: "open", lastActivityAt: now - 3600_000 },
      { key: "k-home", source: "orca", title: "Home", home: true, state: "open", lastActivityAt: now - 86_400_000 },
      { key: "k-new", source: "orca", title: "Active topic", state: "open", lastActivityAt: now - 120_000, working: true },
      { key: "k-unread-1", source: "orca", title: "Unread older", state: "open", lastActivityAt: now - 900_000 },
      { key: "k-unread-2", source: "orca", title: "Unread newer", state: "open", lastActivityAt: now - 300_000 },
      { key: "k-closed", source: "orca", title: "Archived thread", state: "offline", closed: true, lastActivityAt: now - 7200_000 },
    ];
    const unread: ChatUnreadSummary = {
      ok: true,
      totalUnread: 3,
      byAgent: {
        StudioBot: {
          unreadCount: 3,
          unreadChannels: ["k-unread-2", "k-unread-1"],
          latestChannelKey: "k-unread-2",
          latestAt: now - 250_000,
        },
      },
      byChannel: {
        "k-unread-1": { unreadCount: 1, latestAt: now - 850_000 },
        "k-unread-2": { unreadCount: 2, latestAt: now - 250_000 },
      },
      latest: { agent: "StudioBot", channelKey: "k-unread-2", at: now - 250_000 },
    };

    const model = buildSessionSwitcherModel({
      channels,
      agent: "StudioBot",
      selectedKey: "k-new",
      threadWorking: true,
      unreadSummary: unread,
      fallbackHome: "ホーム",
      fallbackDefault: "メッセージ",
    });

    expect(model.home?.channel.key).toBe("k-home");
    expect(model.openCount).toBe(5);
    expect(model.openUnreadConvs).toBe(2);
    expect(model.recent.map((r) => r.channel.key)).toEqual(["k-new", "k-unread-2", "k-unread-1", "k-old"]);
    expect(model.closed.map((r) => r.channel.key)).toEqual(["k-closed"]);
    expect(model.unreadOthers.map((r) => r.channel.key)).toEqual(["k-unread-2", "k-unread-1"]);
    expect(model.current?.working).toBe(true);
  });

  test("buildSessionSwitcherModel disambiguates duplicate titles deterministically", () => {
    const channels: ChatChannel[] = [
      { key: "b".repeat(32), source: "inbox", title: "UIレビュー", state: "open" },
      { key: "a".repeat(32), source: "inbox", title: "UIレビュー", state: "open" },
    ];
    const model = buildSessionSwitcherModel({
      channels,
      agent: "StudioBot",
      selectedKey: "a".repeat(32),
      fallbackHome: "ホーム",
      fallbackDefault: "メッセージ",
    });
    const titles = model.recent.map((r) => r.short.title);
    expect(new Set(titles).size).toBe(2);
    expect(titles).toContain("UIレビュー · 1");
    expect(titles).toContain("UIレビュー · 2");
  });

  test("formatSessionTime formats JA & EN timestamps cleanly", () => {
    // Fixed local time: 2026-06-15 18:00:00 local
    const now = new Date(2026, 5, 15, 18, 0, 0).getTime();
    expect(formatSessionTime(undefined, now, TIME_LABELS_JA)).toBe("");
    expect(formatSessionTime(now - 20_000, now, TIME_LABELS_JA)).toBe("たった今");
    expect(formatSessionTime(now - 20_000, now, TIME_LABELS_EN)).toBe("Just now");
    expect(formatSessionTime(now - 5 * 60_000, now, TIME_LABELS_JA)).toBe("5分前");
    expect(formatSessionTime(now - 5 * 60_000, now, TIME_LABELS_EN)).toBe("5m");
    expect(formatSessionTime(new Date(2026, 5, 15, 14, 51, 0).getTime(), now, TIME_LABELS_JA)).toBe("14:51");
    expect(formatSessionTime(new Date(2026, 5, 14, 16, 0, 0).getTime(), now, TIME_LABELS_JA)).toBe("昨日");
    expect(formatSessionTime(new Date(2026, 5, 14, 16, 0, 0).getTime(), now, TIME_LABELS_EN)).toBe("Yesterday");
    expect(formatSessionTime(new Date(2026, 5, 12, 10, 0, 0).getTime(), now, TIME_LABELS_JA)).toBe("3日前");
    expect(formatSessionTime(new Date(2026, 5, 12, 10, 0, 0).getTime(), now, TIME_LABELS_EN)).toBe("3d");
    expect(formatSessionTime(new Date(2026, 5, 1, 10, 0, 0).getTime(), now, TIME_LABELS_JA)).toBe("6/1");
  });

  test("findNewDividerIndex anchors on the N-th newest agent reply", () => {
    const msgs = [
      { role: "owner" as const },
      { role: "agent" as const },
      { role: "agent" as const },
      { role: "agent" as const },
    ];
    expect(findNewDividerIndex(msgs, 0)).toBe(-1);
    expect(findNewDividerIndex(msgs, 1)).toBe(3);
    expect(findNewDividerIndex(msgs, 2)).toBe(2);
    expect(findNewDividerIndex(msgs, 5)).toBe(1);
    expect(findNewDividerIndex([{ role: "owner" }], 1)).toBe(-1);
  });
});

describe("server channel metadata enrichment", () => {
  test("Orca channels expose sanitized lastActivityAt/lastSnippet/working and closed ledger rows", async () => {
    const secret = randomUUID() + randomUUID();
    const origin = "http://127.0.0.1";
    const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const now = Date.now();
    let chats = [
      {
        id: "home-1",
        title: "Home",
        home: true,
        lastActivityAt: now - 600_000,
        lastSaid: "本日の予定は3件です。",
      },
      {
        id: "side-1",
        title: "リリース調整",
        home: false,
        state: "working",
        lastActivityAt: now - 120_000,
        lastSaid: "CI 結果を待っています。",
      },
    ];
    const app = createApp({
      demoMode: false,
      liveEnabled: true,
      demoShareEnabled: false,
      providers: "orca",
      publicUrl: null,
      allowedHosts: ["127.0.0.1"],
      lexiconPath: null,
      historyStorePath: null,
      inboxStorePath: null,
      inboxToken: secret,
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: { roots: [], denied: [] },
      runner: async (args) => {
        switch (args.slice(0, 2).join(" ")) {
          case "bot list":
            return ok({ bots: [{ id: "bot-1", name: "StudioBot", paused: false }] });
          case "bot chats":
            return ok({ bot: "StudioBot", chats });
          case "agent read":
            return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: [] });
          case "agent send":
            return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
          default:
            return ok({});
        }
      },
    });
    const call = async (path: string, body: unknown) => {
      const r = await app.fetch(
        new Request(origin + path, {
          method: "POST",
          headers: { host: "127.0.0.1", origin, "content-type": "application/json", "x-swipedeck-token": app.token },
          body: JSON.stringify(body),
        }),
      );
      return r.json() as Promise<AgentThread>;
    };

    const thread = await call("/api/agent/thread", { agent: "StudioBot" });
    const side = thread.channels.find((c) => c.title === "リリース調整")!;
    expect(side.lastActivityAt).toBe(now - 120_000);
    expect(side.lastSnippet).toBe("CI 結果を待っています。");
    expect(side.working).toBe(true);

    // Send a message to side-1, then close side-1 in Orca -> ledger preserves it as closed/offline.
    await call("/api/agent/message", {
      agent: "StudioBot",
      channel: side.key,
      text: "確認お願いします",
      requestId: "req-close-test-1",
      confirmSend: true,
    });
    chats = chats.filter((c) => c.id !== "side-1");
    app.invalidateChatCache();

    const afterClose = await call("/api/agent/thread", { agent: "StudioBot" });
    const archived = afterClose.channels.find((c) => c.key === side.key)!;
    expect(archived.state).toBe("offline");
    expect(archived.closed).toBe(true);
    expect(archived.lastSnippet).toBe("確認お願いします");
    expect(archived.lastActivityAt).toBeGreaterThan(0);
    app.inbox?.dispose();
  });
});
