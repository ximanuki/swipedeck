// "Orca の直近の会話": the bot's latest reply said in Orca itself (not sent from here).
//
// Orca's `bot chats` gives only `lastSaid`: the reply flattened into one line and cut at a fixed
// length (200 since Orca 1.4.312; SWIPEDECK once assumed 280, so a 200-character cut was never
// marked, ended with no "…" and left its `**` showing). The chat's journal (`orca agent read`) holds
// the whole reply: the server sends it as `recent.saidFull` and the dialog draws it like a reply
// bubble, a long one folded under "続きを読む". Without the journal the flattened preview gets its
// lines back, no raw marks, and the "…" of the cut. A fake `orca` CLI only: no real Orca is called.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createApp } from "../../src/server";
import { OrcaChats, type RawAgentReadEntry } from "../../src/server/agent-channels";
import { dropCutLinkTail } from "../../src/server/bot-reply-attachments";
import { RECENT_LOOKUP_WAIT_MS } from "../../src/server/agent-chat";
import type { OrcaAdapter } from "../../src/server/orca-adapter";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import { ORCA_PREVIEW_CHARS, ORCA_PREVIEW_MIN_CUT, ORCA_RESUME_PROMPT, RECENT_SAID_FULL_MAX, type AgentThread } from "../../src/shared/agent-chat";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
const bot = (text: string): RawAgentReadEntry => ({ kind: "message", role: "assistant", text });
const CUT_NOTE = "ここに表示できるのはここまでです。続きは Orca でこの会話を開くと読めます。";
/** Orca's own preview of a reply: one line, cut at its length, no mark of the cut. */
const orcaPreview = (text: string) => text.replace(/\s*\n\s*/g, " ").slice(0, ORCA_PREVIEW_CHARS);

// A made-up reply, shaped like the ones that broke: a lead-in, a list, a paragraph, and a list item
// whose bold runs past Orca's cut.
const LONG = [
  "見積もりのたたき台づくりを Studio に頼みました。中身は先週の打ち合わせでいただいた依頼書のとおりに作ってもらいます。",
  "ただ、作り始める前に、依頼書の「確かめること」にある 3 点が Studio から届きます。",
  "- 宛名を何にするか",
  "- 単価を書くか、口頭で伝えるか",
  "- 去年の数字を並べるか",
  "",
  "あわせて、資料を読んで気になったことを 2 つ、Studio に伝えてあります。",
  "",
  "- **詳しい版の締め切り**：来週の木曜で間に合うかを先に聞いています。",
  "- **表の書き方**：前回と同じ並びにそろえます。",
  "",
  "## 次にすること",
  "",
  "届いたらこのチャットでお知らせします。",
].join("\n");

function harness(readDelay: () => number = () => 0) {
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const chat = { id: "chat-home", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" };
  const journal = { readable: true, state: "done", entries: [] as RawAgentReadEntry[] };
  const reads: string[] = [];
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null,
    allowedHosts: ["127.0.0.1"], lexiconPath: null, historyStorePath: null, inboxStorePath: null,
    inboxToken: randomUUID(), botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] }, chatCacheTtlMs: 0,
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [{ id: "bot-1", name: "Studio", paused: false }] });
        case "bot chats": return ok({ bot: "Studio", chats: [{ ...chat }] });
        case "bot item": return ok({ items: [], counts: {} });
        case "agent read":
          reads.push(args[2]!);
          if (readDelay()) await Bun.sleep(readDelay());
          if (!journal.readable) return { code: 1, stdout: "", stderr: "unavailable" };
          return ok({ orcaSessionId: args[2], kind: "chat", state: journal.state, entries: journal.entries });
        default: throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });
  const thread = async () => {
    const res = await app.fetch(new Request("http://127.0.0.1/api/agent/thread", {
      method: "POST",
      headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify({ agent: "Studio" }),
    }));
    return (await res.json()) as AgentThread;
  };
  /** The bot answers in Orca itself; Orca's preview follows its last reply that is not NO_REPLY. */
  const botSays = (...entries: RawAgentReadEntry[]) => {
    journal.entries.push(...entries);
    const last = [...journal.entries].reverse().find((e) => e.role === "assistant" && e.text !== "NO_REPLY");
    if (last) chat.lastSaid = orcaPreview(last.text!);
    chat.lastActivityAt += 1000;
  };
  return { chat, journal, reads, thread, botSays };
}

