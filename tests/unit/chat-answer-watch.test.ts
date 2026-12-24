// A bot's report after a card answer gets the unread mark (the XBR report).
// The owner answered XBR's card in SWIPEDECK; XBR then wrote its report in the chat, yet the rail showed
// no unread mark, so the owner thought XBR had not reported. The cause: the background sync only looked
// at chats where an owner message sent from here was still `accepted`. A card answer goes to the bot as
// Orca mail, so no owner message waits in the chat, and the report after the mail was only placed when
// the owner opened the chat (marking it read at once). Chats the owner wrote in often (Forge) happened to
// be synced, which is why the mark showed there.
//
// Now each card answer (decision, multi-select, comment, 分からん) starts a short watch of that bot's
// chats. These tests use a fake Orca CLI only (never the real one) and a temporary data directory.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp, startServer, type App } from "../../src/server/index";
import { extractAgentTurns, newReplies, type RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { ChatLog, type ChatRow } from "../../src/server/chat-log";
import { ANSWER_WATCH_INTERVALS_MS, ANSWER_WATCH_WINDOW_MS } from "../../src/server/chat-unread";
import type { RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { payloadTarget, snapshotOf } from "../../src/client/target";
import { ORCA_PREVIEW_CHARS, ORCA_RESUME_PROMPT } from "../../src/shared/agent-chat";
import type { ChatUnreadSummary } from "../../src/shared/chat-unread";
import type { Card } from "../../src/shared/types";

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
const bot = (text: string): RawAgentReadEntry => ({ kind: "message", role: "assistant", text });
const mail = () => user("──── From: swipedeck (handoff) ────\nSubject: 回答");
const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

const AGENT = "XBR";
const BOT_ID = "xbr-1";
const CHAT = "chat-home";
const CHANNEL = digest("orca", BOT_ID, AGENT, CHAT);
const ORIGIN = "http://127.0.0.1:4177";
const MIN = 60_000;

const EARLIER = "朝の確認はどうなった？";
const EARLIER_REPLY = "朝の確認は終わっています。";
const REPORT = "回答ありがとうございます。A 案で進め、設定を更新しました。";

type Kind = "decide" | "multi" | "comment" | "clarify";
const ITEM: Record<Kind, number> = { decide: 7, multi: 8, comment: 9, clarify: 10 };

function rawItem(n: number) {
  const question = n === ITEM.multi
    ? { eventId: `ev-${n}`, text: "入れる機能は？", decisions: [{ question: "入れる機能は？", replies: [{ label: "同期" }, { label: "共有" }, { label: "タグ" }], multi: true }] }
    : { eventId: `ev-${n}`, text: "この方針で進めますか？", decisions: [] };
  return { number: n, title: `確認 #${n}`, status: "needs_you", owner: { name: AGENT }, question };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

/** A data directory where the owner once chatted with XBR from SWIPEDECK (one message, answered). */
function dataDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-answer-watch-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const T = Date.now() - 60 * MIN;
  const owner: ChatRow = {
    id: randomUUID(), role: "owner", agent: AGENT, channel: CHANNEL, title: "Home", source: "orca", transport: "agent",
    text: EARLIER, at: T, status: "received", priorMatches: 0,
  };
  const reply: ChatRow = {
    id: digest("agent-reply", CHANNEL, owner.id), role: "agent", agent: AGENT, channel: CHANNEL, title: "Home", source: "orca",
    replyTo: owner.id, text: EARLIER_REPLY, at: T + 20_000, status: "received", replySpan: { from: 0, count: 1 },
  };
  writeFileSync(join(dir, "history.json.messages"), JSON.stringify({ v: 1, rows: [owner, reply] }) + "\n", { mode: 0o600 });
  // Already read: only what comes after the card answer is new.
  writeFileSync(join(dir, "chat-read-state.json"), JSON.stringify({ v: 1, readAt: { [CHANNEL]: T + 30_000 } }) + "\n", { mode: 0o600 });
  return dir;
}

/** The fake Orca: XBR's home chat (its journal and Orca's latest-reply preview) and its open cards. */
function orca() {
  return {
    journal: [user(EARLIER), bot(EARLIER_REPLY)] as RawAgentReadEntry[],
    state: "done",
    lastSaid: EARLIER_REPLY,
    lastActivityAt: Date.now() - 59 * MIN,
    calls: [] as string[][],
    /** CLI commands that fail (exit 1) while listed here. */
    failing: new Set<string>(),
    /** No bot of that name any more (it was removed in Orca). */
    gone: false,
    /** Milliseconds the next `bot chats` call takes (an Orca that is slow to answer). */
    slowChatsOnce: 0,
    /** Runs when a card answer reaches Orca (`orchestration send`). */
    onSend: null as null | (() => void),
    /** Bots other than XBR (name -> id), each with the same home chat. */
    others: {} as Record<string, string>,
    /** Orca's `lastAsked`: the latest message the bot was given (a prompt or a mail notice), flattened. */
    lastAsked() {
      const last = [...this.journal].reverse().find((e) => e.kind === "message" && e.role === "user");
      return (last?.text ?? "").replace(/[\x00-\x1F\x7F]/g, " ").trim();
    },
    /** A reply of the bot with nothing new told to it first. */
    say(text: string) {
      this.journal.push(bot(text));
      this.lastSaid = text;
      this.touch();
    },
    touch() {
      this.lastActivityAt = Math.max(Date.now(), this.lastActivityAt + 1);
    },
    /** The bot writes its report in the chat after the card answer reached it as Orca mail. */
    report(text = REPORT, opts: { tools?: number } = {}) {
      this.journal.push(mail());
      this.toolRuns(opts.tools ?? 0);
      this.journal.push(bot(text));
      this.lastSaid = text;
      this.touch();
    },
    /**
     * Tool runs count toward `agent read --limit` like any other entry. `bare`: like the real `agent read`,
     * only the tool's name, so runs of the same tool look alike.
     */
    toolRuns(n: number, opts: { bare?: boolean } = {}) {
      for (let i = 0; i < n; i++) {
        this.journal.push((opts.bare ? { kind: "tool", name: "Bash" } : { kind: "tool", name: "Bash", text: `step ${this.journal.length}` }) as RawAgentReadEntry);
      }
    },
    /** Someone asks the bot something from Orca's own screen (not from SWIPEDECK). */
    desktop(prompt: string, reply: string) {
      this.journal.push(user(prompt), bot(reply));
      this.lastSaid = reply;
      this.touch();
    },
    count(cmd: "bot chats" | "bot list" | "agent read" | "orchestration send") {
      return this.calls.filter((c) => c.slice(0, 2).join(" ") === cmd).length;
    },
  };
}
type Orca = ReturnType<typeof orca>;

function start(dir: string, fake: Orca, clock: { now: number }) {
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const app: App = createApp({
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    lexiconPath: join(dir, "LEXICON.md"),
    historyStorePath: join(dir, "history.json"),
    inboxStorePath: null,
    demoMode: false,
    liveEnabled: true,
    providers: "orca",
    chatCacheTtlMs: 0,
    chatUnreadSyncCooldownMs: 0,
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
    chatAnswerWatch: {
      now: () => clock.now,
      setTimer: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => {
        (t as { cleared: boolean }).cleared = true;
      },
    },
    runner: async (args) => {
      fake.calls.push(args);
      const cmd = args.slice(0, 2).join(" ");
      if (fake.failing.has(cmd)) return { code: 1, stdout: "", stderr: "orca: unavailable" };
      if (cmd === "bot list") {
        const others = Object.entries(fake.others).map(([name, id]) => ({ id, name, paused: false }));
        return ok({ bots: fake.gone ? others : [{ id: BOT_ID, name: AGENT, paused: false }, ...others] });
      }
      if (cmd === "bot chats") {
        if (fake.slowChatsOnce) {
          const ms = fake.slowChatsOnce;
          fake.slowChatsOnce = 0;
          await Bun.sleep(ms);
        }
        const name = args[args.indexOf("--bot") + 1]!;
        return ok({ bot: name, chats: [{ id: CHAT, title: "Home", home: true, lastAsked: fake.lastAsked(), lastSaid: fake.lastSaid, lastActivityAt: fake.lastActivityAt }] });
      }
      if (cmd === "bot item") {
        if (args[2] === "list") {
          const wanted = args.join(" ").includes("needs-you");
          return ok({ items: wanted ? Object.values(ITEM).map(rawItem) : [], counts: {} });
        }
        return ok({ item: rawItem(Number(args[3])), events: [] });
      }
      if (cmd === "agent read") {
        // Like Orca: only the latest `--limit` entries (tool runs included), `limited` when cut.
        const limit = Number(args[args.indexOf("--limit") + 1]);
        const entries = fake.journal.slice(-limit);
        return ok({ orcaSessionId: args[2], kind: "chat", state: fake.state, limited: entries.length < fake.journal.length, entries });
      }
      if (cmd === "orchestration send") {
        fake.onSend?.();
        return ok({});
      }
      throw new Error("unexpected CLI: " + args.join(" "));
    },
  });
  cleanups.push(() => app.chatUnread.dispose());
  const headers = { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": app.token };
  const post = async (path: string, body: unknown) => app.fetch(new Request(ORIGIN + path, { method: "POST", headers, body: JSON.stringify(body) }));
  const unread = async () =>
    (await (await app.fetch(new Request(ORIGIN + "/api/agent/unread", { headers }))).json()) as ChatUnreadSummary;
  const card = async (n: number): Promise<Card> => {
    const res = await app.fetch(new Request(`${ORIGIN}/api/queue?mode=live`, { headers }));
    const found = ((await res.json()) as { cards: Card[] }).cards.find((c) => c.itemNumber === n);
    expect(found).toBeDefined();
    return found!;
  };
  /** Answers XBR's card the way the deck does for each kind. */
  const answer = async (kind: Kind) => {
    const target = payloadTarget(snapshotOf(await card(ITEM[kind])));
    const live = { mode: "live", confirmLive: true, requestId: randomUUID() };
    const res = kind === "decide" ? await post("/api/decide", { ...target, direction: "right", ...live })
      : kind === "multi" ? await post("/api/decide", { ...target, answers: [{ q: 0, options: [0, 2] }], ...live })
      : kind === "comment" ? await post("/api/comment", { ...target, text: "A 案で進めてください", chips: [], ...live })
      : await post("/api/clarify", { ...target, reason: "visual", unknownTerms: [], ...live });
    expect(res.status).toBe(200);
  };
  /** Moves the clock to the next due check and runs it (what the watch timer does). */
  const nextCheck = async () => {
    const next = Math.min(...app.chatUnread.watching().map((w) => w.nextAt));
    clock.now = Math.max(clock.now, next);
    const watches = app.chatUnread as unknown as { runWatches?: () => Promise<unknown> };
    await (watches.runWatches ? watches.runWatches() : app.chatUnread.syncPendingOrca());
  };
  const liveTimers = () => timers.filter((t) => !t.cleared);
  const ledger = () => new ChatLog(join(dir, "history.json.messages")).forChannel(CHANNEL);
  const thread = async () => {
    const res = await app.fetch(new Request(ORIGIN + "/api/agent/thread", { method: "POST", headers, body: JSON.stringify({ agent: AGENT, channel: CHANNEL }) }));
    expect(res.status).toBe(200);
    return (await res.json()) as { messages: Array<{ role: string; text: string }> };
  };
  const reports = (text = REPORT) => ledger().filter((r) => r.role === "agent" && r.text.includes(text));
  return { app, answer, unread, nextCheck, liveTimers, ledger, thread, reports };
}

describe("the bot's report after a card answer gets the unread mark", () => {
  for (const kind of ["decide", "multi", "comment", "clarify"] as const) {
    test(`${kind}: the report after Orca mail is placed and marked unread without opening the chat`, async () => {
      const dir = dataDir();
      const fake = orca();
      const clock = { now: Date.now() };
      const s = start(dir, fake, clock);
      expect((await s.unread()).totalUnread).toBe(0);

      await s.answer(kind);
      expect(fake.count("orchestration send")).toBe(1);
      // One watch of XBR, first check one gap after the answer, on a timer.
      expect(s.app.chatUnread.watching()).toEqual([
        { agent: AGENT, until: clock.now + ANSWER_WATCH_WINDOW_MS, nextAt: clock.now + ANSWER_WATCH_INTERVALS_MS[0]! },
      ]);
      expect(s.liveTimers().map((t) => t.ms)).toEqual([ANSWER_WATCH_INTERVALS_MS[0]!]);

      fake.report();
      await s.nextCheck();
      const summary = await s.unread();
      expect(summary.totalUnread).toBe(1);
      expect(summary.byAgent[AGENT]?.unreadChannels).toEqual([CHANNEL]);
      const report = s.ledger().filter((r) => r.text === REPORT);
      expect(report).toHaveLength(1);
      expect(report[0]!.role).toBe("agent");

      // Later checks never place the same reply again, and the mark stays one.
      for (let i = 0; i < 3; i++) await s.nextCheck();
      expect(s.ledger().filter((r) => r.text === REPORT)).toHaveLength(1);
      expect((await s.unread()).totalUnread).toBe(1);
      // Opening the chat reads it; the report is not new again.
      const opened = await s.app.fetch(new Request(ORIGIN + "/api/agent/thread", {
        method: "POST",
        headers: { host: "127.0.0.1:4177", origin: ORIGIN, "content-type": "application/json", "x-swipedeck-token": s.app.token },
        body: JSON.stringify({ agent: AGENT, channel: CHANNEL }),
      }));
      expect(opened.status).toBe(200);
      expect((await s.unread()).totalUnread).toBe(0);
      await s.nextCheck();
      expect((await s.unread()).totalUnread).toBe(0);
    });
  }

  test("the watch timer itself runs the check and arms the next one", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report();
    const [timer] = s.liveTimers();
    clock.now += timer!.ms;
    timer!.cleared = true; // fired
    timer!.fn();
    for (let i = 0; i < 50 && s.liveTimers().length < 1; i++) await Bun.sleep(5);
    for (let i = 0; i < 50 && (await s.unread()).totalUnread < 1; i++) await Bun.sleep(5);
    expect((await s.unread()).totalUnread).toBe(1);
    expect(s.liveTimers().map((t) => t.ms)).toEqual([ANSWER_WATCH_INTERVALS_MS[1]!]);
  });

  test("a report long after the answer (12 min) is still caught, within one gap", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("comment");
    const answeredAt = clock.now;
    while (clock.now < answeredAt + 12 * MIN) await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    fake.report();
    const reportedAt = clock.now;
    await s.nextCheck();
    expect(clock.now - reportedAt).toBeLessThanOrEqual(Math.max(...ANSWER_WATCH_INTERVALS_MS));
    expect((await s.unread()).totalUnread).toBe(1);
  });
});

describe("the watch stays cheap", () => {
  test("a whole window with no reply costs 18 `bot chats` calls, no journal read, then nothing", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.calls.length = 0;
    const answeredAt = clock.now;
    let checks = 0;
    while (s.app.chatUnread.watching().length) {
      await s.nextCheck();
      checks++;
    }
    // 10, 30, 70, 150 s, then every 120 s to 28:30, and a last check at 30:00.
    expect(checks).toBe(18);
    expect(clock.now - answeredAt).toBe(ANSWER_WATCH_WINDOW_MS);
    expect(fake.count("bot chats")).toBe(18);
    // `bot list` only when its 8 s cache ran out: at most one more call per check.
    expect(fake.count("bot list")).toBeLessThanOrEqual(18);
    expect(fake.count("agent read")).toBe(0);
    expect(s.liveTimers()).toEqual([]);
    // After the window: an unread check makes no Orca call at all.
    fake.calls.length = 0;
    fake.report();
    clock.now += 10 * MIN;
    expect((await s.unread()).totalUnread).toBe(0);
    expect(fake.calls).toEqual([]);
  });

  test("answers to the same bot share one watch (one check per due time, not one per answer)", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    await s.answer("comment");
    await s.answer("multi");
    expect(s.app.chatUnread.watching()).toHaveLength(1);
    expect(s.liveTimers()).toHaveLength(1);
    fake.calls.length = 0;
    while (s.app.chatUnread.watching().length) await s.nextCheck();
    expect(fake.count("bot chats")).toBe(18);
  });

  test("a new reply is read from the journal once, not at every check", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report();
    fake.calls.length = 0;
    while (s.app.chatUnread.watching().length) await s.nextCheck();
    expect(fake.count("agent read")).toBe(1);
    expect((await s.unread()).totalUnread).toBe(1);
  });

  test("a bot the owner never chatted with from SWIPEDECK costs no CLI call (nothing could be placed)", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "sd-answer-watch-empty-")));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dir, fake, clock);
    await s.answer("decide");
    fake.calls.length = 0;
    while (s.app.chatUnread.watching().length) await s.nextCheck();
    expect(fake.calls).toEqual([]);
  });
});

