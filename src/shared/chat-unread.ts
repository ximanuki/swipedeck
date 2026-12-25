// Shared chat unread state, strict aggregation, and selection helpers (zero DOM / server deps).
// Strict invariant: only `role === "agent"` replies inside threads where the owner spoke from
// SWIPEDECK (`role === "owner"` row exists for that channel) count toward unread.

import type { ChatStatus } from "./agent-chat";

export const CHAT_CHANNEL_KEY_RE = /^[0-9a-f]{32}$/;
export const CHAT_READ_STATE_VERSION = 1;
export const CHAT_READ_STATE_MAX_ENTRIES = 500;
export const CHAT_READ_STATE_MAX_BYTES = 256 * 1024;

export interface ChatReadState {
  v: 1;
  readAt: Record<string, number>;
  readSeq?: Record<string, number>;
}

export interface ChatUnreadRow {
  id: string;
  agent: string;
  channel: string;
  title: string;
  role: "owner" | "agent";
  at: number;
  status: ChatStatus;
  /** When a reply dated back reached the ledger (server-only); unread uses the later time. */
  placedAt?: number;
  /** Server-only monotonic sequence number assigned to new agent replies. */
  seq?: number;
}

/** When a row became new to the owner: its time, or when it was placed if that is later. */
export function arrivedAt(row: Pick<ChatUnreadRow, "at" | "placedAt">): number {
  return typeof row.placedAt === "number" && Number.isFinite(row.placedAt) && row.placedAt > row.at ? row.placedAt : row.at;
}

/**
 * True when an agent reply is unread relative to the channel's read watermarks.
 * When `readSeq` is recorded for the channel, monotonic `row.seq > readSeq` decides (immune to
 * server wall-clock rollbacks); legacy v0.6.1 rows lacking `seq` (0) are treated as read.
 * Falls back to `arrivedAt(row) > readAt` only when `readSeq` has not been recorded yet.
 */
export function isReplyUnread(
  row: Pick<ChatUnreadRow, "at" | "placedAt" | "seq">,
  readAt: number,
  readSeq?: number,
): boolean {
  if (readSeq !== undefined && Number.isSafeInteger(readSeq) && readSeq >= 0) {
    const seq = typeof row.seq === "number" && Number.isSafeInteger(row.seq) && row.seq >= 1 ? row.seq : 0;
    return seq > readSeq;
  }
  const lastRead = typeof readAt === "number" && Number.isFinite(readAt) && readAt > 0 ? readAt : 0;
  return arrivedAt(row) > lastRead;
}

export interface AgentUnreadEntry {
  unreadCount: number;
  unreadChannels: string[];
  latestChannelKey: string;
  latestAt: number;
}

export interface ChannelUnreadEntry {
  unreadCount: number;
  latestAt: number;
  /** Plain-text opening of the newest unread reply, for notifications. Absent when it has no text. */
  excerpt?: string;
}

export interface LatestUnreadTarget {
  agent: string;
  channelKey: string;
  channelLabel?: string;
  at: number;
}

export interface ChatUnreadSummary {
  ok: true;
  totalUnread: number;
  byAgent: Record<string, AgentUnreadEntry>;
  byChannel: Record<string, ChannelUnreadEntry>;
  latest: LatestUnreadTarget | null;
  /** Current monotonic server reply counter when the chat log is healthy. */
  serverSeq?: number;
  /** Highest monotonic sequence number among unread agent replies per channel key, when available. */
  latestSeqByChannel?: Record<string, number>;
  /**
   * Newest message per agent in its SWIPEDECK chats (agent name as logged -> epoch ms): the bot's
   * newest reply (when it reached the owner, see `arrivedAt`) or the owner's own newest send,
   * whichever is later. Read or unread does not matter. Orders the Bot rail newest first.
   */
  lastAtByAgent?: Record<string, number>;
}

export interface ChatReadRequest {
  channelKey: string;
  readAt?: number;
}

export interface ChatReadResponse {
  ok: true;
  channelKey: string;
  readAt: number;
  unread: ChatUnreadSummary;
}

export const EMPTY_CHAT_UNREAD: ChatUnreadSummary = Object.freeze({
  ok: true,
  totalUnread: 0,
  byAgent: Object.freeze({}),
  byChannel: Object.freeze({}),
  latest: null,
});

export function isValidChannelKey(value: unknown): value is string {
  return typeof value === "string" && CHAT_CHANNEL_KEY_RE.test(value);
}

