// 8-second undo pipeline (owner feedback 2026-12-05: 3 s was too short to read and react).
// A decision's network delivery (POST /api/decide or /api/comment) is held for `delayMs`.
// Undo cancels the timer, so the POST — and therefore `orca orchestration send` — never happens.

export const UNDO_WINDOW_MS = 8000;

/**
 * The undo window for an answer to a card with a deadline default (`onTimeout`): it must reach the
 * server before the deadline, so the window is min(8 s, time left − 1 s), and 0 (send now) under 1 s.
 * Undefined for a card without one (the normal 8 s).
 */
export function deadlineUndoWindow(card: { expiresAt?: number; onTimeout?: unknown } | null | undefined, now = Date.now()): number | undefined {
  if (!card?.onTimeout || typeof card.expiresAt !== "number" || !Number.isFinite(card.expiresAt)) return undefined;
  const left = card.expiresAt - now;
  if (left < 1000) return 0;
  return Math.min(UNDO_WINDOW_MS, left - 1000);
}

export interface Timers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  now: () => number;
}

export const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/**
 * verifying: the POST ended ambiguously (no usable response) and the client is confirming the outcome
 * with the server (GET /api/outcome). Like "sending", the card stays out of the deck meanwhile.
 */
export type PendingState = "pending" | "sending" | "verifying" | "sent" | "failed" | "undone";

export interface PendingEntry<T> {
  id: number;
  payload: T;
  createdAt: number;
  deadline: number;
  state: PendingState;
  error?: string;
}

export interface UndoQueueOptions<T> {
  /**
   * Performs the actual delivery. Only ever called after the window elapses or on flush. Resolving
   * with "verifying" keeps the entry in flight until `settle()` is called with the confirmed state.
   */
  deliver: (payload: T, id: number) => Promise<void | "verifying">;
  delayMs?: number;
  timers?: Timers;
  onChange?: (q: UndoQueue<T>) => void;
  /** A group of overlapping sends finished without failure. Never fired on Undo. */
  onDelivered?: () => void;
}

export class UndoQueue<T> {
  private seq = 0;
  private sendFailed = false;
  private entries: PendingEntry<T>[] = [];
  private handles = new Map<number, unknown>();
  readonly delayMs: number;
  private timers: Timers;

  constructor(private opts: UndoQueueOptions<T>) {
    this.delayMs = opts.delayMs ?? UNDO_WINDOW_MS;
    this.timers = opts.timers ?? realTimers;
  }

  /**
   * Schedules delivery; returns the entry id. `delayMs` shortens this entry's window (never lengthens
   * it); 0 sends on the next tick.
   */
  schedule(payload: T, opts: { delayMs?: number } = {}): number {
    if (this.activeCount() === 0) this.sendFailed = false;
    const id = ++this.seq;
    const now = this.timers.now();
    const own = opts.delayMs;
    const delay = typeof own === "number" && Number.isFinite(own) ? Math.max(0, Math.min(this.delayMs, Math.floor(own))) : this.delayMs;
    const entry: PendingEntry<T> = { id, payload, createdAt: now, deadline: now + delay, state: "pending" };
    this.entries.push(entry);
    this.handles.set(id, this.timers.set(() => void this.fire(id), delay));
    this.changed();
    return id;
  }

