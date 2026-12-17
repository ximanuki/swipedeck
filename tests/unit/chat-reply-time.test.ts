// Item #406 regression (08:02): after the follow-up bubbles went live, a restart placed replies the
// bot had said hours before (after Orca mail, or after Orca's automatic resume) at the time they were
// read, at the end of the chat, so the owner saw a question the bot had asked once "asked again".
// `orca agent read` gives no ID and no time per reply: a reply is known by its place in its turn
// (`replySpan`). A new reply is dated when it arrived; only a reply the journal proves older than one
// already shown is dated back, and it still counts as new to the owner (`placedAt`).
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server";
import { followUpBubbleId, type RawAgentReadEntry } from "../../src/server/agent-channels";
import { ChatLog, type ChatRow } from "../../src/server/chat-log";
import {
  datesBefore, mergeFollowUps, misdatedReplies, repairFiles, repairReplyTimes, undoReplyTimeRepair, type ReplyTimeRepairRecord,
} from "../../src/server/chat-reply-repair";
import { runChatRepair } from "../../src/cli/chat-repair";
import { computeChatUnread } from "../../src/shared/chat-unread";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import { ORCA_RESUME_PROMPT, type AgentThread } from "../../src/shared/agent-chat";

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
const bot = (text: string): RawAgentReadEntry => ({ kind: "message", role: "assistant", text });
const mail = (from: string) => user(`──── From: ${from} (orca_session_id:0000) (status) ────\nSubject: 報告`);

const AGENT = "Studio";
const CHAT = "chat-home";
const CHANNEL = digest("orca", "bot-1", AGENT, CHAT);
const MIN = 60_000;

// The night of the report, in the order the journal keeps it (times are minutes from T).
const HANDOFF = "この資料も担当に渡しておいて";
const HANDOFF_REPLY = "資料は担当のチャットに渡しました。担当は今止まっているので、再開したら着手します。";
const WHAT = "いま下に出ている一行は何？";
const WHAT_REPLY = "それは自動で送られた再開の合図です。";
const TAP = "設定画面のボタンを押すと枠が光るのが気になる。直せる？";
const TAP_REPLY = "直せます。この画面の担当に、修正を頼みました。";
const QUESTION = "担当から直したと返事がありました。同じことが起きないよう、確認項目に「ボタンを押しても枠が光らないこと」を足しましょうか？";
const YES = "うん、足しておいて";
const YES_REPLY = "確認項目に1行足しました。";
const REBUILT = "別の作業の作り直しが終わり、もう動いています。";
const DONE = "別の作業を完了にしました。";

function journalOfTheNight(): RawAgentReadEntry[] {
  return [
    user(HANDOFF), user(ORCA_RESUME_PROMPT), bot(HANDOFF_REPLY),
    user(WHAT), bot(WHAT_REPLY),
    user(TAP), bot(TAP_REPLY), mail("DESIGNER"), bot(QUESTION),
    user(YES), bot(YES_REPLY), mail("WORKER"), bot(REBUILT), mail("WORKER"), bot(DONE),
  ];
}

function ownerRow(text: string, at: number, status: ChatRow["status"] = "received"): ChatRow {
  return { id: randomUUID(), role: "owner", agent: AGENT, channel: CHANNEL, title: "Home", source: "orca", transport: "agent", text, at, status, priorMatches: 0 };
}
function replyRow(parent: ChatRow, text: string, at: number, more?: string): ChatRow {
  const id = more === undefined ? digest("agent-reply", CHANNEL, parent.id)
    : more === "" ? digest("agent-reply-more", CHANNEL, parent.id) : digest("agent-reply-more", CHANNEL, parent.id, more);
  return { id, role: "agent", agent: AGENT, channel: CHANNEL, title: "Home", source: "orca", replyTo: parent.id, text, at, status: "received" };
}

/** The ledger as the server before the follow-up bubbles left it: the handoff never got its reply. */
function ledgerBefore(T: number) {
  const handoff = ownerRow(HANDOFF, T, "accepted");
  const what = ownerRow(WHAT, T + 4 * MIN);
  const tap = ownerRow(TAP, T + 24 * MIN);
  const yes = ownerRow(YES, T + 28 * MIN);
  const rows = [
    handoff,
    what, replyRow(what, WHAT_REPLY, what.at + 18_000),
    tap, replyRow(tap, TAP_REPLY, tap.at + 29_000),
    yes, replyRow(yes, YES_REPLY, yes.at + 16_000),
  ];
  return { rows, handoff, what, tap, yes };
}