describe("a restart does not lose the watch", () => {
  test("an answer 5 minutes before the restart is watched again (checked at once); one past the window is not", async () => {
    const dir = dataDir();
    const fake = orca();
    const clock = { now: Date.now() };
    const first = start(dir, fake, clock);
    await first.answer("decide");
    first.app.chatUnread.dispose();

    // The server restarts 5 minutes later; the report came while it was down.
    clock.now += 5 * MIN;
    fake.report();
    const second = start(dir, fake, clock);
    const [w] = second.app.chatUnread.watching();
    expect(w?.agent).toBe(AGENT);
    expect(w!.nextAt).toBe(clock.now);
    expect(w!.until).toBeGreaterThan(clock.now + 24 * MIN);
    await second.nextCheck();
    expect((await second.unread()).totalUnread).toBe(1);
    expect(second.ledger().filter((r) => r.text === REPORT)).toHaveLength(1);

    // Another restart places nothing twice.
    second.app.chatUnread.dispose();
    const third = start(dir, fake, clock);
    await third.nextCheck();
    expect(third.ledger().filter((r) => r.text === REPORT)).toHaveLength(1);
    expect((await third.unread()).totalUnread).toBe(1);

    // A restart after the window: no watch, no call.
    third.app.chatUnread.dispose();
    clock.now += ANSWER_WATCH_WINDOW_MS;
    const late = start(dir, fake, clock);
    expect(late.app.chatUnread.watching()).toEqual([]);
    expect(late.liveTimers()).toEqual([]);
  });
});

