// 回答履歴 (answer history) — Wave 2 scaffold, wired to a sheet in Wave 3.
// GET /api/history -> newest-first list of settled cards with a source badge and kind. Text only.

import { isValidBotName } from "../../shared/bot-name";
import type { HistoryKind, HistoryRecord, HistorySource } from "../../shared/types";
import { fetchHistory } from "../api";
import { avatarImg } from "../avatars";
import { t } from "../i18n";
import { bindBackdropDismiss } from "../backdrop";
import { createAskIdCopyButton, extractInboxAskId } from "../clipboard";
import { $ } from "../dom";
import { hideSheet, registerSheet, showSheet } from "./base";

const SOURCE_LABEL: Record<HistorySource, string> = { orca: "Orca", inbox: "Inbox", sandbox: "" };
const KIND_KEY: Record<HistoryKind, string> = {
  decide: "history.kind.decide",
  clarify: "history.kind.clarify",
  comment: "history.kind.comment",
  cancelled: "history.kind.cancelled",
};
let historyBackdrop: HTMLElement | null = null;
let historyItems: HistoryRecord[] = [];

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
  if (r.agent && isValidBotName(r.agent)) head.appendChild(avatarImg(r.agent, "bot-av-hist"));
  const badge = document.createElement("span");
  badge.className = `hist-src src-${r.source}`;
  badge.textContent = r.source === "sandbox" ? t("history.source.sandbox") : SOURCE_LABEL[r.source] ?? r.source;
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
  kind.textContent = t(KIND_KEY[r.kind]);
  sum.append(kind, document.createTextNode(` ${r.summary}`));
  li.append(head, title, sum);
  if (r.source === "inbox") {
    const askId = extractInboxAskId(r.cardId);
    if (askId) {
      const meta = document.createElement("div");
      meta.className = "hist-meta";
      meta.appendChild(createAskIdCopyButton(askId, { testid: `history-askid-copy-${askId}`, style: "compact" }));
      li.appendChild(meta);
    }
  }
  return li;
}

/** Fills `list` with the records (or an empty-state row). */
export function renderHistoryList(list: HTMLElement, items: HistoryRecord[], now = Date.now()): void {
  historyItems = items;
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

export async function openHistory(): Promise<void> {
  if (!historyBackdrop) return;
  showSheet(historyBackdrop);
  const list = $("historyList");
  list.replaceChildren();
  const loading = document.createElement("li");
  loading.className = "hist-empty";
  loading.textContent = t("load.queue");
  list.appendChild(loading);
  await loadHistoryInto(list);
}

export function initHistorySheet(): HTMLElement {
  historyBackdrop = registerSheet($("historyBackdrop"));
  $("qzHistory").addEventListener("click", () => void openHistory());
  $("historyClose").addEventListener("click", () => hideSheet(historyBackdrop!));
  bindBackdropDismiss(historyBackdrop, () => hideSheet(historyBackdrop!));
  document.addEventListener("swipedeck:locale", () => {
    if (!historyBackdrop?.hidden) renderHistoryList($("historyList"), historyItems);
  });
  return historyBackdrop;
}
