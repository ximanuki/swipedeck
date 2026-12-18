// NotificationHub (#411 PR2 / #421 U3): decides, in one place, which arrivals deserve an OS
// notification while nobody may be looking at SwipeDeck, and hands them to a sender (the push
// sender is injected by createApp; tests inject a fake).
//
// Sources (all server-side, independent of open SSE streams):
//   - inbox / MCP asks       `ask_created` and `ask_renotify` from the provider registry (immediate)
//   - Orca "Needs you"       per-bot pending snapshot taken by the existing 10 s fingerprint poll,
//                            which keeps running in the background while a device is subscribed
//   - chat replies           ChatUnreadService `sync` changes (Orca, background poll included) and
//                            `/api/inbox/chat` replies (HTTP inbox agents)
//
// Rules (SPEC §3.1 + #421 U3 Q6–Q9):
//   - Baseline: whatever already waits when the hub becomes active is never announced.
//   - Transient gaps never re-announce already seen identities (bounded).
//   - Preview control (Q6): `showPreview: false` (default) strips question titles, channel labels
//     and reply excerpts from the push payload itself, leaving only sender, count, and oldestWaitingSec.
//   - Batching (Q7): when `batchThreshold >= 2`, normal cards wait until `batchThreshold` eligible
//     cards accumulate or `batchMaxWaitMin` elapses from the first held card. Urgent cards
//     (`priority === "high"`, `cardUrgent`, or `onTimeout: "renotify"`) bypass batching immediately
//     and cancel any waiting timer. If waiting cards drop to 0, the timer is cancelled (no empty push).
//   - Priority (Q8): `"low"` cards never trigger push notifications and never count toward batching.
//   - Muted agents (Q9): muted agents' cards and chat replies never trigger push notifications and
//     never count toward batching.
//   - Presence: a device that reported "visible" within NOTIFY_PRESENCE_TTL_MS gets nothing.
//   - Never blocks the producer: an ask is only queued; delivery runs on a timer.

import type { ChatUnreadSummary } from "../../shared/chat-unread";
import {
  NOTIFY_AGENT_MAX,
  NOTIFY_OLDEST_WAITING_MAX_SEC,
  NOTIFY_TITLE_MAX,
  batchFlushDeadline,
  cardOpenPath,
  chatOpenPath,
  clipNotifyText,
  defaultNotifySettings,
  earliestBatchAt,
  fitNotifyPayload,
  isAgentMuted,
  isNotifyCardId,
  isNotifyChannel,
  isNotifyTargetId,
  shouldFlushCardBatch,
  type NotifyCardPayload,
  type NotifyChatPayload,
  type NotifyDelivery,
  type NotifyKind,
  type NotifySettings,
} from "../../shared/notify";
import type { CardPriority } from "../../shared/types";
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
  | { kind: "card"; cardId: string; agent: string; title: string; urgent: boolean; priority?: CardPriority; reminder?: true; expiresAt?: number; at: number }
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
  /** Optional creation timestamp (epoch ms) used for oldestWaitingSec. */
  createdAt?: number;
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

export interface BuildDeliveriesOptions {
  /** Q6: when false (default), omit question title, channel label, and reply excerpt from payload. */
  showPreview?: boolean;
  /** Oldest waiting card age in seconds (attached to card payloads when provided). */
  oldestWaitingSec?: number;
}