describe("the report gets the unread mark even when sync cannot place it under the owner's message (audit P1)", () => {
  test("the owner's last message from SWIPEDECK left `agent read --limit 100` (a long run of tool use)", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report(REPORT, { tools: 110 });
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
    expect(s.reports()).toHaveLength(1);
    // More checks, a restart-free reread and opening the chat never add it twice.
    for (let i = 0; i < 3; i++) await s.nextCheck();
    expect(s.reports()).toHaveLength(1);
    expect((await s.thread()).messages.filter((m) => m.text.includes(REPORT))).toHaveLength(1);
    expect((await s.unread()).totalUnread).toBe(0);
  });

  test("someone asked the bot something from Orca's own screen after the owner's message", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    fake.desktop("PC から: ログを整理して", "ログを整理しました。");
    await s.answer("comment");
    fake.report();
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
    expect(s.reports()).toHaveLength(1);
    // The reply to the request from Orca's screen is not the owner's thread: never imported.
    expect(s.ledger().some((r) => r.text.includes("ログを整理しました"))).toBe(false);
    await s.nextCheck();
    expect(s.reports()).toHaveLength(1);
  });

  test("a second report of the same words is new again (audit P2-3), placed or not", async () => {
    for (const tools of [0, 110]) {
      const fake = orca();
      const clock = { now: Date.now() };
      const s = start(dataDir(), fake, clock);
      await s.answer("decide");
      fake.report("対応しました。", { tools });
      await s.nextCheck();
      expect((await s.unread()).totalUnread).toBe(1);
      fake.report("対応しました。", { tools });
      await s.nextCheck();
      expect((await s.unread()).totalUnread).toBe(2);
      await s.nextCheck();
      expect((await s.unread()).totalUnread).toBe(2);
    }
  });

  test("a report to the first answer that comes just before a second answer is not lost", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    await s.nextCheck();
    fake.report(REPORT, { tools: 110 });
    await s.answer("comment");
    expect((await s.unread()).totalUnread).toBe(1);
    await s.nextCheck();
    expect(s.reports()).toHaveLength(1);
  });

  test("a preview ahead of the journal is looked up again, not given up (audit P2-1)", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    // Orca's preview already shows the report; the journal does not have it yet.
    fake.lastSaid = REPORT;
    fake.touch();
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    fake.journal.push(mail(), bot(REPORT));
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
    expect((await s.thread()).messages.filter((m) => m.text === REPORT)).toHaveLength(1);
  });

  test("a reply still being written is not frozen half-way (audit P2-6)", async () => {
    for (const tools of [0, 110]) {
      const fake = orca();
      const clock = { now: Date.now() };
      const s = start(dataDir(), fake, clock);
      await s.answer("decide");
      fake.state = "working";
      fake.report("回答ありがとうございます。A 案で", { tools });
      await s.nextCheck();
      fake.journal[fake.journal.length - 1] = bot(REPORT);
      fake.lastSaid = REPORT;
      fake.state = "done";
      fake.touch();
      await s.nextCheck();
      expect(s.ledger().filter((r) => r.role === "agent" && r.text.startsWith("回答ありがとうございます。A 案で")).map((r) => r.text)).toEqual([REPORT]);
      expect((await s.unread()).totalUnread).toBe(1);
    }
  });
});

