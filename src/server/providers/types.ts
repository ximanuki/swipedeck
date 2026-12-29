// Card sources ("providers") behind the deck. Each one lists cards and takes the owner's answers for
// the cards it owns; ProviderRegistry (./registry.ts) merges them and routes answers by card id.
//
// Built in: Orca bots (./orca-provider.ts), the generic HTTP inbox (./inbox-provider.ts) and the
// offline sample deck for SWIPEDECK_DEMO=1 (./sandbox-provider.ts). New sources implement
// QueueProvider and register in createApp; nothing else in the server needs to know them.

import type { ClarifyRequest } from "../card-core";
import type { ResolvedChatAttachment } from "../chat-attachments";
import type { BotStatus, Card, CardPriority, ClarifyPayload, CommentPayload, DecisionPayload, DispatchResult, HistoryRecord, HistorySource } from "../../shared/types";

export type ProviderId = "orca" | "inbox" | "sandbox" | (string & {});

export interface ProviderQueue {
  bots: BotStatus[];
  cards: Card[];
  /** Partial failures (one bot, one item) that still let the rest of the queue show. */
  errors: string[];
  /** LIVE Orca: answered asks hidden until their bot moves them on (二重表示ガード). */
  awaitingBot?: number;
}

/** What changed, for the live stream (`GET /api/events`). Never carries tokens or file paths. */
/** Fingerprint poll options. `light`: background-only poll (#411), skips on-screen-only data. */
export interface FingerprintOptions {
  light?: boolean;
}

export type ProviderChangeEvent =
  | { type: "queue_changed"; source: ProviderId; reason?: string }
  | { type: "ask_created"; source: ProviderId; askId: string; cardId: string; agent: string; itemNumber: number; title: string; priority?: CardPriority }
  | { type: "ask_renotify"; source: ProviderId; askId: string; cardId: string; agent: string; itemNumber: number; title: string; priority?: CardPriority }
  | { type: "ask_resolved"; source: ProviderId; askId: string; cardId: string; agent: string; itemNumber: number; title: string; status: string; reason?: "expired" };

export interface ClarifyOutcome {
  result: DispatchResult;
  request: ClarifyRequest;
  /** The card the request was about (for the lexicon source `Bot#n`); null when it is not known. */
  card: Card | null;
}

/** `reuse`: a poll caused this request, so a polled source may answer it from what that poll just read. */
export interface QueueOptions {
  reuse?: boolean;
}

export interface QueueProvider {
  id: ProviderId;
  name: string;
  /** False when configured off (SWIPEDECK_PROVIDERS, missing CLI, broken token). Its cards are refused. */
  enabled: boolean;
  /** Why it is off; the 403 message for answers routed to it. */
  disabledReason?: string;
  /** History label for answers on its cards. */
  historySource: HistorySource;
  /**
   * True when the provider keeps its own settled history (the inbox store): the registry then reads
   * it through `settledHistory` instead of recording answers itself.
   */
  ownsHistory?: boolean;
  /** Whether a card id belongs to this provider (decide / clarify / comment routing). */
  ownsCard(cardId: string): boolean;
  fetchQueue(opts?: QueueOptions): Promise<ProviderQueue>;
  fetchBots?(): Promise<{ bots: BotStatus[]; errors?: string[] }>;
  decide(payload: DecisionPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<DispatchResult> | DispatchResult;
  clarify(payload: ClarifyPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<ClarifyOutcome> | ClarifyOutcome;
  comment(payload: CommentPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<DispatchResult> | DispatchResult;
  /** Push notifications of changes (inbox). Returns the unsubscribe function. */
  onChange?(cb: (event: ProviderChangeEvent) => void): () => void;
  /** Cheap change detector polled while a live stream is open (Orca has no push channel). */
  fingerprint?(opts?: FingerprintOptions): Promise<string>;
  /** The cached card behind an id, read before an answer is sent (history title / agent). */
  peekCard?(cardId: string): Card | null;
  /**
   * Why a card that `peekCard` no longer finds refuses answers, when the source knows better than
   * "left the queue" (an inbox ask settled by its deadline default). Null otherwise.
   */
  goneReason?(cardId: string): Error | null;
  /** Answers settled outside the registry's own log (the inbox store), newest first. */
  settledHistory?(limit: number): HistoryRecord[];
  /** When an `ownsHistory` source settled a card: the `answeredAt` of its history row. */
  settledAt?(cardId: string): number | undefined;
  /** Hidden-after-answer count, also reported when the provider's queue failed. */
  readonly awaitingBot?: number;
}
