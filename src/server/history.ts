// Answer history (`GET /api/history`): the owner's recent answers across every card source.
//
// - Orca (and demo) answers are recorded here when the deck sends them. Inbox answers are not copied:
//   the inbox store already keeps settled asks, so the feed reads them from there (InboxProvider).
// - Bounded (HISTORY_KEEP newest records). Persisted atomically to <data dir>/history.json (0600 in a
//   0700 directory) so Orca answers survive restarts like inbox ones; `path: null` keeps it in memory
//   (tests, SWIPEDECK_DEMO=1). An unreadable file is moved aside, or, when that fails too, left alone
//   and the history stays in memory only (never overwritten).

import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { REASON_JA } from "../shared/clarify";
import type { HistoryKind, HistoryRecord, HistorySource } from "../shared/types";
import { checkStatePath, resolveDataDir } from "./security";
import { writeFileAtomic } from "./inbox";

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
      const data = JSON.parse(readFileSync(this.path, "utf8")) as { items?: unknown[] };
      this.records = (Array.isArray(data.items) ? data.items : []).filter(validRecord).map((r) => ({ ...r, summary: clipSummary(r.summary) }));
      this.records.sort((a, b) => b.answeredAt - a.answeredAt);
      this.records = this.records.slice(0, HISTORY_KEEP);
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
    this.records.unshift(rec);
    if (this.records.length > HISTORY_KEEP) this.records.length = HISTORY_KEEP;
    if (this.path && !this.readOnly) {
      try {
        writeFileAtomic(this.path, JSON.stringify({ v: 1, items: this.records }, null, 1) + "\n");
      } catch (e) {
        this.log(`[history] write failed: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    return rec;
  }

  list(limit = HISTORY_LIMIT_DEFAULT): HistoryRecord[] {
    return this.records.slice(0, limit).map((r) => ({ ...r }));
  }

  get size(): number {
    return this.records.length;
  }
}