describe("the watch never slows the deck or outlives its use (audit P2-4, P2-5, P2-7)", () => {
  test("the deck's unread check and the live stream poll never wait on a watch check", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report();
    clock.now += 60_000; // the watch is due
    fake.calls.length = 0;
    expect((await s.unread()).totalUnread).toBe(0);
    await s.app.chatUnread.syncPendingOrca();
    expect(fake.calls).toEqual([]);
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
  });

  test("a failed last check is tried again instead of ending the watch", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    const until = s.app.chatUnread.watching()[0]!.until;
    // Up to the last check of the window.
    while (s.app.chatUnread.watching()[0]!.nextAt < until) await s.nextCheck();
    fake.report();
    fake.failing.add("bot chats");
    while (s.app.chatUnread.watching().length && clock.now <= until) await s.nextCheck();
    expect(s.app.chatUnread.watching()).toHaveLength(1);
    fake.failing.clear();
    while (s.app.chatUnread.watching().length) await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
  });

  test("no journal read without new activity, even with a message whose delivery is unknown", async () => {
    const dir = dataDir();
    const rows = JSON.parse(readFileSync(join(dir, "history.json.messages"), "utf8")) as { rows: ChatRow[] };
    rows.rows[0]!.status = "unknown";
    writeFileSync(join(dir, "history.json.messages"), JSON.stringify(rows) + "\n", { mode: 0o600 });
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dir, fake, clock);
    await s.answer("decide");
    const reads = fake.count("agent read");
    while (s.app.chatUnread.watching().length) await s.nextCheck();
    expect(fake.count("agent read")).toBe(reads);
  });

  test("a bot removed from Orca ends its watch at the next check", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.gone = true;
    s.app.adapter.invalidateBotsCache();
    await s.nextCheck();
    expect(s.app.chatUnread.watching()).toEqual([]);
  });
});

