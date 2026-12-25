import { describe, expect, test } from "bun:test";
import type { Card, HistoryRecord, OutcomeResponse } from "../../src/shared/types";
import { ApiError } from "../../src/client/api";
import type { UnsentRecord } from "../../src/client/unsent-journal";
import { recheckInflightOutcome, reconcileUnsentRecords } from "../../src/client/unsent-reconcile";

const NOW = 1_700_000_100_000;

function makeRec(overrides: Partial<UnsentRecord> = {}): UnsentRecord {
  return {
    v: 1,
    requestId: "req-abcd1234",
    tabId: "tab-crashed",
    cardId: "orca:HarborBot:10",
    source: "orca",
    bot: "HarborBot",
    itemNumber: 10,
    askEventId: "evt-10",
    title: "Deploy release",
    kind: "decide",
    summaryLabel: "Approve",
    phase: "pending",
    createdAt: NOW - 10_000,
    deadline: NOW - 2_000,
    hadFreeText: false,
    ...overrides,
  };
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: "orca:HarborBot:10",
    source: "live",
    botName: "HarborBot",
    itemNumber: 10,
    title: "Deploy release",
    gist: "Deploy?",
    body: "Deploy?",
    doneMeans: "",
    mode: "fixed",
    question: "Deploy?",
    choices: { right: null, left: null, up: null, down: null },
    media: [],
    links: [],
    eventId: "evt-10",
    status: "needs_you",
    kind: "confirm",
    layers: { plain: true, decide: "Deploy?", terms: [], original: "Deploy?" },
    questions: [],
    risk: { irreversible: false, suspected: false },
    ...overrides,
  };
}

const noPeers = { supported: true, aliveTabs: new Set<string>(), activeRequestIds: new Set<string>() };

