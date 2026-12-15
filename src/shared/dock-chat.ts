// Pure dock "Chat" button target resolver & unread/recent helpers (zero DOM / server deps).
// Priority order (Item #388):
//   1. Active displayed card -> that card's bot (and linked session via card.chatRef if present,
//      else that bot's latest unread channel if any, else Home/default chat).
//   2. Queue Zero (no active card):
//      a. Unread chat replies -> latest unread bot & exact unread session channel.
//      b. Recently chatted bot (still present in known bots) -> that bot.
//      c. First active (unpaused, online) Orca bot.
//      d. First available agent (preferring online & unpaused, else first entry).
//   3. Zero bots/agents -> null (dock button safely disabled).

import {
  latestUnreadChannelForAgent,
  type ChatUnreadSummary,
} from "./chat-unread";
import type { Card } from "./types";

export const DOCK_CHAT_RECENT_STORAGE_KEY = "swipedeck.dockChat.recent";

export type DockChatTargetReason =
  | "active-card"
  | "latest-unread"
  | "recent-chat"
  | "active-orca-bot"
  | "first-agent";

export interface DockChatTarget {
  agent: string;
  /** Passed only when opening a card with a linked chat reference so the server matches its exact session. */
  card?: Card;
  /** Explicit opaque channel key when jumping directly to an unread session. */
  channelKey?: string;
  reason: DockChatTargetReason;
}

export interface DockChatBotCandidate {
  id?: string;
  name: string;
  origin?: "orca" | "external";
  paused?: boolean;
  offline?: boolean;
}

export interface RecentChatRecord {
  agent: string;
  at: number;
}

export interface DockChatResolveInput {
  currentCard?: Card | null;
  unread?: ChatUnreadSummary | null;
  recentChat?: RecentChatRecord | null;
  bots: readonly DockChatBotCandidate[];
}

function isOrcaCandidate(bot: DockChatBotCandidate): boolean {
  if (bot.origin === "external") return false;
  if (bot.origin === "orca") return true;
  return !bot.id?.startsWith("inbox:");
}

function resolveLatestUnread(unread: ChatUnreadSummary | null | undefined): { agent: string; channelKey: string } | null {
  if (!unread || unread.totalUnread <= 0) return null;
  if (unread.latest?.agent && unread.latest.channelKey) {
    return { agent: unread.latest.agent, channelKey: unread.latest.channelKey };
  }
  let bestAgent = "";
  let bestChannel = "";
  let bestAt = -1;
  for (const [agent, entry] of Object.entries(unread.byAgent)) {
    if (!agent || entry.unreadCount <= 0 || !entry.latestChannelKey) continue;
    if (entry.latestAt > bestAt || (entry.latestAt === bestAt && agent.localeCompare(bestAgent, "en") < 0)) {
      bestAt = entry.latestAt;
      bestAgent = agent;
      bestChannel = entry.latestChannelKey;
    }
  }
  return bestAgent && bestChannel ? { agent: bestAgent, channelKey: bestChannel } : null;
}

/** True when the dock "Chat" button should display the subtle unread indicator dot. */
export function hasDockChatUnread(unread: ChatUnreadSummary | null | undefined): boolean {
  return (unread?.totalUnread ?? 0) > 0;
}

/** Resolves the 1-tap Agent Chat destination for the bottom dock left-most "Chat" button. */
export function resolveDockChatTarget(input: DockChatResolveInput): DockChatTarget | null {
  const card = input.currentCard;
  if (card && card.botName.trim()) {
    const agent = card.botName.trim();
    if (card.chatRef) {
      return { agent, card, reason: "active-card" };
    }
    const agentUnreadChannel = latestUnreadChannelForAgent(input.unread, agent);
    return {
      agent,
      ...(agentUnreadChannel ? { channelKey: agentUnreadChannel } : {}),
      reason: "active-card",
    };
  }

  // Queue Zero (no active card)
  const latestUnread = resolveLatestUnread(input.unread);
  if (latestUnread) {
    return {
      agent: latestUnread.agent,
      channelKey: latestUnread.channelKey,
      reason: "latest-unread",
    };
  }

  const bots = input.bots.filter((b) => typeof b.name === "string" && b.name.trim().length > 0);
  if (bots.length === 0) return null;

  const recentAgent = input.recentChat?.agent?.trim();
  if (recentAgent) {
    const matched = bots.find((b) => b.name === recentAgent);
    if (matched) {
      return { agent: matched.name, reason: "recent-chat" };
    }
  }

  const activeOrca = bots.find((b) => isOrcaCandidate(b) && !b.paused && !b.offline);
  if (activeOrca) {
    return { agent: activeOrca.name, reason: "active-orca-bot" };
  }

  const activeAny = bots.find((b) => !b.paused && !b.offline);
  const fallback = activeAny ?? bots[0]!;
  return { agent: fallback.name, reason: "first-agent" };
}

/** Parses a persisted recent-chat JSON payload from localStorage (returns null on invalid data). */
export function parseRecentChatRecord(raw: string | null | undefined): RecentChatRecord | null {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as { agent?: unknown; at?: unknown };
    if (typeof obj.agent !== "string") return null;
    const agent = obj.agent.trim();
    if (!agent || agent.length > 120) return null;
    const at = typeof obj.at === "number" && Number.isFinite(obj.at) && obj.at >= 0 ? obj.at : 0;
    return { agent, at };
  } catch {
    return null;
  }
}

/** Serializes a recent-chat record for localStorage persistence. */
export function serializeRecentChatRecord(record: RecentChatRecord): string {
  return JSON.stringify({ agent: record.agent.trim(), at: record.at });
}