test("stopping the server stops the watch (audit P2-7)", async () => {
  const dir = dataDir();
  const timers: Array<{ cleared: boolean }> = [];
  const { app, server } = startServer({
    port: 0,
    publicDir: resolve(import.meta.dir, "../../public"),
    mediaPolicy: buildMediaPolicy({ roots: [dir] }),
    allowedHosts: buildAllowedHosts(""),
    token: "x".repeat(43),
    lexiconPath: join(dir, "LEXICON.md"),
    historyStorePath: join(dir, "history.json"),
    inboxStorePath: null,
    demoMode: false,
    liveEnabled: true,
    providers: "orca",
    log: () => {},
    botAvatars: new BotAvatars({ botsDir: join(dir, "no-bots"), assetsDir: join(dir, "no-assets") }),
    chatAnswerWatch: {
      setTimer: () => {
        const t = { cleared: false };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => {
        (t as { cleared: boolean }).cleared = true;
      },
    },
    runner: async () => ok({ bots: [] }),
  });
  expect(app.chatUnread.watchAgent(AGENT)).toBe(true);
  await server.stop(true);
  expect(app.chatUnread.watching()).toEqual([]);
  expect(timers.every((t) => t.cleared)).toBe(true);
  expect(app.chatUnread.watchAgent(AGENT)).toBe(false);
});

describe("re-audit R2: the boundary of a report that belongs to no owner message", () => {
  const ASKED_IN_ORCA = "PC から: ビルドのログを全部見直して";
  const ORCA_REPLY = "ビルドのログを見直しました。問題はありません。";

  test("P1-1: a reply to a request typed in Orca, after more than a page of tool runs, is not a report", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.journal.push(user(ASKED_IN_ORCA));
    fake.toolRuns(110);
    fake.say(ORCA_REPLY);
    await s.nextCheck();
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    expect(s.ledger().some((r) => r.text.includes(ORCA_REPLY))).toBe(false);
  });

  test("P1-1: the request seen at one check still counts after a page of tool runs pushed it off", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.journal.push(user(ASKED_IN_ORCA));
    fake.touch();
    await s.nextCheck();
    fake.toolRuns(60);
    await s.nextCheck();
    fake.toolRuns(60);
    fake.say(ORCA_REPLY);
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    expect(s.ledger().some((r) => r.text.includes(ORCA_REPLY))).toBe(false);
  });

  for (const shape of ["mail, reply 1, mail, reply 2", "mail, reply 1, reply 2"] as const) {
    test(`P1-2: two reports placed at one check are not placed again after a restart (${shape})`, async () => {
      const dir = dataDir();
      const fake = orca();
      const clock = { now: Date.now() };
      const first = start(dir, fake, clock);
      await first.answer("decide");
      // The owner's message leaves the page (sync cannot place these); both mails stay on it.
      if (shape === "mail, reply 1, mail, reply 2") {
        fake.toolRuns(110);
        fake.report("一つ目の報告です。");
        fake.report("二つ目の報告です。");
      } else {
        fake.report("一つ目の報告です。", { tools: 110 });
        fake.say("二つ目の報告です。");
      }
      await first.nextCheck();
      expect(first.reports("一つ目の報告です。")).toHaveLength(1);
      expect(first.reports("二つ目の報告です。")).toHaveLength(1);
      await first.thread();
      expect((await first.unread()).totalUnread).toBe(0);
      first.app.chatUnread.dispose();

      clock.now += 3 * MIN;
      for (let i = 0; i < 2; i++) {
        const again = start(dir, fake, clock);
        await again.nextCheck();
        expect((await again.unread()).totalUnread).toBe(0);
        expect(again.reports("一つ目の報告です。")).toHaveLength(1);
        expect(again.reports("二つ目の報告です。")).toHaveLength(1);
        again.app.chatUnread.dispose();
        clock.now += MIN;
      }
    });
  }

  test("a reply whose prompt left the page, with a request typed in Orca after it, is left alone (cannot be told)", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report("どちらへの返事か分からない返事です。", { tools: 110 });
    fake.desktop(ASKED_IN_ORCA, ORCA_REPLY);
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    expect(s.ledger().some((r) => r.role === "agent" && r.at > Date.now() - 30 * MIN)).toBe(false);
  });

  test("what the watch keeps on disk is 0600, holds no chat text, and a broken or linked file is not used", async () => {
    const dir = dataDir();
    const path = join(dir, "chat-watch-looks.json");
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dir, fake, clock);
    await s.answer("decide");
    fake.report(REPORT, { tools: 110 });
    await s.nextCheck();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const kept = readFileSync(path, "utf8");
    for (const text of [EARLIER, EARLIER_REPLY, REPORT, "From:"]) expect(kept.includes(text)).toBe(false);
    s.app.chatUnread.dispose();

    // A broken file: the watch starts over (the report already placed is not placed again).
    writeFileSync(path, "{not json", { mode: 0o600 });
    const again = start(dir, fake, clock);
    await again.nextCheck();
    expect(again.reports()).toHaveLength(1);
    again.app.chatUnread.dispose();

    // A link in its place is never followed or written through.
    const target = join(dir, "elsewhere.json");
    writeFileSync(target, "keep", { mode: 0o600 });
    rmSync(path);
    symlinkSync(target, path);
    const linked = start(dir, fake, clock);
    fake.report("もう一つの報告です。", { tools: 110 });
    await linked.nextCheck();
    expect(readFileSync(target, "utf8")).toBe("keep");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(existsSync(target)).toBe(true);
  });

  test("a watch that ends forgets what it kept of the chat", async () => {
    const dir = dataDir();
    const path = join(dir, "chat-watch-looks.json");
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dir, fake, clock);
    await s.answer("decide");
    expect(Object.keys((JSON.parse(readFileSync(path, "utf8")) as { looks: object }).looks)).toEqual([CHANNEL]);
    while (s.app.chatUnread.watching().length) await s.nextCheck();
    expect((JSON.parse(readFileSync(path, "utf8")) as { looks: object }).looks).toEqual({});
  });

  test("P2-1: a look before the answer that finishes after it never hides a quick report", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    fake.slowChatsOnce = 3_000;
    fake.onSend = () => {
      fake.onSend = null;
      setTimeout(() => fake.report(REPORT, { tools: 110 }), 10);
    };
    await s.answer("decide");
    await Bun.sleep(3_200);
    for (let i = 0; i < 4; i++) await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
    expect(s.reports()).toHaveLength(1);
  }, 15_000);

  test("P2-2: after a restart, activity with no new reply is not a report", async () => {
    const dir = dataDir();
    const fake = orca();
    // An older reply to some other mail that never became a bubble (the owner's message was pushed off).
    fake.journal.push(mail());
    fake.toolRuns(110);
    fake.say("別件のメールに返しました。");
    const clock = { now: Date.now() };
    const first = start(dir, fake, clock);
    await first.answer("decide");
    first.app.chatUnread.dispose();
    clock.now += 2 * MIN;
    // The bot started working on the answer: Orca shows activity after it, no reply yet.
    fake.lastActivityAt = Date.now() + MIN;
    const again = start(dir, fake, clock);
    await again.nextCheck();
    await again.nextCheck();
    expect((await again.unread()).totalUnread).toBe(0);
    expect(again.ledger().some((r) => r.text.includes("別件のメール"))).toBe(false);
  });

  test("P2-3: a report read while the chat works is placed once the work ends, even with the same words before", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report("対応しました。", { tools: 110 });
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
    fake.state = "working";
    fake.report("対応しました。", { tools: 5 }); // the first report is still on the page
    await s.nextCheck();
    fake.state = "done"; // Orca's preview (text and time) stays the same
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(2);
  });

  test("P2-4: checks that keep failing back off like the normal gaps", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.failing.add("agent read");
    fake.report(REPORT, { tools: 110 });
    let checks = 0;
    while (s.app.chatUnread.watching().length) {
      await s.nextCheck();
      checks++;
    }
    expect(checks).toBeLessThanOrEqual(18 + 3);
  });

  test("P2-5: a report the owner already saw in the chat's latest-reply line is not new when placed later", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.report(REPORT, { tools: 110 });
    // The owner opens the chat before the next check: the report shows as the latest-reply line.
    const opened = (await s.thread()) as { recent?: { said?: string } };
    expect(opened.recent?.said).toBe(REPORT);
    await s.nextCheck();
    expect(s.reports()).toHaveLength(1);
    expect((await s.unread()).totalUnread).toBe(0);
  });

  test("a report seen with a link in its latest-reply line is not new either (PR #21 re-audit R3-1)", async () => {
    // The latest-reply line shows a link's words, not the link: the watch still knows the report by
    // Orca's own preview. Orca's 200-character cut inside a link, and a whole local link.
    const cutInLink = "報告です。".repeat(38) + "詳しくは[手順](https://example.org/" + "a/".repeat(40) + "guide) を見てください。";
    expect(cutInLink.indexOf("](") + 2).toBeLessThan(ORCA_PREVIEW_CHARS);
    expect(cutInLink.indexOf(") を見")).toBeGreaterThan(ORCA_PREVIEW_CHARS);
    for (const report of [cutInLink, "報告です。資料は [報告書](/Users/someone/private/report.md) にまとめました。"]) {
      const fake = orca();
      const clock = { now: Date.now() };
      const s = start(dataDir(), fake, clock);
      await s.answer("decide");
      fake.report(report, { tools: 110 });
      fake.lastSaid = report.slice(0, ORCA_PREVIEW_CHARS);
      const opened = (await s.thread()) as { recent?: { said?: string } };
      expect(opened.recent?.said).toBeTruthy();
      expect(opened.recent?.said).not.toContain("](");
      expect(JSON.stringify(opened)).not.toContain("/Users/");
      const bubbles = () => s.ledger().filter((r) => r.role === "agent").length;
      const before = bubbles();
      await s.nextCheck();
      expect(bubbles()).toBe(before + 1);
      expect((await s.unread()).totalUnread).toBe(0);
    }
  });

  test("P2-6: stopping in the middle of a check makes no more Orca calls", async () => {
    const dir = dataDir();
    // A second bot the owner also spoke to from SWIPEDECK.
    const other = "YBR";
    const otherChannel = digest("orca", "ybr-1", other, CHAT);
    const path = join(dir, "history.json.messages");
    const rows = JSON.parse(readFileSync(path, "utf8")) as { rows: ChatRow[] };
    rows.rows.push({
      id: randomUUID(), role: "owner", agent: other, channel: otherChannel, title: "Home", source: "orca", transport: "agent",
      text: "そちらはどう？", at: Date.now() - 50 * MIN, status: "received", priorMatches: 0,
    });
    writeFileSync(path, JSON.stringify(rows) + "\n", { mode: 0o600 });
    const fake = orca();
    fake.others[other] = "ybr-1";
    const clock = { now: Date.now() };
    const s = start(dir, fake, clock);
    s.app.chatUnread.watchAgent(AGENT);
    s.app.chatUnread.watchAgent(other);
    fake.report();
    clock.now += 60_000;
    fake.slowChatsOnce = 100;
    const running = (s.app.chatUnread as unknown as { runWatches: () => Promise<unknown> }).runWatches();
    await Bun.sleep(20);
    s.app.chatUnread.dispose();
    const calls = fake.calls.length;
    await running;
    await Bun.sleep(150);
    expect(fake.calls.slice(calls).filter((c) => c[0] !== "bot" || c[1] !== "chats")).toEqual([]);
    expect(fake.calls.length - calls).toBe(0);
  });
});

