// Zero-secret telemetry event log (~/.swipedeck/metrics-events.jsonl, mode 0600, size-rotated)
// and summary aggregator for GET /api/inbox/metrics.
//
// Security invariant: NEVER records message bodies, card titles, option labels, notes, URLs,
// filesystem paths, or tokens — only timestamps, enums, integer counts/sizes, booleans, and
// sanitized agent display names.

import { envValue } from "./brand-env";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizeAgentKey, sanitizeAgentName, writeFileAtomic } from "./inbox";
import { checkStatePath, resolveDataDir } from "./security";
import { RESOLUTION_HANDLINGS, type ActionOutcome, type ResolutionHandling } from "../shared/types";
import { cleanActionOutcome } from "./action-input";

export const METRICS_MAX_BYTES = 1024 * 1024; // 1 MiB
export const METRICS_MAX_EVENTS = 10_000;
export const METRICS_WINDOW_7D_MS = 7 * 24 * 3600_000;

export type MetricsWindow = "7d" | "all";
export const METRICS_WINDOWS: readonly MetricsWindow[] = ["7d", "all"];

export type MetricsSource = "orca" | "inbox";
export type MetricsGateOutcome = "pass" | "rejected" | "notice" | "skipped";
export type MetricsSettleKind = "answered" | "comment" | "clarify" | "expired" | "cancelled";
export type MetricsDeliveryMode = "immediate" | "batched" | "none";
export type MetricsTargetKind = "orca_chat" | "webhook" | "poll_read";
export type MetricsPollTool = "get_answer" | "list_asks" | "changes";

export type MetricsEvent =
  | {
      type: "card_created";
      at: number;
      source: MetricsSource;
      agent: string;
      cardChars: number;
      optionChars: number;
      templateId?: string;
      gateOutcome: MetricsGateOutcome;
    }
  | {
      type: "card_settled";
      at: number;
      source: MetricsSource;
      agent: string;
      kind: MetricsSettleKind;
      handling: ResolutionHandling;
      deliveryMode: MetricsDeliveryMode;
      actionId?: ActionOutcome["actionId"];
      actionStatus?: ActionOutcome["status"];
      actionReasonCode?: ActionOutcome["reasonCode"];
      durationMs?: number;
      wakeTriggered?: boolean;
    }
  | {
      type: "delivery_dispatched";
      at: number;
      targetKind: MetricsTargetKind;
      agent: string;
      batchSize: number;
      payloadBytes: number;
      firstAnsweredAt: number;
      deliveryLatencyMs: number;
      wakeTriggered: boolean;
    }
  | {
      type: "inbox_poll";
      at: number;
      agent: string;
      tool: MetricsPollTool;
      hit: boolean;
      responseBytes: number;
      readBackRecordOnly?: number;
    };

export interface MetricsSummaryResponse {
  ok: true;
  window: MetricsWindow;
  agent: string | null;
  generatedAt: number;
  counts: {
    created: number;
    settled: number;
    dispatched: number;
    polls: number;
  };
  actions: {
    totalAttempted: number;
    executedZeroWake: number;
    fallbackToWake: { total: number; preflight: number; error: number; byReasonCode: Record<string, number> };
    escalatedToWake: { total: number; byReasonCode: Record<string, number> };
    byActionId: Record<string, number>;
    zeroWakeActionRate: number | null;
  };
  settledByKind: Record<MetricsSettleKind, number>;
  settledByHandling: Record<ResolutionHandling, number>;
  deliveryByMode: Record<MetricsDeliveryMode, number>;
  polling: {
    total: number;
    hits: number;
    misses: number;
    missRate: number | null;
  };
  recordOnly: {
    total: number;
    readBack: number;
    readBackRate: number | null;
  };
  payloadBytes: {
    pollAvg: number | null;
    pollP50: number | null;
    pollP90: number | null;
    pollMax: number | null;
    dispatchAvg: number | null;
    dispatchMax: number | null;
  };
  byAgent: Record<
    string,
    {
      created: number;
      settled: number;
      recordOnly: number;
      recordOnlyReadBack: number;
      polls: number;
      pollMisses: number;
      pollAvgBytes: number | null;
    }
  >;
}

