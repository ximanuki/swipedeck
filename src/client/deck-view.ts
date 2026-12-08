// Small deck chrome renderers: the capsule dock state, monochrome Bot filter chips, snooze restore
// pills, and the QUEUE ZERO panel (including the calm active-work monitor). Strict textContent only.

import type { SummaryActiveWork } from "../shared/types";
import { avatarImg } from "./avatars";
import { $ } from "./dom";
import { t } from "./i18n";
import type { DeckState } from "./state";

/** The floating capsule dock: 戻す · 辞書 · 分からん · コメント (switching + confirm live inside #card). */
export function syncDock(canUndo: boolean, note: string | null): void {
  const dockUndo = $("dockUndo") as HTMLButtonElement;
  const dockComment = $("openNoteDock") as HTMLButtonElement;
  dockUndo.disabled = !canUndo;
  dockUndo.setAttribute("aria-disabled", String(!canUndo));
  if (note === null) {
    dockComment.disabled = true;
    dockComment.dataset.hasNote = "false";
    dockComment.setAttribute("aria-label", t("dock.commentAria"));
    return;
  }
  const hasNote = note.trim().length > 0;
  dockComment.disabled = false;
  dockComment.dataset.hasNote = String(hasNote);
  dockComment.setAttribute("aria-label", hasNote ? t("dock.commentDraftAria") : t("dock.commentAria"));
}

/**
 * Compact horizontal row of monochrome Bot filter chips shown above the deck when >= 2 unsnoozed
 * cards exist from >= 2 distinct bots (`すべて (N)` + each bot with count).
 */
export function renderBotFilterBar(
  barEl: HTMLElement,
  state: DeckState,
  onFilter: (bot: string | null) => void,
): void {
  const show = state.shouldShowBotFilterChips();
  barEl.hidden = !show;
  barEl.replaceChildren();
  if (!show) return;

  const entries = state.botFilterEntries();
  const total = state.unsnoozed().length;

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "bf-chip";
  allBtn.setAttribute("data-testid", "bot-filter-all");
  allBtn.setAttribute("aria-pressed", String(state.filterBot === null));
  allBtn.textContent = t("filter.all", { n: total });
  allBtn.addEventListener("click", () => onFilter(null));
  barEl.appendChild(allBtn);

  for (const { bot, count } of entries) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bf-chip";
    btn.setAttribute("data-testid", `bot-filter-${bot}`);
    btn.setAttribute("aria-pressed", String(state.filterBot === bot));
    const nameEl = document.createElement("span");
    nameEl.className = "bf-name";
    nameEl.textContent = bot;
    const cntEl = document.createElement("span");
    cntEl.className = "bf-cnt";
    cntEl.textContent = `(${count})`;
    btn.append(nameEl, cntEl);
    btn.addEventListener("click", () => onFilter(bot));
    barEl.appendChild(btn);
  }
}

/** Syncs the subtle 1-tap snooze restore pill in the header and Queue Zero. */
export function renderSnoozePills(snoozedCount: number): void {
  const has = snoozedCount > 0;
  const label = has ? t("snooze.pill", { n: snoozedCount }) : "";
  const aria = has ? t("snooze.pillAria", { n: snoozedCount }) : "";
  for (const id of ["headerSnoozePill", "queueZeroSnoozePill"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.hidden = !has;
    el.textContent = label;
    if (aria) el.setAttribute("aria-label", aria);
  }
}

/** Renders the calm monochrome Active-Work list inside Queue Zero (hidden when empty). */
export function renderActiveWorkList(container: HTMLElement, items: readonly SummaryActiveWork[]): void {
  container.replaceChildren();
  if (items.length === 0) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  const head = document.createElement("div");
  head.className = "qz-work-head";
  const heading = document.createElement("h3");
  heading.className = "qz-work-title-h";
  heading.textContent = t("qz.activeWorkTitle");
  const count = document.createElement("span");
  count.className = "qz-work-count";
  count.textContent = String(items.length);
  head.append(heading, count);

  const ul = document.createElement("ul");
  ul.className = "qz-work-list";
  ul.setAttribute("data-testid", "qz-active-work-list");

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "qz-work-item";
    li.setAttribute("data-testid", "qz-work-item");

    const avWrap = document.createElement("span");
    avWrap.className = "qz-work-av";
    const av = avatarImg(item.bot, "bot-av-mini");
    const dot = document.createElement("span");
    dot.className = "qz-work-dot";
    dot.setAttribute("aria-hidden", "true");
    avWrap.append(av, dot);

    const body = document.createElement("div");
    body.className = "qz-work-body";

    const top = document.createElement("div");
    top.className = "qz-work-top";
    const bot = document.createElement("span");
    bot.className = "qz-work-bot";
    bot.textContent = item.bot;
    top.appendChild(bot);
    if (typeof item.itemNumber === "number" && Number.isFinite(item.itemNumber)) {
      const num = document.createElement("span");
      num.className = "qz-work-num";
      num.textContent = `#${item.itemNumber}`;
      top.appendChild(num);
    }
    const status = document.createElement("span");
    status.className = "qz-work-status";
    status.textContent = t(item.status === "running" ? "qz.activeWorkStatus.running" : "qz.activeWorkStatus.in_progress");
    top.appendChild(status);

    const title = document.createElement("p");
    title.className = "qz-work-name";
    title.textContent = item.title;

    body.append(top, title);
    if (item.detail) {
      const detail = document.createElement("p");
      detail.className = "qz-work-detail";
      detail.textContent = item.detail;
      body.appendChild(detail);
    }

    li.append(avWrap, body);
    ul.appendChild(li);
  }

  container.append(head, ul);
}

export function renderQueueZeroView(
  qzEl: HTMLElement,
  state: DeckState,
  loaded: boolean,
  awaitingBot: number,
  activeWork: readonly SummaryActiveWork[] = [],
): void {
  const empty = !state.current();
  qzEl.hidden = !empty || !loaded;
  if (!empty) return;
  $("qzDone").textContent = String(state.processed);
  $("qzCombo").textContent = String(state.maxCombo);
  $("qzSub").textContent = state.filterBot
    ? t("qz.filtered", { bot: state.filterBot })
    : `${t("qz.all")}${awaitingBot ? t("qz.awaiting", { n: awaitingBot }) : ""}`;
  const faces = (state.filterBot ? state.bots.filter((b) => b.name === state.filterBot) : state.bots).slice(0, 6);
  $("qzBots").replaceChildren(...faces.map((b) => avatarImg(b.name, "bot-av-qz")));
  const workEl = document.getElementById("activeWorkPanel");
  if (workEl) renderActiveWorkList(workEl, activeWork);
}
