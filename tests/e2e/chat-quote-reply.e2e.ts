// #414 quote reply: long-press menu, reply bar, quote frame, select mode and keyboard paths.
// Real server and UI; Orca is an in-memory runner only (SWIPEDECK_ORCA_BIN points nowhere).
import "../isolate-data-dir";
import { CHAT_TEXT_MAX } from "../../src/shared/agent-chat";
process.env.TZ = "Asia/Tokyo";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const fixShots = process.env.SWIPEDECK_QR_FIX_SHOTS_DIR ? resolve(process.env.SWIPEDECK_QR_FIX_SHOTS_DIR) : "";
const fixShotThemes = new Set(["standard-dark", "standard-light", "marine", "daily", "dawn", "sky", "night", "onair", "terminal"]);
const shots = resolve(process.env.SWIPEDECK_QR_SHOTS_DIR || join(import.meta.dir, "../../.jade/quote-reply-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "chat-quote-reply-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
const agent = "Azara";
const botId = "azara-bot";
const C1 = digest("orca", botId, agent, "chat-c1");
const C2 = digest("orca", botId, agent, "chat-c2");
const JST = 9 * 3600_000;
const jstNow = new Date(Date.now() + JST);
const yesterdayAt = (h: number, m: number) =>
  Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate() - 1, h, m) - JST;
const M1 = "m1-agent-0001";
const M1_TEXT = "LLM-Wikiの自動マージ設定、Forgeへ依頼済みです。";
const XSS = "xss-agent-001";
const XSS_TEXT = '<img src=x onerror="window.__pwn=1"><script>window.__pwn=2</script>';
const JSLINK = "jslink-agent1";
const LINK = "link-agent-01";
const LONG = "long-agent-01";
const LONG_TEXT = "".padEnd(CHAT_TEXT_MAX, "とても長い説明文です。");
const OWNER_OLD = "owner-old-001";
const ATT_ONLY = "att-only-0001";
// Short bubbles (narrower than the copy's width floor): an owner's "OK" and an agent's lone link.
const SHORT_OK = "short-ok-0001";
const LINK_ONLY = "link-only-001";
const LAST = "last-agent-01";
const ATT_ID = "0123456789abcdef0123456789abcdef";
// Long Markdown (heading, paragraphs, list, code, table, quote) and a long right-to-left message.
const MD_LONG = "md-long-agent";
const MD_LONG_TEXT = Array.from({ length: 3 }, (_, i) => [
  `## 手順 ${i + 1}`,
  "設定を確認してから、変更を小さく分けて進めます。途中で止まっても戻れるように、各段階で `log` に結果を記録します。",
  "- 最初に現在の値を控える\n- 次に新しい値を試す\n- 最後に結果を比べる",
  "```ts\nconst step = " + (i + 1) + ";\nconsole.log(step);\n```",
  "| 項目 | 値 |\n| --- | --- |\n| 速さ | 速い |\n| 安定 | 高い |",
  "> 補足: 戻す手順も同じ順で書いておきます。",
  "以上で一区切りです。次の段階に進む前に、記録を見直します。",
].join("\n\n")).join("\n\n");
const RTL = "rtl-agent-001";
const RTL_TEXT = "مرحبا، هذا نص تجريبي طويل يُكتب من اليمين إلى اليسار لاختبار العرض. ".repeat(24);

const row = (id: string, role: "owner" | "agent", text: string, at: number, extra: Record<string, unknown> = {}) => ({
  id, agent, channel: C1, title: "Home", source: "orca", role, status: "received", text, at,
  ...(role === "owner" ? { transport: "agent" } : {}), ...extra,
});
const seed = [
  ...Array.from({ length: 24 }, (_, i) => row(`filler-${String(i).padStart(4, "0")}`, i % 2 ? "agent" : "owner", `メモ ${i + 1}: 進捗の共有です。`, yesterdayAt(7, i))),
  row(SHORT_OK, "owner", "OK", yesterdayAt(7, 24)),
  row(LINK_ONLY, "agent", "[ガイド](https://example.org/guide)", yesterdayAt(7, 25)),
  row(MD_LONG, "agent", MD_LONG_TEXT, yesterdayAt(7, 30)),
  row(RTL, "agent", RTL_TEXT, yesterdayAt(7, 35)),
  row(LINK, "agent", "参考は [ガイド](https://example.org/guide) です。", yesterdayAt(7, 40)),
  row(XSS, "agent", XSS_TEXT, yesterdayAt(7, 50)),
  row(JSLINK, "agent", "[click](javascript:alert(1))", yesterdayAt(7, 55)),
  row(LONG, "agent", LONG_TEXT, yesterdayAt(8, 0)),
  row(OWNER_OLD, "owner", "オーナーの過去発言です", yesterdayAt(8, 10)),
  row(ATT_ONLY, "agent", "", yesterdayAt(8, 20), {
    attachments: [{ id: ATT_ID, name: "memo.md", mime: "text/markdown", kind: "text", size: 12, url: `/api/agent/attachment/${ATT_ID}` }],
  }),
  row(M1, "agent", M1_TEXT, yesterdayAt(8, 30)),
  row(LAST, "agent", "SWIPEDECKチャットのMarkdown表示も別件でForgeへ依頼しました！", yesterdayAt(8, 31)),
  { ...row("c2-agent-0001", "agent", "別チャンネルの発言", yesterdayAt(8, 0)), channel: C2, title: "Side" },
];
writeFileSync(join(tmp, "history.json.messages"), JSON.stringify({ v: 1, rows: seed }) + "\n");

const entries: RawAgentReadEntry[] = [];
const sentWires: string[] = [];
const chats = [
  { id: "chat-c1", title: "Home", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" },
  { id: "chat-c2", title: "Side", home: false, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" },
];
const item = {
  number: 414, status: "needs-you", title: "引用リプライの確認", owner: { name: agent }, chat: chats[0],
  question: { eventId: "quote", text: "引用リプライを試しますか？" },
};
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "orca", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"), publicUrl: null, inboxStorePath: null, lexiconPath: null,
  historyStorePath: join(tmp, "history.json"), chatAttachmentsDir: join(tmp, "uploads"), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: [{ id: botId, name: agent, paused: false, chats: { count: 2 } }] });
      case "bot chats": return ok({ bot: agent, chats });
      case "bot item": return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      case "agent read": return ok({ orcaSessionId: args[2], state: "done", kind: "chat", entries: args[2] === "chat-c1" ? entries : [] });
      case "agent send": {
        const text = args.find((a) => a.startsWith("--text="))!.slice(7);
        sentWires.push(text);
        chats[0]!.lastAsked = text.replace(/\n+/g, " ");
        chats[0]!.lastActivityAt = Date.now();
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const results: string[] = [];
const pass = (id: string, detail = "") => { results.push(`PASS ${id}${detail ? " " + detail : ""}`); console.log(`PASS ${id}${detail ? " " + detail : ""}`); };
const menuOpen = (page: Page) => page.evaluate(() => !document.getElementById("agentMsgMenu")!.hidden);
const menuItems = (page: Page) => page.evaluate(() =>
  Array.from(document.querySelectorAll<HTMLElement>("#agentMsgMenu [role=menuitem]")).map((b) => b.dataset.action!));
const rowSel = (id: string) => `#agentFeed .thread-line[data-msg-id="${id}"]`;

async function openChat(page: Page, url = "/?theme=standard&mode=dark&scheme=cobalt") {
  await page.goto(server.url.origin + url);
  await page.locator("body[data-ready] #card .bot-chip").click();
  await page.locator("#agentDraft:enabled").waitFor();
  await page.locator(rowSel(M1)).waitFor();
  await page.evaluate(() => document.fonts.ready);
}
/** Scrolls the feed so the row's copy is in the middle, then waits past the scroll-quiet window. */
async function center(page: Page, id: string, edge: "center" | "start" = "center") {
  await page.evaluate(({ sel, edge }) => {
    const feed = document.getElementById("agentFeed")!;
    const el = (document.querySelector(sel + " .thread-copy") ?? document.querySelector(sel)) as HTMLElement;
    const f = feed.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    feed.scrollTop += edge === "start" ? r.top - f.top - 12 : r.top - f.top - (feed.clientHeight - Math.min(r.height, feed.clientHeight)) / 2;
  }, { sel: rowSel(id), edge });
  await page.waitForTimeout(220);
}
async function pointIn(page: Page, id: string, part = ".thread-copy") {
  // A quoted bubble's frame is a button; press its words instead.
  if (part === ".thread-copy" && await page.locator(rowSel(id) + " .thread-copy-text").count()) part = ".thread-copy-text";
  const box = (await page.locator(rowSel(id) + " " + part).first().boundingBox())!;
  const feed = (await page.locator("#agentFeed").boundingBox())!;
  const top = Math.max(box.y, feed.y) + 4;
  const bottom = Math.min(box.y + box.height, feed.y + feed.height) - 4;
  return { x: box.x + Math.min(30, box.width / 2), y: (top + bottom) / 2 };
}
async function touch(cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Array<{ x: number; y: number }>) {
  await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ ...p, id: i })) });
}
async function hold(page: Page, cdp: CDPSession, at: { x: number; y: number }, ms: number) {
  await touch(cdp, "touchStart", [at]);
  await page.waitForTimeout(ms);
  await touch(cdp, "touchEnd", []);
}
async function tap(page: Page, cdp: CDPSession, at: { x: number; y: number }) {
  await hold(page, cdp, at, 40);
  await page.waitForTimeout(80);
}
async function longPressRow(page: Page, cdp: CDPSession, id: string, part = ".thread-copy") {
  await center(page, id);
  await hold(page, cdp, await pointIn(page, id, part), 470);
  await page.waitForTimeout(60);
}
async function openViaTrigger(page: Page, id: string) {
  await page.evaluate((sel) => (document.querySelector(sel + " .thread-actions-trigger") as HTMLButtonElement).click(), rowSel(id));
  await page.waitForFunction(() => !document.getElementById("agentMsgMenu")!.hidden);
}
async function chooseMenu(page: Page, action: "reply" | "copy" | "copyLink" | "select") {
  await page.evaluate((a) => (document.querySelector(`#agentMsgMenu [data-action="${a}"]`) as HTMLButtonElement).click(), action);
}
async function replyTo(page: Page, id: string) {
  await openViaTrigger(page, id);
  await chooseMenu(page, "reply");
  await page.locator("#agentReplyBar:not([hidden])").waitFor();
}
async function sendDraft(page: Page, text: string) {
  await page.fill("#agentDraft", text);
  await page.evaluate(() => document.getElementById("agentSend")!.click());
}
async function menuRect(page: Page) {
  return page.evaluate(() => {
    const r = document.getElementById("agentMsgMenu")!.getBoundingClientRect();
    const vv = window.visualViewport!;
    const d = document.getElementById("agentDialog")!.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, vw: vv.width, vh: vv.height, vx: vv.offsetLeft, vy: vv.offsetTop, d: { l: d.left, t: d.top, r: d.right, b: d.bottom } };
  });
}
/**
 * The vertical card (owner request after #414 review): rows stacked top to bottom with the icon
 * left of the words, 48px or taller, a hairline only between Reply and the copy / select group,
 * and the dim cut exactly to the visible part of the pressed bubble.
 */
