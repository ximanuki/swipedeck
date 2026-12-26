import "../isolate-data-dir";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { HistoryStore } from "../../src/server/history";
import { startServer } from "../../src/server/index";
import type { Runner, RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const tmps: string[] = [];
afterEach(() => {
  while (tmps.length) rmSync(tmps.pop()!, { recursive: true, force: true });
});

function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "swipedeck-restart-gap-"));
  tmps.push(dir);
  return dir;
}

const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

async function readCsrf(base: string): Promise<string> {
  const html = await (await fetch(`${base}/`)).text();
  const m = /name="swipedeck-token" content="([^"]+)"/.exec(html);
  if (!m?.[1]) throw new Error("missing csrf token");
  return m[1];
}

describe("Orca restart double-send guard", () => {
  test("prevents duplicate send after server restart before bot clears needs_you", async () => {
    const dir = makeTmp();
    const historyPath = join(dir, "history.json");
    let sendCount = 0;
    let currentEventId = "evt-ask-1";

    const makeItem = () => ({
      number: 71,
      owner: { name: "HarborBot" },
      title: "Deploy check",
      status: "needs_you",
      question: {
        eventId: currentEventId,
        text: "Proceed with release?",
        decisions: [],
      },
    });

    const runner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") {
        return ok({ bots: [{ id: "1", name: "HarborBot", paused: false, chats: { count: 1 } }] });
      }
      if (args[0] === "orchestration" && args[1] === "send") {
        sendCount++;
        return ok({});
      }
      if (args[2] === "list") {
        if (args.includes("in-progress")) return ok({ items: [], counts: {} });
        return ok({ items: [makeItem()], counts: { needs_you: 1 } });
      }
      if (args[2] === "show") {
        return ok({ item: makeItem(), events: [] });
      }
      return ok({});
    };

    const start = () =>
      startServer({
        host: "127.0.0.1",
        port: 0,
        runner,
        providers: "orca",
        liveEnabled: true,
        ssePollMs: 0,
        mediaPolicy: buildMediaPolicy({ roots: [dir] }),
        allowedHosts: buildAllowedHosts(""),
        lexiconPath: join(dir, "LEXICON.md"),
        historyStorePath: historyPath,
        inboxStorePath: null,
        botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
        log: () => {},
      });

    // Server instance 1: fetch queue and send first answer
    const s1 = start();
    try {
      const base1 = `http://127.0.0.1:${s1.server.port}`;
      const token1 = await readCsrf(base1);
      const q1 = await (await fetch(`${base1}/api/queue?mode=live`)).json();
      expect(q1.cards).toHaveLength(1);
      expect(q1.cards[0].id).toBe("orca:HarborBot:71");

      const res1 = await fetch(`${base1}/api/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token1, Origin: base1 },
        body: JSON.stringify({
          cardId: "orca:HarborBot:71",
          botName: "HarborBot",
          itemNumber: 71,
          direction: "right",
          mode: "live",
          confirmLive: true,
          requestId: "req-first-answer-0001",
          expectedCardId: "orca:HarborBot:71",
          expectedBot: "HarborBot",
          expectedItemNumber: 71,
          expectedAskEventId: "evt-ask-1",
        }),
      });
      expect(res1.status).toBe(200);
      expect(sendCount).toBe(1);
    } finally {
      s1.server.stop(true);
    }

    // Server instance 2: restarts immediately while bot still leaves item #71 in needs_you with evt-ask-1
    const s2 = start();
    try {
      const base2 = `http://127.0.0.1:${s2.server.port}`;
      const token2 = await readCsrf(base2);
      const q2 = await (await fetch(`${base2}/api/queue?mode=live`)).json();
      // The already-answered ask must stay suppressed after restart within SENT_TTL_MS.
      expect(q2.cards).toHaveLength(0);

      // Even a manual re-answer with a fresh requestId must NOT send twice.
      const res2 = await fetch(`${base2}/api/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token2, Origin: base2 },
        body: JSON.stringify({
          cardId: "orca:HarborBot:71",
          botName: "HarborBot",
          itemNumber: 71,
          direction: "right",
          mode: "live",
          confirmLive: true,
          requestId: "req-second-answer-0002",
        }),
      });
      expect(res2.status).toBe(409);
      expect(sendCount).toBe(1);

      // A genuinely new ask on the same item (different eventId) is NOT suppressed.
      currentEventId = "evt-ask-2";
      const q3 = await (await fetch(`${base2}/api/queue?mode=live`)).json();
      expect(q3.cards).toHaveLength(1);
      expect(q3.cards[0].eventId).toBe("evt-ask-2");

      // Public /api/history response must not leak internal sentEventId.
      const hist = await (await fetch(`${base2}/api/history?limit=10`)).json();
      expect(hist.items).toHaveLength(1);
      expect("sentEventId" in hist.items[0]).toBe(false);
    } finally {
      s2.server.stop(true);
    }
  });

  test("v0.6.1 history.json without sentEventId remains backward compatible", () => {
    const dir = makeTmp();
    const historyPath = join(dir, "history.json");
    const legacy = {
      v: 1,
      items: [
        {
          id: "orca:abcdef1234567890",
          cardId: "orca:HarborBot:71",
          source: "orca",
          agent: "HarborBot",
          itemNumber: 71,
          title: "Legacy item",
          kind: "decide",
          summary: "承認",
          answeredAt: Date.now() - 60_000,
          requestId: "req-legacy-0001",
        },
      ],
    };
    writeFileSync(historyPath, JSON.stringify(legacy, null, 2));
    const store = new HistoryStore({ path: historyPath });
    const rows = store.list(10);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.cardId).toBe("orca:HarborBot:71");
    expect(rows[0]!.sentEventId).toBeUndefined();
    expect(store.findByRequestId("req-legacy-0001")?.state).toBe("sent");

    // Adding a new record preserves legacy row and writes valid JSON
    store.add({
      cardId: "orca:HarborBot:72",
      source: "orca",
      agent: "HarborBot",
      itemNumber: 72,
      title: "New item",
      kind: "decide",
      summary: "承認",
      sentEventId: "evt-new-1",
    });
    const reloaded = new HistoryStore({ path: historyPath });
    expect(reloaded.list(10)).toHaveLength(2);
    expect(reloaded.list(10)[0]!.sentEventId).toBe("evt-new-1");
    expect(reloaded.list(10)[1]!.sentEventId).toBeUndefined();
    expect(readFileSync(historyPath, "utf8")).toContain("evt-new-1");
  });

  test("expired history record beyond SENT_TTL_MS is not suppressed on restart", async () => {
    const dir = makeTmp();
    const historyPath = join(dir, "history.json");
    const oldAnsweredAt = Date.now() - 20 * 60_000;
    writeFileSync(
      historyPath,
      JSON.stringify({
        v: 1,
        items: [
          {
            id: "orca:0011223344556677",
            cardId: "orca:HarborBot:73",
            source: "orca",
            agent: "HarborBot",
            itemNumber: 73,
            title: "Old item",
            kind: "decide",
            summary: "承認",
            answeredAt: oldAnsweredAt,
            sentEventId: "evt-old-1",
          },
        ],
      }),
    );

    const item = {
      number: 73,
      owner: { name: "HarborBot" },
      title: "Old item",
      status: "needs_you",
      question: { eventId: "evt-old-1", text: "Still waiting?", decisions: [] },
    };
    const runner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "HarborBot", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") {
        if (args.includes("in-progress")) return ok({ items: [], counts: {} });
        return ok({ items: [item], counts: { needs_you: 1 } });
      }
      if (args[2] === "show") return ok({ item, events: [] });
      return ok({});
    };
    const s = startServer({
      host: "127.0.0.1",
      port: 0,
      runner,
      providers: "orca",
      liveEnabled: true,
      ssePollMs: 0,
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: join(dir, "LEXICON.md"),
      historyStorePath: historyPath,
      inboxStorePath: null,
      botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
      log: () => {},
    });
    try {
      const q = await (await fetch(`http://127.0.0.1:${s.server.port}/api/queue?mode=live`)).json();
      expect(q.cards).toHaveLength(1);
      expect(q.cards[0].id).toBe("orca:HarborBot:73");
    } finally {
      s.server.stop(true);
    }
  });

  for (const action of ["decide", "comment", "clarify"] as const) {
    test(`send_unknown on ${action} suppresses duplicate sends across restart, allows a new eventId, and keeps event IDs out of history and threads`, async () => {
      const dir = makeTmp();
      const historyPath = join(dir, "history.json");
      let sendCount = 0;
      let shouldTimeout = true;
      let currentEventId = "evt-ask-1";

      const makeItem = () => ({
        number: 71,
        owner: { name: "HarborBot" },
        title: "Deploy check",
        status: "needs_you",
        question: {
          eventId: currentEventId,
          text: "Proceed with release?",
          decisions: [],
        },
      });

      const runner: Runner = async (args) => {
        if (args[0] === "bot" && args[1] === "list") {
          return ok({ bots: [{ id: "1", name: "HarborBot", paused: false, chats: { count: 1 } }] });
        }
        if (args[0] === "orchestration" && args[1] === "send") {
          sendCount++;
          if (shouldTimeout) return { code: 124, stdout: "", stderr: "", timedOut: true };
          return ok({});
        }
        if (args[2] === "list") {
          if (args.includes("in-progress")) return ok({ items: [], counts: {} });
          return ok({ items: [makeItem()], counts: { needs_you: 1 } });
        }
        if (args[2] === "show") {
          return ok({ item: makeItem(), events: [] });
        }
        return ok({});
      };

      const start = () =>
        startServer({
          host: "127.0.0.1",
          port: 0,
          runner,
          providers: "orca",
          liveEnabled: true,
          ssePollMs: 0,
          mediaPolicy: buildMediaPolicy({ roots: [dir] }),
          allowedHosts: buildAllowedHosts(""),
          lexiconPath: join(dir, "LEXICON.md"),
          historyStorePath: historyPath,
          inboxStorePath: null,
          botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
          log: () => {},
        });

      const buildPayload = (requestId: string) => {
        if (action === "decide") {
          return {
            cardId: "orca:HarborBot:71",
            botName: "HarborBot",
            itemNumber: 71,
            direction: "right",
            mode: "live",
            confirmLive: true,
            requestId,
          };
        }
        if (action === "comment") {
          return {
            cardId: "orca:HarborBot:71",
            botName: "HarborBot",
            itemNumber: 71,
            text: "Please hold until checks finish",
            chips: [],
            mode: "live",
            confirmLive: true,
            requestId,
          };
        }
        return {
          cardId: "orca:HarborBot:71",
          botName: "HarborBot",
          itemNumber: 71,
          reason: "context",
          mode: "live",
          confirmLive: true,
          requestId,
        };
      };

      const reqId1 = `req-unk-${action}-0001`;
      const reqId2 = `req-unk-${action}-0002`;
      const reqId3 = `req-unk-${action}-0003`;

      // Server instance 1: answer ends in 504 send_unknown
      const s1 = start();
      try {
        const base1 = `http://127.0.0.1:${s1.server.port}`;
        const token1 = await readCsrf(base1);
        const q1 = await (await fetch(`${base1}/api/queue?mode=live`)).json();
        expect(q1.cards).toHaveLength(1);

        const res1 = await fetch(`${base1}/api/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token1, Origin: base1 },
          body: JSON.stringify(buildPayload(reqId1)),
        });
        expect(res1.status).toBe(504);
        const body1 = await res1.json();
        expect(body1.code).toBe("send_unknown");
        expect(JSON.stringify(body1)).not.toContain("sentEventId");
        expect(JSON.stringify(body1)).not.toContain("evt-ask-1");
        expect(sendCount).toBe(1);

        const outcome1 = await (await fetch(`${base1}/api/outcome?requestId=${reqId1}`)).json();
        expect(outcome1.state).toBe("unknown_after_send");
        expect("sentEventId" in outcome1).toBe(false);
        expect(JSON.stringify(outcome1)).not.toContain("evt-ask-1");
      } finally {
        s1.server.stop(true);
      }

      // Server instance 2: restarts immediately while item #71 still has evt-ask-1
      const s2 = start();
      try {
        const base2 = `http://127.0.0.1:${s2.server.port}`;
        const token2 = await readCsrf(base2);

        const q2 = await (await fetch(`${base2}/api/queue?mode=live`)).json();
        expect(q2.cards).toHaveLength(0);

        const outcome2 = await (await fetch(`${base2}/api/outcome?requestId=${reqId1}`)).json();
        expect(outcome2.state).toBe("unknown_after_send");
        expect("sentEventId" in outcome2).toBe(false);
        expect(JSON.stringify(outcome2)).not.toContain("evt-ask-1");

        // Re-answering with a different requestId must be refused (409) and never re-send.
        const res2 = await fetch(`${base2}/api/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token2, Origin: base2 },
          body: JSON.stringify(buildPayload(reqId2)),
        });
        expect(res2.status).toBe(409);
        expect(sendCount).toBe(1);

        // A genuinely new ask on the same item (different eventId) is NOT suppressed and delivers normally.
        currentEventId = "evt-ask-2";
        shouldTimeout = false;
        const q3 = await (await fetch(`${base2}/api/queue?mode=live`)).json();
        expect(q3.cards).toHaveLength(1);
        expect(q3.cards[0].eventId).toBe("evt-ask-2");

        const res3 = await fetch(`${base2}/api/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token2, Origin: base2 },
          body: JSON.stringify(buildPayload(reqId3)),
        });
        expect(res3.status).toBe(200);
        const body3 = await res3.json();
        expect(JSON.stringify(body3)).not.toContain("sentEventId");
        expect(sendCount).toBe(2);

        // Neither /api/history nor /api/history/:id leaks sentEventId.
        const hist = await (await fetch(`${base2}/api/history?limit=10`)).json();
        expect(hist.items).toHaveLength(1);
        expect("sentEventId" in hist.items[0]).toBe(false);
        expect(JSON.stringify(hist)).not.toContain("sentEventId");

        const detailRes = await fetch(`${base2}/api/history/${encodeURIComponent(hist.items[0].id)}`);
        expect(detailRes.status).toBe(200);
        const detail = await detailRes.json();
        expect("sentEventId" in detail.item).toBe(false);
        expect(JSON.stringify(detail)).not.toContain("sentEventId");

        // Snapshots are loaded on demand. Thread rows omit them and both internal IDs.
        expect(detail.snapshot).toEqual(expect.any(Object));
        const [sent] = s2.app.history.list(1);
        expect(sent?.sentEventId).toBe(currentEventId);
        s2.app.history.add({
          cardId: "orca:HarborBot:72",
          source: "orca",
          agent: "HarborBot",
          itemNumber: 72,
          title: "Earlier action",
          kind: "decide",
          summary: "Approved",
          actionEventId: "evt-action-72",
        });
        const threadRes = await fetch(`${base2}/api/agent/thread`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token2, Origin: base2 },
          body: JSON.stringify({ agent: "HarborBot" }),
        });
        expect(threadRes.status).toBe(200);
        const { history } = await threadRes.json();
        expect(history).toHaveLength(2);
        expect(history).toContainEqual(expect.objectContaining({ id: sent!.id, hasDetail: true }));
        const serialized = JSON.stringify(history);
        for (const internal of ["snapshot", "sentEventId", "actionEventId", currentEventId, "evt-action-72"]) {
          expect(serialized).not.toContain(internal);
        }
      } finally {
        s2.server.stop(true);
      }
    });
  }

  test("legacy history.json receipts without sentEventId remain compatible and invalid sentEventId is stripped", () => {
    const dir = makeTmp();
    const historyPath = join(dir, "history.json");
    const now = Date.now();
    writeFileSync(
      historyPath,
      JSON.stringify(
        {
          v: 1,
          items: [],
          receipts: [
            {
              requestId: "req-legacy-rcpt1",
              cardId: "orca:HarborBot:71",
              action: "decide",
              state: "unknown_after_send",
              at: now - 30_000,
            },
            {
              requestId: "req-bad-evtid001",
              cardId: "orca:HarborBot:72",
              action: "comment",
              state: "unknown_after_send",
              at: now - 20_000,
              sentEventId: "bad event/id",
            },
            {
              requestId: "req-good-evtid01",
              cardId: "orca:HarborBot:73",
              action: "clarify",
              state: "unknown_after_send",
              at: now - 10_000,
              sentEventId: "evt-valid-73",
            },
          ],
        },
        null,
        2,
      ),
    );

    const store = new HistoryStore({ path: historyPath });
    const receipts = store.listReceipts(10);
    expect(receipts).toHaveLength(3);

    const byId = new Map(receipts.map((r) => [r.requestId, r]));
    expect(byId.get("req-legacy-rcpt1")?.sentEventId).toBeUndefined();
    expect(byId.get("req-bad-evtid001")?.sentEventId).toBeUndefined();
    expect(byId.get("req-good-evtid01")?.sentEventId).toBe("evt-valid-73");

    const legacyOutcome = store.findByRequestId("req-legacy-rcpt1");
    expect(legacyOutcome?.state).toBe("unknown_after_send");
    expect(legacyOutcome && "sentEventId" in legacyOutcome).toBe(false);

    const goodOutcome = store.findByRequestId("req-good-evtid01");
    expect(goodOutcome?.state).toBe("unknown_after_send");
    expect(goodOutcome && "sentEventId" in goodOutcome).toBe(false);

    // Adding receipts validates sentEventId consistently and preserves legacy entries on reload.
    store.addReceipt({
      requestId: "req-added-bad001",
      cardId: "orca:HarborBot:74",
      action: "decide",
      state: "unknown_after_send",
      sentEventId: "../invalid",
    });
    store.addReceipt({
      requestId: "req-added-good01",
      cardId: "orca:HarborBot:75",
      action: "decide",
      state: "unknown_after_send",
      sentEventId: "evt-added-75",
    });

    const reloaded = new HistoryStore({ path: historyPath });
    const reloadedById = new Map(reloaded.listReceipts(10).map((r) => [r.requestId, r]));
    expect(reloadedById.get("req-legacy-rcpt1")?.sentEventId).toBeUndefined();
    expect(reloadedById.get("req-added-bad001")?.sentEventId).toBeUndefined();
    expect(reloadedById.get("req-added-good01")?.sentEventId).toBe("evt-added-75");
  });

  test("expired unknown_after_send receipt beyond SENT_TTL_MS is not suppressed on restart", async () => {
    const dir = makeTmp();
    const historyPath = join(dir, "history.json");
    writeFileSync(
      historyPath,
      JSON.stringify({
        v: 1,
        items: [],
        receipts: [
          {
            requestId: "req-expired-unk1",
            cardId: "orca:HarborBot:74",
            action: "decide",
            state: "unknown_after_send",
            at: Date.now() - 20 * 60_000,
            sentEventId: "evt-old-unk-1",
          },
        ],
      }),
    );

    const item = {
      number: 74,
      owner: { name: "HarborBot" },
      title: "Expired unknown item",
      status: "needs_you",
      question: { eventId: "evt-old-unk-1", text: "Still waiting?", decisions: [] },
    };
    const runner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "HarborBot", paused: false, chats: { count: 1 } }] });
      if (args[2] === "list") {
        if (args.includes("in-progress")) return ok({ items: [], counts: {} });
        return ok({ items: [item], counts: { needs_you: 1 } });
      }
      if (args[2] === "show") return ok({ item, events: [] });
      return ok({});
    };
    const s = startServer({
      host: "127.0.0.1",
      port: 0,
      runner,
      providers: "orca",
      liveEnabled: true,
      ssePollMs: 0,
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: join(dir, "LEXICON.md"),
      historyStorePath: historyPath,
      inboxStorePath: null,
      botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
      log: () => {},
    });
    try {
      const q = await (await fetch(`http://127.0.0.1:${s.server.port}/api/queue?mode=live`)).json();
      expect(q.cards).toHaveLength(1);
      expect(q.cards[0].id).toBe("orca:HarborBot:74");
    } finally {
      s.server.stop(true);
    }
  });
});
