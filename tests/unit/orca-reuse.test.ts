// One read of the fleet answers what a poll itself caused (#568), and never what the owner did or asked for.
import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/server";
import { DispatchError, FLEET_REUSE_MS, OrcaAdapter, SENT_TTL_MS, type RawEvent, type RunResult } from "../../src/server/orca-adapter";
import { SSE_POLL_MS } from "../../src/server/events";

const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

function fleet(opts: { refuseTwo?: boolean } = {}) {
  const w = {
    now: 1_000_000, calls: [] as string[], fail: "" as string, slow: null as Promise<void> | null, slowSend: null as Promise<void> | null,
    /** Lists leave the ask id out, as an older Orca does. */
    bareLists: false,
    history: new Map<number, RawEvent[]>(),
    items: new Map<number, { bot: string; status?: string; event: string | null }>([[11, { bot: "Atlas", status: "needs-you", event: "e11" }], [12, { bot: "Birch", status: "needs-you", event: "e12" }], [21, { bot: "Atlas", status: "in-progress", event: "e21" }]]),
  };
  const row = (n: number, bare = false) => { const i = w.items.get(n)!; return { number: n, title: `Item ${n}`, status: i.status, owner: { name: i.bot }, lastEventId: i.event, ...(i.event && !bare && (i.status ?? "needs-you") === "needs-you" ? { question: { eventId: i.event, text: "どちら？" } } : {}) }; };
  const runner = async (args: string[]): Promise<RunResult> => {
    const line = args.join(" ");
    w.calls.push(line);
    // What Orca answers is settled when it is asked; a slow answer arrives later, already out of date.
    const answer = ((): RunResult => {
      if (w.fail && line.includes(w.fail)) return { code: 1, stdout: "", stderr: "orca down" };
      if (line.startsWith("bot list")) return ok({ bots: ["Atlas", "Birch"].map((name) => ({ id: name, name })) });
      if (line.startsWith("bot item list")) {
        const wanted = args[args.indexOf("--status") + 1]!.split(",");
        if (opts.refuseTwo && wanted.length > 1) return { code: 1, stdout: "", stderr: "unknown status" };
        const mine = [...w.items].filter(([, i]) => i.bot === args[args.indexOf("--bot") + 1]);
        return ok({ items: mine.filter(([, i]) => wanted.includes(i.status ?? "needs-you")).map(([n]) => row(n, w.bareLists)), counts: { needs_you: mine.filter(([, i]) => (i.status ?? "needs-you") === "needs-you").length, in_progress: mine.filter(([, i]) => i.status === "in-progress").length } });
      }
      if (line.startsWith("bot item show")) return ok({ item: row(Number(args[3])), events: w.history.get(Number(args[3])) ?? [] });
      if (line.startsWith("worktree ps")) return ok({ worktrees: [] });
      return ok({ items: [] });
    })();
    if (w.slow && line.startsWith("bot item list")) await w.slow;
    if (w.slowSend && line.startsWith("orchestration send")) await w.slowSend;
    return answer;
  };
  const adapter = new OrcaAdapter(runner, () => null, { now: () => w.now, from: "t" });
  const count = async (job: () => Promise<unknown>) => { const n = w.calls.length; await job(); return w.calls.length - n; };
  const ids = async (o?: { reuse?: boolean }) => (await adapter.fetchQueue(o)).cards.map((c) => c.itemNumber);
  const answer = (n: number) => adapter.dispatchDecision({ cardId: `orca:${w.items.get(n)!.bot}:${n}`, botName: w.items.get(n)!.bot, itemNumber: n, mode: "live", confirmLive: true, direction: "right" } as Parameters<OrcaAdapter["dispatchDecision"]>[0], "live");
  return { w, runner, adapter, count, ids, answer };
}

