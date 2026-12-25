// Unit tests for recovery UI state synchronization, stale-reconciliation guards,
// single-row inflight rechecks, pill structure, and dialog heading counts.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Card, OutcomeResponse } from "../../src/shared/types";
import { ApiError } from "../../src/client/api";
import { installMiniDom, MiniElement, MiniEvent, type InstalledDom } from "./helpers/mini-dom";

let dom: InstalledDom;
let i18n: typeof import("../../src/client/i18n");
let journalMod: typeof import("../../src/client/unsent-journal");
let uiMod: typeof import("../../src/client/unsent-ui");

interface DialogEl extends MiniElement {
  open: boolean;
  showModal(): void;
  close(): void;
}

function makeCard(n = 10): Card {
  return {
    id: `orca:HarborBot:${n}`,
    source: "live",
    botName: "HarborBot",
    itemNumber: n,
    title: `Deploy release ${n}`,
    gist: "Deploy?",
    body: "Deploy?",
    doneMeans: "",
    mode: "fixed",
    question: "Deploy?",
    choices: { right: null, left: null, up: null, down: null },
    media: [],
    links: [],
    eventId: `evt-${n}`,
    status: "needs_you",
    kind: "confirm",
    layers: { plain: true, decide: "Deploy?", terms: [], original: "Deploy?" },
    questions: [],
    risk: { irreversible: false, suspected: false },
  };
}

function mountRecoveryDom() {
  const doc = dom.document as unknown as {
    body: MiniElement;
    createElement: (tag: string) => MiniElement;
    createDocumentFragment?: () => MiniElement;
  };
  doc.createDocumentFragment = () => doc.createElement("div");

  const root = doc.createElement("div");
  const pill = doc.createElement("button");
  pill.id = "headerRecoveryPill";
  pill.hidden = true;

  const dialog = doc.createElement("dialog") as DialogEl;
  dialog.id = "recoveryDialog";
  dialog.open = false;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };

  const title = doc.createElement("h2");
  title.id = "recoveryTitle";
  const closeBtn = doc.createElement("button");
  closeBtn.id = "recoveryClose";
  const itemsEl = doc.createElement("div");
  itemsEl.id = "recoveryItems";
  const footEl = doc.createElement("footer");
  footEl.id = "recoveryFoot";
  footEl.hidden = true;
  const recheckAllBtn = doc.createElement("button");
  recheckAllBtn.id = "recoveryRecheckAll";
  const dismissAllBtn = doc.createElement("button");
  dismissAllBtn.id = "recoveryDismissAll";

  footEl.append(recheckAllBtn, dismissAllBtn);
  dialog.append(title, closeBtn, itemsEl, footEl);
  root.append(pill, dialog);
  doc.body.replaceChildren(root);

  return { pill, dialog, title, closeBtn, itemsEl, footEl, recheckAllBtn, dismissAllBtn };
}

beforeAll(async () => {
  dom = installMiniDom({ language: "ja-JP" });
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    addEventListener: () => {},
    setTimeout,
    clearTimeout,
  };
  i18n = await import("../../src/client/i18n");
  journalMod = await import("../../src/client/unsent-journal");
  uiMod = await import("../../src/client/unsent-ui");
});

afterAll(() => dom.restore());

afterEach(() => {
  i18n.resetLocaleForTests();
  localStorage.removeItem(journalMod.UNSENT_STORAGE_KEY);
  localStorage.removeItem(i18n.LOCALE_STORAGE_KEY);
});

