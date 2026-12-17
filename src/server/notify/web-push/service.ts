// Web Push as a NotificationHub sink (#411 PR3): store + VAPID + encryption + sender behind one
// object that index.ts wires to the HTTP API and the hub.
//
// Enabled only when the operator sets SWIPEDECK_WEB_PUSH_SUBJECT (D6 = A: nothing is sent to a push
// service unless configured). The state file is refused inside a git work tree so a VAPID key or a
// device subscription can never be committed by accident (SPEC §3.3).

import { join, dirname } from "node:path";
import { NOTIFY_KINDS, type NotifyDelivery, type NotifyKind } from "../../../shared/notify";
import { checkStatePath, resolveDataDir } from "../../security";
import type { NotifySink, NotifyTarget } from "../hub";
import { isPushEndpoint } from "./endpoint-policy";
import { WebPushSender, type PushMessage } from "./sender";
import {
  insideGitWorkTree,
  newSubscriptionId,
  PushDeviceLimitError,
  WEB_PUSH_STATE_FILE,
  WebPushStore,
  MAX_PUSH_SUBSCRIPTIONS,
  type PushKeys,
  type PushPlatform,
  type StoredSubscription,
} from "./store";
import { VapidSigner } from "./vapid";

export interface WebPushOptions {
  /** VAPID `sub`: mailto: or https: contact (SWIPEDECK_WEB_PUSH_SUBJECT). */
  subject: string;
  /** State file. undefined = <dataDir>/web-push-state; null = memory only (isolated tests). */
  path?: string | null;
  send?: (request: Request) => Promise<Response>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RegisterInput {
  endpoint: string;
  keys?: PushKeys;
  kinds?: NotifyKind[];
  platform?: PushPlatform;
}

/** Payload of the settings "send a test notification" button (SW shows a fixed confirmation). */
export const TEST_PAYLOAD = Object.freeze({ v: 1, kind: "test" });

export class WebPushDisabledError extends Error {}

export class WebPushService implements NotifySink {
  readonly publicKey: string;
  private readonly store: WebPushStore;
  private readonly sender: WebPushSender;
  private readonly now: () => number;
  private closed = false;
  private listener?: () => void;

  constructor(opts: WebPushOptions, log: (line: string) => void) {
    this.now = opts.now ?? Date.now;
    let path: string | null = null;
    if (opts.path !== null) {
      path = checkStatePath(opts.path ?? join(resolveDataDir(), WEB_PUSH_STATE_FILE), "Web Push");
      if (insideGitWorkTree(dirname(path))) {
        throw new WebPushDisabledError("the data directory is inside a git work tree; set SWIPEDECK_DATA_DIR outside any repository");
      }
    }
    this.store = new WebPushStore(path, this.now);
    if (this.store.dropped > 0) {
      log(`[web-push] ignored ${this.store.dropped} unusable saved device(s); they register again the next time they open SwipeDeck`);
    }
    const vapid = new VapidSigner(this.store.key, opts.subject, this.now);
    this.publicKey = vapid.publicKey;
    this.sender = new WebPushSender({
      vapid,
      send: opts.send,
      log,
      now: this.now,
      sleep: opts.sleep,
      hooks: {
        lookup: (id) => (this.closed ? undefined : this.store.byId(id)),
        expire: (id) => this.removeWhere((s) => s.id === id),
        record: (id, patch, persist) => this.patch(id, patch, persist),
      },
    });
  }

  /** True while at least one device is enrolled. */
  get active(): boolean {
    return !this.closed && this.store.list().length > 0;
  }

  get size(): number {
    return this.store.list().length;
  }

  /** Called after every change of the device list (the hub re-reads its targets). */
  onTargetsChanged(listener: () => void): void {
    this.listener = listener;
  }

  /** NotifySink: every enrolled device with the kinds it wants. */
  targets(): readonly NotifyTarget[] {
    if (this.closed) return [];
    return this.store.list().map((s) => ({ id: s.id, kinds: s.kinds }));
  }

  /** NotifySink: queue one notification for one device (never awaited by the hub). */
  deliver(targetId: string, delivery: NotifyDelivery): Promise<void> {
    const sub = this.store.byId(targetId);
    if (!sub || this.closed) return Promise.resolve();
    // A device enrolled by the first iPhone release has no keys: it gets a payload-free push and its
    // worker shows the fixed "new question" text. It only receives cards (kinds = ["card"]).
    const message: PushMessage = { payload: delivery.payload, topic: delivery.topic, urgency: delivery.urgency };
    return this.sender.enqueue(targetId, message);
  }

