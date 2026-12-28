// Live event client for GET /api/events (Server-Sent Events) with exponential backoff
// (1 s -> 2 s -> 4 s -> ... capped at 30 s) and a 3-state connection status.
// Wave 2 ships it unwired; Wave 3 subscribes the deck to queue_changed / ask_* events.

import type { LiveEventType } from "../shared/types";

export type ConnectionStatus = "connected" | "connecting" | "offline";

export interface LiveEvent {
  type: LiveEventType;
  data: unknown;
}

/** Minimal EventSource surface so tests can inject a fake. */
export interface EventSourceLike {
  onopen: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: string, fn: (ev: { data?: string }) => void): void;
  close(): void;
}

export interface LiveEventClientOptions {
  url?: string;
  onEvent?: (ev: LiveEvent) => void;
  onStatus?: (status: ConnectionStatus) => void;
  /** Defaults to the global EventSource; null when unsupported (status goes "offline"). */
  createSource?: ((url: string) => EventSourceLike) | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export const LIVE_EVENT_TYPES: readonly LiveEventType[] = [
  "connected",
  "queue_changed",
  "ask_created",
  "ask_resolved",
  "ask_renotify",
  "chat_unread_changed",
  "quick_replies_changed",
  "ping",
];

/** Backoff delay for the n-th consecutive failure (0-based): 1 s, 2 s, 4 s, ... capped. */
export function backoffDelay(attempt: number, base = 1000, max = 30_000): number {
  return Math.min(max, base * Math.pow(2, Math.max(0, Math.min(attempt, 30))));
}

export class LiveEventClient {
  private source: EventSourceLike | null = null;
  private timer: unknown = null;
  private attempt = 0;
  private running = false;
  private _status: ConnectionStatus = "offline";
  private readonly url: string;
  private readonly createSource: ((url: string) => EventSourceLike) | null;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private opts: LiveEventClientOptions = {}) {
    this.url = opts.url ?? "/api/events";
    const ES = typeof EventSource === "undefined" ? null : EventSource;
    this.createSource = opts.createSource !== undefined ? opts.createSource : ES ? (u) => new ES(u, { withCredentials: true }) as unknown as EventSourceLike : null;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get status(): ConnectionStatus {
    return this._status;
  }

  get retryAttempt(): number {
    return this.attempt;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.closeSource();
    this.setStatus("offline");
  }

  private setStatus(s: ConnectionStatus): void {
    if (s === this._status) return;
    this._status = s;
    this.opts.onStatus?.(s);
  }

  private closeSource(): void {
    if (!this.source) return;
    this.source.onopen = null;
    this.source.onerror = null;
    try {
      this.source.close();
    } catch {
      /* already closed */
    }
    this.source = null;
  }

  private connect(): void {
    if (!this.running) return;
    if (!this.createSource) {
      this.setStatus("offline");
      return;
    }
    this.setStatus("connecting");
    let src: EventSourceLike;
    try {
      src = this.createSource(this.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.source = src;
    src.onopen = () => {
      this.attempt = 0;
      this.setStatus("connected");
    };
    src.onerror = () => {
      // The browser's own auto-reconnect has no backoff; we close and retry on our schedule.
      this.closeSource();
      this.scheduleRetry();
    };
    for (const type of LIVE_EVENT_TYPES) {
      src.addEventListener(type, (ev) => {
        if (type === "connected") {
          this.attempt = 0;
          this.setStatus("connected");
        }
        let data: unknown = null;
        try {
          data = ev.data ? JSON.parse(ev.data) : null;
        } catch {
          data = ev.data ?? null;
        }
        this.opts.onEvent?.({ type, data });
      });
    }
  }

  private scheduleRetry(): void {
    if (!this.running) return;
    this.setStatus(this.attempt === 0 ? "connecting" : "offline");
    const delay = backoffDelay(this.attempt, this.opts.baseDelayMs ?? 1000, this.opts.maxDelayMs ?? 30_000);
    this.attempt += 1;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }
}
