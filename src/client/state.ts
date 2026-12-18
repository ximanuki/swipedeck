// Deck state (pure, no DOM): queue order, filter, combo, history for undo.

import type { BotStatus, Card, Direction, RunMode } from "../shared/types";
import { cloneRailPrefs, defaultRailPrefs, normalizeAgentKey, resolveRailEntries, type RailDisplayEntry, type RailPrefs } from "../shared/rail-prefs";
import { setAgentOverrides } from "./avatars";
import { isSnoozedBy } from "./snooze";

export type DecisionKind = "decide" | "comment";

export interface HistoryEntry {
  card: Card;
  /** Index in the full queue the card came from, so undo puts it back in place. */
  index: number;
  kind: DecisionKind;
  dir: Direction | null;
  comboBefore: number;
  pendingId: number | null;
  /** A refused or ambiguous send stays out of the deck, but never counts as delivered. */
  deliveryIssue?: "unknown" | "changed" | "expired" | "stopped";
}

export const FEVER_AT = 3;

export interface DeckPosition {
  /** 1-based position in the active filtered view, or 0 when empty. */
  index: number;
  /** Total pending cards in the active filtered view. */
  total: number;
}

export interface BotRailEntry {
  bot: BotStatus;
  /** Unsnoozed pending card count for this bot. */
  count: number;
  origin?: "orca" | "external";
  hidden?: boolean;
  pinned?: boolean;
  temporarilyVisible?: boolean;
  visibleInRail?: boolean;
  offline?: boolean;
}

export class DeckState {
  mode: RunMode = "live";
  cards: Card[] = [];
  bots: BotStatus[] = [];
  railPrefs: RailPrefs = defaultRailPrefs();
  filterBot: string | null = null;
  snoozedIds: Set<string> = new Set();
  activeCardId: string | null = null;
  history: HistoryEntry[] = [];
  combo = 0;
  maxCombo = 0;
  processed = 0;
  errors: string[] = [];
  /** Server-reported epoch ms from the latest queue load/sync (0 when unset). */
  fetchedAt = 0;
  /** Signed server-minus-client clock offset (ms) when skew >= 60s; 0 on synchronized clocks. */
  clockOffsetMs = 0;

  private updateClock(fetchedAt?: number, localNow: number = Date.now()): void {
    if (typeof fetchedAt === "number" && Number.isFinite(fetchedAt) && fetchedAt > 0) {
      this.fetchedAt = fetchedAt;
      const delta = fetchedAt - localNow;
      this.clockOffsetMs = Math.abs(delta) >= 60_000 ? delta : 0;
    }
  }

  load(cards: Card[], bots: BotStatus[], mode: RunMode, errors: string[] = [], fetchedAt?: number, localNow?: number): void {
    this.cards = cards.slice();
    this.bots = bots.slice();
    this.mode = mode;
    this.errors = errors;
    this.updateClock(fetchedAt, localNow);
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
    fetchedAt?: number,
    localNow?: number,
  ): { added: Card[]; removedIds: string[]; activeLeft: string | null } {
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
    this.updateClock(fetchedAt, localNow);
    if (this.filterBot && !bots.some((b) => b.name === this.filterBot) && !incoming.some((c) => c.botName === this.filterBot)) this.filterBot = null;
    const vis = this.visible();
    const keep = activeBefore ?? this.activeCardId;
    // The viewed card is tracked by stable id. Only when it left the queue does the deck show the
    // neighbour that now sits in its slot; `activeLeft` reports that so open sheets never follow it.
    let activeLeft: string | null = null;
    if (keep && vis.some((c) => c.id === keep)) this.activeCardId = keep;
    else {
      if (keep && !incoming.some((c) => c.id === keep)) activeLeft = keep;
      this.activeCardId = vis.length ? vis[Math.min(activeIdxBefore, vis.length - 1)]!.id : null;
    }
    return { added, removedIds, activeLeft };
  }

  /** Updates the active client-side snooze keys (`<id>|<eventId>`, or legacy `<id>`; purely local). */
  setSnoozedIds(ids: ReadonlySet<string>): void {
    const activeBefore = this.current()?.id ?? null;
    const activeIdxBefore = Math.max(0, this.activeIndex());
    this.snoozedIds = new Set(ids);
    const vis = this.visible();
    if (activeBefore && vis.some((c) => c.id === activeBefore)) {
      this.activeCardId = activeBefore;
    } else {
      this.activeCardId = vis.length ? vis[Math.min(activeIdxBefore, vis.length - 1)]!.id : null;
    }
  }

  /** Cards not currently hidden by local 30-minute snooze. */
  unsnoozed(): Card[] {
    return this.snoozedIds.size ? this.cards.filter((c) => !isSnoozedBy(this.snoozedIds, c)) : this.cards;
  }

  /** Count of currently queued cards hidden by local snooze. */
  snoozedCount(): number {
    if (!this.snoozedIds.size) return 0;
    let n = 0;
    for (const c of this.cards) if (isSnoozedBy(this.snoozedIds, c)) n++;
    return n;
  }

