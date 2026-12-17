// #442: an answered card must not flash back when a queue list built before the answer was recorded
// arrives after the answer's own response. SentGuard orders queue reads against settled sends and only
// holds back the answered ask (a new ask on the same item, another eventId, shows at once).
import { describe, expect, test } from "bun:test";
import type { BotStatus, Card } from "../../src/shared/types";
import { DeckState } from "../../src/client/state";
import { SentGuard, type GuardedCard } from "../../src/client/sent-guard";

const card = (id: string, eventId?: string): Card => ({ id, botName: "alpha", title: id, itemNumber: 1, ...(eventId ? { eventId } : {}) }) as unknown as Card;
const bot = (name: string): BotStatus => ({ id: name, name, paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "idle" }) as unknown as BotStatus;
const a1: GuardedCard = { id: "a", eventId: "evt-1" };

describe("SentGuard", () => {
  test("a read that started before the send settled may not list the answered ask", () => {
    const g = new SentGuard();
    const read = g.beginRead(); // refresh started while the answer was on its way
    g.answered(a1); // POST /api/decide answered sent=true
    expect([...g.hiddenFor(read, [a1, { id: "b", eventId: "evt-9" }])]).toEqual(["a"]);
  });

  test("the same card with a new ask (another eventId) is never held back", () => {
    const g = new SentGuard();
    const read = g.beginRead();
    g.answered(a1);
    expect(g.hiddenFor(read, [{ id: "a", eventId: "evt-2" }]).size).toBe(0);
    expect(g.hiddenFor(read, [{ id: "a" }]).size).toBe(0); // no ask id now: not the answered ask either
  });

  test("a card answered without an ask id is held back only while it still has none", () => {
    const g = new SentGuard();
    const read = g.beginRead();
    g.answered({ id: "a" });
    expect([...g.hiddenFor(read, [{ id: "a" }])]).toEqual(["a"]);
    expect(g.hiddenFor(read, [{ id: "a", eventId: "evt-1" }]).size).toBe(0);
  });

  test("a read that started after the send settled is trusted, and clears the guard once applied", () => {
    const g = new SentGuard();
    const stale = g.beginRead();
    g.answered(a1);
    const fresh = g.beginRead();
    expect(g.hiddenFor(fresh, [a1]).size).toBe(0);
    g.applied(fresh);
    // The guard is gone: even an older read that lands later no longer hides it (the fresh list was the truth).
    expect(g.hiddenFor(stale, [a1]).size).toBe(0);
    expect(g.size).toBe(0);
  });

  test("applying a stale read keeps the guard until a fresh read lands", () => {
    const g = new SentGuard();
    const stale = g.beginRead();
    g.answered(a1);
    g.applied(stale);
    expect(g.size).toBe(1);
    const fresh = g.beginRead();
    g.applied(fresh);
    expect(g.size).toBe(0);
  });

  test("a failed fresh read (never applied) keeps the guard", () => {
    const g = new SentGuard();
    const stale = g.beginRead();
    g.answered(a1);
    g.beginRead(); // fails: applied() is never called
    expect([...g.hiddenFor(stale, [a1])]).toEqual(["a"]);
    expect(g.size).toBe(1);
  });

  test("a follow-up ask answered later is guarded against reads started before that answer", () => {
    const g = new SentGuard();
    g.answered(a1);
    const r1 = g.beginRead();
    g.applied(r1);
    const r2 = g.beginRead();
    const a2 = { id: "a", eventId: "evt-2" };
    g.answered(a2); // the follow-up ask on the same item, answered too
    expect([...g.hiddenFor(r2, [a2])]).toEqual(["a"]);
    const r3 = g.beginRead();
    expect(g.hiddenFor(r3, [a2]).size).toBe(0);
  });
});

describe("DeckState.sync + SentGuard (the owner's flash)", () => {
  test("a stale list delivered after the answer never brings the card back", () => {
    const s = new DeckState();
    const g = new SentGuard();
    s.load([card("a", "evt-1")], [bot("alpha")], "live");
    s.take("decide", "right"); // answered: out of the deck, inside the undo window
    const read = g.beginRead(); // SSE / focus refresh starts; the server still lists "a"
    g.answered(card("a", "evt-1")); // the answer is delivered; the undo entry is no longer pending
    const incoming = [card("a", "evt-1")];
    const { added } = s.sync(incoming, [bot("alpha")], "live", [], g.hiddenFor(read, incoming));
    expect(added).toEqual([]);
    expect(s.current()).toBeUndefined();
  });

  test("the same slow list carrying a new ask shows it right away", () => {
    const s = new DeckState();
    const g = new SentGuard();
    s.load([card("a", "evt-1")], [bot("alpha")], "live");
    s.take("decide", "right");
    const read = g.beginRead();
    g.answered(card("a", "evt-1"));
    const incoming = [card("a", "evt-2")]; // the bot already asked again on the same item
    const { added } = s.sync(incoming, [bot("alpha")], "live", [], g.hiddenFor(read, incoming));
    expect(added.map((c) => c.id)).toEqual(["a"]);
    expect(s.current()?.eventId).toBe("evt-2");
  });

  test("without the guard the same list resurrects the card (the bug)", () => {
    const s = new DeckState();
    s.load([card("a", "evt-1")], [bot("alpha")], "live");
    s.take("decide", "right");
    const { added } = s.sync([card("a", "evt-1")], [bot("alpha")], "live", [], new Set());
    expect(added.map((c) => c.id)).toEqual(["a"]);
  });
});