export interface NotificationHubOptions {
  sink: NotifySink;
  chat?: ChatSource | null;
  /** Owner notification settings provider (defaults to defaultNotifySettings()). */
  settings?: () => NotifySettings;
  /** Inbox asks waiting (badge, D7 = waiting questions only; excludes low/muted). Orca's count comes from the snapshot. */
  inboxPending?: (isMuted: (agent: string) => boolean) => number;
  /** Whether a card is urgent (irreversible, soon expiring, or priority === "high"). Unknown cards are not urgent. */
  cardUrgent?: (cardId: string) => boolean;
  /** Optional deadline (epoch ms) of a card so held batch timers flush before expiry. */
  cardExpiresAt?: (cardId: string) => number | undefined;
  /** Priority of a card ("high" | "normal" | "low"). Unknown cards default to "normal". */
  cardPriority?: (cardId: string) => CardPriority;
  /** Whether a card is still pending (used to prune resolved cards held in the batch buffer). */
  isCardPending?: (cardId: string) => boolean;
  /** Oldest createdAt (epoch ms) among eligible pending inbox cards (for oldestWaitingSec). */
  oldestPendingAt?: (isMuted: (agent: string) => boolean) => number | undefined;
  /** Called when the hub starts / stops needing background monitoring. */
  onActiveChange?: (active: boolean) => void;
  coalesceMs?: number;
  /** Optional override for batch max wait in ms (tests only; defaults to settings.batchMaxWaitMin * 60_000). */
  batchMaxWaitMs?: number;
  presenceTtlMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/** Pure: turns one coalescing/batch window into at most one delivery per kind. */
export function buildDeliveries(
  events: readonly NotifyEvent[],
  badge: number,
  opts: BuildDeliveriesOptions = {},
): NotifyDelivery[] {
  const showPreview = opts.showPreview === true;
  const safeOldest =
    typeof opts.oldestWaitingSec === "number" && Number.isFinite(opts.oldestWaitingSec) && opts.oldestWaitingSec >= 0
      ? Math.min(NOTIFY_OLDEST_WAITING_MAX_SEC, Math.floor(opts.oldestWaitingSec))
      : undefined;
  const out: NotifyDelivery[] = [];
  const safeBadge = Number.isFinite(badge) && badge > 0 ? Math.floor(badge) : 0;
  const cards = new Map<string, Extract<NotifyEvent, { kind: "card" }>>();
  const chats = new Map<string, Extract<NotifyEvent, { kind: "chat" }>>();
  for (const e of events) {
    if (e.kind === "card") {
      const prev = cards.get(e.cardId);
      if (!prev) cards.set(e.cardId, e);
      else {
        cards.set(e.cardId, {
          ...e,
          urgent: prev.urgent || e.urgent,
          ...(prev.reminder || e.reminder ? { reminder: true as const } : {}),
          at: Math.min(prev.at, e.at),
        });
      }
    } else {
      const prev = chats.get(e.channelKey);
      if (!prev || e.at >= prev.at) chats.set(e.channelKey, e);
    }
  }
  if (cards.size) {
    const list = [...cards.values()];
    const urgent = list.some((c) => c.urgent || c.reminder === true);
    const reminder = list.some((c) => c.reminder === true);
    const urgency = urgent ? "high" : "normal";
    const one = list.length === 1 ? list[0]! : null;
    if (one && isNotifyCardId(one.cardId)) {
      const payload: NotifyCardPayload = {
        v: 1,
        kind: "card",
        count: 1,
        badge: safeBadge,
        urgent,
        ...(safeOldest !== undefined ? { oldestWaitingSec: safeOldest } : {}),
        ...(reminder ? { reminder: true as const } : {}),
        cardId: one.cardId,
        agent: clipNotifyText(one.agent, NOTIFY_AGENT_MAX),
        ...(showPreview ? { title: clipNotifyText(one.title, NOTIFY_TITLE_MAX) } : {}),
      };
      out.push({ payload: fitNotifyPayload(payload), topic: "card", urgency, tag: `card:${one.cardId}`, path: cardOpenPath(one.cardId) });
    } else {
      const payload: NotifyCardPayload = {
        v: 1,
        kind: "card",
        count: list.length,
        badge: safeBadge,
        urgent,
        ...(safeOldest !== undefined ? { oldestWaitingSec: safeOldest } : {}),
        ...(reminder ? { reminder: true as const } : {}),
      };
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
      if (showPreview) {
        const label = clipNotifyText(one.channelLabel, NOTIFY_TITLE_MAX);
        const text = clipNotifyText(one.text, NOTIFY_TITLE_MAX);
        if (label) payload.label = label;
        if (text) payload.text = text;
      }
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
  private readonly readSettings: () => NotifySettings;
  private readonly inboxPending: (isMuted: (agent: string) => boolean) => number;
  private readonly cardUrgent: (cardId: string) => boolean;
  private readonly cardExpiresAt?: (cardId: string) => number | undefined;
  private readonly cardPriority: (cardId: string) => CardPriority;
  private readonly isCardPending?: (cardId: string) => boolean;
  private readonly oldestPendingAt?: (isMuted: (agent: string) => boolean) => number | undefined;
  private readonly onActiveChange?: (active: boolean) => void;
  private readonly coalesceMs: number;
  private readonly batchMaxWaitMsOverride?: number;
  private readonly presenceTtlMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  private active = false;
  private disposed = false;
  /** Last Orca snapshot per bot; undefined until the first snapshot after activation (= baseline). */
  private orcaKnown: Map<string, Map<string, OrcaPendingCard> | null> | undefined;
  /** First-observed timestamp per Orca cardId (fallback createdAt for oldestWaitingSec). */
  private orcaFirstSeen = new Map<string, number>();
  /** Every card identity seen since activation (baseline included), insertion-ordered for eviction. */
  private seen = new Set<string>();
  /** Defense-in-depth set of cardIds that already received a one-time `ask_renotify`. */
  private renotified = new Set<string>();
  /** Per channel: newest agent reply time already accounted for. */
  private chatSeen = new Map<string, number>();
  private queue: NotifyEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Cards held while waiting for batchThreshold or batchMaxWaitMin (Q7). */
  private batchCards = new Map<string, Extract<NotifyEvent, { kind: "card" }>>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private batchStartedAt: number | null = null;
  /** Device id -> visible until (epoch ms). Only devices the sender knows are kept (bounded). */
  private presence = new Map<string, number>();
  private delivered = 0;

  constructor(opts: NotificationHubOptions) {
    this.sink = opts.sink;
    this.chat = opts.chat ?? null;
    this.readSettings = opts.settings ?? defaultNotifySettings;
    this.inboxPending = opts.inboxPending ?? (() => 0);
    this.cardUrgent = opts.cardUrgent ?? (() => false);
    this.cardExpiresAt = opts.cardExpiresAt;
    this.cardPriority = opts.cardPriority ?? (() => "normal");
    this.isCardPending = opts.isCardPending;
    this.oldestPendingAt = opts.oldestPendingAt;
    this.onActiveChange = opts.onActiveChange;
    this.coalesceMs = Math.max(0, opts.coalesceMs ?? NOTIFY_COALESCE_MS);
    this.batchMaxWaitMsOverride = opts.batchMaxWaitMs;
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

  /** Pending cards held in the batch buffer awaiting threshold or max-wait timer (Q7). */
  get batchedCount(): number {
    return this.batchCards.size;
  }

  /** True while a batch max-wait timer is currently armed. */
  get hasBatchTimer(): boolean {
    return this.batchTimer !== null;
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

  /** Called when owner notification settings are updated so held batch cards/timers stay in sync. */
  onSettingsChanged(): void {
    if (!this.active || this.disposed) return;
    if (this.batchCards.size === 0) return;
    const settings = this.currentSettings();
    this.pruneBatch(settings);
    if (this.batchCards.size === 0) {
      this.clearBatch();
      return;
    }
    const at = this.now();
    const maxWaitMs = this.batchMaxWaitMs(settings);
    const threshold = Math.max(1, settings.batchThreshold);
    const cards = [...this.batchCards.values()];
    if (shouldFlushCardBatch(cards, this.batchStartedAt, threshold, maxWaitMs, at)) {
      this.deliverBatch(settings, at);
    } else {
      this.rescheduleBatchTimer(settings, at);
    }
  }

  private setActive(next: boolean): void {
    if (next === this.active) return;
    this.active = next;
    this.orcaKnown = undefined;
    this.orcaFirstSeen.clear();
    this.seen.clear();
    this.renotified.clear();
    this.chatSeen.clear();
    this.clearQueue();
    this.clearBatch();
    if (next) this.baselineChat();
    try {
      this.onActiveChange?.(next);
    } catch (e) {
      this.log(`[notify] monitor switch failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  /** Provider registry listener. Handles `ask_created`, `ask_renotify`, and `ask_resolved` (batch pruning). */
  onProviderEvent(e: ProviderChangeEvent): void {
    if (!this.active) return;
    if (e.type === "ask_resolved") {
      this.removeBatchedCard(e.cardId);
      return;
    }
    if (e.type === "ask_renotify") {
      if (!isNotifyCardId(e.cardId)) return;
      if (!this.rememberRenotified(e.cardId)) return;
      const settings = this.currentSettings();
      if (e.priority === "low" || this.safeCardPriority(e.cardId) === "low") return;
      if (isAgentMuted(e.agent, settings.mutedAgents)) return;
      this.enqueue({
        kind: "card",
        cardId: e.cardId,
        agent: e.agent,
        title: e.title,
        urgent: true,
        reminder: true,
        priority: e.priority,
        at: this.now(),
      });
      return;
    }
    if (e.type !== "ask_created") return;
    if (!isNotifyCardId(e.cardId)) return;
    if (!this.remember(e.cardId)) return;
    const settings = this.currentSettings();
    if (e.priority === "low") return;
    if (isAgentMuted(e.agent, settings.mutedAgents)) return;
    // Urgency is looked up when the window closes, never inside the producer's emit.
    this.enqueue({
      kind: "card",
      cardId: e.cardId,
      agent: e.agent,
      title: e.title,
      urgent: e.priority === "high",
      priority: e.priority,
      at: this.now(),
    });
  }

  /** Orca fingerprint observer: announces asks that were not in any earlier snapshot. */
  observeOrca(snapshot: OrcaPendingSnapshot): void {
    if (!this.active) return;
    const prev = this.orcaKnown;
    const next = new Map(prev ?? []);
    const at = this.now();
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
      const currentCardIds = new Set<string>();
      for (const c of list) {
        current.set(c.key, c);
        currentCardIds.add(c.cardId);
        if (!this.orcaFirstSeen.has(c.cardId)) {
          this.orcaFirstSeen.set(c.cardId, c.createdAt ?? at);
        }
      }
      if (before) {
        for (const old of before.values()) {
          if (!currentCardIds.has(old.cardId)) {
            this.orcaFirstSeen.delete(old.cardId);
            this.removeBatchedCard(old.cardId);
          }
        }
      }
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
    const settings = this.currentSettings();
    for (const c of added) {
      if (isAgentMuted(c.agent, settings.mutedAgents)) continue;
      this.enqueue({ kind: "card", cardId: c.cardId, agent: c.agent, title: c.title, urgent: false, at });
    }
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
    const settings = this.currentSettings();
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
      if (isAgentMuted(info.agent, settings.mutedAgents)) continue;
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

  /** Forces the batch max-wait timer to fire now (tests). */
  flushBatchNow(): void {
    if (this.batchTimer) clearTimeout(this.batchTimer);
    this.batchTimer = null;
    this.onBatchTimer();
  }

  dispose(): void {
    if (this.disposed) return;
    this.setActive(false);
    this.disposed = true;
    this.presence.clear();
  }

  // ---- internals -----------------------------------------------------------

  private currentSettings(): NotifySettings {
    try {
      return this.readSettings();
    } catch {
      return defaultNotifySettings();
    }
  }

  private batchMaxWaitMs(settings: NotifySettings): number {
    if (typeof this.batchMaxWaitMsOverride === "number" && Number.isFinite(this.batchMaxWaitMsOverride)) {
      return Math.max(1, this.batchMaxWaitMsOverride);
    }
    return Math.max(1, settings.batchMaxWaitMin) * 60_000;
  }

  private safeCardPriority(cardId: string): CardPriority {
    try {
      return this.cardPriority(cardId);
    } catch {
      return "normal";
    }
  }

  private isPendingCard(cardId: string): boolean {
    if (cardId.startsWith("orca:")) {
      if (!this.orcaKnown) return true;
      for (const m of this.orcaKnown.values()) {
        if (!m) continue;
        for (const c of m.values()) if (c.cardId === cardId) return true;
      }
      const bot = cardId.slice("orca:".length).split(":")[0] ?? "";
      if (this.orcaKnown.get(bot) === null) return true;
      return false;
    }
    if (!this.isCardPending) return true;
    try {
      return this.isCardPending(cardId);
    } catch {
      return true;
    }
  }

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

  private rememberRenotified(cardId: string): boolean {
    if (this.renotified.has(cardId)) return false;
    this.renotified.add(cardId);
    while (this.renotified.size > NOTIFY_SEEN_MAX) {
      const oldest = this.renotified.values().next().value as string;
      this.renotified.delete(oldest);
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

  private clearBatch(): void {
    if (this.batchTimer) clearTimeout(this.batchTimer);
    this.batchTimer = null;
    this.batchStartedAt = null;
    this.batchCards.clear();
  }

  private removeBatchedCard(cardId: string): void {
    if (!this.batchCards.delete(cardId)) return;
    if (this.batchCards.size === 0) {
      this.clearBatch();
      return;
    }
    this.batchStartedAt = earliestBatchAt(this.batchCards.values());
    this.rescheduleBatchTimer(this.currentSettings(), this.now());
  }

  private armBatchTimer(delayMs: number): void {
    if (this.batchTimer) clearTimeout(this.batchTimer);
    const clamped = Math.min(2_147_483_647, Math.max(1, Math.floor(delayMs)));
    this.batchTimer = setTimeout(() => {
      this.batchTimer = null;
      this.onBatchTimer();
    }, clamped);
    (this.batchTimer as { unref?: () => void }).unref?.();
  }

  private rescheduleBatchTimer(settings: NotifySettings, at: number): void {
    if (this.batchCards.size === 0 || this.batchStartedAt === null) {
      this.clearBatch();
      return;
    }
    const maxWaitMs = this.batchMaxWaitMs(settings);
    const deadline = batchFlushDeadline(this.batchCards.values(), this.batchStartedAt, maxWaitMs);
    this.armBatchTimer(Math.max(1, deadline - at));
  }

  private pruneBatch(settings: NotifySettings): void {
    for (const [cardId, card] of [...this.batchCards]) {
      if (isAgentMuted(card.agent, settings.mutedAgents) || card.priority === "low" || this.safeCardPriority(cardId) === "low" || !this.isPendingCard(cardId)) {
        this.batchCards.delete(cardId);
      }
    }
    this.batchStartedAt = this.batchCards.size > 0 ? earliestBatchAt(this.batchCards.values()) : null;
  }

  private onBatchTimer(): void {
    if (!this.active || this.disposed) {
      this.clearBatch();
      return;
    }
    const settings = this.currentSettings();
    this.pruneBatch(settings);
    if (this.batchCards.size === 0) {
      this.clearBatch();
      return;
    }
    this.deliverBatch(settings, this.now());
  }

  private deliverBatch(settings: NotifySettings, at: number): void {
    const cards = [...this.batchCards.values()];
    this.clearBatch();
    if (!cards.length) return;
    this.deliverEvents(cards, settings, at);
  }

  private orcaEligiblePendingCount(settings: NotifySettings): number {
    let n = 0;
    for (const m of this.orcaKnown?.values() ?? []) {
      if (!m) continue;
      for (const c of m.values()) {
        if (isAgentMuted(c.agent, settings.mutedAgents)) continue;
        n++;
      }
    }
    return n;
  }

  private computeBadge(settings: NotifySettings): number {
    const muted = (agent: string) => isAgentMuted(agent, settings.mutedAgents);
    let badge = this.orcaEligiblePendingCount(settings);
    try {
      badge += Math.max(0, this.inboxPending(muted));
    } catch {
      /* badge stays Orca-only */
    }
    return badge;
  }

  private computeOldestWaitingSec(
    cards: readonly Extract<NotifyEvent, { kind: "card" }>[],
    settings: NotifySettings,
    at: number,
  ): number | undefined {
    const muted = (agent: string) => isAgentMuted(agent, settings.mutedAgents);
    let oldest: number | undefined;
    try {
      const inboxOldest = this.oldestPendingAt?.(muted);
      if (typeof inboxOldest === "number" && Number.isFinite(inboxOldest)) oldest = inboxOldest;
    } catch {
      /* ignore */
    }
    for (const m of this.orcaKnown?.values() ?? []) {
      if (!m) continue;
      for (const c of m.values()) {
        if (muted(c.agent)) continue;
        const seenAt = c.createdAt ?? this.orcaFirstSeen.get(c.cardId);
        if (typeof seenAt === "number" && Number.isFinite(seenAt) && (oldest === undefined || seenAt < oldest)) {
          oldest = seenAt;
        }
      }
    }
    for (const c of cards) {
      if (oldest === undefined || c.at < oldest) oldest = c.at;
    }
    if (oldest === undefined) return undefined;
    return Math.min(NOTIFY_OLDEST_WAITING_MAX_SEC, Math.max(0, Math.floor((at - oldest) / 1000)));
  }

  private flush(): void {
    const events = this.queue;
    this.queue = [];
    if (!this.active || events.length === 0) return;
    const at = this.now();
    const settings = this.currentSettings();
    const chats: Extract<NotifyEvent, { kind: "chat" }>[] = [];
    const incomingCards: Extract<NotifyEvent, { kind: "card" }>[] = [];

    for (const e of events) {
      if (isAgentMuted(e.agent, settings.mutedAgents)) continue;
      if (e.kind === "chat") {
        chats.push(e);
        continue;
      }
      const priority = e.priority ?? this.safeCardPriority(e.cardId);
      if (priority === "low") continue;
      if (!this.isPendingCard(e.cardId)) continue;
      if (!e.urgent) {
        if (priority === "high") e.urgent = true;
        else {
          try {
            e.urgent = this.cardUrgent(e.cardId) === true;
          } catch {
            /* unknown urgency = normal */
          }
        }
      }
      if (e.expiresAt === undefined && this.cardExpiresAt) {
        try {
          const exp = this.cardExpiresAt(e.cardId);
          if (typeof exp === "number" && Number.isFinite(exp)) e.expiresAt = exp;
        } catch {
          /* ignore */
        }
      }
      incomingCards.push(e);
    }

    const readyToDeliver: NotifyEvent[] = [...chats];

    if (incomingCards.length > 0 || this.batchCards.size > 0) {
      this.pruneBatch(settings);
      for (const c of incomingCards) {
        const prev = this.batchCards.get(c.cardId);
        const mergedExpires =
          prev?.expiresAt !== undefined && c.expiresAt !== undefined
            ? Math.min(prev.expiresAt, c.expiresAt)
            : (c.expiresAt ?? prev?.expiresAt);
        this.batchCards.set(
          c.cardId,
          prev
            ? {
                ...c,
                urgent: prev.urgent || c.urgent,
                ...(prev.reminder || c.reminder ? { reminder: true as const } : {}),
                ...(mergedExpires !== undefined ? { expiresAt: mergedExpires } : {}),
                at: Math.min(prev.at, c.at),
              }
            : c,
        );
      }
      if (this.batchCards.size === 0) {
        this.clearBatch();
      } else {
        this.batchStartedAt = earliestBatchAt(this.batchCards.values());
        const threshold = Math.max(1, settings.batchThreshold);
        const maxWaitMs = this.batchMaxWaitMs(settings);
        const cards = [...this.batchCards.values()];
        if (shouldFlushCardBatch(cards, this.batchStartedAt, threshold, maxWaitMs, at)) {
          readyToDeliver.push(...cards);
          this.clearBatch();
        } else {
          this.rescheduleBatchTimer(settings, at);
        }
      }
    }

    if (readyToDeliver.length > 0) {
      this.deliverEvents(readyToDeliver, settings, at);
    }
  }

  private deliverEvents(events: readonly NotifyEvent[], settings: NotifySettings, at: number): void {
    const cards = events.filter((e): e is Extract<NotifyEvent, { kind: "card" }> => e.kind === "card");
    const oldestWaitingSec = cards.length > 0 ? this.computeOldestWaitingSec(cards, settings, at) : undefined;
    const deliveries = buildDeliveries(events, this.computeBadge(settings), {
      showPreview: settings.showPreview,
      oldestWaitingSec,
    });
    let targets: readonly NotifyTarget[];
    try {
      targets = this.sink.targets();
    } catch {
      this.log("[notify] could not read the device list");
      return;
    }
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