function tmpLedger(rows: ChatRow[]) {
  const dir = mkdtempSync(join(tmpdir(), "swipedeck-reply-time-"));
  const historyPath = join(dir, "history.json");
  writeFileSync(historyPath + ".messages", JSON.stringify({ v: 1, rows }) + "\n", { mode: 0o600 });
  return { dir, historyPath, ledger: historyPath + ".messages" };
}

function start(historyPath: string, chat: { lastSaid: string; lastActivityAt: number }, entries: RawAgentReadEntry[], state = "done") {
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null,
    allowedHosts: ["127.0.0.1"], lexiconPath: null, historyStorePath: historyPath, inboxStorePath: null,
    inboxToken: randomUUID(), botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] }, chatCacheTtlMs: 0,
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [{ id: "bot-1", name: AGENT, paused: false }] });
        case "bot chats": return ok({ bot: AGENT, chats: [{ id: CHAT, title: "Home", home: true, lastAsked: "", ...chat }] });
        case "bot item": return ok({ items: [], counts: {} });
        case "agent read": return ok({ orcaSessionId: args[2], kind: "chat", state, entries });
        default: throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });
  const thread = async () => {
    const res = await app.fetch(new Request("http://127.0.0.1/api/agent/thread", {
      method: "POST",
      headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify({ agent: AGENT }),
    }));
    return (await res.json()) as AgentThread;
  };
  return { app, thread };
}

const ledgerRows = (path: string) => (JSON.parse(readFileSync(path, "utf8")) as { rows: ChatRow[] }).rows;

/** Unread replies in the test channel for a read mark at `readAt`. */
const unreadAfter = (rows: ChatRow[], readAt: number) => computeChatUnread(rows, { [CHANNEL]: readAt }).totalUnread;

describe("a restart with replies said hours ago (the 08:02 report)", () => {
  test("each reply is placed once; one already passed by is dated back yet still new to the owner", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, handoff, what, tap, yes } = ledgerBefore(T);
    const { historyPath, ledger } = tmpLedger(rows);
    const chat = { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN };
    const startedAt = Date.now();
    const t = await start(historyPath, chat, journalOfTheNight()).thread();

    expect(t.messages.map((m) => [m.role, m.text])).toEqual([
      ["owner", HANDOFF],
      ["agent", HANDOFF_REPLY],
      ["owner", WHAT],
      ["agent", WHAT_REPLY],
      ["owner", TAP],
      ["agent", TAP_REPLY],
      ["agent", QUESTION],
      ["owner", YES],
      ["agent", YES_REPLY],
      ["agent", REBUILT + "\n\n" + DONE],
    ]);
    const at = (text: string) => t.messages.find((m) => m.text === text)!.at;
    // The journal proves these were said before the owner's next message, which is answered here.
    expect(at(HANDOFF_REPLY)).toBe(what.at - 1);
    expect(at(QUESTION)).toBe(yes.at - 1);
    // The last turn's new reply arrived now: dated now, at the end.
    expect(at(REBUILT + "\n\n" + DONE)).toBeGreaterThanOrEqual(startedAt);
    // The question is in the chat once, and the preview does not show the last reply again.
    expect(t.messages.filter((m) => m.text.includes("足しましょうか")).length).toBe(1);
    expect(t.recent?.said).toBeUndefined();
    // All three are new to an owner who last read the chat before the restart.
    const saved = ledgerRows(ledger);
    expect(unreadAfter(saved, startedAt - 1)).toBe(3);
    const backdated = saved.filter((r) => r.placedAt !== undefined);
    expect(backdated.map((r) => r.text).sort()).toEqual([HANDOFF_REPLY, QUESTION].sort());
    expect(backdated.every((r) => r.placedAt! >= startedAt && r.placedAt! > r.at)).toBe(true);
    // Each bubble records which replies of its turn it holds.
    expect(saved.find((r) => r.id === digest("agent-reply", CHANNEL, handoff.id))?.replySpan).toEqual({ from: 0, count: 1 });
    expect(saved.find((r) => r.id === digest("agent-reply-more", CHANNEL, tap.id))?.replySpan).toEqual({ from: 1, count: 1 });
    expect(saved.find((r) => r.id === digest("agent-reply-more", CHANNEL, yes.id))?.replySpan).toEqual({ from: 1, count: 2 });
  });

  test("another restart, with the same journal, adds nothing and moves nothing", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { historyPath, ledger } = tmpLedger(ledgerBefore(T).rows);
    const chat = { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN };
    const first = await start(historyPath, chat, journalOfTheNight()).thread();
    const saved = readFileSync(ledger, "utf8");
    for (let i = 0; i < 2; i++) {
      // A new server each time: nothing in memory says what was read before.
      const again = await start(historyPath, { ...chat, lastActivityAt: chat.lastActivityAt + i + 1 }, journalOfTheNight()).thread();
      expect(again.messages).toEqual(first.messages);
    }
    expect(readFileSync(ledger, "utf8")).toBe(saved);
  });

  test("a later reply after mail is a new bubble with only that reply, at the end", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { historyPath } = tmpLedger(ledgerBefore(T).rows);
    const entries = journalOfTheNight();
    const first = await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN }, entries).thread();
    const later = "別の作業の公開版も、同じ中身になりました。";
    entries.push(mail("WORKER"), bot(later));
    const before = Date.now();
    const t = await start(historyPath, { lastSaid: later, lastActivityAt: before }, entries).thread();
    expect(t.messages.slice(0, -1)).toEqual(first.messages);
    expect(t.messages.at(-1)!.text).toBe(later);
    expect(t.messages.at(-1)!.at).toBeGreaterThanOrEqual(before);
  });
});