  visible(): Card[] {
    const base = this.unsnoozed();
    return this.filterBot ? base.filter((c) => c.botName === this.filterBot) : base;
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

  /** Jump from a global search result. Browsing must never answer, or re-target a newer ask. */
  focusAsk(id: string, eventId: string | undefined): boolean {
    const card = this.byId(id);
    if (!card || card.eventId !== eventId || isSnoozedBy(this.snoozedIds, card)) return false;
    if (this.filterBot !== card.botName) this.filterBot = null;
    this.activeCardId = id;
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

  /** Applies rail ordering, visibility & display overrides; clears an idle filter on a newly-hidden bot. */
  setRailPrefs(prefs: RailPrefs): void {
    this.railPrefs = cloneRailPrefs(prefs);
    setAgentOverrides(this.railPrefs.overrides);
    if (this.filterBot) {
      const hiddenKeys = new Set(this.railPrefs.hidden.map(normalizeAgentKey));
      const counts = this.countsByBot();
      if (hiddenKeys.has(normalizeAgentKey(this.filterBot)) && (counts[this.filterBot] ?? 0) === 0) {
        this.filterBot = null;
        this.activeCardId = null;
      }
    }
  }

  /** The queued card with this stable id (snoozed / filtered-out cards included). */
  byId(id: string): Card | undefined {
    return this.cards.find((c) => c.id === id);
  }

  /**
   * Removes a card. With `cardId` it removes exactly that card (by stable id, wherever it sits) and
   * returns null when it is no longer queued — never a neighbour. Without it, removes the current card.
   * Returns the history entry, or null when there is nothing to take.
   */
  take(kind: DecisionKind, dir: Direction | null, cardId?: string): HistoryEntry | null {
    const vis = this.visible();
    const curVisIdx = this.activeIndex();
    const active = curVisIdx >= 0 ? vis[curVisIdx] : undefined;
    const card = cardId !== undefined ? this.byId(cardId) : active;
    if (!card) return null;
    const index = this.cards.indexOf(card);
    this.cards.splice(index, 1);
    if (card === active) {
      const nextVis = vis.filter((c) => c !== card);
      const nextCard = nextVis[curVisIdx] ?? nextVis[0] ?? null;
      this.activeCardId = nextCard ? nextCard.id : null;
    } else if (active) {
      this.activeCardId = active.id;
    }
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
    if (i >= 0) {
      // Entries removed after this one used a shorter deck. Rebase their
      // insertion slots so cancelling A then B restores A,B (not B,A).
      let slot = entry.index;
      for (const later of this.history.slice(i + 1)) {
        if (later.index < slot) slot--;
        else later.index++;
        later.comboBefore = Math.max(0, later.comboBefore - 1);
      }
      entry.index = slot;
      this.history.splice(i, 1);
    }
    this.processed = Math.max(0, this.processed - 1);
    const existing = this.cards.findIndex((c) => c.id === entry.card.id);
    if (existing >= 0) this.cards.splice(existing, 1);
    this.cards.splice(Math.min(entry.index, this.cards.length), 0, entry.card);
    this.activeCardId = entry.card.id;
    this.combo = i >= 0 ? Math.max(0, this.combo - 1) : entry.comboBefore;
  }

  countsByBot(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const c of this.unsnoozed()) out[c.botName] = (out[c.botName] ?? 0) + 1;
    return out;
  }

  /**
   * Full ordered list of bots/agents (including hidden ones) for Settings management.
   * Preserves saved custom order -> newly-appeared Orca bots -> newly-appeared external agents.
   */
  allRailEntries(): RailDisplayEntry[] {
    const counts = this.countsByBot();
    const seen = new Set<string>();
    const candidates: BotStatus[] = [];
    for (const bot of this.bots) {
      const key = normalizeAgentKey(bot.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      candidates.push(bot);
    }
    for (const c of this.cards) {
      const key = normalizeAgentKey(c.botName);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const count = counts[c.botName] ?? 0;
      const isInbox = c.id.startsWith("inbox:");
      candidates.push({
        id: isInbox ? `inbox:${c.botName}` : c.botName,
        name: c.botName,
        paused: false,
        chats: 0,
        needsYou: count,
        inProgress: 0,
        led: count > 0 ? "needs-you" : "idle",
        origin: isInbox ? "external" : "orca",
        offline: false,
      });
    }
    if (this.filterBot && !seen.has(normalizeAgentKey(this.filterBot))) {
      candidates.push({
        id: this.filterBot,
        name: this.filterBot,
        paused: false,
        chats: 0,
        needsYou: 0,
        inProgress: 0,
        led: "idle",
      });
    }
    return resolveRailEntries(candidates, counts, this.railPrefs, this.filterBot).all;
  }

  /**
   * Single source of truth for the unified Bot rail: ordered by `railPrefs`, hiding bots whose
   * preference is OFF unless they currently have pending cards (`temporarilyVisible: true`) or are filtered.
   */
  botRailEntries(): RailDisplayEntry[] {
    return this.allRailEntries().filter((e) => e.visibleInRail);
  }

  /** Keep the sender visible as a queue drains from several agents to one. */
  shouldShowBotRail(): boolean {
    return this.filterBot !== null || this.botRailEntries().length > 0;
  }

  /** Distinct bots with unsnoozed pending cards, in the same stable order as `botRailEntries()`. */
  botFilterEntries(): Array<{ bot: string; count: number }> {
    return this.botRailEntries()
      .filter((e) => e.count > 0)
      .map((e) => ({ bot: e.bot.name, count: e.count }));
  }

  /** True when >= 2 unsnoozed cards span >= 2 distinct bots. */
  shouldShowBotFilterChips(): boolean {
    const unsnoozed = this.unsnoozed();
    if (unsnoozed.length < 2) return false;
    return this.botFilterEntries().length >= 2;
  }
}

/** Semitone-rising pitch for the combo synth: 2^(n/12), capped at two octaves. */
export function comboFrequency(combo: number, base = 440): number {
  return base * Math.pow(2, Math.min(Math.max(combo, 0), 24) / 12);
}