describe("re-audit R3: the remaining P2", () => {
  const ASKED_IN_ORCA = "PC から: ビルドのログを全部見直して";
  const ORCA_REPLY = "ビルドのログを見直しました。問題はありません。";

  test("P2-1: a request typed in Orca after a look that ended in tool runs is not taken for the answer's mail", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    // The answer's mail, then tool runs: the check ends on runs of one tool.
    fake.journal.push(mail());
    fake.toolRuns(5, { bare: true });
    fake.touch();
    await s.nextCheck();
    // Before the next check: a request from Orca's screen, more than a page of the same tool, a reply.
    fake.journal.push(user(ASKED_IN_ORCA));
    fake.toolRuns(110, { bare: true });
    fake.say(ORCA_REPLY);
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    expect(s.ledger().some((r) => r.text.includes(ORCA_REPLY))).toBe(false);
  });

  test("P2-1: the answer's mail after a look that ended in tool runs is not taken for a request typed in Orca", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.journal.push(user(ASKED_IN_ORCA));
    fake.toolRuns(5, { bare: true });
    fake.touch();
    await s.nextCheck();
    fake.journal.push(mail());
    fake.toolRuns(110, { bare: true });
    fake.say(REPORT);
    await s.nextCheck();
    expect(s.reports()).toHaveLength(1);
    expect((await s.unread()).totalUnread).toBe(1);
  });

  test("P2-2: a report that starts with the short reply the owner saw earlier is still new", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.desktop(ASKED_IN_ORCA, "了解しました。");
    const opened = (await s.thread()) as { recent?: { said?: string } };
    expect(opened.recent?.said).toBe("了解しました。");
    const report = "了解しました。A 案で設定を更新し、テストも通りました。";
    fake.report(report);
    await s.nextCheck();
    expect(s.reports(report)).toHaveLength(1);
    expect((await s.unread()).totalUnread).toBe(1);
  });

  test("P2-3: a report found by the look before the next answer tells open pages and the notifier", async () => {
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    const changes: string[] = [];
    const publish = s.app.events.publish.bind(s.app.events);
    s.app.events.publish = (e) => {
      if (e.type === "chat_unread_changed") changes.push(e.reason ?? "");
      publish(e);
    };
    await s.answer("decide");
    fake.report();
    // The owner answers XBR's next card before the watch looks again.
    await s.answer("multi");
    expect((await s.unread()).totalUnread).toBe(1);
    expect(changes).toContain("sync");
  });
});