describe("initRecoveryUi", () => {
  test("dismissing an item while batch reconciliation is in flight prevents stale results from reviving it", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(10);
    seed.recordPending({
      requestId: "req-dismiss-race",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });

    let resolveOutcome!: (v: OutcomeResponse) => void;
    let firstFetch = true;
    const banners: string[] = [];

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
      fetchOutcome: async () => {
        if (firstFetch) {
          firstFetch = false;
          return { ok: true, state: "unknown" };
        }
        return new Promise<OutcomeResponse>((r) => {
          resolveOutcome = r;
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: (text) => banners.push(text),
      blocked: () => false,
    });

    // Initial reconcile populates pill & dialog.
    await ui.reconcile({ announceBanner: true });
    expect(ui.hasItems()).toBe(true);
    expect(els.pill.hidden).toBe(false);

    // Start a second slow reconcile while user opens dialog and dismisses the item.
    const slowReconcile = ui.reconcile({ announceBanner: false });
    await Promise.resolve();
    await Promise.resolve();
    ui.openDialog();
    const dismissBtn = els.itemsEl.querySelector("[data-testid=recovery-dismiss]");
    expect(dismissBtn).not.toBeNull();
    dismissBtn!.dispatchEvent(new MiniEvent("click"));

    expect(journal.list()).toHaveLength(0);
    expect(ui.hasItems()).toBe(false);
    expect(els.pill.hidden).toBe(true);

    // Slow outcome finally resolves: dismissed item must NOT resurface.
    resolveOutcome({ ok: true, state: "unknown" });
    await slowReconcile;

    expect(ui.hasItems()).toBe(false);
    expect(ui.getItems()).toHaveLength(0);
    expect(els.pill.hidden).toBe(true);
    expect(banners.length).toBe(1);
  });

  test("removing an entry via manual confirmation while reconciliation is in flight prevents stale results from reviving it", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(11);
    seed.recordPending({
      requestId: "req-manual-race",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });

    let resolveOutcome!: (v: OutcomeResponse) => void;
    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
      fetchOutcome: () =>
        new Promise<OutcomeResponse>((r) => {
          resolveOutcome = r;
        }),
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    const slowReconcile = ui.reconcile({ announceBanner: true });
    await Promise.resolve();
    await Promise.resolve();

    // User manually re-answers and sends the card while reconcile is in flight.
    journal.removeForTarget(card.id, card.eventId, undefined);
    ui.syncFromStorage();

    resolveOutcome({ ok: true, state: "unknown" });
    await slowReconcile;

    expect(ui.hasItems()).toBe(false);
    expect(els.pill.hidden).toBe(true);
  });

  test("newer reconciliation supersedes an older slower reconciliation", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(12);
    seed.recordPending({
      requestId: "req-seq-test01",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });

    const resolvers: Array<(v: OutcomeResponse) => void> = [];
    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
      fetchOutcome: () =>
        new Promise<OutcomeResponse>((r) => {
          resolvers.push(r);
        }),
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    const first = ui.reconcile({ announceBanner: false });
    await Promise.resolve();
    const second = ui.reconcile({ announceBanner: false });
    await Promise.resolve();

    // Newer reconcile completes first as `likely_unsent` (`unknown`).
    resolvers[1]!({ ok: true, state: "unknown" });
    await second;
    expect(ui.getItems()[0]?.status).toBe("likely_unsent");

    // Older reconcile completes later as `inflight`: must NOT overwrite newer status.
    resolvers[0]!({ ok: true, state: "inflight" });
    await first;
    expect(ui.getItems()[0]?.status).toBe("likely_unsent");
    expect(els.pill.hidden).toBe(false);
  });

  test("inflight rows expose dismiss without resend and single-row recheck ignores dismissed rows", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(13);
    seed.recordPending({
      requestId: "req-inflight01",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-inflight01", "sending");

    let resolveRecheck!: (v: OutcomeResponse) => void;
    let call = 0;
    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
      fetchOutcome: () => {
        call++;
        if (call === 1) return Promise.resolve({ ok: true, state: "inflight" });
        return new Promise<OutcomeResponse>((r) => {
          resolveRecheck = r;
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();

    const checkBtn = els.itemsEl.querySelector("[data-testid=recovery-check-inflight]");
    const dismissBtn = els.itemsEl.querySelector("[data-testid=recovery-dismiss]");
    const openCardBtn = els.itemsEl.querySelector("[data-testid=recovery-open-card]");
    expect(checkBtn).not.toBeNull();
    expect(dismissBtn).not.toBeNull();
    expect(openCardBtn).toBeNull();

    // Start single-row recheck, then dismiss before it resolves.
    checkBtn!.dispatchEvent(new MiniEvent("click"));
    await Promise.resolve();
    dismissBtn!.dispatchEvent(new MiniEvent("click"));
    expect(ui.hasItems()).toBe(false);

    resolveRecheck({ ok: true, state: "inflight" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.hasItems()).toBe(false);
    expect(els.pill.hidden).toBe(true);
  });

  test("header pill renders inner chip and dialog heading displays item count in JA and EN", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const c1 = makeCard(14);
    const c2 = makeCard(15);
    seed.recordPending({
      requestId: "req-cnt-000001",
      card: c1,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.recordPending({
      requestId: "req-cnt-000002",
      card: c2,
      kind: "decide",
      summaryLabel: "Hold",
      createdAt: now - 9_000,
      deadline: now - 1_000,
      hadFreeText: false,
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [c1, c2], errors: [] }),
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    expect(els.pill.querySelector(".recovery-pill-chip")).not.toBeNull();
    expect(els.pill.textContent).toBe("未確認 2");

    ui.openDialog();
    expect(els.title.textContent).toBe("未確認の回答（2件）");

    i18n.setLocale("en", { persist: false });
    ui.refreshLocale();
    expect(els.pill.textContent).toBe("2 unconfirmed");
    expect(els.title.textContent).toBe("Unconfirmed answers (2)");
  });

  test("footer batch recheck button distinguishes its Japanese label from the per-row retry button", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(16);
    seed.recordPending({
      requestId: "req-foot-0001",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: false, cards: [], errors: ["offline"] }),
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();

    const rowRetryBtn = els.itemsEl.querySelector("[data-testid=recovery-retry]");
    expect(rowRetryBtn?.textContent).toBe("もう一度確認");
    expect(els.recheckAllBtn.textContent).toBe("すべて再確認");
    expect(els.recheckAllBtn.hidden).toBe(false);

    i18n.setLocale("en", { persist: false });
    ui.refreshLocale();
    expect(els.itemsEl.querySelector("[data-testid=recovery-retry]")?.textContent).toBe("Try again");
    expect(els.recheckAllBtn.textContent).toBe("Check again");
  });

  test("stale single-row recheck completing after a newer batch reconciliation does not overwrite the batch result", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(21);
    seed.recordPending({
      requestId: "req-row-vs-b1",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-row-vs-b1", "sending");

    let call = 0;
    let resolveSingle!: (v: OutcomeResponse) => void;
    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
      fetchOutcome: () => {
        call++;
        if (call === 1) return Promise.resolve({ ok: true, state: "inflight" });
        if (call === 2) {
          return new Promise<OutcomeResponse>((r) => {
            resolveSingle = r;
          });
        }
        return Promise.resolve({ ok: true, state: "unknown_after_send" });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();
    expect(ui.getItems()[0]?.status).toBe("inflight");

    // Start single-row recheck (delayed).
    const checkBtn = els.itemsEl.querySelector("[data-testid=recovery-check-inflight]")!;
    checkBtn.dispatchEvent(new MiniEvent("click"));
    await Promise.resolve();

    // Newer batch reconciliation starts and finishes with unknown_delivery.
    await ui.reconcile({ announceBanner: false });
    expect(ui.getItems()[0]?.status).toBe("unknown_delivery");

    // Older single-row recheck resolves late with inflight: must NOT overwrite batch result.
    resolveSingle({ ok: true, state: "inflight" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.getItems()[0]?.status).toBe("unknown_delivery");
    expect(els.itemsEl.querySelector("[data-testid=recovery-row]")?.dataset.status).toBe("unknown_delivery");
  });

  test("batch reconciliation preserves a row updated by a newer single-row recheck while updating other rows", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const c1 = makeCard(22);
    const c2 = makeCard(23);
    seed.recordPending({
      requestId: "req-b-vs-row1",
      card: c1,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-b-vs-row1", "sending");
    seed.recordPending({
      requestId: "req-b-vs-row2",
      card: c2,
      kind: "decide",
      summaryLabel: "Hold",
      createdAt: now - 11_000,
      deadline: now - 3_000,
      hadFreeText: false,
    });
    seed.markPhase("req-b-vs-row2", "sending");

    let phase: "init" | "race" = "init";
    let row1RaceCalls = 0;
    let resolveRow2Batch!: (v: OutcomeResponse) => void;
    let row2Entered!: () => void;
    const row2BatchPending = new Promise<void>((r) => {
      row2Entered = r;
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [c1, c2], errors: [] }),
      fetchOutcome: (id) => {
        if (phase === "init") return Promise.resolve({ ok: true, state: "inflight" });
        if (id === "req-b-vs-row1") {
          row1RaceCalls++;
          // First call is from the batch (stale inflight); second call is from single-row recheck.
          return Promise.resolve({ ok: true, state: row1RaceCalls === 1 ? "inflight" : "unknown_after_send" });
        }
        row2Entered();
        return new Promise<OutcomeResponse>((r) => {
          resolveRow2Batch = r;
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();
    expect(ui.getItems().map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-b-vs-row1", "inflight"],
      ["req-b-vs-row2", "inflight"],
    ]);

    // Start batch reconcile; wait until row 1 was fetched and row 2 is awaiting its response.
    phase = "race";
    const batch = ui.reconcile({ announceBanner: false });
    await row2BatchPending;

    // Trigger single-row recheck on row 1 while batch is still in flight.
    const rows = els.itemsEl.querySelectorAll("[data-testid=recovery-row]");
    const row1Btn = rows[0]!.querySelector("[data-testid=recovery-check-inflight]")!;
    row1Btn.dispatchEvent(new MiniEvent("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.getItems().find((i) => i.record.requestId === "req-b-vs-row1")?.status).toBe("unknown_delivery");

    // Batch finally finishes with row 2 updated to already_resolved and stale inflight for row 1.
    resolveRow2Batch({ ok: true, state: "rejected", status: 409, code: "already_resolved" });
    await batch;

    expect(ui.getItems().map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-b-vs-row1", "unknown_delivery"],
      ["req-b-vs-row2", "already_resolved"],
    ]);
  });

  test("batch reconciliation completing before an in-flight newer single-row recheck keeps existing row state until single-row finishes", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const c1 = makeCard(24);
    const c2 = makeCard(25);
    seed.recordPending({
      requestId: "req-b2-row001",
      card: c1,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-b2-row001", "sending");
    seed.recordPending({
      requestId: "req-b2-row002",
      card: c2,
      kind: "decide",
      summaryLabel: "Hold",
      createdAt: now - 11_000,
      deadline: now - 3_000,
      hadFreeText: false,
    });
    seed.markPhase("req-b2-row002", "sending");

    let phase: "init" | "race" = "init";
    let row1RaceCalls = 0;
    let resolveRow1Single!: (v: OutcomeResponse) => void;
    let resolveRow2Batch!: (v: OutcomeResponse) => void;
    let row2Entered!: () => void;
    const row2BatchPending = new Promise<void>((r) => {
      row2Entered = r;
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [c1, c2], errors: [] }),
      fetchOutcome: (id) => {
        if (phase === "init") return Promise.resolve({ ok: true, state: "inflight" });
        if (id === "req-b2-row001") {
          row1RaceCalls++;
          if (row1RaceCalls === 1) {
            // Batch gets a different stale status; must NOT flicker onto row 1 while newer single-row is in flight.
            return Promise.resolve({ ok: true, state: "rejected", status: 409, code: "already_resolved" });
          }
          return new Promise<OutcomeResponse>((r) => {
            resolveRow1Single = r;
          });
        }
        row2Entered();
        return new Promise<OutcomeResponse>((r) => {
          resolveRow2Batch = r;
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();

    phase = "race";
    const batch = ui.reconcile({ announceBanner: false });
    await row2BatchPending;

    // Start single-row recheck on row 1 (stays in flight while batch finishes first).
    const row1Btn = els.itemsEl.querySelectorAll("[data-testid=recovery-row]")[0]!.querySelector("[data-testid=recovery-check-inflight]")!;
    row1Btn.dispatchEvent(new MiniEvent("click"));
    await Promise.resolve();

    // Batch completes first: row 1 keeps its existing inflight display & busy button; row 2 updates.
    resolveRow2Batch({ ok: true, state: "unknown_after_send" });
    await batch;

    expect(ui.getItems().map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-b2-row001", "inflight"],
      ["req-b2-row002", "unknown_delivery"],
    ]);
    const rerenderedRow1Btn = els.itemsEl.querySelectorAll("[data-testid=recovery-row]")[0]!.querySelector("[data-testid=recovery-check-inflight]");
    expect(rerenderedRow1Btn?.disabled).toBe(true);

    // Newer single-row recheck finishes cleanly and updates row 1.
    resolveRow1Single({ ok: true, state: "unknown_after_send" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.getItems().map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-b2-row001", "unknown_delivery"],
      ["req-b2-row002", "unknown_delivery"],
    ]);
  });

  test("single-row auth failure clears recovery state and prevents an in-flight batch reconciliation from restoring rows", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const c1 = makeCard(26);
    const c2 = makeCard(27);
    seed.recordPending({
      requestId: "req-auth-row1",
      card: c1,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-auth-row1", "sending");
    seed.recordPending({
      requestId: "req-auth-row2",
      card: c2,
      kind: "decide",
      summaryLabel: "Hold",
      createdAt: now - 11_000,
      deadline: now - 3_000,
      hadFreeText: false,
    });
    seed.markPhase("req-auth-row2", "sending");

    let phase: "init" | "race" = "init";
    let row1RaceCalls = 0;
    let resolveRow2Batch!: (v: OutcomeResponse) => void;
    let row2Entered!: () => void;
    const row2BatchPending = new Promise<void>((r) => {
      row2Entered = r;
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [c1, c2], errors: [] }),
      fetchOutcome: (id) => {
        if (phase === "init") return Promise.resolve({ ok: true, state: "inflight" });
        if (id === "req-auth-row1") {
          row1RaceCalls++;
          if (row1RaceCalls === 1) return Promise.resolve({ ok: true, state: "inflight" });
          return Promise.reject(new ApiError("Unauthorized", 401));
        }
        row2Entered();
        return new Promise<OutcomeResponse>((r) => {
          resolveRow2Batch = r;
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();
    expect(ui.hasItems()).toBe(true);

    phase = "race";
    const batch = ui.reconcile({ announceBanner: false });
    await row2BatchPending;

    // Single-row recheck receives 401 auth failure and clears pill/dialog.
    const row1Btn = els.itemsEl.querySelectorAll("[data-testid=recovery-row]")[0]!.querySelector("[data-testid=recovery-check-inflight]")!;
    row1Btn.dispatchEvent(new MiniEvent("click"));
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.hasItems()).toBe(false);
    expect(ui.isOpen()).toBe(false);
    expect(els.pill.hidden).toBe(true);

    // Earlier batch completes afterwards without 401 on row 2: cleared rows must NOT revive.
    resolveRow2Batch({ ok: true, state: "inflight" });
    await batch;
    expect(ui.hasItems()).toBe(false);
    expect(ui.getItems()).toHaveLength(0);
    expect(els.pill.hidden).toBe(true);
    expect(ui.isOpen()).toBe(false);
  });

  test("newer single-row recheck supersedes an older slower recheck on the same row without breaking active busy state", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const c1 = makeCard(28);
    const c2 = makeCard(29);
    seed.recordPending({
      requestId: "req-same-row1",
      card: c1,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-same-row1", "sending");
    seed.recordPending({
      requestId: "req-same-row2",
      card: c2,
      kind: "decide",
      summaryLabel: "Hold",
      createdAt: now - 11_000,
      deadline: now - 3_000,
      hadFreeText: false,
    });
    seed.markPhase("req-same-row2", "sending");

    let phase: "init" | "race" = "init";
    const row1Resolvers: Array<(v: OutcomeResponse) => void> = [];
    const row2Resolvers: Array<(v: OutcomeResponse) => void> = [];

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [c1, c2], errors: [] }),
      fetchOutcome: (id) => {
        if (phase === "init") return Promise.resolve({ ok: true, state: "inflight" });
        return new Promise<OutcomeResponse>((r) => {
          if (id === "req-same-row1") row1Resolvers.push(r);
          else row2Resolvers.push(r);
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();
    phase = "race";

    // Row 1: older recheck completes AFTER newer recheck -> newer unknown_delivery must win.
    const row1Btn = els.itemsEl.querySelectorAll("[data-testid=recovery-row]")[0]!.querySelector("[data-testid=recovery-check-inflight]")!;
    row1Btn.dispatchEvent(new MiniEvent("click"));
    row1Btn.dispatchEvent(new MiniEvent("click"));
    await Promise.resolve();
    expect(row1Resolvers).toHaveLength(2);

    row1Resolvers[1]!({ ok: true, state: "unknown_after_send" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.getItems().find((i) => i.record.requestId === "req-same-row1")?.status).toBe("unknown_delivery");

    row1Resolvers[0]!({ ok: true, state: "inflight" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.getItems().find((i) => i.record.requestId === "req-same-row1")?.status).toBe("unknown_delivery");

    // Row 2: older recheck completes BEFORE newer recheck -> busy state stays locked until newer settles.
    const row2Btn = els.itemsEl.querySelectorAll("[data-testid=recovery-row]")[1]!.querySelector("[data-testid=recovery-check-inflight]")!;
    row2Btn.dispatchEvent(new MiniEvent("click"));
    row2Btn.dispatchEvent(new MiniEvent("click"));
    await Promise.resolve();
    expect(row2Resolvers).toHaveLength(2);

    row2Resolvers[0]!({ ok: true, state: "unknown_after_send" });
    await new Promise((r) => setTimeout(r, 20));
    expect(ui.getItems().find((i) => i.record.requestId === "req-same-row2")?.status).toBe("inflight");
    expect(row2Btn.disabled).toBe(true);

    row2Resolvers[1]!({ ok: true, state: "inflight" });
    await new Promise((r) => setTimeout(r, 20));
    const latestRow2Btn = els.itemsEl.querySelectorAll("[data-testid=recovery-row]")[1]!.querySelector("[data-testid=recovery-check-inflight]")!;
    expect(latestRow2Btn.disabled).toBe(false);
  });

  test("dismisses residual recovery banner when unconfirmed items reach zero without closing unrelated banners", async () => {
    const els = mountRecoveryDom();
    const doc = dom.document as unknown as {
      body: MiniElement;
      createElement: (tag: string) => MiniElement;
    };
    const arenaMsg = doc.createElement("div");
    arenaMsg.id = "arenaMsg";
    arenaMsg.hidden = true;
    const msgText = doc.createElement("span");
    msgText.className = "msg-text";
    arenaMsg.append(msgText);
    doc.body.append(arenaMsg);

    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(30);
    seed.recordPending({
      requestId: "req-banner-001",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-banner-001", "sending");

    let outcomeState: "inflight" | "sent" = "inflight";
    let dismissCount = 0;

    const makeUi = () =>
      uiMod.initRecoveryUi({
        journal,
        peerMonitor: {
          probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
          close: () => {},
        },
        getOwnActiveRequestIds: () => new Set(),
        getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
        fetchOutcome: async () => ({ ok: true, state: outcomeState }),
        fetchHistory: async () => ({ ok: true, items: [] }),
        reloadQueue: async () => {},
        openCard: () => true,
        openHistory: () => {},
        showBanner: (text) => {
          msgText.textContent = text;
          arenaMsg.hidden = false;
        },
        dismissBanner: () => {
          dismissCount++;
          msgText.textContent = "";
          arenaMsg.hidden = true;
        },
        blocked: () => false,
      });

    // Case 1: recovery banner is visible and item confirms as sent -> banner closes automatically.
    const ui1 = makeUi();
    await ui1.reconcile({ announceBanner: true });
    expect(ui1.hasItems()).toBe(true);
    expect(arenaMsg.hidden).toBe(false);
    expect(msgText.textContent).toBe(i18n.t("recovery.bannerOne"));

    outcomeState = "sent";
    await ui1.reconcile({ announceBanner: false });
    expect(ui1.hasItems()).toBe(false);
    expect(els.pill.hidden).toBe(true);
    expect(dismissCount).toBe(1);
    expect(arenaMsg.hidden).toBe(true);

    // Case 2: another notification replaces the banner -> confirming the last item must NOT dismiss it.
    seed.recordPending({
      requestId: "req-banner-002",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-banner-002", "sending");
    outcomeState = "inflight";
    dismissCount = 0;

    const ui2 = makeUi();
    await ui2.reconcile({ announceBanner: true });
    expect(arenaMsg.hidden).toBe(false);
    expect(msgText.textContent).toBe(i18n.t("recovery.bannerOne"));

    // Unrelated notice overwrites the arena banner.
    msgText.textContent = "別の通知メッセージ";
    arenaMsg.hidden = false;

    outcomeState = "sent";
    await ui2.reconcile({ announceBanner: false });
    expect(ui2.hasItems()).toBe(false);
    expect(dismissCount).toBe(0);
    expect(arenaMsg.hidden).toBe(false);
    expect(msgText.textContent).toBe("別の通知メッセージ");
  });

  test("overtaken batch reconciliation receiving sent immediately syncs UI from storage without overwriting newer statuses", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const c1 = makeCard(31);
    const c2 = makeCard(32);
    seed.recordPending({
      requestId: "req-overtake-1",
      card: c1,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.recordPending({
      requestId: "req-overtake-2",
      card: c2,
      kind: "decide",
      summaryLabel: "Hold",
      createdAt: now - 11_000,
      deadline: now - 3_000,
      hadFreeText: false,
    });

    let c1Calls = 0;
    let c2Calls = 0;
    let resolveBatch1C1!: (v: OutcomeResponse) => void;
    let batch1Entered!: () => void;
    const batch1Pending = new Promise<void>((r) => {
      batch1Entered = r;
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [c1, c2], errors: [] }),
      fetchOutcome: (id) => {
        if (id === "req-overtake-1") {
          c1Calls++;
          if (c1Calls === 1) {
            batch1Entered();
            return new Promise<OutcomeResponse>((r) => {
              resolveBatch1C1 = r;
            });
          }
          return Promise.resolve({ ok: true, state: "unknown" });
        }
        c2Calls++;
        // Batch 2 reaches c2 first (unknown -> likely_unsent); overtaken Batch 1 reaches c2 second (stale inflight).
        return Promise.resolve({ ok: true, state: c2Calls === 1 ? "unknown" : "inflight" });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    const batch1 = ui.reconcile({ announceBanner: false });
    await batch1Pending;

    // Newer batch 2 completes first with 2 items (both likely_unsent).
    await ui.reconcile({ announceBanner: false });
    ui.openDialog();
    expect(ui.getItems().map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-overtake-1", "likely_unsent"],
      ["req-overtake-2", "likely_unsent"],
    ]);
    expect(els.pill.textContent).toBe("未確認 2");
    expect(els.itemsEl.querySelectorAll("[data-testid=recovery-row]")).toHaveLength(2);

    // Overtaken batch 1 now resolves with `sent` for item 1 -> must remove item 1 immediately
    // from UI while preserving batch 2's status for item 2.
    resolveBatch1C1({ ok: true, state: "sent" });
    await batch1;

    expect(journal.list().map((r) => r.requestId)).toEqual(["req-overtake-2"]);
    expect(ui.getItems().map((i) => [i.record.requestId, i.status])).toEqual([["req-overtake-2", "likely_unsent"]]);
    expect(els.pill.textContent).toBe("未確認 1");
    expect(els.itemsEl.querySelectorAll("[data-testid=recovery-row]")).toHaveLength(1);
  });

  test("single-row recheck finally restores its button when finishing while a newer batch reconciliation is stalled", async () => {
    const els = mountRecoveryDom();
    const now = 1_700_000_100_000;
    const journal = new journalMod.UnsentJournal({ tabId: "tab-new", now: () => now });
    const seed = new journalMod.UnsentJournal({ tabId: "tab-crashed", now: () => now });
    const card = makeCard(33);
    seed.recordPending({
      requestId: "req-finally-01",
      card,
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now - 10_000,
      deadline: now - 2_000,
      hadFreeText: false,
    });
    seed.markPhase("req-finally-01", "sending");

    let call = 0;
    let resolveSingle!: (v: OutcomeResponse) => void;
    let resolveStalledBatch!: (v: OutcomeResponse) => void;
    let batchEntered!: () => void;
    const batchPending = new Promise<void>((r) => {
      batchEntered = r;
    });

    const ui = uiMod.initRecoveryUi({
      journal,
      peerMonitor: {
        probeActiveTabs: async () => ({ supported: true, aliveTabs: new Set(), activeRequestIds: new Set() }),
        close: () => {},
      },
      getOwnActiveRequestIds: () => new Set(),
      getQueueSnapshot: () => ({ ok: true, cards: [card], errors: [] }),
      fetchOutcome: () => {
        call++;
        if (call === 1) return Promise.resolve({ ok: true, state: "inflight" });
        if (call === 2) {
          return new Promise<OutcomeResponse>((r) => {
            resolveSingle = r;
          });
        }
        batchEntered();
        return new Promise<OutcomeResponse>((r) => {
          resolveStalledBatch = r;
        });
      },
      fetchHistory: async () => ({ ok: true, items: [] }),
      reloadQueue: async () => {},
      openCard: () => true,
      openHistory: () => {},
      showBanner: () => {},
      blocked: () => false,
    });

    await ui.reconcile({ announceBanner: false });
    ui.openDialog();

    const checkBtn = els.itemsEl.querySelector("[data-testid=recovery-check-inflight]")!;
    checkBtn.dispatchEvent(new MiniEvent("click"));
    await Promise.resolve();
    expect(checkBtn.disabled).toBe(true);
    expect(checkBtn.getAttribute("aria-busy")).toBe("true");

    // Start a newer batch reconciliation and keep it stalled while the single-row check finishes.
    const stalledBatch = ui.reconcile({ announceBanner: false });
    await batchPending;

    resolveSingle({ ok: true, state: "inflight" });
    await new Promise((r) => setTimeout(r, 20));

    // Even before the newer batch finishes, the single-row button must be clickable again.
    const activeBtn = els.itemsEl.querySelector("[data-testid=recovery-check-inflight]")!;
    expect(activeBtn.disabled).toBe(false);
    expect(activeBtn.getAttribute("aria-busy")).toBeNull();
    expect(activeBtn.classList.contains("is-checking")).toBe(false);
    expect(activeBtn.textContent).toBe(i18n.t("recovery.act.checkAgain"));

    // Clean up stalled batch promise.
    resolveStalledBatch({ ok: true, state: "inflight" });
    await stalledBatch;
  });
});
