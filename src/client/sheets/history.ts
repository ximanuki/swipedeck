// 回答履歴 (answer history) — Wave 2 scaffold, wired to a sheet in Wave 3.
// GET /api/history -> newest-first list of settled cards with a source badge and kind. Rows of the
// newest answers per bot also show the question's media as thumbnails (Item #445).

import { isValidBotName } from "../../shared/bot-name";
import { normalizeAgentKey } from "../../shared/rail-prefs";
import type { HistoryKind, HistoryRecord, HistorySource, MediaAsset } from "../../shared/types";
import { historyHandling } from "../action-copy";
import { receiptView } from "../codex-receipt";
import { fetchHistory } from "../api";
import { avatarImg, resolveAgentDisplayName } from "../avatars";
import { t } from "../i18n";
import { bindBackdropDismiss } from "../backdrop";
import { createAskIdCopyButton, extractInboxAskId } from "../clipboard";
import { $ } from "../dom";
import { icon } from "../icons";
import { renderHistoryMedia } from "../history-media";
import { closeHistoryDetail, closeHistoryTextPreview, initHistoryDetailControls, localizeHistorySummary, openHistoryDetail, refreshHistoryDetailLocale } from "../history-detail";
export { closeHistoryTextPreview };
import { hideSheet, onSheetHidden, registerSheet, showSheet } from "./base";
import { SHEET_PULL_END_EVENT } from "./mobile";

const SOURCE_LABEL: Record<HistorySource, string> = { orca: "Orca", inbox: "Inbox", sandbox: "" };
const KIND_KEY: Record<HistoryKind, string> = {
  decide: "history.kind.decide",
  clarify: "history.kind.clarify",
  comment: "history.kind.comment",
  cancelled: "history.kind.cancelled",
};
let historyBackdrop: HTMLElement | null = null;
let historyItems: HistoryRecord[] = [];
let historyBotFilter: string | null = null;
let agentReturnCallback: (() => void) | null = null;
let sheetOpenMedia: HistorySheetOptions["openMedia"] | undefined;
let pendingHistoryRepaint = false;
let pendingReceiptItems: HistoryRecord[] | null = null;

function isHistoryPulling(): boolean {
  return document.getElementById("historySheet")?.dataset.pulling === "1";
}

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
  sum.append(kind);
  if (r.actionOutcome || r.handling === "record_only") {
    const pill = document.createElement("span");
    pill.className = "hist-handling";
    pill.setAttribute("data-testid", "history-handling-pill");
    pill.textContent = historyHandling(r);
    sum.append(" ", pill);
  }
  sum.append(document.createTextNode(` ${localizeHistorySummary(r.summary, r.kind)}`));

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

/** Matches a history record against an optional bot filter via normalized agent key. */
export function matchesHistoryBot(record: Pick<HistoryRecord, "agent">, bot: string | null | undefined): boolean {
  const target = bot ? normalizeAgentKey(bot) : "";
  if (!target) return true;
  return normalizeAgentKey(record.agent ?? "") === target;
}

export function filterHistory(items: HistoryRecord[], query: string, bot?: string | null): HistoryRecord[] {
  const scoped = bot && normalizeAgentKey(bot) ? items.filter((r) => matchesHistoryBot(r, bot)) : items;
  const terms = query.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return scoped;
  return scoped.filter((r) => {
    const displayName = r.agent ? resolveAgentDisplayName(r.agent) : "";
    const s = [r.agent, displayName, "#" + r.itemNumber, r.title, r.summary, r.codexReceipt?.response, r.cardId, t(KIND_KEY[r.kind])]
      .join(" ")
      .normalize("NFKC")
      .toLowerCase();
    return terms.every((term) => s.includes(term));
  });
}

function syncBotFilterBar(): void {
  const bar = document.getElementById("historyBotFilter");
  const input = document.getElementById("historySearch") as HTMLInputElement | null;
  if (!historyBotFilter) {
    if (bar) bar.hidden = true;
    if (input) {
      const placeholder = t("history.search");
      input.placeholder = placeholder;
      input.setAttribute("aria-label", placeholder);
    }
    return;
  }
  const displayName = resolveAgentDisplayName(historyBotFilter);
  if (bar) {
    bar.hidden = false;
    const avSlot = document.getElementById("historyBotFilterAv");
    if (avSlot) {
      avSlot.replaceChildren();
      if (isValidBotName(historyBotFilter)) {
        avSlot.hidden = false;
        avSlot.appendChild(avatarImg(historyBotFilter, "bot-av-hist"));
      } else {
        avSlot.hidden = true;
      }
    }
    const label = document.getElementById("historyBotFilterLabel");
    if (label) label.textContent = t("history.filteredBy", { bot: displayName });
    const clearBtn = document.getElementById("historyBotFilterClear");
    if (clearBtn) {
      clearBtn.setAttribute("aria-label", t("history.showAllAria", { bot: displayName }));
      const span = clearBtn.querySelector<HTMLElement>("[data-i18n='history.showAll']");
      if (span) span.textContent = t("history.showAll");
    }
  }
  if (input) {
    const placeholder = t("history.searchBot", { bot: displayName });
    input.placeholder = placeholder;
    input.setAttribute("aria-label", placeholder);
  }
}