describe("the owner sends again before the bot answers (audit case A)", () => {
  test("the reply that arrives afterwards is dated when it arrived, after both messages, and is unread", async () => {
    const T = Date.now() - 10 * MIN;
    const m1 = ownerRow("一つ目の質問", T, "accepted");
    const m2 = ownerRow("二つ目の質問（答えを待たずに送った）", T + MIN, "accepted");
    const { historyPath, ledger } = tmpLedger([m1, m2]);
    const now = Date.now();
    const t = await start(historyPath, { lastSaid: "一つ目の答え", lastActivityAt: now }, [user(m1.text), bot("一つ目の答え"), user(m2.text)]).thread();
    expect(t.messages.map((m) => m.text)).toEqual([m1.text, m2.text, "一つ目の答え"]);
    const reply = ledgerRows(ledger).find((r) => r.text === "一つ目の答え")!;
    expect(reply.at).toBeGreaterThanOrEqual(now);
    expect(reply.placedAt).toBeUndefined();
    // The owner had the chat open at T+2 min: the reply is still new.
    expect(unreadAfter(ledgerRows(ledger), T + 2 * MIN)).toBe(1);
  });
});

describe("two new bubbles under one message in one sync (audit case B)", () => {
  test("arriving at the end: in the journal's order, never at the same time as a message", async () => {
    const T = Date.now() - 10 * MIN;
    const m1 = ownerRow("一つ目の質問", T, "accepted");
    const m2 = ownerRow("二つ目の質問", T + MIN, "accepted");
    const { historyPath, ledger } = tmpLedger([m1, m2]);
    const entries = [user(m1.text), bot("答え A"), mail("DESIGNER"), bot("メールのあとの答え B"), user(m2.text), bot("二つ目の答え C")];
    const t = await start(historyPath, { lastSaid: "二つ目の答え C", lastActivityAt: Date.now() }, entries).thread();
    const ats = t.messages.map((m) => m.at);
    expect(new Set(ats).size).toBe(ats.length);
    expect([...ats].sort((a, b) => a - b)).toEqual(ats);
    expect(t.messages.map((m) => m.text)).toEqual([m1.text, m2.text, "答え A", "メールのあとの答え B", "二つ目の答え C"]);
    expect(unreadAfter(ledgerRows(ledger), T + 2 * MIN)).toBe(3);
  });

  test("dated back before the next message: both before it, in order, and both unread", async () => {
    const T = Date.now() - 10 * MIN;
    const m1 = ownerRow("一つ目の質問", T, "accepted");
    const m2 = ownerRow("二つ目の質問", T + MIN);
    const c = replyRow(m2, "二つ目の答え C", m2.at + 5_000);
    const { historyPath, ledger } = tmpLedger([m1, m2, c]);
    const entries = [user(m1.text), bot("答え A"), mail("DESIGNER"), bot("メールのあとの答え B"), user(m2.text), bot(c.text)];
    const t = await start(historyPath, { lastSaid: c.text, lastActivityAt: c.at }, entries).thread();
    expect(t.messages.map((m) => m.text)).toEqual([m1.text, "答え A", "メールのあとの答え B", m2.text, c.text]);
    const at = (text: string) => t.messages.find((m) => m.text === text)!.at;
    expect(at("答え A")).toBe(m2.at - 2);
    expect(at("メールのあとの答え B")).toBe(m2.at - 1);
    // The owner had read up to C; A and B reached the ledger only now, so both are new.
    expect(unreadAfter(ledgerRows(ledger), c.at)).toBe(2);
  });
});