describe("one call for needs-you and in-progress", () => {
  test("both states of a bot come from one list, in the poll and in the queue", async () => {
    const f = fleet();
    await f.adapter.fingerprint();
    expect(f.w.calls).toEqual(["bot list --json", "bot item list --bot Atlas --status needs-you,in-progress --json", "bot item list --bot Birch --status needs-you,in-progress --json", "worktree ps --json"]);
    const q = await f.adapter.fetchQueue();
    expect(q.cards.map((c) => c.itemNumber)).toEqual([11, 12]);
    expect(q.bots.map((b) => [b.name, b.needsYou, b.inProgress])).toEqual([["Atlas", 1, 1], ["Birch", 1, 0]]);
    expect(await f.adapter.fetchActiveWork()).toEqual([{ bot: "Atlas", itemNumber: 21, title: "Item 21", status: "in_progress" }]);
    expect(f.w.calls.filter((c) => c.endsWith("--status in-progress --json"))).toEqual([]);
  });

  test("an Orca that refuses two states at once is asked for each; one that is down reports the same error", async () => {
    const f = fleet({ refuseTwo: true });
    const q = await f.adapter.fetchQueue();
    expect([q.cards.length, q.errors, q.bots[0]!.inProgress]).toEqual([2, [], 1]);
    f.w.calls.length = 0;
    await f.adapter.fetchQueue();
    expect(f.w.calls.filter((c) => c.includes("needs-you,in-progress"))).toEqual([]);
    const down = fleet();
    down.w.fail = "--bot Birch";
    expect((await down.adapter.fetchQueue()).errors).toEqual(["Birch: orca bot item list exited 1: orca down"]);
  });

  test("work that starts or stops still changes the poll's fingerprint", async () => {
    const f = fleet();
    const before = await f.adapter.fingerprint();
    f.w.items.get(21)!.status = "done";
    expect(await f.adapter.fingerprint()).not.toBe(before);
  });
});

describe("requests a poll caused share its read", () => {
  test("a refetch only opens the cards, and a second screen or a summary asks nothing more", async () => {
    const f = fleet();
    await f.adapter.fingerprint();
    // The two cards, and the workers of the one busy bot.
    expect(await f.count(() => f.ids({ reuse: true }))).toBe(3);
    expect(await f.count(async () => { expect(await f.ids({ reuse: true })).toEqual([11, 12]); })).toBe(0);
    expect(await f.count(() => f.adapter.fetchActiveWork())).toBe(0);
    // Two screens at the same moment read once.
    await f.adapter.fingerprint();
    expect(await f.count(() => Promise.all([f.ids({ reuse: true }), f.ids({ reuse: true })]))).toBe(3);
  });

  test("a refresh by hand always asks Orca, and its news reaches the next shared request", async () => {
    const f = fleet();
    await f.adapter.fingerprint();
    await f.ids({ reuse: true });
    f.w.items.set(13, { bot: "Atlas", status: "needs-you", event: "e13" });
    expect(await f.ids()).toEqual([11, 13, 12]);
    expect(await f.ids({ reuse: true })).toEqual([11, 13, 12]);
  });

  test("a read is reused for half a poll at most, never without a poll, and never past a newer poll", async () => {
    expect(FLEET_REUSE_MS * 2).toBeLessThanOrEqual(SSE_POLL_MS);
    const f = fleet();
    f.w.items.delete(12);
    await f.ids();
    f.w.items.set(12, { bot: "Birch", status: "needs-you", event: "e12" });
    expect(await f.ids({ reuse: true })).toEqual([11, 12]);
    await f.adapter.fingerprint();
    f.w.items.delete(12);
    f.w.now += FLEET_REUSE_MS;
    expect(await f.ids({ reuse: true })).toEqual([11]);
    // The queue read before a poll lacks what the poll announces.
    f.w.items.set(12, { bot: "Birch", status: "needs-you", event: "e12" });
    await f.adapter.fingerprint();
    expect(await f.ids({ reuse: true })).toEqual([11, 12]);
    // A background poll does not read everything a page shows.
    await f.adapter.fingerprint({ light: true });
    f.w.items.delete(12);
    expect(await f.ids({ reuse: true })).toEqual([11]);
  });

  test("a read with a failed bot is not shared: the next request tries again", async () => {
    const f = fleet();
    f.w.fail = "--bot Birch";
    await f.adapter.fingerprint();
    expect((await f.adapter.fetchQueue({ reuse: true })).errors).toHaveLength(1);
    f.w.fail = "";
    expect(await f.ids({ reuse: true })).toEqual([11, 12]);
    f.w.fail = "item show 12";
    await f.adapter.fingerprint();
    expect((await f.adapter.fetchQueue({ reuse: true })).errors).toHaveLength(1);
    f.w.fail = "";
    expect((await f.adapter.fetchQueue({ reuse: true })).errors).toEqual([]);
  });
});

