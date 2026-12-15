import { describe, expect, test } from "bun:test";
import { newCardUi, selectedOptionFor, type CardUi } from "../../src/client/card-view";
import { comboFrequency, DeckState } from "../../src/client/state";
import { UNDO_WINDOW_MS, UndoQueue, type Timers } from "../../src/client/undo";
import { buildSandboxDeck, SANDBOX_BOTS } from "../../src/server/sandbox-deck";

class FakeTimers implements Timers {
  t = 0;
  private q: Array<{ at: number; fn: () => void; id: number }> = [];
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
  async advance(ms: number) {
    this.t += ms;
    const due = this.q.filter((x) => x.at <= this.t);
    this.q = this.q.filter((x) => x.at > this.t);
    for (const d of due) d.fn();
    await Promise.resolve();
    await Promise.resolve();
  }
}

describe("UndoQueue (8 s safety window)", () => {
  test("the window is 8 seconds", () => {
    expect(UNDO_WINDOW_MS).toBe(8000);
    expect(new UndoQueue<string>({ deliver: async () => {} }).delayMs).toBe(8000);
  });
  test("still pending (and undoable) at 3 s; delivered exactly at 8 s", async () => {
    const timers = new FakeTimers();
    const sent: string[] = [];
    const q = new UndoQueue<string>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule("a");
    await timers.advance(3000);
    expect(sent).toEqual([]);
    expect(q.latestPending()?.payload).toBe("a");
    await timers.advance(4999);
    expect(sent).toEqual([]);
    await timers.advance(1);
    expect(sent).toEqual(["a"]);
  });
  test("undo inside the window means the payload is never delivered", async () => {
    const timers = new FakeTimers();
    const sent: string[] = [];
    const q = new UndoQueue<string>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule("live-send");
    await timers.advance(7500);
    expect(q.undo()).toBe("live-send");
    await timers.advance(10_000);
    expect(sent).toEqual([]);
    expect(q.all()[0]!.state).toBe("undone");
  });
  test("undo after delivery returns null", async () => {
    const timers = new FakeTimers();
    const q = new UndoQueue<string>({ deliver: async () => {}, timers });
    q.schedule("x");
    await timers.advance(8000);
    expect(q.undo()).toBeNull();
  });
  test("flush (今すぐ送信) delivers immediately and only once", async () => {
    const timers = new FakeTimers();
    const sent: string[] = [];
    const q = new UndoQueue<string>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule("now");
    await timers.advance(1000);
    await q.flush();
    expect(sent).toEqual(["now"]);
    await timers.advance(10_000);
    expect(sent).toEqual(["now"]);
  });
  test("undo targets the latest pending entry; earlier ones still send", async () => {
    const timers = new FakeTimers();
    const sent: string[] = [];
    const q = new UndoQueue<string>({ deliver: async (p) => void sent.push(p), timers });
    q.schedule("first");
    await timers.advance(1000);
    q.schedule("second");
    expect(q.pendingCount()).toBe(2);
    expect(q.undo()).toBe("second");
    await timers.advance(10_000);
    expect(sent).toEqual(["first"]);
  });
  test("failed delivery is marked failed", async () => {
    const timers = new FakeTimers();
    const q = new UndoQueue<string>({
      deliver: async () => {
        throw new Error("nope");
      },
      timers,
    });
    q.schedule("x");
    await timers.advance(8000);
    expect(q.all()[0]).toMatchObject({ state: "failed", error: "nope" });
  });
});

