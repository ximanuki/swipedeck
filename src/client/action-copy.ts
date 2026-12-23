import type { ActionOutcome, HistoryRecord, WhitelistedActionId } from "../shared/types";
import { getLocale, t } from "./i18n";

type Copy = { badge: string; confirm: string; receipt: string; hold?: string };
const ja: Record<WhitelistedActionId, Copy> = {
  record_only: { badge: "記録のみ", confirm: "回答を記録", receipt: "回答を記録しました" },
  item_done: { badge: "即完了", confirm: "完了にする", receipt: "完了にしました" },
  item_cancel: { badge: "即却下", confirm: "却下する", receipt: "却下しました" },
  item_wait: { badge: "即待機", confirm: "待機にする", receipt: "待機にしました" },
  gh_pr_merge: { badge: "即マージ", confirm: "マージする", hold: "長押しでマージ", receipt: "マージしました" },
  preset_runbook: { badge: "自動実行", confirm: "今すぐ実行", hold: "長押しで実行", receipt: "実行しました" },
};
const en: typeof ja = {
  record_only: { badge: "Record only", confirm: "Save answer", receipt: "Answer recorded" },
  item_done: { badge: "Auto-complete", confirm: "Mark complete", receipt: "Marked complete" },
  item_cancel: { badge: "Auto-cancel", confirm: "Cancel item", receipt: "Item cancelled" },
  item_wait: { badge: "Set waiting", confirm: "Mark as waiting", receipt: "Marked as waiting" },
  gh_pr_merge: { badge: "Auto-merge", confirm: "Merge now", hold: "Hold to merge", receipt: "Pull request merged" },
  preset_runbook: { badge: "Run preset", confirm: "Run now", hold: "Hold to run", receipt: "Preset completed" },
};

export function actionCopy(id: WhitelistedActionId) {
  return (getLocale() === "ja" ? ja : en)[id];
}

export function actionReceipt(outcome: ActionOutcome): string {
  const japanese = getLocale() === "ja";
  switch (outcome.status) {
    case "executed": return "✓ " + actionCopy(outcome.actionId).receipt;
    case "fallback_preflight": return japanese ? "前提が変わったため AI へ引き継ぎました" : "Conditions changed — handed off to AI";
    case "fallback_error": return japanese ? "結果を確認できず AI へ引き継ぎました" : "Result unconfirmed — handed off to AI";
    case "escalated": return japanese ? "回答を AI へ引き継ぎました" : "Answer handed off to AI";
  }
}

export function historyHandling(record: HistoryRecord): string {
  const action = record.actionOutcome;
  if (!action) return t(record.onSelect === "done" ? "history.handling.recordOnlyDone" : "history.handling.recordOnly");
  if (action.status !== "executed") return getLocale() === "ja" ? "AI引き継ぎ" : "Handed off";
  if (action.actionId === "record_only") return t("history.handling.recordOnly");
  return getLocale() === "ja" ? "自動実行" : "Auto-executed";
}
