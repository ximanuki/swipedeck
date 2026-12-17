// Item #445 E2E: the answer history shows the media of the newest answered questions per bot.
// Ephemeral 127.0.0.1:0 server, inbox provider only, synthetic data only (generated pictures,
// fictional bot names, no real conversations). Checks:
//   - One bot answers 4 questions with a picture each: the 1st loses its media (quiet "expired"
//     note, no broken image, file deleted from <data dir>/history-media), the 2nd-4th show a
//     thumbnail in the history list that opens the card's fullscreen viewer, and closing it returns
//     to the history sheet. Another bot's media is untouched.
//   - The same thumbnails appear in the bot's history (agent dialog) and in the history detail.
//   - Nothing Phone (2a)-sized viewport (412×915, Android Chrome UA, touch): thumbnails >= 44px,
//     no colored tap highlight, 0px horizontal overflow, WCAG AA (>= 4.5:1) for the expired note
//     and row texts in every theme (Standard Light/Dark + every design).
//   - @2x screenshots (IHDR/IDAT/IEND only) into .jade/history-media-shots/.

import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { generateDemoWav } from "../../src/server/sandbox-media";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { HistoryResponse } from "../../src/shared/types";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "history-media-shots");
const INBOX_TOKEN = "e".repeat(40);
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 15; A142) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("chromium"),
    Bun.which("google-chrome"),
    Bun.which("chrome"),
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Set SWIPEDECK_CHROME to your Chrome/Chromium executable.");
  return found;
}

function saveCleanPng(path: string, png: Buffer): { width: number; height: number } {
  const kept: Buffer[] = [png.subarray(0, 8)];
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString("ascii", off + 4, off + 8);
    const end = off + 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") kept.push(png.subarray(off, end));
    off = end;
    if (type === "IEND") break;
  }
  const clean = Buffer.concat(kept);
  writeFileSync(path, clean);
  return { width: clean.readUInt32BE(16), height: clean.readUInt32BE(20) };
}

/** Synthetic picture: abstract shapes + a label, rendered by Chrome (no real content). */
async function makePicture(browser: Browser, path: string, label: string, hue: number): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 480, height: 300 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.setContent(`<!doctype html><body style="margin:0;width:480px;height:300px;overflow:hidden;font-family:system-ui,sans-serif;
    background:linear-gradient(135deg,hsl(${hue} 70% 55%),hsl(${(hue + 50) % 360} 70% 35%));color:#fff">
    <div style="position:absolute;left:36px;top:40px;width:180px;height:180px;border-radius:50%;background:hsl(${(hue + 180) % 360} 80% 70% / .55)"></div>
    <div style="position:absolute;right:40px;bottom:36px;width:220px;height:120px;border-radius:18px;background:rgba(255,255,255,.22)"></div>
    <div style="position:absolute;left:36px;bottom:34px;font-size:40px;font-weight:800;letter-spacing:.02em">${label}</div></body>`);
  writeFileSync(path, await p.screenshot({ type: "png" }));
  await ctx.close();
}

