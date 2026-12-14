// Client-side chat unread controller and Bot rail bottom-right speech-bubble SVG mark
// (Rail Option 1: bare speech-bubble silhouette directly at avatar bottom-right, zero circular badge).
// Strictly DOM-only (createElement / createElementNS + textContent — zero innerHTML).

import {
  EMPTY_CHAT_UNREAD,
  isChannelUnread,
  type ChatReadResponse,
  type ChatUnreadSummary,
  type LatestUnreadTarget,
} from "../shared/chat-unread";
import { apiGet, apiPost } from "./api";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Bare speech-bubble SVG glyph (no outer circular badge).
 * Includes both rounded (standard/modern themes) and sharp angular (8-Bit / Terminal) paths;
 * CSS toggles the active silhouette and draws a background cutout stroke via `paint-order: stroke fill`.
 */
export function createSpeechBubbleSvg(size = 12): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  const roundPath = document.createElementNS(SVG_NS, "path");
  roundPath.setAttribute("class", "bubble-shape bubble-round");
  roundPath.setAttribute(
    "d",
    "M4.2 3.2h9.6A2.2 2.2 0 0 1 16 5.4v5.7a2.2 2.2 0 0 1-2.2 2.2H8.3l-3.4 2.5v-2.5H4.2A2.2 2.2 0 0 1 2 11.1V5.4a2.2 2.2 0 0 1 2.2-2.2Z",
  );

  const sharpPath = document.createElementNS(SVG_NS, "path");
  sharpPath.setAttribute("class", "bubble-shape bubble-sharp");
  sharpPath.setAttribute(
    "d",
    "M2 3h14v10H8l-3.5 3v-3H2V3Z",
  );

  svg.append(roundPath, sharpPath);
  return svg;
}

/** Rail Option 1: bare speech-bubble silhouette anchored at bottom-right of a Bot rail avatar. */
export function createUnreadBubbleBadge(): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "led-unread-bubble";
  badge.setAttribute("data-testid", "bot-unread-badge");
  badge.setAttribute("aria-hidden", "true");
  badge.appendChild(createSpeechBubbleSvg(12));
  return badge;
}

/** Optimistically removes one channel from a cached ChatUnreadSummary for zero-latency UI clear. */
function withoutChannel(summary: ChatUnreadSummary, channelKey: string): ChatUnreadSummary {
  if (!isChannelUnread(summary, channelKey)) return summary;
  const byChannel: ChatUnreadSummary["byChannel"] = {};
  for (const [k, v] of Object.entries(summary.byChannel)) {
    if (k !== channelKey) byChannel[k] = { ...v };
  }
  const byAgent: ChatUnreadSummary["byAgent"] = {};
  let totalUnread = 0;
  let latest: LatestUnreadTarget | null = null;

  for (const [agent, entry] of Object.entries(summary.byAgent)) {
    const remaining = entry.unreadChannels.filter((k) => k !== channelKey && byChannel[k]);
    if (!remaining.length) continue;
    remaining.sort((a, b) => (byChannel[b]!.latestAt - byChannel[a]!.latestAt) || a.localeCompare(b, "en"));
    let count = 0;
    for (const k of remaining) count += byChannel[k]!.unreadCount;
    const latestKey = remaining[0]!;
    const latestAt = byChannel[latestKey]!.latestAt;
    byAgent[agent] = {
      unreadCount: count,
      unreadChannels: remaining,
      latestChannelKey: latestKey,
      latestAt,
    };
    totalUnread += count;
    if (!latest || latestAt > latest.at) {
      latest = {
        agent,
        channelKey: latestKey,
        ...(summary.latest?.channelKey === latestKey && summary.latest.channelLabel
          ? { channelLabel: summary.latest.channelLabel }
          : {}),
        at: latestAt,
      };
    }
  }
  return { ok: true, totalUnread, byAgent, byChannel, latest };
}

export interface ChatUnreadControllerOptions {
  isDemo: () => boolean;
  onChange: (summary: ChatUnreadSummary) => void;
}

export interface ChatUnreadController {
  getSummary: () => ChatUnreadSummary;
  refresh: (opts?: { sync?: boolean }) => Promise<ChatUnreadSummary>;
  noteChannelViewed: (channelKey: string) => void;
  markChannelRead: (channelKey: string, readAt?: number) => Promise<void>;
}

export function createChatUnreadController(opts: ChatUnreadControllerOptions): ChatUnreadController {
  let summary: ChatUnreadSummary = EMPTY_CHAT_UNREAD;
  let inFlight: Promise<ChatUnreadSummary> | null = null;
  let queuedSync: boolean | null = null;

  const applySummary = (next: ChatUnreadSummary): void => {
    summary = next;
    opts.onChange(summary);
  };

  const refresh = async (reqOpts: { sync?: boolean } = {}): Promise<ChatUnreadSummary> => {
    if (opts.isDemo()) {
      if (summary.totalUnread > 0) applySummary(EMPTY_CHAT_UNREAD);
      return EMPTY_CHAT_UNREAD;
    }
    const wantSync = reqOpts.sync !== false;
    if (inFlight) {
      queuedSync = queuedSync === null ? wantSync : (queuedSync || wantSync);
      return inFlight;
    }
    const path = wantSync ? "/api/agent/unread" : "/api/agent/unread?sync=0";
    const promise = apiGet<ChatUnreadSummary>(path, { signal: AbortSignal.timeout?.(10_000) })
      .then((res) => {
        if (res && res.ok === true && typeof res.totalUnread === "number") {
          applySummary(res);
        }
        return summary;
      })
      .catch(() => summary)
      .finally(() => {
        if (inFlight === promise) inFlight = null;
        if (queuedSync !== null) {
          const nextSync = queuedSync;
          queuedSync = null;
          void refresh({ sync: nextSync });
        }
      });
    inFlight = promise;
    return promise;
  };

  const noteChannelViewed = (channelKey: string): void => {
    if (!channelKey || opts.isDemo()) return;
    if (isChannelUnread(summary, channelKey)) {
      applySummary(withoutChannel(summary, channelKey));
    }
    void refresh({ sync: false });
  };

  const markChannelRead = async (channelKey: string, readAt?: number): Promise<void> => {
    if (!channelKey || opts.isDemo()) return;
    if (isChannelUnread(summary, channelKey)) {
      applySummary(withoutChannel(summary, channelKey));
    }
    try {
      const payload = readAt !== undefined ? { channelKey, readAt } : { channelKey };
      const res = await apiPost<ChatReadResponse>("/api/agent/read", payload, { keepalive: false });
      if (res?.ok && res.unread) applySummary(res.unread);
    } catch {
      /* Next refresh will reconcile authoritative read state. */
    }
  };

  return {
    getSummary: () => summary,
    refresh,
    noteChannelViewed,
    markChannelRead,
  };
}