describe("bubbles saved before #406's follow-ups, and after them", () => {
  test("a reply saved by the older code is never placed again; the rest is placed by position", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, tap, yes } = ledgerBefore(T);
    // #406 as first released placed the question at the time it was read (no recorded span).
    const misdated = Date.now() - 30 * MIN;
    rows.push(replyRow(tap, QUESTION, misdated, ""));
    const { historyPath, ledger } = tmpLedger(rows);
    const t = await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN }, journalOfTheNight()).thread();
    // The start-up repair dated the old bubble back; sync kept it and placed nothing twice.
    expect(t.messages.filter((m) => m.text === QUESTION).map((m) => m.at)).toEqual([yes.at - 1]);
    expect(t.messages.map((m) => m.text).filter((x) => x === TAP_REPLY || x === QUESTION).length).toBe(2);
    const saved = ledgerRows(ledger);
    const question = saved.find((r) => r.id === digest("agent-reply-more", CHANNEL, tap.id))!;
    expect(question.replySpan).toEqual({ from: 1, count: 1 });
    // Moved back, it keeps when it was first placed: as new to the owner as it was before.
    expect(question.placedAt).toBe(misdated);
    expect(saved.find((r) => r.id === digest("agent-reply", CHANNEL, tap.id))?.replySpan).toEqual({ from: 0, count: 1 });
    expect(saved.some((r) => r.id === digest("agent-reply-more", CHANNEL, tap.id, "2"))).toBe(false);
  });

  test("a saved bubble whose words no longer match the journal stops placement: nothing twice", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, tap } = ledgerBefore(T);
    // Saved under another way of joining or cleaning the text: its replies cannot be told.
    rows.find((r) => r.id === digest("agent-reply", CHANNEL, tap.id))!.text = TAP_REPLY + "（旧い整形）";
    const { historyPath } = tmpLedger(rows);
    const t = await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN }, journalOfTheNight()).thread();
    expect(t.messages.some((m) => m.text === QUESTION)).toBe(false);
    expect(t.messages.filter((m) => m.text.startsWith(TAP_REPLY)).length).toBe(1);
  });

  test("a bubble shown with other words (an attachment card) keeps its place across restarts", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, tap } = ledgerBefore(T);
    // A bubble whose shown text is not the reply's words (an attachment swapped for its card); its
    // wire text is the reply as the journal has it.
    const primary = rows.find((r) => r.id === digest("agent-reply", CHANNEL, tap.id))!;
    primary.text = "（添付のカード）";
    primary.wireText = TAP_REPLY;
    primary.replySpan = { from: 0, count: 1 };
    const { historyPath } = tmpLedger(rows);
    const t = await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN }, journalOfTheNight()).thread();
    expect(t.messages.filter((m) => m.text === QUESTION).length).toBe(1);
    expect(t.messages.filter((m) => m.text.includes(TAP_REPLY)).length).toBe(0);
    const again = await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN + 1 }, journalOfTheNight()).thread();
    expect(again.messages).toEqual(t.messages);
  });
});

describe("datesBefore", () => {
  test("in order, the last just before the next message, never at or before the bubble before", () => {
    expect(datesBefore(1_000, 5_000, 1)).toEqual([4_999]);
    expect(datesBefore(1_000, 5_000, 3)).toEqual([4_997, 4_998, 4_999]);
    // No room: after the bubble before, in order.
    expect(datesBefore(4_998, 5_000, 3)).toEqual([4_999, 5_000, 5_001]);
  });
});

