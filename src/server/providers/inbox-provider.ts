// The generic HTTP inbox (POST /api/inbox/asks, MCP ask_owner) as a card source. Card ids look like
// `inbox:<24 hex>`. Answers settle the stored ask (the agent reads them back over HTTP / MCP), and the
// inbox store doubles as the answer history for these cards.

import { attachmentOnlyCommentText } from "../card-core";
import { sanitizeAttachmentList, type ResolvedChatAttachment } from "../chat-attachments";
import { CHAT_ATTACH_MAX_COUNT } from "../../shared/agent-chat";
import { MAX_ANSWERS } from "../../shared/answer";
import { clarifySummaryText } from "../../shared/clarify";
import { expiredRejection, isInboxCardId, type GenericInbox, type InboxAppliedDefault, type InboxAskView } from "../inbox";
import { clipSummary } from "../history";
import { compareHistoryNewestFirst } from "../history-media";
import type { Card, ClarifyPayload, CommentPayload, DecisionPayload, DispatchResult, HistoryKind, HistoryRecord } from "../../shared/types";
import type { ClarifyOutcome, ProviderChangeEvent, ProviderQueue, QueueProvider } from "./types";

const KIND: Record<string, HistoryKind> = { answered: "decide", clarify: "clarify", comment: "comment", cancelled: "cancelled" };

/** History line of an ask withdrawn at its deadline (status cancelled, reason "expired"). */
function expiredSummary(applied: InboxAppliedDefault | undefined): string {
  if (applied?.action === "cancel") return "期限切れ・取り下げ（未回答）";
  if (applied?.instead === "irreversible") return "期限切れ・止める（推奨案は取り消せないため適用せず）";
  if (applied?.instead === "renotify") return "期限切れ・止める（再通知は未対応）";
  if (applied?.instead === "no_recommendation") return "期限切れ・止める（推奨案なし）";
  if (applied?.instead === "reversible_unconfirmed") return "期限切れ・止める（推奨案が戻せるか不明なため適用せず）";
  return "期限切れ・止める（未回答）";
}

/** One settled inbox ask as a history row (null while it is still pending). */
export function inboxHistoryRecord(a: InboxAskView): HistoryRecord | null {
  const r = a.resolution;
  if (!r || a.status === "pending") return null;
  let summary: string;
  switch (r.status) {
    case "answered": {
      const answers = Array.isArray(r.answers) ? r.answers : [];
      summary =
        answers
          .map((x) => {
            if (!x || typeof x !== "object") return "";
            if (x.via !== "comment") return x.label;
            const attCount = Array.isArray(x.attachments) ? x.attachments.length : 0;
            const text = (x.comment ?? x.label ?? "").trim();
            if (!text && attCount > 0) return `[コメント] ${attachmentOnlyCommentText(attCount)}`;
            return attCount > 0 ? `[コメント] ${text} (添付${attCount}件)` : `[コメント] ${text}`;
          })
          .filter(Boolean)
          .join(" / ") + (r.note ? ` — ${r.note}` : "");
      // Nobody answered: the deadline applied the recommended option(s).
      if (r.reason === "expired") summary = `期限切れ・推奨案で進行: ${summary}`;
      break;
    }
    case "clarify":
      summary = clarifySummaryText(r.clarify?.reasonText ?? "", r.clarify?.unknownTerms ?? [], r.clarify?.lang);
      break;
    case "comment": {
      const attCount = r.comment?.attachments?.length ?? 0;
      const parts = [
        r.comment?.questionContext && r.comment.questionContext.total > 1 ? `${r.comment.questionContext.index + 1}/${r.comment.questionContext.total} 問目` : "",
        ...(r.comment?.chips ?? []),
        r.comment?.text ?? "",
      ].filter(Boolean);
      summary = parts.length ? parts.join(" / ") : attCount > 0 ? attachmentOnlyCommentText(attCount) : "";
      break;
    }
    default:
      // Records written before onTimeout carry no reason: they read as a plain withdrawal.
      summary = r.reason === "expired" ? expiredSummary(r.appliedDefault) : "取り下げ（未回答）";
  }
  const safeAttachments =
    r.status === "comment" || r.status === "clarify"
      ? sanitizeAttachmentList(r[r.status]?.attachments, CHAT_ATTACH_MAX_COUNT, "/api/comment/attachment")
      : r.status === "answered"
        ? sanitizeAttachmentList(
            (Array.isArray(r.answers) ? r.answers : []).flatMap((ans) => (Array.isArray(ans?.attachments) ? ans.attachments : [])),
            CHAT_ATTACH_MAX_COUNT * MAX_ANSWERS,
            "/api/comment/attachment",
          )
        : [];
  return {
    id: `inbox:${a.id}`,
    cardId: a.cardId,
    source: "inbox",
    agent: a.agent,
    itemNumber: a.itemNumber,
    title: a.title,
    kind: KIND[r.status] ?? "cancelled",
    summary: clipSummary(summary),
    answeredAt: r.answeredAt,
    ...(r.handling ? { handling: r.handling } : {}),
    ...(r.actionOutcome ? { actionOutcome: r.actionOutcome } : {}),
    ...(r.wakeTriggered !== undefined ? { wakeTriggered: r.wakeTriggered } : {}),
    ...(r.onSelect ? { onSelect: r.onSelect } : {}),
    ...(r.readBackAt !== undefined ? { readBackAt: r.readBackAt } : {}),
    ...(safeAttachments.length ? { attachments: safeAttachments } : {}),
  };
}