async function cardShape(page: Page, id: string) {
  return page.evaluate((sel) => {
    const menu = document.getElementById("agentMsgMenu")!;
    const m = menu.getBoundingClientRect();
    const items = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]"));
    const boxes = items.map((b) => b.getBoundingClientRect());
    const iconLeft = items.every((b) => {
      const ico = b.querySelector("svg")!.getBoundingClientRect();
      const words = b.querySelector("span")!.getBoundingClientRect();
      return ico.right <= words.left && Math.abs((ico.top + ico.bottom) / 2 - (words.top + words.bottom) / 2) < 3;
    });
    const stacked = boxes.every((r, i) => i === 0 || (r.top >= boxes[i - 1]!.bottom - 0.5 && Math.abs(r.left - boxes[0]!.left) < 0.5));
    const rules = items.map((b) => getComputedStyle(b, "::before").content !== "none" && getComputedStyle(b, "::before").height === "1px");
    const row = document.querySelector<HTMLElement>(sel)!;
    const copy = row.querySelector<HTMLElement>(".thread-copy")!;
    const c = copy.getBoundingClientRect();
    const feed = document.getElementById("agentFeed")!;
    const f = feed.getBoundingClientRect();
    const feedTop = f.top + feed.clientTop;
    // A bubble cut by the header is previewed from its first line, at least 10px under the header.
    const redrawnTop = c.top < feedTop - 0.5;
    const previewEl = document.querySelector<HTMLElement>(".chat-msg-preview")!;
    const previewed = !previewEl.hidden;
    const pv = previewEl.getBoundingClientRect();
    const seenTop = Math.max(c.top, feedTop);
    const seenBottom = Math.min(c.bottom, f.top + feed.clientTop + feed.clientHeight);
    const scrim = document.querySelector<HTMLElement>(".chat-msg-scrim")!;
    const h = scrim.getBoundingClientRect();
    const dialog = document.getElementById("agentDialog")!;
    const d = dialog.getBoundingClientRect();
    const sheet = Math.min(d.bottom, visualViewport!.height) - Math.max(d.top, 0);
    // A bubble taller than ~42% of the sheet is brought forward from its top only and fades out.
    const capped = scrim.hasAttribute("data-capped");
    // Shown where it is (whole), or previewed: the copy fills the cut-out, its side margin (16-18px)
    // or more away from the header.
    const holeY = previewed
      ? Math.abs(pv.top - h.top) < 0.5 && Math.abs(pv.bottom - h.bottom) < 0.5 && h.top >= feedTop + 15.5
      : Math.abs(h.top - seenTop) < 1 && Math.abs(h.bottom - seenBottom) < 1;
    const hole = !scrim.hidden && Math.abs(h.left - c.left) < 1 && Math.abs(h.right - c.right) < 1 &&
      holeY && getComputedStyle(scrim).boxShadow.includes("rgba");
    const side = menu.dataset.side!;
    const coversBubble = m.bottom > h.top && m.top < h.bottom && m.right > h.left && m.left < h.right;
    // The dim reaches the whole screen: the dialog's backdrop (app header, page) takes the same veil.
    const veil = getComputedStyle(dialog, "::backdrop").backgroundImage;
    const lift = (getComputedStyle(scrim).boxShadow.match(/rgba?\(/g) ?? []).length;
    const gaps = boxes.slice(1).map((r, i) => Math.round(r.top - boxes[i]!.bottom));
    const meta = row.querySelector<HTMLElement>(".thread-meta");
    const contentBottom = Math.max(c.bottom, ...Array.from(row.children)
      .filter((el) => el !== copy && !el.classList.contains("thread-meta")).map((el) => el.getBoundingClientRect().bottom));
    const icons = items.map((b) => Math.round(b.querySelector("svg")!.getBoundingClientRect().width));
    // The lift rim drawn outside the bubble (dark themes): the card lines up with its outer edge.
    const rim = parseFloat(getComputedStyle(dialog).getPropertyValue("--menu-rim")) || 0;
    const sc = getComputedStyle(scrim);
    const cc = getComputedStyle(copy);
    const coverEl = document.querySelector<HTMLElement>(".chat-msg-cover")!;
    const cr = coverEl.getBoundingClientRect();
    const ds = getComputedStyle(dialog);
    const alphas = (shadow: string) => Array.from(shadow.matchAll(/rgba\([^)]*,\s*([\d.]+)\)/g)).map((x) => Number(x[1]));
    return {
      side, stacked, iconLeft, rules, hole, coversBubble, capped, veil, lift, gaps, icons, sheet: Math.round(sheet), holeH: Math.round(h.height),
      menuOpen: dialog.dataset.menuOpen, overlap: menu.hasAttribute("data-overlap"),
      redrawnTop, redrawnAttr: scrim.hasAttribute("data-redrawn-top"), holeTop: h.top, feedTop, holeRadius: getComputedStyle(scrim).borderTopLeftRadius,
      metaHidden: meta ? getComputedStyle(meta).visibility === "hidden" : null, contentBottom, menuLeft: m.left, bubbleLeft: c.left, bubbleRight: c.right, menuRight: m.right,
      // The card to the bubble (or its attachments), the same on either side.
      cardGap: side === "below" ? m.top - contentBottom : side === "above" ? c.top - m.bottom : null,
      heights: boxes.map((r) => Math.round(r.height)), widths: boxes.map((r) => Math.round(r.width)),
      menuTop: m.top, rowBottom: row.getBoundingClientRect().bottom, bubbleTop: c.top, menuBottom: m.bottom,
      radius: getComputedStyle(menu).borderTopLeftRadius,
      rim,
      // A capped box keeps all four of the bubble's corners.
      scrimRadii: [sc.borderTopLeftRadius, sc.borderTopRightRadius, sc.borderBottomRightRadius, sc.borderBottomLeftRadius],
      bubbleRadii: [cc.borderTopLeftRadius, cc.borderTopRightRadius, cc.borderBottomRightRadius, cc.borderBottomLeftRadius],
      cover: { hidden: coverEl.hidden, top: cr.top, bottom: cr.bottom, left: cr.left, right: cr.right },
      holeBottom: h.bottom, seenBottom,
      // Card to the brought-forward box's visible edge (rim included).
      boxGap: side === "below" ? m.top - (h.bottom + rim) : side === "above" ? (h.top - rim) - m.bottom : null,
      // The sheet's own edge goes clear while open, so one dim covers it with the rest of the screen.
      edge: { border: ds.borderTopColor, clip: ds.backgroundClip, shadow: ds.boxShadow },
      menuShadowMax: Math.max(0, ...alphas(getComputedStyle(menu).boxShadow)),
      mode: document.documentElement.dataset.mode ?? "",
      lineH: parseFloat(cc.lineHeight),
      previewed,
      // The line the eye sees under the feed: the top of the composer's content (or the bar over it).
      composerTop: (() => {
        for (let el = feed.nextElementSibling; el; el = el.nextElementSibling) {
          const r = el.getBoundingClientRect();
          const es = getComputedStyle(el);
          if (r.height > 0 && r.top >= f.top + feed.clientTop + feed.clientHeight - 1) return r.top + parseFloat(es.borderTopWidth) + parseFloat(es.paddingTop);
        }
        return null;
      })(),
      // The copy, from the message's first words; whole when it fits, else cut between two lines
      // with the same space under the last line as over the first, and only the last line faded.
      preview: (() => {
        if (!previewed) return null;
        const text = previewEl.querySelector<HTMLElement>(":scope > .chat-msg-preview-copy")!;
        const ps = getComputedStyle(previewEl);
        const inner = text.getBoundingClientRect();
        const range = document.createRange();
        const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        const rects: DOMRect[] = [];
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          range.selectNodeContents(t);
          rects.push(...Array.from(range.getClientRects()).filter((r) => r.height > 0 && r.width > 0));
        }
        const shown = rects.filter((r) => r.bottom <= inner.bottom + 0.5);
        const sliced = rects.filter((r) => r.top < inner.bottom - 0.5 && r.bottom > inner.bottom + 0.5).length;
        const first = Math.min(...rects.map((r) => r.top));
        const last = Math.max(...shown.map((r) => r.bottom));
        const norm = (v: string | null) => (v ?? "").replace(/\s+/g, "");
        return {
          head: norm(text.textContent).slice(0, 12) === norm(copy.textContent).slice(0, 12),
          cut: text.hasAttribute("data-cut"),
          mask: ps.maskImage !== "none" || getComputedStyle(text).maskImage !== "none",
          fade: parseFloat(getComputedStyle(text).getPropertyValue("--menu-fade")) || 0,
          sliced,
          spaceTop: first - pv.top,
          spaceBottom: pv.bottom - last,
          bg: ps.backgroundImage,
        };
      })(),
    };
  }, rowSel(id));
}
async function screenshot(page: Page, file: string) {
  const png = await page.screenshot({ animations: "disabled" });
  const { width, height } = page.viewportSize()!;
  assert.equal(png.readUInt32BE(16), width * 2);
  assert.equal(png.readUInt32BE(20), height * 2);
  writeFileSync(join(shots, file), png);
  console.log("shot", file, width * 2, height * 2);
}
async function lastRequestBody(page: Page, run: () => Promise<void>) {
  const req = page.waitForRequest((r) => r.url().endsWith("/api/agent/message") && r.method() === "POST");
  await run();
  return (await req).postDataJSON() as Record<string, any>;
}

const errors: string[] = [];
let browser: Browser | undefined;
const newContext = (b: Browser, mobile: boolean, extra: Record<string, unknown> = {}) => b.newContext({
  viewport: { width: mobile ? 390 : 1280, height: mobile ? 852 : 900 }, deviceScaleFactor: 2, locale: "ja-JP",
  timezoneId: "Asia/Tokyo", isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", reducedMotion: "reduce", ...extra,
});
const watch = (page: Page) => {
  page.on("pageerror", (e) => errors.push("pageerror " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push("console " + m.text()); });
  page.on("dialog", (d) => { errors.push("dialog " + d.message()); void d.dismiss(); });
};

