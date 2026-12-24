// Server-side Orca bot activity parser: separates "bot self working" from "background workers"
// using read-only `orca worktree ps --json` and `orca bot work list --bot <name> --json` outputs.
// Never exposes local paths, repo IDs, tool inputs, or secrets.

import { isValidBotName } from "../shared/bot-name";
import { normalizeWorkers, sanitizeWorkerLabel } from "../shared/rail-motion";
import type { BotWorkerSummary } from "../shared/types";

export interface RawWorktreePsAgent {
  orcaSessionId?: string | null;
  paneKey?: string | null;
  state?: string | null;
  updatedAt?: number | string | null;
  taskTitle?: string | null;
  displayName?: string | null;
  conversationName?: string | null;
  mainAgent?: { state?: string | null } | null;
}

export interface RawWorktreePsRow {
  worktreeId?: string | null;
  displayName?: string | null;
  branch?: string | null;
  bot?: string | null;
  botHome?: boolean | null;
  isArchived?: boolean | null;
  status?: string | null;
  sidebarStatus?: string | null;
  linkedItems?: Array<{ number?: number | null; title?: string | null }> | null;
  agents?: RawWorktreePsAgent[] | null;
}

export interface RawBotWorkItem {
  id?: string | null;
  title?: string | null;
  agent?: string | null;
  state?: string | null;
  dispatchId?: string | null;
  workspace?: string | { id?: string | null; name?: string | null } | null;
  itemNumber?: number | null;
}

export interface BotActivitySnapshot {
  selfWorking: boolean;
  workerCount: number;
  workers: BotWorkerSummary[];
}

interface TrackedWorker {
  summary: BotWorkerSummary;
  /** Internal deduplication keys (never exposed to clients). */
  keys: Set<string>;
  fromTitle: boolean;
}

export interface ParsedBotActivity {
  selfWorking: boolean;
  workers: TrackedWorker[];
}

export const EMPTY_BOT_ACTIVITY: Readonly<BotActivitySnapshot> = Object.freeze({
  selfWorking: false,
  workerCount: 0,
  workers: [],
});

const ACTIVE_STATES = new Set(["working", "running", "in_progress", "in-progress"]);

export function isWorkingState(state: unknown): boolean {
  if (typeof state !== "string") return false;
  return ACTIVE_STATES.has(state.trim().toLowerCase());
}

function positiveInt(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) return undefined;
  return v;
}

