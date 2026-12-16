// Delivery to push services (SPEC §3.5). Per device one serial queue; producers never wait.
//
// Response handling:
//   2xx            lastOkAt updated, failure streak cleared
//   404 / 410      subscription expired: removed at once (file updated)
//   413            payload too large: a bug; logged without the endpoint, message dropped
//   429 / 5xx      the device is held until Retry-After (seconds or HTTP date); the message stays
//                  queued (newest per topic) and is sent once more when the hold ends; then dropped.
//                  Other messages for that device wait for the same hold instead of hammering it.
//   400 / 401 / 403  VAPID mismatch: logged as "[web-push] rejected (HTTP n)"; 3 in a row mark the
//                  subscription stale (settings asks the owner to turn notifications off and on)
//   exception      "[web-push] delivery failed" only (a fetch error can carry the capability URL);
//                  sent once more after PUSH_RETRY_DEFAULT_MS (a network blip after sleep, a timeout)
//
// Headers: TTL 86400, Urgency high|normal, Topic card|chat|test (RFC 8030 replacement key), and for
// an encrypted body Content-Encoding aes128gcm + Content-Type application/octet-stream.

import { encryptAes128gcm, EceInputError } from "./ece";
import { isPushEndpoint } from "./endpoint-policy";
import type { StoredSubscription } from "./store";
import type { VapidSigner } from "./vapid";

/** A card waits until answered, so a device that is offline for half a day still benefits (SPEC §3.5). */
export const PUSH_TTL_SECONDS = 86_400;
/** One push request may take this long before it is abandoned. */
export const PUSH_TIMEOUT_MS = 10_000;
/**
 * A Retry-After longer than the message's own lifetime (TTL) is not waited for by that message: the
 * push service would drop it by then anyway. The device is still held, for at most this long.
 */
export const PUSH_RETRY_AFTER_MAX_MS = PUSH_TTL_SECONDS * 1000;
/** Retry-After missing or unreadable: wait this long before the single retry. */
export const PUSH_RETRY_DEFAULT_MS = 1_000;
/** Consecutive 400/401/403 answers before a subscription is marked stale. */
export const PUSH_STALE_AFTER = 3;
/** lastOkAt is written to disk at most this often per device (avoids a file write per notification). */
export const PUSH_LAST_OK_PERSIST_MS = 3_600_000;

/** Fetch options of every push request: never follow a redirect, never attach credentials. */
export const PUSH_FETCH_INIT = Object.freeze({ method: "POST", redirect: "error", credentials: "omit" } as const);

/** One message for one device. A device without keys (first iPhone release) gets it payload-free. */
export interface PushMessage {
  payload: object;
  topic: "card" | "chat" | "test";
  urgency: "high" | "normal";
}

/** A queued message and how many times it was already tried. */
interface Queued {
  message: PushMessage;
  tries: number;
}

/** Replacing an unsent message keeps the stronger urgency (an urgent question must not become normal). */
function merge(older: Queued | undefined, newer: Queued): Queued {
  if (older?.message.urgency === "high" && newer.message.urgency !== "high") {
    return { ...newer, message: { ...newer.message, urgency: "high" } };
  }
  return newer;
}

export interface SenderHooks {
  /** Current record (it may have been removed or re-registered since the message was queued). */
  lookup(id: string): StoredSubscription | undefined;
  /** 404/410: forget the device. */
  expire(id: string): void;
  /** Success / failure bookkeeping. `persist` asks the store to write the file. */
  record(id: string, patch: Partial<Pick<StoredSubscription, "lastOkAt" | "stale">>, persist: boolean): void;
}

export interface SenderOptions {
  vapid: VapidSigner;
  hooks: SenderHooks;
  send?: (request: Request) => Promise<Response>;
  log?: (line: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function retryAfterMs(header: string | null, now: number): number {
  if (!header) return PUSH_RETRY_DEFAULT_MS;
  const s = header.trim();
  let ms: number;
  if (/^\d+$/.test(s)) ms = Number(s) * 1000;
  else {
    const at = Date.parse(s);
    ms = Number.isFinite(at) ? at - now : PUSH_RETRY_DEFAULT_MS;
  }
  return Math.max(0, ms);
}

export class WebPushSender {
  private readonly vapid: VapidSigner;
  private readonly hooks: SenderHooks;
  private readonly send: (request: Request) => Promise<Response>;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Per device: the running chain and the messages waiting behind it (at most one per topic). */
  private queues = new Map<string, { running: Promise<void>; waiting: Map<string, Queued> }>();
  /** Per device: do not send before this time (a push service asked us to back off). */
  private holdUntil = new Map<string, number>();
  /** Consecutive VAPID rejections per device (memory only). */
  private rejections = new Map<string, number>();
  private readonly abort = new AbortController();
  private readonly aborted: Promise<void>;
  private closed = false;

  constructor(opts: SenderOptions) {
    this.vapid = opts.vapid;
    this.hooks = opts.hooks;
    this.send = opts.send ?? fetch;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref?.()));
    this.aborted = new Promise((r) => this.abort.signal.addEventListener("abort", () => r(), { once: true }));
  }

  /** Waits `ms`, or less when the sender is disposed. */
  private pause(ms: number): Promise<void> {
    return Promise.race([this.sleep(ms), this.aborted]);
  }

  /**
   * Queues a message for one device and returns a promise that settles when that device's queue is
   * drained (tests await it; the hub never does). A newer message of the same topic replaces one that
   * has not been sent yet, like the push service's own Topic replacement.
   */
  enqueue(id: string, message: PushMessage): Promise<void> {
    if (this.closed) return Promise.resolve();
    const q = this.queues.get(id);
    if (q) {
      const next = merge(q.waiting.get(message.topic), { message, tries: 0 });
      q.waiting.delete(message.topic);
      q.waiting.set(message.topic, next);
      return q.running;
    }
    const entry = { running: Promise.resolve(), waiting: new Map([[message.topic, { message, tries: 0 }]]) };
    this.queues.set(id, entry);
    entry.running = this.drain(id, entry);
    return entry.running;
  }

