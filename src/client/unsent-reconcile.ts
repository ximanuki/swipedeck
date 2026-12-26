// Reconciles persisted outbox journal entries against GET /api/outcome, GET /api/queue,
// and (only when needed) GET /api/history.
//
// Core safety invariants:
// - NEVER auto-resends anything.
// - NEVER mutates storage directly; caller removes ONLY server-confirmed `sent` entries after
//   reconciliation finishes, so a crash mid-reconcile cannot lose records.
// - NEVER asserts "unsent" when delivery cannot be proved:
//   * `likely_unsent` is ONLY used when `phase === "pending"` AND the same ask is still waiting.
//   * `sending`/`verifying` entries with an `unknown` outcome ALWAYS report `unknown_delivery`,
//     even if the card is still in the queue (OutcomeStore has a 30-minute TTL).
//   * `expired_rejected` ("not sent") is ONLY used when the server returned `rejected(expired_*)`;
//     a missing card whose `expiresAt <= now` reports `expired_unconfirmed`.
//   * Absence from `/api/history` (capped at 500 rows) is NEVER treated as proof of unsent.

import type { Card, HistoryRecord, HistoryResponse, OutcomeResponse } from "../shared/types";
import { ApiError } from "./api";
import { askIdOf, UNSENT_NO_BC_GRACE_MS, type UnsentRecord } from "./unsent-journal";

export type ReconciledStatus =
  | "likely_unsent"
  | "inflight"
  | "unknown_delivery"
  | "expired_rejected"
  | "expired_unconfirmed"
  | "question_changed"
  | "already_resolved"
  | "not_in_queue"
  | "unreachable";

export interface ReconciledItem {
  record: UnsentRecord;
  status: ReconciledStatus;
  /** True when the live queue currently holds this card (matching ask for likely_unsent, or new ask for question_changed). */
  canOpenCard: boolean;
  /** The live card's eventId when canOpenCard is true (for focusAsk). */
  liveEventId?: string;
}

export interface PeerProbeResult {
  supported: boolean;
  aliveTabs: ReadonlySet<string>;
  activeRequestIds: ReadonlySet<string>;
}

export interface QueueSnapshot {
  ok: boolean;
  cards: readonly Card[];
  errors: readonly string[];
  demoMode?: boolean;
}

export interface ReconcileInput {
  records: readonly UnsentRecord[];
  ownTabId: string;
  ownActiveRequestIds: ReadonlySet<string>;
  peer: PeerProbeResult;
  queue: QueueSnapshot;
  fetchOutcome: (requestId: string) => Promise<OutcomeResponse>;
  fetchHistory?: () => Promise<HistoryResponse>;
  now?: () => number;
}

export interface ReconcileResult {
  items: ReconciledItem[];
  /** Entries confirmed `sent` by the server; safe for the caller to remove from storage. */
  confirmedSent: UnsentRecord[];
  /** True when reconciliation stopped due to 401/403 (non-csrf) auth failure. */
  authBlocked: boolean;
  /** True when skipped because demoMode is active. */
  skippedDemo: boolean;
}

function isAuthError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || (err.status === 403 && err.code !== "csrf"));
}

function isExpiredCode(code: string | undefined): boolean {
  return typeof code === "string" && /^expired_/i.test(code);
}

/** True when a live card carries the exact same ask as the journaled record. */
export function matchesLiveAsk(rec: UnsentRecord, card: Pick<Card, "id" | "eventId">): boolean {
  if (card.id !== rec.cardId) return false;
  if (rec.askEventId !== undefined) return (card.eventId ?? undefined) === rec.askEventId;
  if (rec.askId !== undefined) return askIdOf(card.id) === rec.askId;
  return !card.eventId;
}

/** True when a record should be skipped because this tab or a live peer tab still owns it. */
export function isActiveInAnyTab(
  rec: UnsentRecord,
  ownTabId: string,
  ownActiveRequestIds: ReadonlySet<string>,
  peer: PeerProbeResult,
  now: number,
): boolean {
  if (ownActiveRequestIds.has(rec.requestId)) return true;
  if (peer.supported) {
    if (peer.activeRequestIds.has(rec.requestId)) return true;
    if (rec.tabId !== ownTabId && peer.aliveTabs.has(rec.tabId) && rec.phase === "pending" && now < rec.deadline + UNSENT_NO_BC_GRACE_MS) {
      return true;
    }
    return false;
  }
  // Without BroadcastChannel, wait until another tab's undo window + 1s grace has elapsed.
  if (rec.tabId !== ownTabId && rec.phase === "pending" && now < rec.deadline + UNSENT_NO_BC_GRACE_MS) {
    return true;
  }
  return false;
}