describe("DeckState", () => {
  const fresh = () => {
    const s = new DeckState();
    s.load(buildSandboxDeck(), SANDBOX_BOTS, "sandbox");
    return s;
  };
  test("take + restore puts the card back in place with the old combo", () => {
    const s = fresh();
    const first = s.current()!.id;
    const e1 = s.take("decide", "right")!;
    s.take("decide", "up");
    expect(s.combo).toBe(2);
    s.restore(s.history.at(-1)!);
    expect(s.combo).toBe(1);
    s.restore(e1);
    expect(s.current()!.id).toBe(first);
    expect(s.combo).toBe(0);
    expect(s.processed).toBe(0);
  });
  test("FEVER at 3 combo; a down swipe (4th option) is a real decision that keeps the streak", () => {
    const s = fresh();
    s.take("decide", "right");
    s.take("decide", "right");
    expect(s.fever).toBe(false);
    s.take("comment", null);
    expect(s.fever).toBe(true);
    const down = s.take("decide", "down")!;
    expect(down).toMatchObject({ kind: "decide", dir: "down" });
    expect(s.combo).toBe(4);
    expect(s.maxCombo).toBe(4);
    expect(s.processed).toBe(4);
    expect("deferred" in s).toBe(false);
    expect("recallDeferred" in s).toBe(false);
    s.restore(down);
    expect(s.combo).toBe(3);
    expect(s.processed).toBe(3);
  });
  test("restore() deduplicates when the card is already back in the queue (e.g. after a refresh)", () => {
    const s = fresh();
    const initialLen = s.cards.length;
    const firstId = s.current()!.id;
    const entry = s.take("decide", "down")!;
    expect(s.cards.some((c) => c.id === firstId)).toBe(false);
    // A refresh re-lists the card while the Undo entry is still alive.
    s.cards.push(entry.card);
    expect(s.cards.filter((c) => c.id === firstId)).toHaveLength(1);
    // Restoring must deduplicate instead of pushing [firstId, ..., firstId].
    s.restore(entry);
    expect(s.cards).toHaveLength(initialLen);
    expect(s.cards.filter((c) => c.id === firstId)).toHaveLength(1);
    expect(s.current()!.id).toBe(firstId);
  });
  test("bot filter", () => {
    const s = fresh();
    s.setFilter("ReleaseBot");
    expect(s.visible().every((c) => c.botName === "ReleaseBot")).toBe(true);
    s.setFilter("ReleaseBot");
    expect(s.filterBot).toBeNull();
  });
  test("queue reaches zero", () => {
    const s = fresh();
    while (s.current()) s.take("decide", "right");
    expect(s.remaining()).toBe(0);
    expect(s.filteredPosition()).toEqual({ index: 0, total: 0 });
    expect(s.stepCard(1)).toBe(false);
    expect(s.take("decide", "right")).toBeNull();
  });
  test("stepCard wraps cleanly 1 <-> N in ALL view without modifying queue", () => {
    const s = fresh();
    const ids = s.visible().map((c) => c.id);
    expect(s.filteredPosition()).toEqual({ index: 1, total: 8 });
    expect(s.current()!.id).toBe(ids[0]!);
    // Wrap backward 1 -> 8
    expect(s.stepCard(-1)).toBe(true);
    expect(s.filteredPosition()).toEqual({ index: 8, total: 8 });
    expect(s.current()!.id).toBe(ids[7]!);
    // Wrap forward 8 -> 1
    expect(s.stepCard(1)).toBe(true);
    expect(s.filteredPosition()).toEqual({ index: 1, total: 8 });
    expect(s.current()!.id).toBe(ids[0]!);
    // Forward to 2 / 8
    expect(s.stepCard(1)).toBe(true);
    expect(s.filteredPosition()).toEqual({ index: 2, total: 8 });
    expect(s.current()!.id).toBe(ids[1]!);
    // Non-destructive: count and processed unchanged
    expect(s.cards).toHaveLength(8);
    expect(s.processed).toBe(0);
    expect(s.history).toHaveLength(0);
  });
  test("stepCard respects active Bot filter and is a no-op when total <= 1", () => {
    const s = fresh();
    // ReleaseBot has 2 cards -> cycles 1/2 <-> 2/2
    s.setFilter("ReleaseBot");
    expect(s.filteredPosition()).toEqual({ index: 1, total: 2 });
    const r1 = s.current()!.id;
    expect(s.stepCard(1)).toBe(true);
    expect(s.filteredPosition()).toEqual({ index: 2, total: 2 });
    const r2 = s.current()!.id;
    expect(r2).not.toBe(r1);
    expect(s.current()!.botName).toBe("ReleaseBot");
    expect(s.stepCard(1)).toBe(true);
    expect(s.filteredPosition()).toEqual({ index: 1, total: 2 });
    expect(s.current()!.id).toBe(r1);

    // OpsBot has 1 card -> stepCard returns false and stays at 1/1
    s.setFilter("OpsBot");
    expect(s.filteredPosition()).toEqual({ index: 1, total: 1 });
    const op = s.current()!.id;
    expect(s.stepCard(1)).toBe(false);
    expect(s.stepCard(-1)).toBe(false);
    expect(s.current()!.id).toBe(op);
    expect(s.filteredPosition()).toEqual({ index: 1, total: 1 });
  });
  test("take from middle/tail and restore preserve clean cursor bounds", () => {
    const s = fresh();
    const ids = s.visible().map((c) => c.id);
    // Move to 3 / 8
    s.stepCard(1);
    s.stepCard(1);
    expect(s.filteredPosition()).toEqual({ index: 3, total: 8 });
    expect(s.current()!.id).toBe(ids[2]!);
    // Answer card 3 -> total becomes 7, cursor lands on old card 4 (new 3 / 7)
    const e3 = s.take("decide", "right")!;
    expect(s.filteredPosition()).toEqual({ index: 3, total: 7 });
    expect(s.current()!.id).toBe(ids[3]!);
    // Undo restores card 3 directly back to active position (3 / 8)
    s.restore(e3);
    expect(s.filteredPosition()).toEqual({ index: 3, total: 8 });
    expect(s.current()!.id).toBe(ids[2]!);

    // Move to last card (8 / 8) and answer -> wraps smoothly to 1 / 7
    s.setFilter(null);
    s.stepCard(-1);
    expect(s.filteredPosition()).toEqual({ index: 8, total: 8 });
    const lastId = s.current()!.id;
    const eLast = s.take("decide", "right")!;
    expect(s.filteredPosition()).toEqual({ index: 1, total: 7 });
    expect(s.current()!.id).toBe(ids[0]!);
    // Restore brings last card back to active 8 / 8
    s.restore(eLast);
    expect(s.filteredPosition()).toEqual({ index: 8, total: 8 });
    expect(s.current()!.id).toBe(lastId);
  });
  test("drafted note and selected option persist per card.id across stepCard round-trip", () => {
    const s = fresh();
    const uiMap = new Map<string, CardUi>();
    const uiOf = (id: string) => {
      let ui = uiMap.get(id);
      if (!ui) {
        ui = newCardUi();
        uiMap.set(id, ui);
      }
      return ui;
    };
    const c1 = s.current()!;
    const u1 = uiOf(c1.id);
    u1.note = "メモを残す";
    u1.selected[0] = { q: 0, dir: "left" };
    expect(selectedOptionFor(c1, u1)!.dir).toBe("left");

    s.stepCard(1);
    const c2 = s.current()!;
    expect(c2.id).not.toBe(c1.id);
    expect(uiOf(c2.id).note).toBe("");

    s.stepCard(-1);
    expect(s.current()!.id).toBe(c1.id);
    expect(uiOf(s.current()!.id).note).toBe("メモを残す");
    expect(selectedOptionFor(s.current()!, uiOf(s.current()!.id))!.dir).toBe("left");
  });
  test("semitone-rising combo synth", () => {
    expect(comboFrequency(0)).toBe(440);
    expect(comboFrequency(12)).toBeCloseTo(880, 6);
    expect(comboFrequency(1) / comboFrequency(0)).toBeCloseTo(Math.pow(2, 1 / 12), 9);
    expect(comboFrequency(99)).toBeCloseTo(1760, 6);
  });
});