describe("what is newer than the poll stays on screen", () => {
  test("a read that failed in part is not followed by the older poll's list", async () => {
    const f = fleet();
    await f.adapter.fingerprint();
    f.w.items.set(13, { bot: "Atlas", status: "needs-you", event: "e13" });
    f.w.fail = "item show 12";
    expect(await f.ids()).toEqual([11, 13, 12]);
    f.w.fail = "";
    expect(await f.ids({ reuse: true })).toEqual([11, 13, 12]);
  });

  test("nor is a refresh by hand that overlapped the poll", async () => {
    const f = fleet();
    let go = () => {};
    f.w.slow = new Promise<void>((resolve) => { go = resolve; });
    const poll = f.adapter.fingerprint();
    await Bun.sleep(1);
    f.w.slow = null;
    f.w.items.set(13, { bot: "Atlas", status: "needs-you", event: "e13" });
    expect(await f.ids()).toEqual([11, 13, 12]);
    go();
    await poll;
    expect(await f.ids({ reuse: true })).toEqual([11, 13, 12]);
  });

  test("the age of a poll counts from its start, however slow Orca is", async () => {
    const f = fleet();
    let go = () => {};
    f.w.slow = new Promise<void>((resolve) => { go = resolve; });
    const poll = f.adapter.fingerprint();
    await Bun.sleep(1);
    f.w.slow = null;
    f.w.items.delete(12);
    f.w.now += FLEET_REUSE_MS;
    go();
    await poll;
    expect(await f.ids({ reuse: true })).toEqual([11]);
  });
});