describe("Item #532: structural suppression of intermediate chatter", () => {
  const sys = (text: string): RawAgentReadEntry => ({ kind: "message", role: "system", text });
  const tool = (name: string): RawAgentReadEntry => ({ kind: "tool", name });
  const emptyOwners = new Set<string>();

  test("XBR real journal: intermediate I'll wait messages are suppressed during working and on done (newReplies + extractAgentTurns + watch)", async () => {
    const xbrWorking: RawAgentReadEntry[] = [
      user(EARLIER),
      bot(EARLIER_REPLY),
      mail(),
      tool("execute"),
      bot("I'll wait for the command to finish."),
      tool("read_file"),
      bot("I'll wait for the file check."),
      tool("invoke_subagent"),
      sys("Ran subagent worker-1"),
      bot("I'll wait for the subagent to report back."),
      bot("I'll wait a moment while it finishes."),
    ];
    const r1 = newReplies({ state: "working", entries: xbrWorking }, null, { ownerTexts: emptyOwners });
    expect(r1.replies).toEqual([]);
    const t1 = extractAgentTurns(xbrWorking, { ownerTexts: new Set([EARLIER]), holdOpenLast: true });
    expect(t1).toHaveLength(1);
    expect(t1[0]!.assistantTexts).toEqual([EARLIER_REPLY]);
    expect(t1[0]!.followUpTexts).toEqual([]);
    expect(t1[0]!.followUpAt).toEqual([]);

    const finalReport = "最終報告です。修正と検証を完了しました。";
    const xbrDone: RawAgentReadEntry[] = [...xbrWorking, sys("Subagent completed"), bot(finalReport)];
    const r2 = newReplies({ state: "done", entries: xbrDone }, r1.look, { ownerTexts: emptyOwners });
    expect(r2.replies.map((r) => r.text)).toEqual([finalReport]);
    expect(r2.replies[0]!.at).toBe(xbrDone.length - 1);
    expect(r2.replies[0]!.replyTo).toBe("mail");
    const t2 = extractAgentTurns(xbrDone, { ownerTexts: new Set([EARLIER]), holdOpenLast: false });
    expect(t2[0]!.followUpTexts).toEqual([finalReport]);
    expect(t2[0]!.followUpAt).toEqual([xbrDone.length - 1]);

    // End-to-end watch check: 0 bubbles while working, only the final report once done.
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.state = "working";
    fake.journal = xbrWorking.slice();
    fake.lastSaid = "I'll wait a moment while it finishes.";
    fake.touch();
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    expect(s.ledger().some((r) => r.text.includes("I'll wait"))).toBe(false);

    fake.state = "done";
    fake.journal = xbrDone.slice();
    fake.lastSaid = finalReport;
    fake.touch();
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(1);
    expect(s.reports(finalReport)).toHaveLength(1);
    expect(s.ledger().some((r) => r.text.includes("I'll wait"))).toBe(false);
  });

  test("language-independent suppression: Japanese wait before system + final report (and multi-stage system chains)", () => {
    const single = newReplies(
      { state: "done", entries: [mail(), bot("待ちます"), sys("Ran subagent"), bot("最終報告")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(single.replies.map((r) => r.text)).toEqual(["最終報告"]);

    const chained = newReplies(
      { state: "done", entries: [mail(), bot("1段目待ち"), sys("subagent 1"), bot("2段目待ち"), sys("subagent 2"), bot("最終報告")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(chained.replies.map((r) => r.text)).toEqual(["最終報告"]);
  });

  test("trailing system or system + NO_REPLY does not erase the completed reply before it", () => {
    const withNoReply = newReplies(
      { state: "done", entries: [mail(), bot("完了しました。"), sys("bg done"), bot("NO_REPLY")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(withNoReply.replies.map((r) => r.text)).toEqual(["完了しました。"]);

    const trailingSys = newReplies(
      { state: "done", entries: [mail(), bot("完了しました。"), sys("bg done")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(trailingSys.replies.map((r) => r.text)).toEqual(["完了しました。"]);
  });

  test("consecutive final assistant replies with no tool or system between them are all kept", () => {
    const res = newReplies(
      { state: "done", entries: [mail(), bot("途中経過"), tool("execute"), bot("最終1"), bot("最終2")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(res.replies.map((r) => r.text)).toEqual(["最終1", "最終2"]);
  });

  test("truncated working page of length 0 with prev keeps prev.keys overlap intact, and 60+60 tool runs under working preserve P1-1", async () => {
    const first = newReplies(
      { state: "working", entries: [user("PC から: 調べて"), tool("t1"), tool("t2")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(first.look.tail).toBe("prompt");
    expect(first.look.keys).toHaveLength(3);

    // Page has neither user nor tool while working -> truncated length is 0 -> must keep prev intact.
    const emptyTail = newReplies(
      { state: "working", entries: [bot("I'll wait 1"), bot("I'll wait 2")] },
      first.look,
      { ownerTexts: emptyOwners },
    );
    expect(emptyTail.look).toBe(first.look);
    expect(emptyTail.replies).toEqual([]);

    // Overlap with prev.keys still works on the next read.
    const resumed = newReplies(
      { state: "done", entries: [tool("t2"), bot("調査結果です。")] },
      emptyTail.look,
      { ownerTexts: emptyOwners },
    );
    expect(resumed.replies).toEqual([{ at: 1, text: "調査結果です。", replyTo: "prompt" }]);

    // Long 60+60 tool runs across state="working" keep P1-1 intact.
    const fake = orca();
    const clock = { now: Date.now() };
    const s = start(dataDir(), fake, clock);
    await s.answer("decide");
    fake.state = "working";
    fake.journal.push(user("PC から: 60+60 ツール実行"));
    fake.touch();
    await s.nextCheck();
    fake.toolRuns(60);
    fake.journal.push(bot("I'll wait 60..."));
    fake.touch();
    await s.nextCheck();
    fake.toolRuns(60);
    fake.journal.push(bot("I'll wait 120..."));
    fake.touch();
    await s.nextCheck();
    fake.state = "done";
    fake.say("PC 依頼の完了報告です。");
    await s.nextCheck();
    expect((await s.unread()).totalUnread).toBe(0);
    expect(s.ledger().some((r) => r.text.includes("PC 依頼の完了報告"))).toBe(false);
    expect(s.ledger().some((r) => r.text.includes("I'll wait"))).toBe(false);
  });

  test("L3 P1-1 Case 1 (pure newReplies): done -> working(sys) -> done(NO_REPLY) never rolls back or duplicates the completed reply", () => {
    const done1 = newReplies(
      { state: "done", entries: [mail(), bot("完了しました。")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(done1.replies).toEqual([{ at: 1, text: "完了しました。", replyTo: "mail" }]);

    const working2 = newReplies(
      { state: "working", entries: [mail(), bot("完了しました。"), sys("bg done")] },
      done1.look,
      { ownerTexts: emptyOwners },
    );
    expect(working2.look).toBe(done1.look);
    expect(working2.replies).toEqual([]);

    const done3 = newReplies(
      { state: "done", entries: [mail(), bot("完了しました。"), sys("bg done"), bot("NO_REPLY")] },
      working2.look,
      { ownerTexts: emptyOwners },
    );
    expect(done3.replies).toEqual([]);
    expect(done3.look.keys).toHaveLength(4);
    expect(done3.look.tail).toBe("mail");
  });

  test("L3 P1-1 Case 2 (pure newReplies): done after desktop turn -> working(sys) never replays an older mail report", () => {
    const base: RawAgentReadEntry[] = [mail(), bot("過去の報告"), user("PC依頼"), bot("PC返事")];
    const done1 = newReplies({ state: "done", entries: base }, null, { ownerTexts: emptyOwners });
    expect(done1.replies).toEqual([{ at: 3, text: "PC返事", replyTo: "prompt" }]);

    const working2 = newReplies(
      { state: "working", entries: [...base, sys("bg done")] },
      done1.look,
      { ownerTexts: emptyOwners },
    );
    expect(working2.look).toBe(done1.look);
    expect(working2.replies).toEqual([]);
  });

  test("L3 P1-1 ChatUnreadService integration: Case 1 (no duplicate / ghost unread) and Case 2 (no replay of past mail report)", async () => {
    // Case 1: report placed on done -> bg sys while working -> NO_REPLY on done => still 1 bubble & totalUnread 1.
    const fake1 = orca();
    const clock1 = { now: Date.now() };
    const s1 = start(dataDir(), fake1, clock1);
    await s1.answer("decide");
    fake1.report("完了しました。", { tools: 110 });
    await s1.nextCheck();
    expect(s1.reports("完了しました。")).toHaveLength(1);
    expect((await s1.unread()).totalUnread).toBe(1);

    fake1.state = "working";
    fake1.journal.push(sys("bg done"));
    fake1.touch();
    await s1.nextCheck();
    expect(s1.reports("完了しました。")).toHaveLength(1);
    expect((await s1.unread()).totalUnread).toBe(1);

    fake1.state = "done";
    fake1.journal.push(bot("NO_REPLY"));
    fake1.touch();
    await s1.nextCheck();
    expect(s1.reports("完了しました。")).toHaveLength(1);
    expect((await s1.unread()).totalUnread).toBe(1);

    // Case 2: past mail report before desktop turn (with baseline look) -> bg sys while working => 0 replayed, totalUnread 0.
    const fake2 = orca();
    fake2.toolRuns(110);
    fake2.journal.push(mail(), bot("過去の報告"), user("PC依頼"), bot("PC返事"));
    fake2.lastSaid = "PC返事";
    fake2.touch();
    const clock2 = { now: Date.now() };
    const s2 = start(dataDir(), fake2, clock2);
    await s2.answer("decide");
    await s2.nextCheck();
    expect(s2.reports("過去の報告")).toHaveLength(0);
    expect((await s2.unread()).totalUnread).toBe(0);

    fake2.state = "working";
    fake2.journal.push(sys("bg done"));
    fake2.touch();
    await s2.nextCheck();
    expect(s2.reports("過去の報告")).toHaveLength(0);
    expect((await s2.unread()).totalUnread).toBe(0);
  });

  test("L3 P3-1: ORCA_RESUME_PROMPT flushes prior confirmed reply in one done read and advances cleanly across done -> working -> done", () => {
    // Single-poll done read with ORCA_RESUME_PROMPT: confirmed reply before resume survives a tool after resume.
    const single = newReplies(
      {
        state: "done",
        entries: [
          mail(),
          bot("途中0"),
          tool("Bash"),
          bot("前半確定"),
          user(ORCA_RESUME_PROMPT),
          bot("再開後つぶやき"),
          tool("Bash"),
          bot("後半確定"),
        ],
      },
      null,
      { ownerTexts: emptyOwners, lastAsked: ORCA_RESUME_PROMPT },
    );
    expect(single.replies).toEqual([
      { at: 3, text: "前半確定", replyTo: "mail" },
      { at: 7, text: "後半確定", replyTo: "mail" },
    ]);

    // Multi-poll: done -> working(ORCA_RESUME_PROMPT) -> working(tool + chatter) -> done(final)
    const step1 = newReplies(
      { state: "done", entries: [mail(), bot("前半確定")] },
      null,
      { ownerTexts: emptyOwners },
    );
    expect(step1.replies).toEqual([{ at: 1, text: "前半確定", replyTo: "mail" }]);

    const step2 = newReplies(
      { state: "working", entries: [mail(), bot("前半確定"), user(ORCA_RESUME_PROMPT), bot("作業開始します")] },
      step1.look,
      { ownerTexts: emptyOwners, lastAsked: ORCA_RESUME_PROMPT },
    );
    expect(step2.replies).toEqual([]);
    expect(step2.look.keys).toHaveLength(3);
    expect(step2.look.tail).toBe("mail");

    const step3 = newReplies(
      {
        state: "working",
        entries: [mail(), bot("前半確定"), user(ORCA_RESUME_PROMPT), bot("作業開始します"), tool("execute"), bot("I'll wait...")],
      },
      step2.look,
      { ownerTexts: emptyOwners, lastAsked: ORCA_RESUME_PROMPT },
    );
    expect(step3.replies).toEqual([]);
    expect(step3.look.keys).toHaveLength(5);
    expect(step3.look.tail).toBe("mail");

    const step4 = newReplies(
      {
        state: "done",
        entries: [
          mail(),
          bot("前半確定"),
          user(ORCA_RESUME_PROMPT),
          bot("作業開始します"),
          tool("execute"),
          bot("I'll wait..."),
          sys("done"),
          bot("後半確定"),
        ],
      },
      step3.look,
      { ownerTexts: emptyOwners, lastAsked: ORCA_RESUME_PROMPT },
    );
    expect(step4.replies).toEqual([{ at: 7, text: "後半確定", replyTo: "mail" }]);
  });
});