describe("the server sends the whole reply behind Orca's preview", () => {
  test("Orca's 200-character cut is a cut: the whole reply comes from the journal, lines and Markdown kept", async () => {
    const h = harness();
    h.botSays(user("デスクトップからの相談"), bot(LONG), bot("NO_REPLY"));
    expect(h.chat.lastSaid.length).toBe(200);
    // As in the owner's report: the cut leaves a bold open, list markers run into the line.
    expect(h.chat.lastSaid).toMatch(/ - \*\*詳しい版$/);
    expect(h.chat.lastSaid).not.toContain("\n");
    const t = await h.thread();
    expect(t.recent?.said).toBe(h.chat.lastSaid);
    expect(t.recent?.saidCut).toBe(true);
    expect(t.recent?.saidFull).toBe(LONG);
    expect(t.recent?.saidFullCut).toBeUndefined();
  });

  test("a short reply is whole: its own lines come back too, and nothing is marked cut", async () => {
    const h = harness();
    const short = "確かめました。\n- 一つ目は直っています\n- 二つ目はまだです";
    h.botSays(user("どう？"), bot(short));
    const t = await h.thread();
    expect(t.recent?.saidCut).toBeUndefined();
    expect(t.recent?.saidFull).toBe(short);
  });

  test("the journal is asked once per reply; an unreadable one keeps the length's guess and is asked again later", async () => {
    const h = harness();
    h.botSays(user("相談"), bot(LONG));
    await h.thread();
    const reads = h.reads.length;
    await h.thread();
    await h.thread();
    expect(h.reads.length).toBe(reads);

    // The journal has nothing to say (the old `saidWasCut` case): Orca's 200 characters alone mark the cut.
    const g = harness();
    g.journal.readable = false;
    g.botSays(user("相談"), bot(LONG));
    let t = await g.thread();
    expect(t.recent?.saidCut).toBe(true);
    expect(t.recent?.saidFull).toBeUndefined();
    const failed = g.reads.length;
    await g.thread();
    expect(g.reads.length).toBe(failed);
    // A reply the journal does not hold (scrolled off its page) is the same: the guess stands.
    g.journal.readable = true;
    g.journal.entries = [];
    g.botSays(user("別件"), bot("別件の答え。"));
    g.chat.lastSaid = orcaPreview(LONG);
    t = await g.thread();
    expect(t.recent?.saidCut).toBe(true);
    expect(t.recent?.saidFull).toBeUndefined();
  });

  test("an Orca that cuts longer still gets its cut marked; a preview just under the shortest cut is whole", async () => {
    const h = harness();
    h.journal.readable = false;
    h.chat.lastSaid = "あ".repeat(280);
    expect((await h.thread()).recent?.saidCut).toBe(true);
    h.chat.lastSaid = "い".repeat(ORCA_PREVIEW_MIN_CUT - 2);
    h.chat.lastActivityAt += 1;
    expect((await h.thread()).recent?.saidCut).toBeUndefined();
  });

  test("local file paths never reach the whole reply, but their words stay; a very long one stops at the view's limit", async () => {
    const h = harness();
    h.botSays(user("画像は？"), bot("作りました。\n\n![画面](/Users/someone/private/shot.png)\n\n確認してください。"));
    let t = await h.thread();
    expect(t.recent?.saidFull).toBe("作りました。\n\n画面\n\n確認してください。");
    // A link to a local file keeps its words, as its reply bubble shows them (audit P2-1).
    h.botSays(user("どこ？"), bot("詳細は [agent.ts:12](/Users/x/agent.ts:12) を見てください。@\"/Users/x/notes/plan.md\" も。"));
    t = await h.thread();
    expect(t.recent?.saidFull).toBe("詳細は agent.ts:12 を見てください。plan.md も。");
    expect(JSON.stringify(t)).not.toContain("/Users/");

    const huge = "長い段落です。".repeat(4000);
    h.botSays(user("全部"), bot(huge));
    t = await h.thread();
    expect(t.recent?.saidFull?.length).toBeLessThanOrEqual(RECENT_SAID_FULL_MAX);
    expect(t.recent?.saidFullCut).toBe(true);
  });

  test("a reply cut before the path scan is always marked cut, and the link the cut splits leaves no path (audit R2-2)", async () => {
    const h = harness();
    // Long local links: their paths shrink the reply far under the view's limit once taken out, and
    // the early cut lands inside one of them.
    const link = (n: number) => `[資料${n}](/Users/someone/private/${"d/".repeat(140)}f${n}.md)`;
    const reply = Array.from({ length: 64 }, (_, i) => link(i)).join(" ");
    expect(reply.length).toBeGreaterThan(RECENT_SAID_FULL_MAX + 2048);
    h.botSays(user("資料は？"), bot(reply));
    const t = await h.thread();
    expect(t.recent?.saidFull?.length).toBeLessThan(RECENT_SAID_FULL_MAX);
    expect(t.recent?.saidFull?.startsWith("資料0 資料1 ")).toBe(true);
    expect(t.recent?.saidFullCut).toBe(true);
    expect(JSON.stringify(t)).not.toContain("/Users/");
    expect(t.recent?.saidFull).not.toContain("](");
  });

  test("a link a cut splits leaves no path even when the path holds brackets (re-audit R3-4)", () => {
    expect(dropCutLinkTail("見てください [資料](/Users/x (1)/secr")).toBe("見てください 資料");
    expect(dropCutLinkTail("見てください ![図](/Users/x (1)/a (2)/b")).toBe("見てください 図");
    // A link closed after a bracketed folder is whole: left as it is.
    expect(dropCutLinkTail("[資料](/Users/x (1)/a.md) です")).toBe("[資料](/Users/x (1)/a.md) です");
    expect(dropCutLinkTail("途中 @\"/Users/x/se")).toBe("途中");
    expect(dropCutLinkTail("ふつうの文 (括弧つき")).toBe("ふつうの文 (括弧つき");
  });

  test("the preview alone keeps a local link's words too, and a reply that is only a link still shows (audit R2-4)", async () => {
    const h = harness();
    h.journal.readable = false;
    h.botSays(user("どこ？"), bot("詳細は [agent.ts:12](/Users/x/agent.ts:12) を見てください。"));
    let t = await h.thread();
    expect(t.recent?.said).toBe("詳細は agent.ts:12 を見てください。");
    h.botSays(user("報告は？"), bot("[報告書](/Users/a/report.md)"));
    t = await h.thread();
    expect(t.recent?.said).toBe("報告書");
    // Orca's cut inside a local link: the label stays, the half path does not.
    const lead = "報告の続きです。".repeat(23);
    h.botSays(user("続きは？"), bot(lead + "[報告書](/Users/a/" + "very/".repeat(20) + "report.md) をどうぞ。"));
    expect(h.chat.lastSaid.length).toBe(ORCA_PREVIEW_CHARS);
    t = await h.thread();
    expect(t.recent?.saidCut).toBe(true);
    expect(t.recent?.said).toBe(lead + "報告書");
    expect(JSON.stringify(t)).not.toContain("/Users/");
    h.journal.readable = true;
    h.botSays(user("報告は？"), bot("[報告書](/Users/a/report2.md)"));
    t = await h.thread();
    expect(t.recent?.said).toBe("報告書");
    expect(t.recent?.saidFull).toBe("報告書");
  });
});

