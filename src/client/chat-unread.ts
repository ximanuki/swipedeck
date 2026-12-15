// Client-side chat unread controller and Bot rail bottom-right speech-bubble SVG mark
// (Approved Option B: rounded capsule outline + two tiny dots `••`, interior knocked out in
// background color so avatar letters never bleed through, plus sharp rectangular variant for
// 8-Bit / Terminal themes). Strictly DOM-only (createElement / createElementNS — zero innerHTML).

import {
  EMPTY_CHAT_UNREAD,
  formatUnreadBadge,
  isChannelUnread,
  type ChatReadResponse,
  type ChatUnreadSummary,
  type LatestUnreadTarget,
} from "../shared/chat-unread";
import { apiGet, apiPost } from "./api";

const SVG_NS = "http://www.w3.org/2000/svg";

const OPTION_B_ROUND_PATH =
  "M9.0 3.2H17.0A7.3 7.3 0 0 1 17.0 17.8H9.6C8.1 17.8 6.4 18.8 4.4 20.1C3.7 20.5 3.0 19.9 3.3 19.1C3.8 17.9 4.0 16.5 3.41 15.19A7.3 7.3 0 0 1 9.0 3.2Z";
const OPTION_B_SHARP_PATH = "M2.2 3.2H23.8V17.8H9.2L4.0 21.0V17.8H2.2V3.2Z";

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/**
 * Approved Option B speech-bubble SVG glyph:
 * - Outline-only rounded capsule with cute tail + interior background knock-out + soft outer cutout halo
 * - Two tiny centered dots (`••`) inside the capsule
 * - Sharp rectangular outline + two square pixel dots for 8-Bit / Terminal themes
 */
export function createSpeechBubbleSvg(width = 14.5, height = 13.5): SVGSVGElement {
  const svg = svgEl("svg", {
    class: "bb-svg bb-svg-b",
    viewBox: "0 0 26 24",
    width: String(width),
    height: String(height),
    fill: "none",
    "aria-hidden": "true",
  });

  // Standard / modern rounded capsule Option B
  const roundHalo = svgEl("path", {
    class: "bb-halo bubble-round",
    d: OPTION_B_ROUND_PATH,
    "stroke-width": "5.1",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  const roundStroke = svgEl("path", {
    class: "bb-stroke bubble-round",
    d: OPTION_B_ROUND_PATH,
    "stroke-width": "2.15",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  const roundDotL = svgEl("circle", {
    class: "bb-dot bubble-round",
    cx: "10.0",
    cy: "10.5",
    r: "1.45",
  });
  const roundDotR = svgEl("circle", {
    class: "bb-dot bubble-round",
    cx: "16.0",
    cy: "10.5",
    r: "1.45",
  });

  // Retro sharp-corner variant (8-Bit / Terminal): rectangular bubble outline + 2 square dots
  const sharpHalo = svgEl("path", {
    class: "bb-halo bubble-sharp",
    d: OPTION_B_SHARP_PATH,
    "stroke-width": "5.1",
    "stroke-linecap": "square",
    "stroke-linejoin": "miter",
  });
  const sharpStroke = svgEl("path", {
    class: "bb-stroke bubble-sharp",
    d: OPTION_B_SHARP_PATH,
    "stroke-width": "2.15",
    "stroke-linecap": "square",
    "stroke-linejoin": "miter",
  });
  const sharpDotL = svgEl("rect", {
    class: "bb-dot bubble-sharp",
    x: "8.6",
    y: "9.1",
    width: "2.8",
    height: "2.8",
  });
  const sharpDotR = svgEl("rect", {
    class: "bb-dot bubble-sharp",
    x: "14.6",
    y: "9.1",
    width: "2.8",
    height: "2.8",
  });

  svg.append(roundHalo, roundStroke, roundDotL, roundDotR, sharpHalo, sharpStroke, sharpDotL, sharpDotR);
  return svg;
}

/** Rail Option 1 + Option B glyph: outline-only capsule bubble with `••` anchored at avatar bottom-right. */
export function createUnreadBubbleBadge(): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "led-unread-bubble";
  badge.setAttribute("data-testid", "bot-unread-badge");
  badge.setAttribute("aria-hidden", "true");
  badge.appendChild(createSpeechBubbleSvg());
  return badge;
}

/** Compact high-contrast per-Bot unread count badge (`1`..`9+`) paired beside the rail speech bubble. */
export function createUnreadCountBadge(count: number): HTMLSpanElement {
  const text = formatUnreadBadge(count);
  const badge = document.createElement("span");
  badge.className = "led-unread-count";
  badge.setAttribute("data-testid", "bot-unread-count");
  badge.setAttribute("aria-hidden", "true");
  badge.dataset.count = String(Math.max(0, Math.floor(count)));
  if (text.length >= 2) badge.dataset.wide = "true";
  badge.textContent = text;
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
