// Item #406 (fifth round), at 390px with an in-memory runner (no real orca CLI):
// A. Orca mail cuts into the owner's turn and the bot sends its whole answer again (as when a Stop
//    hook sends a reply back): both replies are normal Markdown bubbles, in full, and the preview
//    under the feed does not repeat the second one as raw text.
// B. Orca's automatic resume lands inside the owner's turn: the reply after it is the owner's
//    answer, and the resume shows only as the muted line.
// C. A desktop reply longer than Orca's 200-character preview: the journal holds it whole, so the
//    recent view draws it whole in Markdown and never leaves "**" open.
// Also: a table's short columns ("1", "5", a count) take only their content's width.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { CHAT_TEXT_MAX, ORCA_PREVIEW_CHARS, ORCA_RESUME_PROMPT } from "../../src/shared/agent-chat";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const shots = resolve(process.env.SWIPEDECK_MD_POLISH_SHOTS_DIR || join(import.meta.dir, "../../.jade/md-polish-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "chat-followup-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

const ASK = "実装依頼書の内容どう思った？";
const MAIL = "──── From: ORCA_SESSION_ID:4AD561F9 (orca_session_id:4ad561f9) (status) ────\nSubject: 進捗の連絡";
const FIRST = "Now let me send the coordination notes to the #421 chat.";
const ANSWER = [
  "[抜けのある質問を送る前に Bot へ突き返す機能](item:420)は、了承として受け取りました。",
  "",
  "## 実装依頼書の感想",
  "**全体として、よくできた依頼書です。** 3 人分の要望の重なりをまとめています。",
  "",
  // Long enough that the first reply alone fills the entire text limit (audit P1-1).
  "補足です。表の行ごとに、気づいた点と直し方を順に書いていきます。".repeat(Math.ceil(CHAT_TEXT_MAX / 30)) + "この段落の終わりは保存の上限を越えます。",
].join("\n");
assert(FIRST.length + 2 + ANSWER.length > CHAT_TEXT_MAX);
const AGAIN = [
  "途中で英語の一言が混ざってしまいました。すみません。その一言の内容は「フェーズ 0 の最中の統合実装チャットに、調整点を送ります」で、送信は済んでいます。改めて、回答をまとめてお送りします。",
  "",
  "[抜けのある質問を送る前に Bot へ突き返す機能](item:420)は、了承として受け取りました。公開版への取り込みと、選択肢ごとの比較表への作り直しを始めています。",
  "",
  "## 実装依頼書の感想",
  "**全体として、よくできた依頼書です。** 3 人分の要望の重なりをまとめ、食い違いをはっきり書いて、それぞれに扱いの案を付けています。",
  "",
  "| | 気づいた点 | どうするか | 件数 |",
  "|---|---|---|--:|",
  "| 1 | オーナー向けプッシュ通知（W2）が二重に作られる | 通知の 3 環境対応で同じ仕組みを作っているので、新しく作らず使い回します | 2 |",
  "| 5 | 同じ心臓部を 5 つの作業が同時にさわる | 回答を確定する処理（settle）を、通知・突き返し・U1・U2・U4 がそれぞれ変えます。同時には進めず、順番に入れます | 5 |",
  "",
  "依頼書の「確認が必要な点」は、まとめができたら、判断カードでまとめて届きます。",
].join("\n");
const FIX = "表を直して";
const FIXED = "表の 5 行目まで直しました。**見出しの太字**も揃えています。";
const DESKTOP = "デスクトップから別件";
// Orca's 200th character falls inside a bold span, as in the owner's screenshot.
const LONG = "別件の調査結果です。".repeat(17) + "\n\n## まとめ\n**全体として、急ぎの対応は要りませんが、来週までに関係者へ共有しておきます。** 来週の定例で扱います。";
assert(LONG.indexOf("**全体として") < ORCA_PREVIEW_CHARS && LONG.indexOf("。**") > ORCA_PREVIEW_CHARS);