describe("an item that left needs-you after the poll's list is no card", () => {
  const counts = async (f: ReturnType<typeof fleet>, o?: { reuse?: boolean }) => {
    const q = await f.adapter.fetchQueue(o);
    return [q.cards.map((c) => c.itemNumber), q.bots.map((b) => b.needsYou), q.awaitingBot];
  };

  test("answered here: it does not come back as another question, in no kind of read, and is not counted", async () => {
    const f = fleet();
    await f.ids();
    await f.answer(11);
    // The bot has not taken it up when the poll lists it, and has when the cards are opened.
    await f.adapter.fingerprint();
    f.w.items.get(11)!.status = "in-progress";
    expect(await counts(f, { reuse: true })).toEqual([[12], [0, 1], 0]);
    expect((await f.adapter.fetchBots()).map((b) => b.needsYou)).toEqual([0, 1]);
    expect(await counts(f, { reuse: true })).toEqual([[12], [0, 1], 0]);
    expect(await counts(f)).toEqual([[12], [0, 1], 0]);
  });

  test("handled elsewhere (the Orca app, another device), whatever it is now", async () => {
    for (const status of ["in-progress", "done", "someday"]) {
      const f = fleet();
      await f.adapter.fingerprint();
      f.w.items.get(11)!.status = status;
      expect([status, await counts(f, { reuse: true })]).toEqual([status, [[12], [0, 1], 0]]);
    }
  });

  test("also between the list and the cards of one read by hand", async () => {
    const f = fleet();
    let go = () => {};
    f.w.slow = new Promise<void>((resolve) => { go = resolve; });
    const read = counts(f);
    await Bun.sleep(1);
    f.w.items.get(11)!.status = "in-progress";
    go();
    expect(await read).toEqual([[12], [0, 1], 0]);
  });

  test("an Orca that does not say the status keeps its cards", async () => {
    for (const status of [undefined, "", " "]) {
      const f = fleet();
      await f.adapter.fingerprint();
      f.w.items.set(11, { bot: "Atlas", event: "e11", ...(status === undefined ? {} : { status }) });
      expect([status, await counts(f, { reuse: true })]).toEqual([status, [[11, 12], [1, 1], 0]]);
    }
  });

  test("an item that cannot be opened stays hidden once answered, with or without the ask id in the list", async () => {
    for (const bareLists of [false, true]) {
      const f = fleet();
      f.w.bareLists = bareLists;
      await f.ids();
      await f.answer(11);
      await f.adapter.fingerprint();
      f.w.fail = "item show 11";
      expect([bareLists, await f.ids({ reuse: true })]).toEqual([bareLists, [12]]);
      expect([bareLists, await f.ids()]).toEqual([bareLists, [12]]);
      // Seen to leave by one read, then the next one cannot open it and has only the old list.
      f.w.fail = "";
      await f.adapter.fingerprint();
      f.w.items.get(11)!.status = "in-progress";
      expect([bareLists, await f.ids({ reuse: true })]).toEqual([bareLists, [12]]);
      f.w.items.get(11)!.status = "needs-you";
      await f.adapter.fingerprint();
      f.w.fail = "item show 11";
      expect([bareLists, await f.ids({ reuse: true })]).toEqual([bareLists, [12]]);
      // The guard still ends with its time.
      f.w.now += SENT_TTL_MS;
      expect([bareLists, await f.ids()]).toEqual([bareLists, [11, 12]]);
    }
  });

  test("the bot asks again: a new card, with or without an ask id, however the leaving was seen", async () => {
    for (const event of ["e11-next", null]) {
      for (const seen of ["list", "item", "history"] as const) {
        const f = fleet();
        f.w.history.set(11, [{ id: "e11", kind: "commented" }]);
        await f.ids();
        await f.answer(11);
        if (seen === "history") f.w.history.get(11)!.push({ id: "s1", kind: "status", data: { from: "needs-you", to: "in-progress" } }, { id: "s2", kind: "status", data: { from: "in-progress", to: "needs-you" } });
        else {
          if (seen === "item") await f.adapter.fingerprint();
          f.w.items.get(11)!.status = "in-progress";
          expect(await f.ids({ reuse: true })).toEqual([12]);
        }
        f.w.items.set(11, { bot: "Atlas", status: "needs-you", event });
        const q = await f.adapter.fetchQueue();
        expect([seen, q.cards.map((c) => [c.itemNumber, c.eventId]), q.awaitingBot]).toEqual([seen, [[11, event ?? undefined], [12, "e12"]], 0]);
      }
    }
  });

  test("an ask settled by an action here, also before a restart: hidden for good, and without its id as after a send", async () => {
    const f = fleet();
    f.w.bareLists = true;
    f.adapter.restoreAction("orca:Atlas:11", "e11", f.w.now);
    expect(await counts(f)).toEqual([[12], [1, 1], 0]);
    f.w.fail = "item show 11";
    expect(await counts(f)).toEqual([[12], [1, 1], 0]);
    f.w.now += SENT_TTL_MS;
    expect(await f.ids()).toEqual([11, 12]);
    f.w.fail = "";
    expect(await f.ids()).toEqual([12]);
    // Back in needs-you without an ask id: something new.
    f.adapter.restoreAction("orca:Atlas:11", "e11", f.w.now);
    f.w.items.get(11)!.status = "in-progress";
    await f.ids();
    f.w.items.set(11, { bot: "Atlas", status: "needs-you", event: null });
    expect(await f.ids()).toEqual([11, 12]);
  });

  test("a question without an ask id, answered, then one with an id: new only when it came after the answer", async () => {
    const f = fleet();
    f.w.items.get(11)!.event = null;
    f.w.history.set(11, [{ id: "h1", kind: "commented" }]);
    await f.ids();
    await f.answer(11);
    expect(await f.ids()).toEqual([12]);
    const ask = { ask: { context: "", questions: [{ prompt: "次は？", options: [{ label: "A" }, { label: "B" }] }] } };
    f.w.items.get(11)!.event = "e11-next";
    f.w.history.get(11)!.push({ id: "e11-next", kind: "commented", data: ask });
    expect(await f.ids()).toEqual([11, 12]);
  });
});

