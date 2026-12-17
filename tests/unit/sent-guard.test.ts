// #442: an answered card must not flash back when a queue list built before the answer was recorded
// arrives after the answer's own response. SentGuard orders queue reads against confirmed sends.
import { describe, expect, test } from "bun:test";
import type { BotStatus, Card } from "../../src/shared/types";
import { DeckState } from "../../src/client/state";
import { SentGuard } from "../../src/client/sent-guard";

const card = (id: string): Card => ({ id, botName: "alpha", title: id, itemNumber: 1 }) as unknown as Card;
const bot = (name: string): BotStatus => ({ id: name, name, paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "idle" }) as unknown as BotStatus;

describe("SentGuard", () => {
  test("a read that started before the send was confirmed may not list the sent card", () => {
    const g = new SentGuard();
    const read = g.beginRead(); // refresh started while the answer was on its way
    g.confirmSent("a"); // POST /api/decide answered sent=true
    expect([...g.hiddenFor(read)]).toEqual(["a"]);
  });

  test("a read that started after the send was confirmed is trusted, and clears the guard once applied", () => {
    const g = new SentGuard();
    const stale = g.beginRead();
    g.confirmSent("a");
    const fresh = g.beginRead();
    expect(g.hiddenFor(fresh).size).toBe(0);
    g.applied(fresh);
    // The guard is gone: even an older read that lands later no longer hides it (the fresh list was the truth).
    expect(g.hiddenFor(stale).size).toBe(0);
    expect(g.size).toBe(0);
  });

  test("applying a stale read keeps the guard until a fresh read lands", () => {
    const g = new SentGuard();
    const stale = g.beginRead();
    g.confirmSent("a");
    g.applied(stale);
    expect(g.size).toBe(1);
    const fresh = g.beginRead();
    g.applied(fresh);
    expect(g.size).toBe(0);
  });

  test("a failed fresh read (never applied) keeps the guard", () => {
    const g = new SentGuard();
    const stale = g.beginRead();
    g.confirmSent("a");
    g.beginRead(); // fails: applied() is never called
    expect([...g.hiddenFor(stale)]).toEqual(["a"]);
    expect(g.size).toBe(1);
  });

  test("a card answered again later is guarded against reads started before the latest send", () => {
    const g = new SentGuard();
    g.confirmSent("a");
    const r1 = g.beginRead();
    g.applied(r1);
    const r2 = g.beginRead();
    g.confirmSent("a"); // a follow-up ask on the same item, answered again
    expect([...g.hiddenFor(r2)]).toEqual(["a"]);
    const r3 = g.beginRead();
    expect(g.hiddenFor(r3).size).toBe(0);
  });

});

describe("DeckState.sync + SentGuard (the owner's flash)", () => {
  test("a stale list delivered after the answer never brings the card back", () => {
    const s = new DeckState();
    const g = new SentGuard();
    s.load([card("a")], [bot("alpha")], "live");
    s.take("decide", "right"); // answered: out of the deck, inside the undo window
    const read = g.beginRead(); // SSE / focus refresh starts; the server still lists "a"
    g.confirmSent("a"); // the answer is delivered; the undo entry is no longer pending
    const hidden = new Set([...new Set<string>() /* undoQ.pendingCardIds() is empty now */, ...g.hiddenFor(read)]);
    const { added } = s.sync([card("a")], [bot("alpha")], "live", [], hidden);
    expect(added).toEqual([]);
    expect(s.current()).toBeUndefined();
  });

  test("without the guard the same list resurrects the card (the bug)", () => {
    const s = new DeckState();
    s.load([card("a")], [bot("alpha")], "live");
    s.take("decide", "right");
    const { added } = s.sync([card("a")], [bot("alpha")], "live", [], new Set());
    expect(added.map((c) => c.id)).toEqual(["a"]);
  });
});
