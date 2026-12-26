import { describe, expect, test } from "bun:test";
import {
  UNSENT_LABEL_MAX,
  UNSENT_MAX_ITEMS,
  UNSENT_STORAGE_KEY,
  UNSENT_TITLE_MAX,
  UNSENT_TTL_MS,
  UnsentJournal,
  type StorageLike,
} from "../../src/client/unsent-journal";

class MemoryStorage implements StorageLike {
  map = new Map<string, string>();
  failSet = false;
  failGet = false;
  getItem(k: string): string | null {
    if (this.failGet) throw new Error("storage blocked");
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    if (this.failSet) throw new Error("QuotaExceededError");
    this.map.delete(k);
  }
}

const liveCard = (n = 12, extra: Record<string, unknown> = {}) => ({
  id: `orca:HarborBot:${n}`,
  source: "live" as const,
  botName: "HarborBot",
  itemNumber: n,
  title: `Release approval #${n}`,
  eventId: `evt-${n}`,
  ...extra,
});

describe("UnsentJournal", () => {
  test("records pending, advances to sending and verifying, removes on sent/undone/failed", () => {
    const storage = new MemoryStorage();
    let now = 1_700_000_000_000;
    const j = new UnsentJournal({ tabId: "tab-a", storage, now: () => now });

    expect(
      j.recordPending({
        requestId: "req-11111111",
        card: liveCard(12),
        kind: "decide",
        summaryLabel: "Approve",
        createdAt: now,
        deadline: now + 8000,
        hadFreeText: false,
      }),
    ).toBe(true);

    let items = j.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      v: 1,
      requestId: "req-11111111",
      tabId: "tab-a",
      cardId: "orca:HarborBot:12",
      source: "orca",
      bot: "HarborBot",
      itemNumber: 12,
      askEventId: "evt-12",
      kind: "decide",
      summaryLabel: "Approve",
      phase: "pending",
      hadFreeText: false,
    });

    // Advance pending -> sending -> verifying
    expect(j.markPhase("req-11111111", "sending")).toBe(true);
    expect(j.list()[0]!.phase).toBe("sending");

    expect(j.markPhase("req-11111111", "verifying")).toBe(true);
    expect(j.list()[0]!.phase).toBe("verifying");

    // Simulate crash mid-reconciliation: reading list() never deletes the record
    expect(j.list()).toHaveLength(1);
    expect(j.list()[0]!.phase).toBe("verifying");

    // Remove on sent / undone / failed
    expect(j.remove("req-11111111")).toBe(true);
    expect(j.list()).toHaveLength(0);
    expect(storage.map.has(UNSENT_STORAGE_KEY)).toBe(false);
  });

  test("excludes sandbox, practice, and demoMode cards", () => {
    const storage = new MemoryStorage();
    const now = 1_700_000_000_000;
    const j = new UnsentJournal({ tabId: "tab-a", storage, now: () => now });

    expect(
      j.recordPending({
        requestId: "req-sandbox-01",
        card: { ...liveCard(1), source: "sandbox" },
        kind: "decide",
        summaryLabel: "Approve",
        createdAt: now,
        deadline: now + 8000,
        hadFreeText: false,
      }),
    ).toBe(false);

    expect(
      j.recordPending({
        requestId: "req-practice-01",
        card: { ...liveCard(2), practice: true },
        kind: "decide",
        summaryLabel: "Approve",
        createdAt: now,
        deadline: now + 8000,
        hadFreeText: false,
      }),
    ).toBe(false);

    expect(
      j.recordPending({
        requestId: "req-demo-0001",
        card: liveCard(3),
        kind: "decide",
        summaryLabel: "Approve",
        createdAt: now,
        deadline: now + 8000,
        hadFreeText: false,
        demoMode: true,
      }),
    ).toBe(false);

    expect(j.list()).toHaveLength(0);
  });

  test("enforces 24h TTL and 20-item cap (evicting oldest)", () => {
    const storage = new MemoryStorage();
    let now = 1_700_000_000_000;
    const j = new UnsentJournal({ tabId: "tab-a", storage, now: () => now });

    for (let i = 1; i <= 25; i++) {
      j.recordPending({
        requestId: `req-cap-${String(i).padStart(4, "0")}`,
        card: liveCard(i),
        kind: "decide",
        summaryLabel: `Option ${i}`,
        createdAt: now + i * 1000,
        deadline: now + i * 1000 + 8000,
        hadFreeText: false,
      });
    }
    const items = j.list();
    expect(items).toHaveLength(UNSENT_MAX_ITEMS);
    expect(items[0]!.requestId).toBe("req-cap-0025");
    expect(items[UNSENT_MAX_ITEMS - 1]!.requestId).toBe("req-cap-0006");

    // Advance clock past 24h TTL
    now += UNSENT_TTL_MS + 30_000;
    expect(j.list()).toHaveLength(0);
  });

  test("never persists free text, attachments, or unknown fields; clips title and summaryLabel", () => {
    const storage = new MemoryStorage();
    const now = 1_700_000_000_000;
    const j = new UnsentJournal({ tabId: "tab-a", storage, now: () => now });

    const longTitle = "あ".repeat(90);
    const longLabel = "選択肢".repeat(25);
    j.recordPending({
      requestId: "req-priv-0001",
      card: {
        id: "inbox:ask-99",
        source: "live",
        botName: "Planner",
        itemNumber: 99,
        title: longTitle,
        expiresAt: now + 60_000,
      },
      kind: "comment",
      summaryLabel: longLabel,
      createdAt: now,
      deadline: now + 8000,
      hadFreeText: true,
    });

    const raw = storage.map.get(UNSENT_STORAGE_KEY) ?? "";
    const parsed = JSON.parse(raw)[0] as Record<string, unknown>;
    expect(Array.from(String(parsed.title)).length).toBeLessThanOrEqual(UNSENT_TITLE_MAX);
    expect(Array.from(String(parsed.summaryLabel)).length).toBeLessThanOrEqual(UNSENT_LABEL_MAX);
    expect(parsed.source).toBe("inbox");
    expect(parsed.askId).toBe("ask-99");
    expect(parsed.hadFreeText).toBe(true);
    expect("note" in parsed).toBe(false);
    expect("text" in parsed).toBe(false);
    expect("attachments" in parsed).toBe(false);
    expect("attachmentIds" in parsed).toBe(false);

    // Unknown fields injected in storage are stripped on read
    parsed.note = "secret free text";
    parsed.attachmentIds = ["deadbeef"];
    storage.map.set(UNSENT_STORAGE_KEY, JSON.stringify([parsed]));
    const clean = j.list()[0] as unknown as Record<string, unknown>;
    expect("note" in clean).toBe(false);
    expect("attachmentIds" in clean).toBe(false);
  });

  test("handles corrupted JSON and localStorage exceptions gracefully (notifying once)", () => {
    const storage = new MemoryStorage();
    const now = 1_700_000_000_000;
    let errorCount = 0;
    const j = new UnsentJournal({
      tabId: "tab-a",
      storage,
      now: () => now,
      onStorageError: () => {
        errorCount++;
      },
    });

    // Corrupted JSON
    storage.map.set(UNSENT_STORAGE_KEY, "{not valid json");
    expect(j.list()).toEqual([]);

    // Non-array JSON + invalid item
    storage.map.set(UNSENT_STORAGE_KEY, JSON.stringify({ bogus: true }));
    expect(j.list()).toEqual([]);
    storage.map.set(UNSENT_STORAGE_KEY, JSON.stringify([{ v: 1, requestId: "bad" }]));
    expect(j.list()).toEqual([]);

    // Storage write throws
    storage.failSet = true;
    expect(
      j.recordPending({
        requestId: "req-fail-0001",
        card: liveCard(5),
        kind: "decide",
        summaryLabel: "Approve",
        createdAt: now,
        deadline: now + 8000,
        hadFreeText: false,
      }),
    ).toBe(false);
    // Second write error must not notify again
    j.recordPending({
      requestId: "req-fail-0002",
      card: liveCard(6),
      kind: "decide",
      summaryLabel: "Approve",
      createdAt: now,
      deadline: now + 8000,
      hadFreeText: false,
    });
    expect(errorCount).toBe(1);

    // Storage read throws
    storage.failGet = true;
    expect(j.list()).toEqual([]);
  });

  test("removeForTarget removes only entries matching the same card and ask identity", () => {
    const storage = new MemoryStorage();
    const now = 1_700_000_000_000;
    const j = new UnsentJournal({ tabId: "tab-a", storage, now: () => now });

    j.recordPending({
      requestId: "req-tgt-0001",
      card: liveCard(10, { eventId: "evt-a" }),
      kind: "decide",
      summaryLabel: "A",
      createdAt: now,
      deadline: now + 8000,
      hadFreeText: false,
    });
    j.recordPending({
      requestId: "req-tgt-0002",
      card: liveCard(10, { eventId: "evt-b" }),
      kind: "decide",
      summaryLabel: "B",
      createdAt: now + 1000,
      deadline: now + 9000,
      hadFreeText: false,
    });

    expect(j.removeForTarget("orca:HarborBot:10", "evt-a")).toBe(1);
    expect(j.list().map((r) => r.requestId)).toEqual(["req-tgt-0002"]);
  });
});
