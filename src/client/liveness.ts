// Client-side localized liveness presentation helpers (Item #421 U5).
// Uses shared classification rules from `src/shared/agent-liveness.ts` and never exposes raw keys.

import {
  classifyAgentLiveness,
  isAgentWorking,
  latestActivityAt,
  describeRelativeActivity,
  type AgentActivity,
  type AgentLiveness,
} from "../shared/agent-liveness";
import type { AgentThread } from "../shared/agent-chat";
import { t } from "./i18n";

/**
 * Returns the monotonically advancing reference clock (in epoch ms) adjusted by `clockOffsetMs`
 * (server-minus-client skew computed when `/api/queue` arrived; 0 on synchronized clocks).
 * Because this adds a fixed offset to `localNow`, elapsed time never rewinds or freezes.
 */
export function livenessReferenceNow(clockOffsetMs = 0, localNow: number = Date.now()): number {
  const base = typeof localNow === "number" && Number.isFinite(localNow) ? localNow : Date.now();
  const offset = typeof clockOffsetMs === "number" && Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0;
  return base + offset;
}

export function formatRelativeActivityTime(lastActiveAt: number, now: number): string {
  const { unit, count } = describeRelativeActivity(lastActiveAt, now);
  switch (unit) {
    case "just_now":
      return t("liveness.justNow");
    case "minutes":
      return t("liveness.minutesAgo", { n: count });
    case "hours":
      return t("liveness.hoursAgo", { n: count });
    case "days":
      return t("liveness.daysAgo", { n: count });
  }
}

export interface FormattedAgentLiveness {
  liveness: AgentLiveness;
  text: string;
}

export function formatAgentLiveness(
  bot: AgentActivity | null | undefined,
  clockOffsetMs = 0,
  localNow: number = Date.now(),
): FormattedAgentLiveness | null {
  if (!bot) return null;
  if (isAgentWorking(bot)) return { liveness: "active", text: t("liveness.working") };
  const now = livenessReferenceNow(clockOffsetMs, localNow);
  const hasTs = typeof bot.lastActiveAt === "number" && Number.isFinite(bot.lastActiveAt) && bot.lastActiveAt > 0;
  // Always re-evaluate against current reference time when `lastActiveAt` is present so an open
  // view transitions naturally from "active" to "idle" across the 15-minute threshold.
  const liveness = hasTs ? classifyAgentLiveness(bot.lastActiveAt, now) : bot.liveness;
  if (!liveness) return null;
  if (hasTs) {
    const time = formatRelativeActivityTime(bot.lastActiveAt!, now);
    return {
      liveness,
      text: liveness === "active" ? t("liveness.activeAt", { time }) : t("liveness.idleAt", { time }),
    };
  }
  return {
    liveness,
    text: liveness === "active" ? t("liveness.active") : t("liveness.idle"),
  };
}

export function formatThreadLiveness(
  bot: AgentActivity | undefined,
  thread: AgentThread | undefined,
  clockOffsetMs = 0,
  localNow = Date.now(),
): FormattedAgentLiveness | null {
  if (!thread) return formatAgentLiveness(bot, clockOffsetMs, localNow);
  const selected = thread.channels.find((ch) => ch.key === thread.selected);
  const working = thread.working || (selected?.state === "open" && selected.working);
  const inbox = selected?.source === "inbox";
  let lastActiveAt = latestActivityAt(bot?.lastActiveAt, thread.lastActiveAt, thread.recent?.at);
  let newestAt = 0;
  let newestConfirmed = true;
  for (const message of thread.messages) {
    const confirmed = message.role === "agent" || message.status === "demo" ||
      (!inbox && (message.status === "accepted" || message.status === "received"));
    const at = latestActivityAt(message.at, message.arrivedAt);
    if (at && at >= newestAt) {
      newestAt = at;
      newestConfirmed = confirmed;
    }
    if (confirmed) lastActiveAt = latestActivityAt(lastActiveAt, at);
  }
  // Channel ordering also includes queued or uncertain owner sends. Those cannot wake an agent.
  const channelAt = inbox ? selected.lastPollAt : newestConfirmed ? selected?.lastActivityAt : undefined;
  lastActiveAt = latestActivityAt(lastActiveAt, channelAt);
  return formatAgentLiveness({ ...bot, lastActiveAt, selfWorking: bot?.selfWorking || working }, clockOffsetMs, localNow);
}
