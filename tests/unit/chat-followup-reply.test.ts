// Item #406 (fifth round): every real bot reply reaches a bubble, whatever cut into its turn.
// `orca agent read` gives each entry only its kind and role. Orca mail notices (Orca's own header)
// and Orca's automatic resume (Orca's exact prompt) are `user` entries that are nobody's words:
// a reply sent after one of them still belongs to the owner's message. Orca's `lastSaid` preview is
// cut at 280 characters with no mark: the preview ends with an ellipsis and never leaves `**` open.
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatLog } from "../../src/server/chat-log";
import { createApp } from "../../src/server";
import { extractAgentTurns, heldReplyCount, type RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import { CHAT_TEXT_MAX, ORCA_PREVIEW_CHARS, ORCA_RESUME_PROMPT, saidShownIn, type AgentThread } from "../../src/shared/agent-chat";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const MAIL = "──── From: ORCA_SESSION_ID:4AD561F9 (orca_session_id:4ad561f9) (status) ────\nSubject: 進捗";
const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
const bot = (text: string): RawAgentReadEntry => ({ kind: "message", role: "assistant", text });

/** Orca's own cut of a preview: the first 280 UTF-16 units, no mark. */
const orcaCut = (text: string) => text.length <= ORCA_PREVIEW_CHARS ? text : text.slice(0, ORCA_PREVIEW_CHARS);

const FIRST = "Now let me send the coordination notes.";
const ANSWER = "## 実装依頼書の感想\n\n**全体として、よくできた依頼書です。** 3 人分の要望の重なりをまとめています。";
const AGAIN = "途中で英語の一言が混ざってしまいました。すみません。改めて、回答をまとめてお送りします。\n\n" +
  "[抜けのある質問を送る前に Bot へ突き返す機能](item:420)は、了承として受け取りました。".repeat(2) +
  "\n\n## 実装依頼書の感想\n\n**全体として、よくできた依頼書です。** 3 人分の要望の重なりをまとめ、食い違いをはっきり書いています。" +
  "\n\n| | 気づいた点 | どうするか |\n|---|---|---|\n| 1 | 通知 | 3 環境で同じ仕組みにする |\n| 5 | 同じ処理を 5 つの作業が同時にさわる | 順番に入れます |";

/**
 * The clock stands still and moves a second when the owner sends, the bot speaks or the chat is read. With
 * the real clock, "when it was said" and "when it was read" were the same or a few ms apart, by chance.
 */
function tick(): number {
  const next = Date.now() + 1_000;
  setSystemTime(new Date(next));
  return next;
}
afterEach(() => { setSystemTime(); });

function harness(historyStorePath: string | null = null) {
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const chat = { id: "chat-home", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" };
  const journal = { state: "done" as string | undefined, entries: [] as RawAgentReadEntry[] };
  const reads: string[] = [];
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null,
    allowedHosts: ["127.0.0.1"], lexiconPath: null, historyStorePath, inboxStorePath: null,
    inboxToken: randomUUID(), botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] }, chatCacheTtlMs: 0,
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [{ id: "bot-1", name: "Studio", paused: false }] });
        case "bot chats": return ok({ bot: "Studio", chats: [{ ...chat }] });
        case "bot item": return ok({ items: [], counts: {} });
        case "agent read":
          reads.push(args[2]!);
          return ok({ orcaSessionId: args[2], kind: "chat", ...(journal.state ? { state: journal.state } : {}), entries: journal.entries });
        case "agent send": {
          const text = (args.find((a) => a.startsWith("--text=")) ?? "").slice("--text=".length);
          chat.lastAsked = text;
          chat.lastActivityAt = Date.now();
          journal.entries.push(user(text));
          journal.state = "working";
          return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
        }
        default: throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });
  const post = async (path: string, body: unknown) => {
    const res = await app.fetch(new Request("http://127.0.0.1" + path, {
      method: "POST",
      headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify(body),
    }));
    return (await res.json()) as any;
  };
  /** The bot adds entries; Orca's preview follows its last reply. */
  const botSays = (entries: RawAgentReadEntry[], state?: string) => {
    journal.entries.push(...entries);
    journal.state = state;
    const last = [...journal.entries].reverse().find((e) => e.role === "assistant" && e.text !== "NO_REPLY");
    if (last) chat.lastSaid = orcaCut(last.text!);
    chat.lastActivityAt = tick();
  };
  const thread = async () => {
    tick();
    return (await post("/api/agent/thread", { agent: "Studio" })) as AgentThread;
  };
  const send = async (text: string) => {
    const first = await thread();
    tick();
    const receipt = await post("/api/agent/message", { agent: "Studio", channel: first.selected, text, requestId: randomUUID(), confirmSend: true });
    expect(receipt.ok).toBe(true);
  };
  const bubbles = (t: AgentThread) => t.messages.map((m) => [m.role, m.text, m.status]);
  return { dispose: () => app.inbox?.dispose(), post, reads, journal, chat, botSays, thread, send, bubbles };
}

