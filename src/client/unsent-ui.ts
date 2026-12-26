// Header pill, non-blocking first-visit banner, and recovery dialog for unconfirmed answers.
// Strictly DOM textContent only (zero innerHTML), valid actions only per status, and 300ms/500ms
// loading discipline to avoid spinner flicker.

import { showDialog } from "./overlay-stack";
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
const MAX_ROW_SEQ_ENTRIES = 200;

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
async function withCalmBusy(
  btn: HTMLButtonElement,
  idleLabel: string | (() => string),
  run: () => Promise<void>,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const originalWidth = btn.getBoundingClientRect?.().width ?? 0;
  if (originalWidth > 0) btn.style.minWidth = `${Math.ceil(originalWidth)}px`;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  let shownAt = 0;
  const showTimer = window.setTimeout(() => {
    if (!isCurrent()) return;
    shownAt = Date.now();
    btn.classList.add("is-checking");
    btn.textContent = t("recovery.checking");
  }, LOAD_SHOW_DELAY_MS);
  try {
    await run();
  } finally {
    window.clearTimeout(showTimer);
    if (shownAt > 0 && isCurrent()) {
      const elapsed = Date.now() - shownAt;
      if (elapsed < LOAD_MIN_HOLD_MS) {
        await new Promise((r) => window.setTimeout(r, LOAD_MIN_HOLD_MS - elapsed));
      }
    }
    if (isCurrent()) {
      btn.classList.remove("is-checking");
      btn.textContent = typeof idleLabel === "function" ? idleLabel() : idleLabel;
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      btn.style.minWidth = "";
    }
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

  // Unified monotonic generation counter shared across batch reconciliation,
  // single-row inflight rechecks, dismissals, storage syncs, and auth blocks.
  let opSeq = 0;
  let latestBatchSeq = 0;
  let authBlockedSeq = 0;
  const rowSeq = new Map<string, number>();
  const checkingRows = new Map<string, { seq: number; showingLabel: boolean }>();
  let recheckAllSeq = 0;

  function setRowSeq(requestId: string, seq: number): void {
    const prev = rowSeq.get(requestId) ?? 0;
    if (seq < prev) return;
    rowSeq.delete(requestId);
    rowSeq.set(requestId, seq);
    if (rowSeq.size > MAX_ROW_SEQ_ENTRIES) {
      const oldest = rowSeq.keys().next().value;
      if (oldest !== undefined) rowSeq.delete(oldest);
    }
  }

  function findRowCheckBtn(requestId: string): HTMLButtonElement | null {
    const rows = itemsEl.querySelectorAll("[data-testid=recovery-row]");
    for (const row of Array.from(rows) as HTMLElement[]) {
      if (row.dataset.requestId === requestId) {
        return row.querySelector("[data-testid=recovery-check-inflight]") as HTMLButtonElement | null;
      }
    }
    return null;
  }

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

  function dismissRecoveryBannerIfShowing(): void {
    if (!lastBannerText) return;
    const msgEl = document.getElementById("arenaMsg");
    const currentText = msgEl?.querySelector(".msg-text")?.textContent?.trim() ?? "";
    if (msgEl && !msgEl.hidden && currentText === lastBannerText) {
      deps.dismissBanner?.();
    }
    lastBannerText = "";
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
      dismissRecoveryBannerIfShowing();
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
    setRowSeq(requestId, ++opSeq);
    checkingRows.delete(requestId);
    items = items.filter((i) => i.record.requestId !== requestId);
    renderPill();
    renderDialog();
    if (items.length === 0 && dialog.open) dialog.close();
  }

  function dismissAll(): void {
    const seq = ++opSeq;
    latestBatchSeq = seq;
    checkingRows.clear();
    for (const item of items) {
      deps.journal.remove(item.record.requestId);
      setRowSeq(item.record.requestId, seq);
    }
    items = [];
    renderPill();
    renderDialog();
    if (dialog.open) dialog.close();
  }

  async function recheckInflight(item: ReconciledItem, btn: HTMLButtonElement): Promise<void> {
    const requestId = item.record.requestId;
    const s = ++opSeq;
    setRowSeq(requestId, s);
    const checkState = { seq: s, showingLabel: false };
    checkingRows.set(requestId, checkState);

    const originalWidth = btn.getBoundingClientRect?.().width ?? 0;
    if (originalWidth > 0) btn.style.minWidth = `${Math.ceil(originalWidth)}px`;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");

    let shownAt = 0;
    const showTimer = window.setTimeout(() => {
      if (checkingRows.get(requestId)?.seq !== s) return;
      shownAt = Date.now();
      checkState.showingLabel = true;
      const activeBtn = findRowCheckBtn(requestId) ?? btn;
      activeBtn.classList.add("is-checking");
      activeBtn.textContent = t("recovery.checking");
    }, LOAD_SHOW_DELAY_MS);

    try {
      const res = await recheckInflightOutcome(item.record, deps.fetchOutcome);

      window.clearTimeout(showTimer);
      if (shownAt > 0 && checkingRows.get(requestId)?.seq === s) {
        const elapsed = Date.now() - shownAt;
        if (elapsed < LOAD_MIN_HOLD_MS) {
          await new Promise((r) => window.setTimeout(r, LOAD_MIN_HOLD_MS - elapsed));
        }
      }

      if (res.kind === "auth_blocked") {
        const a = ++opSeq;
        authBlockedSeq = a;
        latestBatchSeq = a;
        checkingRows.clear();
        items = [];
        renderPill();
        renderDialog();
        if (dialog.open) dialog.close();
        return;
      }

      if (res.kind === "sent") {
        const wasInJournal = deps.journal.list().some((r) => r.requestId === requestId);
        deps.journal.remove(requestId);
        setRowSeq(requestId, ++opSeq);
        if (checkingRows.get(requestId)?.seq === s) checkingRows.delete(requestId);
        const hadInItems = items.some((i) => i.record.requestId === requestId);
        if (hadInItems) {
          items = items.filter((i) => i.record.requestId !== requestId);
          renderPill();
          renderDialog();
          if (items.length === 0 && dialog.open) dialog.close();
        }
        if (wasInJournal && s > authBlockedSeq) {
          deps.showBanner(
            t("recovery.alreadySent", { bot: resolveAgentDisplayName(item.record.bot), n: item.record.itemNumber }),
            "ok",
            4500,
          );
        }
        return;
      }

      const liveIds = new Set(deps.journal.list().map((r) => r.requestId));
      if (
        s < latestBatchSeq ||
        s < (rowSeq.get(requestId) ?? 0) ||
        s <= authBlockedSeq ||
        !liveIds.has(requestId)
      ) {
        if (!liveIds.has(requestId) && items.some((i) => i.record.requestId === requestId)) {
          items = items.filter((i) => i.record.requestId !== requestId);
          renderPill();
          renderDialog();
          if (items.length === 0 && dialog.open) dialog.close();
        }
        return;
      }

      if (checkingRows.get(requestId)?.seq === s) checkingRows.delete(requestId);
      items = items.map((x) =>
        x.record.requestId === requestId
          ? { ...x, status: res.status, canOpenCard: false }
          : x,
      );
      renderPill();
      renderDialog();
    } finally {
      window.clearTimeout(showTimer);
      if (checkingRows.get(requestId)?.seq === s) {
        checkingRows.delete(requestId);
        const activeBtn = findRowCheckBtn(requestId) ?? btn;
        activeBtn.classList.remove("is-checking");
        activeBtn.textContent = t("recovery.act.checkAgain");
        activeBtn.disabled = false;
        activeBtn.removeAttribute("aria-busy");
        activeBtn.style.minWidth = "";
      }
    }
  }

  async function recheckAll(btn: HTMLButtonElement, idleLabel: string | (() => string)): Promise<void> {
    const isFooterBtn = btn === recheckAllBtn;
    const mySeq = isFooterBtn ? ++recheckAllSeq : 0;
    await withCalmBusy(
      btn,
      idleLabel,
      async () => {
        await deps.reloadQueue().catch(() => {});
        await reconcile({ announceBanner: false });
      },
      () => !isFooterBtn || recheckAllSeq === mySeq,
    );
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
        const activeCheck = checkingRows.get(record.requestId);
        const checkBtn = makeBtn(
          activeCheck?.showingLabel ? t("recovery.checking") : t("recovery.act.checkAgain"),
          activeCheck?.showingLabel ? "is-primary is-checking" : "is-primary",
          "recovery-check-inflight",
          (btn) => {
            void recheckInflight(item, btn);
          },
        );
        if (activeCheck) {
          checkBtn.disabled = true;
          checkBtn.setAttribute("aria-busy", "true");
        }
        actions.append(
          checkBtn,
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
    if (recheckAllBtn.getAttribute("aria-busy") !== "true") {
      recheckAllBtn.textContent = t("recovery.recheckAll");
    }
    dismissAllBtn.textContent = t("recovery.dismissAll");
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
    dismissRecoveryBannerIfShowing();
    showDialog(dialog);
    markBackdropOpened(dialog);
    renderDialog();
  }

  function closeDialog(): void {
    if (dialog.open) dialog.close();
  }

  function syncFromStorage(): void {
    const liveIds = new Set(deps.journal.list().map((r) => r.requestId));
    const removed = items.filter((i) => !liveIds.has(i.record.requestId));
    if (removed.length === 0) return;
    const seq = ++opSeq;
    for (const item of removed) {
      setRowSeq(item.record.requestId, seq);
      checkingRows.delete(item.record.requestId);
    }
    items = items.filter((i) => liveIds.has(i.record.requestId));
    renderPill();
    renderDialog();
    if (items.length === 0 && dialog.open) dialog.close();
  }

  async function reconcile(opts: { announceBanner?: boolean; queueOverride?: QueueSnapshot } = {}): Promise<void> {
    const seq = ++opSeq;
    latestBatchSeq = seq;
    const records = deps.journal.list();
    if (records.length === 0) {
      if (items.length > 0) {
        checkingRows.clear();
        items = [];
        renderPill();
        renderDialog();
        if (dialog.open) dialog.close();
      } else {
        dismissRecoveryBannerIfShowing();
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
      setRowSeq(rec.requestId, ++opSeq);
      if (preLiveIds.has(rec.requestId) && (rec.phase === "sending" || rec.phase === "verifying")) {
        sentInflight.push(rec);
      }
    }

    if (seq < latestBatchSeq || seq <= authBlockedSeq) {
      if (result.confirmedSent.length > 0) syncFromStorage();
      return;
    }

    if (result.authBlocked) {
      const a = ++opSeq;
      authBlockedSeq = a;
      latestBatchSeq = a;
      checkingRows.clear();
      items = [];
      renderPill();
      renderDialog();
      if (dialog.open) dialog.close();
      return;
    }

    // Re-read storage immediately before updating UI so rows dismissed or confirmed during
    // reconciliation can never resurface, and preserve rows superseded by a newer per-row op.
    const liveIds = new Set(deps.journal.list().map((r) => r.requestId));
    const prevById = new Map(items.map((x) => [x.record.requestId, x]));
    const merged: ReconciledItem[] = [];
    for (const nextItem of result.items) {
      const id = nextItem.record.requestId;
      if (!liveIds.has(id)) continue;
      if ((rowSeq.get(id) ?? 0) > seq) {
        const existing = prevById.get(id);
        if (existing) merged.push(existing);
        continue;
      }
      merged.push(nextItem);
    }
    for (const [id, state] of checkingRows) {
      if (!liveIds.has(id) || state.seq < seq) checkingRows.delete(id);
    }
    items = merged;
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
  recheckAllBtn.addEventListener("click", () => void recheckAll(recheckAllBtn, () => t("recovery.recheckAll")));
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
