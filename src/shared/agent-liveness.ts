// Pure agent liveness classification & relative activity formatting shared by Bun server and browser client.
// Keep this file free of Node / DOM imports so both sides apply the exact same threshold and rules.

import type { BotStatus } from "./types";

export type AgentActivity = Partial<Pick<BotStatus,
  "lastActiveAt" | "liveness" | "paused" | "selfWorking" | "workerCount" | "inProgress" | "led"
>>;

/** A live turn or worker takes precedence over the age of the last recorded event. */
export function isAgentWorking(bot: AgentActivity | null | undefined): boolean {
  return !!bot && !bot.paused && (bot.selfWorking === true || (bot.workerCount ?? 0) > 0 ||
    (bot.inProgress ?? 0) > 0 || bot.led === "in-progress");
}

export function latestActivityAt(...times: (number | undefined)[]): number | undefined {
  let latest = 0;
  for (const at of times) {
    if (typeof at === "number" && Number.isFinite(at) && at > latest) latest = at;
  }
  return latest || undefined;
}

/**
 * Duration (in ms) after an agent's last recorded activity during which it is classified as
 * "active" (recently active). Beyond this threshold, it is classified as "idle" (no recent activity).
 * 15 minutes = 900,000 ms.
 */
export const AGENT_ACTIVE_WINDOW_MS = 15 * 60 * 1000;

/** Liveness classification derived from `lastActiveAt` and `AGENT_ACTIVE_WINDOW_MS`. */
export type AgentLiveness = "active" | "idle";

/** Path-free, secret-free liveness summary for one agent returned by `GET /api/inbox/health`. */
export interface AgentHealthEntry {
  agent: string;
  lastActiveAt: number;
  liveness: AgentLiveness;
  idleForMs: number;
}

/** Response shape for `GET /api/inbox/health` (Bearer auth). */
export interface InboxHealthResponse {
  ok: true;
  version: string;
  inboxPending: number;
  serverTime: number;
  activeThresholdMs: number;
  webhooks: {
    configured: number;
    failing: number;
  };
  agents: AgentHealthEntry[];
  /** Present when authenticated with a per-agent token (response is scoped to this agent only). */
  authenticatedAgent?: string;
}

/**
 * Classifies an agent's liveness from its last activity epoch ms:
 * - Returns `undefined` when `lastActiveAt` is missing or invalid (`<= 0`, NaN, non-finite).
 * - Returns `"active"` when `now - lastActiveAt <= thresholdMs` (including minor negative clock skew).
 * - Returns `"idle"` when `now - lastActiveAt > thresholdMs`.
 */
export function classifyAgentLiveness(
  lastActiveAt: number | null | undefined,
  now: number = Date.now(),
  thresholdMs: number = AGENT_ACTIVE_WINDOW_MS,
): AgentLiveness | undefined {
  if (typeof lastActiveAt !== "number" || !Number.isFinite(lastActiveAt) || lastActiveAt <= 0) {
    return undefined;
  }
  const safeNow = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const safeThreshold = typeof thresholdMs === "number" && Number.isFinite(thresholdMs) && thresholdMs >= 0
    ? thresholdMs
    : AGENT_ACTIVE_WINDOW_MS;
  return safeNow - lastActiveAt <= safeThreshold ? "active" : "idle";
}

/** Returns true when `lastActiveAt` falls within the active window (`AGENT_ACTIVE_WINDOW_MS`). */
export function isAgentRecentlyActive(
  lastActiveAt: number | null | undefined,
  now: number = Date.now(),
  thresholdMs: number = AGENT_ACTIVE_WINDOW_MS,
): boolean {
  return classifyAgentLiveness(lastActiveAt, now, thresholdMs) === "active";
}

export type RelativeActivityUnit = "just_now" | "minutes" | "hours" | "days";

/** Structured elapsed time since `lastActiveAt` for localized UI rendering (no hardcoded locale text). */
export function describeRelativeActivity(
  lastActiveAt: number,
  now: number = Date.now(),
): { unit: RelativeActivityUnit; count: number } {
  if (typeof lastActiveAt !== "number" || !Number.isFinite(lastActiveAt) || lastActiveAt <= 0) {
    return { unit: "just_now", count: 0 };
  }
  const diffMs = Math.max(0, (Number.isFinite(now) ? now : Date.now()) - lastActiveAt);
  if (diffMs < 60_000) return { unit: "just_now", count: 0 };
  if (diffMs < 3_600_000) return { unit: "minutes", count: Math.floor(diffMs / 60_000) };
  if (diffMs < 86_400_000) return { unit: "hours", count: Math.floor(diffMs / 3_600_000) };
  return { unit: "days", count: Math.floor(diffMs / 86_400_000) };
}
