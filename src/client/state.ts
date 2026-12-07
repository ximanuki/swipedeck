// Deck state (pure, no DOM): queue order, filter, combo, history for undo.

import type { BotStatus, Card, Direction, RunMode } from "../shared/types";

export type DecisionKind = "decide" | "comment";

export interface HistoryEntry {
  card: Card;
  /** Index in the full queue the card came from, so undo puts it back in place. */
  index: number;
  kind: DecisionKind;
  dir: Direction | null;
  comboBefore: number;
  pendingId: number | null;
}

export const FEVER_AT = 3;

export interface DeckPosition {
  /** 1-based position in the active filtered view, or 0 when empty. */
  index: number;
  /** Total pending cards in the active filtered view. */
  total: number;
}

export class DeckState {
  mode: RunMode = "live";
  cards: Card[] = [];
  bots: BotStatus[] = [];
  filterBot: string | null = null;
  activeCardId: string | null = null;
  history: HistoryEntry[] = [];
  combo = 0;
  maxCombo = 0;
  processed = 0;
  errors: string[] = [];

  load(cards: Card[], bots: BotStatus[], mode: RunMode, errors: string[] = []): void {
    this.cards = cards.slice();
    this.bots = bots.slice();
    this.mode = mode;
    this.errors = errors;
    this.activeCardId = null;
    this.history = [];
    this.combo = 0;
    this.maxCombo = 0;
    this.processed = 0;
    if (this.filterBot && !bots.some((b) => b.name === this.filterBot)) this.filterBot = null;
  }

  /**
   * Diff-merges a background refresh into the deck without resetting the session: cards in
   * `pendingCardIds` (inside the undo window) are never resurrected; the active card (when still
   * visible), combo, maxCombo, processed, history and a still-valid bot filter are preserved.
   * Returns the genuinely new cards and the ids that vanished from the deck.
   */
  sync(
    cards: Card[],
    bots: BotStatus[],
    mode: RunMode,
    errors: string[] = [],
    pendingCardIds?: ReadonlySet<string>,
  ): { added: Card[]; removedIds: string[] } {
    const incoming = pendingCardIds?.size ? cards.filter((c) => !pendingCardIds.has(c.id)) : cards.slice();
    const before = new Set(this.cards.map((c) => c.id));
    const after = new Set(incoming.map((c) => c.id));
    const added = incoming.filter((c) => !before.has(c.id));
    const removedIds = this.cards.filter((c) => !after.has(c.id)).map((c) => c.id);
    const activeBefore = this.current()?.id ?? null;
    const activeIdxBefore = Math.max(0, this.activeIndex());
    this.cards = incoming;
    this.bots = bots.slice();
    this.mode = mode;
    this.errors = errors;
    if (this.filterBot && !bots.some((b) => b.name === this.filterBot) && !incoming.some((c) => c.botName === this.filterBot)) this.filterBot = null;
    const vis = this.visible();
    const keep = activeBefore ?? this.activeCardId;
    if (keep && vis.some((c) => c.id === keep)) this.activeCardId = keep;
    else this.activeCardId = vis.length ? vis[Math.min(activeIdxBefore, vis.length - 1)]!.id : null;
    return { added, removedIds };
  }

  visible(): Card[] {
    return this.filterBot ? this.cards.filter((c) => c.botName === this.filterBot) : this.cards;
  }

  private activeIndex(): number {
    const vis = this.visible();
    if (!vis.length) return -1;
    if (this.activeCardId) {
      const idx = vis.findIndex((c) => c.id === this.activeCardId);
      if (idx >= 0) return idx;
    }
    return 0;
  }

  current(): Card | undefined {
    const vis = this.visible();
    const idx = this.activeIndex();
    return idx >= 0 ? vis[idx] : undefined;
  }

  /** 1-based position and total count within the active filtered view. */
  filteredPosition(): DeckPosition {
    const vis = this.visible();
    if (!vis.length) return { index: 0, total: 0 };
    return { index: this.activeIndex() + 1, total: vis.length };
  }

  /**
   * Non-destructively browses to the previous (-1) or next (+1) card in the active filtered view.
   * Wraps cleanly 1 <-> N when total > 1; no-op returning false when total <= 1.
   */
  stepCard(delta: -1 | 1): boolean {
    const vis = this.visible();
    if (vis.length <= 1) return false;
    const idx = this.activeIndex();
    const next = (idx + delta + vis.length) % vis.length;
    this.activeCardId = vis[next]!.id;
    return true;
  }

  remaining(): number {
    return this.visible().length;
  }

  get fever(): boolean {
    return this.combo >= FEVER_AT;
  }

  setFilter(bot: string | null): void {
    this.filterBot = bot && this.filterBot !== bot ? bot : null;
    this.activeCardId = null;
  }

  /** Removes the current card. Returns the history entry, or null when the queue is empty. */
  take(kind: DecisionKind, dir: Direction | null): HistoryEntry | null {
    const vis = this.visible();
    const curVisIdx = this.activeIndex();
    const card = curVisIdx >= 0 ? vis[curVisIdx] : undefined;
    if (!card) return null;
    const nextVis = vis.filter((c) => c !== card);
    const nextCard = nextVis[curVisIdx] ?? nextVis[0] ?? null;
    const index = this.cards.indexOf(card);
    this.cards.splice(index, 1);
    this.activeCardId = nextCard ? nextCard.id : null;
    const entry: HistoryEntry = { card, index, kind, dir, comboBefore: this.combo, pendingId: null };
    this.combo += 1;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.processed += 1;
    this.history.push(entry);
    return entry;
  }

  /** Puts the card back exactly where it was (deduplicating if already present) and restores the combo. */
  restore(entry: HistoryEntry): void {
    const i = this.history.lastIndexOf(entry);
    if (i >= 0) this.history.splice(i, 1);
    this.processed = Math.max(0, this.processed - 1);
    const existing = this.cards.findIndex((c) => c.id === entry.card.id);
    if (existing >= 0) this.cards.splice(existing, 1);
    this.cards.splice(Math.min(entry.index, this.cards.length), 0, entry.card);
    this.activeCardId = entry.card.id;
    this.combo = entry.comboBefore;
  }

  countsByBot(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const c of this.cards) out[c.botName] = (out[c.botName] ?? 0) + 1;
    return out;
  }
}

/** Semitone-rising pitch for the combo synth: 2^(n/12), capped at two octaves. */
export function comboFrequency(combo: number, base = 440): number {
  return base * Math.pow(2, Math.min(Math.max(combo, 0), 24) / 12);
}
