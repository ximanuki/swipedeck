// OutcomeStore: what happened to each owner action, keyed by its client-generated `requestId`.
//
// Lets an answer POST be retried safely and lets a client whose response was lost ask
// `GET /api/outcome` whether its action was delivered. Bounded (OUTCOME_MAX entries, oldest settled
// entries evicted first) and short-lived (OUTCOME_TTL_MS); the history file keeps the durable part
// (see HistoryStore.findByRequestId), so a confirmation survives a server restart too.

import type { ActionKind, DispatchResult } from "../shared/types";

export const OUTCOME_MAX = 500;
export const OUTCOME_TTL_MS = 30 * 60_000;

export type StoredOutcomeState = "inflight" | "sent" | "rejected" | "failed" | "unknown_after_send";

export interface OutcomeEntry {
  cardId: string;
  action: ActionKind;
  state: StoredOutcomeState;
  /** What the POST returned (sent). */
  result?: DispatchResult;
  /** HTTP status / error code / message of a refusal or failure. */
  status?: number;
  code?: string;
  message?: string;
  at: number;
  /** Settles with the same value / error the first request gets (inflight only). */
  inflightPromise?: Promise<unknown>;
}

export class OutcomeStore {
  private entries = new Map<string, OutcomeEntry>();
  readonly max: number;
  readonly ttlMs: number;
  private now: () => number;

  constructor(opts: { max?: number; ttlMs?: number; now?: () => number } = {}) {
    this.max = opts.max ?? OUTCOME_MAX;
    this.ttlMs = opts.ttlMs ?? OUTCOME_TTL_MS;
    this.now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  /** The live entry for a key (expired settled entries are dropped; in-flight ones never expire). */
  get(requestId: string): OutcomeEntry | undefined {
    const e = this.entries.get(requestId);
    if (!e) return undefined;
    if (e.state !== "inflight" && this.now() - e.at > this.ttlMs) {
      this.entries.delete(requestId);
      return undefined;
    }
    return e;
  }

  /** Stores (or replaces) an entry as the newest one, then trims to `max`. */
  set(requestId: string, entry: Omit<OutcomeEntry, "at"> & { at?: number }): OutcomeEntry {
    const e: OutcomeEntry = { ...entry, at: entry.at ?? this.now() };
    this.entries.delete(requestId);
    this.entries.set(requestId, e);
    this.trim();
    return e;
  }

  private trim(): void {
    if (this.entries.size <= this.max) return;
    const now = this.now();
    for (const [k, e] of this.entries) {
      if (e.state !== "inflight" && now - e.at > this.ttlMs) this.entries.delete(k);
    }
    // Oldest settled first; in-flight entries are only dropped when nothing else is left.
    for (const [k, e] of this.entries) {
      if (this.entries.size <= this.max) return;
      if (e.state !== "inflight") this.entries.delete(k);
    }
    for (const k of this.entries.keys()) {
      if (this.entries.size <= this.max) return;
      this.entries.delete(k);
    }
  }
}