/** Latest valid timestamp in a list of chat rows (0 when empty). */
export function latestMessageAt(rows: readonly Pick<ChatUnreadRow, "at" | "placedAt">[]): number {
  let max = 0;
  for (const r of rows) {
    const at = arrivedAt(r);
    if (Number.isFinite(at) && at > max) max = at;
  }
  return max;
}

/**
 * Newest message per agent, under the same rule unread follows: only threads where the owner spoke
 * from SWIPEDECK count, so a conversation held elsewhere (for example on the PC) never moves a bot.
 * A bot's reply counts from when it reached the owner; the owner's own send counts from when it
 * was sent, so a conversation the owner just carried on also comes first.
 */
export function computeAgentLastAt(rows: readonly ChatUnreadRow[]): Record<string, number> {
  const ownerChannels = new Set<string>();
  for (const row of rows) {
    if (row.role === "owner" && isValidChannelKey(row.channel) && Number.isFinite(row.at)) ownerChannels.add(row.channel);
  }
  const newest = new Map<string, number>();
  for (const row of rows) {
    if (!ownerChannels.has(row.channel) || !Number.isFinite(row.at) || typeof row.agent !== "string" || !row.agent) continue;
    const at = row.role === "agent" ? arrivedAt(row) : row.at;
    if (!(at > 0)) continue;
    if (at > (newest.get(row.agent) ?? 0)) newest.set(row.agent, at);
  }
  // fromEntries defines own keys, so no agent name can reach the object's prototype.
  return Object.fromEntries(newest);
}

/**
 * Computes unread reply counts strictly for SWIPEDECK-initiated threads:
 * - A channel must contain at least one `role === "owner"` row.
 * - Only `role === "agent"` rows that arrived after `readAt[channel]` (default 0) are counted: `at`,
 *   or `placedAt` for a reply dated back (see `arrivedAt`).
 * - `totalUnread` and `byAgent[agent].unreadCount` are message counts (consistent with chip copy).
 */
export function computeChatUnread(
  rows: readonly ChatUnreadRow[],
  readAtMap: Readonly<Record<string, number>>,
  readSeqMap?: Readonly<Record<string, number>>,
): ChatUnreadSummary {
  const lastAtByAgent = computeAgentLastAt(rows);
  const ownerChannels = new Set<string>();
  const channelMeta = new Map<string, { agent: string; label?: string; labelAt: number }>();

  for (const row of rows) {
    if (!isValidChannelKey(row.channel) || !Number.isFinite(row.at)) continue;
    if (row.role === "owner") ownerChannels.add(row.channel);
    const trimmed = typeof row.title === "string" ? row.title.trim() : "";
    const prev = channelMeta.get(row.channel);
    if (!prev || row.at >= prev.labelAt) {
      channelMeta.set(row.channel, {
        agent: row.agent,
        label: trimmed || prev?.label,
        labelAt: row.at,
      });
    } else if (!prev.label && trimmed) {
      prev.label = trimmed;
    }
  }

  if (ownerChannels.size === 0) {
    return { ok: true, totalUnread: 0, byAgent: {}, byChannel: {}, latest: null, lastAtByAgent };
  }

  const byChannel: Record<string, ChannelUnreadEntry> = {};
  const latestSeqByChannel: Record<string, number> = {};
  let hasChannelSeq = false;
  const channelAgent = new Map<string, string>();

  for (const row of rows) {
    if (row.role !== "agent") continue;
    if (!ownerChannels.has(row.channel) || !Number.isFinite(row.at)) continue;
    if (!isReplyUnread(row, readAtMap[row.channel] ?? 0, readSeqMap?.[row.channel])) continue;
    const at = arrivedAt(row);
    const seq = typeof row.seq === "number" && Number.isSafeInteger(row.seq) && row.seq >= 1 ? row.seq : undefined;

    const existing = byChannel[row.channel];
    if (existing) {
      existing.unreadCount += 1;
      if (at > existing.latestAt) existing.latestAt = at;
    } else {
      byChannel[row.channel] = { unreadCount: 1, latestAt: at };
    }
    if (seq !== undefined) {
      hasChannelSeq = true;
      if (latestSeqByChannel[row.channel] === undefined || seq > latestSeqByChannel[row.channel]!) {
        latestSeqByChannel[row.channel] = seq;
      }
    }
    channelAgent.set(row.channel, row.agent);
  }

  const unreadChannelKeys = Object.keys(byChannel);
  if (unreadChannelKeys.length === 0) {
    return { ok: true, totalUnread: 0, byAgent: {}, byChannel: {}, latest: null, lastAtByAgent };
  }

  // Deterministic newest-first ordering (tie-break by channel key).
  unreadChannelKeys.sort((a, b) => {
    const diff = byChannel[b]!.latestAt - byChannel[a]!.latestAt;
    return diff !== 0 ? diff : a.localeCompare(b, "en");
  });

  const byAgent: Record<string, AgentUnreadEntry> = {};
  let totalUnread = 0;

  for (const chKey of unreadChannelKeys) {
    const entry = byChannel[chKey]!;
    const agent = channelAgent.get(chKey) ?? channelMeta.get(chKey)?.agent ?? "";
    if (!agent) continue;
    totalUnread += entry.unreadCount;
    const agg = byAgent[agent];
    if (agg) {
      agg.unreadCount += entry.unreadCount;
      agg.unreadChannels.push(chKey);
      if (entry.latestAt > agg.latestAt) {
        agg.latestAt = entry.latestAt;
        agg.latestChannelKey = chKey;
      }
    } else {
      byAgent[agent] = {
        unreadCount: entry.unreadCount,
        unreadChannels: [chKey],
        latestChannelKey: chKey,
        latestAt: entry.latestAt,
      };
    }
  }

  const topKey = unreadChannelKeys[0]!;
  const topEntry = byChannel[topKey]!;
  const topAgent = channelAgent.get(topKey) ?? channelMeta.get(topKey)?.agent ?? "";
  const topLabel = channelMeta.get(topKey)?.label;
  const latest: LatestUnreadTarget | null = topAgent
    ? {
        agent: topAgent,
        channelKey: topKey,
        ...(topLabel ? { channelLabel: topLabel } : {}),
        at: topEntry.latestAt,
      }
    : null;

  return {
    ok: true,
    totalUnread,
    byAgent,
    byChannel,
    latest,
    ...(hasChannelSeq ? { latestSeqByChannel } : {}),
    lastAtByAgent,
  };
}

