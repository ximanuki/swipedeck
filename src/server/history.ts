// Answer history (`GET /api/history`): the owner's recent answers across every card source.
//
// - Orca (and demo) answers are recorded here when the deck sends them. Inbox answers are not copied:
//   the inbox store already keeps settled asks, so the feed reads them from there (InboxProvider).
// - Bounded (HISTORY_KEEP newest records). Persisted atomically to <data dir>/history.json (0600 in a
//   0700 directory) so Orca answers survive restarts like inbox ones; `path: null` keeps it in memory
//   (tests, SWIPEDECK_DEMO=1). An unreadable file is moved aside, or, when that fails too, left alone
//   and the history stays in memory only (never overwritten).
// - Idempotency: records carry the action's optional `requestId`, and `receipts` keep the outcome of
//   answers that are not history rows here (inbox answers, sends whose result is unknown). Both let
//   `findByRequestId` confirm an action after a server restart.

import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { REASON_JA } from "../shared/clarify";
import { cleanActionOutcome } from "./action-input";
import { OPTION_ON_SELECT_VALUES, REQUEST_ID_RE, RESOLUTION_HANDLINGS, type ActionKind, type DispatchResult, type HistoryKind, type HistoryRecord, type HistorySource, type OptionOnSelect, type RequestReceipt, type ResolutionHandling } from "../shared/types";
import { checkStatePath, resolveDataDir } from "./security";
import { CHAT_ATTACH_MAX_COUNT } from "../shared/agent-chat";
import { MAX_ANSWERS } from "../shared/answer";
import { sanitizeAttachmentList } from "./chat-attachments";
import { writeFileAtomic } from "./inbox";
import { sanitizeSnapshot } from "./history-detail";

export const HISTORY_KEEP = 500;
export const HISTORY_LIMIT_DEFAULT = 20;
export const HISTORY_LIMIT_MAX = 100;
export const HISTORY_SUMMARY_MAX = 200;

const SOURCES: readonly HistorySource[] = ["orca", "inbox", "sandbox"];
const KINDS: readonly HistoryKind[] = ["decide", "clarify", "comment", "cancelled"];

/** One line, control characters removed, at most HISTORY_SUMMARY_MAX chars. */
export function clipSummary(s: string): string {
  const line = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return line.length > HISTORY_SUMMARY_MAX ? `${line.slice(0, HISTORY_SUMMARY_MAX - 1)}…` : line;
}

/** `?limit=`: default 20, clamped to 1..100; anything unparsable is the default. */
export function parseHistoryLimit(raw: string | null): number {
  if (raw === null || raw.trim() === "") return HISTORY_LIMIT_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return HISTORY_LIMIT_DEFAULT;
  return Math.min(Math.max(1, Math.floor(n)), HISTORY_LIMIT_MAX);
}

export function resolveHistoryPath(opt: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (opt === null) return null;
  return checkStatePath(opt ?? join(resolveDataDir(env), "history.json"), "history store");
}

/** A summary for a clarify request: reason + unknown words. */
export function clarifySummary(reason: keyof typeof REASON_JA, unknownTerms: string[]): string {
  return `分からん: ${REASON_JA[reason]?.title ?? reason}${unknownTerms.length ? `（${unknownTerms.join("、")}）` : ""}`;
}

export type { RequestReceipt };

/** What `findByRequestId` knows about a key that survived in the history file. */
export interface PersistedOutcome {
  cardId: string;
  action: ActionKind;
  state: "sent" | "unknown_after_send";
  at: number;
  result?: DispatchResult;
}

const ACTIONS: readonly ActionKind[] = ["decide", "clarify", "comment"];
const RECEIPT_STATES: readonly RequestReceipt["state"][] = ["sent", "unknown_after_send"];
const EVENT_ID_RE = /^[a-zA-Z0-9_-]+$/;

function cleanResult(r: unknown): DispatchResult | undefined {
  if (!r || typeof r !== "object") return undefined;
  const x = r as Record<string, unknown>;
  if (typeof x.ok !== "boolean" || typeof x.sent !== "boolean" || typeof x.sandbox !== "boolean" || typeof x.message !== "string") return undefined;
  const handling = typeof x.handling === "string" && (RESOLUTION_HANDLINGS as readonly string[]).includes(x.handling) ? (x.handling as ResolutionHandling) : undefined;
  const onSelect = typeof x.onSelect === "string" && (OPTION_ON_SELECT_VALUES as readonly string[]).includes(x.onSelect) ? (x.onSelect as OptionOnSelect) : undefined;
  const actionOutcome = cleanActionOutcome(x.actionOutcome);
  return {
    ok: x.ok, sent: x.sent, sandbox: x.sandbox, message: actionOutcome ? "Answer saved" : x.message.slice(0, 300),
    ...(actionOutcome ? { actionOutcome, wakeTriggered: actionOutcome.status !== "executed" }
      : handling === "action_required" && x.wakeTriggered === true ? { wakeTriggered: true } : {}),
    ...(handling ? { handling } : {}), ...(onSelect ? { onSelect } : {}),
  };
}