const agent = "Assistant";
const journal = { state: "done" as string | undefined, entries: [] as RawAgentReadEntry[] };
const chat = { id: "followup", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" };
// One card, so the bot chip opens the chat as on the owner's phone.
const item = {
  number: 406, status: "needs-you", title: "チャット欄の返事", owner: { name: agent }, chat,
  question: { eventId: "review", text: "2 通目の返事の表示を確かめます。" },
};
const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
const bot = (text: string): RawAgentReadEntry => ({ kind: "message", role: "assistant", text });
/** The bot adds entries; Orca's preview keeps the first 200 characters of its last reply. */
function botSays(entries: RawAgentReadEntry[], state: string | undefined, asked?: string) {
  journal.entries.push(...entries);
  journal.state = state;
  if (asked !== undefined) chat.lastAsked = asked;
  const last = [...journal.entries].reverse().find(e => e.role === "assistant");
  if (last) chat.lastSaid = last.text!.slice(0, ORCA_PREVIEW_CHARS);
  chat.lastActivityAt = Date.now();
}

const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "orca", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"), publicUrl: null, inboxStorePath: null, lexiconPath: null,
  historyStorePath: null, chatAttachmentsDir: join(tmp, "uploads"), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }), chatCacheTtlMs: 0,
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: [{ id: "assistant", name: agent, paused: false, chats: { count: 1 } }] });
      case "bot chats": return ok({ bot: agent, chats: [{ ...chat }] });
      case "bot item": return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      case "agent read":
        return ok({ orcaSessionId: chat.id, kind: "chat", ...(journal.state ? { state: journal.state } : {}), entries: journal.entries });
      case "agent send": {
        const text = args.find(a => a.startsWith("--text="))!.slice(7);
        journal.entries.push(user(text));
        journal.state = "working";
        chat.lastAsked = text;
        chat.lastActivityAt = Date.now();
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

async function openChat(page: Page) {
  if (await page.locator("#agentDialog").isVisible()) {
    await page.locator("#agentDialog .thread-close").click();
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
  }
  await page.locator("body[data-ready] #card .bot-chip").click();
  await page.locator("#agentDraft:enabled").waitFor();
}

async function send(page: Page, text: string) {
  await page.fill("#agentDraft", text);
  await page.locator("#agentSend").click();
  await page.locator("#agentFeed .thread-line[data-role=owner]", { hasText: text }).waitFor();
}

async function waitAgentBubbles(page: Page, count: number) {
  await page.waitForFunction(n => document.querySelectorAll("#agentFeed .thread-line[data-role=agent] .is-md").length >= n, count);
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** The feed as the owner sees it: each bubble's role and text, the preview, and table widths. */
async function feed(page: Page) {
  return page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll<HTMLElement>("#agentFeed .thread-line"));
    const recent = document.querySelector<HTMLElement>("#agentFeed .thread-recent");
    const answer = recent?.querySelector<HTMLElement>(".thread-answer") ?? null;
    const table = document.querySelector<HTMLElement>("#agentFeed .thread-line[data-role=agent] table");
    const em = table ? parseFloat(getComputedStyle(table).fontSize) : 0;
    const columns = table ? Array.from((table as HTMLTableElement).rows[0]!.cells).map((th, i) => {
      const cells = Array.from(table.querySelectorAll<HTMLElement>(`tr > :nth-child(${i + 1})`));
      return {
        em: +(th.getBoundingClientRect().width / em).toFixed(2),
        short: cells.every(c => c.classList.contains("md-col-short")),
        oneLine: cells.every(c => getComputedStyle(c).whiteSpace === "nowrap"),
      };
    }) : [];
    return {
      bubbles: lines.map(l => [l.dataset.role ?? "", l.querySelector<HTMLElement>(".is-md, .thread-copy")?.innerText.trim() ?? ""]),
      markdown: lines.filter(l => l.dataset.role === "agent").map(l => !!l.querySelector(".is-md h2, .is-md strong, .is-md table")),
      recent: recent ? {
        text: recent.innerText,
        answer: answer?.textContent ?? null,
        strong: Array.from(answer?.querySelectorAll("strong") ?? []).map(s => s.textContent),
        auto: recent.querySelector("[data-testid=chat-auto-resume]")?.textContent ?? null,
      } : null,
      feedText: document.getElementById("agentFeed")!.innerText,
      columns,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
}

const themes = [
  { id: "standard", mode: "dark" }, { id: "standard", mode: "light" }, { id: "onair", mode: "" }, { id: "terminal", mode: "" },
];
const errors: string[] = [];
let browser: Browser | undefined;
try {
  mkdirSync(shots, { recursive: true });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 852 }, deviceScaleFactor: 2, locale: "ja-JP",
    isMobile: true, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce",
  });
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => { errors.push("dialog: " + dialog.message()); void dialog.dismiss(); });

  // The story, once, in standard dark.
  await page.goto(server.url.origin + "/?theme=standard&mode=dark&scheme=cobalt");
  await openChat(page);
  // A. The main reply, Orca mail joining the running turn, then the whole answer sent again.
  await send(page, ASK);
  botSays([bot(FIRST), bot(ANSWER), user(MAIL)], "working");
  await openChat(page);
  await waitAgentBubbles(page, 1);
  botSays([bot(AGAIN)], "done");
  assert.equal(chat.lastSaid.length, ORCA_PREVIEW_CHARS);
  await openChat(page);
  await waitAgentBubbles(page, 2);
  let view = await feed(page);
  assert.deepEqual(view.bubbles.map(b => b[0]), ["owner", "agent", "agent"], JSON.stringify(view.bubbles));
  assert.equal(view.recent?.answer ?? null, null, "the second reply is a bubble, not a raw preview: " + JSON.stringify(view.recent));
  // B. Orca's automatic resume inside the next turn.
  await send(page, FIX);
  botSays([], undefined);
  botSays([user(ORCA_RESUME_PROMPT)], "working", ORCA_RESUME_PROMPT);
  await openChat(page);
  await page.locator("#agentFeed [data-testid=chat-auto-resume]").waitFor();
  view = await feed(page);
  assert(!view.feedText.includes("Continue where you left off"), view.feedText);
  botSays([bot(FIXED)], "done", ORCA_RESUME_PROMPT);
  await openChat(page);
  await waitAgentBubbles(page, 3);
  view = await feed(page);
  assert.equal(view.recent?.auto, "利用上限が戻ったので自動で再開しました", JSON.stringify(view.recent));
  await page.evaluate(() => {
    const line = document.querySelector("#agentFeed [data-testid=chat-auto-resume]")!.closest(".thread-recent")!;
    const feedEl = document.getElementById("agentFeed")!;
    feedEl.scrollTop += line.getBoundingClientRect().top - feedEl.getBoundingClientRect().top - 12;
  });
  writeFileSync(join(shots, "mdf-after-standard-dark-2-auto-resume.png"), await page.screenshot({ animations: "disabled" }));
  // C. A desktop turn's long reply: Orca's preview is cut at 200 characters, but the journal holds
  // the whole reply, so it is drawn whole, in Markdown.
  botSays([user(DESKTOP), bot(LONG)], "done", DESKTOP);

  for (const { id, mode } of themes) {
    const label = [id, mode].filter(Boolean).join(" ");
    await page.goto(server.url.origin + "/?theme=" + id + (mode ? "&mode=" + mode + "&scheme=cobalt" : ""));
    await openChat(page);
    await waitAgentBubbles(page, 3);
    await page.locator("#agentFeed .thread-recent .thread-answer").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const v = await feed(page);
    const detail = label + " " + JSON.stringify(v);
    // Every real reply is a Markdown bubble, in full and in order; mail and the resume text never show.
    assert.deepEqual(v.bubbles.map(b => b[0]), ["owner", "agent", "agent", "owner", "agent"], detail);
    const texts = v.bubbles.map(b => b[1] ?? "");
    assert(texts[1]!.startsWith(FIRST) && texts[1]!.includes("全体として、よくできた依頼書です。"), detail);
    // The first reply is truncated at the text limit; the reply after the mail is still a bubble.
    assert(texts[1]!.includes("補足です。") && !texts[1]!.includes("保存の上限を越えます"), detail);
    assert(texts[2]!.startsWith("途中で英語の一言が混ざってしまいました。") && texts[2]!.endsWith("判断カードでまとめて届きます。"), detail);
    assert(texts[4]!.startsWith("表の 5 行目まで直しました。"), detail);
    assert.deepEqual(v.markdown, [true, true, true], detail);
    for (const text of ["Subject: 進捗の連絡", "──── From", "Continue where you left off", "NO_REPLY"]) assert(!v.feedText.includes(text), text + " " + detail);
    // No stray Markdown in any bubble or in the preview.
    assert(!/\*\*|^#+ /m.test(v.bubbles.map(b => b[1]).join("\n")), detail);
    // The preview: the desktop reply whole (from the journal), its heading and bold drawn (no "**").
    assert(v.recent?.answer?.startsWith("別件の調査結果です。") && v.recent.answer.endsWith("来週の定例で扱います。"), detail);
    assert(!v.recent!.answer!.includes("*") && !v.recent!.answer!.includes("##"), detail);
    assert.deepEqual(v.recent!.strong, ["全体として、急ぎの対応は要りませんが、来週までに関係者へ共有しておきます。"], detail);
    // Short columns ("1"/"5" and the count) fit their content on one line; the long ones keep 7em.
    const [num, point, todo, count] = v.columns;
    assert(num && point && todo && count, detail);
    assert(num.short && num.oneLine && num.em < 2.6, detail);
    assert(count.short && count.oneLine && count.em < 3.6, detail);
    assert(!point.short && !todo.short && point.em >= 6.9 && todo.em >= 6.9, detail);
    assert.equal(v.overflow, 0, detail);
    console.log(label, JSON.stringify({ columns: v.columns.map(c => c.em), preview: v.recent?.answer?.slice(-24) }));

    const file = id === "standard" ? `mdf-after-standard-${mode}` : `mdf-after-${id}`;
    await page.evaluate(() => {
      const second = document.querySelectorAll("#agentFeed .thread-line[data-role=agent]")[1]!;
      const feedEl = document.getElementById("agentFeed")!;
      feedEl.scrollTop += second.getBoundingClientRect().top - feedEl.getBoundingClientRect().top - 12;
    });
    writeFileSync(join(shots, file + "-1-second-reply.png"), await page.screenshot({ animations: "disabled" }));
    await page.evaluate(() => {
      const table = document.querySelector("#agentFeed .thread-line[data-role=agent] table")!;
      const feedEl = document.getElementById("agentFeed")!;
      feedEl.scrollTop += table.getBoundingClientRect().top - feedEl.getBoundingClientRect().top - 60;
    });
    writeFileSync(join(shots, file + "-3-short-columns.png"), await page.screenshot({ animations: "disabled" }));
    await page.evaluate(() => {
      const recent = document.querySelector("#agentFeed .thread-recent")!;
      const feedEl = document.getElementById("agentFeed")!;
      feedEl.scrollTop += recent.getBoundingClientRect().top - feedEl.getBoundingClientRect().top - 12;
    });
    writeFileSync(join(shots, file + "-4-cut-preview.png"), await page.screenshot({ animations: "disabled" }));
    console.log("shot", file + "-1,3,4");
  }
  assert.deepEqual(errors, []);
  console.log("Chat follow-up replies passed: mail and resume inside a turn, cut preview, short columns; 4 themes at 390px");
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
