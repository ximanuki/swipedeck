// "Orca の直近の会話" on a 390px phone: the bot's latest reply said in Orca itself, with made-up
// text only and a fake `orca` CLI (no real Orca is called).
//
//   Short  - a short whole reply with a list: drawn as a list, no button.
//   Long   - a long reply Orca cut at 200 characters mid-bold; the journal holds it whole: the
//            bubbles' Markdown, folded under "続きを読む", opened by a tap.
//   Cut    - the same cut preview with no reply in the journal: its list comes back, no raw marks,
//            and the "…" of the cut.
//
// Every one of the 16 themes (Standard light/dark and the 14 designs) is checked: no raw `**`,
// `- ` or `#`, nothing wider than the feed, no tap highlight color, squircle corners on the button
// and the cut note (square in 8-Bit and Terminal), the button's own ground, and the cut said in
// words. In Standard dark a real poll redraws the feed and the opened reply stays open. Screenshots go to .jade/recent-shots/ for Standard dark and light,
// Terminal and On Air.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { ORCA_PREVIEW_CHARS } from "../../src/shared/agent-chat";

const shots = resolve(process.env.SWIPEDECK_RECENT_SHOTS_DIR || join(import.meta.dir, "../../.jade/recent-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "orca-recent-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

const SHORT = "確かめました。\n\n- 一覧の並び順は直っています\n- 検索の速さはまだ見ています";
const LONG = [
  "見積もりのたたき台づくりを Studio に頼みました。中身は先週の打ち合わせでいただいた依頼書のとおりに作ってもらいます。",
  "ただ、作り始める前に、依頼書の「確かめること」にある 3 点が Studio から届きます。",
  "",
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
  "届いたらこのチャットでお知らせします。急ぎのものがあれば先に言ってください。",
].join("\n");
const flat = (text: string) => text.replace(/\s*\n\s*/g, " ").slice(0, ORCA_PREVIEW_CHARS);
assert.match(flat(LONG), / - \*\*詳しい版$/, "fixture must be cut inside a bold, as in the owner's report");

const at = Date.now() - 5 * 60_000;
const bots = ["Short", "Long", "Cut"] as const;
type BotName = typeof bots[number];
const journals: Record<BotName, RawAgentReadEntry[]> = {
  Short: [{ kind: "message", role: "user", text: "どうなった？" }, { kind: "message", role: "assistant", text: SHORT }],
  Long: [{ kind: "message", role: "user", text: "進み具合は？" }, { kind: "message", role: "assistant", text: LONG }, { kind: "message", role: "assistant", text: "NO_REPLY" }],
  // The reply is no longer on the journal's page: only Orca's preview is left.
  Cut: [{ kind: "message", role: "user", text: "前の話" }, { kind: "message", role: "assistant", text: "前の返事です。" }],
};
/** What the owner last asked in each chat: the Long chat's changes once, to make the dialog redraw. */
const asked: Record<BotName, string> = { Short: "どうなった？", Long: "進み具合は？", Cut: "進み具合は？" };
const chatOf = (bot: BotName) => ({
  id: "chat-" + bot.toLowerCase(), title: "Home", home: true, lastActivityAt: at,
  lastAsked: asked[bot], lastSaid: flat(bot === "Short" ? SHORT : LONG),
});

const { server } = startServer({
  host: "127.0.0.1", port: 0, providers: "orca", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"), publicUrl: null, inboxStorePath: null, lexiconPath: null,
  historyStorePath: null, chatAttachmentsDir: join(tmp, "uploads"), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: bots.map((name) => ({ id: name.toLowerCase(), name, paused: false, chats: { count: 1 } })) });
      case "bot chats": {
        const bot = flag("--bot") as BotName;
        return ok({ bot, chats: bots.includes(bot) ? [chatOf(bot)] : [] });
      }
      case "bot item": return ok(args[2] === "list" ? { items: [], counts: {} } : { item: null, events: [] });
      case "agent read": {
        const bot = bots.find((b) => "chat-" + b.toLowerCase() === args[2]);
        return ok({ orcaSessionId: args[2], state: "done", kind: "chat", entries: bot ? journals[bot] : [] });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

type Variant = { id: string; design: string; mode?: "light" | "dark"; shoot: boolean };
const variants: Variant[] = [
  { id: "standard-dark", design: "standard", mode: "dark", shoot: true },
  { id: "standard-light", design: "standard", mode: "light", shoot: true },
  ...surfaces.map((s) => ({ id: s.id, design: s.id, shoot: s.id === "terminal" || s.id === "onair" })),
];
assert.equal(variants.length, 16);

async function openBot(page: Page, bot: BotName) {
  if (await page.locator("#agentDialog[open]").count()) {
    await page.keyboard.press("Escape");
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
  }
  await page.locator(`[data-testid="bot-led-${bot}"]`).click();
  await page.locator('#agentDialog[open][data-view="messages"]').waitFor();
  await page.locator("#agentFeed .thread-recent [data-testid=chat-recent-said]").waitFor();
  await page.evaluate(() => document.fonts.ready);
}

/** What the recent block shows, measured in the page. */
async function audit(page: Page) {
  return page.evaluate(() => {
    const feed = document.getElementById("agentFeed")!;
    const block = feed.querySelector<HTMLElement>(".thread-recent")!;
    const said = block.querySelector<HTMLElement>("[data-testid=chat-recent-said]")!;
    const more = block.querySelector<HTMLElement>("[data-testid=chat-recent-more]");
    const shown = said.innerText;
    const unsafe = Array.from(block.querySelectorAll("*")).filter((el) =>
      el.matches("script,iframe,object,embed,style,form,img,svg:not(.line-icon):not(.line-icon *)") ||
      el.getAttributeNames().some((name) => /^on/i.test(name)));
    const cutNote = block.querySelector<HTMLElement>("[data-testid=chat-recent-cut-note]");
    const tap = [block, said, ...(more ? [more] : []), ...(cutNote ? [cutNote] : [])].map((el) => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color"));
    const wide = Array.from(block.querySelectorAll<HTMLElement>("*")).filter((el) => el.getBoundingClientRect().right > feed.getBoundingClientRect().right + 1);
    return {
      shown,
      items: Array.from(said.querySelectorAll("li"), (li) => li.textContent),
      strong: Array.from(said.querySelectorAll("strong"), (s) => s.textContent),
      folded: said.classList.contains("is-folded"),
      saidHeight: said.getBoundingClientRect().height,
      firstLine: said.querySelector("p")?.textContent ?? "",
      note: (() => {
        const note = block.querySelector<HTMLElement>("[data-testid=chat-recent-cut-note]");
        if (!note) return null;
        const style = getComputedStyle(note);
        return { text: note.innerText, radius: style.borderTopLeftRadius, visible: note.getBoundingClientRect().height > 0, color: style.color, background: style.backgroundColor };
      })(),
      more: more ? {
        background: getComputedStyle(more).backgroundColor,
        text: more.textContent, expanded: more.getAttribute("aria-expanded"), radius: getComputedStyle(more).borderTopLeftRadius,
        color: getComputedStyle(more).color, height: more.getBoundingClientRect().height,
      } : null,
      tap,
      overflow: feed.scrollWidth > feed.clientWidth + 1 || wide.length > 0,
      unsafe: unsafe.length,
    };
  });
}

async function shot(page: Page, file: string) {
  await page.evaluate(() => {
    const block = document.querySelector<HTMLElement>("#agentFeed .thread-recent")!;
    block.scrollIntoView({ block: "start" });
  });
  await page.waitForTimeout(80);
  writeFileSync(join(shots, file), await page.screenshot({ animations: "disabled" }));
  console.log("shot", file);
}

const noRawMarks = (where: string, shown: string) => {
  assert(!shown.includes("**"), `${where}: raw ** in ${JSON.stringify(shown)}`);
  assert(!/(^|\s)[-#]\s/.test(shown), `${where}: raw list or heading marker in ${JSON.stringify(shown)}`);
};

let browser: Browser | undefined;
const errors: string[] = [];
try {
  mkdirSync(shots, { recursive: true });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "ja-JP",
    isMobile: true, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => { errors.push(dialog.message()); void dialog.dismiss(); });
  for (const v of variants) {
    await page.goto(`${server.url.origin}/?design=${v.design}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    if (v.mode) {
      await page.evaluate((m) => {
        localStorage.removeItem("swipedeck.design");
        document.documentElement.removeAttribute("data-design");
        const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
        w.swipedeckPrefs?.set({ scheme: "ink", mode: m });
      }, v.mode);
      await page.waitForTimeout(80);
    }
    const square = v.design === "eight" || v.design === "terminal";

    await openBot(page, "Short");
    const short = await audit(page);
    noRawMarks(`${v.id} short`, short.shown);
    assert.deepEqual(short.items, ["一覧の並び順は直っています", "検索の速さはまだ見ています"], v.id);
    assert.equal(short.more, null, `${v.id}: a short reply has no button`);
    if (v.shoot) await shot(page, `${v.id}-1-short.png`);

    await openBot(page, "Long");
    const folded = await audit(page);
    assert(folded.folded, `${v.id}: a long reply opens folded`);
    assert.equal(folded.more?.text, "続きを読む", v.id);
    assert.equal(folded.more?.expanded, "false", v.id);
    assert(folded.more!.height >= 32, `${v.id}: tap target ${folded.more!.height}px`);
    if (square) assert.equal(folded.more?.radius, "0px", `${v.id}: square corners`);
    else assert.notEqual(folded.more?.radius, "0px", `${v.id}: rounded (squircle) corners`);
    if (v.shoot) await shot(page, `${v.id}-2-long.png`);
    await page.locator("[data-testid=chat-recent-more]").tap();
    const open = await audit(page);
    assert(!open.folded && open.saidHeight > folded.saidHeight, `${v.id}: 続きを読む opens the whole reply`);
    assert.equal(open.more?.text, "閉じる", v.id);
    assert.equal(open.more?.expanded, "true", v.id);
    noRawMarks(`${v.id} long`, open.shown);
    assert.deepEqual(open.items, [
      "宛名を何にするか", "単価を書くか、口頭で伝えるか", "去年の数字を並べるか",
      "詳しい版の締め切り：来週の木曜で間に合うかを先に聞いています。", "表の書き方：前回と同じ並びにそろえます。",
    ], v.id);
    assert.deepEqual(open.strong, ["詳しい版の締め切り", "表の書き方"], v.id);
    assert(open.shown.includes("急ぎのものがあれば先に言ってください。"), `${v.id}: the reply is read to its end`);
    for (const a of [short, folded, open]) {
      assert.equal(a.overflow, false, `${v.id}: wider than the feed`);
      assert.equal(a.unsafe, 0, `${v.id}: unsafe element`);
      for (const c of a.tap) assert.equal(c, "rgba(0, 0, 0, 0)", `${v.id}: tap highlight ${c}`);
    }
    // A chip, not words that read like more text (Standard's accent is close to the body ink).
    assert.notEqual(folded.more?.background, "rgba(0, 0, 0, 0)", `${v.id}: the button has a ground`);
    assert.equal(folded.note, null, `${v.id}: a whole reply has no cut note`);
    if (v.shoot) await shot(page, `${v.id}-3-long-open.png`);
    if (v.id === "standard-dark") {
      // A real poll that redraws the feed (the owner's last question changed in Orca) keeps it open.
      asked.Long = "進み具合をもう一度教えてください";
      await page.locator("#agentFeed .thread-recent .thread-subject", { hasText: asked.Long }).waitFor({ timeout: 40_000 });
      const redrawn = await audit(page);
      assert(!redrawn.folded, "read more stays open across a redraw");
      assert.equal(redrawn.more?.expanded, "true");
      console.log("redraw kept the reply open");
    }

    await openBot(page, "Cut");
    const cut = await audit(page);
    noRawMarks(`${v.id} cut`, cut.shown);
    assert(cut.shown.trimEnd().endsWith("…"), `${v.id}: the cut shows: ${JSON.stringify(cut.shown)}`);
    assert.deepEqual(cut.items, ["宛名を何にするか", "単価を書くか、口頭で伝えるか", "去年の数字を並べるか", "詳しい版…"], v.id);
    assert.deepEqual(cut.strong, ["詳しい版…"], v.id);
    assert.equal(cut.more, null, v.id);
    // The cut is said in words, with where to read the rest; never only a "…" that may be the bot's.
    assert.equal(cut.note?.text, "ここに表示できるのはここまでです。続きは Orca でこの会話を開くと読めます。", v.id);
    assert(cut.note?.visible, `${v.id}: the cut note shows`);
    if (square) assert.equal(cut.note?.radius, "0px", `${v.id}: square note`);
    else assert.notEqual(cut.note?.radius, "0px", `${v.id}: rounded note`);
    // "です。 ただ" Orca joined is a line break again, not a space after the full stop.
    assert(!/。 /.test(cut.firstLine) && cut.firstLine.includes("ます。\nただ"), `${v.id}: ${JSON.stringify(cut.firstLine)}`);
    assert.equal(cut.overflow, false, `${v.id}: wider than the feed`);
    for (const c of cut.tap) assert.equal(c, "rgba(0, 0, 0, 0)", `${v.id}: tap highlight ${c}`);
    if (v.shoot) await shot(page, `${v.id}-4-cut.png`);
    console.log("ok", v.id);
  }
  assert.deepEqual(errors, []);
  console.log("orca-recent-reply e2e: 16 themes ok");
} finally {
  await browser?.close();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