const SOURCES: readonly MetricsSource[] = ["orca", "inbox"];
const GATE_OUTCOMES: readonly MetricsGateOutcome[] = ["pass", "rejected", "notice", "skipped"];
const SETTLE_KINDS: readonly MetricsSettleKind[] = ["answered", "comment", "clarify", "expired", "cancelled"];
const HANDLINGS = RESOLUTION_HANDLINGS;
const DELIVERY_MODES: readonly MetricsDeliveryMode[] = ["immediate", "batched", "none"];
const TARGET_KINDS: readonly MetricsTargetKind[] = ["orca_chat", "webhook", "poll_read"];
const POLL_TOOLS: readonly MetricsPollTool[] = ["get_answer", "list_asks", "changes"];
const TEMPLATE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

function nonNegInt(n: unknown): number {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function roundRate(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Math.round(Math.min(1, Math.max(0, num / den)) * 10_000) / 10_000;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx]!;
}

function avg(nums: readonly number[]): number | null {
  if (nums.length === 0) return null;
  let sum = 0;
  for (const n of nums) sum += n;
  return Math.round(sum / nums.length);
}

function checkNoSymlinks(path: string): void {
  checkStatePath(path, "metrics store");
  for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) {
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    if (process.platform === "darwin" && (dir === "/tmp" || dir === "/var") && realpathSync(dir) === "/private" + dir) continue;
    throw new Error("metrics parent is a symlink");
  }
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new Error("metrics file is a symlink");
  if (st && !st.isFile()) throw new Error("metrics path is not a regular file");
}

function actionFields(outcome?: ActionOutcome) {
  if (!outcome) return {};
  return {
    actionId: outcome.actionId, actionStatus: outcome.status, durationMs: outcome.durationMs,
    ...(outcome.reasonCode ? { actionReasonCode: outcome.reasonCode } : {}),
    wakeTriggered: outcome.status !== "executed",
  };
}

function sanitizeEvent(raw: unknown): MetricsEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const at = typeof r.at === "number" && Number.isFinite(r.at) && r.at >= 0 ? Math.floor(r.at) : null;
  if (at === null) return null;
  const agent = sanitizeAgentName(r.agent, "Agent");

  switch (r.type) {
    case "card_created": {
      if (!SOURCES.includes(r.source as MetricsSource)) return null;
      if (!GATE_OUTCOMES.includes(r.gateOutcome as MetricsGateOutcome)) return null;
      const templateId = typeof r.templateId === "string" && TEMPLATE_ID_RE.test(r.templateId) ? r.templateId : undefined;
      return {
        type: "card_created",
        at,
        source: r.source as MetricsSource,
        agent,
        cardChars: nonNegInt(r.cardChars),
        optionChars: nonNegInt(r.optionChars),
        ...(templateId ? { templateId } : {}),
        gateOutcome: r.gateOutcome as MetricsGateOutcome,
      };
    }
    case "card_settled": {
      if (!SOURCES.includes(r.source as MetricsSource)) return null;
      if (!SETTLE_KINDS.includes(r.kind as MetricsSettleKind)) return null;
      if (!HANDLINGS.includes(r.handling as ResolutionHandling)) return null;
      if (!DELIVERY_MODES.includes(r.deliveryMode as MetricsDeliveryMode)) return null;
      return {
        type: "card_settled",
        at,
        source: r.source as MetricsSource,
        agent,
        kind: r.kind as MetricsSettleKind,
        handling: r.handling as ResolutionHandling,
        deliveryMode: r.deliveryMode as MetricsDeliveryMode,
        ...actionFields(cleanActionOutcome({ actionId: r.actionId, status: r.actionStatus, reasonCode: r.actionReasonCode, durationMs: r.durationMs })),
      };
    }
    case "delivery_dispatched": {
      if (!TARGET_KINDS.includes(r.targetKind as MetricsTargetKind)) return null;
      if (typeof r.wakeTriggered !== "boolean") return null;
      return {
        type: "delivery_dispatched",
        at,
        targetKind: r.targetKind as MetricsTargetKind,
        agent,
        batchSize: Math.max(1, nonNegInt(r.batchSize)),
        payloadBytes: nonNegInt(r.payloadBytes),
        firstAnsweredAt: nonNegInt(r.firstAnsweredAt),
        deliveryLatencyMs: nonNegInt(r.deliveryLatencyMs),
        wakeTriggered: r.wakeTriggered,
      };
    }
    case "inbox_poll": {
      if (!POLL_TOOLS.includes(r.tool as MetricsPollTool)) return null;
      if (typeof r.hit !== "boolean") return null;
      const readBackRecordOnly = nonNegInt(r.readBackRecordOnly);
      return {
        type: "inbox_poll",
        at,
        agent,
        tool: r.tool as MetricsPollTool,
        hit: r.hit,
        responseBytes: nonNegInt(r.responseBytes),
        ...(readBackRecordOnly > 0 ? { readBackRecordOnly } : {}),
      };
    }
    default:
      return null;
  }
}

