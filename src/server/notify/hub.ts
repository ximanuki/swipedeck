// NotificationHub (#411 PR2): decides, in one place, which arrivals deserve an OS notification while
// nobody may be looking at SwipeDeck, and hands them to a sender (the Web Push sender arrives in
// PR3; tests inject a fake).
//
// Sources (all server-side, independent of open SSE streams):
//   - inbox / MCP asks       `ask_created` from the provider registry (immediate)
//   - Orca "Needs you"       per-bot pending snapshot taken by the existing 10 s fingerprint poll,
//                            which keeps running in the background while a device is subscribed
//   - chat replies           ChatUnreadService `sync` changes (Orca, background poll included) and
//                            `/api/inbox/chat` replies (HTTP inbox agents)
//
// Rules (SPEC §3.1):
//   - Baseline: whatever already waits when the hub becomes active (first subscription, or server
//     start with stored subscriptions) is never announced. The first Orca snapshot only records.
//   - A transient gap (bot list briefly empty, one failed `item list`, an item missing for one poll)
//     never makes existing asks look new: every identity ever seen is remembered (bounded).
//   - Coalescing: arrivals within NOTIFY_COALESCE_MS become one notification per kind
//     ("3 new questions") so a burst never trips push-service rate limits.
//   - Presence: a device that reported "visible" within NOTIFY_PRESENCE_TTL_MS gets nothing (the open
//     page already plays its sound / blink).
//   - Kinds: a device only receives the kinds it subscribed to (D1: one switch = both kinds).
//   - Never blocks the producer: an ask is only queued; delivery runs on a timer and a failing or
//     hanging sender is never awaited by the request that created the ask.
// The hub is only constructed for a LIVE, non-demo server with a sender (see createApp).

import type { ChatUnreadSummary } from "../../shared/chat-unread";
import {
  NOTIFY_AGENT_MAX,
  NOTIFY_TITLE_MAX,
  cardOpenPath,
  chatOpenPath,
  clipNotifyText,
  fitNotifyPayload,
  isNotifyCardId,
  isNotifyChannel,
  isNotifyTargetId,
  type NotifyCardPayload,
  type NotifyChatPayload,
  type NotifyDelivery,
  type NotifyKind,
} from "../../shared/notify";
import type { ProviderChangeEvent } from "../providers/types";

/** Arrivals within this window become one notification (SPEC §3.1; fixed window from the first arrival). */
export const NOTIFY_COALESCE_MS = 2_000;
/** A presence heartbeat keeps a device "looking" for this long (page sends every 20 s: 2 misses expire it). */
export const NOTIFY_PRESENCE_TTL_MS = 45_000;
/** Remembered card identities (baseline + announced). Bounded; oldest forgotten first. */
export const NOTIFY_SEEN_MAX = 2_048;
/** Remembered chat channel watermarks; same bound as the chat read state (CHAT_READ_STATE_MAX_ENTRIES). */
export const NOTIFY_CHAT_SEEN_MAX = 500;

export type NotifyEvent =
  | { kind: "card"; cardId: string; agent: string; title: string; urgent: boolean; at: number }
  | { kind: "chat"; agent: string; channelKey: string; channelLabel?: string; text?: string; at: number };

/** One device that wants notifications (PR3: one stored Web Push subscription). */
export interface NotifyTarget {
  readonly id: string;
  readonly kinds: readonly NotifyKind[];
}

/** The sender side. `deliver` may be async; the hub never awaits it on a producer's path. */
export interface NotifySink {
  targets(): readonly NotifyTarget[];
  deliver(targetId: string, delivery: NotifyDelivery): void | Promise<void>;
}

/** One pending Orca ask as seen by a fingerprint poll. `key` changes when the item gets a new ask. */
export interface OrcaPendingCard {
  key: string;
  cardId: string;
  agent: string;
  title: string;
}

/** Per bot: its pending asks, or null when that bot's list could not be read this time. */
export type OrcaPendingSnapshot = ReadonlyMap<string, readonly OrcaPendingCard[] | null>;

export interface ChatReplyInfo {
  agent: string;
  label?: string;
  text?: string;
}

export interface ChatSource {
  summary(): ChatUnreadSummary;
  /** Newest agent reply in a channel (agent name, channel title, reply text). */
  latestReply(channelKey: string): ChatReplyInfo | null;
}

