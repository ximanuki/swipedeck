// 回答履歴 (answer history) — Wave 2 scaffold, wired to a sheet in Wave 3.
// GET /api/history -> newest-first list of settled cards with a source badge and kind. Text only.

import type { HistoryKind, HistoryRecord, HistorySource } from "../../shared/types";
import { fetchHistory } from "../api";
import { t } from "../i18n";

const SOURCE_LABEL: Record<HistorySource, string> = { orca: "Orca", inbox: "Inbox", sandbox: "Demo" };
const KIND_JA: Record<HistoryKind, string> = { decide: "決裁", clarify: "分からん", comment: "コメント", cancelled: "取り消し" };

/** "HH:MM" for today, else "M/D HH:MM" (local time). */
export function formatAnsweredAt(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** One history row (DOM only). */
export function historyRow(r: HistoryRecord, now = Date.now()): HTMLLIElement {
  const li = document.createElement("li");
  li.className = `hist-row kind-${r.kind}`;
  li.dataset.source = r.source;
  li.setAttribute("data-testid", `history-${r.id}`);
  const head = document.createElement("div");
  head.className = "hist-head";
  const badge = document.createElement("span");
  badge.className = `hist-src src-${r.source}`;
  badge.textContent = SOURCE_LABEL[r.source] ?? r.source;
  const who = document.createElement("b");
  who.className = "hist-who";
  who.textContent = `${r.agent} #${r.itemNumber}`;
  const when = document.createElement("time");
  when.className = "hist-time";
  when.dateTime = new Date(r.answeredAt).toISOString();
  when.textContent = formatAnsweredAt(r.answeredAt, now);
  head.append(badge, who, when);
  const title = document.createElement("p");
  title.className = "hist-title";
  title.textContent = r.title;
  const sum = document.createElement("p");
  sum.className = "hist-summary";
  const kind = document.createElement("span");
  kind.className = "hist-kind";
  kind.textContent = KIND_JA[r.kind] ?? r.kind;
  sum.append(kind, document.createTextNode(` ${r.summary}`));
  li.append(head, title, sum);
  return li;
}

/** Fills `list` with the records (or an empty-state row). */
export function renderHistoryList(list: HTMLElement, items: HistoryRecord[], now = Date.now()): void {
  list.replaceChildren();
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "hist-empty";
    li.textContent = t("history.empty");
    list.appendChild(li);
    return;
  }
  for (const r of items) list.appendChild(historyRow(r, now));
}

/** Loads and renders; returns the records (empty on failure, with the error shown in `list`). */
export async function loadHistoryInto(list: HTMLElement, limit = 20): Promise<HistoryRecord[]> {
  try {
    const { items } = await fetchHistory(limit);
    renderHistoryList(list, items);
    return items;
  } catch (e) {
    const li = document.createElement("li");
    li.className = "hist-empty";
    li.textContent = t("history.failed", { err: (e as Error).message });
    list.replaceChildren(li);
    return [];
  }
}
