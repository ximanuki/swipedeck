// Small deck chrome renderers: the capsule dock state, monochrome Bot filter chips, snooze restore
// pills, and the QUEUE ZERO panel (including the calm active-work monitor). Strict textContent only.

import type { DockChatTarget } from "../shared/dock-chat";
import type { SummaryActiveWork } from "../shared/types";
import { avatarImg, resolveAgentDisplayName } from "./avatars";
import { $ } from "./dom";
import { t } from "./i18n";
import { icon, type icons } from "./icons";
import { queueStage, selectedCount, type QueueContext, type QueueStage } from "./queue-status";
import type { DeckState } from "./state";

export interface DockChatState {
  target: DockChatTarget | null;
  unreadCount: number;
  displayName?: string;
}

/** The floating capsule dock: チャット · 辞書 · 分からん · コメント (switching + confirm live inside #card; 8s undo toast handles undo). */
export function syncDock(chat: DockChatState, note: string | null): void {
  const dockChat = $("dockChat") as HTMLButtonElement;
  const dockChatDot = dockChat.querySelector<HTMLElement>("[data-testid=dock-chat-unread-dot]");
  const dockComment = $("openNoteDock") as HTMLButtonElement;

  const canChat = chat.target !== null;
  const hasUnread = chat.unreadCount > 0;
  dockChat.disabled = !canChat;
  dockChat.setAttribute("aria-disabled", String(!canChat));
  dockChat.dataset.unread = String(hasUnread);
  if (hasUnread) dockChat.dataset.unreadCount = String(chat.unreadCount);
  else delete dockChat.dataset.unreadCount;
  if (chat.target) {
    dockChat.dataset.targetAgent = chat.target.agent;
    dockChat.dataset.targetReason = chat.target.reason;
  } else {
    delete dockChat.dataset.targetAgent;
    delete dockChat.dataset.targetReason;
  }
  if (dockChatDot) dockChatDot.hidden = !hasUnread;

  const agentLabel = chat.displayName || chat.target?.agent || "";
  if (!canChat) {
    dockChat.setAttribute("aria-label", t("dock.chatEmptyAria"));
  } else if (hasUnread) {
    dockChat.setAttribute("aria-label", t("dock.chatUnreadAria", { agent: agentLabel, n: chat.unreadCount }));
  } else {
    dockChat.setAttribute("aria-label", t("dock.chatTargetAria", { agent: agentLabel }));
  }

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

const marks: Record<QueueStage, keyof typeof icons> = {
  loading: "layers", offline: "disconnect", partial: "warn", welcome: "inbox", later: "clock",
  filtered: "filter", pending: "timer", sending: "release", verifying: "signal", uncertain: "warn",
  changed: "refresh", expired: "clock", stopped: "pause", working: "motion", done: "check",
};

function statusCopy(stage: QueueStage, state: DeckState, ctx: QueueContext): [string, string] {
  switch (stage) {
    case "loading": return [t("load.queue"), ""];
    case "offline": return [t("queue.offline"), t("queue.offlineBody")];
    case "partial": return [t("queue.partial"), t("queue.partialBody")];
    case "welcome": return [t("nav.emptyTitle"), t(ctx.hasInbox && !ctx.demo ? "queue.practiceHint" : "nav.emptyBody")];
    case "later": return [t("nav.laterTitle"), t("nav.laterBody")];
    case "filtered": {
      const current = state.bots.find(b => b.name === state.filterBot);
      if (current?.paused) return [t("qz.agentPaused", { bot: current.name }), t("nav.idle")];
      if (current && current.inProgress > 0) {
        return [t("qz.agentWorking", { bot: current.name, n: current.inProgress }), t("nav.idle")];
      }
      return [t("nav.idle"), t("qz.filtered", { bot: state.filterBot ?? "" })];
    }
    case "pending": return [t("queue.pending"), t(ctx.demo ? "queue.demoPending" : "queue.pendingBody")];
    case "sending": return [t(ctx.demo ? "queue.busy" : "queue.sending"), ""];
    case "verifying": return [t("queue.verifying"), t("queue.verifyingBody")];
    case "uncertain": return [t("queue.unknown"), t("queue.unknownBody")];
    case "changed": return [t("queue.changed"), t("queue.changedBody")];
    case "expired": return [t("queue.expired"), t("queue.expiredBody")];
    case "stopped": return [t("queue.stopped"), t("queue.expiredBody")];
    case "working": return [t("queue.working"), ctx.awaitingBot
      ? t("qz.awaiting", { n: ctx.awaitingBot }).trim() : t("queue.workingBody")];
    case "done": return ctx.demo ? [t("queue.demoDone"), t("queue.demoHint")] : [t("queue.done"), t("queue.doneBody")];
  }
}

function setText(el: HTMLElement, value: string) {
  // Avoid announcing identical text to a screen reader on every SSE refresh.
  if (el.textContent !== value) el.textContent = value;
}

export function renderQueueZeroView(
  el: HTMLElement,
  state: DeckState,
  ctx: QueueContext,
  activeWork: readonly SummaryActiveWork[],
  failure: string,
): void {
  const empty = !state.current();
  const partial = state.errors.length > 0;
  const retry = $("queueRetry");
  retry.hidden = empty || !(ctx.disconnected || partial);
  if (!retry.hidden) setText($("queueWarning"), t(ctx.disconnected ? "queue.stale" : "queue.partial"));
  el.hidden = !empty;
  el.parentElement?.classList.toggle("is-queue-zero", empty);
  if (!empty) return;

  const stage = queueStage(state, ctx);
  const [title, body] = statusCopy(stage, state, ctx);
  const waiting = stage === "loading" || stage === "verifying" || stage === "pending" || stage === "sending";
  const problem = stage === "offline" || stage === "partial";
  const welcome = stage === "welcome";
  const practice = welcome && ctx.hasInbox && !ctx.demo;
  if (el.dataset.stage !== stage) {
    el.dataset.stage = stage;
    $("statusSymbol").replaceChildren(icon(marks[stage]));
  }
  const drawing = $("emptyDrawing") as HTMLImageElement;
  drawing.hidden = stage !== "done" || document.documentElement.dataset.design !== "daily";
  if (!drawing.hidden && !drawing.getAttribute("src")) drawing.src = "/brand/clear.webp";
  setText($("emptyTitle"), title);
  setText($("qzSub"), body);
  $("qzSub").hidden = !body;
  el.setAttribute("aria-labelledby", "emptyTitle");
  const reason = stage === "offline" ? failure : stage === "partial" ? state.errors.join("\n") : "";
  const cause = $("emptyCause") as HTMLDetailsElement;
  cause.hidden = !reason;
  if (!reason) cause.open = false;
  setText($("emptyReason"), reason);
  setText($("qzDone"), String(selectedCount(state)));
  setText($("qzCombo"), String(state.maxCombo));
  const hasStats = stage === "done" || (stage === "working" && state.processed > 0);
  el.dataset.fresh = String(!hasStats);
  $("tryInbox").hidden = !practice;
  $("emptyGuide").hidden = !welcome;
  $("emptyAll").hidden = stage !== "filtered";
  const historyBtn = $("qzHistory");
  historyBtn.hidden = waiting || problem;
  if (state.filterBot) {
    const botLabel = resolveAgentDisplayName(state.filterBot);
    const label = t("qz.historyBot", { bot: botLabel });
    setText(historyBtn, label);
    historyBtn.setAttribute("aria-label", t("qz.historyBotAria", { bot: botLabel }));
    historyBtn.dataset.filterBot = state.filterBot;
  } else {
    setText(historyBtn, t("qz.history"));
    historyBtn.setAttribute("aria-label", t("qz.historyAria"));
    delete historyBtn.dataset.filterBot;
  }
  const refresh = $("qzRefresh");
  refresh.hidden = waiting || practice || stage === "filtered";
  const refreshLabel = problem ? t("queue.retry") : stage === "done" && ctx.demo ? t("queue.demoAgain") : t("html.refresh");
  setText(refresh, refreshLabel);
  refresh.setAttribute("aria-label", refreshLabel);
  // Preserve the slot for older shells, but don't fetch invisible avatars.
  $("qzBots").hidden = true;
  const matching = state.filterBot ? activeWork.filter(item => item.bot === state.filterBot) : activeWork;
  renderActiveWorkList($("activeWorkPanel"), problem || waiting || stage === "done" ? [] : matching);
}
