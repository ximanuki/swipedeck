// Client-side 30-minute local card snooze store (localStorage only; sends nothing to the server).
// Stores `{ [cardId]: expiresAtEpochMs }`, automatically prunes expired entries, and supports 1-tap restore.

export const SNOOZE_STORAGE_KEY = "swipedeck.snoozed";
export const SNOOZE_DURATION_MS = 30 * 60_000;
/** A snoozed card with a deadline default comes back this long before the deadline, so the owner sees it first. */
export const SNOOZE_DEADLINE_LEAD_MS = 60_000;

/**
 * How long to snooze a card: 30 minutes, or until a minute before its deadline default when that comes
 * sooner (otherwise the card would go ahead or stop while hidden, though it says it comes back).
 * 0 = too close to the deadline to snooze.
 */
export function snoozeDurationFor(card: { expiresAt?: number | undefined; onTimeout?: unknown }, now = Date.now()): number {
  if (!card.onTimeout || typeof card.expiresAt !== "number" || !Number.isFinite(card.expiresAt)) return SNOOZE_DURATION_MS;
  return Math.max(0, Math.min(SNOOZE_DURATION_MS, card.expiresAt - SNOOZE_DEADLINE_LEAD_MS - now));
}

export interface SnoozeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function defaultStorage(): SnoozeStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export type SnoozeMap = Record<string, number>;

/**
 * Snooze entries are keyed by card id AND ask (`<cardId>|<eventId>`), so a new question on the same
 * card is never hidden by the snooze of the previous one. A legacy plain `<cardId>` entry (written
 * before this format) still hides the card until it expires.
 */
export function snoozeKey(card: { id: string; eventId?: string | undefined }): string {
  return `${card.id}|${card.eventId ?? ""}`;
}

/** True when the card is hidden by a snooze key set (current `<id>|<eventId>` or legacy `<id>`). */
export function isSnoozedBy(keys: ReadonlySet<string>, card: { id: string; eventId?: string | undefined }): boolean {
  return keys.size > 0 && (keys.has(snoozeKey(card)) || keys.has(card.id));
}

/**
 * Cards a snooze just let go of (hidden by `before`, not by `after`) whose deadline default is still
 * ahead, soonest deadline first. These came back a minute before their deadline, often behind the card
 * on screen, so the deck tells the owner (EVAL_421_U2_R3 P2-2).
 */
export function deadlineReturns<C extends { id: string; eventId?: string | undefined; expiresAt?: number | undefined; onTimeout?: unknown }>(
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
  cards: readonly C[],
  now = Date.now(),
): C[] {
  if (before.size === 0) return [];
  return cards
    .filter((c) => !!c.onTimeout && typeof c.expiresAt === "number" && c.expiresAt > now && isSnoozedBy(before, c) && !isSnoozedBy(after, c))
    .sort((a, b) => (a.expiresAt as number) - (b.expiresAt as number));
}

/** Parses a raw JSON snooze map, retaining only finite future timestamps (> now). */
export function parseSnoozeMap(raw: string | null | undefined, now = Date.now()): { map: SnoozeMap; pruned: boolean } {
  if (!raw) return { map: {}, pruned: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { map: {}, pruned: true };
    const map: SnoozeMap = {};
    let pruned = false;
    for (const [id, until] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof id === "string" && id.length > 0 && typeof until === "number" && Number.isFinite(until) && until > now) {
        map[id] = until;
      } else {
        pruned = true;
      }
    }
    return { map, pruned };
  } catch {
    return { map: {}, pruned: true };
  }
}

export class SnoozeStore {
  private map: SnoozeMap = {};
  private readonly storage: SnoozeStorage | null;

  constructor(storage: SnoozeStorage | null = defaultStorage(), now = Date.now()) {
    this.storage = storage;
    this.reload(now);
  }

  /** Reloads from storage and prunes any expired entries. */
  reload(now = Date.now()): SnoozeMap {
    let raw: string | null = null;
    try {
      raw = this.storage?.getItem(SNOOZE_STORAGE_KEY) ?? null;
    } catch {
      raw = null;
    }
    const { map, pruned } = parseSnoozeMap(raw, now);
    this.map = map;
    if (pruned) this.save();
    return { ...this.map };
  }

  private save(): void {
    if (!this.storage) return;
    try {
      const keys = Object.keys(this.map);
      if (keys.length === 0 && typeof this.storage.removeItem === "function") {
        this.storage.removeItem(SNOOZE_STORAGE_KEY);
      } else {
        this.storage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify(this.map));
      }
    } catch {
      /* private mode / quota */
    }
  }

  /** Hides `cardId` locally until `now + durationMs` (default 30 minutes). */
  snooze(cardId: string, now = Date.now(), durationMs = SNOOZE_DURATION_MS): number {
    this.pruneExpired(now);
    const until = now + Math.max(1, durationMs);
    this.map[cardId] = until;
    this.save();
    return until;
  }

  /** Removes entries whose expiry has elapsed (<= now). Returns restored card IDs. */
  pruneExpired(now = Date.now()): string[] {
    const expired: string[] = [];
    for (const [id, until] of Object.entries(this.map)) {
      if (!Number.isFinite(until) || until <= now) {
        expired.push(id);
        delete this.map[id];
      }
    }
    if (expired.length > 0) this.save();
    return expired;
  }

  /** Returns true when `cardId` is currently snoozed at `now`. */
  isSnoozed(cardId: string, now = Date.now()): boolean {
    this.pruneExpired(now);
    const until = this.map[cardId];
    return typeof until === "number" && until > now;
  }

  /** Returns active snoozed card IDs after pruning expired entries. */
  activeIds(now = Date.now()): Set<string> {
    this.pruneExpired(now);
    return new Set(Object.keys(this.map));
  }

  /** Restore one ask, including a legacy card-wide snooze, without waking its neighbours. */
  restore(card: { id: string; eventId?: string | undefined }): void {
    delete this.map[snoozeKey(card)];
    delete this.map[card.id];
    this.save();
  }

  /** Restores all snoozed cards immediately. Returns previously snoozed card IDs. */
  restoreAll(): string[] {
    const ids = Object.keys(this.map);
    if (ids.length === 0) return [];
    this.map = {};
    this.save();
    return ids;
  }

  /** Earliest future expiry timestamp (ms), or null if no cards are snoozed. */
  nextExpiry(now = Date.now()): number | null {
    this.pruneExpired(now);
    let earliest: number | null = null;
    for (const until of Object.values(this.map)) {
      if (until > now && (earliest === null || until < earliest)) earliest = until;
    }
    return earliest;
  }

  /** Snapshot of the current snooze map. */
  entries(now = Date.now()): SnoozeMap {
    this.pruneExpired(now);
    return { ...this.map };
  }
}