function findHistoryMatch(rec: UnsentRecord, history: readonly HistoryRecord[]): HistoryRecord | undefined {
  const byReq = history.find((h) => h.requestId && h.requestId === rec.requestId);
  if (byReq) return byReq;
  // Only sources whose cardId uniquely identifies a single question (inbox:<askId>) may match
  // by cardId + timestamp. Sources that reuse cardId across questions on one item (e.g. Orca)
  // must never infer already_resolved from a prior question's history entry.
  if (rec.source === "inbox") {
    return history.find((h) => h.cardId === rec.cardId && h.kind !== "cancelled" && h.answeredAt >= rec.createdAt);
  }
  return undefined;
}

export async function reconcileUnsentRecords(input: ReconcileInput): Promise<ReconcileResult> {
  if (input.queue.demoMode === true) {
    return { items: [], confirmedSent: [], authBlocked: false, skippedDemo: true };
  }
  const now = (input.now ?? Date.now)();
  const candidates = input.records.filter(
    (rec) => !isActiveInAnyTab(rec, input.ownTabId, input.ownActiveRequestIds, input.peer, now),
  );
  if (candidates.length === 0) {
    return { items: [], confirmedSent: [], authBlocked: false, skippedDemo: false };
  }

  const cardsById = new Map<string, Card>();
  for (const c of input.queue.cards) cardsById.set(c.id, c);

  let historyLoaded = false;
  let historyItems: HistoryRecord[] = [];
  const loadHistoryOnce = async (): Promise<{ ok: true; items: readonly HistoryRecord[] } | { ok: false; authBlocked: boolean }> => {
    if (historyLoaded) return { ok: true, items: historyItems };
    if (!input.fetchHistory) {
      historyLoaded = true;
      return { ok: true, items: historyItems };
    }
    try {
      const res = await input.fetchHistory();
      historyLoaded = true;
      if (Array.isArray(res.items)) historyItems = res.items;
      return { ok: true, items: historyItems };
    } catch (err) {
      if (isAuthError(err)) {
        return { ok: false, authBlocked: true };
      }
      historyLoaded = true;
      /* history lookup is best-effort for non-auth failures; never used as proof of unsent */
      return { ok: false, authBlocked: false };
    }
  };

  const items: ReconciledItem[] = [];
  const confirmedSent: UnsentRecord[] = [];

  for (const rec of candidates) {
    let outcome: OutcomeResponse;
    try {
      outcome = await input.fetchOutcome(rec.requestId);
    } catch (err) {
      if (isAuthError(err)) {
        return { items: [], confirmedSent: [], authBlocked: true, skippedDemo: false };
      }
      items.push({ record: rec, status: "unreachable", canOpenCard: false });
      continue;
    }

    if (outcome.state === "sent") {
      confirmedSent.push(rec);
      continue;
    }

    if (outcome.state === "inflight") {
      items.push({ record: rec, status: "inflight", canOpenCard: false });
      continue;
    }

    if (outcome.state === "unknown_after_send") {
      items.push({ record: rec, status: "unknown_delivery", canOpenCard: false });
      continue;
    }

    const liveCard = input.queue.ok ? cardsById.get(rec.cardId) : undefined;

    if (outcome.state === "rejected") {
      const code = outcome.code ?? "";
      if (isExpiredCode(code)) {
        items.push({ record: rec, status: "expired_rejected", canOpenCard: false });
        continue;
      }
      if (code === "stale_target" || code === "target_mismatch") {
        items.push({
          record: rec,
          status: "question_changed",
          canOpenCard: Boolean(liveCard),
          ...(liveCard?.eventId ? { liveEventId: liveCard.eventId } : {}),
        });
        continue;
      }
      if (code === "already_sending") {
        items.push({ record: rec, status: "inflight", canOpenCard: false });
        continue;
      }
      if (code === "already_resolved") {
        items.push({ record: rec, status: "already_resolved", canOpenCard: false });
        continue;
      }
      if (code === "unknown_card") {
        const histRes = await loadHistoryOnce();
        if (!histRes.ok && histRes.authBlocked) {
          return { items: [], confirmedSent: [], authBlocked: true, skippedDemo: false };
        }
        const match = histRes.ok ? findHistoryMatch(rec, histRes.items) : undefined;
        items.push({
          record: rec,
          status: match ? "already_resolved" : "not_in_queue",
          canOpenCard: false,
        });
        continue;
      }
      items.push({ record: rec, status: "unknown_delivery", canOpenCard: false });
      continue;
    }

    // outcome.state === "unknown" || outcome.state === "failed"
    if (!input.queue.ok) {
      items.push({ record: rec, status: "unreachable", canOpenCard: false });
      continue;
    }

    if (liveCard) {
      if (matchesLiveAsk(rec, liveCard)) {
        // OutcomeStore TTL is 30 min: sending/verifying entries must NEVER be asserted as unsent.
        if (rec.phase === "pending") {
          items.push({
            record: rec,
            status: "likely_unsent",
            canOpenCard: true,
            ...(liveCard.eventId ? { liveEventId: liveCard.eventId } : {}),
          });
        } else {
          items.push({ record: rec, status: "unknown_delivery", canOpenCard: false });
        }
      } else if (rec.phase === "pending") {
        items.push({
          record: rec,
          status: "question_changed",
          canOpenCard: true,
          ...(liveCard.eventId ? { liveEventId: liveCard.eventId } : {}),
        });
      } else {
        // Sending/verifying entry whose card now has a different ask: do not assert "not sent".
        items.push({ record: rec, status: "unknown_delivery", canOpenCard: false });
      }
      continue;
    }

    // Card is absent from the queue.
    // A degraded/partial queue read cannot prove the card left the queue.
    if (input.queue.errors.length > 0) {
      items.push({ record: rec, status: "unreachable", canOpenCard: false });
      continue;
    }

    const histRes = await loadHistoryOnce();
    if (!histRes.ok && histRes.authBlocked) {
      return { items: [], confirmedSent: [], authBlocked: true, skippedDemo: false };
    }
    const match = histRes.ok ? findHistoryMatch(rec, histRes.items) : undefined;
    if (match) {
      if (match.requestId === rec.requestId) {
        confirmedSent.push(rec);
      } else {
        items.push({ record: rec, status: "already_resolved", canOpenCard: false });
      }
      continue;
    }

    // Not in queue and not found in history (which is capped at 500 items):
    // NEVER treat absence from history as evidence that the answer was not sent.
    if (rec.expiresAt !== undefined && rec.expiresAt <= now) {
      // Without server-side rejected(expired_*), the answer might have landed before the deadline.
      items.push({ record: rec, status: "expired_unconfirmed", canOpenCard: false });
      continue;
    }

    if (rec.phase === "sending" || rec.phase === "verifying") {
      items.push({ record: rec, status: "unknown_delivery", canOpenCard: false });
      continue;
    }

    items.push({ record: rec, status: "not_in_queue", canOpenCard: false });
  }

  return { items, confirmedSent, authBlocked: false, skippedDemo: false };
}

