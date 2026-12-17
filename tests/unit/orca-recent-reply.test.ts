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
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import { ORCA_PREVIEW_CHARS, ORCA_PREVIEW_MIN_CUT, RECENT_SAID_FULL_MAX, type AgentThread } from "../../src/shared/agent-chat";
import { installMiniDom, type InstalledDom, type MiniElement } from "./helpers/mini-dom";

const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
const bot = (text: string): RawAgentReadEntry => ({ kind: "message", role: "assistant", text });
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

function harness() {
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const chat = { id: "chat-home", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" };
  const journal = { readable: true, entries: [] as RawAgentReadEntry[] };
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
          if (!journal.readable) return { code: 1, stdout: "", stderr: "unavailable" };
          return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: journal.entries });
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

  test("local file paths never reach the whole reply; a very long one stops at the view's limit", async () => {
    const h = harness();
    h.botSays(user("画像は？"), bot("作りました。\n\n![画面](/Users/someone/private/shot.png)\n\n確認してください。"));
    let t = await h.thread();
    expect(t.recent?.saidFull).toBeDefined();
    expect(t.recent?.saidFull).not.toContain("/Users/");
    expect(t.recent?.saidFull).toContain("確認してください。");

    const huge = "長い段落です。".repeat(4000);
    h.botSays(user("全部"), bot(huge));
    t = await h.thread();
    expect(t.recent?.saidFull?.length).toBeLessThanOrEqual(RECENT_SAID_FULL_MAX);
    expect(t.recent?.saidFullCut).toBe(true);
  });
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
    expect(cut.textContent).toBe("長い段落です。…");
  });

  test("no journal: the flattened, cut preview gets its list back, no raw marks, and the …", () => {
    const root = draw({ said: orcaPreview(LONG), saidCut: true });
    expect(root.querySelector(".thread-more")).toBeNull();
    expect(items(root)).toEqual(["宛名を何にするか", "単価を書くか、口頭で伝えるか", "去年の数字を並べるか", "詳しい版\u2026"]);
    expect(root.querySelector("li strong")?.textContent).toBe("詳しい版\u2026");
    expect(root.textContent!.endsWith("…")).toBe(true);
    noRawMarks(root);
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
      expect(root.querySelectorAll("img, svg, script, iframe")).toHaveLength(0);
      expect(root.querySelectorAll("a")).toHaveLength(0);
      const check = (node: MiniElement) => {
        for (const attr of node.attrs.keys()) expect(attr).not.toMatch(/^(on|href|src|style)/i);
        node.children.forEach(check);
      };
      check(root);
    }
  });
});
