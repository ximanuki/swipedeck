// Option 1 + Destination Bar conversation switcher for #agentDialog.
// Strictly DOM-only (createElement / textContent / bundled Lucide icons — zero innerHTML).

import { overlays, showDialog } from "./overlay-stack";
import type { ChatChannel } from "../shared/agent-chat";
import type { ChatUnreadSummary } from "../shared/chat-unread";
import { resolveAgentDisplayName } from "./avatars";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import {
  classifyHorizontalSwipe,
  dampedDragOffset,
  DEST_CANCEL_Y_PX,
  DEST_DRAG_MAX_PX,
  DEST_LOCK_RATIO,
  DEST_LOCK_X_PX,
  DEST_RUBBER_MAX_PX,
  FEED_EDGE_GUARD_PX,
  isEdgeGuarded,
  resolveOpenSessionOrder,
  resolveSwipeNeighbor,
  shouldCommitDestSwipe,
  type HorizontalSwipePhase,
} from "./chat-swipe-model";
import { copyText } from "./clipboard";
import { t } from "./i18n";
import { icon } from "./icons";
import { reduced } from "./motion";
import {
  buildSessionSwitcherModel,
  formatSessionTime,
  type SessionSwitcherModel,
  type SessionViewItem,
} from "./session-switcher-model";
import { SHEET_PULL_END_EVENT } from "./sheets/mobile";

const LONG_PRESS_MS = 420;
const LONG_PRESS_SLOP_PX = 10;
const DELETE_TITLE_MAX_CHARS = 60;

function clipDeleteTitle(raw: string): string {
  const chars = Array.from(raw.trim());
  return chars.length > DELETE_TITLE_MAX_CHARS
    ? `${chars.slice(0, DELETE_TITLE_MAX_CHARS - 1).join("")}…`
    : chars.join("");
}

function cycleButtonFocus(container: HTMLElement, shiftKey: boolean): void {
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  if (!buttons.length) return;
  const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
  const idx = active ? buttons.indexOf(active) : -1;
  const nextIdx = shiftKey
    ? idx <= 0
      ? buttons.length - 1
      : idx - 1
    : idx < 0 || idx >= buttons.length - 1
      ? 0
      : idx + 1;
  buttons[nextIdx]?.focus({ preventScroll: true });
}

export interface SessionSwitcherElements {
  destBar: HTMLElement;
  destBtn: HTMLButtonElement;
  nextUnreadBtn: HTMLButtonElement;
  sheet: HTMLDialogElement;
  sheetTitle: HTMLElement;
  sheetSub: HTMLElement;
  sheetClose: HTMLButtonElement;
  sheetList: HTMLElement;
  deleteDialog: HTMLDialogElement;
  deleteTitle: HTMLElement;
  deleteBody: HTMLElement;
  deleteCancel: HTMLButtonElement;
  deleteConfirm: HTMLButtonElement;
}

export interface SessionSelectContext {
  fromNextUnread: boolean;
  unreadCount: number;
  swipeStep?: -1 | 1;
}

export interface SessionSwitcherOptions {
  els: SessionSwitcherElements;
  onSelect: (channelKey: string, ctx: SessionSelectContext) => void;
  onDeleteChannel?: (channelKey: string) => Promise<boolean>;
  onToast?: (message: string) => void;
  onBeforeOpen?: () => void;
  haptic?: () => void;
}

export interface SessionSwitcherRenderState {
  agent: string;
  channels: readonly ChatChannel[];
  selectedKey?: string;
  threadWorking?: boolean;
  unreadSummary?: ChatUnreadSummary;
  visible: boolean;
  loading?: boolean;
}

export interface SessionSwitcherController {
  render: (state: SessionSwitcherRenderState) => void;
  hide: () => void;
  open: (viaKeyboard?: boolean) => void;
  close: (restoreFocus?: boolean) => void;
  dismissTopLayer: () => boolean;
  isOpen: () => boolean;
}