describe("reconcileUnsentRecords", () => {
  test("outcome=sent marks entry as confirmedSent for safe auto-removal", async () => {
    const rec = makeRec({ phase: "sending" });
    const res = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "sent" }),
      now: () => NOW,
    });
    expect(res.items).toHaveLength(0);
    expect(res.confirmedSent).toEqual([rec]);
  });

  test("outcome=inflight reports inflight without open-card action", async () => {
    const rec = makeRec({ phase: "sending" });
    const res = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "inflight" }),
      now: () => NOW,
    });
    expect(res.items).toEqual([{ record: rec, status: "inflight", canOpenCard: false }]);

    // Single-item inflight recheck uses only /api/outcome
    const check1 = await recheckInflightOutcome(rec, async () => ({ ok: true, state: "sent" }));
    expect(check1).toEqual({ kind: "sent" });
  });

  test("outcome=unknown_after_send reports unknown_delivery and never suggests unsent", async () => {
    const rec = makeRec({ phase: "verifying" });
    const res = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "unknown_after_send" }),
      now: () => NOW,
    });
    expect(res.items).toEqual([{ record: rec, status: "unknown_delivery", canOpenCard: false }]);
  });

  test("pending + card still waiting with same ask -> likely_unsent with canOpenCard", async () => {
    const rec = makeRec({ phase: "pending" });
    const res = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      now: () => NOW,
    });
    expect(res.items).toEqual([{ record: rec, status: "likely_unsent", canOpenCard: true, liveEventId: "evt-10" }]);
  });

  test("sending or verifying + card still in queue MUST report unknown_delivery (30m OutcomeStore TTL rule)", async () => {
    for (const phase of ["sending", "verifying"] as const) {
      for (const state of ["unknown", "failed"] as const) {
        const rec = makeRec({ phase });
        const res = await reconcileUnsentRecords({
          records: [rec],
          ownTabId: "tab-new",
          ownActiveRequestIds: new Set(),
          peer: noPeers,
          queue: { ok: true, cards: [makeCard()], errors: [] },
          fetchOutcome: async () => ({ ok: true, state }),
          now: () => NOW,
        });
        expect(res.items[0]!.status, `${phase}/${state}`).toBe("unknown_delivery");
        expect(res.items[0]!.canOpenCard, `${phase}/${state}`).toBe(false);
      }
    }
  });

  test("rejected(expired_*) -> expired_rejected, whereas absent + expiresAt<=now -> expired_unconfirmed", async () => {
    const rec1 = makeRec({ requestId: "req-exp-rej1", expiresAt: NOW - 1_000 });
    const rec2 = makeRec({ requestId: "req-exp-unc2", cardId: "inbox:ask-2", source: "inbox", askId: "ask-2", askEventId: undefined, expiresAt: NOW - 1_000 });
    const outcomes: Record<string, OutcomeResponse> = {
      "req-exp-rej1": { ok: true, state: "rejected", status: 409, code: "expired_default" },
      "req-exp-unc2": { ok: true, state: "unknown" },
    };
    const res = await reconcileUnsentRecords({
      records: [rec1, rec2],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async (id) => outcomes[id]!,
      fetchHistory: async () => ({ ok: true, items: [] }),
      now: () => NOW,
    });
    expect(res.items.map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-exp-rej1", "expired_rejected"],
      ["req-exp-unc2", "expired_unconfirmed"],
    ]);
  });

  test("stale_target or changed ask in queue -> question_changed (pending only)", async () => {
    const recRejected = makeRec({ requestId: "req-stale-01" });
    const recChanged = makeRec({ requestId: "req-chg-0002", phase: "pending", askEventId: "evt-old" });
    const res = await reconcileUnsentRecords({
      records: [recRejected, recChanged],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [makeCard({ eventId: "evt-new" })], errors: [] },
      fetchOutcome: async (id) =>
        id === "req-stale-01" ? { ok: true, state: "rejected", status: 409, code: "stale_target" } : { ok: true, state: "unknown" },
      now: () => NOW,
    });
    expect(res.items).toEqual([
      { record: recRejected, status: "question_changed", canOpenCard: true, liveEventId: "evt-new" },
      { record: recChanged, status: "question_changed", canOpenCard: true, liveEventId: "evt-new" },
    ]);
  });

  test("already_resolved with history match vs missing from 500-item history never asserts unsent", async () => {
    const recMatched = makeRec({ requestId: "req-res-0001", cardId: "orca:HarborBot:11" });
    const recMissing = makeRec({ requestId: "req-miss-002", cardId: "orca:HarborBot:12", phase: "pending" });
    const recMissingSending = makeRec({ requestId: "req-miss-003", cardId: "orca:HarborBot:13", phase: "sending" });
    const historyRow: HistoryRecord = {
      id: "orca:11",
      cardId: "orca:HarborBot:11",
      source: "orca",
      agent: "HarborBot",
      itemNumber: 11,
      title: "Other device",
      kind: "decide",
      summary: "Approve",
      answeredAt: NOW - 5_000,
    };
    const res = await reconcileUnsentRecords({
      records: [recMatched, recMissing, recMissingSending],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async (id) =>
        id === "req-res-0001"
          ? { ok: true, state: "rejected", status: 409, code: "already_resolved" }
          : { ok: true, state: "unknown" },
      fetchHistory: async () => ({ ok: true, items: [historyRow] }),
      now: () => NOW,
    });
    expect(res.items.map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-res-0001", "already_resolved"],
      ["req-miss-002", "not_in_queue"],
      ["req-miss-003", "unknown_delivery"],
    ]);
  });

  test("Orca history from a prior question on the same item never marks a newer unanswered ask as already_resolved", async () => {
    const q1History: HistoryRecord = {
      id: "orca:41-q1",
      cardId: "orca:HarborBot:41",
      source: "orca",
      agent: "HarborBot",
      itemNumber: 41,
      title: "Multi-round task",
      kind: "decide",
      summary: "Approve Q1",
      answeredAt: NOW - 5_000,
      requestId: "req-q1-00001",
    };
    const q2Pending = makeRec({
      requestId: "req-q2-00002",
      cardId: "orca:HarborBot:41",
      itemNumber: 41,
      askEventId: "evt-41-2",
      phase: "pending",
      createdAt: NOW - 2_000,
      deadline: NOW - 1_000,
    });
    const q2Sending = makeRec({
      requestId: "req-q2-00003",
      cardId: "orca:HarborBot:41",
      itemNumber: 41,
      askEventId: "evt-41-2",
      phase: "sending",
      createdAt: NOW - 2_000,
      deadline: NOW - 1_000,
    });
    const q2Verifying = makeRec({
      requestId: "req-q2-00004",
      cardId: "orca:HarborBot:41",
      itemNumber: 41,
      askEventId: "evt-41-2",
      phase: "verifying",
      createdAt: NOW - 2_000,
      deadline: NOW - 1_000,
    });
    const q2RejectedUnknown = makeRec({
      requestId: "req-q2-00005",
      cardId: "orca:HarborBot:41",
      itemNumber: 41,
      askEventId: "evt-41-2",
      phase: "sending",
      createdAt: NOW - 2_000,
      deadline: NOW - 1_000,
    });
    const q1ExactMatch = makeRec({
      requestId: "req-q1-00001",
      cardId: "orca:HarborBot:41",
      itemNumber: 41,
      askEventId: "evt-41-1",
      phase: "sending",
      createdAt: NOW - 10_000,
      deadline: NOW - 8_000,
    });

    const res = await reconcileUnsentRecords({
      records: [q2Pending, q2Sending, q2Verifying, q2RejectedUnknown, q1ExactMatch],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async (id) =>
        id === "req-q2-00005"
          ? { ok: true, state: "rejected", status: 409, code: "unknown_card" }
          : { ok: true, state: "unknown" },
      fetchHistory: async () => ({ ok: true, items: [q1History] }),
      now: () => NOW,
    });
    expect(res.confirmedSent.map((r) => r.requestId)).toEqual(["req-q1-00001"]);
    expect(res.items.map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-q2-00002", "not_in_queue"],
      ["req-q2-00003", "unknown_delivery"],
      ["req-q2-00004", "unknown_delivery"],
      ["req-q2-00005", "not_in_queue"],
    ]);
  });

  test("Orca history from a later question after record creation never marks an earlier pending or sending ask as already_resolved", async () => {
    const q3LaterHistory: HistoryRecord = {
      id: "orca:42-q3",
      cardId: "orca:HarborBot:42",
      source: "orca",
      agent: "HarborBot",
      itemNumber: 42,
      title: "Multi-round task",
      kind: "decide",
      summary: "Approve Q3",
      answeredAt: NOW - 1_000,
      requestId: "req-q3-later1",
    };
    const q3LegacyHistory: HistoryRecord = {
      id: "orca:42-q3-legacy",
      cardId: "orca:HarborBot:42",
      source: "orca",
      agent: "HarborBot",
      itemNumber: 42,
      title: "Multi-round task",
      kind: "decide",
      summary: "Approve Q3 legacy",
      answeredAt: NOW - 500,
    };
    const q2Pending = makeRec({
      requestId: "req-q2-pend01",
      cardId: "orca:HarborBot:42",
      itemNumber: 42,
      askEventId: "evt-42-q2",
      phase: "pending",
      createdAt: NOW - 10_000,
      deadline: NOW - 5_000,
    });
    const q2Sending = makeRec({
      requestId: "req-q2-send02",
      cardId: "orca:HarborBot:42",
      itemNumber: 42,
      askEventId: "evt-42-q2",
      phase: "sending",
      createdAt: NOW - 10_000,
      deadline: NOW - 5_000,
    });

    const res = await reconcileUnsentRecords({
      records: [q2Pending, q2Sending],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      fetchHistory: async () => ({ ok: true, items: [q3LaterHistory, q3LegacyHistory] }),
      now: () => NOW,
    });
    expect(res.confirmedSent).toHaveLength(0);
    expect(res.items.map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-q2-pend01", "not_in_queue"],
      ["req-q2-send02", "unknown_delivery"],
    ]);
  });

  test("inbox history matches by unique cardId only when answered at or after record creation", async () => {
    const recAfter = makeRec({
      requestId: "req-inb-0001",
      cardId: "inbox:ask-unique-1",
      source: "inbox",
      askId: "ask-unique-1",
      askEventId: undefined,
      phase: "pending",
      createdAt: NOW - 10_000,
      deadline: NOW - 2_000,
    });
    const recBefore = makeRec({
      requestId: "req-inb-0002",
      cardId: "inbox:ask-unique-2",
      source: "inbox",
      askId: "ask-unique-2",
      askEventId: undefined,
      phase: "pending",
      createdAt: NOW - 10_000,
      deadline: NOW - 2_000,
    });
    const res = await reconcileUnsentRecords({
      records: [recAfter, recBefore],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      fetchHistory: async () => ({
        ok: true,
        items: [
          {
            id: "inbox:ask-unique-1",
            cardId: "inbox:ask-unique-1",
            source: "inbox",
            agent: "HarborBot",
            itemNumber: 1,
            title: "Inbox ask 1",
            kind: "decide",
            summary: "Approve",
            answeredAt: NOW - 5_000,
          },
          {
            id: "inbox:ask-unique-2",
            cardId: "inbox:ask-unique-2",
            source: "inbox",
            agent: "HarborBot",
            itemNumber: 2,
            title: "Inbox ask 2",
            kind: "decide",
            summary: "Approve",
            answeredAt: NOW - 15_000,
          },
        ],
      }),
      now: () => NOW,
    });
    expect(res.items.map((i) => [i.record.requestId, i.status])).toEqual([
      ["req-inb-0001", "already_resolved"],
      ["req-inb-0002", "not_in_queue"],
    ]);
  });

  test("queue.ok === false reports unreachable even when errors array is empty and stale cards remain", async () => {
    const rec = makeRec({ phase: "pending" });
    const rEmpty = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: false, cards: [], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      fetchHistory: async () => ({ ok: true, items: [] }),
      now: () => NOW,
    });
    expect(rEmpty.items).toEqual([{ record: rec, status: "unreachable", canOpenCard: false }]);

    const rStaleCard = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: false, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      fetchHistory: async () => ({ ok: true, items: [] }),
      now: () => NOW,
    });
    expect(rStaleCard.items).toEqual([{ record: rec, status: "unreachable", canOpenCard: false }]);
  });

  test("/api/history 401 or 403 aborts reconciliation as authBlocked instead of continuing with empty history", async () => {
    for (const status of [401, 403] as const) {
      const rec = makeRec({ phase: "pending" });
      const res = await reconcileUnsentRecords({
        records: [rec],
        ownTabId: "tab-new",
        ownActiveRequestIds: new Set(),
        peer: noPeers,
        queue: { ok: true, cards: [], errors: [] },
        fetchOutcome: async () => ({ ok: true, state: "unknown" }),
        fetchHistory: async () => {
          throw new ApiError("Auth required", status);
        },
        now: () => NOW,
      });
      expect(res.authBlocked, `history HTTP ${status}`).toBe(true);
      expect(res.items, `history HTTP ${status}`).toHaveLength(0);
    }
  });

  test("recheckInflightOutcome maps unknown rejected codes to unknown_delivery consistently with batch reconcile", async () => {
    const rec = makeRec({ phase: "sending" });
    const rUnknown = await recheckInflightOutcome(rec, async () => ({
      ok: true,
      state: "rejected",
      status: 409,
      code: "unexpected_rejection_code",
    }));
    expect(rUnknown).toEqual({ kind: "status", status: "unknown_delivery" });

    const rResolved = await recheckInflightOutcome(rec, async () => ({
      ok: true,
      state: "rejected",
      status: 409,
      code: "already_resolved",
    }));
    expect(rResolved).toEqual({ kind: "status", status: "already_resolved" });

    const rNotInQueue = await recheckInflightOutcome(rec, async () => ({
      ok: true,
      state: "rejected",
      status: 409,
      code: "unknown_card",
    }));
    expect(rNotInQueue).toEqual({ kind: "status", status: "not_in_queue" });
  });

  test("5xx outcome failure, queue failure, or partial source error -> unreachable (never asserts unsent)", async () => {
    const rec = makeRec({ phase: "pending" });

    // /api/outcome 502
    const r1 = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => {
        throw new ApiError("Bad Gateway", 502);
      },
      now: () => NOW,
    });
    expect(r1.items[0]!.status).toBe("unreachable");

    // /api/queue failed
    const r2 = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: false, cards: [], errors: ["offline"] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      now: () => NOW,
    });
    expect(r2.items[0]!.status).toBe("unreachable");

    // Partial source error when card is missing
    const r3 = await reconcileUnsentRecords({
      records: [rec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: ["orca: timeout"] },
      fetchOutcome: async () => ({ ok: true, state: "unknown" }),
      now: () => NOW,
    });
    expect(r3.items[0]!.status).toBe("unreachable");
  });

  test("skips active entries in live peer tabs, demoMode, and aborts on 401/403 auth errors", async () => {
    const activePeerRec = makeRec({ requestId: "req-peer-001", tabId: "tab-alive", deadline: NOW + 5_000 });
    const ownActiveRec = makeRec({ requestId: "req-own-0002", tabId: "tab-new" });

    // BroadcastChannel reports live peer tab
    const r1 = await reconcileUnsentRecords({
      records: [activePeerRec, ownActiveRec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(["req-own-0002"]),
      peer: { supported: true, aliveTabs: new Set(["tab-alive"]), activeRequestIds: new Set(["req-peer-001"]) },
      queue: { ok: true, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => {
        throw new Error("should not be called");
      },
      now: () => NOW,
    });
    expect(r1.items).toHaveLength(0);

    // Without BroadcastChannel: respects deadline + 1s grace for other tab's pending entry
    const r2 = await reconcileUnsentRecords({
      records: [activePeerRec],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: { supported: false, aliveTabs: new Set(), activeRequestIds: new Set() },
      queue: { ok: true, cards: [makeCard()], errors: [] },
      fetchOutcome: async () => {
        throw new Error("should not be called before deadline+1s");
      },
      now: () => NOW,
    });
    expect(r2.items).toHaveLength(0);

    // Demo mode skips reconciliation completely
    const rDemo = await reconcileUnsentRecords({
      records: [makeRec()],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [], demoMode: true },
      fetchOutcome: async () => {
        throw new Error("should not be called in demoMode");
      },
      now: () => NOW,
    });
    expect(rDemo.skippedDemo).toBe(true);
    expect(rDemo.items).toHaveLength(0);

    // Auth 401/403 (non-csrf) aborts and exposes nothing
    const rAuth = await reconcileUnsentRecords({
      records: [makeRec()],
      ownTabId: "tab-new",
      ownActiveRequestIds: new Set(),
      peer: noPeers,
      queue: { ok: true, cards: [], errors: [] },
      fetchOutcome: async () => {
        throw new ApiError("Unauthorized", 401);
      },
      now: () => NOW,
    });
    expect(rAuth.authBlocked).toBe(true);
    expect(rAuth.items).toHaveLength(0);
  });
});
