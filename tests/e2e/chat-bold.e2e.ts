// Bold in the agent chat on an Android-width phone (Standard dark), with synthetic text only.
// Covers both chat surfaces that show a bot's words:
//   1. reply bubbles (replies to owner messages sent from SWIPEDECK), and
//   2. the "latest preview" (Orca's own one-line, 200-character `lastSaid`), which shows a bot's
//      reports and mail replies that never become bubbles.
// It also measures how much darker/brighter bold text is than the same words in regular weight.
// SWIPEDECK_BOLD_PHASE=before only captures screenshots (no assertions), for before/after evidence.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium, type Browser, type Page } from "playwright-core";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const phase = process.env.SWIPEDECK_BOLD_PHASE === "before" ? "before" : "after";
const strict = phase === "after";
const shots = resolve(process.env.SWIPEDECK_BOLD_SHOTS_DIR || join(import.meta.dir, "../../.jade/bold-fix-shots"));
const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "chat-bold-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

const SAMPLE = "太字の見本";
const reply = [
  "### 今日のまとめ",
  `${SAMPLE}と **${SAMPLE}**`,
  "- **完了**: 記録の整理（**「次に使える知恵」**として保存）",
  "- **未着手**: 振り返りの共有",
  "**次の確認では、",
  "二行にまたがる太字**も読めるようにします。",
].join("\n");
// Orca flattens the bot's latest message to one line and cuts it at 200 characters, often mid-token.
const flatReport = [
  `${SAMPLE}と **${SAMPLE}** を比べます。比較の続きです。`,
  "- **公開版**: テストも通過。",
  "- **手元**: [記録の整理](item:12) の確認も済み。 `npm test` も成功。",
  "### 補足 次は **[共有の手順](item:13)** と [参考資料](https://example.org/guide) を",
  "まとめ、最後に **[共有の手順の見直し](item:14",
].join(" ");
const lastSaid = flatReport.slice(0, 200);
assert(lastSaid.endsWith("(item:14"), "fixture must end in a cut-off link: " + lastSaid.length);
const lastActivityAt = Date.now() - 60_000;

const entries: RawAgentReadEntry[] = [];
const agent = "Assistant";
const chat = { id: "notes", title: "記録の整理", home: true, lastActivityAt, lastSaid, lastAsked: "進み具合を教えてください。" };
const item = {
  number: 12, status: "needs-you", title: "チームの記録を整理する", owner: { name: agent }, chat,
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
        entries.push({ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: reply });
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default: throw Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

/** Decodes an 8-bit RGB(A) PNG (Chrome screenshots) into luminance values. */
function luminance(png: Buffer): Float64Array {
  let pos = 8, width = 0, height = 0, colorType = 6;
  const idat: Buffer[] = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString("ascii", pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colorType = data[9]!; }
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x]!;
      const a = x >= bpp ? px[y * stride + x - bpp]! : 0;
      const b = y > 0 ? px[(y - 1) * stride + x]! : 0;
      const c = y > 0 && x >= bpp ? px[(y - 1) * stride + x - bpp]! : 0;
      px[y * stride + x] = (filter === 1 ? v + a : filter === 2 ? v + b : filter === 3 ? v + ((a + b) >> 1) : filter === 4 ? v + paeth(a, b, c) : v) & 0xff;
    }
  }
  const lum = new Float64Array(width * height);
  for (let i = 0; i < lum.length; i++) lum[i] = .2126 * px[i * bpp]! + .7152 * px[i * bpp + 1]! + .0722 * px[i * bpp + 2]!;
  return lum;
}

/** Total ink of a text box: summed distance from the box's background (its most common luminance). */
async function ink(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<number> {
  const lum = luminance(await page.screenshot({ clip, animations: "disabled" }));
  const bins = new Map<number, number>();
  for (const v of lum) bins.set(Math.round(v), (bins.get(Math.round(v)) ?? 0) + 1);
  const bg = [...bins].sort((a, b) => b[1] - a[1])[0]![0];
  let sum = 0;
  for (const v of lum) sum += Math.abs(v - bg);
  return sum;
}

/** Ink ratio of `<strong>SAMPLE</strong>` against the same words in regular weight inside `root`. */
async function boldRatio(page: Page, root: string): Promise<number> {
  const boxes = await page.evaluate(({ root, sample }) => {
    const host = document.querySelector(root)!;
    host.scrollIntoView({ block: "center" });
    const strong = Array.from(host.querySelectorAll("strong")).find(s => s.textContent === sample && s.getClientRects().length === 1);
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let plain: DOMRect | null = null;
    for (let n = walker.nextNode(); n && !plain; n = walker.nextNode()) {
      if (n.parentElement?.closest("strong")) continue;
      const at = n.textContent!.indexOf(sample);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + sample.length);
      // A wrapped range would measure parts of two lines.
      if (range.getClientRects().length === 1) plain = range.getBoundingClientRect();
    }
    const box = (r: DOMRect | undefined | null) => r && { x: r.x, y: r.y, width: r.width, height: r.height };
    return { strong: box(strong?.getBoundingClientRect()), plain: box(plain) };
  }, { root, sample: SAMPLE });
  if (!boxes.strong || !boxes.plain) return Number.NaN;
  const pad = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x - 1, y: b.y - 1, width: b.width + 2, height: b.height + 2 });
  return (await ink(page, pad(boxes.strong))) / (await ink(page, pad(boxes.plain)));
}

async function shot(page: Page, file: string, scroll: () => void) {
  await page.evaluate(scroll);
  const png = await page.screenshot({ animations: "disabled" });
  const { width, height } = page.viewportSize()!;
  assert.equal(png.readUInt32BE(16), width * 2);
  assert.equal(png.readUInt32BE(20), height * 2);
  writeFileSync(join(shots, file), png);
  console.log(file, width * 2, height * 2);
}