describe("repairing bubbles already dated by the read", () => {
  function nightAsLeftAt0802(T: number) {
    const { rows, handoff, what, tap, yes } = ledgerBefore(T);
    const at0802 = T + 6 * 60 * MIN;
    handoff.status = "received";
    const ask = ownerRow("さっきの確認項目、足しておいて", T + 6 * 60 * MIN + 9 * MIN);
    rows.push(
      replyRow(handoff, HANDOFF_REPLY, at0802),
      replyRow(tap, QUESTION, at0802 + 3, ""),
      replyRow(yes, REBUILT + "\n\n" + DONE, at0802 + 3, ""),
      ask, replyRow(ask, "はい、もう足してあります。", ask.at + 8_000),
    );
    // A reply that came after the owner's next message, sent while the bot was still answering:
    // dated right, and it stays.
    const first = ownerRow("一つ目", T - 60 * MIN);
    const second = ownerRow("二つ目（答えの途中で送った）", first.at + 10_000);
    rows.unshift(first, second, replyRow(first, "一つ目の答え", first.at + 60_000), replyRow(second, "二つ目の答え", first.at + 120_000));
    return { rows, handoff, what, tap, yes, ask, at0802 };
  }

  test("misdatedReplies finds only the bubbles dated after a reply to a later message", () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, handoff, what, tap, yes, at0802 } = nightAsLeftAt0802(T);
    const fixes = misdatedReplies(rows);
    expect(fixes).toEqual([
      { id: digest("agent-reply-more", CHANNEL, tap.id), before: at0802 + 3, after: yes.at - 1 },
      { id: digest("agent-reply", CHANNEL, handoff.id), before: at0802, after: what.at - 1 },
    ]);
  });

  test("two misdated bubbles under one message go before the next message, in order (P2-1)", () => {
    const T = Date.now() - 60 * MIN;
    const p = ownerRow("一つ目", T);
    const q = ownerRow("二つ目", T + MIN);
    const late = T + 30 * MIN;
    const rows = [p, q, replyRow(q, "二つ目の答え", q.at + 5_000), replyRow(p, "答え A", late), replyRow(p, "答え B", late + 1, "")];
    const fixes = misdatedReplies(rows);
    expect(fixes.map((f) => f.after)).toEqual([q.at - 2, q.at - 1]);
  });

  test("only owner messages that reached the bot bound the repair (P2-3)", () => {
    const T = Date.now() - 60 * MIN;
    const p = ownerRow("一つ目", T);
    const unsent = { ...ownerRow("届いていない", T + MIN, "accepted") };
    const noTransport = { ...ownerRow("古い行", T + 2 * MIN), transport: undefined };
    const r = ownerRow("三つ目", T + 3 * MIN);
    const rows = [p, unsent, noTransport, r, replyRow(r, "三つ目の答え", r.at + 5_000), replyRow(p, "答え", T + 30 * MIN)];
    expect(misdatedReplies(rows).map((f) => f.after)).toEqual([r.at - 1]);
  });

  test("at start-up: a backup first, a record of every change, owner messages untouched, once", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, tap, yes, what, handoff } = nightAsLeftAt0802(T);
    const { dir, historyPath, ledger } = tmpLedger(rows);
    const original = readFileSync(ledger, "utf8");
    const journal = journalOfTheNight();
    const chat = { lastSaid: "はい、もう足してあります。", lastActivityAt: rows.at(-1)!.at };
    journal.push(user("さっきの確認項目、足しておいて"), bot("はい、もう足してあります。"));
    const t = await start(historyPath, chat, journal).thread();

    const backups = readdirSync(dir).filter((f) => f.startsWith("history.json.messages.bak-"));
    expect(backups.length).toBe(1);
    expect(readFileSync(join(dir, backups[0]!), "utf8")).toBe(original);
    const records = readdirSync(dir).filter((f) => f.startsWith("history.json.messages.reply-times-"));
    expect(records.length).toBe(1);
    const record = JSON.parse(readFileSync(join(dir, records[0]!), "utf8")) as ReplyTimeRepairRecord;
    expect(record.fixes.map((f) => f.id).sort()).toEqual([
      digest("agent-reply", CHANNEL, handoff.id), digest("agent-reply-more", CHANNEL, tap.id),
    ].sort());

    // Every row is still there; owner rows and every other reply keep their time.
    const after = ledgerRows(ledger);
    const before = JSON.parse(original).rows as ChatRow[];
    expect(after.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort());
    const moved = new Set(record.fixes.map((f) => f.id));
    for (const r of before) {
      if (moved.has(r.id)) continue;
      expect(after.find((x) => x.id === r.id)?.at).toBe(r.at);
    }
    // Moved bubbles are exactly as new to the owner as before the repair.
    for (const readAt of [T, T + 6 * 60 * MIN, T + 6 * 60 * MIN + 5]) expect(unreadAfter(after, readAt)).toBe(unreadAfter(before, readAt));
    // The chat reads in order: the question before the owner's "yes", the handoff reply before "what".
    const texts = t.messages.map((m) => m.text);
    expect(texts.indexOf(QUESTION)).toBe(texts.indexOf(YES) - 1);
    expect(texts.indexOf(HANDOFF_REPLY)).toBe(texts.indexOf(WHAT) - 1);
    expect(t.messages.find((m) => m.text === HANDOFF_REPLY)!.at).toBe(what.at - 1);
    expect(t.messages.find((m) => m.text === QUESTION)!.at).toBe(yes.at - 1);
    expect(texts.filter((x) => x === QUESTION).length).toBe(1);

    // Started again: nothing more to repair, no second backup.
    await start(historyPath, chat, journal).thread();
    expect(readdirSync(dir).filter((f) => f.startsWith("history.json.messages.bak-")).length).toBe(1);

    // The record puts every time back, byte for byte.
    const log = new ChatLog(ledger);
    expect(undoReplyTimeRepair(log, record)).toBe(2);
    expect(readFileSync(ledger, "utf8")).toBe(original);
  });

  test("when the backup name is taken (made in the same millisecond), the next free name is used", () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows } = nightAsLeftAt0802(T);
    const { ledger } = tmpLedger(rows);
    const original = readFileSync(ledger, "utf8");
    const stamp = new Date(0).toISOString().replace(/[:.]/g, "-");
    writeFileSync(`${ledger}.bak-${stamp}`, "taken"); // the backup name is already in use
    const record = repairReplyTimes(new ChatLog(ledger), ledger, () => 0)!;
    expect(record.backup).toBe(`${ledger}.bak-${stamp}-1`);
    expect(readFileSync(`${ledger}.bak-${stamp}`, "utf8")).toBe("taken");
    expect(readFileSync(`${ledger}.bak-${stamp}-1`, "utf8")).toBe(original);
    expect(existsSync(`${ledger}.reply-times-${stamp}-1.json`)).toBe(true);
  });

  test("a record left without its backup is never written over: the next free name is used (PR #14 P2-1)", () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows } = nightAsLeftAt0802(T);
    const { ledger } = tmpLedger(rows);
    const stamp = new Date(0).toISOString().replace(/[:.]/g, "-");
    writeFileSync(`${ledger}.reply-times-${stamp}.json`, "OLDER-RECORD"); // its backup was removed
    const record = repairReplyTimes(new ChatLog(ledger), ledger, () => 0)!;
    expect(readFileSync(`${ledger}.reply-times-${stamp}.json`, "utf8")).toBe("OLDER-RECORD");
    expect(record.backup).toBe(`${ledger}.bak-${stamp}-1`);
    expect(existsSync(`${ledger}.bak-${stamp}`)).toBe(false);
    expect(JSON.parse(readFileSync(`${ledger}.reply-times-${stamp}-1.json`, "utf8")).fixes).toEqual(record.fixes);
  });

  test("when the backup cannot be made, the ledger is left as it was", () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows } = nightAsLeftAt0802(T);
    const { dir, ledger } = tmpLedger(rows);
    const original = readFileSync(ledger, "utf8");
    const log = new ChatLog(ledger);
    chmodSync(dir, 0o500); // no file can be made next to the ledger
    try {
      expect(() => repairReplyTimes(log, ledger, () => 0)).toThrow();
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(readFileSync(ledger, "utf8")).toBe(original);
    expect(repairFiles(ledger)).toEqual({ backups: [], records: [] });
  });
});