  /** Sends the fixed test notification to one device. False when the id is unknown. */
  sendTest(id: string): boolean {
    if (this.closed || !this.store.byId(id)) return false;
    void this.sender.enqueue(id, { payload: TEST_PAYLOAD, topic: "test", urgency: "normal" });
    return true;
  }

  /** Whether a device needs to subscribe again (push service refused our credentials). */
  isStale(id: string): boolean {
    return this.store.byId(id)?.stale === true;
  }

  /**
   * Adds or updates a device. Re-registering the same endpoint keeps its id and slot; new keys (a new
   * browser subscription) clear the stale mark. Throws PushDeviceLimitError at the cap.
   */
  register(input: RegisterInput): { id: string; stale: boolean } {
    if (this.closed || !isPushEndpoint(input.endpoint)) throw Error("Invalid Web Push subscription");
    const list = this.store.list();
    const existing = this.store.byEndpoint(input.endpoint);
    if (existing) {
      const keys = input.keys ?? existing.keys;
      const keysChanged = !!input.keys && (input.keys.p256dh !== existing.keys?.p256dh || input.keys.auth !== existing.keys?.auth);
      // A v1 body (no keys, no kinds) from an old cached page keeps what the device already has.
      const kinds = input.kinds ?? (input.keys ? [...NOTIFY_KINDS] : existing.kinds);
      const next: StoredSubscription = {
        ...existing,
        ...(keys ? { keys } : {}),
        kinds: keys ? kinds : ["card"],
        platform: input.platform ?? existing.platform,
      };
      if (keysChanged) delete next.stale;
      if (JSON.stringify(next) !== JSON.stringify(existing)) {
        this.store.replace(list.map((s) => (s.id === existing.id ? next : s)));
        if (keysChanged) this.sender.forget(existing.id);
        this.changed();
      }
      return { id: existing.id, stale: next.stale === true };
    }
    if (list.length >= MAX_PUSH_SUBSCRIPTIONS) throw new PushDeviceLimitError();
    const sub: StoredSubscription = {
      id: newSubscriptionId(),
      endpoint: input.endpoint,
      ...(input.keys ? { keys: input.keys } : {}),
      kinds: input.keys ? (input.kinds ?? [...NOTIFY_KINDS]) : ["card"],
      platform: input.platform ?? "unknown",
      createdAt: this.now(),
      lastOkAt: 0,
    };
    this.store.replace([...list, sub]);
    this.changed();
    return { id: sub.id, stale: false };
  }

  /** Removes the device with this endpoint (idempotent). */
  unregister(endpoint: string): boolean {
    if (this.closed || !isPushEndpoint(endpoint)) throw Error("Invalid Web Push subscription");
    return this.removeWhere((s) => s.endpoint === endpoint);
  }

  /** Resolves when nothing is queued (tests). */
  idle(): Promise<void> {
    return this.sender.idle();
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.sender.dispose();
    this.changed();
  }

  private removeWhere(match: (s: StoredSubscription) => boolean): boolean {
    const list = this.store.list();
    const next = list.filter((s) => !match(s));
    if (next.length === list.length) return false;
    this.store.replace(next);
    for (const s of list) if (match(s)) this.sender.forget(s.id);
    this.changed();
    return true;
  }

  private patch(id: string, patch: Partial<Pick<StoredSubscription, "lastOkAt" | "stale">>, persist: boolean): void {
    const list = this.store.list();
    const cur = list.find((s) => s.id === id);
    if (!cur) return;
    const next: StoredSubscription = { ...cur, ...patch };
    if (next.stale === false) delete next.stale;
    const updated = list.map((s) => (s.id === id ? next : s));
    if (persist) {
      try {
        this.store.replace(updated);
      } catch {
        /* bookkeeping only; the next success retries the write */
      }
    } else {
      // Memory only (lastOkAt between periodic writes).
      Object.assign(cur, next);
      if (next.stale === undefined) delete cur.stale;
    }
  }

  private changed(): void {
    try {
      this.listener?.();
    } catch {
      /* the hub isolates its own failures */
    }
  }
}

export { PushDeviceLimitError, MAX_PUSH_SUBSCRIPTIONS };