function validReceipt(r: unknown): r is RequestReceipt {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    typeof x.requestId === "string" &&
    REQUEST_ID_RE.test(x.requestId) &&
    typeof x.cardId === "string" &&
    ACTIONS.includes(x.action as ActionKind) &&
    RECEIPT_STATES.includes(x.state as RequestReceipt["state"]) &&
    typeof x.at === "number" &&
    Number.isFinite(x.at)
  );
}

function validRecord(r: unknown): r is HistoryRecord {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    typeof x.cardId === "string" &&
    SOURCES.includes(x.source as HistorySource) &&
    KINDS.includes(x.kind as HistoryKind) &&
    typeof x.agent === "string" &&
    typeof x.title === "string" &&
    typeof x.summary === "string" &&
    Number.isInteger(x.itemNumber) &&
    typeof x.answeredAt === "number" &&
    Number.isFinite(x.answeredAt)
  );
}

export class HistoryStore {
  readonly path: string | null;
  private records: HistoryRecord[] = [];
  /** Newest first, at most HISTORY_KEEP. */
  private receipts: RequestReceipt[] = [];
  /** True when the file exists but could not be read or moved aside: memory only from then on. */
  readOnly = false;
  private log: (msg: string) => void;
  private now: () => number;

  constructor(opts: { path?: string | null; log?: (msg: string) => void; now?: () => number } = {}) {
    this.path = resolveHistoryPath(opts.path);
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.load();
  }

  private load(): void {
    if (!this.path || !existsSync(this.path)) return;
    try {
      if (lstatSync(this.path).isSymbolicLink()) throw new Error("history store is a symlink");
      const data = JSON.parse(readFileSync(this.path, "utf8")) as { items?: unknown[]; receipts?: unknown[] };
      this.records = (Array.isArray(data.items) ? data.items : []).filter(validRecord).map((r) => {
        const rec: HistoryRecord = { ...r, summary: clipSummary(r.summary) };
        if (rec.requestId !== undefined && (typeof rec.requestId !== "string" || !REQUEST_ID_RE.test(rec.requestId))) delete rec.requestId;
        const snap = sanitizeSnapshot(rec.snapshot);
        if (snap) rec.snapshot = snap;
        else delete rec.snapshot;
        const maxAtts = rec.kind === "decide" ? CHAT_ATTACH_MAX_COUNT * MAX_ANSWERS : CHAT_ATTACH_MAX_COUNT;
        const atts = sanitizeAttachmentList(rec.attachments, maxAtts);
        if (atts.length) rec.attachments = atts;
        else delete rec.attachments;
        const outcome = cleanActionOutcome(rec.actionOutcome);
        delete rec.actionOutcome;
        delete rec.wakeTriggered;
        if (outcome) {
          rec.actionOutcome = outcome;
          rec.wakeTriggered = outcome.status !== "executed";
        } else if (r.wakeTriggered === true && rec.handling === "action_required") {
          rec.wakeTriggered = true;
        }
        if (typeof rec.actionEventId !== "string" || !EVENT_ID_RE.test(rec.actionEventId)) delete rec.actionEventId;
        if (typeof rec.sentEventId !== "string" || !EVENT_ID_RE.test(rec.sentEventId)) delete rec.sentEventId;
        if (rec.handling !== undefined && !(RESOLUTION_HANDLINGS as readonly string[]).includes(rec.handling)) delete rec.handling;
        if (rec.onSelect !== undefined && !(OPTION_ON_SELECT_VALUES as readonly string[]).includes(rec.onSelect)) delete rec.onSelect;
        if (rec.readBackAt !== undefined && rec.readBackAt !== null && (typeof rec.readBackAt !== "number" || !Number.isFinite(rec.readBackAt))) delete rec.readBackAt;
        delete rec.hasDetail;
        return rec;
      });
      this.records.sort((a, b) => b.answeredAt - a.answeredAt);
      this.records = this.records.slice(0, HISTORY_KEEP);
      this.receipts = (Array.isArray(data.receipts) ? data.receipts : [])
        .filter(validReceipt)
        .map((r) => {
          const result = cleanResult(r.result);
          const sentEventId = typeof r.sentEventId === "string" && EVENT_ID_RE.test(r.sentEventId) ? r.sentEventId : undefined;
          return {
            requestId: r.requestId,
            cardId: r.cardId,
            action: r.action,
            state: r.state,
            at: r.at,
            ...(result ? { result } : {}),
            ...(sentEventId ? { sentEventId } : {}),
          };
        })
        .sort((a, b) => b.at - a.at)
        .slice(0, HISTORY_KEEP);
    } catch (e) {
      try {
        renameSync(this.path, `${this.path}.unreadable-${this.now()}`);
        this.log(`[history] store unreadable (${(e as Error).message.slice(0, 120)}); moved aside`);
      } catch {
        this.readOnly = true;
        this.log(`[history] store unreadable and could not be moved aside; history stays in memory`);
      }
    }
  }