export class InboxProvider implements QueueProvider {
  readonly id = "inbox" as const;
  readonly name = "Inbox";
  readonly historySource = "inbox" as const;
  readonly ownsHistory = true;
  readonly enabled: boolean;

  constructor(
    readonly inbox: GenericInbox | null,
    readonly disabledReason: string,
  ) {
    this.enabled = inbox !== null;
  }

  ownsCard(cardId: string): boolean {
    return isInboxCardId(cardId);
  }

  private box(): GenericInbox {
    if (!this.inbox) throw new Error("inbox provider is off");
    return this.inbox;
  }

  async fetchQueue(): Promise<ProviderQueue> {
    const box = this.box();
    return { bots: box.bots(), cards: box.pendingCards(), errors: [] };
  }

  async fetchBots() {
    return { bots: this.box().bots() };
  }

  decide(p: DecisionPayload, attachments?: readonly ResolvedChatAttachment[]): DispatchResult | Promise<DispatchResult> {
    return this.box().decide(p, attachments);
  }

  clarify(p: ClarifyPayload, attachments?: readonly ResolvedChatAttachment[]): ClarifyOutcome {
    return this.box().clarify(p, attachments);
  }

  comment(p: CommentPayload, attachments?: readonly ResolvedChatAttachment[]): DispatchResult {
    return this.box().comment(p, attachments);
  }

  /** An ask settled by its deadline default: the 409 that says so (expired_default / expired_stopped). */
  goneReason(cardId: string): Error | null {
    if (!this.inbox || !isInboxCardId(cardId)) return null;
    const ask = this.inbox.get(cardId.slice("inbox:".length));
    return ask ? expiredRejection(ask) : null;
  }

  /** The pending card behind an id (null once answered, withdrawn or expired). */
  peekCard(cardId: string): Card | null {
    if (!this.inbox || !isInboxCardId(cardId)) return null;
    const id = cardId.slice("inbox:".length);
    if (this.inbox.get(id)?.status !== "pending") return null;
    return this.inbox.card(id) ?? this.inbox.pendingCards().find((c) => c.id === cardId) ?? null;
  }

  onChange(cb: (event: ProviderChangeEvent) => void): () => void {
    if (!this.inbox) return () => {};
    return this.inbox.onChange((e) => {
      cb({ ...e, source: "inbox" });
      cb({ type: "queue_changed", source: "inbox", reason: e.type });
    });
  }

  settledAt(cardId: string): number | undefined {
    if (!this.inbox || !isInboxCardId(cardId)) return undefined;
    const at = this.inbox.get(cardId.slice("inbox:".length))?.resolution?.answeredAt;
    return typeof at === "number" && Number.isFinite(at) ? at : undefined;
  }

  settledHistory(limit: number): HistoryRecord[] {
    if (!this.inbox) return [];
    return this.inbox
      .list("all")
      .map(inboxHistoryRecord)
      .filter((r): r is HistoryRecord => r !== null)
      .sort(compareHistoryNewestFirst)
      .slice(0, limit);
  }
}
