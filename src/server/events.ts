// Live stream (`GET /api/events`, Server-Sent Events): the deck refetches the queue when told to,
// instead of polling.
//
//   event: connected      once, on open            { at }
//   event: queue_changed  something to refetch     { source, reason? }
//   event: ask_created    an inbox ask arrived     { source, askId, cardId, agent, itemNumber, title }
//   event: ask_resolved   an inbox ask settled     { source, askId, cardId, agent, itemNumber, title, status, reason? ("expired": its deadline default) }
//   event: quick_replies_changed  the quick replies were saved on some device   { at }
//   event: ping           keepalive (25 s)         { at }
//
// The inbox pushes its changes. Orca has no push channel, so while at least one stream is open and a
// polled source is active, a cheap fingerprint (bot list + needs-you item numbers) is taken every 10 s
// (never overlapping) and a change becomes `queue_changed`. The poller stops as soon as the last
// stream closes, unless background monitoring is on: while a device is subscribed to notifications
// (#411) the same 10 s poller, and the `onPoll` hook (Orca chat sync), keep running with zero
// streams. A background-only poll asks for the light fingerprint (no fleet-wide `worktree ps`, which
// only feeds the on-screen activity). Streams are capped (SSE_MAX_CLIENTS) and every timer /
// subscription is released on client abort or stream cancel.

import type { ProviderChangeEvent } from "./providers/types";
import type { ProviderRegistry } from "./providers/registry";

const SSE_MAX_CLIENTS = 32; // Prevent runaway browser tabs from exhausting local socket/timer resources
export { SSE_MAX_CLIENTS };
export const SSE_KEEPALIVE_MS = 25_000;
export const SSE_POLL_MS = 10_000;

export type LiveEvent =
  | ProviderChangeEvent
  | { type: "connected"; at: number; assetVersion?: string }
  | { type: "chat_unread_changed"; at: number; reason?: string }
  | { type: "quick_replies_changed"; at: number }
  | { type: "ping"; at: number };

/** One SSE frame. `data` is JSON on a single line (JSON.stringify never emits raw newlines). */
export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

interface Client {
  send: (e: LiveEvent) => void;
  close: () => void;
}

export interface EventHubOptions {
  registry: ProviderRegistry;
  keepaliveMs?: number;
  pollMs?: number;
  /** When false the Orca fingerprint poller never runs (demo mode, LIVE off). */
  pollEnabled?: boolean;
  log?: (msg: string) => void;
  /** Client bundle hash advertised in the `connected` event (stale PWAs reload on mismatch). */
  assetVersion?: string;
  /** Optional lightweight hook executed alongside each non-overlapping poll cycle (also in background). */
  onPoll?: () => Promise<void>;
}

export class EventHub {
  private clients = new Set<Client>();
  private registry: ProviderRegistry;
  private keepaliveMs: number;
  private pollMs: number;
  private pollEnabled: boolean;
  private log: (msg: string) => void;
  private readonly assetVersion: string | undefined;
  private readonly onPoll?: () => Promise<void>;
  private unsubscribe: (() => void) | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  /** True while a poller loop of the current generation is alive (armed or in flight). */
  private pollRunning = false;
  private lastFingerprint: string | null = null;
  /** Whether lastFingerprint came from a light (background-only) poll; never compared across modes. */
  private lastFingerprintLight = false;
  /** Keep polling with zero streams (a device is subscribed to notifications). */
  private background = false;
  private pollChangeAt = Number.NEGATIVE_INFINITY;
  /** Bumped on every stop so a poll that was in flight never re-arms a stopped poller. */
  private generation = 0;

