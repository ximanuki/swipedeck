// Header pill, non-blocking first-visit banner, and recovery dialog for unconfirmed answers.
// Strictly DOM textContent only (zero innerHTML), valid actions only per status, and 300ms/500ms
// loading discipline to avoid spinner flicker.

import type { Card, HistoryResponse, OutcomeResponse } from "../shared/types";
import { avatarImg, resolveAgentDisplayName } from "./avatars";
import { bindBackdropDismiss, markBackdropOpened } from "./backdrop";
import { $ } from "./dom";
import { t } from "./i18n";
import {
  recheckInflightOutcome,
  reconcileUnsentRecords,
  type QueueSnapshot,
  type ReconciledItem,
  type ReconciledStatus,
} from "./unsent-reconcile";
import {
  UNSENT_STORAGE_KEY,
  type PeerTabMonitor,
  type UnsentJournal,
  type UnsentRecord,
} from "./unsent-journal";

const LOAD_SHOW_DELAY_MS = 300;
const LOAD_MIN_HOLD_MS = 500;

export interface RecoveryUiDeps {
  journal: UnsentJournal;
  peerMonitor: PeerTabMonitor;
  getOwnActiveRequestIds: () => Set<string>;
  getQueueSnapshot: () => QueueSnapshot;
  fetchOutcome: (requestId: string) => Promise<OutcomeResponse>;
  fetchHistory: () => Promise<HistoryResponse>;
  reloadQueue: () => Promise<void>;
  openCard: (cardId: string, liveEventId?: string) => boolean;
  openHistory: (bot?: string) => void;
  showBanner: (text: string, tone: "ok" | "info" | "error", autoClearMs?: number, action?: { label: string; run: () => void }) => void;
  dismissBanner?: () => void;
  blocked: () => boolean;
}

export interface RecoveryUiController {
  reconcile(opts?: { announceBanner?: boolean; queueOverride?: QueueSnapshot }): Promise<void>;
  syncFromStorage(): void;
  refreshLocale(): void;
  openDialog(): void;
  closeDialog(): void;
  isOpen(): boolean;
  hasItems(): boolean;
  getItems(): readonly ReconciledItem[];
}

function statusKey(status: ReconciledStatus): string {
  return `recovery.status.${status}`;
}

function kindLabel(kind: UnsentRecord["kind"]): string {
  return t(`recovery.kind.${kind}`);
}

/** Runs an async check while observing 300ms delay / 500ms minimum hold on the button's busy state. */
async function withCalmBusy(btn: HTMLButtonElement, idleLabel: string, run: () => Promise<void>): Promise<void> {
  const originalWidth = btn.getBoundingClientRect?.().width ?? 0;
  if (originalWidth > 0) btn.style.minWidth = `${Math.ceil(originalWidth)}px`;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  let shownAt = 0;
  const showTimer = window.setTimeout(() => {
    shownAt = Date.now();
    btn.classList.add("is-checking");
    btn.textContent = t("recovery.checking");
  }, LOAD_SHOW_DELAY_MS);
  try {
    await run();
  } finally {
    window.clearTimeout(showTimer);
    if (shownAt > 0) {
      const elapsed = Date.now() - shownAt;
      if (elapsed < LOAD_MIN_HOLD_MS) {
        await new Promise((r) => window.setTimeout(r, LOAD_MIN_HOLD_MS - elapsed));
      }
    }
    btn.classList.remove("is-checking");
    btn.textContent = idleLabel;
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.style.minWidth = "";
  }
}