try {
  mkdirSync(shots, { recursive: true });
  browser = await chromium.launch({ executablePath: chrome, headless: true });

  // =========================================================================
  // Touch 390x852
  // =========================================================================
  {
    const ctx = await newContext(browser, true);
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url.origin });
    const page = await ctx.newPage();
    watch(page);
    await openChat(page);
    const cdp = await ctx.newCDPSession(page);

    // I10: nothing visible was added around bubbles.
    const triggerSizes = await page.evaluate(() => Array.from(document.querySelectorAll(".thread-actions-trigger"))
      .map((b) => { const r = b.getBoundingClientRect(); return Math.max(r.width, r.height); }));
    assert(triggerSizes.length >= 30 && triggerSizes.every((s) => s <= 1), "I10 " + triggerSizes.join(","));
    pass("I10", `triggers=${triggerSizes.length} visible=0`);

    // G2: a 250 ms tap does not open the menu.
    await center(page, M1);
    await hold(page, cdp, await pointIn(page, M1), 250);
    await page.waitForTimeout(300);
    assert.equal(await menuOpen(page), false, "G2");
    pass("G2");

    // G1: 450 ms hold shows reply / copy / select.
    await longPressRow(page, cdp, M1);
    assert.equal(await menuOpen(page), true, "G1 open");
    assert.deepEqual(await menuItems(page), ["reply", "copy", "select"], "G1 items");
    {
      const shape = await cardShape(page, M1);
      const detail = JSON.stringify(shape);
      assert(shape.stacked && shape.iconLeft, "G1 vertical card " + detail);
      assert(shape.heights.every((h) => h >= 48), "G1 row height " + detail);
      assert.deepEqual(shape.rules, [false, true, false], "G1 hairline only between groups " + detail);
      assert(shape.hole, "G1 dim cut to the bubble " + detail);
      assert(shape.menuOpen === "true" && /rgba?\(/.test(shape.veil) && !/rgba\(0, 0, 0, 0\)|transparent/.test(shape.veil), "G1 whole-screen dim " + detail);
      assert(shape.lift >= 3, "G1 lift shadow " + detail);
      assert(shape.gaps[0]! <= 10 && shape.gaps[1]! <= 1, "G1 tight hairline gap " + detail);
      assert(shape.icons[0]! >= shape.icons[1]! * 1.15, "G1 reply arrow drawn larger " + detail);
      assert.equal(shape.overlap, false, "G1 no overlap " + detail);
      assert.equal(shape.coversBubble, false, "G1 card never covers the bubble " + detail);
      // Its left edge lines up with the bubble's visible edge (the 1px lift rim included).
      assert(Math.abs(shape.bubbleLeft - shape.rim - shape.menuLeft) < 0.6, "G1 flush left " + detail);
      // Dark sheets: a short faint shadow and a thin outline, not a black halo.
      assert(shape.menuShadowMax <= 0.3, "G1 soft card shadow " + detail);
      assert(/rgba\(0, 0, 0, 0\)|transparent/.test(shape.edge.border) && shape.edge.clip === "padding-box" && shape.edge.shadow === "none", "G1 sheet edge under the dim " + detail);
      // Below: right under the bubble at the same distance as above; the row's own time line steps aside.
      if (shape.side === "below") assert(shape.metaHidden === true && shape.cardGap! >= 4 && shape.cardGap! <= 8, "G1 just below the bubble " + detail);
      else assert(shape.side === "above" && shape.cardGap! >= 4 && shape.cardGap! <= 8, "G1 side " + detail);
      pass("G1", `${shape.side} rows=${shape.heights.join("/")}`);
    }
    await screenshot(page, "qr01-390-dark-menu.png");

    // I5: 44px targets.
    const sizes = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentMsgMenu [role=menuitem]"))
      .map((b) => [b.getBoundingClientRect().width, b.getBoundingClientRect().height]));
    assert(sizes.every(([w, h]) => w! >= 44 && h! >= 48), "I5 " + JSON.stringify(sizes));

    // H6 roles on touch too.
    const roles = await page.evaluate(() => ({
      menu: document.getElementById("agentMsgMenu")!.getAttribute("role"),
      items: Array.from(document.querySelectorAll("#agentMsgMenu > *")).every((b) => b.getAttribute("role") === "menuitem"),
    }));
    assert.deepEqual(roles, { menu: "menu", items: true });

    // G7: scrolling the feed closes the menu.
    await page.evaluate(() => { document.getElementById("agentFeed")!.scrollTop -= 80; });
    await page.waitForTimeout(120);
    assert.equal(await menuOpen(page), false, "G7");
    assert.deepEqual(await page.evaluate(() => {
      const dialog = document.getElementById("agentDialog")!;
      return { scrim: document.querySelector<HTMLElement>(".chat-msg-scrim")!.hidden, open: dialog.dataset.menuOpen ?? null,
        veil: /rgba?\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(dialog, "::backdrop").backgroundImage),
        lift: document.querySelector(".thread-line[data-menu-lift]") === null,
        meta: document.querySelector(".thread-line[data-menu-below]") === null };
    }), { scrim: true, open: null, veil: true, lift: true, meta: true }, "G7 dim gone");
    pass("G7");

    // G6: an outside tap closes the menu, swallows the tap (no link, no dialog close).
    await longPressRow(page, cdp, M1);
    assert.equal(await menuOpen(page), true);
    const pagesBefore = ctx.pages().length;
    await page.evaluate(() => { (window as any).__linkClicks = 0; document.addEventListener("click", (e) => { if ((e.target as Element).closest?.("a")) (window as any).__linkClicks++; }, true); });
    const linkBox = (await page.locator(rowSel(LINK) + " a").boundingBox());
    if (linkBox && linkBox.y > 0) {
      await tap(page, cdp, { x: linkBox.x + linkBox.width / 2, y: linkBox.y + linkBox.height / 2 });
    } else {
      await tap(page, cdp, await pointIn(page, LAST));
    }
    assert.equal(await menuOpen(page), false, "G6 closed");
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true, "G6 dialog");
    assert.equal(await page.evaluate(() => (window as any).__linkClicks), 0, "G6 link");
    assert.equal(ctx.pages().length, pagesBefore, "G6 popup");
    // Backdrop tap above the sheet while the menu is open keeps the dialog.
    await longPressRow(page, cdp, M1);
    await tap(page, cdp, { x: 195, y: 60 });
    assert.equal(await menuOpen(page), false);
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true, "G6 backdrop");
    pass("G6", "link+backdrop");

    // G3: moving 40px within 100 ms cancels and the feed scrolls.
    await center(page, M1);
    const start = await pointIn(page, M1);
    const before = await page.evaluate(() => document.getElementById("agentFeed")!.scrollTop);
    await touch(cdp, "touchStart", [start]);
    for (let i = 1; i <= 4; i++) { await touch(cdp, "touchMove", [{ x: start.x, y: start.y + i * 10 }]); await page.waitForTimeout(15); }
    await page.waitForTimeout(640);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(120);
    const after = await page.evaluate(() => document.getElementById("agentFeed")!.scrollTop);
    assert.equal(await menuOpen(page), false, "G3 menu");
    assert.notEqual(after, before, "G3 scroll");
    pass("G3", `scroll ${before}->${after}`);

    // G4: two fingers never open the menu.
    await center(page, M1);
    const p = await pointIn(page, M1);
    await touch(cdp, "touchStart", [p, { x: p.x + 60, y: p.y }]);
    await page.waitForTimeout(600);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(100);
    assert.equal(await menuOpen(page), false, "G4");
    pass("G4");

    // G5: a long press on a link inside a bubble opens the menu, as on the rest of the bubble: the
    // link is not followed (not on release, not after a hold longer than the swallow window) and the
    // platform's link menu is held back; a plain tap still follows the link. Attachments stay native.
    await page.evaluate(() => {
      const w = window as any;
      w.__nav = 0; w.__cmNative = 0; w.__cmSeen = 0;
      // Bubble phase on the document: after the menu's window-capture swallow has had its say.
      document.addEventListener("click", (e) => { if ((e.target as Element).closest?.("#agentFeed .thread-copy a") && !e.defaultPrevented) w.__nav++; });
      document.addEventListener("contextmenu", (e) => { if ((e.target as Element).closest?.("#agentFeed .thread-copy")) { w.__cmSeen++; if (!e.defaultPrevented) w.__cmNative++; } });
    });
    const linkAt = async (id: string) => {
      await center(page, id);
      const r = (await page.locator(rowSel(id) + " .thread-copy a").boundingBox())!;
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    for (const id of [LINK, LINK_ONLY]) {
      for (const ms of [470, 1800]) {
        const pagesBefore = ctx.pages().length;
        const urlBefore = page.url();
        const at = await linkAt(id);
        assert.equal(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest("a"), at), true, "G5 pressing the link itself " + id);
        await touch(cdp, "touchStart", [at]);
        await page.waitForTimeout(ms);
        const during = { open: await menuOpen(page), items: await menuItems(page) };
        await touch(cdp, "touchEnd", []);
        await page.waitForTimeout(250);
        const after = await page.evaluate(() => ({ nav: (window as any).__nav, cmNative: (window as any).__cmNative, open: !document.getElementById("agentMsgMenu")!.hidden }));
        const d = id + " " + ms + "ms " + JSON.stringify({ during, after, pages: ctx.pages().length, pagesBefore });
        assert(during.open, "G5 a long press on a link opens the menu " + d);
        assert.deepEqual(during.items.filter((a) => a !== "reply"), ["copy", "copyLink", "select"], "G5 copy link offered for a bubble with one link " + d);
        assert(after.open && after.nav === 0 && after.cmNative === 0, "G5 release follows no link, no platform link menu " + d);
        assert(ctx.pages().length === pagesBefore && page.url() === urlBefore, "G5 no navigation, no new tab " + d);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(60);
      }
    }
    // Copy link puts the link's address on the clipboard.
    await page.evaluate(() => navigator.clipboard.writeText("clipboard-sentinel"));
    await longPressRow(page, cdp, LINK, "a");
    await chooseMenu(page, "copyLink");
    await page.locator('#agentQuoteToast[data-show="true"]').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "https://example.org/guide", "G5 copy link");
    // A bubble without a link (or with no lone link) offers no "copy link".
    await longPressRow(page, cdp, M1);
    assert.equal((await menuItems(page)).includes("copyLink"), false, "G5 no copy link without a link");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(60);
    // Right after a long press is put away, a short tap on the link follows it (a new tab here).
    for (const id of [LINK, LINK_ONLY]) {
      await longPressRow(page, cdp, id, "a");
      assert.equal(await menuOpen(page), true, "G5 open before the tap " + id);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(120);
      const at = await linkAt(id);
      const popup = ctx.waitForEvent("page", { timeout: 5000 });
      await tap(page, cdp, at);
      const opened = await popup;
      assert.equal(await menuOpen(page), false, "G5 a tap opens no menu " + id);
      assert.equal(await page.evaluate(() => (window as any).__nav), 1, "G5 the tap follows the link " + id);
      await opened.close();
      await page.evaluate(() => { (window as any).__nav = 0; });
    }
    assert(await page.evaluate(() => (window as any).__cmNative) === 0, "G5 the platform link menu never showed");
    // Select mode keeps the platform's own press on the selected bubble, links included.
    await longPressRow(page, cdp, LINK, "a");
    await chooseMenu(page, "select");
    await hold(page, cdp, await linkAt(LINK), 470);
    await page.waitForTimeout(60);
    assert.equal(await menuOpen(page), false, "G5 select mode: no menu on its link");
    assert.equal(await page.evaluate((s) => document.querySelector(s)!.getAttribute("data-selecting"), rowSel(LINK)), "true", "G5 still selecting");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(60);
    pass("G5", "link long press: menu (copy link for a lone link), no navigation on release or after 1.8s, platform link menu held back; tap follows the link; select mode untouched");
    await longPressRow(page, cdp, ATT_ONLY, "button");
    assert.equal(await menuOpen(page), false, "G5 attachment");
    // The attachment keeps its own activation (the text preview); close it again.
    if (await page.evaluate(() => !document.getElementById("chatTextPreview")!.hidden)) {
      await page.evaluate(() => document.getElementById("chatTextClose")!.click());
      await page.waitForFunction(() => document.getElementById("chatTextPreview")!.hidden);
    }

    // G8: reply bar, focus in the draft.
    await longPressRow(page, cdp, M1);
    await chooseMenu(page, "reply");
    const bar = await page.evaluate(() => ({
      hidden: document.getElementById("agentReplyBar")!.hidden,
      head: document.getElementById("agentReplyHead")!.textContent,
      snippet: document.getElementById("agentReplySnippet")!.textContent,
      cancel: !!document.getElementById("agentReplyCancel")!.getBoundingClientRect().width,
      active: document.activeElement?.id,
    }));
    assert.equal(bar.hidden, false);
    assert.match(bar.head!, /^Azara（(\d+\/\d+ )?08:30）に返信中$/);
    assert.equal(bar.snippet, M1_TEXT);
    assert(bar.cancel);
    assert.equal(bar.active, "agentDraft");
    pass("G8", bar.head!);
    // I5: the menu items (measured at G1) and the replying bar's × are 44x44 or larger.
    const cancelBox = await page.evaluate(() => { const r = document.getElementById("agentReplyCancel")!.getBoundingClientRect(); return [r.width, r.height]; });
    assert(cancelBox[0]! >= 44 && cancelBox[1]! >= 44, "I5 cancel " + JSON.stringify(cancelBox));
    pass("I5", `menu ${JSON.stringify(sizes.map(([w, h]) => `${Math.round(w!)}x${Math.round(h!)}`))} cancel ${cancelBox.map(Math.round).join("x")}`);
    await screenshot(page, "qr02-390-dark-reply-bar.png");

    // F1 / F2: optimistic bubble keeps the quote while the POST is in flight; the bar auto-clears.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    await page.route("**/api/agent/message", async (route) => { await gate; await route.continue(); }, { times: 1 });
    await sendDraft(page, "こっち優先で");
    await page.locator('.thread-line.out[data-state="sending"] .thread-quote').waitFor();
    assert.equal(await page.evaluate(() => document.getElementById("agentReplyBar")!.hidden), true, "F2");
    pass("F1"); pass("F2");
    release();
    await page.locator('.thread-line.out[data-state="accepted"] .thread-quote').last().waitFor();
    const wire = sentWires.at(-1)!;
    assert.match(wire, /^\[引用返信: Azara 08:30の発言\]\n> LLM-Wikiの自動マージ設定、Forgeへ依頼済みです。\n\[引用ここまで\]\n\nこっち優先で$/);
    pass("C1-e2e");

    // D5: the same words never show twice (bubble + recent preview).
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(600);
    const recentDup = await page.evaluate(() => Array.from(document.querySelectorAll("#agentFeed .thread-recent")).map((e) => e.textContent ?? ""));
    assert(recentDup.every((t) => !t.includes("こっち優先で") && !t.includes("[引用")), "D5 " + recentDup.join("|"));
    pass("D5");
    await screenshot(page, "qr03-390-dark-quote-frame.png");

    // G15: tapping the frame jumps to M1 and flashes it for < 2 s.
    const quote = page.locator(".thread-line.out .thread-quote").last();
    await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
    await page.waitForTimeout(220);
    // G5: long press on the quote frame is not a menu.
    const qb = (await quote.boundingBox())!;
    await hold(page, cdp, { x: qb.x + 20, y: qb.y + qb.height / 2 }, 470);
    await page.waitForTimeout(80);
    assert.equal(await menuOpen(page), false, "G5 quote");
    pass("G5", "attachment/quote frame stay native");
    await page.waitForTimeout(300);
    const jumpStart = Date.now();
    await tap(page, cdp, { x: qb.x + 20, y: qb.y + qb.height / 2 });
    await page.waitForTimeout(150);
    const jumped = await page.evaluate((sel) => {
      const feed = document.getElementById("agentFeed")!.getBoundingClientRect();
      const r = document.querySelector(sel)!.getBoundingClientRect();
      return { inView: r.top >= feed.top - 1 && r.bottom <= feed.bottom + 1, flagged: document.querySelector(sel)!.classList.contains("is-quote-target") };
    }, rowSel(M1));
    assert(jumped.inView && jumped.flagged, "G15 " + JSON.stringify(jumped));
    await page.waitForFunction((sel) => !document.querySelector(sel)!.classList.contains("is-quote-target"), rowSel(M1), { timeout: 2000 });
    pass("G15", `cleared<${Date.now() - jumpStart}ms`);

    // G9: copy the full text.
    await longPressRow(page, cdp, M1);
    await chooseMenu(page, "copy");
    await page.locator('#agentQuoteToast[data-show="true"]').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), M1_TEXT, "G9");
    pass("G9");

    // G10 / G11 / G12: select mode.
    await longPressRow(page, cdp, LAST);
    await chooseMenu(page, "select");
    const sel = await page.evaluate((s) => ({
      target: getComputedStyle(document.querySelector(s + " .thread-copy")!).userSelect,
      other: getComputedStyle(document.querySelector('#agentFeed .thread-line[data-msg-id="m1-agent-0001"] .thread-copy')!).userSelect,
      bar: !document.getElementById("agentSelectBar")!.hidden,
      done: document.getElementById("agentSelectDone")!.getBoundingClientRect().height > 0,
    }), rowSel(LAST));
    assert.deepEqual(sel, { target: "text", other: "none", bar: true, done: true }, "G10");
    pass("G10");
    await page.evaluate((s) => { (window as any).__selRow = document.querySelector(s); }, rowSel(LAST));
    await page.route("**/api/agent/thread", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.messages.push({ id: "poll-new-0001", role: "agent", text: "新着です", at: Date.now(), status: "received" });
      await route.fulfill({ response: res, json: body });
    }, { times: 1 });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(700);
    const held = await page.evaluate(() => ({
      same: (window as any).__selRow.isConnected, fresh: !!document.querySelector('.thread-line[data-msg-id="poll-new-0001"]'),
    }));
    assert.deepEqual(held, { same: true, fresh: false }, "G11 held");
    await page.evaluate(() => (document.getElementById("agentSelectDone") as HTMLButtonElement).click());
    await page.locator('.thread-line[data-msg-id="poll-new-0001"]').waitFor();
    assert.equal(await page.evaluate((s) => document.querySelector(s)!.hasAttribute("data-selecting"), rowSel(LAST)), false);
    pass("G11"); pass("G12", "done");
    // Esc ends select mode.
    await longPressRow(page, cdp, LAST);
    await chooseMenu(page, "select");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => !!document.querySelector("[data-selecting]")), false, "G12 esc");
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true);
    // Outside tap ends select mode.
    await longPressRow(page, cdp, LAST);
    await chooseMenu(page, "select");
    await tap(page, cdp, await pointIn(page, M1));
    assert.equal(await page.evaluate(() => !!document.querySelector("[data-selecting]")), false, "G12 outside");
    pass("G12", "esc+outside");

    // G16: the quoted message is not in the list.
    await page.route("**/api/agent/thread", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.messages = body.messages.filter((m: any) => m.id !== M1);
      await route.fulfill({ response: res, json: body });
    }, { times: 1 });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction((sel) => !document.querySelector(sel), rowSel(M1));
    await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
    await page.waitForTimeout(220);
    const errBefore = errors.length;
    const scrollBefore = await page.evaluate(() => document.getElementById("agentFeed")!.scrollTop);
    const qb2 = (await page.locator(".thread-line.out .thread-quote").last().boundingBox())!;
    await tap(page, cdp, { x: qb2.x + 20, y: qb2.y + qb2.height / 2 });
    await page.waitForTimeout(150);
    const miss = await page.evaluate(() => ({ text: document.getElementById("agentQuoteToast")!.textContent, scroll: document.getElementById("agentFeed")!.scrollTop }));
    assert.equal(miss.text, "元の発言はこの画面にありません");
    assert.equal(miss.scroll, scrollBefore);
    assert.equal(errors.length, errBefore);
    pass("G16");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator(rowSel(M1)).waitFor();

    // G13: no reply on sending / failed / unknown rows, nor on a paused channel; attachment-only has reply only.
    await openViaTrigger(page, ATT_ONLY);
    assert.deepEqual(await menuItems(page), ["reply"], "G13 attachment-only");
    await page.keyboard.press("Escape");
    let releaseSend!: () => void;
    const sendGate = new Promise<void>((r) => { releaseSend = r; });
    await page.route("**/api/agent/message", async (route) => { await sendGate; await route.fulfill({ status: 502, json: { ok: false, code: "chat_rejected", message: "x" } }); }, { times: 1 });
    await sendDraft(page, "送信中の行");
    const sendingId = await page.locator('.thread-line.out[data-state="sending"]').last().getAttribute("data-msg-id");
    await longPressRow(page, cdp, sendingId!);
    assert.deepEqual(await menuItems(page), ["copy", "select"], "G13 sending");
    await page.keyboard.press("Escape");
    releaseSend();
    await page.locator('.thread-line.out[data-state="failed"]').last().waitFor();
    await page.fill("#agentDraft", "");
    const failedId = await page.locator('.thread-line.out[data-state="failed"]').last().getAttribute("data-msg-id");
    await longPressRow(page, cdp, failedId!);
    assert.deepEqual(await menuItems(page), ["copy", "select"], "G13 failed");
    await page.keyboard.press("Escape");
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-dismiss-btn"]') as HTMLButtonElement).click());
    await page.route("**/api/agent/message", (route) => route.fulfill({ status: 504, json: { code: "send_unknown" } }), { times: 1 });
    await sendDraft(page, "不確定の行");
    await page.locator('.thread-line.out[data-state="unknown"]').last().waitFor();
    const unknownId = await page.locator('.thread-line.out[data-state="unknown"]').last().getAttribute("data-msg-id");
    await longPressRow(page, cdp, unknownId!);
    assert.deepEqual(await menuItems(page), ["copy", "select"], "G13 unknown");
    await page.keyboard.press("Escape");
    await page.route("**/api/agent/thread", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.channels = body.channels.map((c: any) => ({ ...c, state: "paused" }));
      await route.fulfill({ response: res, json: body });
    }, { times: 1 });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction(() => document.getElementById("agentInput")!.hidden);
    await longPressRow(page, cdp, M1);
    assert.deepEqual(await menuItems(page), ["copy", "select"], "G13 paused");
    await page.keyboard.press("Escape");
    pass("G13", "sending/failed/unknown/paused/attachment-only");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator("#agentInput:not([hidden])").waitFor();

    // F8: 504 keeps the frame, never failed.
    await replyTo(page, M1);
    await page.route("**/api/agent/message", (route) => route.fulfill({ status: 504, json: { code: "send_unknown" } }), { times: 1 });
    await sendDraft(page, "不確定でも枠は残る");
    await page.locator('.thread-line.out[data-state="unknown"] .thread-quote').last().waitFor();
    assert.equal(await page.locator('.thread-line.out[data-state="failed"]').count(), 0);
    pass("F8");

    // F4 / F5: 502 restores text + bar; resend keeps quote.messageId.
    await replyTo(page, M1);
    await page.route("**/api/agent/message", (route) => route.fulfill({ status: 502, json: { ok: false, code: "chat_rejected", message: "x" } }), { times: 1 });
    await sendDraft(page, "失敗しても戻る");
    await page.locator('.thread-line.out[data-state="failed"] .thread-quote').waitFor();
    const restored = await page.evaluate(() => ({ text: (document.getElementById("agentDraft") as HTMLTextAreaElement).value, bar: !document.getElementById("agentReplyBar")!.hidden }));
    assert.deepEqual(restored, { text: "失敗しても戻る", bar: true }, "F4");
    pass("F4");
    const resendBody = await lastRequestBody(page, () => page.evaluate(() =>
      (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-resend-btn"]') as HTMLButtonElement).click()));
    assert.equal(resendBody.quote?.messageId, M1, "F5");
    await page.waitForFunction(() => !document.querySelector('.thread-line.out[data-state="failed"]'));
    assert.equal(await page.evaluate(() => document.getElementById("agentReplyBar")!.hidden), true, "F5 composer cleared");
    pass("F5");

    // F6: restore draft after clearing the composer.
    await replyTo(page, M1);
    await page.route("**/api/agent/message", (route) => route.fulfill({ status: 502, json: { ok: false, code: "chat_rejected", message: "x" } }), { times: 1 });
    await sendDraft(page, "下書きに戻す確認");
    await page.locator('.thread-line.out[data-state="failed"]').waitFor();
    await page.fill("#agentDraft", "");
    await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-restore-btn"]') as HTMLButtonElement).click());
    const back = await page.evaluate(() => ({ text: (document.getElementById("agentDraft") as HTMLTextAreaElement).value, snippet: document.getElementById("agentReplySnippet")!.textContent, bar: !document.getElementById("agentReplyBar")!.hidden }));
    assert.deepEqual(back, { text: "下書きに戻す確認", snippet: M1_TEXT, bar: true }, "F6");
    pass("F6");
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-dismiss-btn"]') as HTMLButtonElement).click());

    // F7: a failure never overwrites another draft or another reply target.
    await page.fill("#agentDraft", "失敗させる文");
    await page.route("**/api/agent/message", async (route) => {
      await page.evaluate(() => {
        const d = document.getElementById("agentDraft") as HTMLTextAreaElement;
        d.value = "別の下書き";
        d.dispatchEvent(new Event("input"));
      });
      await route.fulfill({ status: 502, json: { ok: false, code: "chat_rejected", message: "x" } });
    }, { times: 1 });
    await page.evaluate(() => document.getElementById("agentSend")!.click());
    await page.locator('.thread-line.out[data-state="failed"]').waitFor();
    await replyTo(page, LAST);
    const kept = await page.evaluate(() => ({ text: (document.getElementById("agentDraft") as HTMLTextAreaElement).value, snippet: document.getElementById("agentReplySnippet")!.textContent }));
    assert.equal(kept.text, "別の下書き", "F7");
    assert.match(kept.snippet!, /^SWIPEDECK/);
    pass("F7");
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-dismiss-btn"]') as HTMLButtonElement).click());
    await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());
    await page.fill("#agentDraft", "");

    // F6b (eval P2-1): restoring an unquoted failure drops a reply target picked since then, the
    // restore button goes away, and the next send carries no quote.
    await page.route("**/api/agent/message", (route) => route.fulfill({ status: 502, json: { ok: false, code: "chat_rejected", message: "x" } }), { times: 1 });
    await sendDraft(page, "引用なしの失敗文");
    await page.locator('.thread-line.out[data-state="failed"]').waitFor();
    assert.equal(await page.evaluate(() => document.getElementById("agentReplyBar")!.hidden), true, "F6b failed bar");
    await page.fill("#agentDraft", "");
    await replyTo(page, M1);
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-restore-btn"]') as HTMLButtonElement).click());
    const f6b = await page.evaluate(() => ({
      draft: (document.getElementById("agentDraft") as HTMLTextAreaElement).value,
      bar: !document.getElementById("agentReplyBar")!.hidden,
      restoreBtn: document.querySelectorAll('.thread-line.out[data-state="failed"] [data-testid="thread-restore-btn"]').length,
    }));
    assert.deepEqual(f6b, { draft: "引用なしの失敗文", bar: false, restoreBtn: 0 }, "F6b restore");
    const f6bBody = await lastRequestBody(page, () => page.evaluate(() => document.getElementById("agentSend")!.click()));
    assert.equal(f6bBody.text, "引用なしの失敗文", "F6b text");
    assert.equal("quote" in f6bBody, false, "F6b no quote");
    await page.waitForFunction(() => !document.querySelector('.thread-line.out[data-state="sending"]'));
    if (await page.locator('.thread-line.out[data-state="failed"]').count()) {
      await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-dismiss-btn"]') as HTMLButtonElement).click());
    }
    pass("F6b");

    // F9: 409 quote_unavailable: own wording, no resend, restore without the quote, no silent unquoted send.
    await replyTo(page, M1);
    let posts = 0;
    page.on("request", (r) => { if (r.url().endsWith("/api/agent/message")) posts++; });
    await page.route("**/api/agent/message", (route) => route.fulfill({ status: 409, json: { ok: false, code: "quote_unavailable", message: "quoted message unavailable" } }), { times: 1 });
    await sendDraft(page, "引用先が消えた");
    await page.locator('.thread-line.out[data-state="failed"]').waitFor();
    const f9 = await page.evaluate(() => ({
      status: document.getElementById("agentStatus")!.textContent,
      resend: !!document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-resend-btn"]'),
      draft: (document.getElementById("agentDraft") as HTMLTextAreaElement).value,
      bar: !document.getElementById("agentReplyBar")!.hidden,
    }));
    assert.deepEqual(f9, { status: "返信先の発言が見つかりません。引用を外して送れます", resend: false, draft: "引用先が消えた", bar: false }, "F9");
    await page.fill("#agentDraft", "");
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-restore-btn"]') as HTMLButtonElement).click());
    const f9b = await page.evaluate(() => ({ draft: (document.getElementById("agentDraft") as HTMLTextAreaElement).value, bar: !document.getElementById("agentReplyBar")!.hidden }));
    assert.deepEqual(f9b, { draft: "引用先が消えた", bar: false }, "F9 restore");
    await page.waitForTimeout(400);
    assert.equal(posts, 1, "F9 no auto send");
    pass("F9");
    await page.evaluate(() => (document.querySelector('.thread-line.out[data-state="failed"] [data-testid="thread-dismiss-btn"]') as HTMLButtonElement).click());
    await page.fill("#agentDraft", "");

    // F10: replying state belongs to one channel.
    await replyTo(page, M1);
    await page.locator("#agentDestBtn").click();
    await page.waitForSelector("#agentSessionSheet[open]");
    await page.locator(`#agentSessionSheet [data-testid="session-row"][data-channel-key="${C2}"]`).click();
    await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
    await page.locator('#agentFeed .thread-line[data-msg-id="c2-agent-0001"]').waitFor();
    assert.equal(await page.evaluate(() => document.getElementById("agentReplyBar")!.hidden), true, "F10 C2");
    await page.locator("#agentDestBtn").click();
    await page.waitForSelector("#agentSessionSheet[open]");
    await page.locator(`#agentSessionSheet [data-testid="session-row"][data-channel-key="${C1}"]`).click();
    await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
    await page.locator(rowSel(M1)).waitFor();
    assert.equal(await page.evaluate(() => document.getElementById("agentReplyBar")!.hidden), false, "F10 C1");
    pass("F10");

    // F11: × removes the quote from the request.
    await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());
    const plainBody = await lastRequestBody(page, () => sendDraft(page, "引用なしで送る"));
    assert.equal("quote" in plainBody, false, "F11");
    pass("F11");

    // E1 / E2: XSS text and javascript: links stay inert in the bar, the frame and after reload.
    await replyTo(page, XSS);
    const xssBar = await page.evaluate(() => ({ text: document.getElementById("agentReplySnippet")!.textContent, nodes: document.querySelectorAll("#agentReplyBar img, #agentReplyBar script, #agentReplyBar a").length }));
    assert.equal(xssBar.nodes, 0);
    assert(xssBar.text!.includes("<img src=x"), "E1 bar " + xssBar.text);
    await sendDraft(page, "XSS 確認");
    await page.locator(".thread-line.out .thread-quote").last().waitFor();
    await replyTo(page, JSLINK);
    assert.equal(await page.locator("#agentReplyBar a").count(), 0, "E2 bar");
    await sendDraft(page, "リンク確認");
    await page.waitForFunction(() => !document.querySelector('.thread-line.out[data-state="sending"]'));
    const frameCheck = () => page.evaluate(() => ({
      pwn: (window as any).__pwn,
      nodes: document.querySelectorAll(".thread-quote img, .thread-quote script, .thread-quote a").length,
      xss: Array.from(document.querySelectorAll(".thread-quote-snippet")).some((e) => e.textContent!.includes("<script>")),
    }));
    assert.deepEqual(await frameCheck(), { pwn: undefined, nodes: 0, xss: true }, "E1/E2 frame");

    // F3: SWR reopen and reload keep frames.
    await page.evaluate(() => (document.getElementById("agentClose") as HTMLButtonElement).click());
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
    await page.locator("body[data-ready] #card .bot-chip").click();
    const swr = await page.evaluate(() => document.querySelectorAll(".thread-line.out .thread-quote").length);
    assert(swr >= 3, "F3 swr " + swr);
    await page.reload();
    await page.locator("body[data-ready] #card .bot-chip").click();
    await page.locator(".thread-line.out .thread-quote").first().waitFor();
    assert.deepEqual(await frameCheck(), { pwn: undefined, nodes: 0, xss: true }, "E1 reload");
    pass("F3", `swr=${swr}`); pass("E1"); pass("E2");

    // G14: header pull still closes; dragging down on the feed does not.
    const feedBox = (await page.locator("#agentFeed").boundingBox())!;
    await touch(cdp, "touchStart", [{ x: 200, y: feedBox.y + 40 }]);
    for (let i = 1; i <= 8; i++) { await touch(cdp, "touchMove", [{ x: 200, y: feedBox.y + 40 + i * 25 }]); await page.waitForTimeout(16); }
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true, "G14 feed");
    const header = (await page.locator("#agentDialog .thread-top").boundingBox())!;
    await page.mouse.move(header.x + 34, header.y + 24);
    await page.mouse.down();
    await page.mouse.move(header.x + 34, header.y + 166, { steps: 5 });
    await page.mouse.up();
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
    pass("G14");

    // I1 / I3 / I4 on 390px: five placements inside the visual viewport.
    await page.locator("body[data-ready] #card .bot-chip").click();
    await page.locator(rowSel(M1)).waitFor();
    for (const [label, id, edge] of [["first", "filler-0000", "start"], ["last", LAST, "center"], ["agent", M1, "center"], ["middle", "filler-0013", "center"], ["owner", OWNER_OLD, "center"], ["long", LONG, "center"], ["longcut", LONG, "center"], ["shortcut", M1, "center"]] as const) {
      if (label === "first") {
        await page.evaluate(() => { document.getElementById("agentFeed")!.scrollTop = 0; });
        await page.waitForTimeout(220);
        await hold(page, cdp, await pointIn(page, id), 470);
      } else if (label === "last") {
        await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
        await page.waitForTimeout(220);
        const lastId = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentFeed .thread-line[data-msg-id]")).at(-1)!.dataset.msgId!);
        await hold(page, cdp, await pointIn(page, lastId), 470);
      } else {
        await center(page, id, edge);
        if (label === "longcut") {
          // Its top slides under the header.
          await page.evaluate(() => { document.getElementById("agentFeed")!.scrollTop += 240; });
          await page.waitForTimeout(220);
        }
        if (label === "shortcut") {
          // A short bubble whose top is 15px under the header.
          await page.evaluate((sel) => {
            const feed = document.getElementById("agentFeed")!;
            const top = document.querySelector(sel + " .thread-copy")!.getBoundingClientRect().top;
            feed.scrollTop += top - (feed.getBoundingClientRect().top + feed.clientTop) + 15;
          }, rowSel(id));
          await page.waitForTimeout(220);
        }
        await hold(page, cdp, await pointIn(page, id), 470);
      }
      await page.waitForTimeout(60);
      assert.equal(await menuOpen(page), true, "I1 open " + label);
      const r = await menuRect(page);
      assert(r.l >= r.vx && r.t >= r.vy && r.r <= r.vx + r.vw && r.b <= r.vy + r.vh, "I1 " + label + " " + JSON.stringify(r));
      // eval P2-B5: no neighbouring bubble, time or attachment chip peeks out from under the menu.
      const hits = await page.evaluate(() => {
        const menu = document.getElementById("agentMsgMenu")!;
        const m = menu.getBoundingClientRect();
        const f = document.getElementById("agentFeed")!.getBoundingClientRect();
        return Array.from(document.querySelectorAll<HTMLElement>("#agentFeed > *"))
          .filter((el) => !el.classList.contains("is-menu-target"))
          .map((el) => ({ id: el.dataset.msgId ?? el.className, r: el.getBoundingClientRect() }))
          .filter(({ r }) => r.bottom > f.top && r.top < f.bottom && r.bottom > m.top - 4 && r.top < m.bottom + 4 && r.right > m.left && r.left < m.right)
          .map(({ id, r }) => `${id}@${Math.round(r.top)}-${Math.round(r.bottom)}`);
      });
      const side = await page.evaluate(() => document.getElementById("agentMsgMenu")!.dataset.side);
      if (side !== "over") assert.deepEqual(hits, [], "P2-B5 " + label + " " + side + " " + JSON.stringify(r));
      // Below first: a bubble with room under it gets the card right under its time line.
      const pressed = label === "last"
        ? await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentFeed .thread-line[data-msg-id]")).at(-1)!.dataset.msgId!)
        : id;
      const shape = await cardShape(page, pressed);
      assert(shape.stacked && shape.hole, "I1 card " + label + " " + JSON.stringify(shape));
      if (side !== "over") assert.equal(shape.coversBubble, false, "I1 bubble stays clear " + label + " " + JSON.stringify(shape));
      if (label === "first" || label === "middle") {
        assert.equal(side, "below", "I1 below first " + label + " " + JSON.stringify(shape));
        assert(shape.metaHidden === true && shape.cardGap! >= 4 && shape.cardGap! <= 8, "I1 just below " + label + " " + JSON.stringify(shape));
      }
      if (label === "last") assert(side === "above" && shape.cardGap! >= 4 && shape.cardGap! <= 8, "I1 no room below " + JSON.stringify(shape));
      if (label === "long" || label === "longcut") {
        // Taller than the cap: previewed from its first words, cut between two lines, never under the card.
        const d = JSON.stringify(shape);
        assert(side !== "over" && shape.capped && shape.previewed && !shape.coversBubble, "I1 " + label + " " + d);
        const pv = shape.preview!;
        assert(pv.head, "I1 " + label + " starts at the message's first words " + d);
        assert(pv.cut && pv.mask && pv.sliced === 0, "I1 " + label + " cut between lines " + d);
        // Only the last line fades (one line at most); top and bottom spaces match.
        assert(pv.fade > 0 && pv.fade <= shape.lineH + 0.5, "I1 " + label + " fade within one line " + d);
        assert(Math.abs(pv.spaceTop - pv.spaceBottom) <= 2, "I1 " + label + " even top/bottom space " + d);
        // The box: the bubble's four corners and lift, an opaque fill, the usual gap to the card.
        assert.deepEqual(shape.scrimRadii, shape.bubbleRadii, "I1 " + label + " box corners " + d);
        assert(shape.lift >= 3 && /gradient/.test(pv.bg), "I1 " + label + " box lift and fill " + d);
        assert(shape.boxGap! >= 4 && shape.boxGap! <= 8, "I1 " + label + " same gap as a short bubble " + d);
        // The real bubble under the dim reads as empty sheet.
        assert(!shape.cover.hidden && Math.abs(shape.cover.bottom - shape.seenBottom) < 1.5, "I1 " + label + " cover " + d);
      }
      if (label === "long" || label === "longcut") {
        // The box and its card are one group, centred between the header and the composer: the
        // margins above and below match, each at least the bubble's side margin (16px).
        const above = shape.holeTop - shape.rim - shape.feedTop;
        const below = shape.composerTop! - shape.menuBottom;
        assert(shape.side === "below" && above >= 15.5 && Math.abs(above - below) <= 2, "I1 " + label + " balanced " + JSON.stringify({ above, below, shape }));
      }
      if (label === "longcut") assert(shape.redrawnTop && shape.redrawnAttr, "I1 longcut top " + JSON.stringify(shape));
      if (label === "shortcut") {
        // Fits: the copy is whole, from its first words, with no cut and no fade.
        const d = JSON.stringify(shape);
        const above = shape.holeTop - shape.rim - shape.feedTop;
        assert(shape.redrawnTop && shape.previewed && !shape.capped && above >= 15.5 && above <= 18.5, "I1 shortcut " + d);
        assert(shape.preview!.head && !shape.preview!.cut && !shape.preview!.mask && shape.preview!.sliced === 0, "I1 shortcut whole " + d);
        // The space over the first line and under the last is the bubble's own (the reply's face sets
        // how even they are; Standard draws Markdown replies in the original's face since #406).
        const own = await page.evaluate((id) => {
          const box = document.querySelector(`#agentFeed .thread-line[data-msg-id="${id}"] .thread-copy`)!;
          const b = box.getBoundingClientRect();
          const range = document.createRange();
          const rects: DOMRect[] = [];
          const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
          for (let t = walk.nextNode(); t; t = walk.nextNode()) {
            if (!t.nodeValue?.trim()) continue;
            range.selectNodeContents(t);
            rects.push(...Array.from(range.getClientRects()).filter((r) => r.height > 0 && r.width > 0));
          }
          return { top: Math.min(...rects.map((r) => r.top)) - b.top, bottom: b.bottom - Math.max(...rects.map((r) => r.bottom)) };
        }, M1);
        assert(Math.abs(shape.preview!.spaceTop - own.top) <= 1 && Math.abs(shape.preview!.spaceBottom - own.bottom) <= 1, "I1 shortcut keeps the bubble's own space " + JSON.stringify(own) + " " + d);
      }
      await page.keyboard.press("Escape");
      const left = await page.evaluate(() => document.querySelectorAll("#agentFeed [data-menu-room]").length);
      assert.equal(left, 0, "P2-B5 room cleared " + label);
    }
    pass("I1");
    pass("P2-B5", "no neighbour under the menu (first/last/agent/middle/owner/long/longcut/shortcut)");
    await replyTo(page, LONG);
    const lines = await page.evaluate(() => {
      const one = (el: Element) => { const cs = getComputedStyle(el); return el.getBoundingClientRect().height <= parseFloat(cs.lineHeight) * 1.2; };
      return { bar: one(document.getElementById("agentReplySnippet")!), overflow: document.documentElement.scrollWidth - innerWidth,
        dialog: ["agentDialog", "agentFeed"].map((id) => { const e = document.getElementById(id)!; return e.scrollWidth - e.clientWidth; }) };
    });
    assert(lines.bar, "I4 bar");
    await sendDraft(page, "長文への返信");
    await page.waitForFunction(() => !document.querySelector('.thread-line.out[data-state="sending"]'));
    const frameOne = await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll(".thread-quote-snippet")).at(-1)!;
      return el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) * 1.2;
    });
    assert(frameOne, "I4 frame");
    assert.equal(lines.overflow, 0, "I3 page");
    assert.deepEqual(lines.dialog, [0, 0], "I3 dialog/feed");
    pass("I4"); pass("I3", "390");
    await cdp.detach();
    await ctx.close();
  }

  // =========================================================================
  // Audit items (EVAL_414_MENU): the long-press finger, Markdown / RTL copies, height changes
  // under reduced motion, and a phone on its side.
  // =========================================================================
  {
    const ctx = await newContext(browser, true);
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.url.origin });
    const page = await ctx.newPage();
    watch(page);
    const cdp = await ctx.newCDPSession(page);
    await openChat(page);
    const state = () => page.evaluate(() => ({
      open: !document.getElementById("agentMsgMenu")!.hidden,
      reply: !document.getElementById("agentReplyBar")!.hidden,
      selecting: !!document.querySelector('#agentFeed .thread-line[data-selecting="true"]'),
    }));
    const menuBox = () => page.evaluate(() => {
      const m = document.getElementById("agentMsgMenu")!.getBoundingClientRect();
      return { left: m.left, top: m.top, right: m.right, bottom: m.bottom };
    });
    // P1-1: the finger that long-pressed lifts over the card that opened under it: nothing runs.
    let landedOnCard = 0;
    const releaseCheck = async (id: string, label: string) => {
      await center(page, id);
      const spots = await page.evaluate((sel) => {
        const feed = document.getElementById("agentFeed")!.getBoundingClientRect();
        const b = document.querySelector(sel + " .thread-copy")!.getBoundingClientRect();
        const top = Math.max(b.top, feed.top) + 6;
        const bottom = Math.min(b.bottom, feed.bottom) - 6;
        const x = b.left + Math.min(30, b.width / 2);
        return [0.2, 0.5, 0.8, 0.95].map((k) => ({ x, y: top + (bottom - top) * k }));
      }, rowSel(id));
      for (const at of spots) {
        await page.evaluate(() => navigator.clipboard.writeText("clipboard-sentinel"));
        await touch(cdp, "touchStart", [at]);
        await page.waitForTimeout(470);
        const m = await menuBox();
        if (at.x >= m.left && at.x <= m.right && at.y >= m.top && at.y <= m.bottom) landedOnCard++;
        await touch(cdp, "touchEnd", []);
        await page.waitForTimeout(150);
        const st = await state();
        const clip = await page.evaluate(() => navigator.clipboard.readText());
        const d = label + " " + JSON.stringify({ at, m, st, clip: clip.slice(0, 20) });
        assert(st.open && !st.reply && !st.selecting && clip === "clipboard-sentinel", "A1 release runs nothing " + d);
        await page.keyboard.press("Escape");
        // The release's click is spent: a tap right after it (well inside the swallow window) counts.
        await page.evaluate((sel) => (document.querySelector(sel + " .thread-actions-trigger") as HTMLButtonElement).click(), rowSel(id));
        await page.waitForTimeout(60);
        assert.equal(await menuOpen(page), true, "A1 next tap right after a release " + d);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(60);
      }
    };
    await releaseCheck(LONG, "390 long");
    await releaseCheck(MD_LONG, "390 markdown");
    // A new tap on the card still runs the item.
    await center(page, LONG);
    await hold(page, cdp, await pointIn(page, LONG), 470);
    await page.waitForTimeout(120);
    await page.evaluate(() => navigator.clipboard.writeText("clipboard-sentinel"));
    const copyAt = await page.evaluate(() => {
      const r = document.querySelector('#agentMsgMenu [data-action="copy"]')!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await tap(page, cdp, copyAt);
    await page.waitForTimeout(120);
    assert.equal((await state()).open, false, "A1 new tap closes");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), LONG_TEXT, "A1 new tap copies");
    pass("A1", "long-press release runs no item; a new tap does");

    // P1-2: a Markdown copy keeps the Markdown look and its lines sit exactly as in the bubble.
    {
      await center(page, MD_LONG);
      await openViaTrigger(page, MD_LONG);
      await page.waitForTimeout(50);
      const md = await page.evaluate((sel) => {
        const bubble = document.querySelector<HTMLElement>(sel + " .thread-copy")!;
        const pv = document.querySelector<HTMLElement>(".chat-msg-preview")!;
        const copy = pv.querySelector<HTMLElement>(":scope > .chat-msg-preview-copy")!;
        const b0 = bubble.getBoundingClientRect();
        const c0 = copy.getBoundingClientRect();
        const bs = getComputedStyle(bubble);
        const pad = parseFloat(bs.paddingTop) + parseFloat(bs.borderTopWidth);
        const cutAt = c0.bottom;
        const kids = (el: Element) => Array.from(el.children) as HTMLElement[];
        const offsets = kids(copy).map((k, i) => ({
          i, tag: k.tagName, copy: k.getBoundingClientRect().top - c0.top, bubble: kids(bubble)[i]!.getBoundingClientRect().top - b0.top - pad,
          top: k.getBoundingClientRect().top,
        })).filter((o) => o.top < cutAt);
        const range = document.createRange();
        const textRects = (root: Element) => {
          const out: DOMRect[] = [];
          const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let t = walk.nextNode(); t; t = walk.nextNode()) {
            range.selectNodeContents(t);
            out.push(...Array.from(range.getClientRects()).filter((r) => r.height > 0 && r.width > 0));
          }
          return out;
        };
        const lines = textRects(copy);
        const bubbleLines = textRects(bubble);
        const sliced = lines.filter((r) => r.top < cutAt - 0.5 && r.bottom > cutAt + 0.5).length;
        // Every line shown sits where it sits in the bubble, and every element shown whole (code,
        // table, list item...) keeps its height (eval R2-P2-1: a fixed px line height grew code).
        const lineDrift = Math.max(0, ...lines.map((r, i) => ({ r, o: bubbleLines[i] })).filter(({ r, o }) => o && r.bottom <= cutAt)
          .map(({ r, o }) => Math.abs((r.top - c0.top) - (o!.top - b0.top - pad))));
        const bubbleAll = Array.from(bubble.querySelectorAll("*"));
        const heightDrift = Math.max(0, ...Array.from(copy.querySelectorAll("*")).map((el, i) => ({ c: el.getBoundingClientRect(), o: bubbleAll[i]?.getBoundingClientRect() }))
          .filter(({ c, o }) => o && c.bottom <= cutAt && c.height > 0).map(({ c, o }) => Math.abs(c.height - o!.height)));
        const style = (root: Element, q: string, prop: string) => {
          const el = root.querySelector(q);
          return el ? getComputedStyle(el).getPropertyValue(prop) : null;
        };
        return {
          hidden: pv.hidden,
          classes: Array.from(copy.classList).filter((c) => c !== "chat-msg-preview-copy").sort().join(" "),
          bubbleClasses: Array.from(bubble.classList).sort().join(" "),
          cut: copy.hasAttribute("data-cut"),
          sliced,
          shown: offsets.length,
          worst: Math.max(...offsets.map((o) => Math.abs(o.copy - o.bubble))),
          lineDrift, heightDrift, lineCount: [lines.length, bubbleLines.length],
          pre: [style(copy, ".orig-md-codeblock, pre", "background-color"), style(bubble, ".orig-md-codeblock, pre", "background-color")],
          td: [style(copy, "td", "border-top-color"), style(bubble, "td", "border-top-color")],
          quote: [style(copy, "blockquote", "border-left-width"), style(bubble, "blockquote", "border-left-width")],
          gap: [kids(copy)[1] ? getComputedStyle(kids(copy)[1]!).marginTop : null, kids(bubble)[1] ? getComputedStyle(kids(bubble)[1]!).marginTop : null],
          ids: pv.querySelectorAll("[id], [data-testid]").length,
        };
      }, rowSel(MD_LONG));
      const d = JSON.stringify(md);
      assert(!md.hidden && md.cut && md.sliced === 0, "A2 markdown cut between lines " + d);
      assert.equal(md.classes, md.bubbleClasses.replace(/\s*\bis-menu-target\b/, ""), "A2 same classes " + d);
      assert(md.shown >= 3 && md.worst <= 1, "A2 lines sit as in the bubble " + d);
      assert(md.lineCount[0] === md.lineCount[1] && md.lineDrift <= 1 && md.heightDrift <= 1, "A2 every line and block as in the bubble " + d);
      assert(md.pre[0] === md.pre[1] && md.pre[1] !== "rgba(0, 0, 0, 0)", "A2 code fill " + d);
      assert.equal(md.td[0], md.td[1], "A2 table rule " + d);
      assert.equal(md.quote[0], md.quote[1], "A2 quote rule " + d);
      assert.equal(md.gap[0], md.gap[1], "A2 block gap " + d);
      assert.equal(md.ids, 0, "A2 no ids in the copy " + d);
      const shape = await cardShape(page, MD_LONG);
      assert(Math.abs(shape.preview!.spaceTop - shape.preview!.spaceBottom) <= 2, "A2 even space " + JSON.stringify(shape));
      await page.keyboard.press("Escape");
      pass("A2", "Markdown copy keeps its look, lines within 1px, cut between lines");
    }

    // P2-1: a right-to-left message's copy reads right to left too.
    {
      await center(page, RTL);
      await openViaTrigger(page, RTL);
      await page.waitForTimeout(50);
      const rtl = await page.evaluate((sel) => {
        const bubble = document.querySelector<HTMLElement>(sel + " .thread-copy")!;
        const pv = document.querySelector<HTMLElement>(".chat-msg-preview")!;
        const copy = pv.querySelector<HTMLElement>(":scope > .chat-msg-preview-copy");
        return {
          hidden: pv.hidden,
          dir: [copy?.getAttribute("dir") ?? null, bubble.getAttribute("dir")],
          direction: [copy ? getComputedStyle(copy.firstElementChild ?? copy).direction : null, getComputedStyle(bubble.firstElementChild ?? bubble).direction],
        };
      }, rowSel(RTL));
      const d = JSON.stringify(rtl);
      assert(!rtl.hidden, "A3 previewed " + d);
      assert.deepEqual(rtl.dir, [rtl.dir[1], rtl.dir[1]], "A3 dir kept " + d);
      assert.deepEqual(rtl.direction, ["rtl", "rtl"], "A3 right to left " + d);
      await page.keyboard.press("Escape");
      pass("A3", "RTL copy keeps dir and reads right to left");
    }

    // Owner rule: a tap or a long press never paints the platform's tinted tap highlight.
    {
      await replyTo(page, M1);
      await center(page, M1);
      await openViaTrigger(page, M1);
      const hl = await page.evaluate(() => {
        const of = (sel: string) => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") : "missing";
        };
        return {
          bubble: of('#agentFeed .thread-line[data-msg-id="m1-agent-0001"] .thread-copy'),
          bubbleText: of('#agentFeed .thread-line[data-msg-id="m1-agent-0001"] .thread-copy *'),
          menuItem: of("#agentMsgMenu [role=menuitem]"),
          replyBar: of("#agentReplyBar"),
          replyCancel: of("#agentReplyCancel"),
          quoteFrame: of("#agentFeed .thread-quote"),
        };
      });
      for (const [k, v] of Object.entries(hl)) assert(v === "rgba(0, 0, 0, 0)" || v === "transparent", "A6 no tap highlight " + k + " " + JSON.stringify(hl));
      await page.keyboard.press("Escape");
      await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());
      pass("A6", "no tap highlight on bubble, menu item, replying bar, quote frame");
    }

    // Owner rule: every corner around the menu is SWIPEDECK's continuous curve. Rectangles take
    // superellipse(1.4) at 1.26x the round radius, capsules superellipse(1.25), true circles stay
    // round; without corner-shape support all fall back to round at 1x. The cut-out and the copy take
    // the bubble's own corners, so the three outlines lie on one another.
    {
      const corners = (id: string) => page.evaluate((sel) => {
        const of = (el: Element | null, pseudo?: string) => {
          if (!el) return null;
          const cs = getComputedStyle(el, pseudo);
          return { r: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius], shape: cs.getPropertyValue("corner-shape").trim() };
        };
        const pv = document.querySelector<HTMLElement>(".chat-msg-preview")!;
        return {
          supports: CSS.supports("corner-shape: superellipse(2)"),
          menu: of(document.getElementById("agentMsgMenu")), item: of(document.querySelector("#agentMsgMenu [role=menuitem]")),
          bubble: of(document.querySelector(sel + " .thread-copy")), scrim: of(document.querySelector(".chat-msg-scrim")),
          preview: pv.hidden ? null : of(pv),
          replyBar: of(document.getElementById("agentReplyBar")), replyRule: of(document.getElementById("agentReplyBar"), "::after"),
          cancel: of(document.getElementById("agentReplyCancel"), "::before"),
          quote: of(document.querySelector("#agentFeed .thread-quote")), quoteRule: of(document.querySelector("#agentFeed .thread-quote"), "::after"),
        };
      }, rowSel(id));
      type Corner = { r: string[]; shape: string } | null;
      const isRound = (shape: string) => shape === "round" || shape === "superellipse(1)" || shape === "";
      const near = (got: Corner, want: number[], label: string, d: string) => {
        assert(got, "A7 missing " + label + " " + d);
        got.r.forEach((v, i) => assert(Math.abs(parseFloat(v) - want[i]!) < 0.02 && v.endsWith("px"), "A7 radius " + label + " " + i + " " + d));
      };
      const check = async (id: string, owner: boolean, fallback: boolean, label: string) => {
        await center(page, id);
        await openViaTrigger(page, id);
        await page.waitForTimeout(50);
        const c = await corners(id);
        const d = label + " " + JSON.stringify(c);
        const k = c.supports && !fallback ? 1.26 : 1;
        const rect = c.supports && !fallback ? (s: string) => s === "superellipse(1.4)" : isRound;
        const pill = c.supports && !fallback ? (s: string) => s === "superellipse(1.25)" : isRound;
        near(c.menu, [22 * k, 22 * k, 22 * k, 22 * k], "menu", d);
        near(c.item, [14 * k, 14 * k, 14 * k, 14 * k], "item", d);
        near(c.bubble, owner ? [17 * k, 17 * k, 5 * k, 17 * k] : [17 * k, 17 * k, 17 * k, 5 * k], "bubble", d);
        near(c.replyBar, [14 * k, 14 * k, 14 * k, 14 * k], "replying bar", d);
        near(c.quote, [8 * k, 8 * k, 8 * k, 8 * k], "quote frame", d);
        for (const part of ["menu", "item", "bubble", "replyBar", "quote"] as const) assert(rect(c[part]!.shape), "A7 shape " + part + " " + d);
        // The bars' straight strokes are capsules; the cancel button's disc is a circle.
        near(c.replyRule, [3, 3, 3, 3], "replying rule", d);
        near(c.quoteRule, [3, 3, 3, 3], "quote rule", d);
        for (const part of ["replyRule", "quoteRule"] as const) assert(pill(c[part]!.shape), "A7 capsule " + part + " " + d);
        assert(c.cancel && c.cancel.r.every((v) => v === "50%") && isRound(c.cancel.shape), "A7 circle cancel " + d);
        // One outline: the cut-out in the dim and the copy are the bubble's own corners.
        assert.deepEqual(c.scrim, c.bubble, "A7 cut-out is the bubble's shape " + d);
        if (c.preview) assert.deepEqual(c.preview, c.bubble, "A7 copy is the bubble's shape " + d);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(60);
        return c;
      };
      await replyTo(page, M1);
      const whole = await check(M1, false, false, "whole agent");
      assert(whole.supports, "A7 this Chrome draws corner-shape (the squircle path is the one under test)");
      const copied = await check(LONG, false, false, "copy");
      assert(copied.preview, "A7 a long bubble is shown as a copy " + JSON.stringify(copied));
      await check(OWNER_OLD, true, false, "owner");
      // The centred card on a screen too small for a copy keeps the card's corners.
      await page.setViewportSize({ width: 852, height: 300 });
      await page.waitForTimeout(150);
      await center(page, LONG);
      await openViaTrigger(page, LONG);
      await page.waitForTimeout(50);
      const centred = await corners(LONG);
      assert.equal(await page.evaluate(() => document.getElementById("agentMsgMenu")!.dataset.side), "over", "A7 centred card");
      near(centred.menu, [27.72, 27.72, 27.72, 27.72], "centred menu", JSON.stringify(centred));
      assert.equal(centred.menu!.shape, "superellipse(1.4)", "A7 centred menu shape " + JSON.stringify(centred));
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 390, height: 852 });
      await page.waitForTimeout(150);
      // A browser without corner-shape: the @supports block does not apply, so the tokens stay 1 / round.
      await page.addStyleTag({ content: ":root { --corner-k: 1 !important; --corner-curve: round !important; --corner-curve-pill: round !important }" });
      await check(M1, false, true, "fallback whole");
      await check(LONG, false, true, "fallback copy");
      await check(OWNER_OLD, true, true, "fallback owner");
      await page.evaluate(() => document.querySelectorAll("style").forEach((el) => { if (el.textContent!.includes("--corner-k: 1 !important")) el.remove(); }));
      await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());
      pass("A7", "corners: card 22, item 14, bubble 17/5, replying bar 14, quote frame 8 at x1.26 superellipse(1.4); rules superellipse(1.25); cancel round; cut-out and copy = bubble; centred card; fallback round x1");
    }

    // P1-3: reduced motion, the screen height changes while open: placed again as if reopened.
    {
      const placed = () => page.evaluate(() => {
        const m = document.getElementById("agentMsgMenu")!.getBoundingClientRect();
        const s = document.querySelector<HTMLElement>(".chat-msg-scrim")!.getBoundingClientRect();
        return { menuTop: m.top, menuBottom: m.bottom, boxTop: s.top, boxBottom: s.bottom, vh: innerHeight };
      });
      await center(page, LONG);
      await openViaTrigger(page, LONG);
      for (const height of [520, 852, 600, 852]) {
        await page.setViewportSize({ width: 390, height });
        await page.waitForTimeout(150);
        const live = await placed();
        assert.equal(await menuOpen(page), true, "A4 stays open " + height);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(60);
        await openViaTrigger(page, LONG);
        await page.waitForTimeout(50);
        const fresh = await placed();
        const d = height + " " + JSON.stringify({ live, fresh });
        for (const k of ["menuTop", "menuBottom", "boxTop", "boxBottom"] as const) assert(Math.abs(live[k] - fresh[k]) <= 2, "A4 " + k + " " + d);
        assert(live.menuBottom <= live.vh && live.menuTop >= 0, "A4 card on screen " + d);
      }
      await page.keyboard.press("Escape");
      pass("A4", "reduced motion: height 852→520→852→600→852 placed as on reopen (±2px)");
    }

    // A phone on its side (too short to stack a copy and the card): the card goes into the room beside
    // the bubble (right of an agent's, left of the owner's), never on its words, top-aligned with a copy
    // from the first words that uses the height between the header and the composer, cut between lines
    // with only the last line faded and its corners kept. Too small even for that: only the card,
    // centred over the dim.
    {
      const sideways = (sel: string) => page.evaluate((sel) => {
        const dialog = document.getElementById("agentDialog")!;
        const feedEl = document.getElementById("agentFeed")!;
        const feed = feedEl.getBoundingClientRect();
        const feedTop = feed.top + feedEl.clientTop;
        const feedBottom = feedTop + feedEl.clientHeight;
        // The composer's line the eye sees, as the menu measures it.
        let below = feedBottom;
        for (let el = feedEl.nextElementSibling; el; el = el.nextElementSibling) {
          const r = el.getBoundingClientRect();
          if (r.height > 0 && r.top >= feedBottom - 1) {
            const es = getComputedStyle(el);
            below = r.top + (parseFloat(es.borderTopWidth) || 0) + (parseFloat(es.paddingTop) || 0);
            break;
          }
        }
        const bubble = document.querySelector<HTMLElement>(sel + " .thread-copy")!;
        const b = bubble.getBoundingClientRect();
        const bs = getComputedStyle(bubble);
        const pv = document.querySelector<HTMLElement>(".chat-msg-preview")!;
        const ps = getComputedStyle(pv);
        const cover = document.querySelector<HTMLElement>(".chat-msg-cover")!;
        const scrim = document.querySelector<HTMLElement>(".chat-msg-scrim")!;
        const sc = getComputedStyle(scrim);
        const menu = document.getElementById("agentMsgMenu")!;
        const m = menu.getBoundingClientRect();
        const d = dialog.getBoundingClientRect();
        const copy = pv.querySelector<HTMLElement>(":scope > .chat-msg-preview-copy");
        const c = copy?.getBoundingClientRect();
        const lines: Array<{ top: number; bottom: number }> = [];
        if (copy) {
          const range = document.createRange();
          const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
          for (let t = walk.nextNode(); t; t = walk.nextNode()) {
            if (!t.nodeValue?.trim()) continue;
            range.selectNodeContents(t);
            for (const r of Array.from(range.getClientRects())) if (r.height > 0 && r.width > 0) lines.push({ top: r.top, bottom: r.bottom });
          }
        }
        const rect = (r: DOMRect) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
        // The message above the pressed one (a short copy lifted in place never covers it).
        let prev = bubble.closest(".thread-line")!.previousElementSibling;
        while (prev && prev.getBoundingClientRect().height === 0) prev = prev.previousElementSibling;
        const items = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]"));
        const shown = c ? lines.filter((l) => l.bottom <= c.bottom + 0.5) : [];
        return {
          previewed: !pv.hidden, coverHidden: cover.hidden, empty: scrim.hasAttribute("data-empty"),
          side: menu.dataset.side, align: menu.dataset.align, vw: innerWidth, vh: innerHeight,
          rim: parseFloat(getComputedStyle(dialog).getPropertyValue("--menu-rim")) || 0,
          dialog: rect(d), feedTop, feedBottom, below, menu: rect(m), bubble: rect(b),
          box: rect(pv.getBoundingClientRect()), hole: rect(scrim.getBoundingClientRect()), cover: rect(cover.getBoundingClientRect()),
          copyTop: c ? c.top : null, padTop: parseFloat(ps.paddingTop) + parseFloat(ps.borderTopWidth),
          // Lines the copy's bottom edge runs through, and the lines shown whole above it.
          sliced: c ? lines.filter((l) => l.top < c.bottom - 0.5 && l.bottom > c.bottom + 0.5).length : -1,
          shownLines: new Set(shown.map((l) => Math.round(l.top))).size,
          cut: copy?.hasAttribute("data-cut") ?? false, mask: copy ? getComputedStyle(copy).maskImage : "",
          fade: copy ? parseFloat(copy.style.getPropertyValue("--menu-fade")) || 0 : 0,
          lineH: parseFloat(bs.lineHeight),
          prevBottom: prev ? prev.getBoundingClientRect().bottom : -1,
          // The width floor of a copy narrowed for the card: padding, border and 10em of words.
          floor: ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((t, k) => t + parseFloat(bs[k as "paddingLeft"]), 0) + 10 * parseFloat(bs.fontSize),
          compact: menu.hasAttribute("data-compact"), overlap: menu.hasAttribute("data-overlap"), itemH: Math.min(...items.map((el) => el.getBoundingClientRect().height)),
          scrollH: menu.scrollHeight, clientH: menu.clientHeight,
          lastItem: items.length ? rect(items.at(-1)!.getBoundingClientRect()) : null, focusLast: document.activeElement === items.at(-1),
          radii: [ps.borderTopLeftRadius, ps.borderTopRightRadius, ps.borderBottomRightRadius, ps.borderBottomLeftRadius],
          holeRadii: [sc.borderTopLeftRadius, sc.borderTopRightRadius, sc.borderBottomRightRadius, sc.borderBottomLeftRadius],
          bubbleRadii: [bs.borderTopLeftRadius, bs.borderTopRightRadius, bs.borderBottomRightRadius, bs.borderBottomLeftRadius],
        };
      }, sel);
      await page.setViewportSize({ width: 852, height: 390 });
      await page.waitForTimeout(150);
      for (const [id, long] of [[LONG, true], [MD_LONG, true], [M1, false], [OWNER_OLD, false], [SHORT_OK, false], [LINK_ONLY, false]] as const) {
        // A touch on a lone link is the link's own (pressed links are excluded): opened by its trigger only.
        if (id !== LINK_ONLY) await releaseCheck(id, "852x390 " + id);
        await center(page, id);
        await openViaTrigger(page, id);
        await page.waitForTimeout(50);
        const ls = await sideways(rowSel(id));
        const d = id + " " + JSON.stringify(ls);
        assert(ls.previewed && !ls.coverHidden && !ls.empty, "A5 a copy from the first words " + d);
        assert.equal(ls.side, "beside", "A5 card beside the bubble " + d);
        assert(Math.abs(ls.copyTop! - (ls.box.top + ls.padTop)) <= 1, "A5 copy starts at its first line " + d);
        for (const k of ["left", "right", "top", "bottom"] as const) assert(Math.abs(ls.hole[k] - ls.box[k]) <= 0.5, "A5 cut-out is the copy " + k + " " + d);
        // The words never under the card: it sits in the open side's room, clear of the copy and its rim.
        if (ls.align === "start") {
          assert(ls.menu.left >= ls.box.right + ls.rim - 0.5, "A5 card right of an agent bubble " + d);
          assert(Math.abs(ls.box.left - ls.bubble.left) <= 1, "A5 copy keeps the bubble's left edge " + d);
        } else {
          assert(ls.menu.right <= ls.box.left - ls.rim + 0.5, "A5 card left of the owner's bubble " + d);
          assert(Math.abs(ls.box.right - ls.bubble.right) <= 1, "A5 copy keeps the bubble's right edge " + d);
        }
        assert(ls.menu.left >= ls.dialog.left && ls.menu.right <= ls.dialog.right, "A5 card inside the sheet " + d);
        assert(ls.menu.top >= ls.feedTop - 0.5 && ls.menu.bottom <= ls.below + 0.5, "A5 card between the header and the composer " + d);
        // Top-aligned with the copy's edge, moved only as far as needed to keep the copy's own margin
        // (16-18px and the rim) to the composer, or half the spare height when that is short: the air
        // under the card matches the air over it.
        const spare = ls.below - ls.feedTop - (ls.menu.bottom - ls.menu.top);
        const edgeLo = Math.min(16 + ls.rim, spare / 2);
        const edgeHi = Math.min(18 + ls.rim, spare / 2);
        const gapBottom = ls.below - ls.menu.bottom;
        const aligned = Math.abs(ls.menu.top - Math.max(ls.feedTop, ls.box.top - ls.rim)) <= 1;
        assert(gapBottom >= edgeLo - 1, "A5 the card keeps the copy's margin to the composer (or splits the room evenly) " + d);
        assert(aligned || gapBottom <= edgeHi + 1, "A5 card top-aligned with the copy, moved only as far as the composer needs " + d);
        assert(ls.box.top - ls.rim >= ls.feedTop - 0.5 && ls.box.bottom + ls.rim <= ls.below + 0.5, "A5 copy between the header and the composer " + d);
        assert.deepEqual(ls.radii, ls.bubbleRadii, "A5 copy keeps the bubble's corners " + d);
        assert.deepEqual(ls.holeRadii, ls.bubbleRadii, "A5 cut-out keeps the bubble's corners " + d);
        // The real bubble's visible part is covered over its whole width (the copy may be narrower).
        assert(Math.abs(ls.cover.left - ls.bubble.left) <= 0.5 && Math.abs(ls.cover.right - ls.bubble.right) <= 0.5, "A5 cover spans the bubble " + d);
        assert(Math.abs(ls.cover.top - Math.max(ls.bubble.top, ls.feedTop)) <= 0.5 && Math.abs(ls.cover.bottom - Math.min(ls.bubble.bottom, ls.feedBottom)) <= 0.5, "A5 cover on the bubble " + d);
        if (long) {
          // The full height: from the top margin, cut no more than a line short of the bottom margin.
          assert(ls.box.top - ls.rim - ls.feedTop <= 18.5 && ls.box.top - ls.rim - ls.feedTop >= 15.5, "A5 long copy from the top margin " + d);
          assert(ls.below - (ls.box.bottom + ls.rim) <= 18.5 + ls.lineH, "A5 long copy uses the height " + d);
          assert(ls.shownLines >= 2, "A5 at least two lines " + d);
          assert.equal(ls.sliced, 0, "A5 cut between lines " + d);
          assert(ls.cut && /gradient/.test(ls.mask) && ls.fade > 0 && ls.fade <= ls.lineH + 0.5, "A5 only the last line fades " + d);
        } else {
          assert(!ls.cut && ls.sliced === 0, "A5 a short copy whole " + d);
          // It fits between the header and the composer where it is: lifted in place, never over the
          // message above it.
          assert(Math.abs(ls.box.top - ls.bubble.top) <= 0.5, "A5 short copy lifted in place " + d);
          assert(ls.box.top - ls.rim >= ls.prevBottom - 0.5, "A5 short copy off the message above " + d);
        }
        if (id === SHORT_OK || id === LINK_ONLY) {
          // Narrower than the floor from the start: copied at its own width, never swapped for the centred card.
          assert(ls.bubble.right - ls.bubble.left < ls.floor, "A5 bubble narrower than the floor " + d);
          assert(Math.abs(ls.box.left - ls.bubble.left) <= 0.5 && Math.abs(ls.box.right - ls.bubble.right) <= 0.5, "A5 narrow copy keeps its width " + d);
        }
        await page.keyboard.press("Escape");
      }
      // 852x300: still a copy lifted beside the card, never under it. The card takes the compact rows;
      // when even those are taller than the room between the header and the composer (a fourth row)
      // it is centred on that room and lies over both (dimmed), 8px inside the sheet, every row shown.
      await page.setViewportSize({ width: 852, height: 300 });
      await page.waitForTimeout(150);
      for (const id of [LONG, M1, OWNER_OLD, SHORT_OK, LINK_ONLY]) {
        await center(page, id);
        await openViaTrigger(page, id);
        await page.waitForTimeout(50);
        const ls = await sideways(rowSel(id));
        const d = id + " 852x300 " + JSON.stringify(ls);
        assert(ls.previewed && !ls.coverHidden && !ls.empty, "A5 852x300 a copy lifted " + d);
        assert.equal(ls.side, "beside", "A5 852x300 card beside the bubble " + d);
        for (const k of ["left", "right", "top", "bottom"] as const) assert(Math.abs(ls.hole[k] - ls.box[k]) <= 0.5, "A5 852x300 cut-out is the copy " + k + " " + d);
        if (ls.align === "start") assert(ls.menu.left >= ls.box.right + ls.rim - 0.5, "A5 852x300 card right of the agent's copy, off it " + d);
        else assert(ls.menu.right <= ls.box.left - ls.rim + 0.5, "A5 852x300 card left of the owner's copy, off it " + d);
        assert(ls.box.top - ls.rim >= ls.feedTop - 0.5 && ls.box.bottom + ls.rim <= ls.below + 0.5, "A5 852x300 copy between the header and the composer " + d);
        assert(!ls.overlap, "A5 852x300 the usual card surface " + d);
        assert(ls.compact && ls.itemH >= 44 - 0.5, "A5 852x300 compact rows, still 44px " + d);
        assert(ls.scrollH <= ls.clientH + 1, "A5 852x300 every row shown " + d);
        const h = ls.menu.bottom - ls.menu.top;
        if (h + 4 <= ls.below - ls.feedTop + 0.5) {
          assert(ls.menu.top >= ls.feedTop + 2 - 1 && ls.menu.bottom <= ls.below - 2 + 1, "A5 852x300 card between the header and the composer " + d);
        } else {
          assert(Math.abs((ls.menu.top + ls.menu.bottom) / 2 - (ls.feedTop + ls.below) / 2) <= 1, "A5 852x300 a taller card centred on that room " + d);
          assert(ls.menu.top >= Math.max(ls.dialog.top, 0) + 8 - 1 && ls.menu.bottom <= Math.min(ls.dialog.bottom, ls.vh) - 8 + 1, "A5 852x300 inside the sheet " + d);
        }
        if (id === LINK_ONLY) assert.equal(await page.locator("#agentMsgMenu [role=menuitem]").count(), 4, "A5 852x300 four rows for a lone link " + d);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(60);
        assert.equal(await page.evaluate(() => document.getElementById("agentMsgMenu")!.hasAttribute("data-compact") || !!document.getElementById("agentMsgMenu")!.style.maxHeight), false, "A5 852x300 compact cleared on close " + d);
      }
      // Too small even for a two-line copy: no copy, no cut-out; only the card, centred on the dim.
      // The compact card (44px rows) sits between the header's rule and the composer's frame. Taller
      // than that room, it lies over the dimmed header and composer, 8px inside the sheet, every row
      // shown. Taller than the sheet, it scrolls inside itself, cut through the middle of a row so the
      // next one peeks out; the keyboard reaches the last.
      for (const height of [250, 200]) {
        await page.setViewportSize({ width: 852, height });
        await page.waitForTimeout(150);
        for (const id of [LONG, M1, OWNER_OLD, SHORT_OK, LINK_ONLY]) {
          // At 852x200 the three-row card still fits in the sheet; the four rows of a lone link do not.
          const scrolls = height === 200 && id === LINK_ONLY;
          await center(page, id);
          await openViaTrigger(page, id);
          await page.waitForTimeout(50);
          // Before any scrolling: every row whole, or (scrolling) the last row shown cut near its middle.
          const peek = await page.evaluate(() => {
            const menu = document.getElementById("agentMsgMenu")!;
            const m = menu.getBoundingClientRect();
            const rows = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]")).map((el) => el.getBoundingClientRect());
            const inner = { top: m.top + menu.clientTop, bottom: m.top + menu.clientTop + menu.clientHeight };
            const cut = rows.filter((r) => r.top < inner.bottom - 0.5 && r.bottom > inner.bottom + 0.5);
            return { rows: rows.length, whole: rows.filter((r) => r.top >= inner.top - 0.5 && r.bottom <= inner.bottom + 0.5).length,
              cutShown: cut.length ? (inner.bottom - cut[0]!.top) / (cut[0]!.bottom - cut[0]!.top) : -1, inner };
          });
          if (scrolls) {
            await page.keyboard.press("End");
            await page.waitForTimeout(50);
          }
          const ls = await sideways(rowSel(id));
          const d = id + " 852x" + height + " " + JSON.stringify(ls) + " " + JSON.stringify(peek);
          assert(!ls.previewed && ls.coverHidden && ls.empty, "A5 only the card " + d);
          assert.equal(ls.side, "over", "A5 card over the dim " + d);
          assert(Math.abs((ls.menu.left + ls.menu.right) / 2 - (ls.dialog.left + ls.dialog.right) / 2) <= 1, "A5 card centred " + d);
          assert(ls.hole.right - ls.hole.left <= 0.5 && ls.hole.bottom - ls.hole.top <= 0.5, "A5 no cut-out " + d);
          assert(ls.compact && ls.itemH >= 44 - 0.5, "A5 compact card, rows still 44px " + d);
          assert(!ls.overlap, "A5 the centred card keeps the usual surface " + d);
          const sheetTop = Math.max(ls.dialog.top, 0);
          const sheetBottom = Math.min(ls.dialog.bottom, ls.vh);
          const inBand = ls.menu.bottom - ls.menu.top <= ls.below - ls.feedTop - 4 + 0.5;
          if (inBand) assert(ls.menu.top >= ls.feedTop - 0.5 && ls.menu.bottom <= ls.below + 0.5, "A5 card off the header's rule and the composer's frame " + d);
          else assert(ls.menu.top >= sheetTop + 8 - 1 && ls.menu.bottom <= sheetBottom - 8 + 1, "A5 a taller card over the dimmed header and composer, inside the sheet " + d);
          // Centred between the header's rule and the composer's frame, unless the sheet's edge stops it.
          const clamped = !inBand && (Math.abs(ls.menu.top - (sheetTop + 8)) <= 1 || Math.abs(ls.menu.bottom - (sheetBottom - 8)) <= 1);
          assert(clamped || Math.abs((ls.menu.top + ls.menu.bottom) / 2 - (ls.feedTop + ls.below) / 2) <= 1, "A5 card centred between them " + d);
          if (id === LINK_ONLY) assert.equal(peek.rows, 4, "A5 four rows for a lone link " + d);
          if (scrolls) {
            assert(ls.scrollH > ls.clientH + 1, "A5 a card too tall scrolls " + d);
            assert(peek.cutShown >= 0.3 && peek.cutShown <= 0.7, "A5 a scrolling card cuts a row near its middle (more rows follow) " + d);
            assert(ls.focusLast && ls.lastItem!.top >= ls.menu.top - 0.5 && ls.lastItem!.bottom <= ls.menu.bottom + 0.5, "A5 the last row scrolled into the card " + d);
          } else {
            assert(ls.scrollH <= ls.clientH + 1, "A5 the compact card fits whole " + d);
            assert.equal(peek.whole, peek.rows, "A5 every row shown " + d);
          }
          await page.keyboard.press("Escape");
          await page.waitForTimeout(60);
          assert.equal(await page.evaluate(() => document.getElementById("agentMsgMenu")!.hasAttribute("data-compact") || !!document.getElementById("agentMsgMenu")!.style.maxHeight), false, "A5 compact cleared on close " + d);
        }
      }
      await page.setViewportSize({ width: 390, height: 852 });
      pass("A5", "852x390: card beside the bubble (agent right, owner left), off the words, top-aligned (moved only for the composer); long copies from the first words using the height (cut between lines, last line faded, corners kept); short ones lifted in place, narrow ones ('OK', a lone link) at their own width; 852x300: the copy still lifted with the compact card beside it, a fourth row centred over the dimmed header/composer, every row shown; 852x250: only the card, centred; 852x200: four rows scroll, a row cut through its middle; release runs nothing");
    }
    assert(landedOnCard > 0, "A1 at least one release landed on the card (the case that used to run an item) " + landedOnCard);
    await cdp.detach();
    await ctx.close();
  }

  // =========================================================================
  // Desktop 1280x900: mouse and keyboard
  // =========================================================================
  {
    const ctx = await newContext(browser, false);
    const page = await ctx.newPage();
    watch(page);
    await openChat(page, "/?theme=standard&mode=light&scheme=cobalt");

    // H1: right click opens the menu.
    await center(page, M1);
    const p = await pointIn(page, M1);
    await page.mouse.click(p.x, p.y, { button: "right" });
    assert.equal(await menuOpen(page), true, "H1");
    {
      const shape = await cardShape(page, M1);
      assert(shape.stacked && shape.iconLeft && shape.hole && shape.heights.every((h) => h >= 48), "H1 same card " + JSON.stringify(shape));
      assert.deepEqual(await menuItems(page), ["reply", "copy", "select"], "H1 items");
      // Reduced motion: no entrance for the card or the dim.
      const still = await page.evaluate(() => [".chat-msg-menu", ".chat-msg-scrim"].map((s) => getComputedStyle(document.querySelector(s)!).animationName));
      assert.deepEqual(still, ["none", "none"], "H1 reduced motion");
      // Reduced motion keeps the lift shadow but never scales the bubble.
      const scales = await page.evaluate((sel) => [getComputedStyle(document.querySelector(sel + " .thread-copy")!).scale, getComputedStyle(document.querySelector(".chat-msg-scrim")!).scale], rowSel(M1));
      assert.deepEqual(scales, ["none", "none"], "H1 reduced motion scale");
      assert(shape.lift >= 3, "H1 lift shadow " + JSON.stringify(shape));
    }
    pass("H1");
    await page.keyboard.press("Escape");
    // Without the reduced-motion preference the card grows in and the dim fades in.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.mouse.click(p.x, p.y, { button: "right" });
    const moving = await page.evaluate(() => [".chat-msg-menu", ".chat-msg-scrim"].map((s) => getComputedStyle(document.querySelector(s)!).animationName));
    assert.deepEqual(moving, ["chat-menu-in", "chat-scrim-in"], "H1 motion");
    // The whole bubble and its cut-out grow together.
    await page.waitForTimeout(320);
    const grown = await page.evaluate((sel) => [getComputedStyle(document.querySelector(sel + " .thread-copy")!).scale, getComputedStyle(document.querySelector(".chat-msg-scrim")!).scale], rowSel(M1));
    assert.deepEqual(grown, ["1.025", "1.025"], "H1 lift scale");
    // Placed from the card's layout size, not its half-grown entrance box: it never lands on the bubble.
    for (const which of ["agent", "newest"] as const) {
      await page.keyboard.press("Escape");
      let id: string = M1;
      if (which === "newest") {
        await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
        await page.waitForTimeout(220);
        id = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentFeed .thread-line[data-msg-id]")).at(-1)!.dataset.msgId!);
      }
      const at = await pointIn(page, id);
      await page.mouse.click(at.x, at.y, { button: "right" });
      await page.waitForTimeout(320);
      const settled = await cardShape(page, id);
      assert.equal(settled.coversBubble, false, "H1 motion placement " + id + " " + JSON.stringify(settled));
      // The scaled bubble grows from its outer edge: it stays flush with the card's edge.
      const flush = which === "agent" ? settled.bubbleLeft - settled.rim - settled.menuLeft : settled.menuRight - (settled.bubbleRight + settled.rim);
      assert(Math.abs(flush) < 0.6, "H1 flush edge " + which + " " + JSON.stringify(settled));
      if (which === "newest") assert.equal(settled.side, "above", "H1 motion above " + JSON.stringify(settled));
    }
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await center(page, M1);
    pass("I9", "menu: reduced motion stops the entrance");

    // H2: a selection or a link keeps the native context menu.
    await page.evaluate(() => {
      (window as any).__cm = [];
      window.addEventListener("contextmenu", (e) => (window as any).__cm.push(e.defaultPrevented));
    });
    await page.evaluate((sel) => {
      const copy = document.querySelector(sel + " .thread-copy p") ?? document.querySelector(sel + " .thread-copy")!;
      const range = document.createRange();
      range.setStart(copy.firstChild!.nodeType === 3 ? copy.firstChild! : copy, 0);
      range.setEnd(copy.firstChild!.nodeType === 3 ? copy.firstChild! : copy, 5);
      const s = getSelection()!; s.removeAllRanges(); s.addRange(range);
    }, rowSel(M1));
    await page.mouse.click(p.x, p.y, { button: "right" });
    assert.equal(await menuOpen(page), false, "H2 selection");
    await center(page, LINK);
    const lb = (await page.locator(rowSel(LINK) + " a").boundingBox())!;
    await page.mouse.click(lb.x + 4, lb.y + lb.height / 2, { button: "right" });
    assert.equal(await menuOpen(page), false, "H2 link");
    assert.deepEqual(await page.evaluate(() => (window as any).__cm), [false, false], "H2 defaultPrevented");
    pass("H2");
    await page.evaluate(() => getSelection()!.removeAllRanges());

    // H3: mouse drag selects text directly.
    await center(page, LAST);
    const lbox = (await page.locator(rowSel(LAST) + " .thread-copy").boundingBox())!;
    await page.mouse.move(lbox.x + 16, lbox.y + 21);
    await page.mouse.down();
    await page.mouse.move(lbox.x + lbox.width - 20, lbox.y + 21, { steps: 6 });
    await page.mouse.up();
    const picked = await page.evaluate(() => getSelection()!.toString());
    assert(picked.length > 3, "H3 " + picked);
    pass("H3", JSON.stringify(picked.slice(0, 12)));
    await page.evaluate(() => getSelection()!.removeAllRanges());

    // H5 / H6 / H4: one tab stop, arrows, Enter and Shift+F10, reply and send from the keyboard only.
    await page.evaluate(() => (document.getElementById("agentDraft") as HTMLTextAreaElement).focus());
    await page.keyboard.press("Shift+Tab");
    let guard = 0;
    while (guard++ < 40 && !(await page.evaluate(() => document.activeElement?.classList.contains("thread-actions-trigger")))) {
      await page.keyboard.press("Shift+Tab");
    }
    const stops = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".thread-actions-trigger")).filter((b) => b.tabIndex === 0).length);
    const count = await page.evaluate(() => document.querySelectorAll(".thread-actions-trigger").length);
    assert.equal(stops, 1, "H5 stops");
    assert(count >= 30, "H5 rows " + count);
    const lastFocused = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.msgId);
    await page.keyboard.press("ArrowUp");
    const upFocused = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.msgId);
    assert.notEqual(upFocused, lastFocused, "H5 arrow");
    pass("H5", `rows=${count} stops=1`);
    // Move to M1 from the newest row.
    await page.keyboard.press("End");
    for (let i = 0; i < 40; i++) {
      const id = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.msgId);
      if (id === M1) break;
      await page.keyboard.press("ArrowUp");
    }
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.msgId), M1);
    await page.keyboard.press("Shift+F10");
    assert.equal(await menuOpen(page), true, "H4 shift+f10");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "menuitem");
    const expanded = await page.evaluate((sel) => document.querySelector(sel + " .thread-actions-trigger")!.getAttribute("aria-expanded"), rowSel(M1));
    assert.equal(expanded, "true", "H6 expanded");
    // H7: Esc closes only the menu and returns focus to the trigger.
    await page.keyboard.press("Escape");
    const h7 = await page.evaluate(() => ({
      menu: !document.getElementById("agentMsgMenu")!.hidden, dialog: (document.getElementById("agentDialog") as HTMLDialogElement).open,
      focus: (document.activeElement as HTMLElement).dataset.msgId, expanded: document.activeElement!.getAttribute("aria-expanded"),
      popup: document.activeElement!.getAttribute("aria-haspopup"),
    }));
    assert.deepEqual(h7, { menu: false, dialog: true, focus: M1, expanded: "false", popup: "menu" }, "H7");
    pass("H6"); pass("H7", "first Esc");
    await page.keyboard.press("Enter");
    assert.equal(await menuOpen(page), true, "H4 enter");
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.action), "copy", "H4 arrow down");
    await page.keyboard.press("ArrowUp");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.action), "reply", "H4 arrow up");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "agentDraft", "H4 focus draft");
    await page.keyboard.type("キーボードだけで送る");
    const kbBody = await lastRequestBody(page, () => page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter"));
    assert.equal(kbBody.quote?.messageId, M1, "H4 quote");
    await page.locator('.thread-line.out[data-state="accepted"] .thread-quote').last().waitFor();
    pass("H4");

    // H8: dialog cancel (Android back) closes only the menu.
    await openViaTrigger(page, M1);
    await page.evaluate(() => document.getElementById("agentDialog")!.dispatchEvent(new Event("cancel", { cancelable: true })));
    assert.equal(await menuOpen(page), false);
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true, "H8");
    pass("H8");
    // H7 second Esc: the historical behaviour (dialog closes).
    await page.evaluate(() => (document.querySelector(".thread-actions-trigger[tabindex='0']") as HTMLElement).focus());
    await page.keyboard.press("Escape");
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
    pass("H7", "second Esc closes dialog");

    // I2 / I3 desktop.
    await page.locator("body[data-ready] #card .bot-chip").click();
    await page.locator(rowSel(M1)).waitFor();
    for (const [label, id] of [["first", "filler-0000"], ["agent", M1], ["owner", OWNER_OLD], ["long", LONG], ["last", LAST]] as const) {
      if (label === "first") { await page.evaluate(() => { document.getElementById("agentFeed")!.scrollTop = 0; }); await page.waitForTimeout(220); }
      else await center(page, id);
      const q = await pointIn(page, id);
      await page.mouse.click(q.x, q.y, { button: "right" });
      assert.equal(await menuOpen(page), true, "I2 open " + label);
      const r = await menuRect(page);
      assert(r.l >= r.d.l && r.t >= r.d.t && r.r <= r.d.r && r.b <= r.d.b, "I2 " + label + " " + JSON.stringify(r));
      await page.keyboard.press("Escape");
    }
    pass("I2");
    await replyTo(page, LONG);
    const dOverflow = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth,
      ...["agentDialog", "agentFeed"].map((id) => { const e = document.getElementById(id)!; return e.scrollWidth - e.clientWidth; })]);
    assert.deepEqual(dOverflow, [0, 0, 0], "I3 desktop");
    pass("I3", "1280");
    await openViaTrigger(page, M1);
    await screenshot(page, "qr04-1280-light-menu-bar-frame.png");
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());

    // I9: reduced motion jumps without smooth scroll or flashing.
    await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
    await page.waitForTimeout(200);
    await page.evaluate(() => (document.querySelectorAll(".thread-line.out .thread-quote")[0] as HTMLButtonElement).click());
    const i9 = await page.evaluate(() => {
      const row = document.querySelector(".is-quote-target") as HTMLElement;
      const copy = row.querySelector(".thread-copy")!;
      const feed = document.getElementById("agentFeed")!.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      return { motion: row.dataset.quoteMotion, animation: getComputedStyle(copy).animationName, inView: r.top >= feed.top - 1 && r.top < feed.bottom };
    });
    assert.deepEqual(i9, { motion: "static", animation: "none", inView: true }, "I9");
    pass("I9");
    await ctx.close();
  }

  // =========================================================================
  // I6 en / ja labels at 390px
  // =========================================================================
  for (const locale of ["ja-JP", "en-US"]) {
    const ctx = await newContext(browser, true, { locale });
    const page = await ctx.newPage();
    watch(page);
    await openChat(page);
    await openViaTrigger(page, M1);
    const clipped = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentMsgMenu [role=menuitem] span"))
      .map((s) => ({ text: s.textContent, cut: s.scrollWidth > s.clientWidth + 0.5 || s.getBoundingClientRect().right > document.getElementById("agentMsgMenu")!.getBoundingClientRect().right })));
    assert(clipped.every((c) => !c.cut), "I6 " + locale + " " + JSON.stringify(clipped));
    const r = await menuRect(page);
    assert(r.l >= 0 && r.r <= r.vw, "I6 bounds " + locale);
    await page.keyboard.press("Escape");
    if (locale === "en-US") {
      // eval P2-5: the owner's own message reads "your message", never "You's message".
      const labels = await page.evaluate((ids) => ids.map((id) =>
        document.querySelector(`#agentFeed .thread-line[data-msg-id="${id}"] .thread-actions-trigger`)!.getAttribute("aria-label")!), [OWNER_OLD, M1]);
      assert.match(labels[0]!, /^Actions for your message at /, "I6 en own trigger");
      assert.match(labels[1]!, /^Actions for Azara's message at /, "I6 en agent trigger");
      await replyTo(page, OWNER_OLD);
      const head = await page.evaluate(() => document.getElementById("agentReplyHead")!.textContent!);
      assert.match(head, /^Replying to your message \(/, "I6 en own bar " + head);
      assert.equal(await page.evaluate(() => document.body.innerHTML.includes("You's")), false, "I6 en no You's");
      pass("P2-5", labels[0] + " / " + head);
    }
    pass("I6", locale + " " + clipped.map((c) => c.text).join("/"));
    await ctx.close();
  }

  // =========================================================================
  // I7 / I8: 16 variants, measured on composited backgrounds
  // =========================================================================
  const themes = [{ id: "standard", mode: "dark" }, { id: "standard", mode: "light" }, ...surfaces];
  assert.equal(themes.length, 16);
  const table: string[] = ["| theme | menu text | menu text (overlap) | sep | bar head | bar snippet | frame head | frame snippet | rule | ring | select | highlight | radius |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
  {
    const ctx = await newContext(browser, true);
    const page = await ctx.newPage();
    watch(page);
    for (const { id, mode } of themes) {
      await openChat(page, "/?theme=" + id + (id === "standard" ? "&mode=" + mode + "&scheme=cobalt" : ""));
      await replyTo(page, M1);
      await openViaTrigger(page, M1);
      await page.evaluate(() => { const r = document.querySelector('#agentFeed .thread-line[data-msg-id="last-agent-01"]') as HTMLElement; r.dataset.selecting = "true"; });
      const m = await page.evaluate(() => {
        const ctx2 = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const paint = (css: string) => { ctx2.fillStyle = css; ctx2.fillRect(0, 0, 1, 1); };
        const lum = () => {
          const d = ctx2.getImageData(0, 0, 1, 1).data;
          const lin = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
          return .2126 * lin(d[0]! / 255) + .7152 * lin(d[1]! / 255) + .0722 * lin(d[2]! / 255);
        };
        const contrast = (el: Element, color: string) => {
          paint("white");
          const chain: Element[] = [];
          for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
          for (const layer of chain.reverse()) paint(getComputedStyle(layer).backgroundColor);
          const bg = lum();
          paint(color);
          const fg = lum();
          return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
        };
        const q = (s: string) => document.querySelector(s)!;
        const menu = q("#agentMsgMenu");
        const probe = document.createElement("span");
        probe.style.color = "var(--quote-rule)";
        menu.append(probe);
        const rule = getComputedStyle(probe).color;
        probe.remove();
        const items = Array.from(menu.querySelectorAll("[role=menuitem]"));
        const menuText = Math.min(...items.map((b) => contrast(b, getComputedStyle(b).color)));
        // The stronger card used when it has to sit on the brought-forward bubble.
        menu.toggleAttribute("data-overlap", true);
        const overlapText = Math.min(...items.map((b) => contrast(b, getComputedStyle(b).color)));
        menu.toggleAttribute("data-overlap", false);
        // The group hairline between Reply and Copy, and the side air of the card: the same left of
        // the icons as right of the longest words.
        const sepRow = menu.querySelector("[role=menuitem][data-action=reply] + [role=menuitem]")!;
        const sep = contrast(sepRow, getComputedStyle(sepRow, "::before").backgroundColor);
        const mr = menu.getBoundingClientRect();
        const iconLeft = Math.max(...items.filter((b) => (b as HTMLElement).dataset.action !== "reply").map((b) => b.querySelector("svg")!.getBoundingClientRect().left - mr.left));
        const wordsRight = Math.min(...items.map((b) => { const r = document.createRange(); r.selectNodeContents(b.querySelector("span")!); return mr.right - r.getBoundingClientRect().right; }));
        const frame = Array.from(document.querySelectorAll(".thread-line.out .thread-quote")).at(-1)!;
        const selectRow = q('#agentFeed .thread-line[data-msg-id="last-agent-01"] .thread-copy');
        const radiusOf = (sel: string) => getComputedStyle(q(sel)).borderTopLeftRadius;
        return {
          menuText,
          overlapText,
          sep,
          sideAir: [iconLeft, wordsRight],
          barHead: contrast(q("#agentReplyHead"), getComputedStyle(q("#agentReplyHead")).color),
          barSnippet: contrast(q("#agentReplySnippet"), getComputedStyle(q("#agentReplySnippet")).color),
          frameHead: contrast(frame.querySelector(".thread-quote-who")!, getComputedStyle(frame.querySelector(".thread-quote-who")!).color),
          frameSnippet: contrast(frame.querySelector(".thread-quote-snippet")!, getComputedStyle(frame.querySelector(".thread-quote-snippet")!).color),
          rule: contrast(frame, getComputedStyle(frame, "::after").backgroundColor),
          ring: contrast(menu, rule),
          select: contrast(selectRow.parentElement!, getComputedStyle(selectRow).outlineColor),
          highlight: contrast(q('#agentFeed .thread-line[data-msg-id="m1-agent-0001"]'), rule),
          radii: [radiusOf("#agentMsgMenu"), radiusOf("#agentMsgMenu [role=menuitem]"), radiusOf("#agentReplyBar"), getComputedStyle(frame).borderTopLeftRadius,
            radiusOf('#agentFeed .thread-line[data-msg-id="m1-agent-0001"] .thread-copy'), radiusOf(".chat-msg-scrim")],
          design: document.documentElement.dataset.design ?? "standard",
        };
      });
      const label = id + (id === "standard" ? "-" + mode : "");
      const detail = label + " " + JSON.stringify(m);
      assert.equal(m.design, id, detail);
      for (const k of ["menuText", "overlapText", "barHead", "barSnippet", "frameHead", "frameSnippet"] as const) assert(m[k] >= 4.5, k + " " + detail);
      for (const k of ["rule", "ring", "select", "highlight"] as const) assert(m[k] >= 3, k + " " + detail);
      // A visible hairline between the groups (it was about 1.28:1 on light cards).
      assert(m.sep >= 1.4, "sep " + detail);
      assert(Math.abs(m.sideAir[0]! - m.sideAir[1]!) <= 1.5, "side air " + detail);
      if (id === "eight" || id === "terminal") assert.deepEqual(m.radii, ["0px", "0px", "0px", "0px", "0px", "0px"], "I8 " + detail);
      {
        // Every theme: the sheet's edge goes under the one dim; the card lines up with the agent
        // bubble's left edge and the owner bubble's right edge, rim and border included.
        // Reduced motion still runs a near-zero transition: read the settled frame.
        await page.waitForTimeout(50);
        const agentShape = await cardShape(page, M1);
        const ad = label + " " + JSON.stringify(agentShape);
        assert(/rgba\(0, 0, 0, 0\)|transparent/.test(agentShape.edge.border) && agentShape.edge.clip === "padding-box", "I10 sheet edge " + ad);
        assert(Math.abs(agentShape.bubbleLeft - agentShape.rim - agentShape.menuLeft) < 0.6, "I10 flush left " + ad);
        if (agentShape.mode === "dark") assert(agentShape.menuShadowMax <= 0.3, "I10 soft card shadow " + ad);
        await page.keyboard.press("Escape");
        await center(page, OWNER_OLD);
        await openViaTrigger(page, OWNER_OLD);
        await page.waitForTimeout(50);
        const ownerShape = await cardShape(page, OWNER_OLD);
        assert(Math.abs(ownerShape.menuRight - (ownerShape.bubbleRight + ownerShape.rim)) < 0.6, "I10 flush right " + label + " " + JSON.stringify(ownerShape));
        if (id === "terminal") await screenshot(page, "qr07-390-terminal-owner-menu.png");
        await page.keyboard.press("Escape");
        await openViaTrigger(page, M1);
      }
      const f = (v: number) => v.toFixed(2);
      table.push(`| ${label} | ${f(m.menuText)} | ${f(m.overlapText)} | ${f(m.sep)} | ${f(m.barHead)} | ${f(m.barSnippet)} | ${f(m.frameHead)} | ${f(m.frameSnippet)} | ${f(m.rule)} | ${f(m.ring)} | ${f(m.select)} | ${f(m.highlight)} | ${m.radii.join(" ")} |`);
      // The selecting outline was only a contrast probe: keep it out of the shots.
      await page.evaluate(() => { delete (document.querySelector('#agentFeed .thread-line[data-msg-id="last-agent-01"]') as HTMLElement).dataset.selecting; });
      if (id === "terminal") await screenshot(page, "qr05-390-terminal-menu-bar.png");
      if (id === "standard" && mode === "light") await screenshot(page, "qr06-390-light-menu-bar.png");
      if (fixShots && fixShotThemes.has(label)) {
        // Review shot (opt-in): replying bar, quote frames and the menu on a quoted owner bubble.
        await page.keyboard.press("Escape");
        await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
        await page.waitForTimeout(220);
        const quoted = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentFeed .thread-line.out"))
          .filter((r) => r.querySelector(".thread-quote")).at(-2)!.dataset.msgId!);
        await center(page, quoted);
        await openViaTrigger(page, quoted);
        await page.waitForTimeout(250);
        const png = await page.screenshot({ animations: "disabled" });
        writeFileSync(join(fixShots, `qf-390-${label}.png`), png);
        console.log("fix shot", label);
      }
      await page.keyboard.press("Escape");
      await page.evaluate(() => document.getElementById("agentReplyCancel")!.click());
    }
    await ctx.close();
  }
  pass("I7", "16 variants");
  pass("I8", "eight/terminal 0px");
  pass("I10", "sheet edge dimmed, card flush with agent/owner bubbles, soft dark shadow (16 variants)");
  writeFileSync(join(shots, "contrast-table.md"), table.join("\n") + "\n");
  console.log(table.join("\n"));

  assert.deepEqual(errors, [], "page errors");
  console.log(`Chat quote reply passed: ${results.length} checks, no dialogs or page errors`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