/**
 * Re-checks a single inflight record using GET /api/outcome ONLY (never calls POST or /api/queue).
 */
export async function recheckInflightOutcome(
  rec: UnsentRecord,
  fetchOutcome: (requestId: string) => Promise<OutcomeResponse>,
): Promise<
  | { kind: "sent" }
  | { kind: "auth_blocked" }
  | { kind: "status"; status: ReconciledStatus }
> {
  let outcome: OutcomeResponse;
  try {
    outcome = await fetchOutcome(rec.requestId);
  } catch (err) {
    if (isAuthError(err)) return { kind: "auth_blocked" };
    return { kind: "status", status: "unreachable" };
  }
  switch (outcome.state) {
    case "sent":
      return { kind: "sent" };
    case "inflight":
      return { kind: "status", status: "inflight" };
    case "unknown_after_send":
      return { kind: "status", status: "unknown_delivery" };
    case "rejected":
      if (isExpiredCode(outcome.code)) return { kind: "status", status: "expired_rejected" };
      if (outcome.code === "stale_target" || outcome.code === "target_mismatch") return { kind: "status", status: "question_changed" };
      if (outcome.code === "already_sending") return { kind: "status", status: "inflight" };
      if (outcome.code === "already_resolved") return { kind: "status", status: "already_resolved" };
      if (outcome.code === "unknown_card") return { kind: "status", status: "not_in_queue" };
      return { kind: "status", status: "unknown_delivery" };
    case "unknown":
    case "failed":
      return { kind: "status", status: "unknown_delivery" };
  }
}
