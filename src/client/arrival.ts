// In-page arrival handling (#411 PR1): new questions and new agent replies go through one rule.
//   visible page -> the arrival sound, no OS notification
//   hidden page  -> no sound; one OS notification through the service worker, and only when the
//                   switch is on, permission is granted, no other tab of this app is on screen (it
//                   plays the sound) and no working Web Push would show the arrival too
// The unread blink and the app badge are rendered elsewhere and are not affected.
// Notifications are shown with ServiceWorkerRegistration.showNotification: the Notification
// constructor throws on Android Chrome.

import type { ChatUnreadSummary } from "../shared/chat-unread";
import {
  NOTIFY_AGENT_MAX,
  NOTIFY_TITLE_MAX,
  batchFlushDeadline,
  cardOpenPath,
  chatOpenPath,
  clipNotifyText,
  defaultNotifySettings,
  earliestBatchAt,
  formatCardWaitingSummary,
  isAgentMuted,
  shouldFlushCardBatch,
  type NotifySettings,
} from "../shared/notify";
import { ASSET_VERSION } from "./build-meta";

export type ArrivalItem =
  | {
      kind: "card";
      cardId: string;
      agent: string;
      title: string;
      urgent?: boolean;
      reminder?: true;
      expiresAt?: number;
      priority?: "high" | "normal" | "low";
    }
  | { kind: "chat"; agent: string; channel: string; excerpt: string };

type CardArrival = Extract<ArrivalItem, { kind: "card" }>;
type ChatArrival = Extract<ArrivalItem, { kind: "chat" }>;

export type NotifyPermission = NotificationPermission | "unsupported";

/**
 * `active`: a Web Push subscription that the server can deliver to; `unconfigured`: a subscription
 * exists but the server has Web Push off or uses another key; `inactive`: the subscription matches,
 * but this device's Web Push client says it is not delivering (stale, over the device limit, not
 * saved); `none`: no subscription. Only `active` keeps a hidden tab from notifying.
 */
export type PushCoverage = "none" | "active" | "unconfigured" | "inactive";

export interface ArrivalEnv {
  visible: boolean;
  enabled: boolean;
  permission: NotifyPermission;
  push: PushCoverage;
}

export function decideArrival(env: ArrivalEnv): { sound: boolean; osNotification: boolean } {
  if (env.visible) return { sound: true, osNotification: false };
  return { sound: false, osNotification: env.enabled && env.permission === "granted" && env.push !== "active" };
}

/**
 * A card batch and a reply that land together are two calls (queue fetch, unread fetch). One sound
 * covers both, so arrivals closer together than this do not tick again.
 */
export const ARRIVAL_SOUND_COALESCE_MS = 1000;

