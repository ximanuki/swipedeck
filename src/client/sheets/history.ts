// 回答履歴 (answer history) — Wave 2 scaffold, wired to a sheet in Wave 3.
// GET /api/history -> newest-first list of settled cards with a source badge and kind. Rows of the
// newest answers per bot also show the question's media as thumbnails (Item #445).

import { isValidBotName } from "../../shared/bot-name";
import type { HistoryKind, HistoryRecord, HistorySource, MediaAsset } from "../../shared/types";
import { receiptView } from "../codex-receipt";
import { fetchHistory } from "../api";
import { avatarImg, resolveAgentDisplayName } from "../avatars";
import { t } from "../i18n";
import { bindBackdropDismiss } from "../backdrop";
import { createAskIdCopyButton, extractInboxAskId } from "../clipboard";
import { $ } from "../dom";
import { icon } from "../icons";
import { renderHistoryMedia } from "../history-media";
import { closeHistoryDetail, closeHistoryTextPreview, initHistoryDetailControls, openHistoryDetail, refreshHistoryDetailLocale } from "../history-detail";
export { closeHistoryTextPreview };
import { hideSheet, onSheetHidden, registerSheet, showSheet } from "./base";

const SOURCE_LABEL: Record<HistorySource, string> = { orca: "Orca", inbox: "Inbox", sandbox: "" };
const KIND_KEY: Record<HistoryKind, string> = {
  decide: "history.kind.decide",
  clarify: "history.kind.clarify",
  comment: "history.kind.comment",
  cancelled: "history.kind.cancelled",
};
let historyBackdrop: HTMLElement | null = null;
let historyItems: HistoryRecord[] = [];
let agentReturnCallback: (() => void) | null = null;
let sheetOpenMedia: HistorySheetOptions["openMedia"] | undefined;

/** "HH:MM" for today, else "M/D HH:MM" (local time). */
export function formatAnsweredAt(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** One history row (DOM only). */
export function historyRow(
  r: HistoryRecord,
  now = Date.now(),
  onSelect?: (record: HistoryRecord, trigger: HTMLButtonElement) => void,
  onOpenMedia?: (record: HistoryRecord, assets: MediaAsset[], startIndex: number) => void,
): HTMLLIElement {
  const li = document.createElement("li");
  li.className = `hist-row kind-${r.kind}`;
  li.dataset.source = r.source;
  li.setAttribute("data-testid", `history-${r.id}`);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "hist-row-btn";
  btn.setAttribute("data-testid", `history-row-btn-${r.id}`);
  btn.setAttribute(
    "aria-label",
    t("history.openDetailAria", { agent: r.agent || r.source, n: r.itemNumber, title: r.title || `#${r.itemNumber}` }),
  );
  if (onSelect) {
    btn.addEventListener("click", () => onSelect(r, btn));
  }

  const main = document.createElement("div");
  main.className = "hist-row-main";

  const head = document.createElement("div");
  head.className = "hist-head";
  if (r.agent && isValidBotName(r.agent)) head.appendChild(avatarImg(r.agent, "bot-av-hist"));
  const badge = document.createElement("span");
  badge.className = `hist-src src-${r.source}`;
  badge.textContent = r.source === "sandbox" ? t("history.source.sandbox") : SOURCE_LABEL[r.source] ?? r.source;
  const who = document.createElement("b");
  who.className = "hist-who";
  who.textContent = `${resolveAgentDisplayName(r.agent)} #${r.itemNumber}`;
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

  main.append(head, title, sum);
  if (r.codexReceipt) main.append(receiptView(r.codexReceipt));

  const chev = document.createElement("span");
  chev.className = "hist-chevron";
  chev.setAttribute("aria-hidden", "true");
  chev.appendChild(icon("chevronRight"));

  btn.append(main, chev);
  li.appendChild(btn);

  // Thumbnails sit beside (not inside) the row button: each one is its own button.
  const media = renderHistoryMedia(r, (assets, idx) => onOpenMedia?.(r, assets, idx));
  if (media && !onOpenMedia) media.querySelectorAll("button").forEach((b) => (b.disabled = true));

  let meta: HTMLDivElement | null = null;
  if (r.source === "inbox") {
    const askId = extractInboxAskId(r.cardId);
    if (askId) {
      meta = document.createElement("div");
      meta.className = "hist-meta";
      meta.appendChild(createAskIdCopyButton(askId, { testid: `history-askid-copy-${askId}`, style: "compact" }));
    }
  }
  if (media) {
    // Media and the ask id share one footer line (media left, id right).
    li.classList.add("has-media");
    const foot = document.createElement("div");
    foot.className = "hist-foot";
    foot.append(media, ...(meta ? [meta] : []));
    li.appendChild(foot);
  } else if (meta) {
    li.appendChild(meta);
  }
  return li;
}

/** Fills `list` with the records (or an empty-state row). */
export function renderHistoryList(
  list: HTMLElement,
  items: HistoryRecord[],
  now = Date.now(),
  onSelect?: (record: HistoryRecord, trigger: HTMLButtonElement) => void,
  onOpenMedia?: (record: HistoryRecord, assets: MediaAsset[], startIndex: number) => void,
): void {
  list.replaceChildren();
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "hist-empty";
    li.textContent = t("history.empty");
    list.appendChild(li);
    return;
  }
  for (const r of items) list.appendChild(historyRow(r, now, onSelect, onOpenMedia));
}