describe("extractAgentTurns: what cuts into a turn", () => {
  test("Orca mail closes the main reply; the bot's replies after it are the turn's follow-ups", () => {
    const turns = extractAgentTurns([
      user("実装依頼書の内容どう思った？"), bot(FIRST), bot(ANSWER), user(MAIL), bot(AGAIN), bot("NO_REPLY"),
      user("デスクトップの別件"), bot("別件の答え"),
    ]);
    expect(turns.map((t) => [t.userText, t.assistantTexts, t.followUpTexts, t.isLastTurn])).toEqual([
      ["実装依頼書の内容どう思った？", [FIRST, ANSWER], [AGAIN], false],
      ["デスクトップの別件", ["別件の答え"], [], true],
    ]);
    // Mail text is never a turn and never a reply.
    expect(JSON.stringify(turns)).not.toContain("Subject");
  });

  test("Orca's automatic resume continues the same turn; the owner's own copy of it is a turn", () => {
    const entries = [user("表を直して"), bot("途中まで直しました。"), user(ORCA_RESUME_PROMPT), bot("残りも直しました。")];
    expect(extractAgentTurns(entries).map((t) => [t.userText, t.assistantTexts, t.isLastTurn])).toEqual([
      ["表を直して", ["途中まで直しました。", "残りも直しました。"], true],
    ]);
    expect(extractAgentTurns(entries, { ownerTexts: new Set([ORCA_RESUME_PROMPT]) }).map((t) => [t.userText, t.assistantTexts])).toEqual([
      ["表を直して", ["途中まで直しました。"]],
      [ORCA_RESUME_PROMPT, ["残りも直しました。"]],
    ]);
    // Close wording is a person's prompt, so it starts a turn.
    expect(extractAgentTurns([user("表を直して"), user("Continue where you left off."), bot("はい")]).length).toBe(2);
  });

  test("text the owner sent is the owner's turn, even when it reads like Orca mail", () => {
    const entries = [user("進捗は？"), bot("順調です。"), user(MAIL), bot("メールの件、了解です。")];
    expect(extractAgentTurns(entries).map((t) => [t.userText, t.assistantTexts, t.followUpTexts])).toEqual([
      ["進捗は？", ["順調です。"], ["メールの件、了解です。"]],
    ]);
    expect(extractAgentTurns(entries, { ownerTexts: new Set([MAIL]) }).map((t) => [t.userText, t.assistantTexts, t.followUpTexts])).toEqual([
      ["進捗は？", ["順調です。"], []],
      [MAIL, ["メールの件、了解です。"], []],
    ]);
  });

  test("heldReplyCount finds how many replies a saved bubble holds", () => {
    expect(heldReplyCount({ text: "a\n\nb" }, ["a", "b", "c"])).toBe(2);
    expect(heldReplyCount({ text: "a" }, ["a", "b"])).toBe(1);
    expect(heldReplyCount({ text: "x" }, ["a", "b"])).toBe(0);
    // A first reply over the kept length fills the bubble alone: the later replies are not in it.
    const long = "長".repeat(CHAT_TEXT_MAX + 100);
    expect(heldReplyCount({ text: long.slice(0, CHAT_TEXT_MAX) }, [long, "b", "c"])).toBe(1);
  });
});

