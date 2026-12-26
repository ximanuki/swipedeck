// Item #406: the owner's decoration showcase (tests/e2e/fixtures/406-showcase.md), as they checked it on
// an Android phone, in the card original and in a chat reply, with an in-memory runner (no real orca CLI).
// Checks: (1) code blocks and inline code in a monospace face, indents lined up; (2) full-width
// punctuation side by side ("）：", "。（", "：【") with one blank half taken away; (3) a scrolling table
// keeps short cells ("Android アプリ", "iPhone ホーム画面") on one line, up to 17em; (4) the source
// sheet's link list repeats no link from the text and shows no "dispatch:" bookkeeping, in the text's
// face; (5) the same in a chat bubble. Screenshots: standard dark / light, terminal, onair at 390px.
// SWIPEDECK_MD_SHOWCASE_PHASE=before only captures screenshots (no assertions).
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const phase = process.env.SWIPEDECK_MD_SHOWCASE_PHASE === "before" ? "before" : "after";
const strict = phase === "after";
const shots = resolve(process.env.SWIPEDECK_MD_SHOWCASE_SHOTS_DIR || join(import.meta.dir, "../../.jade/md-showcase-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "md-showcase-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

const showcase = readFileSync(join(import.meta.dir, "fixtures/406-showcase.md"), "utf8");
const agent = "Forge";
const entries: RawAgentReadEntry[] = [];
const chat = { id: "showcase", title: "原文の表示", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" };
const item = {
  number: 406, status: "needs-you", title: "装飾をたくさん使った原文の表示で、崩れているところはありますか？", owner: { name: agent }, chat,
  question: { eventId: "review", text: showcase },
  // The repository link is also in the text; the PR is not. Orca's dispatch notes carry no address.
  links: [
    { kind: "link", title: "公開リポジトリ", url: "https://github.com/ximanuki/swipedeck" },
    { kind: "pr", title: "PR #10", url: "https://github.com/ximanuki/swipedeck-oss/pull/10" },
    { kind: "dispatch", title: "Item #406: SWIPEDECK チャット欄の Markdown 表示対応実装＆テスト" },
    { kind: "dispatch", title: "Item #406 本番反映: チャットMarkdown を公開OSS main＋手元本番へ同期" },
    // A record with no address that is not a dispatch note stays in the list, as text.
    { kind: "file", ref: "docs/SPEC.md" },
  ],
};
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "orca", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"), publicUrl: null, inboxStorePath: null, lexiconPath: null,
  historyStorePath: null, chatAttachmentsDir: join(tmp, "uploads"), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: [{ id: "forge", name: agent, paused: false, chats: { count: 1 } }] });
      case "bot chats": return ok({ bot: agent, chats: [chat] });
      case "bot item": return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      case "agent read": return ok({ orcaSessionId: chat.id, state: "done", kind: "chat", entries });
      case "agent send": {
        const text = args.find(a => a.startsWith("--text="))!.slice(7);
        entries.push({ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: showcase });
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

/** Measures one rendered Markdown body (the card original or a chat bubble). Self-contained. */
async function auditMd(sel: string) {
  const root = document.querySelector<HTMLElement>(sel)!;
  const all = (s: string) => Array.from(root.querySelectorAll<HTMLElement>(s));
  const em = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
  const fontOf = (el: Element) => { const cs = getComputedStyle(el); return `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; };
  const ctx = document.createElement("canvas").getContext("2d")!;
  // Text node + offset for a character offset in an element's text.
  const at = (el: Element, offset: number): [Node, number] => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = (n.nodeValue ?? "").length;
      if (offset < len) return [n, offset];
      offset -= len;
    }
    throw new Error("offset out of range");
  };
  const range = (el: Element, from: number, to: number) => {
    const r = document.createRange();
    r.setStart(...at(el, from));
    const [endNode, endOffset] = at(el, to - 1);
    r.setEnd(endNode, endOffset + 1);
    return r;
  };
  const lines = (el: Element) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return new Set(Array.from(r.getClientRects()).filter(b => b.width > 0).map(b => Math.round(b.top))).size;
  };

  // (1) Code: equal advance for i, M and space, in every code element; indents line up.
  const codes = all("pre code, code");
  // A face that fails to load (the no-hud run) rejects here; the fallback is what gets measured.
  await Promise.allSettled(codes.map(c => document.fonts.load(fontOf(c), "iM ")));
  const mono = codes.map(c => {
    ctx.font = fontOf(c);
    const w = ["iiiiiiiiii", "MMMMMMMMMM", "          "].map(t => ctx.measureText(t).width);
    return { family: getComputedStyle(c).fontFamily.split(",")[0], ok: Math.max(...w) - Math.min(...w) < 0.6, w };
  });
  const ts = all("pre code").find(c => (c.textContent ?? "").includes("export function renderMarkdown"))!;
  const src = ts.textContent ?? "";
  const xExport = range(ts, src.indexOf("export"), src.indexOf("export") + 1).getBoundingClientRect();
  const xReturn = range(ts, src.indexOf("return"), src.indexOf("return") + 1).getBoundingClientRect();
  const indent = (xReturn.left - xExport.left) / xExport.width;

  // (2) Punctuation pairs: width of the two marks, in em of their text.
  const pair = (needle: string, where = "p, li"): number | "split" => {
    const host = all(where).find(el => (el.textContent ?? "").includes(needle));
    if (!host) return -1;
    const i = (host.textContent ?? "").indexOf(needle);
    // A pair may break across lines in a narrow bubble: take the extent on each line and add those up
    // (the rects also hold the wrapping span's own box, so the same line is merged, not summed).
    const perLine = new Map<number, { left: number; right: number }>();
    for (const r of Array.from(range(host, i, i + 2).getClientRects())) {
      if (!r.width) continue;
      const key = Math.round(r.top + r.height / 2);
      const line = [...perLine.keys()].find(k => Math.abs(k - key) < r.height / 2);
      const seen = line === undefined ? undefined : perLine.get(line);
      if (seen) { seen.left = Math.min(seen.left, r.left); seen.right = Math.max(seen.right, r.right); }
      else perLine.set(key, { left: r.left, right: r.right });
    }
    // Split across a line break, each mark sits alone at the line end / start: nothing doubles there.
    if (perLine.size > 1) return "split";
    const width = [...perLine.values()].reduce((sum, l) => sum + l.right - l.left, 0);
    return +(width / em(host)).toFixed(3);
  };
  const pairs = { "）：": pair("）："), "。（": pair("。（"), "：【": pair("：【") };
  // A heading is set tight: the bracket after a letter loses its outer half ("ケース（原文").
  const headingPair = pair("ス（", "h1");

  // Ink of every trimmed mark against its neighbour: no glyph runs into the next one.
  const overlaps: string[] = [];
  for (const span of all(".md-yaku-end, .md-yaku-start")) {
    const end = span.classList.contains("md-yaku-end");
    const host = span.closest("p, li, th, td, h1, h2, h3, h4, h5, h6, blockquote, summary") ?? root;
    const text = host.textContent ?? "";
    const before = document.createRange();
    before.setStart(host, 0);
    before.setEndBefore(span);
    const i = before.toString().length;
    const j = end ? i + 1 : i - 1;
    if (j < 0 || j >= text.length) continue;
    const [a, b] = end ? [i, j] : [j, i];
    const inkOf = (k: number) => {
      const [node, offset] = at(host, k);
      const r = document.createRange();
      r.setStart(node, offset);
      r.setEnd(node, offset + 1);
      const box = Array.from(r.getClientRects()).pop() ?? r.getBoundingClientRect();
      ctx.font = fontOf(node.parentElement!);
      const m = ctx.measureText(text[k]!);
      return { l: box.left - m.actualBoundingBoxLeft, r: box.left + m.actualBoundingBoxRight, top: box.top, h: box.height };
    };
    const A = inkOf(a), B = inkOf(b);
    if (Math.abs(A.top - B.top) > A.h / 2) continue;
    const gap = (B.l - A.r) / em(host);
    if (gap < -0.02) overlaps.push(text[a]! + text[b]! + ":" + gap.toFixed(2));
  }

  // A code frame fades its end only when code is really hidden (not just its end padding).
  const codeFade = all(".md-scroll-frame").filter(f => !f.classList.contains("md-table-frame")).flatMap(f => {
    const scroller = f.querySelector<HTMLElement>("pre") ?? f;
    const code = scroller.querySelector("code");
    if (!code) return [];
    const shown = code.getBoundingClientRect().right <= scroller.getBoundingClientRect().right + 0.5;
    return shown === (f.dataset.overflow === "none") ? [] : [(code.textContent ?? "").slice(0, 12) + ":" + f.dataset.overflow];
  });

  // (3) The wide table: short cells on one line, every cell box at most the cap (17em), the frame scrolls.
  const frame = all(".md-table-frame").find(f => (f.textContent ?? "").includes("Android アプリ"))!;
  // Before the fix there is no cell box; the cells themselves are measured then (the shots only).
  const boxes = Array.from(frame.querySelectorAll<HTMLElement>(frame.querySelector(".md-cell") ? ".md-cell" : "th, td"));
  const cell = (text: string) => boxes.find(b => b.textContent === text)!;
  const rows = Array.from(frame.querySelectorAll("tr")).map(tr => tr.getBoundingClientRect().height);
  const table = {
    cap: parseFloat(getComputedStyle(boxes[0]!).maxWidth) / em(boxes[0]!) || 0,
    // Every row holds one line here, so every row is as tall as the others.
    rowSpread: +(Math.max(...rows) / Math.min(...rows)).toFixed(3),
    natural: +Math.max(...boxes.map(b => { b.style.maxWidth = "none"; const w = b.getBoundingClientRect().width / em(b); b.style.maxWidth = ""; return w; })).toFixed(2),
    oneLine: ["環境", "新着カード", "チャット新着", "タップで直行", "Android アプリ", "iPhone ホーム画面", "PC ブラウザ"].filter(t => lines(cell(t)) !== 1),
    widest: Math.max(...boxes.map(b => b.getBoundingClientRect().width / em(b))),
    overflow: frame.dataset.overflow,
    boxes: boxes.length,
    // Only the table that cannot fit by wrapping switches to the one-line cells.
    wide: [frame, ...all(".md-table-frame").filter(f => f !== frame)].map(f => (f.dataset.wide ?? "-") + ":" + f.dataset.overflow).join(" "),
  };
  // A tap on a phone never paints the browser's own colored highlight (Android's light blue).
  const tap = [".md-yaku-start", ".md-yaku-end", ".md-cell", "a", "th", "td", "code", "pre", "summary"].flatMap(sel => {
    const el = root.querySelector(sel);
    const color = el ? getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") : "rgba(0, 0, 0, 0)";
    return color === "rgba(0, 0, 0, 0)" ? [] : [sel + "=" + color];
  });
  return { mono, indent: +indent.toFixed(3), pairs, headingPair, overlaps, codeFade, table, tap, text: root.textContent ?? "" };
}

/** Scrolls the wide table to its end (as a script, then by wheel) and checks the last column shows. */
async function reachEnd(page: Page, scope: string) {
  const scroller = page.locator(scope + " .md-table-frame[data-wide] .md-scroll").first();
  await scroller.scrollIntoViewIfNeeded();
  const read = () => scroller.evaluate((el: HTMLElement) => {
    const last = el.querySelector("tr:last-child > :last-child")!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { left: Math.round(el.scrollLeft), max: el.scrollWidth - el.clientWidth, lastShown: last.right <= box.right + 1, overflow: (el.parentElement as HTMLElement).dataset.overflow };
  });
  await scroller.evaluate(async (el: HTMLElement) => {
    el.scrollLeft = el.scrollWidth;
    el.dispatchEvent(new Event("scroll"));
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const script = await read();
  await scroller.evaluate((el: HTMLElement) => { el.scrollLeft = 0; el.dispatchEvent(new Event("scroll")); });
  const box = (await scroller.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let k = 0; k < 16; k++) await page.mouse.wheel(150, 0);
  await page.waitForTimeout(250);
  await frames(page);
  const wheel = await read();
  return { script, wheel };
}

function checkReach(where: string, r: Awaited<ReturnType<typeof reachEnd>>) {
  for (const [how, x] of Object.entries(r)) {
    assert(x.max > 20 && x.left >= x.max - 1 && x.lastShown && x.overflow === "start", `${where} wide table end (${how}) ${JSON.stringify(x)}`);
  }
}

const themes = [{ id: "standard", mode: "dark" }, { id: "standard", mode: "light" }, ...surfaces];
const shotThemes = new Set(["standard dark", "standard light", "terminal", "onair"]);
const label = (t: { id: string; mode?: string }) => t.id === "standard" ? "standard " + t.mode : t.id;
const urlOf = (t: { id: string; mode?: string }) => server.url.origin + "/?theme=" + t.id + (t.id === "standard" ? "&mode=" + t.mode + "&scheme=cobalt" : "");

async function frames(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => 0, () => 0));
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function openOriginal(page: Page) {
  await page.click('body[data-ready] [data-testid="card-original-btn"]');
  await page.locator("#origBackdrop:not([hidden]) #origBody .orig-md pre").first().waitFor();
  await frames(page);
}

async function closeOriginal(page: Page) {
  await page.keyboard.press("Escape");
  await page.locator("#origBackdrop").waitFor({ state: "hidden" });
}

/** Scrolls `sel` (inside `scroller`) near the top and saves an @2x PNG. */
async function shot(page: Page, file: string, scroller: string, sel: string, index = 0) {
  await page.evaluate(([scroller, sel, index]) => {
    const box = document.querySelector<HTMLElement>(scroller as string)!;
    const el = box.querySelectorAll(sel as string)[index as number]!;
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  }, [scroller, sel, index]);
  writeFileSync(join(shots, file), await page.screenshot({ animations: "disabled" }));
}

function check(where: string, r: Awaited<ReturnType<typeof auditMd>>) {
  const detail = where + " " + JSON.stringify({ ...r, text: undefined });
  assert(r.mono.length >= 6 && r.mono.every(m => m.ok), detail + " code is not monospace");
  assert(Math.abs(r.indent - 2) < 0.05, detail + " indent");
  for (const [pair, width] of Object.entries(r.pairs)) {
    assert(width === "split" || (width > 1.4 && width < 1.6), `${detail} pair ${pair} = ${width}em`);
  }
  assert(Object.values(r.pairs).filter(w => w !== "split").length >= 2, detail + " too few pairs on one line");
  assert(typeof r.headingPair === "number" && r.headingPair > 1.4 && r.headingPair < 1.6, `${detail} heading ス（ = ${r.headingPair}em`);
  assert.deepEqual(r.overlaps, [], detail + " glyphs run into each other");
  assert.deepEqual(r.codeFade, [], detail + " code frame fades with nothing hidden");
  assert.deepEqual(r.tap, [], detail + " tap highlight");
  assert.deepEqual(r.table.oneLine, [], detail + " cells broken inside a word");
  assert(r.table.cap >= 16.99 && r.table.widest <= r.table.cap + 0.05 && r.table.boxes === 32 && r.table.overflow === "end", detail + " table");
  assert(r.table.rowSpread < 1.15, detail + " table rows of different heights");
  assert.equal(r.table.wide, "1:end -:none", detail + " wide tables");
  for (const piece of ["幅の広い表（横にスクロールします）：", "Android アプリ", "iPhone ホーム画面", "（注）本番は夜に反映します。"]) {
    assert(r.text.includes(piece), detail + " lost " + piece);
  }
}

const errors: string[] = [];
let browser: Browser | undefined;
try {
  // Only this phase's shots are replaced, so the before and after sets sit side by side.
  mkdirSync(shots, { recursive: true });
  for (const name of readdirSync(shots)) if (name.startsWith("mds-" + phase + "-")) rmSync(join(shots, name));
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 852 }, deviceScaleFactor: 2, locale: "ja-JP",
    isMobile: true, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce",
  });
  page.on("pageerror", error => errors.push(error.message));
  // Error events that are not thrown (a ResizeObserver loop) never reach pageerror: collect them too.
  await page.addInitScript(() => {
    (window as any).__mdErrors = [] as string[];
    addEventListener("error", e => (window as any).__mdErrors.push(String((e as ErrorEvent).message)));
  });
  const windowErrors = async (where: string) => {
    const seen = await page.evaluate(() => (window as any).__mdErrors.splice(0) as string[]);
    for (const m of seen) errors.push(where + ": " + m);
  };
  page.on("dialog", dialog => { errors.push("dialog: " + dialog.message()); void dialog.dismiss(); });

  for (const theme of themes) {
    const name = label(theme);
    const file = "mds-" + phase + "-" + name.replace(" ", "-");
    await page.goto(urlOf(theme));
    // The card original.
    await openOriginal(page);
    const orig = await page.evaluate(auditMd, "#origBody .orig-md");
    const links = await page.evaluate(() => {
      const list = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="orig-links"] li'));
      const body = document.querySelector<HTMLElement>("#origBody .orig-md")!;
      return { items: list.map(li => li.textContent), sameFace: list.every(li => getComputedStyle(li).fontFamily === getComputedStyle(body).fontFamily) };
    });
    console.log(phase, name, "original", JSON.stringify({ mono: orig.mono[0], indent: orig.indent, pairs: orig.pairs, table: orig.table, links }));
    if (strict) {
      check(name + " original", orig);
      assert.deepEqual(links.items, ["PR #10", "file: docs/SPEC.md"], name + " links " + JSON.stringify(links));
      assert(links.sameFace, name + " link list face");
    }
    if (shotThemes.has(name)) {
      await shot(page, file + "-1-original-top.png", "#origBody", ".orig-md h1, .orig-md h2");
      await shot(page, file + "-2-original-table.png", "#origBody", ".md-table-frame", 1);
    }
    // The wide table scrolls all the way to its last column (every theme).
    if (strict) checkReach(name + " original", await reachEnd(page, "#origBody"));
    else {
      await page.evaluate(() => {
        const wrap = document.querySelectorAll<HTMLElement>("#origBody .md-table-frame .md-scroll")[1]!;
        wrap.scrollLeft = wrap.scrollWidth;
        wrap.dispatchEvent(new Event("scroll"));
      });
    }
    if (shotThemes.has(name)) {
      await shot(page, file + "-3-original-table-end.png", "#origBody", ".md-table-frame", 1);
      await shot(page, file + "-4-original-code.png", "#origBody", ".orig-md blockquote");
      await shot(page, file + "-5-original-links.png", "#origBody", '[data-testid="orig-links"]');
    }
    await windowErrors(name + " original");
    await closeOriginal(page);

    // The same reply in a chat bubble (the first variant sends it; the others reopen the chat).
    if (shotThemes.has(name)) {
      await page.locator("body[data-ready] #card .bot-chip").click();
      await page.locator("#agentDraft:enabled").waitFor();
      if (!entries.length) {
        await page.fill("#agentDraft", "装飾をひととおり見せてください。");
        await page.locator("#agentSend").click();
      }
      await page.locator("#agentFeed .thread-line[data-role=agent] .is-md pre").first().waitFor();
      await frames(page);
      const bubble = await page.evaluate(auditMd, "#agentFeed .thread-line[data-role=agent] .is-md");
      console.log(phase, name, "chat", JSON.stringify({ mono: bubble.mono[0], indent: bubble.indent, pairs: bubble.pairs, table: bubble.table }));
      if (strict) check(name + " chat", bubble);
      await shot(page, file + "-6-chat-table.png", "#agentFeed", ".thread-line[data-role=agent] .md-table-frame", 1);
      if (strict) {
        checkReach(name + " chat", await reachEnd(page, "#agentFeed .thread-line[data-role=agent] .is-md"));
        await shot(page, file + "-6b-chat-table-end.png", "#agentFeed", ".thread-line[data-role=agent] .md-table-frame", 1);
      }
      await shot(page, file + "-7-chat-code.png", "#agentFeed", ".thread-line[data-role=agent] blockquote");
      await windowErrors(name + " chat");
      await page.locator("#agentDialog .thread-close").click();
      await page.locator("#agentDialog").waitFor({ state: "hidden" });
    }
  }

  // A monospaced text face (as on the owner's phone), and SD HUD failing to load:
  // code stays monospace either way, and the text keeps its face.
  for (const variant of ["own-mono", "no-hud"] as const) {
    // A fresh context, so a face cached by the theme runs cannot stand in for the blocked one.
    const context = await browser.newContext({
      viewport: { width: 390, height: 852 }, deviceScaleFactor: 2, locale: "ja-JP",
      isMobile: true, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce",
    });
    const alone = await context.newPage();
    alone.on("pageerror", error => errors.push(variant + ": " + error.message));
    if (variant === "no-hud") await alone.route("**/brand/inconsolata.woff2", route => route.abort());
    await alone.goto(urlOf(themes[0]!));
    if (variant === "own-mono") {
      // The phone shots show the sheet's text with monospaced Latin. Whatever the device resolves,
      // put a monospaced text face under the sheet and check the code and the marks still hold.
      await alone.evaluate(() => document.documentElement.style.setProperty("--font-sans", '"SD mono", "SD Text", monospace'));
    }
    await openOriginal(alone);
    const r = await alone.evaluate(auditMd, "#origBody .orig-md");
    const face = await alone.evaluate(() => getComputedStyle(document.querySelector("#origBody .orig-md p")!).fontFamily);
    const hud = await alone.evaluate(() => Array.from(document.fonts).filter(f => f.family.replace(/"/g, "") === "SD HUD").map(f => f.status));
    console.log(phase, variant, JSON.stringify({ mono: r.mono.map(m => m.family + (m.ok ? "" : "!")).join(" "), indent: r.indent, pairs: r.pairs, face, hud }));
    if (strict) {
      check("standard dark " + variant, r);
      if (variant === "own-mono") assert(face.startsWith('"SD mono"'), face);
      if (variant === "no-hud") assert(hud.length > 0 && !hud.includes("loaded"), "SD HUD still loaded: " + hud.join());
    }
    const file = "mds-" + phase + "-standard-dark-" + variant;
    await shot(alone, file + "-1-original-top.png", "#origBody", ".orig-md h2");
    await shot(alone, file + "-4-original-code.png", "#origBody", ".orig-md blockquote");
    await context.close();
  }
  // Very long text dense with punctuation renders in linear time. Measured in the real DOM (the unit
  // tests' mini DOM inserts in linear time itself). 160,000 characters took 49s with a quadratic pass.
  {
    const entry = join(tmp, "md-entry.ts");
    writeFileSync(entry, `import { renderMarkdownBlock } from ${JSON.stringify(resolve(import.meta.dir, "../../src/client/markdown"))};\n(globalThis as any).renderMarkdownBlock = renderMarkdownBlock;\n`);
    const built = await Bun.build({ entrypoints: [entry], target: "browser" });
    assert(built.success, "bundle markdown.ts: " + built.logs.join("\n"));
    const code = await built.outputs[0]!.text();
    const perf = await browser.newPage();
    const blank = server.url.origin + "/md-perf";
    await perf.route(blank, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><html lang=ja><body></body></html>" }));
    await perf.goto(blank);
    await perf.addScriptTag({ content: code });
    const times = await perf.evaluate(() => {
      const render = (globalThis as any).renderMarkdownBlock as (el: HTMLElement, src: string, o: { chat: boolean }) => void;
      const cases: Record<string, string> = {
        "）：（「 ×40000": "）：（「".repeat(40000),
        "（「 ×80000": "（「".repeat(80000),
        "）。 ×20000": "）。".repeat(20000),
        "prose ×4000": ("本文（注記）。これは「例」、そして【見出し】：説明。\n\n").repeat(4000),
      };
      const out: Record<string, { ms: number; marks: number; same: boolean }> = {};
      for (const [name, src] of Object.entries(cases)) {
        const root = document.createElement("div");
        const t0 = performance.now();
        render(root, src, { chat: false });
        const ms = Math.round(performance.now() - t0);
        out[name] = { ms, marks: root.querySelectorAll(".md-yaku-end, .md-yaku-start").length, same: (root.textContent ?? "") === src.replace(/\n/g, "") };
      }
      return out;
    });
    await perf.close();
    console.log(phase, "long punctuation", JSON.stringify(times));
    if (strict) {
      for (const [name, t] of Object.entries(times)) {
        assert(t.ms < 1500 && t.marks > 1000 && t.same, `long punctuation ${name} ${JSON.stringify(t)}`);
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log(`Markdown showcase ${phase}: ${themes.length} variants at 390px, shots in ${shots}`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