describe("the journal lookup behind the preview (OrcaChats.saidReply)", () => {
  /** OrcaChats on a fake `orca agent read`, with a clock the test moves. */
  function lookup(page: () => { state?: string; entries: RawAgentReadEntry[] } | null, delayMs = 0) {
    let clock = 1_000_000;
    const reads: string[] = [];
    const adapter = { onBotsInvalidated() {} } as unknown as OrcaAdapter;
    const chats = new OrcaChats(adapter, async (args) => {
      reads.push(args.join(" "));
      if (delayMs) await Bun.sleep(delayMs);
      const result = page();
      return result
        ? { code: 0, stdout: JSON.stringify({ ok: true, result: { orcaSessionId: args[2], kind: "chat", ...result } }), stderr: "" }
        : { code: 1, stdout: "", stderr: "unavailable" };
    }, null, { now: () => clock });
    return { chats, reads, tick: (ms: number) => { clock += ms; } };
  }

  test("a short preview must be the whole reply: an older reply that only starts the same way is not it", async () => {
    const entries = [user("前の話"), bot("了解しました。以前の話です。")];
    const l = lookup(() => ({ state: "done", entries }));
    expect(await l.chats.saidReply("c1", "了解", 1)).toBeNull();
    entries.push(user("これで"), bot("了解"));
    l.tick(30_000);
    expect(await l.chats.saidReply("c1", "了解", 1)).toEqual({ cut: false, full: "了解", fullCut: false });
    // Orca's 200-character cut still matches by its start.
    const long = "あ".repeat(250);
    const m = lookup(() => ({ state: "done", entries: [bot(long)] }));
    expect((await m.chats.saidReply("c1", long.slice(0, 200), 1, { mayBeCut: true }))?.cut).toBe(true);
  });

  test("the newest of two replies that start the same way is taken", async () => {
    const same = "い".repeat(200);
    const l = lookup(() => ({ state: "done", entries: [bot(same + "古い続き"), user("もう一度"), bot(same + "新しい続き"), bot("NO_REPLY")] }));
    expect((await l.chats.saidReply("c1", same, 1, { mayBeCut: true }))?.full).toBe(same + "新しい続き");
  });

  test("a journal that catches up later, or a turn still being written, is read again after 30 s", async () => {
    const page = { state: "working", entries: [user("相談")] as RawAgentReadEntry[] };
    const l = lookup(() => page);
    expect(await l.chats.saidReply("c1", "返事の途中", 1)).toBeNull();
    page.entries.push(bot("返事の途中"));
    expect(await l.chats.saidReply("c1", "返事の途中", 1)).toBeNull();
    expect(l.reads).toHaveLength(1);
    l.tick(30_000);
    // Found, but the turn is still being written: kept, and read again later.
    expect((await l.chats.saidReply("c1", "返事の途中", 1))?.full).toBe("返事の途中");
    expect(l.reads).toHaveLength(2);
    page.entries[1] = bot("返事の途中ではなく、書き終えた返事です。");
    page.state = "done";
    l.tick(30_000);
    expect((await l.chats.saidReply("c1", "返事の途中", 1, { mayBeCut: true }))?.full).toBe("返事の途中ではなく、書き終えた返事です。");
    // Settled: no more reads for this reply.
    const reads = l.reads.length;
    l.tick(60_000);
    await l.chats.saidReply("c1", "返事の途中", 1, { mayBeCut: true });
    expect(l.reads).toHaveLength(reads);
  });

  test("an unreadable journal is asked again after 30 s, not before", async () => {
    let readable = false;
    const l = lookup(() => (readable ? { state: "done", entries: [bot("あとで読めた返事")] } : null));
    expect(await l.chats.saidReply("c1", "あとで読めた返事", 1)).toBeNull();
    readable = true;
    l.tick(29_000);
    expect(await l.chats.saidReply("c1", "あとで読めた返事", 1)).toBeNull();
    expect(l.reads).toHaveLength(1);
    l.tick(1_000);
    expect((await l.chats.saidReply("c1", "あとで読めた返事", 1))?.full).toBe("あとで読めた返事");
    expect(l.reads).toHaveLength(2);
  });

  test("requests at the same time share one read; a page the request already read is used as is", async () => {
    const l = lookup(() => ({ state: "done", entries: [bot("同時の返事")] }), 30);
    const all = await Promise.all([1, 2, 3].map(() => l.chats.saidReply("c1", "同時の返事", 1)));
    expect(all.map((r) => r?.full)).toEqual(["同時の返事", "同時の返事", "同時の返事"]);
    expect(l.reads).toHaveLength(1);
    const m = lookup(() => ({ state: "done", entries: [] }));
    expect((await m.chats.saidReply("c1", "渡された返事", 1, { read: { state: "done", entries: [bot("渡された返事")] } }))?.full).toBe("渡された返事");
    expect(m.reads).toHaveLength(0);
  });

  test("a failed read again keeps the whole reply already found (audit R2-3)", async () => {
    let readable = true;
    const page = { state: "working", entries: [bot("書いている途中の返事です。")] as RawAgentReadEntry[] };
    const l = lookup(() => (readable ? page : null));
    expect((await l.chats.saidReply("c1", "書いている途中の返事です。", 1))?.full).toBe("書いている途中の返事です。");
    readable = false;
    l.tick(30_000);
    expect((await l.chats.saidReply("c1", "書いている途中の返事です。", 1))?.full).toBe("書いている途中の返事です。");
    expect(l.reads).toHaveLength(2);
    // Known without a read, for a request that cannot wait for one.
    expect(l.chats.saidKnown("c1", "書いている途中の返事です。", 1)?.full).toBe("書いている途中の返事です。");
    expect(l.chats.saidKnown("c1", "別の返事", 1)).toBeNull();
    expect(l.chats.saidKnown("c1", "書いている途中の返事です。", 2)).toBeNull();
    // Read again later, and the newer text replaces it.
    readable = true;
    page.entries[0] = bot("書いている途中の返事です。書き終えました。");
    page.state = "done";
    l.tick(30_000);
    expect((await l.chats.saidReply("c1", "書いている途中の返事です。", 1, { mayBeCut: true }))?.full).toBe("書いている途中の返事です。書き終えました。");
  });

  test("a page the request could not read is not read again (audit R2-1)", async () => {
    const l = lookup(() => ({ state: "done", entries: [bot("返事")] }));
    expect(await l.chats.saidReply("c1", "返事", 1, { read: null })).toBeNull();
    expect(await l.chats.resumeState("c1", null)).toBeNull();
    expect(l.reads).toHaveLength(0);
    // A read still going is waited for, not started again.
    const pending = Bun.sleep(20).then(() => ({ state: "done", entries: [bot("返事")] }));
    expect((await l.chats.saidReply("c2", "返事", 1, { read: pending }))?.full).toBe("返事");
    expect(l.reads).toHaveLength(0);
  });

  test("a page the request did read is looked in at once, even inside the wait after a failed read (re-audit R3-3)", async () => {
    let readable = false;
    const l = lookup(() => (readable ? { state: "done", entries: [bot("読めた返事")] } : null));
    expect(await l.chats.saidReply("c1", "読めた返事", 1)).toBeNull();
    expect(l.reads).toHaveLength(1);
    // Sync read the journal for the next request: no 30 s wait, and no read of its own.
    const page = { state: "done", entries: [bot("読めた返事")] };
    expect((await l.chats.saidReply("c1", "読めた返事", 1, { read: page }))?.full).toBe("読めた返事");
    expect(l.reads).toHaveLength(1);
    // Without a page the wait still holds.
    readable = true;
    const m = lookup(() => (readable ? { state: "done", entries: [bot("待つ返事")] } : null));
    readable = false;
    expect(await m.chats.saidReply("c1", "待つ返事", 1)).toBeNull();
    readable = true;
    expect(await m.chats.saidReply("c1", "待つ返事", 1)).toBeNull();
    expect(m.reads).toHaveLength(1);
  });

  test("a huge reply of brackets is cut before the path scan, so it stays quick", async () => {
    const l = lookup(() => ({ state: "done", entries: [bot("[".repeat(200_000))] }));
    const started = performance.now();
    const found = await l.chats.saidReply("c1", "[".repeat(200), 1, { mayBeCut: true });
    expect(performance.now() - started).toBeLessThan(1500);
    expect(found?.full.length).toBe(RECENT_SAID_FULL_MAX);
    expect(found?.fullCut).toBe(true);
  });
});

