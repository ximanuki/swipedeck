// Orca bots as a card source: the queue comes from the Orca CLI (OrcaAdapter) and answers go back as
// `orca orchestration send` hand-offs. Card ids look like `orca:<bot>:<item number>`.

import type { ResolvedChatAttachment } from "../chat-attachments";
import type { OrcaAdapter } from "../orca-adapter";
import type { BotStatus, ClarifyPayload, CommentPayload, DecisionPayload, DispatchResult } from "../../shared/types";
import type { ClarifyOutcome, FingerprintOptions, ProviderQueue, QueueOptions, QueueProvider } from "./types";

export const ORCA_CARD_PREFIX = "orca:";

export const ORCA_DISABLED_REASON = "the Orca provider is off on this server (Orca CLI not found or SWIPEDUCK_PROVIDERS)";

export class OrcaProvider implements QueueProvider {
  readonly id = "orca" as const;
  readonly name = "Orca";
  readonly historySource = "orca" as const;
  readonly disabledReason = ORCA_DISABLED_REASON;

  constructor(
    readonly adapter: OrcaAdapter,
    readonly enabled: boolean,
  ) {}

  ownsCard(cardId: string): boolean {
    return typeof cardId === "string" && cardId.startsWith(ORCA_CARD_PREFIX);
  }

  get awaitingBot(): number {
    return this.adapter.awaitingBot;
  }

  fetchQueue(opts?: QueueOptions): Promise<ProviderQueue> {
    return this.adapter.fetchQueue(opts);
  }

  async fetchBots(): Promise<{ bots: BotStatus[] }> {
    return { bots: await this.adapter.fetchBots({ includeWork: true }) };
  }

  decide(p: DecisionPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<DispatchResult> {
    return this.adapter.dispatchDecision(p, "live", attachments);
  }

  async clarify(p: ClarifyPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<ClarifyOutcome> {
    const { request, card, ...result } = await this.adapter.dispatchClarify(p, "live", attachments);
    return { result, request, card: card ?? null };
  }

  comment(p: CommentPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<DispatchResult> {
    return this.adapter.dispatchComment(p, "live", attachments);
  }

  fingerprint(opts?: FingerprintOptions): Promise<string> {
    return this.adapter.fingerprint(opts);
  }

  peekCard(cardId: string) {
    return this.adapter.peekCard(cardId);
  }
}