  /** Resolves when every device queue is empty (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.queues.size) await Promise.all([...this.queues.values()].map((q) => q.running));
  }

  dispose(): void {
    this.closed = true;
    this.abort.abort();
  }

  forget(id: string): void {
    this.rejections.delete(id);
    this.holdUntil.delete(id);
  }

  private async drain(id: string, entry: { waiting: Map<string, Queued> }): Promise<void> {
    const waiting = entry.waiting;
    try {
      // Let the caller finish its synchronous work (and add more messages) before the first send.
      await Promise.resolve();
      while (!this.closed && waiting.size) {
        const hold = (this.holdUntil.get(id) ?? 0) - this.now();
        if (hold > 0) {
          // Messages arriving meanwhile replace their topic's older one and go out after the hold.
          await this.pause(hold);
          this.holdUntil.delete(id);
          continue;
        }
        const [topic, item] = waiting.entries().next().value as [string, Queued];
        waiting.delete(topic);
        let retryIn: number | null = null;
        try {
          retryIn = await this.deliverOne(id, item.message);
        } catch {
          if (!this.closed) this.log("[web-push] delivery failed");
        }
        if (retryIn === null || this.closed) continue;
        // The device is held first, whatever happens to this message: a second 429 (or a Retry-After
        // longer than a message lives) must still keep the other messages back. The hold itself is
        // capped at a message's lifetime (EVAL_411_PR3_R2 R-1).
        const holdFor = Math.min(retryIn, PUSH_RETRY_AFTER_MAX_MS);
        this.holdUntil.set(id, Math.max(this.holdUntil.get(id) ?? 0, this.now() + holdFor));
        if (item.tries >= 1 || retryIn > PUSH_RETRY_AFTER_MAX_MS) continue; // tried twice, or it would expire first
        // Back in the queue unless a newer message of its topic arrived (that one carries the news).
        if (!waiting.has(topic)) waiting.set(topic, { message: item.message, tries: item.tries + 1 });
        else waiting.set(topic, merge(item, waiting.get(topic)!));
      }
    } finally {
      // Same synchronous step as the last `waiting.size` check: a message queued after this point
      // starts a new drain instead of joining one that has already finished.
      if (this.queues.get(id) === entry) this.queues.delete(id);
    }
  }

  private build(sub: StoredSubscription, message: PushMessage): Request {
    // Defence in depth: the store only holds policy-checked endpoints, but never send anywhere else.
    if (!isPushEndpoint(sub.endpoint)) throw Error("endpoint refused");
    const headers: Record<string, string> = {
      Authorization: this.vapid.authorization(sub.endpoint),
      TTL: String(PUSH_TTL_SECONDS),
      Urgency: message.urgency,
      Topic: message.topic,
    };
    let body: Uint8Array<ArrayBuffer> | null = null;
    if (sub.keys) {
      body = new Uint8Array(encryptAes128gcm({
        plaintext: Buffer.from(JSON.stringify(message.payload), "utf8"),
        uaPublic: Buffer.from(sub.keys.p256dh, "base64url"),
        authSecret: Buffer.from(sub.keys.auth, "base64url"),
      }));
      headers["Content-Encoding"] = "aes128gcm";
      headers["Content-Type"] = "application/octet-stream";
    }
    return new Request(sub.endpoint, {
      ...PUSH_FETCH_INIT,
      headers,
      body,
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(PUSH_TIMEOUT_MS)]),
    });
  }

  /** Sends one message once. Returns a delay when it should be tried again, else null. */
  private async deliverOne(id: string, message: PushMessage): Promise<number | null> {
    const sub = this.hooks.lookup(id);
    if (!sub || this.closed) return null;
    let request: Request;
    try {
      request = this.build(sub, message);
    } catch (e) {
      this.log(e instanceof EceInputError ? `[web-push] message not sent (${e.message})` : "[web-push] message not sent");
      return null;
    }
    let response: Response;
    try {
      response = await this.send(request);
    } catch {
      if (this.closed) return null;
      this.log("[web-push] delivery failed");
      return PUSH_RETRY_DEFAULT_MS;
    }
    await response.body?.cancel().catch(() => {});
    if (this.closed) return null;
    const status = response.status;
    if (status >= 200 && status < 300) {
      const had = this.rejections.get(id) ?? 0;
      this.rejections.delete(id);
      const now = this.now();
      const persist = !!sub.stale || now - sub.lastOkAt >= PUSH_LAST_OK_PERSIST_MS;
      this.hooks.record(id, { lastOkAt: now, ...(sub.stale || had ? { stale: false } : {}) }, persist);
      return null;
    }
    if (status === 404 || status === 410) {
      this.rejections.delete(id);
      this.hooks.expire(id);
      return null;
    }
    if (status === 413) {
      this.log("[web-push] payload rejected (HTTP 413)");
      return null;
    }
    if (status === 400 || status === 401 || status === 403) {
      this.log(`[web-push] rejected (HTTP ${status})`);
      const n = (this.rejections.get(id) ?? 0) + 1;
      this.rejections.set(id, n);
      if (n >= PUSH_STALE_AFTER && !sub.stale) this.hooks.record(id, { stale: true }, true);
      return null;
    }
    this.log(`[web-push] delivery failed (HTTP ${status})`);
    if (status === 429 || status >= 500) return retryAfterMs(response.headers.get("retry-after"), this.now());
    return null;
  }
}