describe("a slow journal never holds the chat up", () => {
  test("past the wait the preview comes alone; the lookup goes on and the next poll has the whole reply", async () => {
    let slow = 0;
    const h = harness(() => slow);
    h.botSays(user("相談"), bot(LONG));
    slow = RECENT_LOOKUP_WAIT_MS + 1500;
    const started = performance.now();
    let t = await h.thread();
    expect(performance.now() - started).toBeLessThan(RECENT_LOOKUP_WAIT_MS + 1000);
    expect(t.recent?.said).toBe(h.chat.lastSaid);
    expect(t.recent?.saidCut).toBe(true);
    expect(t.recent?.saidFull).toBeUndefined();
    await Bun.sleep(2000);
    slow = 0;
    t = await h.thread();
    expect(t.recent?.saidFull).toBe(LONG);
  }, 15_000);

  test("Orca's automatic resume: an unreadable journal is read once per request, not three times (audit R2-1)", async () => {
    const h = harness();
    h.journal.readable = false;
    h.chat.lastAsked = ORCA_RESUME_PROMPT;
    h.botSays(user("相談"), user(ORCA_RESUME_PROMPT), bot(LONG));
    const t = await h.thread();
    expect(h.reads).toEqual(["chat-home"]);
    expect(t.recent?.auto).toBe("resume");
    expect(t.recent?.said).toBe(h.chat.lastSaid);
  });

  test("Orca's automatic resume: a slow journal holds the request no longer than the wait, in all (audit R2-1)", async () => {
    let slow = 0;
    const h = harness(() => slow);
    h.chat.lastAsked = ORCA_RESUME_PROMPT;
    h.botSays(user("相談"), user(ORCA_RESUME_PROMPT), bot(LONG));
    slow = 4000;
    const started = performance.now();
    let t = await h.thread();
    expect(performance.now() - started).toBeLessThan(RECENT_LOOKUP_WAIT_MS + 1000);
    expect(h.reads).toEqual(["chat-home"]);
    expect(t.recent?.auto).toBe("resume");
    expect(t.recent?.saidFull).toBeUndefined();
    // The one read, still going, serves the whole reply to the next poll.
    await Bun.sleep(2000);
    slow = 0;
    t = await h.thread();
    expect(t.recent?.saidFull).toBe(LONG);
    expect(t.recent?.asked).toBe("相談");
  }, 15_000);
});