  /** Most recent entry still waiting for its window to elapse. */
  latestPending(): PendingEntry<T> | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i]!.state === "pending") return this.entries[i];
    }
    return undefined;
  }

  pendingCount(): number {
    return this.entries.filter((e) => e.state === "pending").length;
  }

  /** Entries not settled yet: inside the undo window, being sent, or being verified. */
  activeCount(): number {
    return this.entries.filter((e) => isActive(e.state)).length;
  }

  /** Ends a "verifying" entry with the confirmed outcome. No-op for any other state. */
  settle(id: number, state: "sent" | "failed", error?: string): void {
    const entry = this.get(id);
    if (!entry || entry.state !== "verifying") return;
    entry.state = state;
    if (error !== undefined) entry.error = error;
    this.finished(entry);
  }

  get(id: number): PendingEntry<T> | undefined {
    return this.entries.find((e) => e.id === id);
  }

  /** Cancels a pending entry. Returns its payload, or null when it already left the window. */
  undo(id?: number): T | null {
    const entry = id === undefined ? this.latestPending() : this.get(id);
    if (!entry || entry.state !== "pending") return null;
    const h = this.handles.get(entry.id);
    if (h !== undefined) this.timers.clear(h);
    this.handles.delete(entry.id);
    entry.state = "undone";
    this.changed();
    return entry.payload;
  }

  /** Delivers a pending entry immediately ("今すぐ送信"). */
  async flush(id?: number): Promise<void> {
    const entry = id === undefined ? this.latestPending() : this.get(id);
    if (!entry || entry.state !== "pending") return;
    const h = this.handles.get(entry.id);
    if (h !== undefined) this.timers.clear(h);
    await this.fire(entry.id);
  }

  /** Delivers every pending entry (real tab close / pagehide only — never on a mere app switch). */
  async flushAll(): Promise<void> {
    await Promise.all(this.entries.filter((e) => e.state === "pending").map((e) => this.flush(e.id)));
  }

  /**
   * Card ids of every entry still inside its undo window. A background refresh must never resurrect
   * these cards (DeckState.sync excludes them). Payloads expose the id as `cardId`, `body.cardId`
   * or `entry.card.id`.
   */
  pendingCardIds(): Set<string> {
    const out = new Set<string>();
    for (const e of this.entries) {
      if (!isActive(e.state)) continue;
      const id = payloadCardId(e.payload);
      if (id) out.add(id);
    }
    return out;
  }

  /**
   * Re-syncs timers with the wall clock (call when the page becomes visible again): mobile browsers
   * throttle or freeze timers in the background, so an entry past its deadline is delivered now and
   * one with time left is re-armed for exactly the remaining time.
   */
  async reconcileNow(): Promise<void> {
    const now = this.timers.now();
    const due: number[] = [];
    for (const e of this.entries) {
      if (e.state !== "pending") continue;
      const h = this.handles.get(e.id);
      if (h !== undefined) this.timers.clear(h);
      this.handles.delete(e.id);
      if (now >= e.deadline) due.push(e.id);
      else {
        const id = e.id;
        this.handles.set(id, this.timers.set(() => void this.fire(id), Math.max(1, e.deadline - now)));
      }
    }
    if (due.length) await Promise.all(due.map((id) => this.fire(id)));
  }

  private async fire(id: number): Promise<void> {
    const entry = this.get(id);
    if (!entry || entry.state !== "pending") return;
    this.handles.delete(id);
    entry.state = "sending";
    this.changed();
    try {
      const r = await this.opts.deliver(entry.payload, id);
      entry.state = r === "verifying" ? "verifying" : "sent";
    } catch (e) {
      entry.state = "failed";
      entry.error = (e as Error).message;
    }
    this.finished(entry);
    // Keep memory bounded: once there are more than 50 entries, settled ones are dropped
    // (pending / sending / verifying entries are always kept).
    if (this.entries.length > 50) this.entries = this.entries.filter((e) => isActive(e.state));
  }

  all(): readonly PendingEntry<T>[] {
    return this.entries;
  }

  private finished(entry: PendingEntry<T>): void {
    if (entry.state === "failed") this.sendFailed = true;
    this.changed();
    if (entry.state === "sent" && !this.sendFailed && this.activeCount() === 0) this.opts.onDelivered?.();
  }

  private changed(): void {
    this.opts.onChange?.(this);
  }
}

function isActive(s: PendingState): boolean {
  return s === "pending" || s === "sending" || s === "verifying";
}

function payloadCardId(p: unknown): string | null {
  if (!p || typeof p !== "object") return null;
  const o = p as { cardId?: unknown; body?: { cardId?: unknown }; entry?: { card?: { id?: unknown } } };
  if (typeof o.cardId === "string") return o.cardId;
  if (typeof o.body?.cardId === "string") return o.body.cardId;
  if (typeof o.entry?.card?.id === "string") return o.entry.card.id;
  return null;
}
