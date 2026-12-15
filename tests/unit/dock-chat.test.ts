import { describe, expect, test } from "bun:test";
import {
  hasDockChatUnread,
  parseRecentChatRecord,
  resolveDockChatTarget,
  serializeRecentChatRecord,
  type DockChatBotCandidate,
} from "../../src/shared/dock-chat";
import { EMPTY_CHAT_UNREAD, type ChatUnreadSummary } from "../../src/shared/chat-unread";
import type { Card } from "../../src/shared/types";

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: "orca:AtlasBot:101",
    source: "live",
    botName: "AtlasBot",
    itemNumber: 101,
    title: "Confirm deployment window",
    gist: "Deploy tonight or tomorrow morning",
    body: "Deploy tonight or tomorrow morning",
    doneMeans: "",
    mode: "fixed",
    question: "Deploy tonight?",
    choices: { right: null, left: null, up: null, down: null },
    media: [],
    links: [],
    status: "open",
    kind: "confirm",
    layers: { plain: true, decide: "Deploy tonight?", terms: [], original: "" },
    questions: [],
    risk: { irreversible: false, suspected: false },
    ...overrides,
  };
}

function makeUnread(opts: {
  totalUnread?: number;
  byAgent?: ChatUnreadSummary["byAgent"];
  byChannel?: ChatUnreadSummary["byChannel"];
  latest?: ChatUnreadSummary["latest"];
}): ChatUnreadSummary {
  return {
    ok: true,
    totalUnread: opts.totalUnread ?? 1,
    byAgent: opts.byAgent ?? {},
    byChannel: opts.byChannel ?? {},
    latest: opts.latest ?? null,
  };
}

const BOTS: DockChatBotCandidate[] = [
  { id: "bot-paused", name: "PausedBot", origin: "orca", paused: true, offline: false },
  { id: "bot-atlas", name: "AtlasBot", origin: "orca", paused: false, offline: false },
  { id: "bot-nova", name: "NovaBot", origin: "orca", paused: false, offline: false },
  { id: "inbox:ExternalAgent", name: "ExternalAgent", origin: "external", paused: false, offline: false },
];