describe("the dialog draws the recent reply", () => {
  let dom: InstalledDom;
  let view: typeof import("../../src/client/recent-reply");
  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    view = await import("../../src/client/recent-reply");
  });
  afterAll(() => dom.restore());
  const draw = (recent: Parameters<typeof view.recentReplyView>[0], opts?: Parameters<typeof view.recentReplyView>[1]) => {
    const root = document.createElement("div");
    root.append(...view.recentReplyView(recent, opts));
    return root as unknown as MiniElement;
  };
  const items = (el: MiniElement) => Array.from(el.querySelectorAll("li"), (li) => li.textContent);
  const noRawMarks = (el: MiniElement) => {
    const shown = el.textContent ?? "";
    expect(shown).not.toContain("**");
    expect(shown).not.toMatch(/(^|\s)[-#](\s|$)/);
  };

  test("the whole reply: the bubbles' Markdown, folded under 続きを読む until opened", () => {
    let opened: boolean | undefined;
    const root = draw({ said: orcaPreview(LONG), saidCut: true, saidFull: LONG }, { onToggle: (open) => { opened = open; } });
    const said = root.querySelector(".thread-answer")!;
    expect(said.classList.contains("is-md")).toBe(true);
    expect(items(root)).toEqual([
      "宛名を何にするか", "単価を書くか、口頭で伝えるか", "去年の数字を並べるか",
      "詳しい版の締め切り：来週の木曜で間に合うかを先に聞いています。", "表の書き方：前回と同じ並びにそろえます。",
    ]);
    expect(Array.from(root.querySelectorAll("strong"), (s) => s.textContent)).toEqual(["詳しい版の締め切り", "表の書き方"]);
    expect(root.querySelector("h2")?.textContent).toBe("次にすること");
    expect(root.textContent).toContain("届いたらこのチャットでお知らせします。");
    noRawMarks(root);

    const more = root.querySelector(".thread-more")!;
    expect(more.tagName).toBe("BUTTON");
    expect(more.textContent).toBe("続きを読む");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(more.getAttribute("aria-controls")).toBe(said.id);
    expect(said.classList.contains("is-folded")).toBe(true);
    more.click();
    expect(opened).toBe(true);
    expect(more.textContent).toBe("閉じる");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(said.classList.contains("is-folded")).toBe(false);
    // A redraw keeps what the reader opened.
    const again = draw({ said: orcaPreview(LONG), saidCut: true, saidFull: LONG }, { open: true });
    expect(again.querySelector(".thread-answer")!.classList.contains("is-folded")).toBe(false);
  });

  test("a short whole reply has no button; a reply past the view's limit shows its cut", () => {
    const root = draw({ said: "確かめました。 - 一つ目", saidFull: "確かめました。\n- 一つ目" });
    expect(root.querySelector(".thread-more")).toBeNull();
    expect(items(root)).toEqual(["一つ目"]);
    const cut = draw({ said: "x", saidFull: "長い段落です。", saidFullCut: true });
    expect(cut.querySelector(".thread-answer")!.textContent).toBe("長い段落です。…");
    expect(cut.querySelector("[data-testid=chat-recent-cut-note]")?.textContent).toBe(CUT_NOTE);
    expect(root.querySelector("[data-testid=chat-recent-cut-note]")).toBeNull();
  });

  test("no journal: the flattened, cut preview gets its list back, no raw marks, and the …", () => {
    const root = draw({ said: orcaPreview(LONG), saidCut: true });
    expect(root.querySelector(".thread-more")).toBeNull();
    expect(items(root)).toEqual(["宛名を何にするか", "単価を書くか、口頭で伝えるか", "去年の数字を並べるか", "詳しい版\u2026"]);
    expect(root.querySelector("li strong")?.textContent).toBe("詳しい版\u2026");
    const said = root.querySelector(".thread-answer")!;
    expect(said.textContent!.endsWith("…")).toBe(true);
    noRawMarks(said);
    // The cut is said in words, with where the rest can be read (the eye alone could take "詳しい版…"
    // for the bot's own words).
    const note = root.querySelector("[data-testid=chat-recent-cut-note]")!;
    expect(note.textContent).toBe(CUT_NOTE);
    expect(root.children.at(-1)).toBe(note);
    // A Japanese sentence end that Orca joined to the next line is a line break again, not a space.
    expect(root.querySelector("p")!.textContent).toBe(
      "見積もりのたたき台づくりを Studio に頼みました。中身は先週の打ち合わせでいただいた依頼書のとおりに作ってもらいます。\nただ、作り始める前に、依頼書の「確かめること」にある 3 点が Studio から届きます。",
    );
  });

  test("no journal, but the preview is whole: no cut note", () => {
    const root = draw({ said: "確かめました。 - 一つ目は直っています - 二つ目はまだです" });
    expect(root.querySelector("[data-testid=chat-recent-cut-note]")).toBeNull();
  });

  test("a lone \" - \" between Japanese words stays words; two of them make a list", () => {
    expect(items(draw({ said: "東京 - 大阪 間の移動です" }))).toEqual([]);
    expect(draw({ said: "東京 - 大阪 間の移動です" }).textContent).toBe("東京 - 大阪 間の移動です");
    expect(items(draw({ said: "次の 2 つです - 宛名 - 単価" }))).toEqual(["宛名", "単価"]);
    // After a sentence end one item is enough, as before.
    expect(items(draw({ said: "確かめました。 - 一つ目" }))).toEqual(["一つ目"]);
  });

  test("no journal and no cut known: the list still reads as a list", () => {
    const root = draw({ said: "確かめました。 - **一つ目**：直っています - **二つ目**：まだです" });
    expect(items(root)).toEqual(["一つ目：直っています", "二つ目：まだです"]);
    noRawMarks(root);
  });

  test("never an active tag, an event attribute or an unsafe link", () => {
    const evil = "<img src=x onerror=alert(1)>\n- **<svg onload=alert(1)>**\n- [x](javascript:alert(1)) [y](file:///tmp/a)";
    for (const recent of [{ said: evil.replace(/\n/g, " "), saidFull: evil }, { said: evil.replace(/\n/g, " "), saidCut: true as const }]) {
      const root = draw(recent);
      expect(root.querySelectorAll("img, script, iframe")).toHaveLength(0);
      // The only drawing is the cut note's own icon, never one from the reply.
      expect(root.querySelectorAll("svg").every((svg) => svg.getAttribute("class")?.includes("line-icon"))).toBe(true);
      expect(root.querySelector(".thread-answer")!.querySelectorAll("svg")).toHaveLength(0);
      expect(root.querySelectorAll("a")).toHaveLength(0);
      const check = (node: MiniElement) => {
        for (const attr of node.attrs.keys()) expect(attr).not.toMatch(/^(on|href|src|style)/i);
        node.children.forEach(check);
      };
      check(root);
    }
  });
});