function clearBotFilter(): void {
  if (!historyBotFilter) return;
  historyBotFilter = null;
  showResults();
  const input = document.getElementById("historySearch") as HTMLInputElement | null;
  if (input && !input.disabled && !input.parentElement?.hidden && typeof input.focus === "function") {
    input.focus({ preventScroll: true });
  } else {
    const closeBtn = document.getElementById("historyClose");
    if (closeBtn && typeof closeBtn.focus === "function") closeBtn.focus({ preventScroll: true });
  }
}

function historyNotice(kind: "busy" | "failed" | "empty" | "emptyBot" | "noMatch", note?: string) {
  const list = $("historyList");
  const message = document.createElement("li");
  message.className = "hist-empty";
  message.setAttribute("role", kind === "failed" ? "alert" : "status");
  const displayName = historyBotFilter ? resolveAgentDisplayName(historyBotFilter) : "";
  const caption = document.createElement("span");
  caption.textContent =
    kind === "failed"
      ? t("history.failed", { err: note ?? "" })
      : kind === "busy"
        ? t("history.loading")
        : kind === "emptyBot"
          ? t("history.emptyBot", { bot: displayName })
          : kind === "noMatch"
            ? historyBotFilter
              ? t("history.noMatchBot", { bot: displayName })
              : t("history.noMatch")
            : t("history.empty");
  message.append(icon(kind === "failed" ? "disconnect" : kind === "noMatch" ? "search" : "history"), caption);
  if (kind === "failed") {
    const action = document.createElement("button");
    action.type = "button";
    action.className = "btn paper";
    action.textContent = t("queue.retry");
    action.addEventListener("click", () => void openHistory({ bot: historyBotFilter }));
    message.append(action);
  } else if (kind === "emptyBot" && historyBotFilter && historyItems.length > 0) {
    const showAll = document.createElement("button");
    showAll.type = "button";
    showAll.className = "btn paper";
    showAll.setAttribute("data-testid", "history-empty-show-all");
    showAll.textContent = t("history.showAll");
    showAll.addEventListener("click", clearBotFilter);
    message.append(showAll);
  } else if (kind === "noMatch") {
    const clearSearch = document.createElement("button");
    clearSearch.type = "button";
    clearSearch.className = "btn paper";
    clearSearch.textContent = t("history.removeSearch");
    clearSearch.addEventListener("click", () => {
      const input = $("historySearch") as HTMLInputElement;
      input.value = "";
      input.focus();
      showResults();
    });
    if (historyBotFilter) {
      const actions = document.createElement("div");
      actions.className = "hist-empty-actions";
      const showAll = document.createElement("button");
      showAll.type = "button";
      showAll.className = "btn paper";
      showAll.setAttribute("data-testid", "history-nomatch-show-all");
      showAll.textContent = t("history.showAll");
      showAll.addEventListener("click", clearBotFilter);
      actions.append(clearSearch, showAll);
      message.append(actions);
    } else {
      message.append(clearSearch);
    }
  }
  list.replaceChildren(message);
}

function showResults(): void {
  if (!historyBackdrop?.hidden && isHistoryPulling()) {
    pendingHistoryRepaint = true;
    return;
  }
  pendingHistoryRepaint = false;
  pendingReceiptItems = null;
  syncBotFilterBar();
  const list = $("historyList");
  const scoped = filterHistory(historyItems, "", historyBotFilter);
  const matches = filterHistory(scoped, ($("historySearch") as HTMLInputElement).value);
  $("historyCount").textContent = t(matches.length === 1 ? "history.countOne" : "history.count", { n: matches.length });
  $("historyCount").hidden = !historyItems.length;
  $("historySearch").parentElement!.hidden = !scoped.length;
  if (matches.length) {
    renderHistoryList(list, matches, Date.now(), (rec, btn) => void openHistoryDetail(rec, btn), (rec, assets, idx) =>
      openSheetMedia(rec.agent || rec.source, assets, idx),
    );
  } else if (!historyItems.length) {
    historyNotice(historyBotFilter ? "emptyBot" : "empty");
  } else if (!scoped.length && historyBotFilter) {
    historyNotice("emptyBot");
  } else {
    historyNotice("noMatch");
  }
  if (list.parentElement) list.parentElement.scrollTop = 0;
}

export interface OpenHistoryOptions {
  bot?: string | null;
}