describe("sandbox deck", () => {
  test("8 cards built from synthetic OSS demo asks, text-first, no inline SVG art", () => {
    const d = buildSandboxDeck();
    expect(d.map((c) => c.id)).toEqual([
      "sandbox:release-93-v2", "sandbox:release-93", "sandbox:design-103-v2", "sandbox:design-103", "sandbox:ops-14", "sandbox:editorial-100", "sandbox:editorial-100-seq", "sandbox:multi-select-120",
    ]);
    for (const c of d) {
      expect(c.source).toBe("sandbox");
      // Down is the 4th option or a wall; never a placeholder.
      expect(c.choices.down === null || c.choices.down.kind === "reply").toBe(true);
      expect(c.media.every((m) => !("inlineSvg" in m))).toBe(true);
      expect(c.questions.length).toBeGreaterThan(0);
    }
    expect(d.map((c) => c.kind)).toEqual(["multi", "multi", "ab-media", "sequence", "multi", "confirm", "sequence", "multi"]);
    expect(d.filter((c) => c.choices.down).map((c) => c.id)).toEqual(["sandbox:release-93-v2", "sandbox:multi-select-120"]);
    // The multi-select checklist keeps the agent order and badges no guessed recommendation.
    expect(d[7]!.questions[0]!.multi).toBe("ask");
    expect(d[7]!.choices.right).toMatchObject({ label: "オフライン同期", replyIndex: 0, recommended: false });
    expect(d[0]!.choices.down).toMatchObject({ kind: "reply", label: "ログイン不要の自動公開にする", replyIndex: 3 });
    expect(d[0]!.risk).toMatchObject({ irreversible: true });
    expect(d[1]!.risk).toMatchObject({ irreversible: false, suspected: true });
    expect(d[2]!.media[0]!.url).toBe("/api/sandbox-media/demo-screen-specimen");
    expect(buildSandboxDeck()[0]).not.toBe(d[0]);
  });
});