export function resolveMetricsPath(opt: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (opt === null) return null;
  const p = opt ?? (envValue("METRICS_PATH", env)?.trim() || join(resolveDataDir(env), "metrics-events.jsonl"));
  return checkStatePath(p, "metrics store");
}

export interface MetricsStoreOptions {
  /** Path to metrics-events.jsonl; null = memory only. */
  path?: string | null;
  maxBytes?: number;
  maxEvents?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class MetricsStore {
  readonly path: string | null;
  readonly maxBytes: number;
  readonly maxEvents: number;
  private events: MetricsEvent[] = [];
  private approxBytes = 0;
  private readOnly = false;
  private now: () => number;
  private log: (msg: string) => void;

  constructor(opts: MetricsStoreOptions = {}) {
    this.path = resolveMetricsPath(opts.path);
    this.maxBytes = typeof opts.maxBytes === "number" && opts.maxBytes >= 512 ? Math.floor(opts.maxBytes) : METRICS_MAX_BYTES;
    this.maxEvents = typeof opts.maxEvents === "number" && opts.maxEvents >= 10 ? Math.floor(opts.maxEvents) : METRICS_MAX_EVENTS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    this.load();
  }

  private load(): void {
    if (!this.path || !existsSync(this.path)) return;
    try {
      checkNoSymlinks(this.path);
      const st = statSync(this.path);
      if ((st.mode & 0o077) !== 0) chmodSync(this.path, 0o600);
      const raw = readFileSync(this.path, "utf8");
      const loaded: MetricsEvent[] = [];
      let bytes = 0;
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = sanitizeEvent(JSON.parse(line));
          if (parsed) {
            loaded.push(parsed);
            bytes += Buffer.byteLength(JSON.stringify(parsed) + "\n", "utf8");
          }
        } catch {
          /* skip corrupt line */
        }
      }
      this.events = loaded;
      this.approxBytes = bytes;
      if (this.events.length > this.maxEvents || this.approxBytes > this.maxBytes) {
        this.rotateAndRewrite();
      }
    } catch (e) {
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`);
        this.log(`[metrics] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
      } catch {
        this.readOnly = true;
        this.log("[metrics] store unreadable and could not be moved aside; metrics stays in memory");
      }
    }
  }

  private rotateAndRewrite(): void {
    const targetBytes = Math.max(256, Math.floor(this.maxBytes * 0.8));
    const targetEvents = Math.max(5, Math.floor(this.maxEvents * 0.8));
    const lines = this.events.map((e) => JSON.stringify(e) + "\n");
    let bytes = lines.reduce((sum, l) => sum + Buffer.byteLength(l, "utf8"), 0);
    while (this.events.length > targetEvents || bytes > targetBytes) {
      if (this.events.length <= 1) break;
      const dropped = lines.shift()!;
      this.events.shift();
      bytes -= Buffer.byteLength(dropped, "utf8");
    }
    this.approxBytes = bytes;
    if (!this.path || this.readOnly) return;
    try {
      checkNoSymlinks(this.path);
      writeFileAtomic(this.path, lines.join(""));
    } catch (e) {
      this.log(`[metrics] rotate write failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  record(raw: MetricsEvent): void {
    const ev = sanitizeEvent(raw);
    if (!ev) return;
    const line = JSON.stringify(ev) + "\n";
    const lineBytes = Buffer.byteLength(line, "utf8");
    this.events.push(ev);
    this.approxBytes += lineBytes;

    if (this.events.length > this.maxEvents || this.approxBytes > this.maxBytes) {
      this.rotateAndRewrite();
      return;
    }

    if (!this.path || this.readOnly) return;
    try {
      checkNoSymlinks(this.path);
      if (!existsSync(this.path)) {
        const dir = dirname(this.path);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileAtomic(this.path, line);
      } else {
        const st = statSync(this.path);
        if (st.size + lineBytes > this.maxBytes) {
          this.rotateAndRewrite();
          return;
        }
        appendFileSync(this.path, line, { mode: 0o600 });
        chmodSync(this.path, 0o600);
      }
    } catch (e) {
      this.log(`[metrics] append failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  recordCardCreated(input: {
    source: MetricsSource;
    agent: string;
    cardChars: number;
    optionChars: number;
    templateId?: string;
    gateOutcome: MetricsGateOutcome;
    at?: number;
  }): void {
    this.record({
      type: "card_created",
      at: input.at ?? this.now(),
      source: input.source,
      agent: input.agent,
      cardChars: input.cardChars,
      optionChars: input.optionChars,
      ...(input.templateId ? { templateId: input.templateId } : {}),
      gateOutcome: input.gateOutcome,
    });
  }

  recordCardSettled(input: {
    source: MetricsSource;
    agent: string;
    kind: MetricsSettleKind;
    handling: ResolutionHandling;
    deliveryMode: MetricsDeliveryMode;
    actionOutcome?: ActionOutcome;
    at?: number;
  }): void {
    this.record({
      type: "card_settled",
      at: input.at ?? this.now(),
      source: input.source,
      agent: input.agent,
      kind: input.kind,
      handling: input.handling,
      deliveryMode: input.deliveryMode,
      ...actionFields(cleanActionOutcome(input.actionOutcome)),
    });
  }

  recordDeliveryDispatched(input: {
    targetKind: MetricsTargetKind;
    agent: string;
    batchSize: number;
    payloadBytes: number;
    firstAnsweredAt: number;
    deliveryLatencyMs: number;
    wakeTriggered: boolean;
    at?: number;
  }): void {
    this.record({
      type: "delivery_dispatched",
      at: input.at ?? this.now(),
      targetKind: input.targetKind,
      agent: input.agent,
      batchSize: input.batchSize,
      payloadBytes: input.payloadBytes,
      firstAnsweredAt: input.firstAnsweredAt,
      deliveryLatencyMs: input.deliveryLatencyMs,
      wakeTriggered: input.wakeTriggered,
    });
  }

  recordInboxPoll(input: {
    agent: string;
    tool: MetricsPollTool;
    hit: boolean;
    responseBytes: number;
    readBackRecordOnly?: number;
    at?: number;
  }): void {
    this.record({
      type: "inbox_poll",
      at: input.at ?? this.now(),
      agent: input.agent,
      tool: input.tool,
      hit: input.hit,
      responseBytes: input.responseBytes,
      ...(input.readBackRecordOnly && input.readBackRecordOnly > 0 ? { readBackRecordOnly: input.readBackRecordOnly } : {}),
    });
  }

  summarize(opts: { window?: MetricsWindow; agent?: string | null; now?: number } = {}): MetricsSummaryResponse {
    const window: MetricsWindow = opts.window ?? "7d";
    const generatedAt = opts.now ?? this.now();
    const cutoff = window === "7d" ? generatedAt - METRICS_WINDOW_7D_MS : 0;
    const rawAgent = typeof opts.agent === "string" && opts.agent.trim() ? opts.agent.trim() : null;
    const normAgent = rawAgent ? normalizeAgentKey(rawAgent) : null;

    const counts = { created: 0, settled: 0, dispatched: 0, polls: 0 };
    const settledByKind: Record<MetricsSettleKind, number> = {
      answered: 0,
      comment: 0,
      clarify: 0,
      expired: 0,
      cancelled: 0,
    };
    const settledByHandling: Record<ResolutionHandling, number> = {
      action_required: 0,
      record_only: 0,
      action_executed: 0,
    };
    const deliveryByMode: Record<MetricsDeliveryMode, number> = {
      immediate: 0,
      batched: 0,
      none: 0,
    };

    let pollHits = 0;
    let pollMisses = 0;
    let recordOnlyReadBack = 0;
    const pollSizes: number[] = [];
    const dispatchSizes: number[] = [];

    const agentMap = new Map<
      string,
      {
        created: number;
        settled: number;
        recordOnly: number;
        recordOnlyReadBack: number;
        polls: number;
        pollMisses: number;
        pollBytesSum: number;
      }
    >();

    const bucket = (name: string) => {
      let b = agentMap.get(name);
      if (!b) {
        b = { created: 0, settled: 0, recordOnly: 0, recordOnlyReadBack: 0, polls: 0, pollMisses: 0, pollBytesSum: 0 };
        agentMap.set(name, b);
      }
      return b;
    };

    const actions: MetricsSummaryResponse["actions"] = {
      totalAttempted: 0, executedZeroWake: 0, zeroWakeActionRate: null, byActionId: {},
      fallbackToWake: { total: 0, error: 0, preflight: 0, byReasonCode: {} },
      escalatedToWake: { total: 0, byReasonCode: {} },
    };
    let recordOnlyTotal = 0;

    for (const ev of this.events) {
      if (ev.at < cutoff) continue;
      if (normAgent && normalizeAgentKey(ev.agent) !== normAgent) continue;

      const b = bucket(ev.agent);
      switch (ev.type) {
        case "card_created":
          counts.created++;
          b.created++;
          break;
        case "card_settled":
          counts.settled++;
          settledByKind[ev.kind]++;
          settledByHandling[ev.handling]++;
          deliveryByMode[ev.deliveryMode]++;
          b.settled++;
          if (ev.actionId && ev.actionStatus) {
            actions.totalAttempted++;
            actions.byActionId[ev.actionId] = (actions.byActionId[ev.actionId] ?? 0) + 1;
            if (ev.actionStatus === "executed" && ev.wakeTriggered === false) actions.executedZeroWake++;
            else if (ev.actionReasonCode) {
              const group = ev.actionStatus === "escalated" ? actions.escalatedToWake : actions.fallbackToWake;
              group.total++;
              group.byReasonCode[ev.actionReasonCode] = (group.byReasonCode[ev.actionReasonCode] ?? 0) + 1;
              if (ev.actionStatus === "fallback_error") actions.fallbackToWake.error++;
              if (ev.actionStatus === "fallback_preflight") actions.fallbackToWake.preflight++;
            }
          }
          // Exclude cancelled asks (e.g. agent cancel_ask) from recordOnly completion/read-back denominators.
          if (ev.handling === "record_only" && ev.kind !== "cancelled") {
            recordOnlyTotal++;
            b.recordOnly++;
          }
          break;
        case "delivery_dispatched":
          counts.dispatched++;
          dispatchSizes.push(ev.payloadBytes);
          break;
        case "inbox_poll":
          counts.polls++;
          if (ev.hit) pollHits++;
          else {
            pollMisses++;
            b.pollMisses++;
          }
          pollSizes.push(ev.responseBytes);
          b.polls++;
          b.pollBytesSum += ev.responseBytes;
          if (ev.readBackRecordOnly && ev.readBackRecordOnly > 0) {
            recordOnlyReadBack += ev.readBackRecordOnly;
            b.recordOnlyReadBack += ev.readBackRecordOnly;
          }
          break;
      }
    }

    pollSizes.sort((a, b) => a - b);
    dispatchSizes.sort((a, b) => a - b);

    const byAgent: MetricsSummaryResponse["byAgent"] = {};
    for (const [name, b] of [...agentMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      byAgent[name] = {
        created: b.created,
        settled: b.settled,
        recordOnly: b.recordOnly,
        recordOnlyReadBack: Math.min(b.recordOnlyReadBack, b.recordOnly),
        polls: b.polls,
        pollMisses: b.pollMisses,
        pollAvgBytes: b.polls > 0 ? Math.round(b.pollBytesSum / b.polls) : null,
      };
    }

    const clampedReadBack = Math.min(recordOnlyReadBack, recordOnlyTotal);

    return {
      ok: true,
      window,
      agent: rawAgent,
      generatedAt,
      counts,
      actions: { ...actions, zeroWakeActionRate: roundRate(actions.executedZeroWake, actions.totalAttempted) },
      settledByKind,
      settledByHandling,
      deliveryByMode,
      polling: {
        total: counts.polls,
        hits: pollHits,
        misses: pollMisses,
        missRate: roundRate(pollMisses, counts.polls),
      },
      recordOnly: {
        total: recordOnlyTotal,
        readBack: clampedReadBack,
        readBackRate: roundRate(clampedReadBack, recordOnlyTotal),
      },
      payloadBytes: {
        pollAvg: avg(pollSizes),
        pollP50: percentile(pollSizes, 0.5),
        pollP90: percentile(pollSizes, 0.9),
        pollMax: pollSizes.length ? pollSizes[pollSizes.length - 1]! : null,
        dispatchAvg: avg(dispatchSizes),
        dispatchMax: dispatchSizes.length ? dispatchSizes[dispatchSizes.length - 1]! : null,
      },
      byAgent,
    };
  }

  get size(): number {
    return this.events.length;
  }
}
