// Shared Proposal B rail-motion classification and worker summary sanitization.
// Pure module (zero DOM / Node dependencies) used by both server and browser client.

import type { BotStatus, BotWorkerSummary } from "./types";

/** Orthogonal 4-state rail motion classification (Proposal B: solid ring + outer satellites). */
export type RailMotionKind = "idle" | "self" | "worker" | "both";

export interface ResolvedRailMotion {
  kind: RailMotionKind;
  selfWorking: boolean;
  workerCount: number;
  workers: BotWorkerSummary[];
  /** True whenever either the bot itself or at least one background worker is active. */
  working: boolean;
}

/** Fixed opposing satellite pair count for Proposal B (never crowds the 27px rail avatar). */
export const PROPOSAL_B_SATELLITE_DOTS = 2;

/** Maximum length for one displayed worker summary label. */
export const WORKER_LABEL_MAX = 96;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]+/g;
const LOCAL_PATH_RE = /(?:^|[\s([{"'`])(?:(?:\/(?:Users|home|var|tmp|etc|private|opt|Applications|Volumes|Library|System|root|mnt|srv)\/[^\s)\]}"'`,;]+)|(?:[A-Za-z]:\\[^\s)\]}"'`,;]+)|(?:~\/[^\s)\]}"'`,;]+))/g;
const SECRET_TOKEN_RE = /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|glpat|xoxb|xoxp|xoxa|xoxr|AIza|AKIA)[A-Za-z0-9_-]{8,}|(?:token|secret|apikey|api_key|password|passwd|auth)=[^\s&;]+)/gi;
const ORCA_PAIR_RE = /orca:\/\/pair\?[^\s)\]}"'`]+/gi;
const WORKER_STATE_RE = /^[a-z][a-z0-9_-]{0,23}$/i;

/**
 * Cleans a raw worker title/label so local filesystem paths, pairing codes, tokens,
 * control characters, and multiline noise are never exposed to the UI or public payloads.
 */
export function sanitizeWorkerLabel(raw: unknown, maxLen = WORKER_LABEL_MAX): string {
  if (typeof raw !== "string") return "";
  let s = raw
    .replace(CONTROL_CHARS_RE, " ")
    .replace(ORCA_PAIR_RE, " ")
    .replace(SECRET_TOKEN_RE, " ")
    .replace(LOCAL_PATH_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Strip leftover empty brackets or trailing punctuation left behind after path removal.
  s = s.replace(/\(\s*\)|\[\s*\]/g, "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (s.length <= maxLen) return s;
  return maxLen <= 1 ? s.slice(0, maxLen) : `${s.slice(0, maxLen - 1)}…`;
}

/** Normalizes, sanitizes, and deduplicates a list of worker summaries (never throws). */
export function normalizeWorkers(raw: unknown): BotWorkerSummary[] {
  if (!Array.isArray(raw)) return [];
  const out: BotWorkerSummary[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const rawNum = rec.itemNumber;
    const itemNumber = typeof rawNum === "number" && Number.isInteger(rawNum) && rawNum > 0 ? rawNum : undefined;
    const label = sanitizeWorkerLabel(rec.label) || (itemNumber !== undefined ? `#${itemNumber}` : "");
    if (!label) continue;
    const rawState = typeof rec.state === "string" ? rec.state.trim().toLowerCase() : "";
    const state = rawState && WORKER_STATE_RE.test(rawState) ? rawState : undefined;
    const key = `${itemNumber ?? ""}|${label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label,
      ...(itemNumber !== undefined ? { itemNumber } : {}),
      ...(state !== undefined ? { state } : {}),
    });
  }
  return out;
}

/**
 * Classifies a bot into Proposal B's 4 orthogonal states:
 * - paused / empty -> idle
 * - selfWorking && workerCount > 0 -> both
 * - selfWorking -> self
 * - workerCount > 0 -> worker
 * - otherwise -> idle
 *
 * Legacy payloads that omit `selfWorking` and `workerCount` (only providing `inProgress > 0`)
 * gracefully classify as `self` to preserve 100% backward compatibility.
 */
export function resolveBotMotion(
  bot: Pick<BotStatus, "paused" | "inProgress" | "selfWorking" | "workerCount" | "workers"> | null | undefined,
): ResolvedRailMotion {
  if (!bot || bot.paused === true) {
    return { kind: "idle", selfWorking: false, workerCount: 0, workers: [], working: false };
  }
  const workers = normalizeWorkers(bot.workers);
  const rawCount = typeof bot.workerCount === "number" && Number.isFinite(bot.workerCount) && bot.workerCount > 0
    ? Math.floor(bot.workerCount)
    : 0;
  const workerCount = Math.max(rawCount, workers.length);
  const hasExplicitSelf = typeof bot.selfWorking === "boolean";
  const legacyInProgress = typeof bot.inProgress === "number" && Number.isFinite(bot.inProgress) && bot.inProgress > 0;
  const selfWorking = hasExplicitSelf
    ? bot.selfWorking === true
    : (workerCount === 0 && legacyInProgress);
  const kind: RailMotionKind = selfWorking && workerCount > 0
    ? "both"
    : selfWorking
      ? "self"
      : workerCount > 0
        ? "worker"
        : "idle";
  return {
    kind,
    selfWorking,
    workerCount,
    workers,
    working: kind !== "idle",
  };
}

/** Merges two worker lists without duplicates while preserving order. */
export function mergeBotWorkers(
  a: readonly BotWorkerSummary[] | undefined,
  b: readonly BotWorkerSummary[] | undefined,
): BotWorkerSummary[] {
  return normalizeWorkers([...(a ?? []), ...(b ?? [])]);
}