export async function openHistory(opts?: OpenHistoryOptions): Promise<void> {
  if (!historyBackdrop) return;
  agentReturnCallback = null;
  const nextBot = opts?.bot?.trim() ? opts.bot.trim() : null;
  historyBotFilter = nextBot;
  closeHistoryDetail({ restoreFocus: false });
  const generation = ++request;
  const input = $("historySearch") as HTMLInputElement;
  input.value = "";
  input.disabled = true;
  historyItems = [];
  pendingHistoryRepaint = false;
  pendingReceiptItems = null;
  syncBotFilterBar();
  if (historyBackdrop.hidden) showSheet(historyBackdrop);
  input.parentElement!.hidden = true;
  $("historyCount").textContent = "";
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

function applyHistoryReceipts(items: HistoryRecord[]): void {
  if (!historyBackdrop || historyBackdrop.hidden) return;
  const latest = new Map(items.map(row => [row.id, row.codexReceipt]));
  const list = $("historyList");
  const search = ($("historySearch") as HTMLInputElement).value;
  const before = filterHistory(historyItems, search, historyBotFilter);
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
  if (filterHistory(historyItems, search, historyBotFilter).length !== before.length) showResults();
}

/** Refresh just the changing rows. Keep query, bot filter, keyboard focus and scroll position. */
export async function updateHistoryReceipts(): Promise<void> {
  if (!historyBackdrop || historyBackdrop.hidden || !historyItems.some(r => r.codexReceipt)) return;
  const version = ++update, generation = request;
  try {
    const { items } = await fetchHistory(100);
    if (generation !== request || version !== update || historyBackdrop.hidden) return;
    if (isHistoryPulling()) {
      pendingReceiptItems = items;
      return;
    }
    applyHistoryReceipts(items);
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
  historyBotFilter = null;
  syncBotFilterBar();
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
  getFilterBot?: () => string | null;
}

/**
 * Opens the fullscreen viewer over the history sheet (hidden meanwhile) and restores the sheet and
 * its scroll position (list or detail) when the viewer closes.
 */
function openSheetMedia(agent: string, assets: MediaAsset[], startIndex: number): void {
  if (!sheetOpenMedia || !historyBackdrop || !assets.length) return;
  const settingsBackdropEl = document.getElementById("settingsBackdrop");
  const settingsWasOpen = !!settingsBackdropEl && !settingsBackdropEl.hidden;
  const settingsBody = settingsWasOpen ? settingsBackdropEl.querySelector<HTMLElement>(".st-body") : null;
  const scrollers = [
    document.getElementById("historyDetailBody"),
    document.getElementById("historyList")?.parentElement ?? null,
    settingsBody,
  ].filter((el): el is HTMLElement => el !== null);
  const saved = scrollers.map((el) => el.scrollTop);
  const backdrop = historyBackdrop;
  backdrop.hidden = true;
  document.body.classList.remove("sheet-open");
  if (settingsWasOpen && settingsBackdropEl) {
    settingsBackdropEl.hidden = true;
    document.body.classList.remove("settings-open");
  }
  sheetOpenMedia(agent, assets, startIndex, () => {
    document.body.classList.add("sheet-open");
    if (settingsWasOpen && settingsBackdropEl) {
      document.body.classList.add("settings-open");
      settingsBackdropEl.hidden = false;
    }
    backdrop.hidden = false;
    scrollers.forEach((el, i) => (el.scrollTop = saved[i] ?? 0));
  });
}

export function initHistorySheet(opts: HistorySheetOptions = {}): HTMLElement {
  historyBackdrop = registerSheet($("historyBackdrop"));
  sheetOpenMedia = opts.openMedia;
  $("historySearch").addEventListener("input", showResults);
  document.getElementById("historyBotFilterClear")?.addEventListener("click", clearBotFilter);
  $("qzHistory").addEventListener("click", () => void openHistory({ bot: opts.getFilterBot?.() ?? null }));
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
      pendingHistoryRepaint = false;
      pendingReceiptItems = null;
      historyBotFilter = null;
      syncBotFilterBar();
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
  const flushPendingHistory = () => {
    if (!historyBackdrop || historyBackdrop.hidden || isHistoryPulling()) return;
    if (pendingHistoryRepaint) {
      pendingHistoryRepaint = false;
      pendingReceiptItems = null;
      showResults();
    } else if (pendingReceiptItems) {
      const items = pendingReceiptItems;
      pendingReceiptItems = null;
      applyHistoryReceipts(items);
    }
  };
  const historySheet = document.getElementById("historySheet");
  if (historySheet) {
    historySheet.addEventListener(SHEET_PULL_END_EVENT, flushPendingHistory);
    if (typeof MutationObserver === "function") {
      new MutationObserver(flushPendingHistory).observe(historySheet, {
        attributes: true,
        attributeFilter: ["data-pulling"],
      });
    }
  }
  document.addEventListener("swipedeck:locale", () => {
    if (!historyBackdrop?.hidden && !agentReturnCallback && !($("historySearch") as HTMLInputElement).disabled) showResults();
    refreshHistoryDetailLocale();
  });
  return historyBackdrop;
}