describe("an answer from here is never undone by an older read", () => {
  test("a poll that ran while the answer was on its way answers nobody after it", async () => {
    const f = fleet();
    await f.ids();
    let go = () => {};
    f.w.slowSend = new Promise<void>((resolve) => { go = resolve; });
    const sending = f.answer(11);
    while (!f.w.calls.at(-1)!.startsWith("orchestration send")) await Bun.sleep(1);
    await f.adapter.fingerprint();
    go();
    await sending;
    f.w.items.set(13, { bot: "Birch", status: "needs-you", event: "e13" });
    expect(await f.ids({ reuse: true })).toEqual([12, 13]);
  });

  test("the answered card is gone at once and the next request reads Orca", async () => {
    const f = fleet();
    await f.adapter.fingerprint();
    await f.ids({ reuse: true });
    await f.answer(11);
    f.w.calls.length = 0;
    expect(await f.ids({ reuse: true })).toEqual([12]);
    expect(f.w.calls[0]).toBe("bot list --json");
  });

  test("a poll or a queue read that began before the answer answers nobody after it", async () => {
    for (const kind of ["poll", "queue"] as const) {
      const f = fleet();
      await f.adapter.fingerprint();
      await f.ids({ reuse: true });
      let go = () => {};
      f.w.slow = new Promise<void>((resolve) => { go = resolve; });
      const old = kind === "poll" ? f.adapter.fingerprint() : f.adapter.fetchQueue();
      await Bun.sleep(1);
      f.w.slow = null;
      await f.answer(11);
      // The bot takes the item up, then asks something new under it: only a new read can know that.
      f.w.items.set(11, { bot: "Atlas", status: "needs-you", event: "e11-next" });
      f.w.items.set(14, { bot: "Birch", status: "needs-you", event: "e14" });
      go();
      await old;
      const q = await f.adapter.fetchQueue({ reuse: true });
      expect([kind, q.cards.map((c) => c.eventId)]).toEqual([kind, ["e11-next", "e12", "e14"]]);
    }
  });

  test("a send that fails or stays unknown also ends the reuse", async () => {
    const f = fleet();
    await f.adapter.fingerprint();
    await f.ids({ reuse: true });
    f.w.fail = "orchestration send";
    await expect(f.answer(11)).rejects.toBeInstanceOf(DispatchError);
    expect(await f.count(() => f.ids({ reuse: true }))).toBeGreaterThan(4);
  });
});

test("over HTTP: only `reuse=1`, and a summary right after a poll's news, share that poll; the owner's actions end it", async () => {
  const f = fleet();
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "orca", publicUrl: null, lexiconPath: null, ssePollMs: 300,
    historyStorePath: null, inboxStorePath: null, adapterOptions: { from: "t", now: () => f.w.now }, runner: f.runner, log: () => {},
  });
  const call = (path: string, init: RequestInit = {}) => app.fetch(new Request("http://127.0.0.1" + path, { ...init, headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "x-swipedeck-token": app.token, "content-type": "application/json" } }));
  try {
    // A poll that found nothing new: a summary now is the owner's own (the widget's refresh button).
    await app.adapter.fingerprint();
    expect(await f.count(() => call("/api/summary"))).toBeGreaterThan(4);
    const reader = (await call("/api/events")).body!.getReader();
    const news = async () => { while (!new TextDecoder().decode((await reader.read()).value).includes("queue_changed")); };
    await Bun.sleep(100);
    f.w.items.set(13, { bot: "Atlas", status: "needs-you", event: "e13" });
    await news();
    await call("/api/queue?mode=live&reuse=1");
    expect(await f.count(() => call("/api/summary"))).toBe(0);
    expect(await f.count(() => call("/api/queue?mode=live&reuse=1"))).toBe(0);
    expect(await f.count(() => call("/api/queue?mode=live"))).toBeGreaterThan(4);
    f.w.items.set(14, { bot: "Atlas", status: "needs-you", event: "e14" });
    await news();
    await call("/api/question-gate", { method: "PUT", body: JSON.stringify({ enabled: false }) });
    expect(await f.count(() => call("/api/summary"))).toBeGreaterThan(4);
    // #11 is answered, the poll still lists it, then the bot takes it up: gone from the cards and the count.
    await call("/api/queue?mode=live");
    const sent = await call("/api/decide", { method: "POST", body: JSON.stringify({ cardId: "orca:Atlas:11", botName: "Atlas", itemNumber: 11, mode: "live", confirmLive: true, direction: "right" }) });
    expect(sent.status).toBe(200);
    f.w.items.delete(14);
    await news();
    f.w.items.get(11)!.status = "in-progress";
    const summary = await (await call("/api/summary")).json() as { pendingCount: number; pending: { cards: Array<{ id: string }> } };
    expect([summary.pendingCount, summary.pending.cards.map((c) => c.id).sort()]).toEqual([2, ["orca:Atlas:13", "orca:Birch:12"]]);
    const queue = await (await call("/api/queue?mode=live&reuse=1")).json() as { cards: Array<{ itemNumber: number }> };
    expect(queue.cards.map((c) => c.itemNumber).sort()).toEqual([12, 13]);
  } finally {
    app.events.closeAll();
    app.chatUnread.dispose();
  }
});
