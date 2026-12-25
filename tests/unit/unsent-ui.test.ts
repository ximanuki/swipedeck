// Unit tests for recovery UI state synchronization, stale-reconciliation guards,
// single-row inflight rechecks, pill structure, and dialog heading counts.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { Card, OutcomeResponse } from "../../src/shared/types";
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
});