describe("swipedeck chat-repair (P2-2)", () => {
  async function repairedLedger() {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, what, handoff } = ledgerBefore(T);
    handoff.status = "received";
    rows.push(replyRow(handoff, HANDOFF_REPLY, T + 6 * 60 * MIN));
    const files = tmpLedger(rows);
    const original = readFileSync(files.ledger, "utf8");
    const record = repairReplyTimes(new ChatLog(files.ledger), files.ledger)!;
    expect(record.fixes.length).toBe(1);
    return { ...files, original, record, what };
  }
  const run = async (args: string[], flags: Record<string, string | true>, running = false) => {
    const lines: string[] = [];
    const code = await runChatRepair(args, flags, { out: (l) => lines.push(l), serverRunning: async () => running });
    return { code, text: lines.join("\n") };
  };

  test("list, then undo from the record (refused while the server runs)", async () => {
    const { ledger, original } = await repairedLedger();
    const listed = await run(["list"], { ledger });
    expect(listed.code).toBe(0);
    expect(listed.text).toContain("backups (1)");
    expect(listed.text).toContain("(1 change(s))");
    const record = repairFiles(ledger).records[0]!;
    const refused = await run(["undo", record], { ledger }, true);
    expect(refused.code).toBe(1);
    expect(refused.text).toContain("server seems to be running");
    const undone = await run(["undo", record], { ledger });
    expect(undone.code).toBe(0);
    expect(undone.text).toContain("put back 1 of 1");
    expect(readFileSync(ledger, "utf8")).toBe(original);
  });

  test("an undone repair stays undone: later starts do not repair those bubbles again (R2 P2-2)", async () => {
    const { ledger, original, record } = await repairedLedger();
    const undone = await run(["undo", repairFiles(ledger).records[0]!], { ledger });
    expect(undone.code).toBe(0);
    expect(undone.text).toContain("kept as they are from now on");
    expect(readFileSync(ledger, "utf8")).toBe(original);
    expect(JSON.parse(readFileSync(`${ledger}.repair-undone.json`, "utf8"))).toEqual({ v: 1, ids: record.fixes.map((f) => f.id).sort() });
    // The next start finds nothing to repair: no new backup, no new record, the ledger as it was.
    const files = repairFiles(ledger);
    expect(repairReplyTimes(new ChatLog(ledger), ledger)).toBeNull();
    expect(repairFiles(ledger)).toEqual(files);
    expect(readFileSync(ledger, "utf8")).toBe(original);
    // `clean` removes backups and records, never the list of undone repairs.
    expect((await run(["clean"], { ledger, yes: true })).text).toBe("removed 3 file(s)");
    expect(existsSync(`${ledger}.repair-undone.json`)).toBe(true);
    expect(repairReplyTimes(new ChatLog(ledger), ledger)).toBeNull();
  });

  test("an undone bubble holds back the bubbles after it under the same message, not other messages' (R2 P2-2)", () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { rows, handoff, tap } = ledgerBefore(T);
    handoff.status = "received";
    const at0802 = T + 6 * 60 * MIN;
    const a = replyRow(handoff, HANDOFF_REPLY, at0802);
    const b = replyRow(handoff, "担当には、急ぎではないと伝えてあります。", at0802 + 1, "");
    const c = replyRow(tap, QUESTION, at0802 + 3, "");
    rows.push(a, b, c);
    const ids = (fixes: { id: string }[]) => fixes.map((f) => f.id).sort();
    expect(ids(misdatedReplies(rows))).toEqual(ids([a, b, c]));
    // The first bubble held back: the one after it stays too; the other message's is repaired.
    expect(ids(misdatedReplies(rows, new Set([a.id])))).toEqual([c.id]);
    // The second held back: the first still moves, and stays before it.
    const fixes = misdatedReplies(rows, new Set([b.id]));
    expect(ids(fixes)).toEqual(ids([a, c]));
    expect(fixes.find((f) => f.id === a.id)!.after).toBeLessThan(b.at);
  });

  test("clean shows what it would remove, removes only with --yes, and can keep the newest", async () => {
    const { ledger } = await repairedLedger();
    expect(repairFiles(ledger).backups.length).toBe(1);
    const dry = await run(["clean"], { ledger });
    expect(dry.text).toContain("would remove 2 file(s)");
    expect(repairFiles(ledger).backups.length).toBe(1);
    const kept = await run(["clean"], { ledger, keep: "1", yes: true });
    expect(kept.text).toBe("nothing to remove");
    const removed = await run(["clean"], { ledger, yes: true });
    expect(removed.text).toBe("removed 2 file(s)");
    expect(repairFiles(ledger)).toEqual({ backups: [], records: [] });
    expect(existsSync(ledger)).toBe(true);
  });
});