export interface PageNotification {
  title: string;
  body: string;
  /** Same tag rule as the service worker: a second copy on this device replaces the first. */
  tag: string;
  /** Same-origin deep link opened on tap, `/` for the inbox. */
  path: string;
  /** True for onTimeout:"renotify" reminders so the OS alerts again on the same card tag. */
  renotify?: boolean;
  /** True for urgent / reminder notifications so the OS keeps them visible. */
  requireInteraction?: boolean;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface BuildArrivalOptions {
  /** Q6: when false (default), omit question titles and reply excerpts. */
  showPreview?: boolean;
  /** Locale used for waiting-time summary ("ja" or "en"). */
  locale?: "ja" | "en";
  /** Oldest waiting card age in seconds. */
  oldestWaitingSec?: number;
  /** Total pending card count (defaults to card arrival count). */
  totalPending?: number;
}

/**
 * Text that may appear on a lock screen: by default (showPreview: false, Q6) sender + waiting count
 * and age only; when showPreview: true, sender + question title or sender + reply opening (80 chars).
 * Several arrivals of one kind become a single notification.
 */
export function buildArrivalNotifications(
  items: readonly ArrivalItem[],
  t: Translate,
  displayName: (agent: string) => string,
  opts: BuildArrivalOptions = {},
): PageNotification[] {
  const showPreview = opts.showPreview === true;
  const locale: "ja" | "en" = opts.locale ?? (t("notify.chat.fallback").includes("返信") ? "ja" : "en");
  const name = (agent: string) => clipNotifyText(displayName(agent), NOTIFY_AGENT_MAX);
  const cards = items.filter((i): i is Extract<ArrivalItem, { kind: "card" }> => i.kind === "card");
  const chats = items.filter((i): i is ChatArrival => i.kind === "chat");
  const out: PageNotification[] = [];

  const card = cards[0];
  if (card) {
    const reminder = cards.some((c) => c.reminder === true);
    const urgent = cards.some((c) => c.urgent === true || c.reminder === true);
    const waitingSummary = formatCardWaitingSummary(
      { count: cards.length, badge: opts.totalPending, oldestWaitingSec: opts.oldestWaitingSec },
      locale,
    );
    const singleTitleKey = reminder ? "notify.card.reminder" : "notify.card.title";
    const multiTitleKey = reminder ? "notify.cards.reminder" : "notify.cards.title";
    const flags = {
      ...(reminder ? { renotify: true } : {}),
      ...(urgent ? { requireInteraction: true } : {}),
    };
    if (!showPreview) {
      out.push(cards.length === 1
        ? { title: t(singleTitleKey, { agent: name(card.agent) }), body: waitingSummary, tag: `card:${card.cardId}`, path: cardOpenPath(card.cardId), ...flags }
        : { title: t(multiTitleKey, { n: cards.length }), body: waitingSummary, tag: "cards", path: "/", ...flags });
    } else {
      const title = clipNotifyText(card.title);
      out.push(cards.length === 1
        ? { title: t(singleTitleKey, { agent: name(card.agent) }), body: title, tag: `card:${card.cardId}`, path: cardOpenPath(card.cardId), ...flags }
        : {
            title: t(multiTitleKey, { n: cards.length }),
            body: t("notify.more", { first: `${name(card.agent)}: ${title}`, n: cards.length - 1 }),
            tag: "cards",
            path: "/",
            ...flags,
          });
    }
  }

  const chat = chats[0];
  if (chat) {
    if (!showPreview) {
      out.push(chats.length === 1
        ? { title: t("notify.chat.title", { agent: name(chat.agent) }), body: t("notify.chat.fallback"), tag: `chat:${chat.channel}`, path: chatOpenPath(chat.agent, chat.channel) }
        : { title: t("notify.chats.title", { n: chats.length }), body: t("notify.chat.fallback"), tag: "chats", path: "/" });
    } else {
      const text = clipNotifyText(chat.excerpt, NOTIFY_TITLE_MAX) || t("notify.chat.fallback");
      out.push(chats.length === 1
        ? { title: t("notify.chat.title", { agent: name(chat.agent) }), body: text, tag: `chat:${chat.channel}`, path: chatOpenPath(chat.agent, chat.channel) }
        : {
            title: t("notify.chats.title", { n: chats.length }),
            body: t("notify.more", { first: `${name(chat.agent)}: ${text}`, n: chats.length - 1 }),
            tag: "chats",
            path: "/",
          });
    }
  }
  return out;
}

/**
 * Finds channels whose newest unread reply is newer than anything seen before. The first summary
 * is the baseline: replies that were already unread when the page opened are not arrivals. The
 * high-water marks never go down, so reading a channel and a late stale summary cannot re-announce.
 */
export function createChatArrivalTracker(): { observe(summary: ChatUnreadSummary): ChatArrival[] } {
  const seen = new Map<string, number>();
  let primed = false;
  return {
    observe(summary) {
      const out: ChatArrival[] = [];
      for (const [agent, entry] of Object.entries(summary.byAgent)) {
        for (const channel of entry.unreadChannels) {
          const unread = summary.byChannel[channel];
          if (!unread || unread.latestAt <= (seen.get(channel) ?? -Infinity)) continue;
          seen.set(channel, unread.latestAt);
          if (primed) out.push({ kind: "chat", agent, channel, excerpt: unread.excerpt ?? "" });
        }
      }
      primed = true;
      // Newest first: a combined notification quotes the latest reply.
      return out.sort((a, b) => summary.byChannel[b.channel]!.latestAt - summary.byChannel[a.channel]!.latestAt);
    },
  };
}

/** Replies to the conversation that is open on a visible page are read as they arrive. */
export function withoutViewedChannel(items: ChatArrival[], visible: boolean, viewing: string | null): ChatArrival[] {
  return visible && viewing ? items.filter((i) => i.channel !== viewing) : items;
}

function sameKey(key: ArrayBuffer, encoded: string): boolean {
  let expected: string;
  try {
    expected = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return false;
  }
  const bytes = new Uint8Array(key);
  return bytes.length === expected.length && bytes.every((b, i) => b === expected.charCodeAt(i));
}

interface PushRegistration {
  pushManager?: { getSubscription(): Promise<{ options?: { applicationServerKey?: ArrayBuffer | null } } | null> };
}

/**
 * `serverKey` is the key `/api/health` advertises: null when the server has Web Push off, undefined
 * while health has not answered yet (an existing subscription is then assumed to work).
 * `delivering` is the Web Push client's verdict: true only in its `on` state, false in any other
 * settled state, undefined while it is still checking (EVAL_411_PR3 P2-10).
 */
export async function pushCoverage(
  registration: PushRegistration,
  serverKey: string | null | undefined,
  delivering?: boolean,
): Promise<PushCoverage> {
  let subscription;
  try {
    subscription = await registration.pushManager?.getSubscription();
  } catch {
    return "none";
  }
  if (!subscription) return "none";
  if (serverKey === undefined) return "active";
  if (serverKey === null) return "unconfigured";
  const key = subscription.options?.applicationServerKey;
  if (key && !sameKey(key, serverKey)) return "unconfigured";
  return delivering === false ? "inactive" : "active";
}

const VISIBLE_TAB_LOCK = "swipedeck:visible";
/** Versioned like the worker's SHELL entry, so the cached icon is the one shown. */
const NOTIFY_ICON = `/icons/icon-192.png?v=${ASSET_VERSION}`;

export type VisibleTabProbe = (() => Promise<boolean>) & {
  /** Re-reads visibility and readiness (call when `ready()` may have changed). */
  sync(): void;
};

/**
 * Holds a shared Web Lock while this page is visible and able to announce (`ready`: the queue is
 * loaded and not failing), and returns a probe for "is another tab of this app taking care of
 * arrivals?". A visible tab that cannot load stays silent, so it must not hold the others back.
 * Without Web Locks (or when `request` throws) the probe answers false and each tab decides alone.
 */
export function trackVisibleTab(
  doc: Pick<Document, "visibilityState" | "addEventListener">,
  locks: Pick<LockManager, "request" | "query"> | undefined,
  ready: () => boolean = () => true,
): VisibleTabProbe {
  let release: (() => void) | null = null;
  const sync = (): void => {
    if (!locks) return;
    if (doc.visibilityState !== "visible" || !ready()) {
      release?.();
      release = null;
    } else if (!release) {
      let resolveHeld!: () => void;
      const held = new Promise<void>((resolve) => {
        resolveHeld = resolve;
      });
      release = resolveHeld;
      try {
        void locks.request(VISIBLE_TAB_LOCK, { mode: "shared" }, () => held).catch(() => {
          if (release === resolveHeld) release = null;
        });
      } catch {
        // A non-standard implementation that throws instead of rejecting: behave as without locks.
        release = null;
      }
    }
  };
  if (locks) doc.addEventListener("visibilitychange", sync);
  sync();
  const probe = (async () => {
    if (!locks) return false;
    try {
      return ((await locks.query()).held ?? []).some((lock) => lock.name === VISIBLE_TAB_LOCK);
    } catch {
      return false;
    }
  }) as VisibleTabProbe;
  probe.sync = sync;
  return probe;
}

/**
 * What is still waiting, for closing notifications that were dealt with elsewhere (SPEC §7 #10:
 * answered on another device, read in another window). A list left undefined is unknown, and
 * notifications of that kind are left alone.
 */
export interface ResolvedScope {
  /** Ids of every card still waiting on the server. */
  cards?: ReadonlySet<string>;
  /** Channels that still have unread replies. */
  unreadChannels?: ReadonlySet<string>;
  /**
   * When the lists were requested (ms since epoch). Only notifications shown before then are judged:
   * a newer one may be about something the lists do not include yet.
   */
  asOf: number;
}

/** One complete list of what is waiting (card ids, or channels with unread replies). */
export interface WaitingList {
  ids: ReadonlySet<string>;
  /** When it was requested (ms since epoch). */
  asOf: number;
}

export interface WaitingConfirmer {
  /**
   * A list that answered completely (no failed source). Returns what may be treated as resolved:
   * everything waiting in this list or the one before it, judged as of the earlier request — so
   * only something missing from two lists in a row counts as done. Null for the first list.
   */
  observe(list: WaitingList): WaitingList | null;
  /** A fetch failed or came back partial: it proves nothing, and the next list starts over. */
  reset(): void;
}

/**
 * One empty or short list is not proof that a question was answered: Orca's bot list can be briefly
 * empty and an item can be missing for one poll, both without an error (the hub guards the same gap
 * on the server). A notification is closed only when two complete lists in a row lack it; a failed
 * or partial fetch breaks the run (EVAL_411_PR3_R2 N-1).
 */
export function createWaitingConfirmer(): WaitingConfirmer {
  let previous: WaitingList | null = null;
  return {
    observe(list) {
      const before = previous;
      previous = { ids: new Set(list.ids), asOf: list.asOf };
      if (!before) return null;
      return { ids: new Set([...before.ids, ...list.ids]), asOf: Math.min(before.asOf, list.asOf) };
    },
    reset() {
      previous = null;
    },
  };
}

/** True when the notification with `tag` is about nothing that is still waiting. */
export function isResolvedTag(tag: string, scope: ResolvedScope): boolean {
  if (scope.cards) {
    if (tag.startsWith("card:")) return !scope.cards.has(tag.slice("card:".length));
    if (tag === "cards" || tag === "swipedeck-inbox") return scope.cards.size === 0;
  }
  if (scope.unreadChannels) {
    if (tag.startsWith("chat:")) return !scope.unreadChannels.has(tag.slice("chat:".length));
    if (tag === "chats") return scope.unreadChannels.size === 0;
  }
  return false;
}

interface ShownNotification {
  readonly tag: string;
  readonly timestamp?: number;
  readonly data?: unknown;
  close(): void;
}

/**
 * When a notification was shown: `data.shownAt` (set by the worker and the page), else the browser's
 * `timestamp` (Chrome). Undefined when neither is known (then it is never judged).
 */
function shownAt(n: ShownNotification): number | undefined {
  const at = (n.data as { shownAt?: unknown } | null | undefined)?.shownAt;
  if (typeof at === "number" && Number.isFinite(at)) return at;
  return typeof n.timestamp === "number" && n.timestamp > 0 ? n.timestamp : undefined;
}

type NotificationSource = { getNotifications?(): Promise<readonly ShownNotification[]> } | undefined;

/** This device's notifications that `scope` shows to be resolved (shown before `scope.asOf`). */
export async function resolvedNotifications(registration: NotificationSource, scope: ResolvedScope): Promise<ShownNotification[]> {
  if (!registration || typeof registration.getNotifications !== "function") return [];
  let shown: readonly ShownNotification[];
  try {
    shown = await registration.getNotifications();
  } catch {
    return [];
  }
  return shown.filter((n) => {
    const at = shownAt(n);
    return at !== undefined && at < scope.asOf && isResolvedTag(n.tag, scope);
  });
}

/** Closes this device's notifications whose question or reply has been dealt with. Returns how many. */
export async function closeResolvedNotifications(registration: NotificationSource, scope: ResolvedScope): Promise<number> {
  let closed = 0;
  for (const n of await resolvedNotifications(registration, scope)) {
    try {
      n.close();
      closed += 1;
    } catch {
      /* Already gone. */
    }
  }
  return closed;
}

export interface ArrivalRegistration extends PushRegistration {
  showNotification(title: string, options?: NotificationOptions): Promise<void>;
}

export interface ArrivalDeps {
  playSound(): void;
  visible(): boolean;
  /** True when another tab of this app is on screen. */
  otherTabVisible(): Promise<boolean>;
  enabled(): boolean;
  permission(): NotifyPermission;
  registration(): Promise<ArrivalRegistration | undefined>;
  serverKey(): string | null | undefined;
  /** The Web Push client's verdict (see `pushCoverage`); omitted = unknown. */
  pushDelivering?(): boolean | undefined;
  /** Q6: whether to include question titles / reply excerpts (default false). */
  showPreview?(): boolean;
  /** U3 Q6–Q9 settings provider for hidden-tab batching and mute checks. */
  settings?(): Pick<NotifySettings, "showPreview" | "batchThreshold" | "batchMaxWaitMin" | "mutedAgents">;
  /** Optional pending-card predicate used to prune resolved cards before delivering a held batch. */
  isCardPending?(cardId: string): boolean;
  /** Optional override for batch max wait in ms (tests only). */
  batchMaxWaitMs?: number;
  /** Wall clock in epoch ms for batching deadlines (defaults to Date.now). */
  clock?(): number;
  /** Timer hooks (tests). */
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  /** Oldest waiting card age in seconds for waiting-summary copy. */
  oldestWaitingSec?(): number | undefined;
  /** Total pending card count for waiting-summary copy. */
  totalPending?(): number | undefined;
  /** Locale for waiting-summary copy ("ja" or "en"). */
  locale?(): "ja" | "en";
  t: Translate;
  displayName(agent: string): string;
  now(): number;
}

export interface ArrivalAnnouncer {
  announce(items: readonly ArrivalItem[]): Promise<void>;
  /** Prunes resolved cards from any held hidden-tab batch buffer and cancels the timer if empty. */
  syncPendingCards(pendingCardIds: ReadonlySet<string>): void;
  /** Re-evaluates any held hidden-tab batch after notification settings change. */
  onSettingsChanged(): void;
  /** Clears any held hidden-tab batch buffer and cancels its timer (e.g. when the tab becomes visible). */
  clearBatch(): void;
  /** Cancels timers on teardown. */
  dispose(): void;
  readonly batchedCount: number;
  readonly hasBatchTimer: boolean;
}

interface BufferedCard extends CardArrival {
  at: number;
  urgent: boolean;
}

export function createArrivalAnnouncer(deps: ArrivalDeps): ArrivalAnnouncer {
  let lastSoundAt = -Infinity;
  const batchCards = new Map<string, BufferedCard>();
  let batchTimer: unknown = null;
  let batchStartedAt: number | null = null;
  const clock = deps.clock ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  const currentSettings = (): Pick<NotifySettings, "showPreview" | "batchThreshold" | "batchMaxWaitMin" | "mutedAgents"> => {
    if (deps.settings) return deps.settings();
    const base = defaultNotifySettings();
    return { ...base, showPreview: deps.showPreview?.() === true };
  };

  const resolveMaxWaitMs = (s: Pick<NotifySettings, "batchMaxWaitMin">): number =>
    deps.batchMaxWaitMs !== undefined ? Math.max(1, deps.batchMaxWaitMs) : Math.max(1, s.batchMaxWaitMin) * 60_000;

  const clearBatch = (): void => {
    if (batchTimer !== null) clearTimer(batchTimer);
    batchTimer = null;
    batchStartedAt = null;
    batchCards.clear();
  };

  const pruneBatch = (s: Pick<NotifySettings, "mutedAgents">): void => {
    for (const [cardId, card] of [...batchCards]) {
      if (card.priority === "low" || isAgentMuted(card.agent, s.mutedAgents) || (deps.isCardPending && !deps.isCardPending(cardId))) {
        batchCards.delete(cardId);
      }
    }
    batchStartedAt = batchCards.size > 0 ? earliestBatchAt(batchCards.values()) : null;
  };

  const showItems = async (items: readonly ArrivalItem[], s: Pick<NotifySettings, "showPreview">): Promise<void> => {
    if (!items.length) return;
    if (deps.visible() || !deps.enabled() || deps.permission() !== "granted") return;
    if (await deps.otherTabVisible()) return;
    const registration = await deps.registration().catch(() => undefined);
    if (!registration) return;
    const push = await pushCoverage(registration, deps.serverKey(), deps.pushDelivering?.());
    // Re-read after the awaits: the owner may have come back or turned the switch off meanwhile.
    const env = { visible: deps.visible(), enabled: deps.enabled(), permission: deps.permission(), push };
    if (!decideArrival(env).osNotification) return;
    const showPreview = deps.showPreview ? deps.showPreview() === true : s.showPreview === true;
    for (const n of buildArrivalNotifications(items, deps.t, deps.displayName, {
      showPreview,
      oldestWaitingSec: deps.oldestWaitingSec?.(),
      totalPending: deps.totalPending?.(),
      locale: deps.locale?.(),
    })) {
      try {
        await registration.showNotification(n.title, {
          body: n.body,
          tag: n.tag,
          icon: NOTIFY_ICON,
          ...(n.renotify ? { renotify: true } : {}),
          ...(n.requireInteraction ? { requireInteraction: true } : {}),
          data: { path: n.path, shownAt: Date.now() },
        } as NotificationOptions);
      } catch {
        /* Permission can be revoked between the check and the call. */
      }
    }
  };

  const armBatchTimer = (delayMs: number): void => {
    if (batchTimer !== null) clearTimer(batchTimer);
    const clamped = Math.min(2_147_483_647, Math.max(1, Math.floor(delayMs)));
    batchTimer = setTimer(() => {
      batchTimer = null;
      const s = currentSettings();
      pruneBatch(s);
      if (batchCards.size === 0) {
        clearBatch();
        return;
      }
      const cards = [...batchCards.values()];
      clearBatch();
      void showItems(cards, s);
    }, clamped);
  };

  const rescheduleBatchTimer = (s: Pick<NotifySettings, "batchMaxWaitMin">, at: number): void => {
    if (batchCards.size === 0 || batchStartedAt === null) {
      clearBatch();
      return;
    }
    const deadline = batchFlushDeadline(batchCards.values(), batchStartedAt, resolveMaxWaitMs(s));
    armBatchTimer(Math.max(1, deadline - at));
  };

  return {
    get batchedCount() {
      return batchCards.size;
    },
    get hasBatchTimer() {
      return batchTimer !== null;
    },
    clearBatch,
    dispose: clearBatch,
    syncPendingCards(pendingCardIds) {
      if (batchCards.size === 0) return;
      let changed = false;
      for (const cardId of [...batchCards.keys()]) {
        if (!pendingCardIds.has(cardId)) {
          batchCards.delete(cardId);
          changed = true;
        }
      }
      if (!changed) return;
      if (batchCards.size === 0) {
        clearBatch();
        return;
      }
      batchStartedAt = earliestBatchAt(batchCards.values());
      const s = currentSettings();
      const at = clock();
      if (shouldFlushCardBatch([...batchCards.values()], batchStartedAt, Math.max(1, s.batchThreshold), resolveMaxWaitMs(s), at)) {
        const cards = [...batchCards.values()];
        clearBatch();
        void showItems(cards, s);
      } else {
        rescheduleBatchTimer(s, at);
      }
    },
    onSettingsChanged() {
      if (batchCards.size === 0) return;
      const s = currentSettings();
      pruneBatch(s);
      if (batchCards.size === 0) {
        clearBatch();
        return;
      }
      const at = clock();
      const cards = [...batchCards.values()];
      if (shouldFlushCardBatch(cards, batchStartedAt, Math.max(1, s.batchThreshold), resolveMaxWaitMs(s), at)) {
        clearBatch();
        void showItems(cards, s);
      } else {
        rescheduleBatchTimer(s, at);
      }
    },
    async announce(items) {
      if (!items.length) return;
      if (deps.visible()) {
        clearBatch();
        const now = deps.now();
        if (now - lastSoundAt < ARRIVAL_SOUND_COALESCE_MS) return;
        lastSoundAt = now;
        deps.playSound();
        return;
      }
      if (!deps.enabled() || deps.permission() !== "granted") return;
      if (await deps.otherTabVisible()) return;
      const registration = await deps.registration().catch(() => undefined);
      if (!registration) return;
      const push = await pushCoverage(registration, deps.serverKey(), deps.pushDelivering?.());
      // Re-read after the awaits: the owner may have come back or turned the switch off meanwhile.
      const env = { visible: deps.visible(), enabled: deps.enabled(), permission: deps.permission(), push };
      if (!decideArrival(env).osNotification) {
        if (env.push === "active" || env.visible) clearBatch();
        return;
      }

      const s = currentSettings();
      const at = clock();
      const ready: ArrivalItem[] = [];
      const incomingCards: CardArrival[] = [];
      for (const item of items) {
        if (item.kind === "chat") {
          if (!isAgentMuted(item.agent, s.mutedAgents)) ready.push(item);
        } else {
          if (item.priority === "low" || isAgentMuted(item.agent, s.mutedAgents)) continue;
          incomingCards.push(item);
        }
      }

      if (incomingCards.length > 0 || batchCards.size > 0) {
        pruneBatch(s);
        for (const c of incomingCards) {
          const prev = batchCards.get(c.cardId);
          const urgent = c.urgent === true || c.priority === "high" || c.reminder === true;
          const mergedExpires =
            prev?.expiresAt !== undefined && c.expiresAt !== undefined
              ? Math.min(prev.expiresAt, c.expiresAt)
              : (c.expiresAt ?? prev?.expiresAt);
          batchCards.set(
            c.cardId,
            prev
              ? {
                  ...c,
                  urgent: prev.urgent || urgent,
                  ...(prev.reminder || c.reminder ? { reminder: true as const } : {}),
                  ...(mergedExpires !== undefined ? { expiresAt: mergedExpires } : {}),
                  at: Math.min(prev.at, at),
                }
              : { ...c, urgent, at },
          );
        }
        if (batchCards.size === 0) {
          clearBatch();
        } else {
          batchStartedAt = earliestBatchAt(batchCards.values());
          const threshold = Math.max(1, s.batchThreshold);
          const maxWaitMs = resolveMaxWaitMs(s);
          const cards = [...batchCards.values()];
          if (shouldFlushCardBatch(cards, batchStartedAt, threshold, maxWaitMs, at)) {
            ready.push(...cards);
            clearBatch();
          } else {
            rescheduleBatchTimer(s, at);
          }
        }
      }

      if (!ready.length) return;
      const showPreview = deps.showPreview ? deps.showPreview() === true : s.showPreview === true;
      for (const n of buildArrivalNotifications(ready, deps.t, deps.displayName, {
        showPreview,
        oldestWaitingSec: deps.oldestWaitingSec?.(),
        totalPending: deps.totalPending?.(),
        locale: deps.locale?.(),
      })) {
        try {
          await registration.showNotification(n.title, {
            body: n.body,
            tag: n.tag,
            icon: NOTIFY_ICON,
            ...(n.renotify ? { renotify: true } : {}),
            ...(n.requireInteraction ? { requireInteraction: true } : {}),
            data: { path: n.path, shownAt: Date.now() },
          } as NotificationOptions);
        } catch {
          /* Permission can be revoked between the check and the call. */
        }
      }
    },
  };
}