function extractItemNumberFromText(raw: unknown): number | undefined {
  if (typeof raw !== "string") return undefined;
  const m = /(?:^|[\s([#])#(\d{1,7})\b/.exec(raw);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function normKey(prefix: string, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  return clean ? `${prefix}:${clean}` : null;
}

function isAgentWorking(agent: RawWorktreePsAgent | null | undefined): boolean {
  if (!agent) return false;
  return isWorkingState(agent.state) || isWorkingState(agent.mainAgent?.state);
}

function pushTrackedWorker(list: TrackedWorker[], candidate: TrackedWorker): void {
  const existing = list.find((item) => {
    for (const k of candidate.keys) {
      if (item.keys.has(k)) return true;
    }
    return false;
  });
  if (!existing) {
    list.push(candidate);
    return;
  }
  for (const k of candidate.keys) existing.keys.add(k);
  if (candidate.summary.itemNumber !== undefined && existing.summary.itemNumber === undefined) {
    existing.summary.itemNumber = candidate.summary.itemNumber;
  }
  if (candidate.fromTitle && !existing.fromTitle && candidate.summary.label) {
    existing.summary.label = candidate.summary.label;
    existing.fromTitle = true;
  }
}

/** Per chat session in `orca worktree ps --json`: a mark that changes with the chat's state or last update. */
export function chatMarksOf(rows: readonly RawWorktreePsRow[]): Map<string, string> {
  const marks = new Map<string, string>();
  for (const row of rows) {
    for (const a of Array.isArray(row?.agents) ? row.agents : []) {
      if (typeof a?.orcaSessionId !== "string" || !a.orcaSessionId || a.updatedAt === undefined || a.updatedAt === null) continue;
      marks.set(a.orcaSessionId, `${a.state ?? ""}:${a.updatedAt}`);
    }
  }
  return marks;
}

/**
 * Parses `orca worktree ps --json` rows into per-bot `selfWorking` and deduplicated
 * background worker entries.
 * - `botHome === true` worktrees reflect the bot's own chat sessions (`selfWorking`).
 * - `botHome !== true` non-archived worktrees belonging to `bot` reflect spawned workers.
 */
export function parseWorktreePsActivity(rows: readonly RawWorktreePsRow[] | null | undefined): Map<string, ParsedBotActivity> {
  const map = new Map<string, ParsedBotActivity>();
  if (!Array.isArray(rows)) return map;

  const ensure = (botName: string): ParsedBotActivity => {
    let entry = map.get(botName);
    if (!entry) {
      entry = { selfWorking: false, workers: [] };
      map.set(botName, entry);
    }
    return entry;
  };

  for (const row of rows) {
    if (!row || row.isArchived === true) continue;
    const botName = typeof row.bot === "string" ? row.bot.trim() : "";
    if (!botName || !isValidBotName(botName)) continue;

    const entry = ensure(botName);
    const agents = Array.isArray(row.agents) ? row.agents : [];

    if (row.botHome === true) {
      const anyAgentWorking = agents.some(isAgentWorking);
      const statusWorking = agents.length === 0 && (isWorkingState(row.status) || isWorkingState(row.sidebarStatus));
      if (anyAgentWorking || statusWorking) entry.selfWorking = true;
      continue;
    }

    const workingAgents = agents.filter(isAgentWorking);
    const linked = Array.isArray(row.linkedItems) ? row.linkedItems : [];
    const linkedFirst = linked.find((it: { number?: number | null; title?: string | null } | null | undefined) => it && (positiveInt(it.number) || sanitizeWorkerLabel(it.title)));
    const rowItemNumber = positiveInt(linkedFirst?.number) ?? extractItemNumberFromText(row.displayName);
    const rowTitle = sanitizeWorkerLabel(linkedFirst?.title);
    const rowDisplay = sanitizeWorkerLabel(row.displayName);

    const rowKeys = [
      normKey("wt", row.worktreeId),
      normKey("ws", row.displayName),
      normKey("br", row.branch),
    ].filter((k): k is string => k !== null);

    if (workingAgents.length > 0) {
      const seenSessions = new Set<string>();
      for (const agent of workingAgents) {
        const sessionKey = normKey("sess", agent.orcaSessionId) ?? normKey("pane", agent.paneKey);
        if (sessionKey && seenSessions.has(sessionKey)) continue;
        if (sessionKey) seenSessions.add(sessionKey);

        const taskTitle = sanitizeWorkerLabel(agent.taskTitle);
        const convName = sanitizeWorkerLabel(agent.conversationName);
        const agentDisplay = sanitizeWorkerLabel(agent.displayName);
        const itemNumber =
          rowItemNumber ??
          extractItemNumberFromText(agent.taskTitle) ??
          extractItemNumberFromText(agent.conversationName);
        const label =
          taskTitle ||
          rowTitle ||
          rowDisplay ||
          convName ||
          agentDisplay ||
          (itemNumber !== undefined ? `#${itemNumber}` : "Worker");

        const keys = new Set<string>();
        if (sessionKey) keys.add(sessionKey);
        if (workingAgents.length === 1) {
          for (const k of rowKeys) keys.add(k);
        }
        const labelKey = normKey("lbl", label);
        if (labelKey) keys.add(labelKey);

        pushTrackedWorker(entry.workers, {
          summary: {
            label,
            ...(itemNumber !== undefined ? { itemNumber } : {}),
            state: "working",
          },
          keys,
          fromTitle: Boolean(taskTitle || rowTitle),
        });
      }
    } else if (isWorkingState(row.status) || isWorkingState(row.sidebarStatus)) {
      const label = rowTitle || rowDisplay || (rowItemNumber !== undefined ? `#${rowItemNumber}` : "Worker");
      const keys = new Set<string>(rowKeys);
      const labelKey = normKey("lbl", label);
      if (labelKey) keys.add(labelKey);
      pushTrackedWorker(entry.workers, {
        summary: {
          label,
          ...(rowItemNumber !== undefined ? { itemNumber: rowItemNumber } : {}),
          state: "working",
        },
        keys,
        fromTitle: Boolean(rowTitle),
      });
    }
  }

  return map;
}

/**
 * Merges `orca bot work list --bot <name> --json` items into the bot's parsed activity
 * without double-counting workers already seen in `worktree ps`.
 */
export function composeBotActivity(
  psActivity: ParsedBotActivity | undefined,
  workItems: readonly RawBotWorkItem[] | null | undefined,
  paused = false,
): BotActivitySnapshot {
  if (paused) return { selfWorking: false, workerCount: 0, workers: [] };

  const tracked: TrackedWorker[] = (psActivity?.workers ?? []).map((w) => ({
    summary: { ...w.summary },
    keys: new Set(w.keys),
    fromTitle: w.fromTitle,
  }));

  if (Array.isArray(workItems)) {
    for (const item of workItems) {
      if (!item || !isWorkingState(item.state)) continue;
      const title = sanitizeWorkerLabel(item.title);
      const wsName = typeof item.workspace === "string"
        ? item.workspace
        : typeof item.workspace?.name === "string"
          ? item.workspace.name
          : "";
      const wsId = typeof item.workspace === "object" && item.workspace ? item.workspace.id : null;
      const itemNumber = positiveInt(item.itemNumber) ?? extractItemNumberFromText(item.title);
      const label = title || sanitizeWorkerLabel(wsName) || (itemNumber !== undefined ? `#${itemNumber}` : "Worker");

      const keys = new Set<string>();
      for (const k of [
        normKey("id", item.id),
        normKey("disp", item.dispatchId),
        normKey("ws", wsName),
        normKey("wt", wsId),
        normKey("wt", wsName),
        normKey("lbl", label),
      ]) {
        if (k) keys.add(k);
      }

      pushTrackedWorker(tracked, {
        summary: {
          label,
          ...(itemNumber !== undefined ? { itemNumber } : {}),
          state: "working",
        },
        keys,
        fromTitle: Boolean(title),
      });
    }
  }

  const workers = normalizeWorkers(tracked.map((w) => w.summary));
  return {
    selfWorking: psActivity?.selfWorking === true,
    workerCount: workers.length,
    workers,
  };
}