export function initRecoveryUi(deps: RecoveryUiDeps): RecoveryUiController {
  const pill = $("headerRecoveryPill") as HTMLButtonElement;
  const dialog = $("recoveryDialog") as HTMLDialogElement;
  const titleEl = $("recoveryTitle");
  const closeBtn = $("recoveryClose") as HTMLButtonElement;
  const itemsEl = $("recoveryItems");
  const footEl = $("recoveryFoot");
  const recheckAllBtn = $("recoveryRecheckAll") as HTMLButtonElement;
  const dismissAllBtn = $("recoveryDismissAll") as HTMLButtonElement;

  let items: ReconciledItem[] = [];
  let bannerAnnounced = false;
  let lastBannerText = "";
  let reconcileSeq = 0;

  const isOpen = (): boolean => dialog.open;
  const hasItems = (): boolean => items.length > 0;

  function renderTitle(): void {
    titleEl.textContent = items.length > 0 ? t("recovery.titleCount", { n: items.length }) : t("recovery.title");
  }

  function syncScrollEdge(): void {
    if (!dialog.open) {
      itemsEl.removeAttribute("data-scroll-overflow");
      return;
    }
    const maxScroll = itemsEl.scrollHeight - itemsEl.clientHeight;
    if (maxScroll <= 2) {
      itemsEl.dataset.scrollOverflow = "none";
      return;
    }
    const atTop = itemsEl.scrollTop <= 2;
    const atBottom = itemsEl.scrollTop >= maxScroll - 2;
    itemsEl.dataset.scrollOverflow = atTop ? "bottom" : atBottom ? "top" : "both";
  }

  function renderPill(): void {
    const n = items.length;
    pill.hidden = n === 0;
    if (n > 0) {
      const chip = document.createElement("span");
      chip.className = "recovery-pill-chip";
      const label = document.createElement("span");
      label.className = "recovery-pill-label";
      label.textContent = t("recovery.pill", { n });
      chip.append(label);
      pill.replaceChildren(chip);
      pill.setAttribute("aria-label", t("recovery.pillAria", { n }));
    } else {
      pill.replaceChildren();
      pill.removeAttribute("aria-label");
    }
  }

  function makeBtn(label: string, cls: string, testid: string, onClick: (btn: HTMLButtonElement) => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `rec-btn ${cls}`.trim();
    b.dataset.testid = testid;
    b.textContent = label;
    b.addEventListener("click", () => onClick(b));
    return b;
  }

  function dismissOne(requestId: string): void {
    deps.journal.remove(requestId);
    items = items.filter((i) => i.record.requestId !== requestId);
    renderPill();
    renderDialog();
    if (items.length === 0 && dialog.open) dialog.close();
  }

  function dismissAll(): void {
    for (const item of items) deps.journal.remove(item.record.requestId);
    items = [];
    renderPill();
    renderDialog();
    if (dialog.open) dialog.close();
  }

  async function recheckInflight(item: ReconciledItem, btn: HTMLButtonElement): Promise<void> {
    await withCalmBusy(btn, t("recovery.act.checkAgain"), async () => {
      const res = await recheckInflightOutcome(item.record, deps.fetchOutcome);
      if (res.kind === "auth_blocked") {
        items = [];
        renderPill();
        renderDialog();
        if (dialog.open) dialog.close();
        return;
      }
      const stillInJournal = deps.journal.list().some((r) => r.requestId === item.record.requestId);
      if (!stillInJournal) {
        items = items.filter((i) => i.record.requestId !== item.record.requestId);
        renderPill();
        renderDialog();
        if (items.length === 0 && dialog.open) dialog.close();
        return;
      }
      if (res.kind === "sent") {
        deps.journal.remove(item.record.requestId);
        items = items.filter((i) => i.record.requestId !== item.record.requestId);
        renderPill();
        renderDialog();
        if (items.length === 0 && dialog.open) dialog.close();
        deps.showBanner(
          t("recovery.alreadySent", { bot: resolveAgentDisplayName(item.record.bot), n: item.record.itemNumber }),
          "ok",
          4500,
        );
        return;
      }
      items = items.map((x) =>
        x.record.requestId === item.record.requestId
          ? { ...x, status: res.status, canOpenCard: false }
          : x,
      );
      renderPill();
      renderDialog();
    });
  }

  async function recheckAll(btn: HTMLButtonElement, idleLabel: string): Promise<void> {
    await withCalmBusy(btn, idleLabel, async () => {
      await deps.reloadQueue().catch(() => {});
      await reconcile({ announceBanner: false });
    });
  }

  function renderDialog(): void {
    renderTitle();
    if (!dialog.open) return;
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const { record, status } = item;
      const row = document.createElement("article");
      row.className = "rec-row";
      row.dataset.testid = "recovery-row";
      row.dataset.requestId = record.requestId;
      row.dataset.status = status;

      const top = document.createElement("div");
      top.className = "rec-head";
      const av = avatarImg(record.bot, "nav-av");
      const meta = document.createElement("div");
      meta.className = "rec-meta";

      const whoLine = document.createElement("div");
      whoLine.className = "rec-who";
      const botSpan = document.createElement("span");
      botSpan.className = "rec-bot";
      botSpan.textContent = resolveAgentDisplayName(record.bot);
      const numSpan = document.createElement("span");
      numSpan.className = "rec-num";
      numSpan.textContent = `#${record.itemNumber}`;
      const kindSpan = document.createElement("span");
      kindSpan.className = "rec-kind";
      kindSpan.textContent = record.summaryLabel || kindLabel(record.kind);
      whoLine.append(botSpan, numSpan, kindSpan);

      const titleEl = document.createElement("div");
      titleEl.className = "rec-title";
      titleEl.textContent = record.title || `${record.bot} #${record.itemNumber}`;

      meta.append(whoLine, titleEl);
      top.append(av, meta);

      const statusEl = document.createElement("p");
      statusEl.className = "rec-status";
      statusEl.dataset.testid = "recovery-row-status";
      statusEl.textContent = t(statusKey(status));

      row.append(top, statusEl);

      if (record.hadFreeText) {
        const freeTextNote = document.createElement("p");
        freeTextNote.className = "rec-note";
        freeTextNote.dataset.testid = "recovery-free-text-note";
        freeTextNote.textContent = t("recovery.freeTextLost");
        row.append(freeTextNote);
      }

      const actions = document.createElement("div");
      actions.className = "rec-actions";

      if (status === "likely_unsent") {
        if (item.canOpenCard) {
          actions.append(
            makeBtn(t("recovery.act.openCard"), "is-primary", "recovery-open-card", () => {
              dialog.close();
              const ok = deps.openCard(record.cardId, item.liveEventId);
              if (!ok) {
                deps.showBanner(t("recovery.cardGone"), "info", 4000);
                void reconcile({ announceBanner: false });
              }
            }),
          );
        }
        actions.append(makeBtn(t("recovery.act.dismiss"), "is-quiet", "recovery-dismiss", () => dismissOne(record.requestId)));
      } else if (status === "inflight") {
        actions.append(
          makeBtn(t("recovery.act.checkAgain"), "is-primary", "recovery-check-inflight", (btn) => {
            void recheckInflight(item, btn);
          }),
          makeBtn(t("recovery.act.dismiss"), "is-quiet", "recovery-dismiss", () => dismissOne(record.requestId)),
        );
      } else if (status === "unknown_delivery") {
        actions.append(
          makeBtn(t("recovery.act.viewHistory"), "is-secondary", "recovery-view-history", () => {
            dialog.close();
            deps.openHistory(record.bot);
          }),
          makeBtn(t("recovery.act.dismissConfirmed"), "is-quiet", "recovery-dismiss", () => dismissOne(record.requestId)),
        );
      } else if (status === "question_changed") {
        if (item.canOpenCard) {
          actions.append(
            makeBtn(t("recovery.act.openNewQuestion"), "is-primary", "recovery-open-card", () => {
              dialog.close();
              const ok = deps.openCard(record.cardId, item.liveEventId);
              if (!ok) {
                deps.showBanner(t("recovery.cardGone"), "info", 4000);
                void reconcile({ announceBanner: false });
              }
            }),
          );
        }
        actions.append(makeBtn(t("recovery.act.dismiss"), "is-quiet", "recovery-dismiss", () => dismissOne(record.requestId)));
      } else if (status === "unreachable") {
        actions.append(
          makeBtn(t("recovery.act.retryCheck"), "is-primary", "recovery-retry", (btn) => {
            void recheckAll(btn, t("recovery.act.retryCheck"));
          }),
          makeBtn(t("recovery.act.dismiss"), "is-quiet", "recovery-dismiss", () => dismissOne(record.requestId)),
        );
      } else {
        // expired_rejected | expired_unconfirmed | already_resolved | not_in_queue
        actions.append(
          makeBtn(t("recovery.act.viewHistory"), "is-secondary", "recovery-view-history", () => {
            dialog.close();
            deps.openHistory(record.bot);
          }),
          makeBtn(t("recovery.act.dismiss"), "is-quiet", "recovery-dismiss", () => dismissOne(record.requestId)),
        );
      }

      row.append(actions);
      frag.append(row);
    }
    itemsEl.replaceChildren(frag);

    const showRecheckAll = items.some((i) => i.status === "unreachable" || i.status === "inflight");
    const showDismissAll = items.length >= 2;
    recheckAllBtn.hidden = !showRecheckAll;
    dismissAllBtn.hidden = !showDismissAll;
    footEl.hidden = !showRecheckAll && !showDismissAll;
    syncScrollEdge();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => syncScrollEdge());
    }
  }

  function openDialog(): void {
    if (dialog.open || deps.blocked() || items.length === 0) return;
    if (lastBannerText) {
      const msgEl = document.getElementById("arenaMsg");
      const currentText = msgEl?.querySelector(".msg-text")?.textContent?.trim() ?? "";
      if (msgEl && !msgEl.hidden && currentText === lastBannerText) {
        deps.dismissBanner?.();
      }
      lastBannerText = "";
    }
    dialog.showModal();
    markBackdropOpened(dialog);
    renderDialog();
  }

  function closeDialog(): void {
    if (dialog.open) dialog.close();
  }

  function syncFromStorage(): void {
    const liveIds = new Set(deps.journal.list().map((r) => r.requestId));
    const next = items.filter((i) => liveIds.has(i.record.requestId));
    if (next.length === items.length) return;
    items = next;
    renderPill();
    renderDialog();
    if (items.length === 0 && dialog.open) dialog.close();
  }

  async function reconcile(opts: { announceBanner?: boolean; queueOverride?: QueueSnapshot } = {}): Promise<void> {
    const seq = ++reconcileSeq;
    const records = deps.journal.list();
    if (records.length === 0) {
      if (items.length > 0) {
        items = [];
        renderPill();
        renderDialog();
        if (dialog.open) dialog.close();
      }
      return;
    }
    const ownActive = deps.getOwnActiveRequestIds();
    const hasOtherTabRecords = records.some((r) => r.tabId !== deps.journal.tabId);
    const peer = hasOtherTabRecords
      ? await deps.peerMonitor.probeActiveTabs()
      : { supported: true, aliveTabs: new Set<string>(), activeRequestIds: new Set<string>() };
    const queue = opts.queueOverride ?? deps.getQueueSnapshot();
    const result = await reconcileUnsentRecords({
      records,
      ownTabId: deps.journal.tabId,
      ownActiveRequestIds: ownActive,
      peer,
      queue,
      fetchOutcome: deps.fetchOutcome,
      fetchHistory: deps.fetchHistory,
    });

    if (result.skippedDemo) return;

    // Only server-confirmed `sent` entries are safely removed after reconciliation settles.
    const preLiveIds = new Set(deps.journal.list().map((r) => r.requestId));
    const sentInflight: UnsentRecord[] = [];
    for (const rec of result.confirmedSent) {
      deps.journal.remove(rec.requestId);
      if (preLiveIds.has(rec.requestId) && (rec.phase === "sending" || rec.phase === "verifying")) {
        sentInflight.push(rec);
      }
    }

    if (seq !== reconcileSeq) return;

    if (result.authBlocked) {
      items = [];
      renderPill();
      renderDialog();
      if (dialog.open) dialog.close();
      return;
    }

    // Re-read storage immediately before updating UI so rows dismissed or confirmed during
    // reconciliation can never resurface.
    const liveIds = new Set(deps.journal.list().map((r) => r.requestId));
    items = result.items.filter((i) => liveIds.has(i.record.requestId));
    renderPill();
    renderDialog();
    if (items.length === 0 && dialog.open) dialog.close();

    if (opts.announceBanner && !bannerAnnounced) {
      if (items.length > 0) {
        bannerAnnounced = true;
        const msg = items.length === 1 ? t("recovery.bannerOne") : t("recovery.banner", { n: items.length });
        lastBannerText = msg;
        deps.showBanner(msg, "ok", 0, {
          label: t("recovery.review"),
          run: () => openDialog(),
        });
      } else if (sentInflight.length > 0) {
        bannerAnnounced = true;
        const first = sentInflight[0]!;
        const msg =
          sentInflight.length === 1
            ? t("recovery.alreadySent", { bot: resolveAgentDisplayName(first.bot), n: first.itemNumber })
            : t("recovery.alreadySentMany", { n: sentInflight.length });
        deps.showBanner(msg, "ok", 5000);
      }
    }
  }

  pill.addEventListener("click", () => openDialog());
  closeBtn.addEventListener("click", () => closeDialog());
  itemsEl.addEventListener("scroll", () => syncScrollEdge(), { passive: true });
  bindBackdropDismiss(dialog, () => closeDialog());
  recheckAllBtn.addEventListener("click", () => void recheckAll(recheckAllBtn, t("recovery.recheckAll")));
  dismissAllBtn.addEventListener("click", () => dismissAll());
  window.addEventListener("storage", (e) => {
    if (e.key === UNSENT_STORAGE_KEY || e.key === null) syncFromStorage();
  });

  return {
    reconcile,
    syncFromStorage,
    refreshLocale: () => {
      renderPill();
      renderDialog();
    },
    openDialog,
    closeDialog,
    isOpen,
    hasItems,
    getItems: () => items,
  };
}
