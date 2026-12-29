// The offline preview (SWIPEDECK_DEMO=1) as a card source: the built-in sample deck. Answers follow the
// LIVE rules (answers, 押さえて確定, sequences) but are only logged; nothing is ever sent to a bot.

import { attachmentOnlyCommentText, buildDecisionMessage, checkDecisionShape, formatClarifyMessage } from "../card-core";
import type { ResolvedChatAttachment } from "../chat-attachments";
import type { OrcaAdapter } from "../orca-adapter";
import { buildSandboxDeck, SANDBOX_BOTS } from "../sandbox-deck";
import type { Card, ClarifyPayload, CommentPayload, DecisionPayload, DispatchResult } from "../../shared/types";
import type { ClarifyOutcome, ProviderQueue, QueueProvider } from "./types";

export type SandboxLogEntry = { kind: "decide" | "comment" | "clarify"; cardId: string; at: number; detail: string; body?: string };

export class SandboxProvider implements QueueProvider {
  readonly id = "sandbox" as const;
  readonly name = "Sample deck";
  readonly historySource = "sandbox" as const;
  readonly enabled = true;

  constructor(
    private adapter: OrcaAdapter,
    readonly log: SandboxLogEntry[],
  ) {}

  /** Demo mode owns every card id: nothing reaches another provider. */
  ownsCard(): boolean {
    return true;
  }

  async fetchQueue(): Promise<ProviderQueue> {
    return {
      bots: SANDBOX_BOTS.map((b) => ({ ...b, ...(b.workers ? { workers: b.workers.map((w) => ({ ...w })) } : {}) })),
      cards: buildSandboxDeck(),
      errors: [],
    };
  }

  async fetchBots() {
    return {
      bots: SANDBOX_BOTS.map((b) => ({ ...b, ...(b.workers ? { workers: b.workers.map((w) => ({ ...w })) } : {}) })),
    };
  }

  peekCard(cardId: string): Card | null {
    return buildSandboxDeck().find((c) => c.id === cardId) ?? null;
  }

  async decide(p: DecisionPayload, attachments: readonly ResolvedChatAttachment[] = []): Promise<DispatchResult> {
    const sp: DecisionPayload = { ...p, mode: "sandbox" };
    const note = checkDecisionShape(sp);
    const card = this.peekCard(String(sp.cardId));
    let preview: string | undefined;
    if (card) {
      const built = buildDecisionMessage(card, sp, note, { attachments });
      if (built.kind === "send") preview = built.body;
    }
    const result = await this.adapter.dispatchDecision(sp, "sandbox", attachments);
    const detail = sp.answers ? JSON.stringify(sp.answers) : String(sp.direction);
    this.log.push({ kind: "decide", cardId: String(sp.cardId), at: Date.now(), detail, ...(preview ? { body: preview } : {}) });
    return result;
  }

  async clarify(p: ClarifyPayload, attachments?: readonly ResolvedChatAttachment[]): Promise<ClarifyOutcome> {
    const sp: ClarifyPayload = { ...p, mode: "sandbox" };
    const { request, card: _sent, ...result } = await this.adapter.dispatchClarify(sp, "sandbox");
    const card = this.peekCard(String(sp.cardId));
    const body = card ? formatClarifyMessage(card, request, { attachments }).body : undefined;
    this.log.push({ kind: "clarify", cardId: String(sp.cardId), at: Date.now(), detail: request.reasons.join("+"), ...(body ? { body } : {}) });
    return { result, request, card };
  }

  async comment(p: CommentPayload, attachments: readonly ResolvedChatAttachment[] = []): Promise<DispatchResult> {
    const sp: CommentPayload = { ...p, mode: "sandbox" };
    const result = await this.adapter.dispatchComment(sp, "sandbox", attachments);
    const trimmed = String(sp.text ?? "").trim();
    const detail = trimmed ? trimmed.slice(0, 80) : attachments.length ? attachmentOnlyCommentText(attachments.length) : "";
    this.log.push({ kind: "comment", cardId: String(sp.cardId), at: Date.now(), detail });
    return result;
  }
}