let request = 0;

export function filterHistory(items: HistoryRecord[], query: string): HistoryRecord[] {
  const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return items;
  return items.filter((r) => {
    const s = [r.agent, "#" + r.itemNumber, r.title, r.summary, r.codexReceipt?.response, r.cardId, t(KIND_KEY[r.kind])].join(" ").normalize("NFKC").toLowerCase();
    return terms.every((term) => s.includes(term));
  });
}

function historyNotice(kind: "busy" | "failed" | "empty" | "noMatch", note?: string) {
  const list = $("historyList");
  const message = document.createElement("li");
  message.className = "hist-empty";
  message.setAttribute("role", kind === "failed" ? "alert" : "status");
  const caption = document.createElement("span");
  caption.textContent = kind === "failed" ? t("history.failed", { err: note ?? "" })
    : t(kind === "empty" ? "history.empty" : kind === "busy" ? "history.loading" : "history.noMatch");
  message.append(icon(kind === "failed" ? "disconnect" : kind === "noMatch" ? "search" : "history"), caption);
  if (kind === "failed" || kind === "noMatch") {
    const action = document.createElement("button");
    action.type = "button";
    action.className = "btn paper";
    action.textContent = t(kind === "failed" ? "queue.retry" : "history.removeSearch");
    action.addEventListener("click", () => {
      if (kind === "failed") { void openHistory(); return; }
      const input = $("historySearch") as HTMLInputElement;
      input.value = "";
      input.focus();
      showResults();
    });
    message.append(action);
  }
  list.replaceChildren(message);
}

function showResults(): void {
  const list = $("historyList");
  const matches = filterHistory(historyItems, ($("historySearch") as HTMLInputElement).value);
  $("historyCount").textContent = t("history.count", { n: matches.length });
  $("historyCount").hidden = !historyItems.length;
  $("historySearch").parentElement!.hidden = !historyItems.length;
  if (matches.length) {
    renderHistoryList(list, matches, Date.now(), (rec, btn) => void openHistoryDetail(rec, btn), (rec, assets, idx) =>
      openSheetMedia(rec.agent || rec.source, assets, idx),
    );
  }
  else historyNotice(historyItems.length ? "noMatch" : "empty");
  if (list.parentElement) list.parentElement.scrollTop = 0;
}

export async function openHistory(): Promise<void> {
  if (!historyBackdrop) return;
  agentReturnCallback = null;
  closeHistoryDetail({ restoreFocus: false });
  const generation = ++request;
  const input = $("historySearch") as HTMLInputElement;
  input.value = "";
  input.disabled = true;
  historyItems = [];
  if (historyBackdrop.hidden) showSheet(historyBackdrop);
  input.parentElement!.hidden = true;
  $("historyCount").hidden = true;
  historyNotice("busy");
  try {
    const { items } = await fetchHistory(100);
    if (generation !== request || historyBackdrop.hidden) return;
    historyItems = items;
    input.disabled = false;
    showResults();
    // A receipt may have advanced while the first request was in flight.
    if (items.some(r => r.codexReceipt && !r.codexReceipt.completedAt && !r.codexReceipt.issue)) void updateHistoryReceipts();
  } catch (e) {
    if (generation === request && !historyBackdrop.hidden) historyNotice("failed", (e as Error).message);
  }
}

