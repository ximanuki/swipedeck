// Pure data helpers for the conversation switcher (Option 1 + Destination Bar).
// Zero DOM dependencies so every sorting, shortening, time-formatting, and unread-divider
// invariant can be unit-tested deterministically.

import type { ChatChannel, ChatMessage } from "../shared/agent-chat";
import type { ChatUnreadSummary } from "../shared/chat-unread";

export interface ShortTitleParts {
  /** Compact 1-line title for the sheet row and destination bar. */
  title: string;
  /** Optional subtle item/issue number badge (e.g. "#404"). */
  tag?: string;
  /** Optional leading domain/project badge (e.g. "example.org"). */
  project?: string;
  /** Complete original title shown on long-press / full-title inspection. */
  fullTitle: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Derives a compact display title plus optional subtle tag/project badges while preserving the
 * verbatim original title for long-press inspection. Generic rules only (zero hardcoded bot names).
 */
export function parseShortTitle(
  rawTitle: string,
  opts: { agent?: string; home?: boolean; fallbackHome: string; fallbackDefault: string },
): ShortTitleParts {
  const original = rawTitle.trim();
  if (!original) {
    const fallback = opts.home ? opts.fallbackHome : opts.fallbackDefault;
    return { title: fallback, fullTitle: fallback };
  }
  let text = original;

  // Strip leading bracket status prefix like 【...】 only if meaningful text remains.
  const bracketStripped = text.replace(/^【[^】]{1,40}】\s*/, "").trim();
  if (bracketStripped) text = bracketStripped;

  // Strip leading "<agentName>: " when it repeats the current bot's own name.
  const agent = opts.agent?.trim();
  if (agent) {
    const agentRe = new RegExp(`^${escapeRegExp(agent)}:\\s+`, "i");
    const stripped = text.replace(agentRe, "").trim();
    if (stripped) text = stripped;
  }

  // Extract trailing item/issue badge like "(Item #404)", "(#404)", "（Alpha #404）".
  let tag: string | undefined;
  const tagMatch = text.match(/[（(](?:[A-Za-z][A-Za-z0-9_-]*\s+)?(?:Item\s+)?#(\d+)[）)]\s*$/);
  if (tagMatch && tagMatch.index !== undefined) {
    const before = text.slice(0, tagMatch.index).trim();
    if (before) {
      tag = "#" + tagMatch[1];
      text = before;
    }
  }

  // Extract leading domain-like project prefix like "example.org: ...".
  let project: string | undefined;
  const projMatch = text.match(/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z]{2,})+):\s+/i);
  if (projMatch) {
    const after = text.slice(projMatch[0].length).trim();
    if (after) {
      project = projMatch[1];
      text = after;
    }
  }

  // Strip generic leading request prefix if remainder is non-empty.
  const reqStripped = text.replace(/^オーナー依頼[：:]\s*/, "").trim();
  if (reqStripped) text = reqStripped;

  return {
    title: text || original,
    ...(tag ? { tag } : {}),
    ...(project ? { project } : {}),
    fullTitle: original,
  };
}

export interface SessionViewItem {
  channel: ChatChannel;
  short: ShortTitleParts;
  /** Compact badge shown on line 2 of the sheet row (project > tag > source if mixed). */
  rowBadge?: string;
  /** Compact tag shown before the title in the destination bar (tag only, subtle). */
  destTag?: string;
  /** True when the session is closed/offline and belongs in the collapsible closed section. */
  isClosed: boolean;
  /** Effective timestamp for newest-first sorting and relative time display. */
  activityAt: number;
  /** Unread message count for this channel (0 when read). */
  unreadCount: number;
  /** True when this channel is actively generating a reply. */
  working: boolean;
  /** True when this channel is the currently selected conversation. */
  isCurrent: boolean;
}

export interface SessionSwitcherModel {
  openCount: number;
  openUnreadConvs: number;
  home: SessionViewItem | null;
  recent: SessionViewItem[];
  closed: SessionViewItem[];
  current: SessionViewItem | null;
  /** Other conversations (excluding current) that have unread replies, newest first. */
  unreadOthers: SessionViewItem[];
  /** All items indexed by channel key for fast lookup. */
  byKey: Map<string, SessionViewItem>;
}