  constructor(opts: EventHubOptions) {
    this.registry = opts.registry;
    this.keepaliveMs = opts.keepaliveMs ?? SSE_KEEPALIVE_MS;
    this.pollMs = opts.pollMs ?? SSE_POLL_MS;
    this.pollEnabled = opts.pollEnabled ?? true;
    this.log = opts.log ?? (() => {});
    this.assetVersion = opts.assetVersion;
    this.onPoll = opts.onPoll;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  /** True while the Orca fingerprint poller is armed (tests use it to prove it stops). */
  get pollerActive(): boolean {
    return this.pollRunning;
  }

  /** True while background monitoring keeps the poller alive without streams. */
  get backgroundPolling(): boolean {
    return this.background;
  }

  /**
   * Background monitoring (#411): keeps the same non-overlapping poller (and `onPoll`) running with no
   * open stream. Switched on by the notification hub while at least one device is subscribed.
   */
  setBackgroundPolling(enabled: boolean): void {
    if (this.background === enabled) return;
    this.background = enabled;
    if (enabled) this.startShared();
    else if (this.clients.size === 0) this.stopShared();
  }

  private get wanted(): boolean {
    return this.clients.size > 0 || this.background;
  }

  /** Whether a poll announced a change within the last `ms`: a request now most likely comes from that. */
  pollChangeWithin(ms: number): boolean {
    return performance.now() - this.pollChangeAt < ms;
  }

  /** Sends one event to every open stream. */
  publish(e: LiveEvent): void {
    for (const c of [...this.clients]) c.send(e);
  }

  private startShared(): void {
    if (!this.unsubscribe) this.unsubscribe = this.registry.subscribe((e) => this.publish(e));
    if (this.pollEnabled && this.registry.needsPolling && !this.pollRunning) {
      const gen = ++this.generation;
      this.pollRunning = true;
      this.lastFingerprint = null;
      this.schedulePoll(gen, 0);
    }
  }

  private stopShared(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.generation++;
    this.pollRunning = false;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.lastFingerprint = null;
  }

  private schedulePoll(gen: number, delay: number): void {
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.pollOnce(gen);
    }, delay);
  }

  private async pollOnce(gen: number): Promise<void> {
    if (gen !== this.generation || !this.wanted) return;
    try {
      const light = this.clients.size === 0;
      const fp = await this.registry.fingerprint(light ? { light: true } : undefined);
      if (gen !== this.generation) return;
      if (this.lastFingerprint !== null && light === this.lastFingerprintLight && fp !== this.lastFingerprint) {
        this.publish({ type: "queue_changed", source: "orca", reason: "poll" });
        this.pollChangeAt = performance.now();
      }
      this.lastFingerprint = fp;
      this.lastFingerprintLight = light;
      if (this.onPoll) await this.onPoll();
    } catch (e) {
      this.log(`[events] poll failed: ${(e as Error).message.slice(0, 120)}`);
    }
    // Non-overlapping: the next poll is armed only after this one finished.
    if (gen === this.generation && this.wanted) this.schedulePoll(gen, this.pollMs);
  }

  /**
   * Opens one stream. Returns null when SSE_MAX_CLIENTS streams are already open (the caller answers
   * 429). The stream closes on `signal` abort (client gone) or when the reader cancels.
   */
  open(signal?: AbortSignal): ReadableStream<Uint8Array> | null {
    if (this.clients.size >= SSE_MAX_CLIENTS) return null;
    const enc = new TextEncoder();
    let client: Client | null = null;
    let keepalive: ReturnType<typeof setInterval> | null = null;
    const cleanup = () => {
      if (keepalive) clearInterval(keepalive);
      keepalive = null;
      signal?.removeEventListener("abort", onAbort);
      if (client && this.clients.delete(client) && this.clients.size === 0 && !this.background) this.stopShared();
      client = null;
    };
    let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
    const onAbort = () => {
      cleanup();
      try {
        ctl?.close();
      } catch {
        /* already closed */
      }
    };
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        ctl = controller;
        const c: Client = {
          send: (e) => {
            try {
              controller.enqueue(enc.encode(sseFrame(e.type, e)));
            } catch {
              cleanup();
            }
          },
          close: onAbort,
        };
        client = c;
        this.clients.add(c);
        controller.enqueue(enc.encode(`retry: 3000\n\n`));
        c.send(this.assetVersion ? { type: "connected", at: Date.now(), assetVersion: this.assetVersion } : { type: "connected", at: Date.now() });
        keepalive = setInterval(() => c.send({ type: "ping", at: Date.now() }), this.keepaliveMs);
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        this.startShared();
      },
      cancel: () => {
        cleanup();
      },
    });
  }

  /** Closes every stream (server shutdown, tests). */
  closeAll(): void {
    this.background = false;
    for (const c of [...this.clients]) c.close();
    this.stopShared();
  }
}
