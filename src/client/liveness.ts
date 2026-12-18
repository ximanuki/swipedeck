// Client-side localized liveness presentation helpers (Item #421 U5).
// Uses shared classification rules from `src/shared/agent-liveness.ts` and never exposes raw keys.

import {
  classifyAgentLiveness,
  describeRelativeActivity,
  type AgentLiveness,
} from "../shared/agent-liveness";
import type { BotStatus } from "../shared/types";
import { t } from "./i18n";

/**
 * Picks a consistent "now" reference for relative activity labels: uses wall-clock time during
 * normal browsing, or the server's `fetchedAt` when the server clock differs by >= 60 s (e.g.
 * deterministic fake-clock tests or skewed client devices).
 */
export function livenessReferenceNow(fetchedAt?: number): number {
  const localNow = Date.now();
  if (typeof fetchedAt === "number" && Number.isFinite(fetchedAt) && fetchedAt > 0) {
    if (Math.abs(localNow - fetchedAt) >= 60_000) return fetchedAt;
  }
  return localNow;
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
  bot: Pick<BotStatus, "lastActiveAt" | "liveness"> | null | undefined,
  fetchedAt?: number,
): FormattedAgentLiveness | null {
  if (!bot) return null;
  const now = livenessReferenceNow(fetchedAt);
  const liveness = bot.liveness ?? classifyAgentLiveness(bot.lastActiveAt, now);
  if (!liveness) return null;
  const hasTs = typeof bot.lastActiveAt === "number" && Number.isFinite(bot.lastActiveAt) && bot.lastActiveAt > 0;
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