export function buildSessionSwitcherModel(input: {
  channels: readonly ChatChannel[];
  agent: string;
  selectedKey?: string;
  threadWorking?: boolean;
  unreadSummary?: ChatUnreadSummary;
  fallbackHome: string;
  fallbackDefault: string;
}): SessionSwitcherModel {
  const { channels, agent, selectedKey, threadWorking, unreadSummary, fallbackHome, fallbackDefault } = input;
  const mixed = new Set(channels.map((c) => c.source)).size > 1;
  const indexByKey = new Map<string, number>();
  channels.forEach((c, idx) => indexByKey.set(c.key, idx));

  const items: SessionViewItem[] = channels.map((c) => {
    const parsed = parseShortTitle(c.title, { agent, home: c.home, fallbackHome, fallbackDefault });
    // Keep identical titles in the same source distinguishable (matches existing invariant).
    const same = channels.filter((o) => o.title === c.title && o.source === c.source);
    let title = parsed.title;
    let fullTitle = parsed.fullTitle;
    if (same.length >= 2) {
      const order = same.map((o) => o.key).sort().indexOf(c.key) + 1;
      const disambig = c.home ? fallbackHome : String(order);
      title = `${title} · ${disambig}`;
      fullTitle = `${fullTitle} · ${disambig}`;
    }
    const sourceTag = mixed ? (c.source === "orca" ? "Orca" : c.source === "inbox" ? "Inbox" : undefined) : undefined;
    const rowBadge = parsed.project ?? parsed.tag ?? sourceTag;
    const destTag = parsed.tag ?? sourceTag;
    const unreadEntry = unreadSummary?.byChannel[c.key];
    const unreadCount = unreadEntry?.unreadCount ?? 0;
    const activityAt = Math.max(
      typeof c.lastActivityAt === "number" && Number.isFinite(c.lastActivityAt) ? c.lastActivityAt : 0,
      unreadEntry?.latestAt ?? 0,
    );
    const isClosed = c.state === "offline" || c.closed === true;
    const isCurrent = c.key === selectedKey;
    const working = !isClosed && (isCurrent ? Boolean(threadWorking || c.working) : Boolean(c.working));
    return {
      channel: c,
      short: { ...parsed, title, fullTitle },
      ...(rowBadge ? { rowBadge } : {}),
      ...(destTag ? { destTag } : {}),
      isClosed,
      activityAt,
      unreadCount,
      working,
      isCurrent,
    };
  });

  const byKey = new Map<string, SessionViewItem>();
  for (const item of items) byKey.set(item.channel.key, item);

  const openItems = items.filter((item) => !item.isClosed);
  const closedItems = items.filter((item) => item.isClosed);

  const byNewest = (a: SessionViewItem, b: SessionViewItem): number => {
    const diff = b.activityAt - a.activityAt;
    if (diff !== 0) return diff;
    return (indexByKey.get(a.channel.key) ?? 0) - (indexByKey.get(b.channel.key) ?? 0);
  };

  const home = openItems.find((item) => item.channel.home) ?? null;
  const recent = openItems.filter((item) => item !== home).sort(byNewest);
  const closed = closedItems.slice().sort(byNewest);
  const current = selectedKey ? byKey.get(selectedKey) ?? null : null;

  // Unread conversations other than the currently viewed one, newest unread reply first.
  const unreadOthers = items
    .filter((item) => item.unreadCount > 0 && item.channel.key !== selectedKey)
    .sort((a, b) => {
      const aUnreadAt = unreadSummary?.byChannel[a.channel.key]?.latestAt ?? a.activityAt;
      const bUnreadAt = unreadSummary?.byChannel[b.channel.key]?.latestAt ?? b.activityAt;
      if (bUnreadAt !== aUnreadAt) return bUnreadAt - aUnreadAt;
      return byNewest(a, b);
    });

  const openUnreadConvs = openItems.filter((item) => item.unreadCount > 0).length;

  return {
    openCount: openItems.length,
    openUnreadConvs,
    home,
    recent,
    closed,
    current,
    unreadOthers,
    byKey,
  };
}

export interface RelativeTimeLabels {
  now: string;
  min: (n: number) => string;
  yesterday: string;
  day: (n: number) => string;
}

/**
 * Formats a conversation's latest activity timestamp cleanly:
 * - < 1 min: "たった今" / "Just now"
 * - 1..59 min: "N分前" / "Nm"
 * - Same local day (>= 1h): "HH:MM"
 * - Previous local day: "昨日" / "Yesterday"
 * - 2..6 days ago: "N日前" / "Nd"
 * - >= 7 days ago: "M/D" (or "YYYY/M/D" if another year)
 */
export function formatSessionTime(
  at: number | undefined,
  now: number,
  labels: RelativeTimeLabels,
): string {
  if (!at || !Number.isFinite(at) || at <= 0) return "";
  const diffMs = Math.max(0, now - at);
  if (diffMs < 60_000) return labels.now;
  if (diffMs < 3_600_000) return labels.min(Math.floor(diffMs / 60_000));

  const d = new Date(at);
  const n = new Date(now);
  const startOfToday = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfTarget) / 86_400_000);

  if (dayDiff <= 0) {
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
  if (dayDiff === 1) return labels.yesterday;
  if (dayDiff < 7) return labels.day(dayDiff);
  if (d.getFullYear() === n.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * Returns the index in `messages` right before which the "ここから新着 N件" divider should appear.
 * Counts backwards over `role === "agent"` messages so owner sends never offset the unread mark.
 * Returns -1 when there is nothing to mark.
 */
export function findNewDividerIndex(
  messages: readonly Pick<ChatMessage, "role">[],
  unreadCount: number,
): number {
  const n = Math.floor(unreadCount);
  if (n <= 0 || !messages.length) return -1;
  let seenAgent = 0;
  let firstAgentIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role !== "agent") continue;
    firstAgentIdx = i;
    seenAgent += 1;
    if (seenAgent >= n) return i;
  }
  return firstAgentIdx;
}