describe("sync: a reply sent again in the same turn becomes a bubble", () => {
  test("mail cuts in, the bot answers again: both replies are bubbles, in full, and the preview hides", async () => {
    const h = harness();
    await h.send("実装依頼書の内容どう思った？");
    h.botSays([bot(FIRST), bot(ANSWER)], "working");
    expect((await h.thread()).working).toBe(true);
    // Orca mail joins the running turn: the main reply is placed, so mail never stalls it.
    h.botSays([user(MAIL)], "working");
    let t = await h.thread();
    expect(h.bubbles(t)).toEqual([
      ["owner", "実装依頼書の内容どう思った？", "received"],
      ["agent", FIRST + "\n\n" + ANSWER, "received"],
    ]);
    // The Stop hook sends the reply back and the bot sends the whole answer again.
    h.botSays([bot(AGAIN)], "done");
    expect(h.chat.lastSaid.length).toBe(ORCA_PREVIEW_CHARS);
    t = await h.thread();
    expect(h.bubbles(t)).toEqual([
      ["owner", "実装依頼書の内容どう思った？", "received"],
      ["agent", FIRST + "\n\n" + ANSWER, "received"],
      ["agent", AGAIN, "received"],
    ]);
    expect(t.recent?.said).toBeUndefined();
    expect(JSON.stringify(t.messages)).not.toContain("Subject: 進捗");
    // Each unseen reply is looked up once; later polls do not read the journal again.
    const reads = h.reads.length;
    await h.thread();
    await h.thread();
    expect(h.reads.length).toBe(reads);
    // A further reply after more mail is a bubble of its own, dated when it arrived here: the earlier
    // bubbles keep their words and their time.
    const before = t.messages.map((m) => [m.id, m.at]);
    h.botSays([user(MAIL), bot("追記: 表の 5 行目も直しました。")], "done");
    t = await h.thread();
    expect(h.bubbles(t).slice(1)).toEqual([
      ["agent", FIRST + "\n\n" + ANSWER, "received"],
      ["agent", AGAIN, "received"],
      ["agent", "追記: 表の 5 行目も直しました。", "received"],
    ]);
    expect(t.messages.slice(0, 3).map((m) => [m.id, m.at])).toEqual(before);
    expect(t.messages[3]!.at).toBe(Date.now());
    expect(t.messages[3]!.at).toBe(h.chat.lastActivityAt + 1_000);
  });

  for (const [field, cap] of [["text", 2000], ["wireText", 6096]] as const) {
    const full = "長".repeat(cap + 50);
    test(`${field} accepts a truncated prefix only at its own legacy cap`, () => {
      for (const length of [cap - 1, cap, cap + 1]) {
        const saved = { text: "添付あり", [field]: full.slice(0, length) };
        expect(heldReplyCount(saved, [full, AGAIN])).toBe(length === cap ? 1 : 0);
      }
    });

    for (const span of [false, true]) {
      test(`legacy ${field} at ${cap} with replySpan=${span} keeps the follow-up after restart`, async () => {
        const dir = mkdtempSync(join(tmpdir(), "chat-upgrade-"));
        const path = join(dir, "history.json");
        const before = harness(path);
        try {
          await before.send("調査をお願いします。");
          before.botSays([bot(full), user(MAIL)], "working");
          const first = await before.thread();
          expect(first.messages[1]?.text).toBe(full);
          // Keep the real reply ID and owner linkage, but persist the previous version's truncation.
          const log = new ChatLog(path + ".messages");
          const reply = log.find(first.messages[1]!.id)!;
          expect(reply.replySpan).toEqual({ from: 0, count: 1 });
          const text = field === "text" ? full.slice(0, cap) : "添付あり";
          log.save({ ...reply, text, [field]: full.slice(0, cap), replySpan: span ? reply.replySpan : undefined });

          const after = harness(path);
          try {
            after.botSays([...before.journal.entries, bot(AGAIN)], "done");
            const expected = [
              ["owner", "調査をお願いします。", "received"],
              ["agent", text, "received"],
              ["agent", AGAIN, "received"],
            ];
            expect(after.bubbles(await after.thread())).toEqual(expected);
            expect(after.bubbles(await after.thread())).toEqual(expected);
          } finally { after.dispose(); }
        } finally {
          before.dispose();
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  }

  test("a first reply over the text limit: the reply after mail is still its own bubble", async () => {
    const h = harness();
    const LONG = ANSWER + "\n\n" + "補足の段落です。表の行ごとに、気づいた点と直し方を順に書きます。".repeat(Math.ceil(CHAT_TEXT_MAX / 30));
    expect(LONG.length).toBeGreaterThan(CHAT_TEXT_MAX);
    await h.send("実装依頼書の内容どう思った？");
    h.botSays([bot(LONG), user(MAIL)], "working");
    let t = await h.thread();
    expect(h.bubbles(t).at(-1)).toEqual(["agent", LONG.slice(0, CHAT_TEXT_MAX), "received"]);
    h.botSays([bot(AGAIN)], "done");
    t = await h.thread();
    expect(h.bubbles(t)).toEqual([
      ["owner", "実装依頼書の内容どう思った？", "received"],
      ["agent", LONG.slice(0, CHAT_TEXT_MAX), "received"],
      ["agent", AGAIN, "received"],
    ]);
  });

  test("two replies in one turn with nothing between them stay one bubble", async () => {
    const h = harness();
    await h.send("進捗は？");
    h.botSays([bot("一通目です。"), bot("二通目です。")], "done");
    const t = await h.thread();
    expect(h.bubbles(t)).toEqual([["owner", "進捗は？", "received"], ["agent", "一通目です。\n\n二通目です。", "received"]]);
  });

  test("a reply placed before the turn ended (unknown state) still gets the rest as a bubble", async () => {
    const h = harness();
    await h.send("進捗は？");
    h.botSays([bot("一通目です。")], undefined);
    expect(h.bubbles(await h.thread()).at(-1)).toEqual(["agent", "一通目です。", "received"]);
    h.botSays([bot("言い直します。二通目の、正式な回答です。")], "done");
    const t = await h.thread();
    expect(h.bubbles(t).slice(1)).toEqual([
      ["agent", "一通目です。", "received"],
      ["agent", "言い直します。二通目の、正式な回答です。", "received"],
    ]);
    expect(t.recent?.said).toBeUndefined();
  });

  test("Orca's automatic resume inside the turn: the reply after it is the owner's answer", async () => {
    const h = harness();
    await h.send("表を直して");
    // The usage limit stops the turn before any reply; Orca resumes it later.
    h.botSays([], undefined);
    expect(h.bubbles(await h.thread())).toEqual([["owner", "表を直して", "accepted"]]);
    h.chat.lastAsked = ORCA_RESUME_PROMPT;
    h.botSays([user(ORCA_RESUME_PROMPT)], "working");
    let t = await h.thread();
    expect(t.working).toBe(true);
    expect(t.recent?.auto).toBe("resume");
    h.botSays([bot("表を直しました。")], "done");
    t = await h.thread();
    expect(h.bubbles(t)).toEqual([["owner", "表を直して", "received"], ["agent", "表を直しました。", "received"]]);
    expect(JSON.stringify(t)).not.toContain("Continue where you left off");
  });

  test("resume after a partial reply: the rest arrives as a second bubble", async () => {
    const h = harness();
    await h.send("表を直して");
    h.botSays([bot("途中まで直しました。")], undefined);
    expect(h.bubbles(await h.thread()).at(-1)).toEqual(["agent", "途中まで直しました。", "received"]);
    h.chat.lastAsked = ORCA_RESUME_PROMPT;
    h.botSays([user(ORCA_RESUME_PROMPT), bot("残りの 3 行も直しました。これで全部です。")], "done");
    const t = await h.thread();
    expect(h.bubbles(t).slice(1)).toEqual([
      ["agent", "途中まで直しました。", "received"],
      ["agent", "残りの 3 行も直しました。これで全部です。", "received"],
    ]);
    expect(t.recent?.auto).toBe("resume");
    expect(t.recent?.said).toBeUndefined();
  });

  test("a short reply after the resume, joined into one bubble, is not shown again as the preview", async () => {
    const h = harness();
    await h.send("表を直して");
    h.chat.lastAsked = ORCA_RESUME_PROMPT;
    h.botSays([bot("途中まで。"), user(ORCA_RESUME_PROMPT), bot("残りも直しました。")], "done");
    const t = await h.thread();
    expect(h.bubbles(t).slice(1)).toEqual([["agent", "途中まで。\n\n残りも直しました。", "received"]]);
    expect(t.recent?.said).toBeUndefined();
  });

  test("a short reply after mail that repeats a paragraph of an older bubble still becomes a bubble", async () => {
    const h = harness();
    await h.send("最初の質問");
    h.botSays([bot("前置きの説明です。\n\n了解しました。")], "done");
    await h.thread();
    await Bun.sleep(5); // a later message, not the same millisecond
    await h.send("二つ目の質問");
    h.botSays([bot("二つ目の答えです。")], "done");
    expect(h.bubbles(await h.thread()).length).toBe(4);
    h.botSays([user(MAIL), bot("了解しました。")], "done");
    const t = await h.thread();
    expect(h.bubbles(t)).toEqual([
      ["owner", "最初の質問", "received"],
      ["agent", "前置きの説明です。\n\n了解しました。", "received"],
      ["owner", "二つ目の質問", "received"],
      ["agent", "二つ目の答えです。", "received"],
      ["agent", "了解しました。", "received"],
    ]);
    expect(t.recent?.said).toBeUndefined();
  });

  test("a desktop reply with the same words as the last placed reply still shows as the preview", async () => {
    const h = harness();
    await h.send("表を直して");
    h.chat.lastAsked = ORCA_RESUME_PROMPT;
    h.botSays([bot("途中まで。"), user(ORCA_RESUME_PROMPT), bot("残りも直しました。")], "done");
    expect((await h.thread()).recent?.said).toBeUndefined();
    h.botSays([user("デスクトップから"), bot("残りも直しました。")], "done");
    expect((await h.thread()).recent?.said).toBe("残りも直しました。");
  });

  test("a desktop turn's reply is not imported; its preview stays, read once", async () => {
    const h = harness();
    await h.send("進捗は？");
    h.botSays([bot("順調です。")], "done");
    await h.thread();
    h.botSays([user("デスクトップから別件"), bot("別件には、明日の朝までに答えます。")], "done");
    const t = await h.thread();
    expect(h.bubbles(t).map((b) => b[1])).toEqual(["進捗は？", "順調です。"]);
    expect(t.recent?.said).toBe("別件には、明日の朝までに答えます。");
    const reads = h.reads.length;
    await h.thread();
    expect(h.reads.length).toBe(reads);
  });
});

describe("the recent preview", () => {
  test("saidShownIn: the preview counts as shown when a bubble holds it, from the start or later on", () => {
    const bubble = [{ text: FIRST + "\n\n" + ANSWER }];
    expect(saidShownIn(bubble, FIRST)).toBe(true);
    expect(saidShownIn(bubble, orcaCut(ANSWER).replace(/\n/g, " "))).toBe(true);
    expect(saidShownIn(bubble, "まったく別の返事で、どの吹き出しにもありません。")).toBe(false);
    // Too short to be sure: not hidden.
    expect(saidShownIn([{ text: "はい、わかりました。それでは" }], "わかりました")).toBe(false);
    // A short sentence that only matches a paragraph inside a bubble may be a new reply: not hidden
    // here (the server decides when it is the very reply it placed).
    expect(saidShownIn([{ text: "途中まで。\n\n残りも直しました。" }], "残りも直しました。")).toBe(false);
  });

  test("Orca's cut is marked by the server", async () => {
    const h = harness();
    h.chat.lastSaid = orcaCut(AGAIN);
    expect((await h.thread()).recent).toMatchObject({ saidCut: true });
    h.chat.lastSaid = "短い返事です。";
    expect((await h.thread()).recent?.saidCut).toBeUndefined();
  });

  test("a whole reply exactly Orca's length is not marked cut; the journal is asked once", async () => {
    const h = harness();
    const whole = "ちょうど二百八十字の返事。".repeat(40).slice(0, ORCA_PREVIEW_CHARS);
    h.journal.entries.push(user("デスクトップから"), bot(whole));
    h.chat.lastSaid = whole;
    let t = await h.thread();
    expect(t.recent?.said).toBe(whole);
    expect(t.recent?.saidCut).toBeUndefined();
    const reads = h.reads.length;
    await h.thread();
    expect(h.reads.length).toBe(reads);
    // The same start, but the reply in the journal goes on: Orca cut it.
    h.journal.entries.push(user("もう一度"), bot(whole + "の続きです。"));
    h.chat.lastSaid = orcaCut(whole + "の続きです。");
    h.chat.lastActivityAt += 1;
    t = await h.thread();
    expect(t.recent?.saidCut).toBe(true);
  });
});

describe("renderChatPreview with a cut end", () => {
  let dom: InstalledDom;
  let md: typeof import("../../src/client/markdown");
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    md = await import("../../src/client/markdown");
  });
  afterAll(() => dom.restore());
  const preview = (raw: string, cut: boolean) => {
    const root = document.createElement("div");
    md.renderChatPreview(root, raw, { cut });
    return root as unknown as MiniElement;
  };

  test("an open bold is closed after the ellipsis: no stray **, the words stay bold", () => {
    const raw = "改めて、回答をまとめてお送りします。 ## 実装依頼書の感想 **全体とし";
    const root = preview(raw, true);
    // The heading marker goes and the heading starts its own line.
    expect(root.textContent).toBe("改めて、回答をまとめてお送りします。実装依頼書の感想 全体とし…");
    expect(root.querySelectorAll("p")).toHaveLength(2);
    expect(root.querySelector("strong")?.textContent).toBe("全体とし…");
    expect(root.textContent).not.toContain("*");
  });

  test("open code and strike spans close too; half a cut ** is dropped", () => {
    expect(preview("設定は `bun run bui", true).querySelector("code")?.textContent).toBe("bun run bui…");
    const del = preview("~~古い案は取り下", true);
    expect(del.querySelector("del")?.textContent).toBe("古い案は取り下…");
    const half = preview("ここで **太字は閉じた** あとに *", true);
    expect(half.textContent).toBe("ここで 太字は閉じた あとに…");
    expect(half.querySelectorAll("strong").length).toBe(1);
  });

  test("single and triple emphasis close too; open bold and code both close, code first", () => {
    const mixed = preview("a **b `c", true);
    expect(mixed.textContent).toBe("a b c…");
    expect(mixed.querySelector("strong code")?.textContent).toBe("c…");
    const em = preview("*斜体の途中", true);
    expect(em.querySelector("em")?.textContent).toBe("斜体の途中…");
    const both = preview("***三つ", true);
    expect(both.textContent).toBe("三つ…");
    expect(both.querySelector("em strong")?.textContent).toBe("三つ…");
    const nested = preview("**a *b", true);
    expect(nested.querySelector("strong em")?.textContent).toBe("b…");
    // Half of a cut closing pair is dropped; a closed span and a spaced * stay as they are.
    expect(preview("**太字*", true).querySelector("strong")?.textContent).toBe("太字…");
    expect(preview("*斜体*", true).querySelector("em")?.textContent).toBe("斜体");
    const math = preview("2 * 3 = 6 と **強", true);
    expect(math.textContent).toBe("2 * 3 = 6 と 強…");
    expect(math.querySelector("strong")?.textContent).toBe("強…");
  });

  test("a whole preview is unchanged: no ellipsis, an unpaired ** stays visible", () => {
    expect(preview("**全体とし", false).textContent).toBe("**全体とし");
    expect(preview("閉じた **太字** です。", true).textContent).toBe("閉じた 太字 です。…");
  });
});

describe("Item #532: extractAgentTurns structural suppression of intermediate chatter", () => {
  const sys = (text: string): RawAgentReadEntry => ({ kind: "message", role: "system", text });
  const tool = (name: string): RawAgentReadEntry => ({ kind: "tool", name });

  test("XBR real journal: intermediate I'll wait chatter is suppressed during working and on done", async () => {
    const workingEntries: RawAgentReadEntry[] = [
      user("確認して"),
      tool("execute"),
      bot("I'll wait for execute."),
      tool("read_file"),
      bot("I'll wait for read_file."),
      tool("invoke_subagent"),
      sys("Ran subagent"),
      bot("I'll wait for subagent 1."),
      bot("I'll wait for subagent 2."),
    ];
    const whileWorking = extractAgentTurns(workingEntries, { holdOpenLast: true });
    expect(whileWorking).toHaveLength(1);
    expect(whileWorking[0]!.assistantTexts).toEqual([]);
    expect(whileWorking[0]!.assistantAt).toEqual([]);

    const finalReport = "最終報告です。問題ありません。";
    const doneEntries: RawAgentReadEntry[] = [...workingEntries, sys("Subagent done"), bot(finalReport)];
    const whenDone = extractAgentTurns(doneEntries, { holdOpenLast: false });
    expect(whenDone[0]!.assistantTexts).toEqual([finalReport]);
    expect(whenDone[0]!.assistantAt).toEqual([doneEntries.length - 1]);

    // Sync integration check: working emits 0 bot bubbles, done emits only the final report.
    const h = harness();
    await h.send("確認して");
    h.botSays(workingEntries.slice(1), "working");
    expect(h.bubbles(await h.thread())).toEqual([["owner", "確認して", "accepted"]]);
    h.botSays([sys("Subagent done"), bot(finalReport)], "done");
    expect(h.bubbles(await h.thread())).toEqual([
      ["owner", "確認して", "received"],
      ["agent", finalReport, "received"],
    ]);
  });

  test("language-independent suppression: Japanese wait before system + final report", () => {
    const entries: RawAgentReadEntry[] = [user("お願い"), bot("待ちます"), sys("Ran subagent"), bot("最終報告")];
    const turns = extractAgentTurns(entries);
    expect(turns[0]!.assistantTexts).toEqual(["最終報告"]);
    expect(turns[0]!.assistantAt).toEqual([3]);
  });

  test("trailing system or system + NO_REPLY keeps the completed reply before it", () => {
    const withNoReply = extractAgentTurns([user("お願い"), bot("完了しました。"), sys("bg done"), bot("NO_REPLY")]);
    expect(withNoReply[0]!.assistantTexts).toEqual(["完了しました。"]);
    expect(withNoReply[0]!.assistantAt).toEqual([1]);

    const trailingSys = extractAgentTurns([user("お願い"), bot("完了しました。"), sys("bg done")]);
    expect(trailingSys[0]!.assistantTexts).toEqual(["完了しました。"]);
    expect(trailingSys[0]!.assistantAt).toEqual([1]);
  });

  test("consecutive final assistant replies without tool or system between them are both kept", () => {
    const turns = extractAgentTurns([user("お願い"), bot("途中"), tool("Bash"), bot("最終1"), bot("最終2")]);
    expect(turns[0]!.assistantTexts).toEqual(["最終1", "最終2"]);
    expect(turns[0]!.assistantAt).toEqual([3, 4]);
  });

  test("confirmed replies before MAIL and ORCA_RESUME_PROMPT survive later tools and holdOpenLast: true with matching *At arrays", () => {
    const mailEntries: RawAgentReadEntry[] = [
      user("実装して"),
      bot("途中0"),
      tool("Bash"),
      bot("確定1"),
      user(MAIL),
      bot("途中M"),
      tool("Bash"),
      bot("未確定M"),
    ];
    const mailWorking = extractAgentTurns(mailEntries, { holdOpenLast: true });
    expect(mailWorking[0]!.assistantTexts).toEqual(["確定1"]);
    expect(mailWorking[0]!.assistantAt).toEqual([3]);
    expect(mailWorking[0]!.followUpTexts).toEqual([]);
    expect(mailWorking[0]!.followUpAt).toEqual([]);
    expect(mailWorking[0]!.assistantTexts.length).toBe(mailWorking[0]!.assistantAt.length);
    expect(mailWorking[0]!.followUpTexts.length).toBe(mailWorking[0]!.followUpAt.length);

    const mailDone = extractAgentTurns([...mailEntries, bot("確定M")], { holdOpenLast: false });
    expect(mailDone[0]!.assistantTexts).toEqual(["確定1"]);
    expect(mailDone[0]!.assistantAt).toEqual([3]);
    expect(mailDone[0]!.followUpTexts).toEqual(["未確定M", "確定M"]);
    expect(mailDone[0]!.followUpAt).toEqual([7, 8]);

    const resumeEntries: RawAgentReadEntry[] = [
      user("表を直して"),
      bot("途中R"),
      tool("Bash"),
      bot("前半確定"),
      user(ORCA_RESUME_PROMPT),
      tool("Bash"),
      bot("後半作業中"),
    ];
    const resumeWorking = extractAgentTurns(resumeEntries, { holdOpenLast: true });
    expect(resumeWorking[0]!.assistantTexts).toEqual(["前半確定"]);
    expect(resumeWorking[0]!.assistantAt).toEqual([3]);
    expect(resumeWorking[0]!.assistantTexts.length).toBe(resumeWorking[0]!.assistantAt.length);

    const resumeDone = extractAgentTurns([...resumeEntries, sys("bg"), bot("後半確定")], { holdOpenLast: false });
    expect(resumeDone[0]!.assistantTexts).toEqual(["前半確定", "後半確定"]);
    expect(resumeDone[0]!.assistantAt).toEqual([3, 8]);
    expect(resumeDone[0]!.assistantTexts.length).toBe(resumeDone[0]!.assistantAt.length);
  });
});