describe("dock-chat pure helpers (Item #388)", () => {
  test("active card with chatRef takes priority over unread on other bots and preserves card binding", () => {
    const card = makeCard({ botName: "AtlasBot", chatRef: "ref-side-chat-1", chatTitle: "デザイン確認" });
    const unread = makeUnread({
      totalUnread: 2,
      byAgent: {
        NovaBot: {
          unreadCount: 2,
          unreadChannels: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
          latestChannelKey: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          latestAt: 5000,
        },
      },
      latest: { agent: "NovaBot", channelKey: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", at: 5000 },
    });

    const target = resolveDockChatTarget({
      currentCard: card,
      unread,
      recentChat: { agent: "ExternalAgent", at: 6000 },
      bots: BOTS,
    });

    expect(target).toEqual({
      agent: "AtlasBot",
      card,
      reason: "active-card",
    });
  });

  test("active card without chatRef opens that card's bot without forcing cardId match, using same-bot unread channel if present", () => {
    const card = makeCard({ botName: "AtlasBot", chatRef: undefined });
    const noUnreadTarget = resolveDockChatTarget({
      currentCard: card,
      unread: EMPTY_CHAT_UNREAD,
      recentChat: { agent: "NovaBot", at: 5000 },
      bots: BOTS,
    });
    expect(noUnreadTarget).toEqual({
      agent: "AtlasBot",
      reason: "active-card",
    });
    expect(noUnreadTarget?.card).toBeUndefined();

    const sameBotUnread = makeUnread({
      totalUnread: 1,
      byAgent: {
        AtlasBot: {
          unreadCount: 1,
          unreadChannels: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
          latestChannelKey: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          latestAt: 7000,
        },
      },
      latest: { agent: "AtlasBot", channelKey: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", at: 7000 },
    });
    const withUnreadTarget = resolveDockChatTarget({
      currentCard: card,
      unread: sameBotUnread,
      recentChat: { agent: "NovaBot", at: 5000 },
      bots: BOTS,
    });
    expect(withUnreadTarget).toEqual({
      agent: "AtlasBot",
      channelKey: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      reason: "active-card",
    });
  });

  test("Queue Zero with unread jumps directly to latest unread bot and session channel", () => {
    const unread = makeUnread({
      totalUnread: 3,
      byAgent: {
        AtlasBot: {
          unreadCount: 1,
          unreadChannels: ["11111111111111111111111111111111"],
          latestChannelKey: "11111111111111111111111111111111",
          latestAt: 1000,
        },
        NovaBot: {
          unreadCount: 2,
          unreadChannels: ["22222222222222222222222222222222"],
          latestChannelKey: "22222222222222222222222222222222",
          latestAt: 9000,
        },
      },
      latest: { agent: "NovaBot", channelKey: "22222222222222222222222222222222", at: 9000 },
    });

    const target = resolveDockChatTarget({
      currentCard: null,
      unread,
      recentChat: { agent: "AtlasBot", at: 10_000 },
      bots: BOTS,
    });

    expect(target).toEqual({
      agent: "NovaBot",
      channelKey: "22222222222222222222222222222222",
      reason: "latest-unread",
    });
  });

  test("Queue Zero falls back to newest byAgent unread entry when latest field is null", () => {
    const unread = makeUnread({
      totalUnread: 2,
      byAgent: {
        AtlasBot: {
          unreadCount: 1,
          unreadChannels: ["11111111111111111111111111111111"],
          latestChannelKey: "11111111111111111111111111111111",
          latestAt: 2000,
        },
        NovaBot: {
          unreadCount: 1,
          unreadChannels: ["33333333333333333333333333333333"],
          latestChannelKey: "33333333333333333333333333333333",
          latestAt: 4500,
        },
      },
      latest: null,
    });

    expect(
      resolveDockChatTarget({
        currentCard: null,
        unread,
        recentChat: null,
        bots: BOTS,
      }),
    ).toEqual({
      agent: "NovaBot",
      channelKey: "33333333333333333333333333333333",
      reason: "latest-unread",
    });
  });

  test("Queue Zero with zero unread picks recently chatted bot when still in candidate list", () => {
    const target = resolveDockChatTarget({
      currentCard: null,
      unread: EMPTY_CHAT_UNREAD,
      recentChat: { agent: "NovaBot", at: 12345 },
      bots: BOTS,
    });
    expect(target).toEqual({
      agent: "NovaBot",
      reason: "recent-chat",
    });
  });

  test("Queue Zero ignores stale recentChat not in known bots and falls back to first active Orca bot", () => {
    const target = resolveDockChatTarget({
      currentCard: null,
      unread: EMPTY_CHAT_UNREAD,
      recentChat: { agent: "DeletedOldBot", at: 12345 },
      bots: BOTS,
    });
    // PausedBot is skipped; AtlasBot is the first active (unpaused, online) Orca bot.
    expect(target).toEqual({
      agent: "AtlasBot",
      reason: "active-orca-bot",
    });
  });

  test("Queue Zero falls back to first available agent when no active Orca bot exists", () => {
    const onlyExternal: DockChatBotCandidate[] = [
      { id: "inbox:OfflineExt", name: "OfflineExt", origin: "external", paused: false, offline: true },
      { id: "inbox:LiveExt", name: "LiveExt", origin: "external", paused: false, offline: false },
    ];
    expect(
      resolveDockChatTarget({
        currentCard: null,
        unread: EMPTY_CHAT_UNREAD,
        recentChat: null,
        bots: onlyExternal,
      }),
    ).toEqual({
      agent: "LiveExt",
      reason: "first-agent",
    });

    const onlyPaused: DockChatBotCandidate[] = [
      { id: "bot-p1", name: "PausedOne", origin: "orca", paused: true, offline: false },
    ];
    expect(
      resolveDockChatTarget({
        currentCard: null,
        unread: EMPTY_CHAT_UNREAD,
        recentChat: null,
        bots: onlyPaused,
      }),
    ).toEqual({
      agent: "PausedOne",
      reason: "first-agent",
    });
  });

  test("Queue Zero with zero bots and zero unread returns null so dock button disables safely", () => {
    expect(
      resolveDockChatTarget({
        currentCard: null,
        unread: EMPTY_CHAT_UNREAD,
        recentChat: { agent: "GhostBot", at: 1000 },
        bots: [],
      }),
    ).toBeNull();
  });

  test("hasDockChatUnread reflects unread badge visibility accurately", () => {
    expect(hasDockChatUnread(null)).toBe(false);
    expect(hasDockChatUnread(undefined)).toBe(false);
    expect(hasDockChatUnread(EMPTY_CHAT_UNREAD)).toBe(false);
    expect(hasDockChatUnread(makeUnread({ totalUnread: 0 }))).toBe(false);
    expect(hasDockChatUnread(makeUnread({ totalUnread: 1 }))).toBe(true);
    expect(hasDockChatUnread(makeUnread({ totalUnread: 5 }))).toBe(true);
  });

  test("parseRecentChatRecord / serializeRecentChatRecord roundtrip and reject corrupt inputs", () => {
    const raw = serializeRecentChatRecord({ agent: "  AtlasBot  ", at: 1700000000000 });
    expect(parseRecentChatRecord(raw)).toEqual({ agent: "AtlasBot", at: 1700000000000 });
    expect(parseRecentChatRecord(null)).toBeNull();
    expect(parseRecentChatRecord("")).toBeNull();
    expect(parseRecentChatRecord("{bad json")).toBeNull();
    expect(parseRecentChatRecord("[]")).toBeNull();
    expect(parseRecentChatRecord(JSON.stringify({ agent: "   ", at: 10 }))).toBeNull();
    expect(parseRecentChatRecord(JSON.stringify({ agent: "A".repeat(121), at: 10 }))).toBeNull();
    expect(parseRecentChatRecord(JSON.stringify({ agent: "NovaBot", at: -5 }))).toEqual({ agent: "NovaBot", at: 0 });
  });
});