  /** Records one answer (newest first). A failed write keeps the record in memory and is only logged. */
  add(r: Omit<HistoryRecord, "id" | "answeredAt" | "summary"> & { summary: string; answeredAt?: number }): HistoryRecord {
    const rec: HistoryRecord = { ...r, id: `${r.source}:${randomBytes(8).toString("hex")}`, summary: clipSummary(r.summary), answeredAt: r.answeredAt ?? this.now() };
    if (rec.requestId === undefined || !REQUEST_ID_RE.test(rec.requestId)) delete rec.requestId;
    if (typeof rec.sentEventId !== "string" || !EVENT_ID_RE.test(rec.sentEventId)) delete rec.sentEventId;
    const snap = sanitizeSnapshot(rec.snapshot);
    if (snap) rec.snapshot = snap;
    else delete rec.snapshot;
    const maxAtts = rec.kind === "decide" ? CHAT_ATTACH_MAX_COUNT * MAX_ANSWERS : CHAT_ATTACH_MAX_COUNT;
    const atts = sanitizeAttachmentList(rec.attachments, maxAtts);
    if (atts.length) rec.attachments = atts;
    else delete rec.attachments;
    delete rec.hasDetail;
    this.records.unshift(rec);
    if (this.records.length > HISTORY_KEEP) this.records.length = HISTORY_KEEP;
    this.persist();
    return rec;
  }

  /** Records the outcome of a `requestId` that has no history row of its own here. */
  addReceipt(r: Omit<RequestReceipt, "at"> & { at?: number }): void {
    if (!REQUEST_ID_RE.test(r.requestId)) return;
    const result = cleanResult(r.result);
    const sentEventId = typeof r.sentEventId === "string" && EVENT_ID_RE.test(r.sentEventId) ? r.sentEventId : undefined;
    const rec: RequestReceipt = {
      requestId: r.requestId,
      cardId: r.cardId,
      action: r.action,
      state: r.state,
      at: r.at ?? this.now(),
      ...(result ? { result } : {}),
      ...(sentEventId ? { sentEventId } : {}),
    };
    this.receipts = [rec, ...this.receipts.filter((x) => x.requestId !== r.requestId)].slice(0, HISTORY_KEEP);
    this.persist();
  }

  /** The persisted outcome of a `requestId` (receipt first, then a history row carrying it), or null. */
  findByRequestId(requestId: string): PersistedOutcome | null {
    if (!REQUEST_ID_RE.test(requestId)) return null;
    const receipt = this.receipts.find((r) => r.requestId === requestId);
    if (receipt) return { cardId: receipt.cardId, action: receipt.action, state: receipt.state, at: receipt.at, ...(receipt.result ? { result: receipt.result } : {}) };
    const rec = this.records.find((r) => r.requestId === requestId);
    if (!rec || !ACTIONS.includes(rec.kind as ActionKind)) return null;
    const sandbox = rec.source === "sandbox";
    return {
      cardId: rec.cardId,
      action: rec.kind as ActionKind,
      state: "sent",
      at: rec.answeredAt,
      result: {
        ok: true,
        sent: !sandbox,
        sandbox,
        ...(rec.handling ? { handling: rec.handling } : {}),
        ...(rec.actionOutcome ? { actionOutcome: rec.actionOutcome } : {}),
        ...(rec.wakeTriggered !== undefined ? { wakeTriggered: rec.wakeTriggered } : {}),
        ...(rec.onSelect ? { onSelect: rec.onSelect } : {}),
        message: sandbox ? "SANDBOX: 送信はシミュレーションのみ" : `${rec.agent} #${rec.itemNumber} への送信を確認しました`,
      },
    };
  }

  private persist(): void {
    if (!this.path || this.readOnly) return;
    try {
      const body: { v: 1; items: HistoryRecord[]; receipts?: RequestReceipt[] } = { v: 1, items: this.records };
      if (this.receipts.length) body.receipts = this.receipts;
      writeFileAtomic(this.path, JSON.stringify(body, null, 1) + "\n");
    } catch (e) {
      this.log(`[history] write failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  list(limit = HISTORY_LIMIT_DEFAULT): HistoryRecord[] {
    return this.records.slice(0, limit).map((r) => ({ ...r }));
  }

  listReceipts(limit = HISTORY_LIMIT_DEFAULT): RequestReceipt[] {
    return this.receipts.slice(0, limit).map((r) => ({ ...r }));
  }

  /** Returns one record by id (with snapshot when stored), or null. */
  getById(id: string): HistoryRecord | null {
    const found = this.records.find((r) => r.id === id);
    return found ? structuredClone(found) : null;
  }

  get size(): number {
    return this.records.length;
  }
}
