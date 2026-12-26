// A message whose reply is never found stays "accepted" for good (#568). It is looked for at full pace for
// an hour, then ever more rarely, while news Orca reports in that chat is still picked up on the next poll.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OrcaChats } from "../../src/server/agent-channels";
import { ChatLog } from "../../src/server/chat-log";
import { ChatReadStore, ChatUnreadService } from "../../src/server/chat-unread";
import { OrcaAdapter, type RunResult } from "../../src/server/orca-adapter";
import { nextPollDelayMs, POLL_ACTIVE_MS, POLL_IDLE_MS } from "../../src/shared/agent-chat";

const S = 1000, MIN = 60 * S, H = 60 * MIN;
const chatKeyOf = (...parts: string[]) => createHash("sha256").update(JSON.stringify(["orca", ...parts])).digest("hex").slice(0, 32);
const start = Date.now();

/** One bot, one chat, one message sent `ageMs` ago; `poll()` is one 10 s cycle of an open deck. */
function deck(ageMs: number, opts: { background?: boolean } = {}) {
  const w = {
    now: start, updatedAt: start - ageMs, state: "done", entries: [] as Array<Record<string, unknown>>,
    calls: [] as string[], readFails: false, changes: 0,
  };
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const runner = async (args: string[]): Promise<RunResult> => {
    const kind = args.slice(0, 2).join(" ");
    w.calls.push(kind);
    if (kind === "bot list") return ok({ bots: [{ id: "b1", name: "Atlas" }] });
    if (kind === "bot chats") return ok({ chats: [{ id: "c1", title: "Home", home: true }] });
    if (kind === "worktree ps") return ok({ worktrees: [{ bot: "Atlas", botHome: true, agents: [{ orcaSessionId: "c1", state: w.state, updatedAt: w.updatedAt }] }] });
    if (kind === "agent read") return w.readFails ? { code: 1, stdout: "", stderr: "" } : ok({ orcaSessionId: "c1", kind: "chat", state: "done", entries: w.entries });
    return ok({ items: [], counts: {} });
  };
  const now = () => w.now;
  const adapter = new OrcaAdapter(runner, () => null, { now, from: "t" });
  const orca = new OrcaChats(adapter, runner, null, { now });
  const log = new ChatLog(null);
  const channel = chatKeyOf("b1", "Atlas", "c1");
  log.save({ id: "m1", agent: "Atlas", channel, text: "進捗を教えて", at: start - ageMs, role: "owner", title: "Home", source: "orca", status: "accepted", transport: "agent", priorMatches: 0 });
  const service = () => new ChatUnreadService({ log, readStore: new ChatReadStore(null), orca, now, syncCooldownMs: 0, onChanged: () => { w.changes++; } });
  let unread = service();
  const reads = () => w.calls.filter((c) => c === "agent read").length;
  return {
    w, reads, log,
    unread: () => unread.summary().totalUnread,
    restart: () => { unread = service(); },
    async poll() {
      await adapter.fingerprint(opts.background ? { light: true } : {});
      await unread.syncPendingOrca();
      w.now += 10 * S;
    },
    /** Checks of the chat over `ms` of polling. */
    async over(ms: number) {
      const before = reads();
      for (let t = 0; t < ms; t += 10 * S) await this.poll();
      return reads() - before;
    },
    answer() {
      w.entries = [{ kind: "message", role: "user", text: "進捗を教えて" }, { kind: "message", role: "assistant", text: "終わりました。" }];
      w.updatedAt = w.now;
    },
  };
}

describe("how often a waiting message is looked for", () => {
  test("every poll in the first hour, once a minute after it, every 10 minutes after a day", async () => {
    expect(await deck(5 * MIN).over(10 * MIN)).toBe(60);
    expect(await deck(2 * H).over(10 * MIN)).toBe(10);
    expect(await deck(30 * H).over(60 * MIN)).toBe(6);
  });

  test("the pace follows the send time, so a restart does not start the hour again", async () => {
    const d = deck(30 * H);
    await d.over(MIN);
    d.restart();
    expect(await d.over(10 * MIN)).toBe(1);
    // Passing the hour while the server runs slows it down too.
    const young = deck(H - MIN);
    expect(await young.over(MIN)).toBe(6);
    expect(await young.over(10 * MIN)).toBeLessThanOrEqual(11);
  });

  test("a reply that comes hours or days later is unread on the next poll while a page is open", async () => {
    for (const age of [3 * H, 80 * H]) {
      const d = deck(age);
      await d.over(MIN);
      expect([age, d.unread(), d.w.changes]).toEqual([age, 0, 0]);
      d.answer();
      await d.poll();
      expect([age, d.unread(), d.w.changes, d.log.find("m1")!.status]).toEqual([age, 1, 1, "received"]);
    }
  });

  test("with no page open the reply is found at the slower pace", async () => {
    const late = deck(3 * H, { background: true });
    await late.over(MIN);
    late.answer();
    await late.over(MIN);
    expect(late.unread()).toBe(1);
    const old = deck(80 * H, { background: true });
    await old.over(MIN);
    old.answer();
    await old.over(10 * MIN);
    expect(old.unread()).toBe(1);
  });

  test("a check that fails is tried again at once, but not for ever", async () => {
    const d = deck(80 * H);
    await d.over(MIN);
    d.answer();
    d.w.readFails = true;
    await d.poll();
    d.w.readFails = false;
    await d.poll();
    expect(d.unread()).toBe(1);
    const broken = deck(80 * H);
    broken.w.readFails = true;
    expect(await broken.over(20 * MIN)).toBeLessThanOrEqual(24);
  });

  test("the open chat goes back to its usual pace once only old messages wait", () => {
    const thread = (...ages: number[]) => ({
      channels: [{ key: "k", source: "orca" as const, title: "Home", home: true, state: "open" as const }], selected: "k",
      messages: ages.map((age, i) => ({ id: String(i), role: "owner" as const, text: "x", at: start - age, status: "accepted" as const })),
    });
    expect(nextPollDelayMs(thread(2 * H, 80 * H), start)).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs(thread(2 * H, 59 * MIN), start)).toBe(POLL_ACTIVE_MS);
    expect(nextPollDelayMs({ ...thread(2 * H), working: true }, start)).toBe(POLL_ACTIVE_MS);
  });
});