const SVG_CHART = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200">
<rect width="320" height="200" fill="#f4f1ea"/><g fill="#2f6f8f"><rect x="30" y="110" width="36" height="70"/><rect x="86" y="80" width="36" height="100"/>
<rect x="142" y="50" width="36" height="130"/><rect x="198" y="95" width="36" height="85"/><rect x="254" y="30" width="36" height="150"/></g>
<line x1="20" y1="180" x2="300" y2="180" stroke="#333" stroke-width="2"/></svg>`;

async function setScheme(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => {
    localStorage.removeItem("swipedeck.design");
    document.documentElement.removeAttribute("data-design");
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "ink", mode: m });
  }, mode);
  await sleep(150);
}

async function openHistory(page: Page): Promise<void> {
  await page.locator("#openQueue").tap();
  await page.waitForSelector("#mobileHistory:visible");
  await page.locator("#mobileHistory").tap();
  await page.waitForSelector("#historyBackdrop:not([hidden])");
  await page.waitForSelector("#historyList .hist-row-btn");
  await page.waitForFunction(() => {
    const sh = document.getElementById("historySheet");
    return !!sh && sh.getAnimations().length === 0;
  });
  // Thumbnails decoded (a broken image would have been swapped for an icon tile).
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLImageElement>("#historyList .hm-thumb img")].every((i) => i.complete && i.naturalWidth > 0),
  );
  await sleep(120);
}

async function closeHistory(page: Page): Promise<void> {
  await page.locator("#historyClose").tap();
  await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
}

interface RowAudit {
  overflow: number;
  minThumb: number;
  tapHighlights: string[];
  minContrast: number;
  worst: string;
  brokenImages: number;
}

/** Contrast of texts on the history rows + thumbnail sizes inside `root`. */
async function auditRows(page: Page, root: string): Promise<RowAudit> {
  return page.evaluate((rootSel) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const parse = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (fg: number[], bg: number[]) => {
      const a = fg[3]! + bg[3]! * (1 - fg[3]!);
      return [0, 1, 2].map((i) => (fg[i]! * fg[3]! + bg[i]! * bg[3]! * (1 - fg[3]!)) / (a || 1)).concat(a);
    };
    const bgOf = (el: Element) => {
      const layers: number[][] = [];
      for (let cur: Element | null = el; cur; cur = cur.parentElement) {
        const c = parse(getComputedStyle(cur).backgroundColor);
        if (c[3] > 0) layers.push(c);
      }
      let out = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i--) out = over(layers[i]!, out);
      return out;
    };
    const lum = (c: number[]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const ratio = (a: number[], b: number[]) => {
      const x = lum(a), y = lum(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    const rootEl = document.querySelector(rootSel)!;
    let minContrast = Infinity;
    let worst = "";
    for (const sel of [".hm-expired", ".hist-title", ".hist-summary", ".hist-who", ".thread-subject", ".thread-answer", ".thread-meta"]) {
      for (const el of rootEl.querySelectorAll(sel)) {
        const fg = over(parse(getComputedStyle(el).color), bgOf(el));
        const r = Math.round(ratio(fg, bgOf(el)) * 100) / 100;
        if (r < minContrast) {
          minContrast = r;
          worst = `${sel} ${r}:1`;
        }
      }
    }
    const thumbs = [...rootEl.querySelectorAll<HTMLElement>(".hm-thumb")];
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      minThumb: Math.min(...thumbs.map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height))),
      tapHighlights: [...new Set(thumbs.map((b) => getComputedStyle(b).getPropertyValue("-webkit-tap-highlight-color")))],
      minContrast,
      worst,
      brokenImages: [...rootEl.querySelectorAll<HTMLImageElement>("img")].filter((i) => i.complete && i.naturalWidth === 0).length,
    };
  }, root);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "sd-hist-media-e2e-"));
  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "inbox",
    liveEnabled: true,
    ssePollMs: 60_000,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    inboxToken: INBOX_TOKEN,
    inboxStorePath: join(tmp, "inbox.json"),
    historyStorePath: join(tmp, "history.json"),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  let browser: Browser | undefined;

  const ask = async (agent: string, title: string, media: Array<{ path: string; name: string }>) => {
    const res = await fetch(`${baseUrl}/api/inbox/asks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${INBOX_TOKEN}` },
      body: JSON.stringify({ agent, title, context: "合成データのレビュー依頼です。", question: "この案で進めますか？", options: [{ label: "進める" }, { label: "作り直す" }], media }),
    });
    const text = await res.text();
    assert.equal(res.status, 201, `ask failed: ${text}`);
    return JSON.parse(text) as { id: string; cardId: string; itemNumber: number };
  };
  const decide = async (a: { cardId: string; itemNumber: number }, botName: string) => {
    const res = await fetch(`${baseUrl}/api/decide`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, "x-swipedeck-token": app.token },
      body: JSON.stringify({ cardId: a.cardId, botName, itemNumber: a.itemNumber, direction: "right", mode: "live", confirmLive: true }),
    });
    const text = await res.text();
    assert.equal(res.status, 200, `decide failed: ${text}`);
    await app.providerRegistry.historyMedia!.whenIdle();
  };

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true });

    // ---- Seed: PixelBot answers 4 questions with one picture each; ChartBot answers 1 (SVG + audio).
    const pixel: Array<{ id: string; cardId: string; itemNumber: number }> = [];
    for (let i = 1; i <= 4; i++) {
      const p = join(tmp, `frame-${i}.png`);
      await makePicture(browser, p, `Frame ${i}`, [210, 20, 150, 280][i - 1]!);
      const a = await ask("PixelBot", `表紙案 ${i} のレビュー`, [{ path: p, name: `frame-${i}.png` }]);
      await fetch(`${baseUrl}/api/queue`, { headers: { "x-swipedeck-token": app.token } });
      await decide(a, "PixelBot");
      pixel.push(a);
    }
    writeFileSync(join(tmp, "chart.svg"), SVG_CHART);
    writeFileSync(join(tmp, "memo.wav"), generateDemoWav(1.0));
    const chart = await ask("ChartBot", "グラフ配色の確認", [
      { path: join(tmp, "chart.svg"), name: "chart.svg" },
      { path: join(tmp, "memo.wav"), name: "memo.wav" },
    ]);
    await decide(chart, "ChartBot");
    // A pending PixelBot card keeps the deck (and its bot chip) on screen.
    await ask("PixelBot", "次の表紙案のレビュー", []);

    // ---- API + disk: 1st answer expired, 2nd-4th kept, files gone from disk.
    const hist = (await (await fetch(`${baseUrl}/api/history?limit=20`, { headers: { "x-swipedeck-token": app.token } })).json()) as HistoryResponse;
    const row = (id: string) => hist.items.find((r) => r.id === `inbox:${id}`)!;
    assert.equal(row(pixel[0]!.id).media, undefined, "1st answer keeps no media");
    assert.equal(row(pixel[0]!.id).mediaExpired, 1, "1st answer is marked expired");
    for (const a of pixel.slice(1)) assert.equal(row(a.id).media?.length, 1, "2nd-4th answers keep their picture");
    assert.equal(row(chart.id).media?.length, 2, "another bot's media is untouched");
    const stored = readdirSync(join(tmp, "history-media")).filter((n) => /^[0-9a-f]{32}\.(png|svg|wav)$/.test(n));
    assert.equal(stored.length, 5, `expected 3 + 2 stored copies, got ${stored.length}`);
    assert.ok(!readdirSync(join(tmp, "history-media")).some((n) => n.includes("frame")), "stored names never reuse the bot's file names");

    // ---- Phone: Nothing Phone (2a)-sized viewport, Android Chrome.
    const ctx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      screen: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      userAgent: ANDROID_UA,
      locale: "ja-JP",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await setScheme(page, "light");
    await page.evaluate(() => document.fonts.ready);

    // History list (light)
    await openHistory(page);
    const listState = await page.evaluate((ids) => {
      const q = (id: string) => document.querySelector(`#historyList [data-testid="history-inbox:${id}"]`)!;
      return {
        firstThumbs: q(ids[0]!).querySelectorAll(".hm-thumb").length,
        firstExpired: q(ids[0]!).querySelector(".hm-expired")?.textContent ?? "",
        firstImgs: q(ids[0]!).querySelectorAll("img:not(.bot-av-hist)").length,
        keptThumbs: ids.slice(1).map((id) => q(id).querySelectorAll(".hm-thumb img").length),
      };
    }, pixel.map((a) => a.id));
    assert.equal(listState.firstThumbs, 0, "expired row shows no thumbnail");
    assert.equal(listState.firstExpired, "メディアは保存期間切れ", "expired row shows the quiet note");
    assert.equal(listState.firstImgs, 0, "expired row has no (broken) image");
    assert.deepEqual(listState.keptThumbs, [1, 1, 1], "rows 2-4 show their picture");

    const light = await auditRows(page, "#historyList");
    assert.equal(light.overflow, 0, "0px overflow");
    assert.ok(light.minThumb >= 44, `thumbnail ${light.minThumb}px < 44px`);
    assert.deepEqual(light.tapHighlights, ["rgba(0, 0, 0, 0)"], "no colored tap highlight");
    assert.ok(light.minContrast >= 4.5, `WCAG AA (light): ${light.worst}`);
    assert.equal(light.brokenImages, 0);
    const s1 = saveCleanPng(join(SHOTS, "hm01-history-list-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(s1, { width: 824, height: 1830 });

    // Tap the 4th answer's thumbnail -> card fullscreen viewer -> close -> back on the history sheet.
    await page.locator(`[data-testid="history-media-open-inbox:${pixel[3]!.id}-0"]`).first().tap();
    await page.waitForSelector("#fs:not([hidden]) #fsFrame img");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame img");
      return !!img && img.complete && img.naturalWidth > 0;
    });
    const fsState = await page.evaluate(() => ({
      title: document.getElementById("fsTitle")?.textContent ?? "",
      counter: document.getElementById("fsCounter")?.textContent ?? "",
      src: document.querySelector<HTMLImageElement>("#fsFrame img")?.getAttribute("src") ?? "",
      sheetHidden: document.getElementById("historyBackdrop")?.hidden ?? false,
    }));
    assert.equal(fsState.title, "frame-4.png");
    assert.match(fsState.src, /^\/api\/history-media\/[0-9a-f]{32}$/);
    assert.equal(fsState.sheetHidden, true, "history sheet steps aside while the viewer is open");
    await sleep(200);
    const s4 = saveCleanPng(join(SHOTS, "hm04-fullscreen-from-history-mobile.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(s4, { width: 824, height: 1830 });
    await page.locator("#fsClose").tap();
    await page.waitForSelector("#fs[hidden]", { state: "hidden" });
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hm-thumb");

    // ChartBot: SVG thumbnail + audio icon tile; the audio tile opens the viewer at index 1.
    const chartRow = await page.evaluate((id) => {
      const li = document.querySelector(`#historyList [data-testid="history-inbox:${id}"]`)!;
      return [...li.querySelectorAll<HTMLElement>(".hm-thumb")].map((b) => b.className);
    }, chart.id);
    assert.deepEqual(chartRow, ["hm-thumb kind-svg", "hm-thumb kind-audio"]);

    // Detail view of the 3rd answer shows the same media.
    await page.locator(`[data-testid="history-row-btn-inbox:${pixel[2]!.id}"]`).tap();
    await page.waitForSelector(`#historyDetailView:not([hidden]) .hd-media .hm-thumb img`);
    await page.locator("#historyDetailBack").tap();
    await page.waitForSelector("#historyListView:not([hidden])");

    // Dark scheme
    await closeHistory(page);
    await setScheme(page, "dark");
    await openHistory(page);
    const dark = await auditRows(page, "#historyList");
    assert.ok(dark.minContrast >= 4.5, `WCAG AA (dark): ${dark.worst}`);
    assert.equal(dark.overflow, 0);
    const s2 = saveCleanPng(join(SHOTS, "hm02-history-list-mobile-dark.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(s2, { width: 824, height: 1830 });
    await closeHistory(page);

    // Bot history (agent dialog), dark.
    await page.locator("#card .bot-chip").tap();
    await page.waitForSelector("#agentDialog[open]:not([data-busy])");
    await page.waitForFunction(() => {
      const d = document.getElementById("agentDialog")!;
      return d.dataset.view === "history" || !(document.getElementById("agentHistory") as HTMLButtonElement).disabled;
    });
    if ((await page.getAttribute("#agentDialog", "data-view")) !== "history") await page.locator("#agentHistory").tap();
    await page.waitForSelector('#agentDialog[data-view="history"] .thread-record .hm-thumb img');
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLImageElement>("#agentDialog .hm-thumb img")].every((i) => i.complete && i.naturalWidth > 0),
    );
    await sleep(250);
    const agentAudit = await auditRows(page, "#agentDialog");
    assert.ok(agentAudit.minContrast >= 4.5, `WCAG AA (bot history, dark): ${agentAudit.worst}`);
    assert.ok(agentAudit.minThumb >= 44);
    assert.equal(agentAudit.overflow, 0);
    const agentState = await page.evaluate(() => ({
      thumbs: document.querySelectorAll("#agentDialog .thread-record .hm-thumb").length,
      expired: document.querySelectorAll("#agentDialog .thread-record .hm-expired").length,
    }));
    assert.deepEqual(agentState, { thumbs: 3, expired: 1 }, "bot history: 3 kept pictures + 1 expired note");
    const s3 = saveCleanPng(join(SHOTS, "hm03-bot-history-mobile-dark.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(s3, { width: 824, height: 1830 });
    // Light bot history too.
    await setScheme(page, "light");
    await sleep(150);
    const agentLight = await auditRows(page, "#agentDialog");
    assert.ok(agentLight.minContrast >= 4.5, `WCAG AA (bot history, light): ${agentLight.worst}`);
    const s5 = saveCleanPng(join(SHOTS, "hm05-bot-history-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(s5, { width: 824, height: 1830 });
    // Thumbnail opens the viewer from the bot history and comes back.
    await page.locator("#agentDialog .thread-record .hm-thumb").first().tap();
    await page.waitForSelector("#fs:not([hidden]) #fsFrame img");
    await page.locator("#fsClose").tap();
    await page.waitForSelector('#agentDialog[open][data-view="history"] .hm-thumb');
    await page.keyboard.press("Escape");
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // ---- Every theme: contrast, overflow, 44px, square corners on retro themes.
    const variants = [
      { id: "standard-light", url: `${baseUrl}/?design=standard`, mode: "light" as const },
      { id: "standard-dark", url: `${baseUrl}/?design=standard`, mode: "dark" as const },
      ...surfaces.map((s) => ({ id: s.id, url: `${baseUrl}/?design=${s.id}`, mode: undefined })),
    ];
    for (const v of variants) {
      await page.goto(v.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #card:visible");
      if (v.mode) await setScheme(page, v.mode);
      await openHistory(page);
      const a = await auditRows(page, "#historyList");
      assert.equal(a.overflow, 0, `${v.id}: overflow ${a.overflow}px`);
      assert.ok(a.minThumb >= 44, `${v.id}: thumbnail ${a.minThumb}px`);
      assert.ok(a.minContrast >= 4.5, `${v.id}: WCAG AA failed: ${a.worst}`);
      if (v.id === "eight" || v.id === "terminal") {
        const radius = await page.evaluate(() => getComputedStyle(document.querySelector("#historyList .hm-thumb")!).borderRadius);
        assert.equal(radius, "0px", `${v.id}: square thumbnails`);
      }
      await closeHistory(page);
    }

    // ---- Missing copies (P2-3): deleted from outside -> the same quiet "expired" note; a copy that fails
    // to load in the browser leaves the strip and the fullscreen list; never a broken image anywhere.
    const storeDir = join(tmp, "history-media");
    const pixel2 = row(pixel[1]!.id).media![0]!;
    rmSync(join(storeDir, `${pixel2.id}.png`)); // removed on disk while the server runs
    const chartSvg = row(chart.id).media!.find((m) => m.kind === "svg")!;
    const pixel3 = row(pixel[2]!.id).media![0]!;
    // The browser fails to load these two (as if the copy vanished after the list was fetched).
    await page.route((u) => u.pathname === pixel3.url || u.pathname === chartSvg.url, (r) => r.fulfill({ status: 404, body: "" }));
    await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await setScheme(page, "light");
    await openHistory(page);
    await page.waitForSelector(`#historyList [data-testid="history-media-expired-inbox:${pixel[2]!.id}"]`);
    await page.waitForFunction((id) => document.querySelectorAll(`#historyList [data-testid="history-inbox:${id}"] .hm-thumb`).length === 1, chart.id);
    const missing = await page.evaluate((ids) => {
      const q = (id: string) => document.querySelector(`#historyList [data-testid="history-inbox:${id}"]`)!;
      return {
        row2: q(ids.p2).querySelector(".hm-expired")?.textContent ?? "",
        row3: q(ids.p3).querySelector(".hm-expired")?.textContent ?? "",
        row4: q(ids.p4).querySelectorAll(".hm-thumb img").length,
        chartKinds: [...q(ids.chart).querySelectorAll(".hm-thumb")].map((b) => b.className),
        broken: [...document.querySelectorAll<HTMLImageElement>("#historyList img")].filter((i) => i.complete && i.naturalWidth === 0).length,
      };
    }, { p2: pixel[1]!.id, p3: pixel[2]!.id, p4: pixel[3]!.id, chart: chart.id });
    assert.equal(missing.row2, "メディアは保存期間切れ", "a copy deleted on disk reads as expired");
    assert.equal(missing.row3, "メディアは保存期間切れ", "a thumbnail that cannot load reads as expired");
    assert.equal(missing.row4, 1, "untouched rows keep their picture");
    assert.deepEqual(missing.chartKinds, ["hm-thumb kind-audio"], "the failed SVG tile left the strip");
    assert.equal(missing.broken, 0, "no broken image in the history list");
    const s6 = saveCleanPng(join(SHOTS, "hm06-missing-copies-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(s6, { width: 824, height: 1830 });
    // The remaining tile opens the viewer with only what is still shown (no broken image in its strip).
    await page.locator(`[data-testid="history-media-open-inbox:${chart.id}-1"]`).first().tap();
    await page.waitForSelector("#fs:not([hidden])");
    await sleep(200);
    const fsMissing = await page.evaluate(() => ({
      title: document.getElementById("fsTitle")?.textContent ?? "",
      thumbs: document.querySelectorAll("#fs .fs-thumb").length,
      broken: [...document.querySelectorAll<HTMLImageElement>("#fs img")].filter((i) => i.complete && i.naturalWidth === 0).length,
    }));
    assert.equal(fsMissing.title, "memo.wav");
    assert.equal(fsMissing.thumbs, 0, "a single remaining piece needs no strip");
    assert.equal(fsMissing.broken, 0, "no broken image in the viewer");
    await page.locator("#fsClose").tap();
    await page.waitForSelector("#fs[hidden]", { state: "hidden" });
    await page.unrouteAll();
    const apiAfter = (await (await fetch(`${baseUrl}/api/history?limit=20`, { headers: { "x-swipedeck-token": app.token } })).json()) as HistoryResponse;
    const after = apiAfter.items.find((r) => r.id === `inbox:${pixel[1]!.id}`)!;
    assert.equal(after.media, undefined);
    assert.equal(after.mediaExpired, 1, "the API marks the deleted copy's row expired");

    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`);
    await ctx.close();

    // No private identifiers in the PNGs we keep (synthetic content, stripped metadata chunks).
    for (const f of readdirSync(SHOTS)) {
      const bytes = readFileSync(join(SHOTS, f));
      assert.ok(!bytes.includes(Buffer.from(tmp)), `${f} leaks a temp path`);
    }
    console.log(`history-media e2e: OK (${variants.length} themes audited) -> ${SHOTS}`);
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
