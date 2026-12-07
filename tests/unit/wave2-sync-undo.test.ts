// Wave 2: background refresh diff-merge (DeckState.sync) and the undo queue's wall-clock
// reconciliation (UndoQueue.reconcileNow / pendingCardIds).
import { describe, expect, test } from "bun:test";
import type { BotStatus, Card } from "../../src/shared/types";
import { DeckState } from "../../src/client/state";
import { UndoQueue, type Timers } from "../../src/client/undo";

const card = (id: string, botName = "alpha"): Card => ({ id, botName, title: id, itemNumber: 1 }) as unknown as Card;
const bot = (name: string): BotStatus => ({ id: name, name, paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "idle" }) as unknown as BotStatus;

describe("DeckState.sync (background refresh)", () => {
  test("keeps the active card, combo, processed and history; reports added / removed", () => {
    const s = new DeckState();
    s.load([card("a"), card("b"), card("c")], [bot("alpha")], "sandbox");
    s.stepCard(1); // active = b
    s.take("decide", "right"); // b answered -> history
    s.combo = 4;
    s.maxCombo = 5;
    const processed = s.processed;
    const historyLen = s.history.length;
    const active = s.current()!.id;
    const { added, removedIds } = s.sync([card("a"), card("c"), card("d")], [bot("alpha")], "sandbox");
    expect(added.map((c) => c.id)).toEqual(["d"]);
    expect(removedIds).toEqual([]);
    expect(s.current()!.id).toBe(active);
    expect(s.combo).toBe(4);
    expect(s.maxCombo).toBe(5);
    expect(s.processed).toBe(processed);
    expect(s.history.length).toBe(historyLen);
  });

  test("never resurrects a card that is still inside the undo window", () => {
    const s = new DeckState();
    s.load([card("a"), card("b")], [bot("alpha")], "sandbox");
    s.take("decide", "right"); // a taken, pending in undo queue
    const { added } = s.sync([card("a"), card("b")], [bot("alpha")], "sandbox", [], new Set(["a"]));
    expect(added).toEqual([]);
    expect(s.cards.map((c) => c.id)).toEqual(["b"]);
  });

  test("when the active card vanished, the same slot (clamped) becomes active", () => {
    const s = new DeckState();
    s.load([card("a"), card("b"), card("c")], [bot("alpha")], "sandbox");
    s.stepCard(1);
    s.stepCard(1); // active = c (index 2)
    const { removedIds } = s.sync([card("a"), card("b")], [bot("alpha")], "sandbox");
    expect(removedIds).toEqual(["c"]);
    expect(s.current()!.id).toBe("b");
    const r2 = s.sync([], [bot("alpha")], "sandbox");
    expect(r2.removedIds.sort()).toEqual(["a", "b"]);
    expect(s.current()).toBeUndefined();
  });

  test("keeps a bot filter that is still valid, drops one that is gone", () => {
    const s = new DeckState();
    s.load([card("a", "alpha"), card("b", "beta")], [bot("alpha"), bot("beta")], "sandbox");
    s.setFilter("beta");
    s.sync([card("a", "alpha"), card("b", "beta"), card("c", "beta")], [bot("alpha"), bot("beta")], "sandbox");
    expect(s.filterBot).toBe("beta");
    s.sync([card("a", "alpha")], [bot("alpha")], "sandbox");
    expect(s.filterBot).toBeNull();
  });
});

class FakeTimers implements Timers {
  t = 0;
  q: Array<{ at: number; fn: () => void; id: number }> = [];
  private seq = 0;
  set = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.q.push({ at: this.t + ms, fn, id });
    return id;
  };
  clear = (h: unknown) => {
    this.q = this.q.filter((x) => x.id !== h);
  };
  now = () => this.t;
  /** Moves the wall clock WITHOUT firing timers (a frozen background tab). */
  freeze(ms: number) {
    this.t += ms;
  }
  async advance(ms: number) {
    this.t += ms;
    const due = this.q.filter((x) => x.at <= this.t);
    this.q = this.q.filter((x) => x.at > this.t);
    for (const d of due) d.fn();
    await Promise.resolve();
    await Promise.resolve();
  }
}

interface P {
  cardId?: string;
  body?: { cardId?: string };
  entry?: { card?: { id: string } };
}

describe("UndoQueue.pendingCardIds / reconcileNow", () => {
  test("pendingCardIds covers cardId, body.cardId and entry.card.id, only while pending", async () => {
    const timers = new FakeTimers();
    const q = new UndoQueue<P>({ deliver: async () => {}, timers });
    q.schedule({ cardId: "x" });
    q.schedule({ body: { cardId: "y" } });
    const zid = q.schedule({ entry: { card: { id: "z" } } });
    expect([...q.pendingCardIds()].sort()).toEqual(["x", "y", "z"]);
    q.undo(zid);
    expect([...q.pendingCardIds()].sort()).toEqual(["x", "y"]);
    await timers.advance(8000);
    expect(q.pendingCardIds().size).toBe(0);
  });

  test("an entry whose deadline passed while timers were frozen is delivered on reconcile", async () => {
    const timers = new FakeTimers();
    const sent: P[] = [];
    const q = new UndoQueue<P>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule({ cardId: "late" });
    timers.freeze(9000);
    expect(sent).toEqual([]);
    await q.reconcileNow();
    expect(sent.map((p) => p.cardId)).toEqual(["late"]);
    expect(timers.q.length).toBe(0); // old timer cleared, nothing re-armed
  });

  test("an entry with time left is re-armed for exactly the remaining time (no early send)", async () => {
    const timers = new FakeTimers();
    const sent: P[] = [];
    const q = new UndoQueue<P>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule({ cardId: "soon" });
    timers.freeze(5000);
    await q.reconcileNow();
    expect(sent).toEqual([]);
    expect(timers.q.length).toBe(1);
    expect(timers.q[0]!.at).toBe(8000);
    await timers.advance(2999);
    expect(sent).toEqual([]);
    await timers.advance(1);
    expect(sent.map((p) => p.cardId)).toEqual(["soon"]);
  });

  test("reconcile never delivers an undone entry", async () => {
    const timers = new FakeTimers();
    const sent: P[] = [];
    const q = new UndoQueue<P>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule({ cardId: "u" });
    q.undo();
    timers.freeze(20_000);
    await q.reconcileNow();
    expect(sent).toEqual([]);
  });
});
