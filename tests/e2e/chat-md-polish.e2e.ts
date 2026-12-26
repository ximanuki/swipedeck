// Item #406 polish: a "decoration showcase" agent reply like the one the owner checked on an
// Android phone (390px), with synthetic text only and an in-memory runner (no real orca CLI).
// Checks heading steps, GFM task lists, the code block (language label + contained scroll with a
// fade), and the one HTML form we draw (<details><summary>), on all 16 theme variants.
// SWIPEDECK_MD_POLISH_PHASE=before only captures screenshots (no assertions), for before/after evidence.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { ORCA_RESUME_PROMPT } from "../../src/shared/agent-chat";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const phase = process.env.SWIPEDECK_MD_POLISH_PHASE === "before" ? "before" : "after";
const strict = phase === "after";
const shots = resolve(process.env.SWIPEDECK_MD_POLISH_SHOTS_DIR || join(import.meta.dir, "../../.jade/md-polish-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "chat-md-polish-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

const showcase = [
  "# ✨ 文字装飾ショーケース ✨",
  "> 💬 今の **記録整理の作業**を題材にして、Markdown の装飾をいろいろ使ってみました。",
  "",
  "---",
  "",
  "## 1. 🖋️ 文字そのものの装飾",
  "- **太字**、*斜体*、***太字＋斜体***",
  "- ~~取り消し線~~ → 書き直した内容",
  "- `インラインコード`（例: `launchctl kickstart`）",
  "- 上付き風: 10^2^ ／ 下付き風: H~2~O（表示できない画面もあります）",
  "- [リンク付きの文字](https://example.org/guide)",
  "",
  "## 2. 📋 進行中の作業（表）",
  "| 状態 | 作業 | ひとこと |",
  "|---|---|---|",
  "| 🟡 **確認待ち** | チャット欄の Markdown 表示対応 | *まさに今、この表示を試しているところです* |",
  "| 🔵 進行中 | 通知の 3 環境対応（Android・iPhone・Web） | ~~モデル判定~~ → **文字の決まりで判定** |",
  "",
  "## 3. ✅ チェックリスト",
  "- [x] 「分からん」の理由を数えた（全 42 件）",
  "- [x] 突き返す機能の作業を始めた",
  "- [ ] 過去のカードに当てて、誤検知が 5% 未満か確かめる",
  "- [ ] 本番に入れる → **担当者が確認**",
  "",
  "## 4. 🧱 入れ子のリスト",
  "1. **見た目の判断**なのに素材がない",
  "   - 例: 「この配色どう？」なのに画像がない",
  "     - → 🔁 *「画像を付けて出し直して」* と Bot へ返す",
  "2. **選ぶと何が起きるか**が書いていない",
  "",
  "## 5. 💻 コードブロック",
  "```ts",
  "// 迷ったら「通す」側に倒す",
  "if (isVisualJudgment(q) && !hasMedia(q)) bounceToBot(q, \"画像を付けて出し直して\");",
  "else showToOwner(q);",
  "```",
  "",
  "## 6. 🗨️ 引用の入れ子",
  "> **オーナー:**",
  "> > 抜けのある質問は、送る前に突き返して",
  ">",
  "> **Bot:** 了解です。2 回目は止めずに、⚠️ 注意書きを付けて出します。",
  "",
  "## 7. 🔗 そのほかの書き方",
  "素の URL: https://example.org/guide/start と ![画面の例](https://example.org/shot.png) と ![](https://example.org/empty.png)",
  "脚注つきの文です[^1]。定義のない参照[^9]は書いたまま。",
  "",
  "[^1]: これが脚注です。回答の末尾にまとまります。",
  "",
  "3. 三番目から始まる",
  "4. 四番目",
  "",
  "| 左寄せ | 中央 | 右寄せ |",
  "|:---|:---:|---:|",
  "| 項目 | ◯ | 1,234 |",
  "",
  "| 列A | 列B | 列C | 列D |",
  "|---|---|---|---|",
  "| 一つ目の説明です | 二つ目の説明です | 三つ目の説明です | 四つ目の説明です |",
  "",
  "#### 見出しに `inline code` を入れる",
  "> - 引用の中のリスト",
  "> ```sh",
  "> echo \"引用の中のコード\"",
  "> ```",
  "",
  "---",
  "",
  "### 📏 見出しの大きさ比べ",
  "# H1 見出し",
  "## H2 見出し",
  "### H3 見出し",
  "#### H4 見出し",
  "",
  "---",
  "",
  "<details>",
  "<summary>🎁 折りたたみ（開けたら<b>成功</b>）</summary>",
  "",
  "ここまで表示できていれば、**折りたたみ**にも対応しています 🎉",
  "",
  "- [x] 中のリストも描ける",
  "",
  "</details>",
  "",
  "<details open onclick=\"alert(1)\"><summary>属性は引き継がない</summary>",
  "<img src=x onerror=alert(1)> は文字のまま",
  "</details>",
  "",
  "<details>",
  "<summary>閉じタグがない折りたたみ</summary>",
  "",
  "これは文字のまま出ます",
  "",
  "---",
  "",
  "**表・チェックボックス・折りたたみ・入れ子の引用**あたりは、崩れやすいところです。",
].join("\n");

const entries: RawAgentReadEntry[] = [];
const agent = "Assistant";
// Orca's own automatic resume after a usage limit is the chat's latest prompt: the preview shows a
// muted line for it, never the English text.
const chat = {
  id: "showcase", title: "記録の整理", home: true, lastActivityAt: Date.now(),
  lastAsked: ORCA_RESUME_PROMPT, lastSaid: "続きの作業を進めています。",
};
const item = {
  number: 406, status: "needs-you", title: "チャット欄の Markdown 表示", owner: { name: agent }, chat,
  // The card original (原文 sheet) shows the same showcase through the same renderer.
  question: { eventId: "review", text: showcase },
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
        // The reply, then Orca's own resume after a usage limit (a `user` entry with its exact prompt).
        entries.push({ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: showcase },
          { kind: "message", role: "user", text: ORCA_RESUME_PROMPT });
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

/** Scrolls the feed so `selector` (inside the reply) sits near the top, then saves an @2x PNG. */
async function shot(page: Page, file: string, selector: string) {
  await page.evaluate((sel) => {
    const el = document.querySelector("#agentFeed .is-md " + sel)!;
    const feed = document.getElementById("agentFeed")!;
    feed.scrollTop += el.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
  }, selector);
  writeFileSync(join(shots, file), await page.screenshot({ animations: "disabled" }));
  console.log("shot", file);
}

async function audit(page: Page) {
  return page.evaluate(() => {
    const md = document.querySelector<HTMLElement>("#agentFeed .thread-line[data-role=agent] .is-md")!;
    const all = (sel: string) => Array.from(md.querySelectorAll<HTMLElement>(sel));
    const feed = document.getElementById("agentFeed")!;
    const px = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
    const base = px(md);
    const heading = (lv: number) => all("h" + lv).map(px);
    const sizes = [1, 2, 3, 4].map(lv => Math.max(...heading(lv)) / base);

    // Canvas resolves color-mix, wide gamut and alpha. Paint ancestors from back to front.
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (css: string) => { context.fillStyle = css; context.fillRect(0, 0, 1, 1); };
    const luminance = () => {
      const data = context.getImageData(0, 0, 1, 1).data;
      const linear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      return .2126 * linear(data[0]! / 255) + .7152 * linear(data[1]! / 255) + .0722 * linear(data[2]! / 255);
    };
    const backdrop = (el: Element) => {
      paint("white");
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      for (const layer of chain.reverse()) paint(getComputedStyle(layer).backgroundColor);
      return luminance();
    };
    const contrast = (el: Element, color: string, over?: string) => {
      const bg = backdrop(el);
      if (over) paint(over);
      paint(color);
      const fg = luminance();
      return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
    };
    const textRatio = (sel: string) => {
      const nodes = all(sel);
      return { sel, count: nodes.length, ratio: Math.min(...nodes.map(el => contrast(el, getComputedStyle(el).color))) };
    };
    const ratios = ["h1", "h2", "h3", "h4", "p", "li", "td", "pre code", ".orig-md-code-lang", "summary", ".md-task-label",
      ".md-fn-ref", ".md-footnote", "a.md-image-link"]
      .map(textRatio);

    // Task boxes: the checked fill and the empty frame must stand apart from the bubble.
    const boxes = all(".md-task-box").map(el => {
      const css = getComputedStyle(el);
      const checked = el.dataset.checked === "true";
      return {
        checked,
        role: el.getAttribute("role"), ariaChecked: el.getAttribute("aria-checked"),
        edge: contrast(el.parentElement!, css.borderTopColor),
        fill: checked ? contrast(el.parentElement!, css.backgroundColor) : 0,
        width: el.getBoundingClientRect().width,
      };
    });
    const taskItems = all("li.md-task");
    const disc = taskItems.map(li => getComputedStyle(li).listStyleType);
    const leftovers = all("li").filter(li => /^\s*\[[ xX]\]/.test(li.textContent ?? "")).length;

    // Code block: label apart from the code, contained scroll and a fade only while more remains.
    const block = md.querySelector<HTMLElement>(".orig-md-codeblock")!;
    const pre = block.querySelector("pre")!;
    const label = block.querySelector<HTMLElement>(".orig-md-code-lang")!;
    const scrollable = pre.scrollWidth > pre.clientWidth;
    const fadeStart = block.dataset.overflow ?? "";
    pre.scrollLeft = pre.scrollWidth;
    pre.dispatchEvent(new Event("scroll"));
    const scrolled = pre.scrollLeft;
    const fadeEnd = block.dataset.overflow ?? "";
    pre.scrollLeft = 0;
    pre.dispatchEvent(new Event("scroll"));
    const labelBox = label.getBoundingClientRect();
    const codeBox = pre.querySelector("code")!.getBoundingClientRect();

    // <details>: built safely, attribute-free, closed by default, and toggles.
    const details = Array.from(md.querySelectorAll("details"));
    const summaries = all("summary");
    const marker = summaries.map(s => {
      const mark = s.querySelector<HTMLElement>(".md-details-mark");
      return mark ? contrast(mark, getComputedStyle(mark).color) : 0;
    });
    const attrs = details.flatMap(d => d.getAttributeNames().filter(n => n !== "class"));
    const firstOpen = details[0]?.open ?? null;
    details[0]?.querySelector("summary")?.click();
    const afterClick = details[0]?.open ?? null;
    details[0]?.querySelector("summary")?.click();

    const bad = Array.from(md.querySelectorAll("*")).filter(el =>
      el.matches("script,img,svg,iframe,object,embed,style,form,input,b") ||
      el.getAttributeNames().some(name => /^on/i.test(name)));
    const text = md.textContent ?? "";
    const ol3 = md.querySelector<HTMLOListElement>("ol[start='3']");
    const alignTable = all("table").find(t => t.textContent!.includes("左寄せ"))!;
    const alignCells = Array.from(alignTable.querySelectorAll("td")).map(td => getComputedStyle(td).textAlign);
    const quote = all("blockquote").find(q => q.textContent!.includes("引用の中のリスト"));
    const extras = {
      bareUrl: all("a").some(a => a.textContent === "https://example.org/guide/start" && a.getAttribute("href") === "https://example.org/guide/start"),
      images: all("a.md-image-link").map(a => a.textContent),
      footnote: {
        refs: all("sup.md-fn-ref").map(r => r.textContent),
        list: all(".md-footnotes li").map(li => li.textContent),
        last: md.lastElementChild?.classList.contains("md-footnotes") ?? false,
        inline: text.includes("脚注つきの文です1。定義のない参照[^9]は書いたまま。"),
        leftover: (text.match(/\[\^/g) ?? []).length,
        raised: getComputedStyle(md.querySelector("sup.md-fn-ref")!).verticalAlign,
      },
      // The mark and the label's first word share one line (one span, never broken across lines).
      imageMark: all("a.md-image-link").every(a => a.querySelector(":scope > .md-image-lead:first-child > .md-image-mark:first-child[role=img]") !== null) && all(".md-image-lead").every(l => getComputedStyle(l).whiteSpace === "nowrap" && l.getClientRects().length === 1)
        && !text.includes("!画面の例") && getComputedStyle(md.querySelector(".md-image-mark")!).width !== "0px",
      // Table header tint is a band on the frame, so the edge fade never cuts it short.
      band: all(".md-table-frame").every(f => f.dataset.head === "band" && /gradient/.test(getComputedStyle(f).backgroundImage) &&
        Array.from(f.querySelectorAll("th")).every(th => getComputedStyle(th).backgroundColor === "rgba(0, 0, 0, 0)")),
      quoteLabel: (() => {
        const label = md.querySelector<HTMLElement>("blockquote .orig-md-code-lang")!;
        const code = label.parentElement!.querySelector("code")!;
        return label.getBoundingClientRect().bottom <= code.getBoundingClientRect().top &&
          px(label) < px(code) && parseFloat(getComputedStyle(label).borderBottomWidth) >= 1 && label.textContent === "sh";
      })(),
      ol3: ol3 ? { start: ol3.start, items: ol3.children.length, marker: getComputedStyle(ol3).listStyleType } : null,
      align: alignCells,
      headingCode: all("h4 code").map(c => c.textContent),
      quoteList: !!quote?.querySelector("ul li"), quoteCode: quote?.querySelector("pre code")?.textContent ?? null,
      wide: md.closest(".thread-line")!.classList.contains("is-wide"),
      bubble: md.getBoundingClientRect().width /
        (feed.clientWidth - parseFloat(getComputedStyle(feed).paddingLeft) - parseFloat(getComputedStyle(feed).paddingRight)),
      firstNowrap: getComputedStyle(md.querySelector("table tbody td")!).whiteSpace,
      tableFade: (() => {
        const frame = all(".md-table-frame").find(f => f.textContent!.includes("列D"))!;
        const wrap = frame.querySelector<HTMLElement>(".md-scroll")!;
        const before = frame.dataset.overflow;
        wrap.scrollLeft = wrap.scrollWidth;
        wrap.dispatchEvent(new Event("scroll"));
        const after = frame.dataset.overflow;
        wrap.scrollLeft = 0;
        wrap.dispatchEvent(new Event("scroll"));
        return [before, after, all(".md-table-frame").filter(f => f !== frame).map(f => f.dataset.overflow)];
      })(),
    };
    const overflow = Math.max(document.documentElement.scrollWidth - innerWidth,
      ...[document.getElementById("agentDialog")!, feed, md].map(el => el.scrollWidth - el.clientWidth));
    // A tap on a phone never paints the browser's own colored highlight (Android's light blue).
    const row = md.closest<HTMLElement>(".thread-line")!;
    const tapTargets: Array<[string, Element | null]> = [
      ["agent bubble", row], ["owner bubble", feed.querySelector(".thread-line.out")], ["bubble text", md],
      ["details summary", md.querySelector("summary")], ["image link", md.querySelector("a.md-image-link")],
      ["link", md.querySelector("a:not(.md-image-link)")], ["footnote ref", md.querySelector("sup.md-fn-ref")],
      ["footnote list", md.querySelector(".md-footnotes li")],
      ["table scroll", md.querySelector(".md-table-frame .md-scroll")], ["code scroll", md.querySelector("pre.md-scroll")],
    ];
    const tap = tapTargets.map(([name, el]) => [name, el ? getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") : "missing"])
      .filter(([, value]) => value !== "rgba(0, 0, 0, 0)");
    return {
      tap,
      design: document.documentElement.dataset.design ?? "standard", mode: document.documentElement.dataset.mode,
      base, sizes, ratios, boxes, disc, leftovers, overflow,
      code: {
        scrollable, scrolled, fadeStart, fadeEnd, overflowX: getComputedStyle(pre).overflowX,
        labelAbove: labelBox.bottom <= codeBox.top, labelSize: px(label) / px(pre.querySelector("code")!),
        labelText: label.textContent,
      },
      details: { count: details.length, summaries: summaries.map(s => s.textContent), attrs, firstOpen, afterClick, marker },
      literal: {
        unclosed: text.includes("<details>\n<summary>閉じタグがない折りたたみ</summary>") || text.includes("<summary>閉じタグがない折りたたみ</summary>"),
        img: text.includes("<img src=x onerror=alert(1)>"),
        bTag: text.includes("<b>成功</b>"),
        supSub: text.includes("10^2^") && text.includes("H~2~O"),
      },
      bad: bad.length, extras,
      autoResume: (() => {
        const line = document.querySelector<HTMLElement>("#agentFeed [data-testid=chat-auto-resume]");
        return {
          text: line?.textContent ?? null,
          ratio: line ? contrast(line, getComputedStyle(line).color) : 0,
          english: (feed.textContent ?? "").includes("Continue where you left off"),
        };
      })(),
    };
  });
}

/** The same checks on the card original (原文 sheet), which uses the same renderer (H1-H4 only). */
async function auditCard(page: Page) {
  return page.evaluate(() => {
    const md = document.querySelector<HTMLElement>("#origBody .orig-md")!;
    const all = (sel: string) => Array.from(md.querySelectorAll<HTMLElement>(sel));
    const px = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
    const base = px(md);
    const sizes = [1, 2, 3, 4].map(lv => Math.max(...all("h" + lv).map(px)) / base);
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (css: string) => { context.fillStyle = css; context.fillRect(0, 0, 1, 1); };
    const luminance = () => {
      const data = context.getImageData(0, 0, 1, 1).data;
      const linear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      return .2126 * linear(data[0]! / 255) + .7152 * linear(data[1]! / 255) + .0722 * linear(data[2]! / 255);
    };
    const contrast = (el: Element, color: string) => {
      paint("white");
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      for (const layer of chain.reverse()) paint(getComputedStyle(layer).backgroundColor);
      const bg = luminance();
      paint(color);
      const fg = luminance();
      return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
    };
    const ratios = ["summary", ".md-task-label", ".orig-md-code-lang", "pre code", "h1", "h4", ".md-fn-ref", ".md-footnote", "a.md-image-link"].map(sel => ({
      sel, ratio: Math.min(...all(sel).map(el => contrast(el, getComputedStyle(el).color))),
    }));
    const boxes = all(".md-task-box").map(el => {
      const css = getComputedStyle(el);
      return el.dataset.checked === "true" ? contrast(el.parentElement!, css.backgroundColor) : contrast(el.parentElement!, css.borderTopColor);
    });
    const details = Array.from(md.querySelectorAll("details"));
    const body = document.getElementById("origBody")!;
    const tap = [["sheet", body], ["details summary", md.querySelector("summary")], ["image link", md.querySelector("a.md-image-link")],
      ["link", md.querySelector("a:not(.md-image-link)")], ["footnote ref", md.querySelector("sup.md-fn-ref")],
      ["table scroll", md.querySelector(".md-table-frame .md-scroll")], ["code scroll", md.querySelector("pre.md-scroll")],
    ].map(([name, el]) => [name, el ? getComputedStyle(el as Element).getPropertyValue("-webkit-tap-highlight-color") : "missing"])
      .filter(([, value]) => value !== "rgba(0, 0, 0, 0)");
    return {
      tap,
      sizes, ratios, boxes,
      bullets: all("li.md-task").map(li => getComputedStyle(li).listStyleType),
      leftovers: all("li").filter(li => /^\s*\[[ xX]\]/.test(li.textContent ?? "")).length,
      details: details.map(d => [d.open, d.getAttributeNames().join(",")]),
      frames: all(".md-scroll-frame").map(f => f.dataset.overflow),
      firstNowrap: getComputedStyle(md.querySelector("table tbody td")!).whiteSpace,
      colMin: Math.min(...all("td:not(.md-col-short)").map(td => td.getBoundingClientRect().width)),
      fnRefs: all("sup.md-fn-ref").map(r => r.textContent),
      fnList: all(".md-footnotes li").map(li => li.textContent),
      fnLast: md.lastElementChild?.classList.contains("md-footnotes") ?? false,
      leftover: ((md.textContent ?? "").match(/\[\^/g) ?? []).length,
      imageMark: all("a.md-image-link").every(a => a.querySelector(":scope > .md-image-lead:first-child > .md-image-mark:first-child[role=img]") !== null) && all(".md-image-lead").every(l => getComputedStyle(l).whiteSpace === "nowrap" && l.getClientRects().length === 1) && !(md.textContent ?? "").includes("!画面の例"),
      band: all(".md-table-frame").every(f => f.dataset.head === "band" && /gradient/.test(getComputedStyle(f).backgroundImage) &&
        Array.from(f.querySelectorAll("th")).every(th => getComputedStyle(th).backgroundColor === "rgba(0, 0, 0, 0)")),
      // The sheet covers the card it quotes: an opaque color, or an opaque gradient (Bloom).
      sheetOpaque: (() => {
        const css = getComputedStyle(document.getElementById("origSheet")!);
        const alpha = (c: string) => { const m = /\/\s*([\d.]+)\s*\)$/.exec(c) ?? /rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)/.exec(c); return m ? parseFloat(m[1]!) : 1; };
        return alpha(css.backgroundColor) === 1 || (/^linear-gradient/.test(css.backgroundImage) && !/rgba|\//.test(css.backgroundImage));
      })(),
      sheetBg: getComputedStyle(document.getElementById("origSheet")!).backgroundColor,
      quoteLabel: (() => {
        const label = md.querySelector<HTMLElement>("blockquote .orig-md-code-lang")!;
        const code = label.parentElement!.querySelector("code")!;
        return label.getBoundingClientRect().bottom <= code.getBoundingClientRect().top && label.textContent === "sh" &&
          parseFloat(getComputedStyle(label).borderBottomWidth) >= 1;
      })(),
      label: all(".orig-md-code-lang").map(l => l.textContent),
      overflow: Math.max(document.documentElement.scrollWidth - innerWidth, body.scrollWidth - body.clientWidth),
      bad: Array.from(md.querySelectorAll("*")).filter(el => el.matches("script,img,svg,iframe,input,b") ||
        el.getAttributeNames().some(name => /^on/i.test(name))).length,
    };
  });
}

const themes = [{ id: "standard", mode: "dark" }, { id: "standard", mode: "light" }, ...surfaces];
assert.equal(themes.length, 16);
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
  for (const { id, mode } of themes) {
    const label = [id, mode].join(" ");
    await page.goto(server.url.origin + "/?theme=" + id + (id === "standard" ? "&mode=" + mode + "&scheme=cobalt" : ""));
    await page.locator("body[data-ready] #card .bot-chip").click();
    await page.locator("#agentDraft:enabled").waitFor();
    if (!entries.length) {
      await page.fill("#agentDraft", "文字装飾をひととおり見せてください。");
      await page.locator("#agentSend").click();
    }
    await page.locator("#agentFeed .thread-line[data-role=agent] .is-md").waitFor();
    await page.evaluate(() => document.fonts.ready);
    // Resize observations are delivered with the next rendering frame.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const result = await audit(page);
    const detail = label + " " + JSON.stringify(result);
    console.log(phase, label, JSON.stringify({ sizes: result.sizes.map(s => +s.toFixed(3)), code: result.code, details: result.details,
      boxes: result.boxes.length, min: Math.min(...result.ratios.map(r => r.ratio)).toFixed(2) }));
    if (strict) {
      assert.equal(result.design, id, detail);
      assert.equal(result.mode, mode, detail);
      assert.equal(result.overflow, 0, detail);
      assert.equal(result.bad, 0, detail);
      assert.deepEqual(result.tap, [], label + " tap highlight " + JSON.stringify(result.tap));
      // Headings: H1 > H2 > H3 > H4 > body, at most 1.35x the body.
      const [h1, h2, h3, h4] = result.sizes as [number, number, number, number];
      assert(h1 <= 1.35 && h1 > h2 && h2 > h3 && h3 > h4 && h4 > 1, detail);
      assert(h1 - h2 >= .06 && h2 - h3 >= .06 && h3 - h4 >= .05, detail);
      // Text contrast on every element kind we draw.
      for (const r of result.ratios) assert(r.count > 0 && r.ratio >= 4.5, label + " " + JSON.stringify(r));
      // Task list: 5 boxes (4 + 1 inside details), no bullets, no "[x]" left as text.
      assert.equal(result.boxes.length, 5, detail);
      assert.equal(result.leftovers, 0, detail);
      assert(result.disc.every(d => d === "none"), detail);
      for (const b of result.boxes) {
        assert.equal(b.role, "checkbox", detail);
        assert.equal(b.ariaChecked, String(b.checked), detail);
        assert(b.edge >= 3, label + " box edge " + JSON.stringify(b));
        if (b.checked) assert(b.fill >= 3, label + " box fill " + JSON.stringify(b));
      }
      // Code block: language label above and smaller, scroll inside the block, fade only while more remains.
      assert(result.code.labelAbove && result.code.labelSize < 1 && result.code.labelText === "ts", detail);
      assert(result.code.scrollable && result.code.scrolled > 0 && result.code.overflowX === "auto", detail);
      assert.equal(result.code.fadeStart, "end", detail);
      assert.equal(result.code.fadeEnd, "start", detail);
      // <details>: exactly the two well-formed ones, attribute-free, closed, toggling, visible marker.
      assert.equal(result.details.count, 2, detail);
      assert.deepEqual(result.details.attrs, [], detail);
      assert.equal(result.details.firstOpen, false, detail);
      assert.equal(result.details.afterClick, true, detail);
      assert(result.details.marker.every(r => r >= 3), detail);
      assert(result.literal.unclosed && result.literal.img && result.literal.bTag && result.literal.supSub, detail);
      // Other syntax: bare URL, images as links only, footnotes as text, "3." start, alignment,
      // code in a heading, a list and code inside a quote; the reply takes the full feed width.
      const x = result.extras;
      assert(x.bareUrl, detail);
      assert.deepEqual(x.images, ["画面の例", "https://example.org/empty.png"], detail);
      assert.deepEqual(x.footnote, { refs: ["1"], list: ["これが脚注です。回答の末尾にまとまります。"], last: true,
        inline: true, leftover: 1, raised: "super" }, detail);
      assert(x.imageMark && x.quoteLabel && x.band, detail);
      assert.deepEqual(x.ol3, { start: 3, items: 2, marker: "decimal" }, detail);
      assert.deepEqual(x.align, ["left", "center", "right"], detail);
      assert.deepEqual(x.headingCode, ["inline code"], detail);
      assert(x.quoteList && x.quoteCode === 'echo "引用の中のコード"', detail);
      assert(x.wide && x.bubble > .97, detail);
      assert.equal(x.firstNowrap, "nowrap", detail);
      assert.equal(result.autoResume.text, "利用上限が戻ったので自動で再開しました", detail);
      assert(result.autoResume.ratio >= 4.5 && !result.autoResume.english, detail);
      // The 4-column table scrolls inside its frame with a fade; the 3-column ones fit without one.
      assert.deepEqual(x.tableFade, ["end", "start", ["none", "none"]], detail);
    }
    const file = id === "standard" ? `mdp-${phase}-standard-${mode}` : `mdp-${phase}-${id}`;
    if (id === "standard" || id === "onair" || id === "terminal") {
      await shot(page, file + "-1-top.png", "h1");
      await shot(page, file + "-2-tasks-code.png", ".orig-md-codeblock, pre");
      if (strict) {
        await page.evaluate(() => {
          const d = document.querySelector<HTMLDetailsElement>("#agentFeed .is-md details");
          if (d) d.open = true;
        });
      }
      await shot(page, file + "-3-headings-details.png", "hr:nth-last-of-type(3)");
      await shot(page, file + "-3b-footnotes.png", "details:last-of-type");
      await page.evaluate(() => {
        const line = document.querySelector("#agentFeed [data-testid=chat-auto-resume]")!.closest(".thread-recent")!;
        const feed = document.getElementById("agentFeed")!;
        feed.scrollTop += line.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
      });
      writeFileSync(join(shots, file + "-3c-auto-resume.png"), await page.screenshot({ animations: "disabled" }));
    }
    if (strict && themes[0]!.id === id && themes[0]!.mode === mode) {
      // The next poll redraws the feed (a new preview arrives): folds the reader opened and the code
      // they scrolled sideways stay as they were, and the code's edge fade follows the offset. The
      // reply itself did not change, so its row is the same element as before (#568).
      const before = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>("#agentFeed .thread-line[data-role=agent]")!;
        row.dataset.beforeRedraw = "1";
        const folds = Array.from(row.querySelectorAll("details"));
        folds.forEach((d, i) => { d.open = i === 1; });
        const pre = row.querySelector<HTMLElement>("pre.md-scroll")!;
        pre.scrollLeft = 120;
        pre.dispatchEvent(new Event("scroll"));
        return { open: folds.map(d => d.open), left: pre.scrollLeft, fade: pre.closest<HTMLElement>(".md-scroll-frame")!.dataset.overflow };
      });
      chat.lastSaid = "描き直しの確認です。";
      chat.lastActivityAt = Date.now();
      await page.waitForFunction(() => document.getElementById("agentFeed")!.textContent!.includes("描き直しの確認です。"), null, { timeout: 40_000 });
      assert.equal(await page.locator("#agentFeed .thread-line[data-before-redraw]").count(), 1, "the unchanged reply keeps its element");
      const after = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>("#agentFeed .thread-line[data-role=agent]")!;
        const pre = row.querySelector<HTMLElement>("pre.md-scroll")!;
        return { open: Array.from(row.querySelectorAll("details"), d => d.open), left: pre.scrollLeft,
          fade: pre.closest<HTMLElement>(".md-scroll-frame")!.dataset.overflow };
      });
      assert.deepEqual(before, { open: [false, true], left: 120, fade: "both" }, "before redraw");
      assert.deepEqual(after, before, "after redraw " + JSON.stringify(after));
      console.log("redraw keeps folds and scroll", JSON.stringify(after));
    }
    await page.locator("#agentDialog .thread-close").click();
    await page.locator("#agentDialog").waitFor({ state: "hidden" });

    // Card original: same renderer, same look (task boxes, fold, code label, heading steps).
    await page.click('[data-testid="card-original-btn"]');
    await page.locator("#origBackdrop:not([hidden]) #origBody .orig-md details").first().waitFor({ state: "attached" });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const card = await auditCard(page);
    const cardDetail = label + " card " + JSON.stringify(card);
    if (strict) {
      const [h1, h2, h3, h4] = card.sizes as [number, number, number, number];
      assert(h1 <= 1.35 && h1 > h2 && h2 > h3 && h3 > h4 && h4 > 1, cardDetail);
      for (const r of card.ratios) assert(r.ratio >= 4.5, cardDetail);
      assert(card.boxes.length === 5 && card.boxes.every(r => r >= 3), cardDetail);
      assert(card.bullets.every(b => b === "none") && card.leftovers === 0, cardDetail);
      assert.deepEqual(card.details, [[false, "class"], [false, "class"]], cardDetail);
      assert.deepEqual(card.label, ["ts", "sh"], cardDetail);
      assert(card.frames.includes("end") && card.firstNowrap === "nowrap" && card.colMin >= 70, cardDetail);
      assert.deepEqual([card.fnRefs, card.fnList, card.fnLast, card.leftover],
        [["1"], ["これが脚注です。回答の末尾にまとまります。"], true, 1], cardDetail);
      assert(card.imageMark && card.quoteLabel && card.band, cardDetail);
      assert(card.sheetOpaque, label + " card original sheet is see-through: " + card.sheetBg);
      assert.equal(card.overflow, 0, cardDetail);
      assert.equal(card.bad, 0, cardDetail);
      assert.deepEqual(card.tap, [], label + " card tap highlight " + JSON.stringify(card.tap));
    }
    if (id === "standard" || id === "onair" || id === "terminal") {
      await page.evaluate(() => {
        const d = document.querySelector<HTMLDetailsElement>("#origBody .orig-md details");
        if (d) d.open = true;
        document.querySelector("#origBody .orig-md li.md-task, #origBody .orig-md li")!.scrollIntoView({ block: "start" });
      });
      writeFileSync(join(shots, file + "-4-card-original-tasks.png"), await page.screenshot({ animations: "disabled" }));
      await page.evaluate(() => document.querySelector("#origBody .orig-md details")!.scrollIntoView({ block: "center" }));
      writeFileSync(join(shots, file + "-5-card-original-details.png"), await page.screenshot({ animations: "disabled" }));
      await page.evaluate(() => document.querySelector("#origBody .orig-md a.md-image-link")!.scrollIntoView({ block: "start" }));
      writeFileSync(join(shots, file + "-6-card-original-image-table-quote.png"), await page.screenshot({ animations: "disabled" }));
      await page.evaluate(() => document.querySelector("#origBody .orig-md .md-footnotes")!.scrollIntoView({ block: "center" }));
      writeFileSync(join(shots, file + "-7-card-original-footnotes.png"), await page.screenshot({ animations: "disabled" }));
      console.log("shot", file + "-4..7-card-original");
    }
  }
  assert.deepEqual(errors, []);
  console.log(`Chat Markdown polish ${phase}: 16 variants at 390px`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
