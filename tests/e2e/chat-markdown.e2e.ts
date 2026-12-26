// Real chat UI and attachment extraction, backed exclusively by an in-memory runner.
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

const shots = resolve(process.env.SWIPEDECK_CM_SHOTS_DIR || join(import.meta.dir, "../../.jade/chat-markdown-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "chat-markdown-")));
process.env.SWIPEDECK_DATA_DIR = tmp;
const attachment = join(tmp, "notes.md");
writeFileSync(attachment, "# 記録の手引き\n\n判断の理由と日付を残しましょう。\n");

const stress = [
  "## " + "長い見出し".repeat(16),
  "`" + "token".repeat(50) + "`",
  "```txt", "0123456789".repeat(16), "```",
  "### <img src=x onerror=alert(1)>", "**<svg onload=alert(1)>**",
  "| テスト | 入力 | 例 | 結果 |", "|---|---|---|---|",
  "| <script>alert(1)</script> | [x](javascript:alert(1)) | [x](data:text/html,<svg onload=alert(1)>) | 安全 |",
  "", "[x](JaVaScRiPt:alert(1)) [x](vbscript:msgbox(1)) [x](file:///tmp/test.txt)",
  "[x](java%73cript:alert(1)) [x](https://example.org/%0a) [x](java\tscript:alert(1))",
].join("\n");
const rich = [
  "### 進捗と知識を分けて残す",
  "作業中は**「流れて終わる進行管理（フロー）」**、完了後は**「終わってもずっと残る知恵（ストック）」**として扱います。",
  "", "#### 使い分けの目安",
  "| 種類 | 記録内容 | 見直す時期 | 担当 |", "|---|---|---|---|",
  // Three long columns keep their room, so this table scrolls sideways on a phone; the short one fits.
  "| **フロー** | 次の作業とその期限 | 毎朝の打ち合わせの前 | 作業を担当する人や班 |",
  "| **ストック** | 判断の理由とその根拠 | 作業が完了したとき | チーム全体と依頼者 |",
  "", "#### 記録の手順",
  "1. **進行連絡票**は**`task` 型**で作成します。",
  "2. 完了したら、次の人が迷いそうな点を振り返ります。",
  "   - どこで手が止まったか",
  "   - 何が解決の決め手になったか",
  "3. ** 「次に使える知恵」 **を残します。",
  "", "> 結論に理由を一行添えるだけで、あとから同じ判断をたどれます。",
].join("\n");
const sample = [
  "### 記録のサンプル",
  "| 分類 | 型 | 記入例 | 参照 |", "|---|---|---|---|",
  "| **進捗** | `task` | 原稿の確認 | [手順](https://example.org/guide) |",
  "| **知識** | `note` | 校正の基準 | item:124 |", "",
  "```json", "{", '  "type": "note",', '  "title": "校正の基準"', "}", "```",
  "", "[書き方ガイド](https://example.org/guide) と [校正の例](item:123)",
  "", "> 最初の一件は、添付の手引きを参考にしてください。",
  "", "[手引き](file://" + attachment + ")",
].join("\n");
const prompts = ["# 見出し\na * b * c", "進捗と知識、どう使い分ける？", "記録の例も見せてください。"];
const entries: RawAgentReadEntry[] = [];
const agent = "Assistant";
const chat = { id: "writing", title: "記録の整理", home: true };
const item = {
  number: 123, status: "needs-you", title: "チームの記録を整理する", owner: { name: agent }, chat,
  question: { eventId: "review", text: "作業の進捗と、次に役立つ知識を分けて記録しますか？" },
};
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "orca", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"), publicUrl: null, inboxStorePath: null, lexiconPath: null,
  historyStorePath: null, chatAttachmentsDir: join(tmp, "uploads"), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: [{ id: "assistant", name: agent, paused: false, chats: { count: 1 } }] });
      case "bot chats": return ok({ bot: agent, chats: [chat] });
      case "bot item": return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      case "agent read": return ok({ orcaSessionId: chat.id, state: "done", kind: "chat", entries });
      case "agent send": {
        const text = args.find(a => a.startsWith("--text="))!.slice(7);
        const reply = [stress, rich, sample][entries.length / 2];
        assert(reply);
        entries.push({ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: reply });
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

async function screenshot(page: Page, file: string, prompt: number) {
  await page.locator(".thread-line.out").nth(prompt).evaluate(owner => {
    const feed = document.getElementById("agentFeed")!;
    feed.scrollTop += owner.getBoundingClientRect().top - feed.getBoundingClientRect().top - 16;
  });
  const png = await page.screenshot({ animations: "disabled" });
  const core = [png.subarray(0, 8)];
  const types: string[] = [];
  let offset = 8;
  while (offset < png.length) {
    const end = offset + png.readUInt32BE(offset) + 12;
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (["IHDR", "IDAT", "IEND"].includes(type)) {
      core.push(png.subarray(offset, end));
      types.push(type);
    }
    offset = end;
    if (type === "IEND") break;
  }
  assert.equal(offset, png.length);
  assert.match(types.join(","), /^IHDR,(IDAT,)+IEND$/);
  const { width, height } = page.viewportSize()!;
  assert.equal(png.readUInt32BE(16), width * 2);
  assert.equal(png.readUInt32BE(20), height * 2);
  writeFileSync(join(shots, file), Buffer.concat(core));
  console.log(file, width * 2, height * 2, "IHDR IDAT IEND");
}

async function audit(page: Page) {
  return page.evaluate(({ path, owner }) => {
    const all = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
    const feed = document.getElementById("agentFeed")!;
    const bodies = all("#agentFeed .is-md");
    const bad = all(".is-md *").filter(el =>
      el.matches("script,img,svg,iframe,object,embed,style,form") ||
      el.getAttributeNames().some(name => /^on/i.test(name)) ||
      (el.hasAttribute("href") && !el.matches('a[href="https://example.org/guide"][rel="noopener noreferrer"][target="_blank"]')),
    );
    const overflow = Math.max(document.documentElement.scrollWidth - innerWidth,
      ...all("#agentDialog,#agentFeed,.thread-line,.thread-copy").map(el => el.scrollWidth - el.clientWidth));
    // A short column (a number, a status or a name) stays on one line at its own width; every other
    // column keeps room for Japanese labels.
    const tables = all(".is-md .md-table-wrap").map(el => {
      const cells = Array.from(el.querySelectorAll("th"));
      const short = el.querySelector("table")!.classList.contains("md-table-short-first");
      const firsts = Array.from(el.querySelectorAll<HTMLElement>("tr > :first-child"));
      el.scrollLeft = el.scrollWidth;
      const scrolled = el.scrollLeft;
      el.scrollLeft = 0;
      return {
        scrolled, columns: cells.length, fits: el.scrollWidth <= el.clientWidth,
        // Short columns fit their content; the rest keep room (null when every column is short).
        min: cells.some(c => !c.classList.contains("md-col-short"))
          ? Math.min(...cells.filter(c => !c.classList.contains("md-col-short")).map(c => c.clientWidth)) : null,
        // Measured on the cell's text: the row grows with its longest cell.
        firstOneLine: !short || firsts.every(c => {
          const text = document.createRange();
          text.selectNodeContents(c);
          return getComputedStyle(c).whiteSpace === "nowrap" && text.getBoundingClientRect().height < parseFloat(getComputedStyle(c).lineHeight) * 1.5;
        }),
      };
    });

    // Canvas resolves color-mix, wide gamut and alpha. Paint ancestors from back to front.
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    function paint(css: string) {
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
    }
    function luminance() {
      const data = context.getImageData(0, 0, 1, 1).data;
      const linear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      return .2126 * linear(data[0]! / 255) + .7152 * linear(data[1]! / 255) + .0722 * linear(data[2]! / 255);
    }
    function contrast(el: Element, color: string) {
      paint("white");
      const chain = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      for (const layer of chain.reverse()) paint(getComputedStyle(layer).backgroundColor);
      const bg = luminance();
      paint(color);
      const fg = luminance();
      return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
    }
    const ownerCopy = all(".thread-line.out .thread-copy")[0]!;
    const ratios = ["h2", "h3", "h4", "strong", "p", "li", "th", "td", ".orig-md-code", "pre code",
      ".orig-md-code-lang", ".orig-md-item-ref", "a"].map(sel => {
      const nodes = all(".is-md " + sel);
      return { sel, count: nodes.length, ratio: Math.min(...nodes.map(el => contrast(el, getComputedStyle(el).color))) };
    });
    ratios.push({ sel: "owner", count: 1, ratio: contrast(ownerCopy, getComputedStyle(ownerCopy).color) });
    const edges = all(".is-md :is(.md-table-frame,.orig-md-codeblock,td,blockquote)").map(el => {
      const css = getComputedStyle(el);
      return contrast(el, el.matches("blockquote") ? css.borderInlineStartColor : css.borderTopColor);
    });
    const corners = all("#agentDialog,.thread-copy,.is-md :is(.md-scroll-frame,.md-table-wrap,.orig-md-code,.orig-md-codeblock,.orig-md-item-ref)");
    return {
      design: document.documentElement.dataset.design ?? "standard", mode: document.documentElement.dataset.mode,
      overflow, tables, ratios, edge: Math.min(...edges), bad: bad.length,
      radii: [...new Set(corners.map(el => getComputedStyle(el).borderRadius))],
      curves: [...new Set(corners.map(el => getComputedStyle(el).getPropertyValue("corner-shape")))],
      stress: bodies[0]!.textContent.includes("<script>") && !bodies[0]!.querySelector("a"),
      literal: ownerCopy.textContent === owner && !ownerCopy.children.length,
      codeScroll: all(".is-md pre")[0]!.scrollWidth > all(".is-md pre")[0]!.clientWidth,
      leaked: feed.textContent.includes(path) || feed.textContent.includes("file://") ||
        all("#agentFeed *").some(el => Array.from(el.attributes).some(a => a.value.includes(path))),
      links: all(".is-md a").length,
    };
  }, { path: tmp, owner: prompts[0]! });
}

async function send(page: Page, message: string) {
  await page.fill("#agentDraft", message);
  const optimistic = await page.evaluate(() => {
    document.getElementById("agentSend")!.click();
    return !!document.querySelector('.thread-line.out[data-state="sending"]') &&
      !(document.getElementById("agentDraft") as HTMLTextAreaElement).value;
  });
  assert(optimistic, "expected synchronous optimistic bubble and cleared input");
}

const themes = [{ id: "standard", mode: "dark" }, { id: "standard", mode: "light" }, ...surfaces];
assert.equal(themes.length, 16);
const errors: string[] = [];
let browser: Browser | undefined;
try {
  mkdirSync(shots, { recursive: true });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  for (const width of [390, 360, 1440]) {
    const mobile = width < 900;
    const page = await browser.newPage({
      viewport: { width, height: mobile ? 852 : 900 }, deviceScaleFactor: 2, locale: "ja-JP",
      isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", reducedMotion: "reduce",
    });
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => { errors.push(dialog.message()); void dialog.dismiss(); });
    for (const { id, mode } of themes) {
      const label = [width, id, mode].join(" ");
      await page.goto(server.url.origin + "/?theme=" + id + (id === "standard" ? "&mode=" + mode + "&scheme=cobalt" : ""));
      await page.locator("body[data-ready] #card .bot-chip").click();
      await page.locator("#agentDraft:enabled").waitFor();
      if (!entries.length) {
        for (const [i, prompt] of prompts.entries()) {
          await send(page, prompt);
          await page.locator("#agentFeed .is-md").nth(i).waitFor();
        }
      }
      await page.locator('.thread-line[data-role="agent"] [data-testid="chat-att-text"]').waitFor();
      await page.evaluate(() => document.fonts.ready);
      const result = await audit(page);
      const detail = label + " " + JSON.stringify(result);
      assert.equal(result.design, id, detail);
      assert.equal(result.mode, mode, detail);
      assert.equal(result.overflow, 0, detail);
      assert.equal(result.tables.length, 3, detail);
      assert(result.tables.every(t => t.columns === 4 && (t.min === null || t.min >= 80) && t.firstOneLine && (t.fits || t.scrolled > 0)), detail);
      assert(result.ratios.every(r => r.count > 0 && r.ratio >= 4.5), detail);
      assert(result.edge >= 3 && result.codeScroll && result.literal, detail);
      assert(result.stress && !result.leaked && result.links === 2 && result.bad === 0, detail);
      if (id === "terminal" || id === "eight") assert.deepEqual(result.radii, ["0px"], detail);
      else assert(result.curves.every(c => c.startsWith("superellipse")), detail);
      const min = Math.min(...result.ratios.map(r => r.ratio));
      console.log(label, "overflow=0px text=" + min.toFixed(3), "edge=" + result.edge.toFixed(3),
        "cell=" + Math.min(...result.tables.map(t => t.min ?? Infinity)), "scroll=" + result.tables[1]!.scrolled, "unsafe=0");
      if (width === 390 && id === "standard" && mode === "dark")
        await screenshot(page, "cmd01-mobile-dark-rich-markdown.png", 1);
      if (width === 390 && id === "standard" && mode === "light")
        await screenshot(page, "cmd02-mobile-light-table-code-links.png", 2);
      if (width === 1440 && id === "standard" && mode === "light")
        await screenshot(page, "cmd03-desktop-light-chat-markdown.png", 1);
      if (width === 390 && id === "terminal")
        await screenshot(page, "cmd04-mobile-theme-terminal-sharp.png", 2);
      if (width === 390 && id === "onair")
        await screenshot(page, "cmd05-mobile-theme-onair-markdown.png", 1);

      if (mobile) {
        const table = page.locator(".md-table-wrap").nth(1);
        await table.scrollIntoViewIfNeeded();
        const box = (await table.boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        const touch = (x: number) => [{ x: box.x + x, y: box.y + box.height / 2 }];
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: touch(box.width - 15) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: touch(30) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForFunction(() => document.querySelectorAll(".md-table-wrap")[1]!.scrollLeft > 0);
        await cdp.detach();
      }

      // Exercise sending on every surface without adding another turn to the shared fixture.
      await page.route("**/api/agent/message", route => route.fulfill({ status: 504, json: { code: "send_unknown" } }), { times: 1 });
      await send(page, "確認しました。");
      await page.locator('.thread-line.out[data-state="unknown"]').waitFor();
      const header = (await page.locator("#agentDialog .thread-top").boundingBox())!;
      await page.mouse.move(header.x + 34, header.y + 24);
      await page.mouse.down();
      await page.mouse.move(header.x + 34, header.y + 166, { steps: 5 });
      await page.mouse.up();
      await page.locator("#agentDialog").waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
    }
    await page.close();
  }
  console.log("Chat Markdown passed: 16 variants × 3 widths, 5 @2x PNGs, no dialogs or page errors");
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