export function createSessionSwitcher(opts: SessionSwitcherOptions): SessionSwitcherController {
  const { els } = opts;
  let lastState: SessionSwitcherRenderState | null = null;
  let model: SessionSwitcherModel | null = null;
  let closedExpanded = false;
  let activePopKey: string | null = null;
  let popReturnBtn: HTMLButtonElement | null = null;
  let popDim: HTMLDivElement | null = null;
  let popCard: HTMLDivElement | null = null;
  let deleteTargetKey: string | null = null;
  let deleteReturnBtn: HTMLButtonElement | null = null;
  let deleteReturnWasDel = false;
  let deleteBusy = false;
  let swallowClickUntil = 0;
  let ignoreScrollUntil = 0;
  let suppressDestClickUntil = 0;
  let pendingSheetRepaint = false;
  let pendingDestSlide: { key: string; step: -1 | 1 } | null = null;
  let destSlideAnim: Animation | null = null;
  const destTouchIds = new Set<number>();

  interface ActiveDestSwipe {
    pointerId: number;
    startX: number;
    startY: number;
    lastDx: number;
    mode: HorizontalSwipePhase;
  }
  let destSwipe: ActiveDestSwipe | null = null;
  let destWinBound = false;

  interface LongPressState {
    pointerId: number;
    x: number;
    y: number;
    key: string;
    btn: HTMLButtonElement;
    timer: number;
  }
  let longPress: LongPressState | null = null;

  const findConnectedRow = (key: string): HTMLButtonElement | null =>
    Array.from(els.sheetList.querySelectorAll<HTMLButtonElement>(".cs-row")).find(
      (b) => b.dataset.channelKey === key && b.isConnected,
    ) ?? null;

  const findConnectedDeleteBtn = (key: string): HTMLButtonElement | null =>
    Array.from(els.sheetList.querySelectorAll<HTMLButtonElement>(".cs-row-del")).find(
      (b) => b.dataset.channelKey === key && b.isConnected,
    ) ?? null;

  const setSheetBackgroundInert = (inert: boolean) => {
    const head = els.sheet.querySelector<HTMLElement>(".cs-head");
    if (head) head.inert = inert;
    els.sheetList.inert = inert;
  };

  const cancelLongPress = () => {
    if (!longPress) return;
    clearTimeout(longPress.timer);
    longPress = null;
  };

  const closePopover = (restoreFocus = false) => {
    cancelLongPress();
    setSheetBackgroundInert(false);
    if (popDim) {
      popDim.remove();
      popDim = null;
    }
    if (popCard) {
      overlays.remove(popCard);
      popCard.remove();
      popCard = null;
    }
    const prevKey = activePopKey;
    activePopKey = null;
    if (prevKey) {
      for (const row of Array.from(els.sheetList.querySelectorAll<HTMLElement>(".cs-row.is-pressed"))) {
        row.classList.remove("is-pressed");
      }
    }
    const target = popReturnBtn;
    popReturnBtn = null;
    if (restoreFocus && target && target.isConnected && typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
  };

  const closeDeleteConfirm = (restoreFocus = false, viaBackdrop = false) => {
    const prevKey = deleteTargetKey;
    const prevBtn = deleteReturnBtn;
    const wasDel = deleteReturnWasDel;
    deleteTargetKey = null;
    deleteReturnBtn = null;
    deleteReturnWasDel = false;
    deleteBusy = false;
    els.deleteCancel.disabled = false;
    els.deleteConfirm.disabled = false;
    if (viaBackdrop && els.sheet.open) {
      // Guard #agentSessionSheet against any trailing synthetic touch click from the backdrop tap
      // without blocking a genuine subsequent tap (which starts with a fresh pointerdown).
      markBackdropOpened(els.sheet);
    }
    if (els.deleteDialog.open) els.deleteDialog.close();
    if (restoreFocus && els.sheet.open) {
      const target =
        (prevBtn && prevBtn.isConnected ? prevBtn : null) ??
        (prevKey ? (wasDel ? findConnectedDeleteBtn(prevKey) : null) ?? findConnectedRow(prevKey) : null) ??
        els.sheetClose;
      if (target && target.isConnected && typeof target.focus === "function") {
        target.focus({ preventScroll: true });
      }
    }
  };

  const close = (restoreFocus = false) => {
    closeDeleteConfirm(false);
    closePopover(false);
    pendingSheetRepaint = false;
    swallowClickUntil = 0;
    if (els.sheet.open) els.sheet.close();
    els.destBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus && !els.destBar.hidden && typeof els.destBtn.focus === "function") {
      els.destBtn.focus({ preventScroll: true });
    }
  };

  const dismissTopLayer = (): boolean => {
    if (els.deleteDialog.open) {
      if (!deleteBusy) closeDeleteConfirm(true);
      return true;
    }
    if (activePopKey) {
      closePopover(true);
      return true;
    }
    if (els.sheet.open) {
      close(true);
      return true;
    }
    return false;
  };

  const selectChannel = (item: SessionViewItem, fromNextUnread: boolean, swipeStep?: -1 | 1) => {
    close(false);
    opts.onSelect(item.channel.key, {
      fromNextUnread,
      unreadCount: item.unreadCount,
      ...(swipeStep ? { swipeStep } : {}),
    });
  };

  const openPopover = (item: SessionViewItem, rowBtn: HTMLButtonElement): boolean => {
    if (!els.sheet.open) return false;
    const liveBtn = rowBtn.isConnected ? rowBtn : findConnectedRow(item.channel.key);
    if (!liveBtn) return false;
    const liveItem = model?.byKey.get(item.channel.key) ?? item;
    closePopover(false);
    activePopKey = liveItem.channel.key;
    popReturnBtn = liveBtn;
    liveBtn.classList.add("is-pressed");

    const dim = document.createElement("div");
    dim.className = "cs-dim";
    dim.setAttribute("data-testid", "session-title-dim");
    let dimPressed = false;
    dim.addEventListener("pointerdown", () => {
      dimPressed = true;
    });
    dim.addEventListener("pointercancel", () => {
      dimPressed = false;
    });
    dim.addEventListener("click", (event) => {
      const startedHere = dimPressed;
      dimPressed = false;
      event.preventDefault();
      event.stopPropagation();
      if (!startedHere && event.detail !== 0 && performance.now() < swallowClickUntil) return;
      swallowClickUntil = 0;
      closePopover(true);
    });

    const pop = document.createElement("div");
    pop.className = "cs-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", t("chat.switcher.originalTitle"));
    pop.setAttribute("data-testid", "session-title-popover");

    const small = document.createElement("small");
    small.textContent = t("chat.switcher.originalTitle");

    const p = document.createElement("p");
    p.setAttribute("data-testid", "session-title-full");
    p.textContent = liveItem.short.fullTitle;

    const acts = document.createElement("div");
    acts.className = "cs-pop-acts";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.setAttribute("data-testid", "session-title-copy");
    copyBtn.className = "icon-only";
    copyBtn.append(icon("ownCopy"));
    copyBtn.title = t("chat.switcher.copyTitle");
    copyBtn.setAttribute("aria-label", t("chat.switcher.copyFullTitle"));
    copyBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void copyText(liveItem.short.fullTitle).then((ok) => {
        opts.onToast?.(t(ok ? "chat.quote.copied" : "chat.quote.copyFailed"));
      });
      closePopover(true);
    });

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "is-main";
    openBtn.setAttribute("data-testid", "session-title-open");
    openBtn.append(icon("swipeRight"), document.createTextNode(t("chat.switcher.openConv")));
    openBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      selectChannel(liveItem, false);
    });

    if (liveItem.channel.removable && !liveItem.isClosed && opts.onDeleteChannel) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "is-danger-ghost";
      delBtn.setAttribute("data-testid", "session-title-delete");
      delBtn.append(icon("trash"), document.createTextNode(t("chat.switcher.deleteChannel")));
      delBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openDeleteConfirm(liveItem, liveBtn);
      });
      acts.append(delBtn);
    }
    acts.append(copyBtn, openBtn);
    pop.append(small, p, acts);
    els.sheet.append(dim, pop);
    popDim = dim;
    popCard = pop;
    overlays.open(pop, () => closePopover(true));
    setSheetBackgroundInert(true);

    // Position right below the pressed row, flipping above if it would clip the bottom of the sheet.
    // Clamp both lower and upper bounds so the popover can never render off-screen.
    const box = els.sheet.getBoundingClientRect();
    const rb = liveBtn.getBoundingClientRect();
    const popH = pop.offsetHeight || 136;
    const minTop = 12;
    const maxTop = Math.max(minTop, box.height - popH - 12);
    const belowTop = rb.bottom - box.top + 6;
    let top: number;
    if (belowTop >= minTop && belowTop <= maxTop) {
      top = belowTop;
    } else {
      const aboveTop = rb.top - box.top - popH - 6;
      top = Math.max(minTop, Math.min(aboveTop, maxTop));
    }
    pop.style.top = `${Math.round(top)}px`;
    opts.haptic?.();
    if (typeof openBtn.focus === "function") openBtn.focus({ preventScroll: true });
    return true;
  };

  const openDeleteConfirm = (
    item: SessionViewItem,
    returnBtn: HTMLButtonElement,
    fromDeleteBtn = false,
  ): boolean => {
    if (!els.sheet.open || !opts.onDeleteChannel) return false;
    const liveItem = model?.byKey.get(item.channel.key) ?? item;
    closePopover(false);
    cancelLongPress();
    deleteTargetKey = liveItem.channel.key;
    deleteReturnWasDel = fromDeleteBtn;
    deleteReturnBtn = returnBtn.isConnected
      ? returnBtn
      : (fromDeleteBtn ? findConnectedDeleteBtn(liveItem.channel.key) : null) ??
        findConnectedRow(liveItem.channel.key);
    deleteBusy = false;

    els.deleteTitle.textContent = t("chat.switcher.deleteTitle");
    els.deleteBody.textContent = t("chat.switcher.deleteBody", {
      title: clipDeleteTitle(liveItem.short.title),
    });
    els.deleteCancel.textContent = t("chat.switcher.deleteCancel");
    els.deleteConfirm.replaceChildren(
      icon("trash"),
      document.createTextNode(t("chat.switcher.deleteConfirm")),
    );
    els.deleteCancel.disabled = false;
    els.deleteConfirm.disabled = false;

    markBackdropOpened(els.deleteDialog);
    if (!els.deleteDialog.open) showDialog(els.deleteDialog);
    opts.haptic?.();
    if (typeof els.deleteCancel.focus === "function") {
      els.deleteCancel.focus({ preventScroll: true });
    }
    return true;
  };

  const buildRow = (item: SessionViewItem, now: number): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = [
      "cs-row",
      item.isCurrent ? "is-current" : "",
      item.unreadCount > 0 ? "is-unread" : "",
      item.isClosed ? "is-closed" : "",
    ]
      .filter(Boolean)
      .join(" ");
    btn.dataset.channelKey = item.channel.key;
    btn.setAttribute("data-testid", "session-row");
    if (item.isCurrent) btn.setAttribute("aria-current", "true");
    btn.title = item.short.fullTitle;

    const ariaParts = [item.short.title];
    if (item.unreadCount > 0) ariaParts.push(t("chat.switcher.rowUnreadAria", { n: item.unreadCount }));
    if (item.working) ariaParts.push(t("chat.switcher.working"));
    if (item.isClosed) ariaParts.push(t("chat.switcher.closedTag"));
    else if (item.channel.state === "paused") ariaParts.push(t("rail.status.paused"));
    else if (item.channel.source === "inbox" && item.channel.connected === false) ariaParts.push(t("chat.disconnected"));
    else if (item.channel.source === "inbox" && item.channel.connected === true) ariaParts.push(t("chat.connected"));
    btn.setAttribute("aria-label", ariaParts.join(" · "));

    // Left status indicator slot (18px fixed column)
    const sig = document.createElement("span");
    sig.className = "cs-sig";
    sig.setAttribute("aria-hidden", "true");
    if (item.channel.home) {
      const homeIco = icon("home");
      homeIco.classList.add("home");
      sig.appendChild(homeIco);
    } else if (item.working) {
      const ring = document.createElement("i");
      ring.className = "ring";
      sig.appendChild(ring);
    } else if (item.unreadCount > 0) {
      const dot = document.createElement("i");
      dot.className = "dot";
      sig.appendChild(dot);
    } else if (item.channel.source === "inbox" && !item.isClosed) {
      const connDot = document.createElement("i");
      connDot.className = item.channel.connected === false ? "offline-dot" : "online-dot";
      sig.appendChild(connDot);
    }

    // Right 2-line column
    const main = document.createElement("span");
    main.className = "cs-main";

    const l1 = document.createElement("span");
    l1.className = "cs-l1";
    const titleEl = document.createElement("span");
    titleEl.className = "cs-title";
    titleEl.textContent = item.short.title;
    l1.appendChild(titleEl);

    const timeStr = formatSessionTime(item.activityAt, now, {
      now: t("chat.switcher.timeNow"),
      min: (n) => t("chat.switcher.timeMin", { n }),
      yesterday: t("chat.switcher.timeYesterday"),
      day: (n) => t("chat.switcher.timeDay", { n }),
    });
    if (timeStr) {
      const timeEl = document.createElement("time");
      timeEl.className = "cs-time";
      timeEl.textContent = timeStr;
      l1.appendChild(timeEl);
    }
    main.appendChild(l1);

    const snippet = item.channel.lastSnippet ?? "";
    const inboxConnState = !item.isClosed && item.channel.source === "inbox" && item.channel.connected !== undefined;
    const hasStateTag = item.isClosed || item.channel.state === "paused" || inboxConnState;
    const hasLine2 = Boolean(item.rowBadge || item.working || hasStateTag || snippet || item.unreadCount > 0);
    if (hasLine2) {
      const l2 = document.createElement("span");
      l2.className = "cs-l2";
      if (item.rowBadge) {
        const tagEl = document.createElement("span");
        tagEl.className = "cs-tag";
        tagEl.textContent = item.rowBadge;
        l2.appendChild(tagEl);
      }
      if (item.working) {
        const workEl = document.createElement("span");
        workEl.className = "cs-work";
        workEl.textContent = t("chat.switcher.working");
        l2.appendChild(workEl);
      } else if (item.isClosed) {
        const closedEl = document.createElement("span");
        closedEl.className = "cs-state";
        closedEl.textContent = t("chat.switcher.closedTag");
        l2.appendChild(closedEl);
      } else if (item.channel.state === "paused") {
        const pausedEl = document.createElement("span");
        pausedEl.className = "cs-state";
        pausedEl.textContent = t("rail.status.paused");
        l2.appendChild(pausedEl);
      } else if (inboxConnState) {
        const connEl = document.createElement("span");
        const isOffline = item.channel.connected === false;
        connEl.className = isOffline ? "cs-state is-offline" : "cs-state is-online";
        connEl.setAttribute("data-testid", isOffline ? "session-row-offline" : "session-row-online");
        connEl.textContent = t(isOffline ? "chat.disconnected" : "chat.connected");
        l2.appendChild(connEl);
        if (snippet) {
          const sep = document.createElement("span");
          sep.className = "cs-dot-sep";
          sep.setAttribute("aria-hidden", "true");
          sep.textContent = "·";
          l2.appendChild(sep);
        }
      }
      if (snippet) {
        const snipEl = document.createElement("span");
        snipEl.className = "cs-snip";
        snipEl.textContent = snippet;
        l2.appendChild(snipEl);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "cs-snip";
        l2.appendChild(spacer);
      }
      if (item.unreadCount > 0) {
        const countEl = document.createElement("span");
        countEl.className = "cs-count";
        countEl.setAttribute("data-testid", "session-row-unread");
        countEl.textContent = String(item.unreadCount);
        l2.appendChild(countEl);
      }
      main.appendChild(l2);
    }

    btn.append(sig, main);

    // Touch / pen long-press for full original title (never interferes with scrolling or quick taps)
    btn.addEventListener("pointerdown", (event) => {
      if (activePopKey || els.deleteDialog.open) return;
      if (!activePopKey) swallowClickUntil = 0;
      if (event.pointerType === "mouse" || !event.isPrimary || event.button !== 0) return;
      cancelLongPress();
      const pointerId = event.pointerId;
      const x = event.clientX;
      const y = event.clientY;
      const timer = window.setTimeout(() => {
        if (!longPress || longPress.pointerId !== pointerId) return;
        if (els.sheet.dataset.pulling === "1") {
          longPress = null;
          return;
        }
        const current = longPress;
        longPress = null;
        const liveItem = model?.byKey.get(current.key) ?? item;
        if (openPopover(liveItem, current.btn)) {
          swallowClickUntil = performance.now() + 700;
        }
      }, LONG_PRESS_MS);
      longPress = { pointerId, x, y, key: item.channel.key, btn, timer };
    });
    btn.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      cancelLongPress();
      openPopover(item, btn);
    });
    btn.addEventListener("click", (event) => {
      if (event.detail !== 0 && performance.now() < swallowClickUntil) {
        swallowClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (activePopKey) return;
      selectChannel(item, false);
    });

    return btn;
  };

  const buildRowNode = (item: SessionViewItem, now: number): HTMLElement => {
    const btn = buildRow(item, now);
    if (!item.channel.removable || item.isClosed || !opts.onDeleteChannel) return btn;
    const wrap = document.createElement("div");
    wrap.className = "cs-row-wrap" + (item.isCurrent ? " is-current" : "");
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "cs-row-del";
    delBtn.dataset.channelKey = item.channel.key;
    delBtn.setAttribute("data-testid", "session-row-delete");
    delBtn.setAttribute("aria-label", t("chat.switcher.deleteChannelAria", { title: item.short.title }));
    delBtn.title = t("chat.switcher.deleteChannel");
    delBtn.appendChild(icon("trash"));
    delBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openDeleteConfirm(item, delBtn, true);
    });
    wrap.append(btn, delBtn);
    return wrap;
  };

  const paintSheet = () => {
    if (!model || !lastState) return;
    if (els.sheet.open && els.sheet.dataset.pulling === "1") {
      pendingSheetRepaint = true;
      return;
    }
    pendingSheetRepaint = false;
    const prevScrollTop = els.sheetList.scrollTop;
    const focusedKey =
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.channelKey : undefined;
    const displayAgent = resolveAgentDisplayName(lastState.agent);
    els.sheetTitle.textContent = t("chat.switcher.title");
    els.sheetSub.textContent =
      model.openUnreadConvs > 0
        ? t("chat.switcher.subOpenUnread", {
            agent: displayAgent,
            open: model.openCount,
            unread: model.openUnreadConvs,
          })
        : t("chat.switcher.subOpen", {
            agent: displayAgent,
            open: model.openCount,
          });
    els.sheetClose.setAttribute("aria-label", t("drawer.close"));

    const now = Date.now();
    const frag = document.createDocumentFragment();
    if (model.home) {
      frag.appendChild(buildRowNode(model.home, now));
    }
    if (model.recent.length > 0) {
      const label = document.createElement("div");
      label.className = "cs-label";
      const span = document.createElement("span");
      span.textContent = t("chat.switcher.sortRecent");
      label.appendChild(span);
      frag.appendChild(label);
      for (const item of model.recent) {
        frag.appendChild(buildRowNode(item, now));
      }
    }
    if (model.closed.length > 0) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "cs-closed";
      toggle.setAttribute("data-testid", "session-closed-toggle");
      toggle.setAttribute("aria-expanded", String(closedExpanded));
      toggle.setAttribute("aria-controls", "agentSessionClosedList");
      const archIco = icon("archive");
      const labelText = document.createTextNode(t("chat.switcher.closedToggle"));
      const countSpan = document.createElement("span");
      countSpan.className = "cs-n";
      countSpan.textContent = String(model.closed.length);
      const chev = icon("down");
      chev.classList.add("cs-chev");
      toggle.append(archIco, labelText, countSpan, chev);

      const list = document.createElement("div");
      list.className = "cs-closed-list";
      list.id = "agentSessionClosedList";
      list.setAttribute("data-testid", "session-closed-list");
      list.hidden = !closedExpanded;
      for (const item of model.closed) {
        list.appendChild(buildRow(item, now));
      }

      toggle.addEventListener("click", () => {
        closedExpanded = !closedExpanded;
        toggle.setAttribute("aria-expanded", String(closedExpanded));
        list.hidden = !closedExpanded;
      });
      frag.append(toggle, list);
    }

    if (prevScrollTop > 0) ignoreScrollUntil = performance.now() + 120;
    els.sheetList.replaceChildren(frag);
    if (prevScrollTop > 0 && els.sheetList.scrollTop !== prevScrollTop) {
      els.sheetList.scrollTop = prevScrollTop;
    }
    if (activePopKey) {
      const nextPopRow = model.byKey.has(activePopKey) ? findConnectedRow(activePopKey) : null;
      if (!nextPopRow) {
        closePopover(false);
      } else {
        nextPopRow.classList.add("is-pressed");
        popReturnBtn = nextPopRow;
      }
    }
    if (els.deleteDialog.open && deleteTargetKey && !deleteBusy) {
      if (!model.byKey.has(deleteTargetKey)) {
        closeDeleteConfirm(false);
      }
    }
    if (longPress) {
      const nextPressRow = findConnectedRow(longPress.key);
      if (nextPressRow) {
        longPress.btn = nextPressRow;
      } else {
        cancelLongPress();
      }
    }
    if (focusedKey && !activePopKey && !els.deleteDialog.open && els.sheet.open) {
      const nextFocus = findConnectedRow(focusedKey);
      if (nextFocus && typeof nextFocus.focus === "function") nextFocus.focus({ preventScroll: true });
    }
  };

  const paintDestBar = () => {
    if (!lastState || !lastState.visible || lastState.loading || !model || lastState.channels.length === 0) {
      els.destBar.hidden = true;
      return;
    }
    els.destBar.hidden = false;
    const cur = model.current;
    const titleText = cur ? cur.short.title : t("chat.choose");
    const fullTitle = cur ? cur.short.fullTitle : titleText;

    els.destBtn.dataset.channelKey = cur?.channel.key ?? "";
    els.destBtn.setAttribute("aria-label", t("chat.switcher.destAria", { title: titleText }));
    els.destBtn.setAttribute("aria-expanded", String(els.sheet.open));
    els.destBtn.title = fullTitle;

    const clip = document.createElement("span");
    clip.className = "cs-dcol-clip";

    const col = document.createElement("span");
    col.className = "cs-dcol";

    const topLine = document.createElement("span");
    topLine.className = "cs-to";
    topLine.append(document.createTextNode(t("chat.switcher.destLabel")));
    if (cur?.working) {
      const sep = document.createElement("span");
      sep.className = "cs-dot-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const work = document.createElement("span");
      work.className = "cs-work cs-work-s";
      work.setAttribute("data-testid", "agent-dest-working");
      work.textContent = t("chat.switcher.working");
      topLine.append(sep, work);
    } else if (cur?.isClosed) {
      const sep = document.createElement("span");
      sep.className = "cs-dot-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const st = document.createElement("span");
      st.className = "cs-state-s";
      st.textContent = t("chat.switcher.closedTag");
      topLine.append(sep, st);
    } else if (cur?.channel.state === "paused") {
      const sep = document.createElement("span");
      sep.className = "cs-dot-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const st = document.createElement("span");
      st.className = "cs-state-s";
      st.textContent = t("rail.status.paused");
      topLine.append(sep, st);
    } else if (cur?.channel.source === "inbox" && cur.channel.connected === false) {
      const sep = document.createElement("span");
      sep.className = "cs-dot-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const st = document.createElement("span");
      st.className = "cs-offline-s";
      st.setAttribute("data-testid", "agent-dest-offline");
      st.textContent = t("chat.disconnected");
      topLine.append(sep, st);
    } else if (cur?.channel.source === "inbox" && cur.channel.connected === true) {
      const sep = document.createElement("span");
      sep.className = "cs-dot-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const st = document.createElement("span");
      st.className = "cs-online-s";
      st.setAttribute("data-testid", "agent-dest-online");
      st.textContent = t("chat.connected");
      topLine.append(sep, st);
    }

    const nameLine = document.createElement("span");
    nameLine.className = "cs-dn";
    nameLine.id = "agentDestTitle";
    nameLine.setAttribute("data-testid", "agent-dest-title");
    if (cur?.destTag) {
      const tag = document.createElement("span");
      tag.className = "cs-dtag";
      tag.textContent = cur.destTag;
      nameLine.appendChild(tag);
    }
    nameLine.append(document.createTextNode(titleText));
    col.append(topLine, nameLine);
    clip.appendChild(col);

    els.destBtn.replaceChildren(clip, icon("down"));
    if (pendingDestSlide && cur?.channel.key === pendingDestSlide.key) {
      const step = pendingDestSlide.step;
      pendingDestSlide = null;
      if (!reduced() && typeof col.animate === "function") {
        destSlideAnim?.cancel();
        const anim = (destSlideAnim = col.animate(
          [
            { transform: `translateX(${step * 22}px)`, opacity: 0.55 },
            { transform: "translateX(0px)", opacity: 1 },
          ],
          { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        ));
        void anim.finished.then(
          () => {
            if (destSlideAnim === anim) destSlideAnim = null;
          },
          () => {
            if (destSlideAnim === anim) destSlideAnim = null;
          },
        );
      }
    }

    // Right button: "新着の会話 N →" (only when >= 1 OTHER conversation has unread replies)
    const unreadOthers = model.unreadOthers;
    if (unreadOthers.length > 0) {
      const next = unreadOthers[0]!;
      els.nextUnreadBtn.hidden = false;
      els.nextUnreadBtn.dataset.nextKey = next.channel.key;
      els.nextUnreadBtn.setAttribute(
        "aria-label",
        t("chat.switcher.nextUnreadAria", { title: next.short.title, n: unreadOthers.length }),
      );
      const countEl = document.createElement("span");
      countEl.className = "cs-count";
      countEl.setAttribute("data-testid", "agent-next-unread-count");
      countEl.textContent = String(unreadOthers.length);
      els.nextUnreadBtn.replaceChildren(
        document.createTextNode(t("chat.switcher.nextUnread")),
        countEl,
        icon("swipeRight"),
      );
    } else {
      els.nextUnreadBtn.hidden = true;
      delete els.nextUnreadBtn.dataset.nextKey;
      els.nextUnreadBtn.replaceChildren();
    }
  };

  const clearDestSwipeStyles = () => {
    els.destBtn.style.transform = "";
    els.destBtn.style.transition = "";
    const col = els.destBtn.querySelector<HTMLElement>(".cs-dcol");
    if (col) {
      col.style.transform = "";
      col.style.paddingLeft = "";
      col.style.transition = "";
    }
    delete els.destBar.dataset.swiping;
    delete els.destBtn.dataset.swiping;
    delete els.destBtn.dataset.swipeReady;
    delete els.destBtn.dataset.swipeEdge;
  };

  const detachDestWindow = () => {
    if (!destWinBound) return;
    destWinBound = false;
    window.removeEventListener("pointermove", onDestPointerMove);
    window.removeEventListener("pointerup", onDestPointerUp);
    window.removeEventListener("pointercancel", onDestPointerCancel);
    window.removeEventListener("blur", onDestWindowBlur);
  };

  const attachDestWindow = () => {
    if (destWinBound) return;
    destWinBound = true;
    window.addEventListener("pointermove", onDestPointerMove);
    window.addEventListener("pointerup", onDestPointerUp);
    window.addEventListener("pointercancel", onDestPointerCancel);
    window.addEventListener("blur", onDestWindowBlur);
  };

  const cancelDestSwipe = () => {
    destSwipe = null;
    destTouchIds.clear();
    detachDestWindow();
    clearDestSwipeStyles();
  };

  const resolveDestNeighbor = (dx: number) => {
    const openSessions = resolveOpenSessionOrder(model);
    if (openSessions.length < 2 || !model?.current) return null;
    const curIdx = openSessions.findIndex((item) => item.channel.key === model!.current!.channel.key);
    return resolveSwipeNeighbor(openSessions, curIdx, dx);
  };

  const finishDestSwipe = (event: PointerEvent | null, allowCommit: boolean) => {
    if (!destSwipe) return;
    if (event && event.pointerId !== destSwipe.pointerId) return;
    const st = destSwipe;
    destSwipe = null;
    detachDestWindow();
    if (st.mode !== "horizontal") return;

    suppressDestClickUntil = performance.now() + 450;
    const dx = event ? event.clientX - st.startX : st.lastDx;
    const neighbor = resolveDestNeighbor(dx);
    const commit =
      allowCommit &&
      event !== null &&
      !els.sheet.open &&
      !els.destBar.hidden &&
      neighbor !== null &&
      shouldCommitDestSwipe({ dx, hasNeighbor: true });

    clearDestSwipeStyles();
    if (commit && neighbor) {
      opts.haptic?.();
      pendingDestSlide = { key: neighbor.target.channel.key, step: neighbor.step };
      selectChannel(neighbor.target, false, neighbor.step);
    }
  };

  const onDestPointerMove = (event: PointerEvent) => {
    if (!destSwipe || event.pointerId !== destSwipe.pointerId) return;
    if (els.sheet.open || els.destBar.hidden || destTouchIds.size > 1) {
      cancelDestSwipe();
      return;
    }
    const dx = event.clientX - destSwipe.startX;
    const dy = event.clientY - destSwipe.startY;
    destSwipe.lastDx = dx;

    if (destSwipe.mode === "pending") {
      const phase = classifyHorizontalSwipe(dx, dy, {
        lockX: DEST_LOCK_X_PX,
        lockRatio: DEST_LOCK_RATIO,
        cancelY: DEST_CANCEL_Y_PX,
      });
      if (phase === "pending") return;
      if (phase === "cancel") {
        destSwipe = null;
        detachDestWindow();
        return;
      }
      destSwipe.mode = "horizontal";
      els.destBar.dataset.swiping = "true";
      els.destBtn.dataset.swiping = "true";
    }

    if (destSwipe.mode !== "horizontal") return;

    const neighbor = resolveDestNeighbor(dx);
    const hasNeighbor = neighbor !== null;
    const damped = dampedDragOffset(dx, hasNeighbor, {
      maxDrag: DEST_DRAG_MAX_PX,
      maxRubber: DEST_RUBBER_MAX_PX,
      followFactor: 0.45,
    });
    if (!reduced()) {
      const hasRightSibling = !els.nextUnreadBtn.hidden;
      const maxOuterShift = 10;
      const rawOuter = damped * 0.4;
      const pillShift =
        hasRightSibling && rawOuter > 0
          ? 0
          : Math.round(Math.max(-maxOuterShift, Math.min(maxOuterShift, rawOuter)) * 10) / 10;
      const colShift = Math.round((damped - pillShift) * 10) / 10;
      els.destBtn.style.transform = pillShift ? `translateX(${pillShift}px)` : "";
      const col = els.destBtn.querySelector<HTMLElement>(".cs-dcol");
      if (col) {
        if (colShift > 0) {
          const clip = col.parentElement;
          const maxPad = clip ? Math.max(0, clip.clientWidth - 36) : colShift;
          const pad = Math.round(Math.min(colShift, maxPad) * 10) / 10;
          col.style.transform = "";
          col.style.paddingLeft = pad > 0 ? `${pad}px` : "";
        } else if (colShift < 0) {
          col.style.paddingLeft = "";
          col.style.transform = `translateX(${colShift}px)`;
        } else {
          col.style.paddingLeft = "";
          col.style.transform = "";
        }
      }
    }

    const ready = shouldCommitDestSwipe({ dx, hasNeighbor });
    els.destBtn.dataset.swipeReady = String(ready);
    if (!hasNeighbor) els.destBtn.dataset.swipeEdge = dx > 0 ? "start" : "end";
    else delete els.destBtn.dataset.swipeEdge;
  };

  const onDestPointerUp = (event: PointerEvent) => {
    destTouchIds.delete(event.pointerId);
    finishDestSwipe(event, true);
  };
  const onDestPointerCancel = (event: PointerEvent) => {
    destTouchIds.delete(event.pointerId);
    finishDestSwipe(event, false);
  };
  const onDestWindowBlur = () => {
    destTouchIds.clear();
    finishDestSwipe(null, false);
  };

  const open = (viaKeyboard = false) => {
    if (!model || !lastState || lastState.channels.length === 0) return;
    cancelDestSwipe();
    opts.onBeforeOpen?.();
    closeDeleteConfirm(false);
    closePopover(false);
    closedExpanded = Boolean(model.current?.isClosed || model.openCount === 0);
    paintSheet();
    markBackdropOpened(els.sheet);
    if (!els.sheet.open) showDialog(els.sheet);
    els.destBtn.setAttribute("aria-expanded", "true");
    if (viaKeyboard) {
      const target =
        els.sheetList.querySelector<HTMLButtonElement>(".cs-row.is-current") ??
        els.sheetList.querySelector<HTMLButtonElement>(".cs-row") ??
        els.sheetClose;
      if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const render = (state: SessionSwitcherRenderState) => {
    lastState = state;
    model = buildSessionSwitcherModel({
      channels: state.channels,
      agent: state.agent,
      selectedKey: state.selectedKey,
      threadWorking: state.threadWorking,
      unreadSummary: state.unreadSummary,
      fallbackHome: t("chat.home"),
      fallbackDefault: t("chat.messages"),
    });
    paintDestBar();
    if (els.sheet.open) {
      if (!state.visible || state.channels.length === 0) close(false);
      else paintSheet();
    }
  };

  const hide = () => {
    cancelDestSwipe();
    destSlideAnim?.cancel();
    destSlideAnim = null;
    lastState = null;
    model = null;
    els.destBar.hidden = true;
    els.nextUnreadBtn.hidden = true;
    close(false);
  };

  // Wire events once
  els.destBtn.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length > 1) cancelDestSwipe();
    },
    { passive: true },
  );
  els.destBtn.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) {
        cancelDestSwipe();
        return;
      }
      if (destSwipe?.mode === "horizontal" && event.cancelable) {
        event.preventDefault();
      }
    },
    { passive: false },
  );
  els.destBtn.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
    destTouchIds.add(event.pointerId);
    if (destTouchIds.size > 1 || !event.isPrimary) {
      cancelDestSwipe();
      return;
    }
    suppressDestClickUntil = 0;
    if (event.button !== 0 || els.sheet.open || els.destBar.hidden || destSwipe) return;
    if (isEdgeGuarded(event.clientX, window.innerWidth, FEED_EDGE_GUARD_PX)) return;
    const openSessions = resolveOpenSessionOrder(model);
    if (openSessions.length < 2 || !model?.current) return;
    if (!openSessions.some((item) => item.channel.key === model!.current!.channel.key)) return;
    destSwipe = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastDx: 0,
      mode: "pending",
    };
    attachDestWindow();
  });
  window.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerType === "touch" || event.pointerType === "pen") destTouchIds.delete(event.pointerId);
    },
    { passive: true },
  );
  window.addEventListener(
    "pointercancel",
    (event) => {
      if (event.pointerType === "touch" || event.pointerType === "pen") destTouchIds.delete(event.pointerId);
    },
    { passive: true },
  );
  els.destBtn.addEventListener(
    "click",
    (event) => {
      if (event.detail !== 0 && performance.now() < suppressDestClickUntil) {
        suppressDestClickUntil = 0;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      open(event.detail === 0);
    },
  );

  els.nextUnreadBtn.addEventListener("click", () => {
    const next = model?.unreadOthers[0];
    if (!next) return;
    selectChannel(next, true);
  });

  els.sheetClose.addEventListener("click", () => close(true));
  bindBackdropDismiss(els.sheet, () => close(true));
  bindBackdropDismiss(els.deleteDialog, () => {
    if (!deleteBusy) closeDeleteConfirm(true, true);
  });

  els.deleteCancel.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!deleteBusy) closeDeleteConfirm(true);
  });
  els.deleteConfirm.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (deleteBusy || !deleteTargetKey || !opts.onDeleteChannel) return;
    const key = deleteTargetKey;
    deleteBusy = true;
    els.deleteConfirm.disabled = true;
    els.deleteCancel.disabled = true;
    void opts.onDeleteChannel(key).then((deleted) => {
      closeDeleteConfirm(!deleted);
      if (deleted && (!model || model.openCount <= 0)) close(false);
    });
  });
  els.deleteDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!deleteBusy) closeDeleteConfirm(true);
  });
  els.deleteDialog.addEventListener("close", () => {
    deleteTargetKey = null;
    deleteReturnBtn = null;
    deleteReturnWasDel = false;
    deleteBusy = false;
    els.deleteCancel.disabled = false;
    els.deleteConfirm.disabled = false;
  });
  els.deleteDialog.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      cycleButtonFocus(els.deleteDialog, event.shiftKey);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!deleteBusy) closeDeleteConfirm(true);
    }
  });

  els.sheetList.addEventListener(
    "scroll",
    () => {
      if (performance.now() < ignoreScrollUntil) return;
      cancelLongPress();
    },
    { passive: true },
  );
  // Track pointer movement/release at window level so a background poll replacing `.cs-row` mid-hold
  // can never strand a pending long-press timer.
  window.addEventListener("pointermove", (event) => {
    if (!longPress || longPress.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - longPress.x, event.clientY - longPress.y) > LONG_PRESS_SLOP_PX) {
      cancelLongPress();
    }
  });
  window.addEventListener("pointerup", (event) => {
    if (longPress?.pointerId === event.pointerId) cancelLongPress();
  });
  window.addEventListener("pointercancel", (event) => {
    if (longPress?.pointerId === event.pointerId) cancelLongPress();
  });

  els.sheet.addEventListener("cancel", (event) => {
    if (els.deleteDialog.open) {
      event.preventDefault();
      if (!deleteBusy) closeDeleteConfirm(true);
      return;
    }
    if (activePopKey) {
      event.preventDefault();
      closePopover(true);
      return;
    }
    els.destBtn.setAttribute("aria-expanded", "false");
    // Let native cancel close the sheet, then return focus to the destination pill.
    queueMicrotask(() => {
      if (!els.sheet.open && !els.destBar.hidden && typeof els.destBtn.focus === "function") {
        els.destBtn.focus({ preventScroll: true });
      }
    });
  });

  const flushPendingSheetRepaint = () => {
    if (!pendingSheetRepaint || !els.sheet.open || els.sheet.dataset.pulling === "1") return;
    pendingSheetRepaint = false;
    paintSheet();
  };

  els.sheet.addEventListener(SHEET_PULL_END_EVENT, flushPendingSheetRepaint);
  if (typeof MutationObserver === "function") {
    new MutationObserver(flushPendingSheetRepaint).observe(els.sheet, {
      attributes: true,
      attributeFilter: ["data-pulling"],
    });
  }

  els.sheet.addEventListener("close", () => {
    closeDeleteConfirm(false);
    pendingSheetRepaint = false;
    closePopover(false);
    els.destBtn.setAttribute("aria-expanded", "false");
  });

  els.sheet.addEventListener("keydown", (event) => {
    if (els.deleteDialog.open) return;
    if (activePopKey) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        if (popCard) cycleButtonFocus(popCard, event.shiftKey);
        return;
      }
      return;
    }
    const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    if (
      active?.classList.contains("cs-row") &&
      (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey) || event.key === "i")
    ) {
      const key = active.dataset.channelKey;
      const item = key ? model?.byKey.get(key) : undefined;
      if (item) {
        event.preventDefault();
        openPopover(item, active);
      }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const focusables = Array.from(
      els.sheetList.querySelectorAll<HTMLButtonElement>(".cs-row, .cs-closed"),
    ).filter((el) => !el.closest("[hidden]"));
    if (!focusables.length) return;
    event.preventDefault();
    const curIdx = active ? focusables.indexOf(active) : -1;
    let nextIdx = 0;
    if (event.key === "ArrowDown") nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % focusables.length;
    else if (event.key === "ArrowUp") nextIdx = curIdx <= 0 ? focusables.length - 1 : curIdx - 1;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = focusables.length - 1;
    focusables[nextIdx]?.focus();
  });

  return {
    render,
    hide,
    open,
    close,
    dismissTopLayer,
    isOpen: () => els.sheet.open || els.deleteDialog.open,
  };
}