export interface NotificationHubOptions {
  sink: NotifySink;
  chat?: ChatSource | null;
  /** Inbox asks waiting (badge, D7 = waiting questions only). Orca's count comes from the snapshot. */
  inboxPending?: () => number;
  /** Whether a card is urgent (irreversible or about to expire). Unknown cards are not urgent. */
  cardUrgent?: (cardId: string) => boolean;
  /** Called when the hub starts / stops needing background monitoring. */
  onActiveChange?: (active: boolean) => void;
  coalesceMs?: number;
  presenceTtlMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/** Pure: turns one coalescing window into at most one delivery per kind. */
export function buildDeliveries(events: readonly NotifyEvent[], badge: number): NotifyDelivery[] {
  const out: NotifyDelivery[] = [];
  const safeBadge = Number.isFinite(badge) && badge > 0 ? Math.floor(badge) : 0;
  const cards = new Map<string, Extract<NotifyEvent, { kind: "card" }>>();
  const chats = new Map<string, Extract<NotifyEvent, { kind: "chat" }>>();
  for (const e of events) {
    if (e.kind === "card") cards.set(e.cardId, e);
    else {
      const prev = chats.get(e.channelKey);
      if (!prev || e.at >= prev.at) chats.set(e.channelKey, e);
    }
  }
  if (cards.size) {
    const list = [...cards.values()];
    const urgent = list.some((c) => c.urgent);
    const urgency = urgent ? "high" : "normal";
    const one = list.length === 1 ? list[0]! : null;
    if (one && isNotifyCardId(one.cardId)) {
      const payload: NotifyCardPayload = {
        v: 1,
        kind: "card",
        count: 1,
        badge: safeBadge,
        urgent,
        cardId: one.cardId,
        agent: clipNotifyText(one.agent, NOTIFY_AGENT_MAX),
        title: clipNotifyText(one.title, NOTIFY_TITLE_MAX),
      };
      out.push({ payload: fitNotifyPayload(payload), topic: "card", urgency, tag: `card:${one.cardId}`, path: cardOpenPath(one.cardId) });
    } else {
      const payload: NotifyCardPayload = { v: 1, kind: "card", count: list.length, badge: safeBadge, urgent };
      out.push({ payload, topic: "card", urgency, tag: "cards", path: "/" });
    }
  }
  if (chats.size) {
    const list = [...chats.values()];
    const one = list.length === 1 ? list[0]! : null;
    const path = one ? chatOpenPath(one.agent, one.channelKey) : "/";
    if (one && path !== "/") {
      const payload: NotifyChatPayload = {
        v: 1,
        kind: "chat",
        count: 1,
        badge: safeBadge,
        agent: clipNotifyText(one.agent, NOTIFY_AGENT_MAX),
        channel: one.channelKey,
      };
      const label = clipNotifyText(one.channelLabel, NOTIFY_TITLE_MAX);
      const text = clipNotifyText(one.text, NOTIFY_TITLE_MAX);
      if (label) payload.label = label;
      if (text) payload.text = text;
      out.push({ payload: fitNotifyPayload(payload), topic: "chat", urgency: "normal", tag: `chat:${one.channelKey}`, path });
    } else {
      const payload: NotifyChatPayload = { v: 1, kind: "chat", count: list.length, badge: safeBadge };
      out.push({ payload, topic: "chat", urgency: "normal", tag: "chats", path: "/" });
    }
  }
  return out;
}

export class NotificationHub {
  private readonly sink: NotifySink;
  private readonly chat: ChatSource | null;
  private readonly inboxPending: () => number;
  private readonly cardUrgent: (cardId: string) => boolean;
  private readonly onActiveChange?: (active: boolean) => void;
  private readonly coalesceMs: number;
  private readonly presenceTtlMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  private active = false;
  private disposed = false;
  /** Last Orca snapshot per bot; undefined until the first snapshot after activation (= baseline). */
  private orcaKnown: Map<string, Map<string, OrcaPendingCard> | null> | undefined;
  /** Every card identity seen since activation (baseline included), insertion-ordered for eviction. */
  private seen = new Set<string>();
  /** Per channel: newest agent reply time already accounted for. */
  private chatSeen = new Map<string, number>();
  private queue: NotifyEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Device id -> visible until (epoch ms). Only devices the sender knows are kept (bounded). */
  private presence = new Map<string, number>();
  private delivered = 0;