let browser: Browser | undefined;
const errors: string[] = [];
try {
  mkdirSync(shots, { recursive: true });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 852 }, deviceScaleFactor: 2, locale: "ja-JP",
    isMobile: true, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce",
  });
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => { errors.push(dialog.message()); void dialog.dismiss(); });
  await page.goto(server.url.origin + "/?theme=standard&mode=dark");
  await page.locator("body[data-ready] #card .bot-chip").click();
  await page.locator("#agentDraft:enabled").waitFor();
  await page.locator("#agentFeed .thread-recent .thread-answer").waitFor();
  await page.fill("#agentDraft", "今日の進み具合をまとめてください。");
  await page.locator("#agentSend").click();
  await page.locator('#agentFeed .thread-line[data-role="agent"] .is-md').waitFor();
  await page.evaluate(() => document.fonts.ready);

  const result = await page.evaluate(() => {
    const preview = document.querySelector<HTMLElement>("#agentFeed .thread-recent .thread-answer")!;
    const bubble = document.querySelector<HTMLElement>('#agentFeed .thread-line[data-role="agent"] .is-md')!;
    const strongs = (el: Element) => Array.from(el.querySelectorAll("strong")).map(s => s.textContent);
    const weight = (el: Element | null) => (el ? getComputedStyle(el).fontWeight : "");
    const unsafe = Array.from(document.querySelectorAll("#agentFeed *")).filter(el =>
      el.matches("script,iframe,object,embed,style,form") || el.getAttributeNames().some(name => /^on/i.test(name)));
    return {
      previewText: preview.textContent!, previewStrong: strongs(preview),
      previewChips: Array.from(preview.querySelectorAll(".orig-md-item-ref")).map(c => c.textContent),
      previewCode: Array.from(preview.querySelectorAll("code")).map(c => c.textContent),
      previewLinks: Array.from(preview.querySelectorAll("a")).map(a => a.getAttribute("href")),
      bubbleText: bubble.textContent!, bubbleStrong: strongs(bubble),
      weights: { body: weight(bubble), strong: weight(bubble.querySelector("strong")), preview: weight(preview), previewStrong: weight(preview.querySelector("strong")) },
      family: getComputedStyle(bubble).fontFamily,
      unsafe: unsafe.length,
    };
  });
  const bubbleRatio = await boldRatio(page, '#agentFeed .thread-line[data-role="agent"] .is-md');
  const previewRatio = await boldRatio(page, "#agentFeed .thread-recent .thread-answer");
  console.log(phase, JSON.stringify({ ...result, bubbleRatio: +bubbleRatio.toFixed(3), previewRatio: +previewRatio.toFixed(3) }));
  // Which faces actually paint the bold words (the web font has no bold face, so Chrome synthesizes it).
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: '#agentFeed .thread-line[data-role="agent"] .is-md strong' });
  const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
  console.log("bold faces", JSON.stringify(fonts));
  await cdp.detach();
  await shot(page, `${phase}-390x852-standard-dark-chat@2x.png`, () => {
    document.getElementById("agentFeed")!.scrollTop = 0;
  });
  // Close-up of the preview and the reply bubble (same device scale), for comparing stroke weight.
  const feed = (await page.locator("#agentFeed").boundingBox())!;
  const bubbleBox = (await page.locator('#agentFeed .thread-line[data-role="agent"]').boundingBox())!;
  const closeup = await page.screenshot({
    animations: "disabled",
    clip: { x: feed.x, y: feed.y, width: feed.width, height: Math.min(bubbleBox.y + bubbleBox.height + 8, feed.y + feed.height) - feed.y },
  });
  writeFileSync(join(shots, `${phase}-390x852-standard-dark-closeup@2x.png`), closeup);
  console.log(`${phase}-390x852-standard-dark-closeup@2x.png`, closeup.readUInt32BE(16), closeup.readUInt32BE(20));

  assert.deepEqual(errors, []);
  assert.equal(result.unsafe, 0);
  // Bubbles already rendered bold before this fix; a bold run across a soft line break is new.
  assert(result.bubbleStrong.includes(SAMPLE) && result.bubbleStrong.includes("完了"), JSON.stringify(result));
  if (strict) {
    assert(!result.bubbleText.includes("**"), result.bubbleText);
    assert(result.bubbleStrong.includes("次の確認では、\n二行にまたがる太字"), JSON.stringify(result.bubbleStrong));
    // The preview shows Markdown too: bold, inline code, item chips and safe links. The cut link's
    // syntax goes. Orca cut it at 200 characters (no journal holds the reply here), so it ends in
    // "…" and the bold the cut left open is closed after it: no `**` shows.
    assert.deepEqual(result.previewStrong, [SAMPLE, "公開版", "手元", "#13共有の手順", "共有の手順の見直し\u2026"]);
    assert.deepEqual(result.previewChips, ["#12記録の整理", "#13共有の手順"]);
    assert.deepEqual(result.previewCode, ["npm test"]);
    assert.deepEqual(result.previewLinks, ["https://example.org/guide"]);
    assert(!/\]\(|###|\[共有の手順の見直し/.test(result.previewText), result.previewText);
    assert(result.previewText.endsWith("最後に 共有の手順の見直し\u2026"), result.previewText);
    assert(!result.previewText.includes("**"), result.previewText);
    // Bold has to stand out on the phone: clearly more ink than the same words in regular weight.
    assert(bubbleRatio >= 1.3, `bubble bold ink ratio ${bubbleRatio}`);
    assert(previewRatio >= 1.3, `preview bold ink ratio ${previewRatio}`);
  }
  console.log(`Chat bold ${phase}: passed`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