describe("before a rollback to an older SWIPEDECK (P2-4)", () => {
  test("merge-follow-ups joins later follow-up bubbles into the first, as the older version keeps them", async () => {
    const T = Date.now() - 7 * 60 * MIN;
    const { historyPath, ledger } = tmpLedger(ledgerBefore(T).rows);
    const entries = journalOfTheNight();
    await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN }, entries).thread();
    const later = "別の作業の公開版も、同じ中身になりました。";
    entries.push(mail("WORKER"), bot(later));
    await start(historyPath, { lastSaid: later, lastActivityAt: Date.now() }, entries).thread();
    const yes = ledgerRows(ledger).find((r) => r.text === YES)!;
    const ids = (rows: ChatRow[]) => rows.filter((r) => r.replyTo === yes.id).map((r) => r.id);
    expect(ids(ledgerRows(ledger)).length).toBe(3);

    const lines: string[] = [];
    const code = await runChatRepair(["merge-follow-ups"], { ledger }, { out: (l) => lines.push(l), serverRunning: async () => false });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("joined 1 follow-up bubble(s)");
    const rows = ledgerRows(ledger);
    expect(ids(rows)).toEqual([digest("agent-reply", CHANNEL, yes.id), followUpBubbleId(CHANNEL, yes.id)]);
    // The older version writes `agent-reply-more` as every reply after the first bubble's: the same
    // text, so it has nothing to place again.
    expect(rows.find((r) => r.id === followUpBubbleId(CHANNEL, yes.id))!.text).toBe([REBUILT, DONE, later].join("\n\n"));
    expect(repairFiles(ledger).backups.length).toBe(1);
    // Nothing more to join the second time.
    expect(mergeFollowUps(new ChatLog(ledger), ledger, followUpBubbleId).merged).toBe(0);
  });

  async function ledgerWithFollowUps() {
    const T = Date.now() - 7 * 60 * MIN;
    const { historyPath, ledger } = tmpLedger(ledgerBefore(T).rows);
    const entries = journalOfTheNight();
    await start(historyPath, { lastSaid: DONE, lastActivityAt: T + 5 * 60 * MIN }, entries).thread();
    const later = "別の作業の公開版も、同じ中身になりました。";
    entries.push(mail("WORKER"), bot(later), mail("WORKER"), bot("三つ目の追記です。"));
    await start(historyPath, { lastSaid: "三つ目の追記です。", lastActivityAt: Date.now() }, entries).thread();
    return ledger;
  }
  /** Each write of the ledger counted; the ones in `failAt` (1 = the first write) fail as a full disk would. */
  function failingLog(ledger: string, failAt: number[]) {
    const log = new ChatLog(ledger);
    let writes = 0;
    let inner = false;
    for (const name of ["save", "reject", "replace"] as const) {
      const real = (log as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!.bind(log);
      (log as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => {
        // `save` writes through `replace`: count the outer call only.
        if (inner) return real(...a);
        writes++;
        if (failAt.includes(writes)) throw new Error("disk full");
        inner = true;
        try { return real(...a); } finally { inner = false; }
      };
    }
    return { log, writes: () => writes };
  }

  test("merge-follow-ups joins and removes in one write, so a failure leaves the ledger as it was (R2 P2-3)", async () => {
    const ledger = await ledgerWithFollowUps();
    const before = readFileSync(ledger, "utf8");
    const followUps = (rows: ChatRow[]) => rows.filter((r) => r.role === "agent" && r.replyTo && r.id !== digest("agent-reply", CHANNEL, r.replyTo));
    expect(followUps(ledgerRows(ledger)).length).toBe(3);

    // The auditor's failure (the second write fails) cannot happen: there is only one write.
    const broken = failingLog(ledger, [2]);
    expect(mergeFollowUps(broken.log, ledger, followUpBubbleId).merged).toBeGreaterThan(0);
    expect(broken.writes()).toBe(1);
    const merged = readFileSync(ledger, "utf8");
    const texts = ledgerRows(ledger).filter((r) => r.role === "agent").flatMap((r) => r.text.split("\n\n"));
    expect(texts.length).toBe(new Set(texts).size);

    // When the one write fails, the ledger is exactly as it was, and the merge can simply run again.
    writeFileSync(ledger, before);
    const failed = failingLog(ledger, [1]);
    expect(() => mergeFollowUps(failed.log, ledger, followUpBubbleId)).toThrow("disk full");
    expect(readFileSync(ledger, "utf8")).toBe(before);
    expect(mergeFollowUps(new ChatLog(ledger), ledger, followUpBubbleId).merged).toBeGreaterThan(0);
    expect(readFileSync(ledger, "utf8")).toBe(merged);
    const parents = followUps(ledgerRows(ledger)).map((r) => r.replyTo);
    expect(parents.length).toBe(new Set(parents).size);
  });
});
