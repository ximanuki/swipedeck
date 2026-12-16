import type { DeckState } from "./state";
import type { PendingState } from "./undo";

export type QueueStage = "loading" | "offline" | "partial" | "welcome" | "later" | "filtered" |
  "pending" | "sending" | "verifying" | "uncertain" | "changed" | "expired" | "stopped" | "working" | "done";

export interface QueueContext {
  loaded: boolean;
  disconnected: boolean;
  demo: boolean;
  hasInbox: boolean;
  awaitingBot: number;
  working: number;
  entries: readonly { state: PendingState }[];
}

/** Selection, dispatch and receipt are different events. Never infer delivery
 * from an empty list, including when a filter hides the last unanswered ask. */
export function queueStage(state: DeckState, ctx: QueueContext): QueueStage {
  if (!ctx.loaded) return ctx.disconnected ? "offline" : "loading";
  for (const stage of ["verifying", "pending", "sending"] as const) {
    if (ctx.entries.some((e) => e.state === stage)) return stage;
  }
  if (state.history.some((h) => h.deliveryIssue === "unknown")) return "uncertain";
  if (ctx.disconnected) return "offline";
  if (state.errors.length) return "partial";
  if (state.filterBot) return "filtered";
  if (state.cards.length) return "later";
  if (state.history.at(-1)?.deliveryIssue === "changed") return "changed";
  if (state.history.at(-1)?.deliveryIssue === "expired") return "expired";
  if (state.history.at(-1)?.deliveryIssue === "stopped") return "stopped";
  if (ctx.demo && state.processed) return "done";
  if (ctx.awaitingBot || ctx.working) return "working";
  return state.processed > 0 ? "done" : "welcome";
}

export function selectedCount(state: DeckState): number {
  return state.history.reduce((n, h) => n + (h.deliveryIssue ? 0 : 1), 0);
}