/** Unread count for a single agent (0 when none). */
export function agentUnreadCount(summary: ChatUnreadSummary | null | undefined, agent: string): number {
  return summary?.byAgent[agent]?.unreadCount ?? 0;
}

/** Latest unread channel key for an agent, used to auto-open on rail tap. */
export function latestUnreadChannelForAgent(summary: ChatUnreadSummary | null | undefined, agent: string): string | undefined {
  return summary?.byAgent[agent]?.latestChannelKey;
}

/** True when a specific channel currently has unread agent replies. */
export function isChannelUnread(summary: ChatUnreadSummary | null | undefined, channelKey: string): boolean {
  return (summary?.byChannel[channelKey]?.unreadCount ?? 0) > 0;
}

/**
 * Unread channel keys for `agent` excluding the currently viewed `selectedChannel`.
 * When opening a bot with 1 unread session, auto-open marks it read so otherUnread is empty (no dot).
 * When opening a bot with >= 2 unread sessions, auto-open marks the latest read and the remaining
 * unread session(s) stay in otherUnread so the quiet `●` indicator appears until read.
 */
export function otherUnreadChannelsForAgent(
  summary: ChatUnreadSummary | null | undefined,
  agent: string,
  selectedChannel?: string,
): string[] {
  const channels = summary?.byAgent[agent]?.unreadChannels;
  if (!channels?.length) return [];
  if (!selectedChannel) return channels.length >= 2 ? channels.slice() : [];
  return channels.filter((key) => key !== selectedChannel);
}

/** True when the session switcher should show the quiet `●` dot for unread sessions. */
export function shouldShowSessionUnreadDot(
  summary: ChatUnreadSummary | null | undefined,
  agent: string,
  selectedChannel?: string,
): boolean {
  return otherUnreadChannelsForAgent(summary, agent, selectedChannel).length > 0;
}

/** Stable comparison signature to detect real unread state transitions. */
export function chatUnreadSignature(summary: ChatUnreadSummary): string {
  const channels = Object.keys(summary.byChannel)
    .sort()
    .map((k) => `${k}:${summary.byChannel[k]!.unreadCount}:${summary.byChannel[k]!.latestAt}`);
  const last = Object.keys(summary.lastAtByAgent ?? {})
    .sort()
    .map((agent) => `${agent}:${summary.lastAtByAgent![agent]}`);
  return `${summary.totalUnread}|${summary.latest?.channelKey ?? ""}|${channels.join(",")}|${last.join(",")}`;
}
