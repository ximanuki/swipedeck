// #442: keeps an answered card out of the deck until the server's list can be trusted to know about it.
// Inside the undo window (and while sending / verifying) UndoQueue.pendingCardIds() already hides the card.
// The gap was right after the send settled: a queue read that STARTED before that moment may have been
// built by the server before it recorded the answer, yet reach the page after the answer's response
// (slow or reordered mobile links). Applied as-is, it painted the answered card again for a moment.
// Reads are ordered, not timed: a read started after the send settled is the truth, and once one such
// read has been applied the guard for that card is dropped (if the server still lists it then, it shows).
// Only the answered ask is held back: the same card carrying a new ask (another eventId) shows at once.

/** The parts of a card the guard compares. */
export interface GuardedCard {
  id: string;
  eventId?: string;
}

export class SentGuard {
  /** Number of queue reads started so far (each read gets the next number). */
  private reads = 0;
  /** card id -> the answered ask and the newest read number that started before the send settled. */
  private marks = new Map<string, { read: number; eventId: string | null }>();

  /** Call right before a queue read leaves the page. Returns that read's number. */
  beginRead(): number {
    return ++this.reads;
  }

  /**
   * Call when an answer left the deck for good: the server confirmed it (sent=true, or a lost response
   * confirmed as sent), or it may have been delivered (send_unknown) or was refused as stale (409); in
   * every such case the card is not put back and only a fresh read may show it again.
   */
  answered(card: GuardedCard): void {
    this.marks.set(card.id, { read: this.reads, eventId: card.eventId ?? null });
  }

  /** Ids among `cards` (a list from read `read`) that still carry an ask the owner already answered. */
  hiddenFor(read: number, cards: readonly GuardedCard[]): Set<string> {
    const out = new Set<string>();
    if (!this.marks.size) return out;
    for (const c of cards) {
      const mark = this.marks.get(c.id);
      if (mark && read <= mark.read && (c.eventId ?? null) === mark.eventId) out.add(c.id);
    }
    return out;
  }

  /** Call after read `read` was applied to the deck: guards it supersedes are dropped. */
  applied(read: number): void {
    for (const [id, mark] of [...this.marks]) if (read > mark.read) this.marks.delete(id);
  }

  get size(): number {
    return this.marks.size;
  }
}
