// #442: keeps an answered card out of the deck until the server's list can be trusted to know about it.
// Inside the undo window (and while sending / verifying) UndoQueue.pendingCardIds() already hides the card.
// The gap was right after the send was confirmed: a queue read that STARTED before that moment may have
// been built by the server before it recorded the answer, yet reach the page after the answer's response
// (slow or reordered mobile links). Applied as-is, it painted the answered card again for a moment.
// Reads are ordered, not timed: a read started after the confirmation is the truth, and once one such
// read has been applied the guard for that card is dropped (if the server still lists it then, it shows).

export class SentGuard {
  /** Number of queue reads started so far (each read gets the next number). */
  private reads = 0;
  /** card id -> the newest read number that started before its send was confirmed. */
  private marks = new Map<string, number>();

  /** Call right before a queue read leaves the page. Returns that read's number. */
  beginRead(): number {
    return ++this.reads;
  }

  /** Call when the server confirmed the card's answer (sent=true, or a lost response confirmed as sent). */
  confirmSent(cardId: string): void {
    this.marks.set(cardId, this.reads);
  }

  /** Card ids a list from read `read` may still carry although their answer is already delivered. */
  hiddenFor(read: number): Set<string> {
    const out = new Set<string>();
    for (const [id, mark] of this.marks) if (read <= mark) out.add(id);
    return out;
  }

  /** Call after read `read` was applied to the deck: guards it supersedes are dropped. */
  applied(read: number): void {
    for (const [id, mark] of [...this.marks]) if (read > mark) this.marks.delete(id);
  }

  get size(): number {
    return this.marks.size;
  }
}