  constructor(opts: NotificationHubOptions) {
    this.sink = opts.sink;
    this.chat = opts.chat ?? null;
    this.inboxPending = opts.inboxPending ?? (() => 0);
    this.cardUrgent = opts.cardUrgent ?? (() => false);
    this.onActiveChange = opts.onActiveChange;
    this.coalesceMs = Math.max(0, opts.coalesceMs ?? NOTIFY_COALESCE_MS);
    this.presenceTtlMs = Math.max(0, opts.presenceTtlMs ?? NOTIFY_PRESENCE_TTL_MS);
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  /** True while at least one device is subscribed (background monitoring runs). */
  get isActive(): boolean {
    return this.active;
  }

  /** Deliveries handed to the sender so far (one per device per notification). */
  get deliveredCount(): number {
    return this.delivered;
  }

  /** Arrivals waiting for the current coalescing window to close. */
  get queuedCount(): number {
    return this.queue.length;
  }

  /** Orca asks waiting according to the latest snapshot (0 before the first one). */
  get orcaPendingCount(): number {
    let n = 0;
    for (const m of this.orcaKnown?.values() ?? []) n += m?.size ?? 0;
    return n;
  }

  /**
   * Re-reads the sender's device list and starts / stops monitoring accordingly. The sender calls
   * this after every subscription change (and createApp once at start).
   */
  syncTargets(): boolean {
    if (this.disposed) return false;
    let count = 0;
    try {
      count = this.sink.targets().length;
    } catch {
      this.log("[notify] could not read the device list");
    }
    this.setActive(count > 0);
    // Forget presence of devices that are gone.
    if (this.presence.size) {
      const ids = this.targetIds();
      for (const id of [...this.presence.keys()]) if (!ids.has(id)) this.presence.delete(id);
    }
    return this.active;
  }

  private setActive(next: boolean): void {
    if (next === this.active) return;
    this.active = next;
    this.orcaKnown = undefined;
    this.seen.clear();
    this.chatSeen.clear();
    this.clearQueue();
    if (next) this.baselineChat();
    try {
      this.onActiveChange?.(next);
    } catch (e) {
      this.log(`[notify] monitor switch failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  /** Provider registry listener. Only inbox/MCP asks emit `ask_created`; Orca comes via observeOrca. */
  onProviderEvent(e: ProviderChangeEvent): void {
    if (!this.active || e.type !== "ask_created") return;
    if (!isNotifyCardId(e.cardId)) return;
    if (!this.remember(e.cardId)) return;
    // Urgency is looked up when the window closes, never inside the producer's emit.
    this.enqueue({ kind: "card", cardId: e.cardId, agent: e.agent, title: e.title, urgent: false, at: this.now() });
  }

  /** Orca fingerprint observer: announces asks that were not in any earlier snapshot. */
  observeOrca(snapshot: OrcaPendingSnapshot): void {
    if (!this.active) return;
    const prev = this.orcaKnown;
    const next = new Map(prev ?? []);
    // A bot that had nothing pending and is now absent is simply gone. A bot that still had asks is
    // kept across the gap (a transient empty bot list must not resolve, then re-announce, its asks).
    for (const [bot, known] of next) {
      if (known && known.size === 0 && !snapshot.has(bot)) next.delete(bot);
    }
    const added: OrcaPendingCard[] = [];
    for (const [bot, list] of snapshot) {
      const before = prev?.get(bot);
      if (!list) {
        // A failed read keeps the previous state; it never blocks the other bots.
        next.set(bot, before ?? null);
        continue;
      }
      const current = new Map<string, OrcaPendingCard>();
      for (const c of list) current.set(c.key, c);
      for (const [key, c] of current) {
        const id = `orca\u0000${bot}\u0000${key}`;
        const fresh = this.remember(id);
        // First snapshot = baseline. A bot first read after a failure (before === null) also only
        // records: its asks may well predate the subscription.
        if (fresh && prev && before !== null) added.push(c);
      }
      next.set(bot, current);
    }
    this.orcaKnown = next;
    const at = this.now();
    for (const c of added) this.enqueue({ kind: "card", cardId: c.cardId, agent: c.agent, title: c.title, urgent: false, at });
  }

  /** Chat unread changed (sync / inbox reply): announces channels whose newest unread reply is new. */
  checkChat(): void {
    if (!this.active || !this.chat) return;
    let summary: ChatUnreadSummary;
    try {
      summary = this.chat.summary();
    } catch {
      return;
    }
    const at = this.now();
    for (const [channelKey, entry] of Object.entries(summary.byChannel)) {
      if (!isNotifyChannel(channelKey) || !Number.isFinite(entry.latestAt)) continue;
      const seen = this.chatSeen.get(channelKey) ?? 0;
      if (entry.latestAt <= seen) continue;
      this.markChatSeen(channelKey, entry.latestAt);
      let info: ChatReplyInfo | null = null;
      try {
        info = this.chat.latestReply(channelKey);
      } catch {
        info = null;
      }
      if (!info?.agent) continue;
      const e: NotifyEvent = { kind: "chat", agent: info.agent, channelKey, at };
      if (info.label) e.channelLabel = info.label;
      if (info.text) e.text = info.text;
      this.enqueue(e);
    }
  }

  /**
   * Presence heartbeat from an open page (`POST /api/notify/presence`). Only devices the sender
   * knows are tracked, so the map stays bounded by the device cap. Returns whether it was tracked.
   */
  setPresence(id: unknown, visible: boolean): boolean {
    if (this.disposed || !isNotifyTargetId(id)) return false;
    const now = this.now();
    for (const [k, until] of [...this.presence]) if (until <= now) this.presence.delete(k);
    if (!visible) {
      this.presence.delete(id);
      return this.targetIds().has(id);
    }
    if (!this.targetIds().has(id)) {
      this.presence.delete(id);
      return false;
    }
    this.presence.set(id, now + this.presenceTtlMs);
    return true;
  }

  /** True while the device's last "visible" heartbeat is younger than the presence TTL. */
  isPresent(id: string, at = this.now()): boolean {
    const until = this.presence.get(id);
    return until !== undefined && at < until;
  }

  /** Closes the current coalescing window now (shutdown; tests). */
  flushNow(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.setActive(false);
    this.disposed = true;
    this.presence.clear();
  }

  // ---- internals -----------------------------------------------------------

  private targetIds(): Set<string> {
    try {
      return new Set(this.sink.targets().map((t) => t.id));
    } catch {
      return new Set();
    }
  }

  /** Adds an identity to the bounded seen set. False when it was already known. */
  private remember(id: string): boolean {
    if (this.seen.has(id)) {
      // Refresh recency so a long-waiting ask is never evicted by newer ones.
      this.seen.delete(id);
      this.seen.add(id);
      return false;
    }
    this.seen.add(id);
    while (this.seen.size > NOTIFY_SEEN_MAX) {
      const oldest = this.seen.values().next().value as string;
      this.seen.delete(oldest);
    }
    return true;
  }

  private baselineChat(): void {
    if (!this.chat) return;
    try {
      for (const [k, e] of Object.entries(this.chat.summary().byChannel)) {
        if (isNotifyChannel(k) && Number.isFinite(e.latestAt)) this.markChatSeen(k, e.latestAt);
      }
    } catch {
      /* no baseline: nothing unread is known yet */
    }
  }

  private markChatSeen(channelKey: string, at: number): void {
    this.chatSeen.delete(channelKey);
    this.chatSeen.set(channelKey, at);
    while (this.chatSeen.size > NOTIFY_CHAT_SEEN_MAX) {
      const oldest = this.chatSeen.keys().next().value as string;
      this.chatSeen.delete(oldest);
    }
  }

  private enqueue(e: NotifyEvent): void {
    this.queue.push(e);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.coalesceMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private clearQueue(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
  }

  private flush(): void {
    const events = this.queue;
    this.queue = [];
    if (!this.active || events.length === 0) return;
    let badge = this.orcaPendingCount;
    try {
      badge += Math.max(0, this.inboxPending());
    } catch {
      /* badge stays Orca-only */
    }
    for (const e of events) {
      if (e.kind !== "card" || e.urgent) continue;
      try {
        e.urgent = this.cardUrgent(e.cardId) === true;
      } catch {
        /* unknown urgency = normal */
      }
    }
    const deliveries = buildDeliveries(events, badge);
    let targets: readonly NotifyTarget[];
    try {
      targets = this.sink.targets();
    } catch {
      this.log("[notify] could not read the device list");
      return;
    }
    const at = this.now();
    for (const d of deliveries) {
      for (const t of targets) {
        if (!t.kinds.includes(d.topic)) continue;
        if (this.isPresent(t.id, at)) continue;
        this.send(t.id, d);
      }
    }
  }

  private send(targetId: string, delivery: NotifyDelivery): void {
    this.delivered++;
    // Never log the device id, endpoint or payload text: only that a delivery failed.
    const failed = () => this.log("[notify] delivery failed");
    try {
      const r = this.sink.deliver(targetId, delivery);
      if (r && typeof (r as Promise<void>).then === "function") (r as Promise<void>).catch(failed);
    } catch {
      failed();
    }
  }
}
