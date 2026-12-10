// Immutable answer-target snapshots (no DOM).
//
// Every flow that answers a card (comment drawer, 分からん sheet, swipe / tap confirm, 押さえて確定)
// captures the card's identity when it starts and binds the submission to that snapshot. Nothing in
// those flows re-reads "the current card" at submit / voice-end time, because a live refresh can
// slide a different card into the viewed slot while the owner is typing or dictating.

import type { Card, QuestionContext, TargetExpectation } from "../shared/types";

export interface TargetSnapshot {
  readonly cardId: string;
  readonly source: Card["source"];
  readonly bot: string;
  readonly itemNumber: number;
  /** Inbox ask id (inbox cards only). */
  readonly askId?: string;
  /** Ask event id (Orca comment event / inbox ask record), when the card carries one. */
  readonly askEventId?: string;
  readonly title: string;
  /**
   * Multi-question cards only: the question the drawer was opened on (0-based `index` of `total`,
   * with its prompt), frozen with the rest of the snapshot.
   */
  readonly question?: Readonly<QuestionContext> & { readonly prompt: string };
}

/** Where a snapshotted target stands against the latest deck. */
export type TargetStatus = "live" | "gone" | "changed";

/** Captures a frozen snapshot of `card`'s answer target. */
export function snapshotOf(card: Card): TargetSnapshot {
  const snap: { -readonly [K in keyof TargetSnapshot]: TargetSnapshot[K] } = {
    cardId: card.id,
    source: card.source,
    bot: card.botName,
    itemNumber: card.itemNumber,
    title: card.title,
  };
  if (card.id.startsWith("inbox:")) snap.askId = card.id.slice("inbox:".length);
  if (typeof card.eventId === "string" && card.eventId) snap.askEventId = card.eventId;
  return Object.freeze(snap);
}

/**
 * `snap` plus the question on screen (`step`), only when `card` has 2+ questions; single-question
 * cards return `snap` unchanged (no 1/1 noise anywhere).
 */
export function withQuestion(snap: TargetSnapshot, card: Card, step: number): TargetSnapshot {
  const total = card.questions.length;
  if (total <= 1 || step < 0 || step >= total) return snap;
  const question = Object.freeze({ index: step, total, prompt: card.questions[step]?.prompt ?? "" });
  return Object.freeze({ ...snap, question });
}

/** The optional `questionContext` of a comment payload (omitted for single-question cards). */
export function questionContextOf(snap: TargetSnapshot): QuestionContext | undefined {
  const q = snap.question;
  return q && q.total > 1 ? { index: q.index, total: q.total, prompt: q.prompt } : undefined;
}

/** The card the snapshot points at, looked up by stable id (never by position). */
export function findTarget(snap: TargetSnapshot, cards: readonly Card[]): Card | undefined {
  return cards.find((c) => c.id === snap.cardId);
}

/**
 * "live" when the same card (same id, bot, item and ask event) is still queued, "changed" when the
 * card is still queued but now carries a different ask, "gone" when it left the queue.
 */
export function targetStatus(snap: TargetSnapshot, cards: readonly Card[]): TargetStatus {
  const card = findTarget(snap, cards);
  if (!card) return "gone";
  if (card.botName !== snap.bot || card.itemNumber !== snap.itemNumber) return "changed";
  if ((card.eventId || undefined) !== snap.askEventId) return "changed";
  return "live";
}

/** The expected-target fields the server verifies before dispatch (409 on any mismatch). */
export function expectationOf(snap: TargetSnapshot): TargetExpectation {
  const out: TargetExpectation = { expectedCardId: snap.cardId, expectedBot: snap.bot, expectedItemNumber: snap.itemNumber };
  if (snap.askId) out.expectedAskId = snap.askId;
  if (snap.askEventId) out.expectedAskEventId = snap.askEventId;
  return out;
}

/** The payload target fields, always taken from the snapshot. */
export function payloadTarget(snap: TargetSnapshot): { cardId: string; botName: string; itemNumber: number } & TargetExpectation {
  return { cardId: snap.cardId, botName: snap.bot, itemNumber: snap.itemNumber, ...expectationOf(snap) };
}
