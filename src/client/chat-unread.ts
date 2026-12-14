// Client-side chat unread controller, Bot rail bottom-right speech bubble badge (Rail Option 1),
// and quiet 1-tap unread chip near the header/rail (Entry Option B).
// Strictly DOM-only (createElement / createElementNS + textContent — zero innerHTML).

import {
  EMPTY_CHAT_UNREAD,
  isChannelUnread,
  type ChatReadResponse,
  type ChatUnreadSummary,
  type LatestUnreadTarget,
} from "../shared/chat-unread";
import { apiGet, apiPost } from "./api";
import { $ } from "./dom";
import { t } from "./i18n";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Small crisp speech-bubble SVG glyph (zero innerHTML). */
export function createSpeechBubbleSvg(size = 9): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M2.6 3.2h10.8A1.6 1.6 0 0 1 15 4.8v5.6A1.6 1.6 0 0 1 13.4 12H7.4l-3.3 2.4V12H2.6A1.6 1.6 0 0 1 1 10.4V4.8a1.6 1.6 0 0 1 1.6-1.6Z",
  );
  path.setAttribute("fill", "currentColor");
  svg.appendChild(path);
  return svg;
}

/** Rail Option 1: small speech-bubble badge anchored at bottom-right of a Bot rail avatar. */
export function createUnreadBubbleBadge(): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "led-unread-bubble";
  badge.setAttribute("data-testid", "bot-unread-badge");
  badge.setAttribute("aria-hidden", "true");
  badge.appendChild(createSpeechBubbleSvg(8));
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
  onOpenLatest: (target: LatestUnreadTarget) => void;
  onChange: (summary: ChatUnreadSummary) => void;
}

export interface ChatUnreadController {
  getSummary: () => ChatUnreadSummary;
  refresh: (opts?: { sync?: boolean }) => Promise<ChatUnreadSummary>;
  noteChannelViewed: (channelKey: string) => void;
  markChannelRead: (channelKey: string, readAt?: number) => Promise<void>;
  refreshLocale: () => void;
}

export function createChatUnreadController(opts: ChatUnreadControllerOptions): ChatUnreadController {
  const bar = $("chatUnreadBar");
  const chip = $("chatUnreadChip") as HTMLButtonElement;
  let summary: ChatUnreadSummary = EMPTY_CHAT_UNREAD;
  let inFlight: Promise<ChatUnreadSummary> | null = null;
  let queuedSync: boolean | null = null;

  const renderChip = (): void => {
    const target = summary.latest;
    const count = summary.totalUnread;
    if (count <= 0 || !target || opts.isDemo()) {
      bar.hidden = true;
      delete chip.dataset.unreadCount;
      delete chip.dataset.latestAgent;
      delete chip.dataset.latestChannel;
      chip.replaceChildren();
      return;
    }

    const labelText = count === 1 ? t("chat.unreadChipOne") : t("chat.unreadChip", { n: count });
    const pill = document.createElement("span");
    pill.className = "cuc-pill";

    const iconWrap = document.createElement("span");
    iconWrap.className = "cuc-icon";
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.appendChild(createSpeechBubbleSvg(9));

    const label = document.createElement("span");
    label.className = "cuc-label";
    label.textContent = labelText;

    const chevron = document.createElement("span");
    chevron.className = "cuc-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "›";

    pill.append(iconWrap, label, chevron);
    chip.replaceChildren(pill);
    chip.dataset.unreadCount = String(count);
    chip.dataset.latestAgent = target.agent;
    chip.dataset.latestChannel = target.channelKey;
    chip.setAttribute("aria-label", t("chat.unreadChipAria", { n: count, agent: target.agent }));
    bar.hidden = false;
  };

  const applySummary = (next: ChatUnreadSummary): void => {
    summary = next;
    renderChip();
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

  chip.addEventListener("click", () => {
    const target = summary.latest;
    if (!target || summary.totalUnread <= 0) return;
    opts.onOpenLatest(target);
  });

  renderChip();

  return {
    getSummary: () => summary,
    refresh,
    noteChannelViewed,
    markChannelRead,
    refreshLocale: renderChip,
  };
}
