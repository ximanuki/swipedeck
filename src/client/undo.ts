// 8-second undo pipeline (owner feedback 2026-12-05: 3 s was too short to read and react).
// A decision's network delivery (POST /api/decide or /api/comment) is held for `delayMs`.
// Undo cancels the timer, so the POST — and therefore `orca orchestration send` — never happens.

export const UNDO_WINDOW_MS = 8000;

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

export type PendingState = "pending" | "sending" | "sent" | "failed" | "undone";

export interface PendingEntry<T> {
  id: number;
  payload: T;
  createdAt: number;
  deadline: number;
  state: PendingState;
  error?: string;
}

export interface UndoQueueOptions<T> {
  /** Performs the actual delivery. Only ever called after the window elapses or on flush. */
  deliver: (payload: T) => Promise<void>;
  delayMs?: number;
  timers?: Timers;
  onChange?: (q: UndoQueue<T>) => void;
}

export class UndoQueue<T> {
  private seq = 0;
  private entries: PendingEntry<T>[] = [];
  private handles = new Map<number, unknown>();
  readonly delayMs: number;
  private timers: Timers;

  constructor(private opts: UndoQueueOptions<T>) {
    this.delayMs = opts.delayMs ?? UNDO_WINDOW_MS;
    this.timers = opts.timers ?? realTimers;
  }

  /** Schedules delivery; returns the entry id. */
  schedule(payload: T): number {
    const id = ++this.seq;
    const now = this.timers.now();
    const entry: PendingEntry<T> = { id, payload, createdAt: now, deadline: now + this.delayMs, state: "pending" };
    this.entries.push(entry);
    this.handles.set(id, this.timers.set(() => void this.fire(id), this.delayMs));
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

  /** Delivers every pending entry (used on pagehide). */
  async flushAll(): Promise<void> {
    await Promise.all(this.entries.filter((e) => e.state === "pending").map((e) => this.flush(e.id)));
  }

  private async fire(id: number): Promise<void> {
    const entry = this.get(id);
    if (!entry || entry.state !== "pending") return;
    this.handles.delete(id);
    entry.state = "sending";
    this.changed();
    try {
      await this.opts.deliver(entry.payload);
      entry.state = "sent";
    } catch (e) {
      entry.state = "failed";
      entry.error = (e as Error).message;
    }
    this.changed();
    // Keep memory bounded: once there are more than 50 entries, settled ones are dropped
    // (pending / sending entries are always kept).
    if (this.entries.length > 50) this.entries = this.entries.filter((e) => e.state === "pending" || e.state === "sending");
  }

  all(): readonly PendingEntry<T>[] {
    return this.entries;
  }

  private changed(): void {
    this.opts.onChange?.(this);
  }
}