let update = 0;
/** Refresh just the changing rows. Keep query, keyboard focus and scroll position. */
export async function updateHistoryReceipts(): Promise<void> {
  if (!historyBackdrop || historyBackdrop.hidden || !historyItems.some(r => r.codexReceipt)) return;
  const version = ++update, generation = request;
  try {
    const { items } = await fetchHistory(100);
    if (generation !== request || version !== update || historyBackdrop.hidden) return;
    const latest = new Map(items.map(row => [row.id, row.codexReceipt]));
    const list = $("historyList");
    const search = ($("historySearch") as HTMLInputElement).value;
    const before = filterHistory(historyItems, search);
    for (const [index, row] of before.entries()) {
      const r = latest.get(row.id);
      if (!r || JSON.stringify(row.codexReceipt) === JSON.stringify(r)) continue;
      const current = list.children[index]?.querySelector(".codex-receipt");
      current?.replaceWith(receiptView(r));
    }
    for (const row of historyItems) {
      const r = latest.get(row.id);
      if (r) row.codexReceipt = r;
    }
    if (filterHistory(historyItems, search).length !== before.length) showResults();
  } catch { /* Keep the last confirmed receipt. Reconnect will refresh it. */ }
}

/**
 * Opens Item #372's detail view directly for one agent history record (from #agentDialog),
 * bypassing the global history list. Any close action (Back, ×, backdrop, Escape) hides
 * #historySheet and invokes `onReturn` so #agentDialog resumes on its Bot History list.
 */
export async function openAgentHistoryDetail(record: HistoryRecord, onReturn: () => void): Promise<void> {
  if (!historyBackdrop) {
    onReturn();
    return;
  }
  agentReturnCallback = onReturn;
  const sheet = document.getElementById("historySheet");
  const listView = document.getElementById("historyListView");
  const detailView = document.getElementById("historyDetailView");
  if (sheet) sheet.dataset.view = "detail";
  if (listView) listView.hidden = true;
  if (detailView) detailView.hidden = false;
  if (historyBackdrop.hidden) showSheet(historyBackdrop);
  await openHistoryDetail(record);
}

export interface HistorySheetOptions {
  openMedia?: (agent: string, assets: MediaAsset[], startIndex: number, onClosed: () => void) => void;
}

/**
 * Opens the fullscreen viewer over the history sheet (hidden meanwhile) and restores the sheet and
 * its scroll position (list or detail) when the viewer closes.
 */
function openSheetMedia(agent: string, assets: MediaAsset[], startIndex: number): void {
  if (!sheetOpenMedia || !historyBackdrop || !assets.length) return;
  const scrollers = [document.getElementById("historyDetailBody"), document.getElementById("historyList")?.parentElement ?? null].filter(
    (el): el is HTMLElement => el !== null,
  );
  const saved = scrollers.map((el) => el.scrollTop);
  const backdrop = historyBackdrop;
  backdrop.hidden = true;
  document.body.classList.remove("sheet-open");
  sheetOpenMedia(agent, assets, startIndex, () => {
    backdrop.hidden = false;
    document.body.classList.add("sheet-open");
    scrollers.forEach((el, i) => (el.scrollTop = saved[i] ?? 0));
  });
}

export function initHistorySheet(opts: HistorySheetOptions = {}): HTMLElement {
  historyBackdrop = registerSheet($("historyBackdrop"));
  sheetOpenMedia = opts.openMedia;
  $("historySearch").addEventListener("input", showResults);
  $("qzHistory").addEventListener("click", () => void openHistory());
  $("historyClose").addEventListener("click", () => hideSheet(historyBackdrop!));
  initHistoryDetailControls(
    () => hideSheet(historyBackdrop!),
    () => {
      if (!agentReturnCallback) return false;
      hideSheet(historyBackdrop!);
      return true;
    },
    (agent, assets, startIndex) => openSheetMedia(agent, assets, startIndex),
  );
  bindBackdropDismiss(historyBackdrop, () => hideSheet(historyBackdrop!));
  onSheetHidden(() => {
    if (historyBackdrop?.hidden) {
      closeHistoryDetail({ restoreFocus: false });
      if (agentReturnCallback) {
        const cb = agentReturnCallback;
        agentReturnCallback = null;
        setTimeout(() => {
          if (historyBackdrop?.hidden) cb();
        }, 0);
      }
    }
  });
  document.addEventListener("swipedeck:locale", () => {
    if (!historyBackdrop?.hidden && !agentReturnCallback && !($("historySearch") as HTMLInputElement).disabled) showResults();
    refreshHistoryDetailLocale();
  });
  return historyBackdrop;
}
