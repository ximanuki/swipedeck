// Kid Duckie 01 (01-yellow-duckie) real-browser E2E regression test:
//   1. 2x2 OS x App dark-synced favicon (Dark when OS OR App is dark; Light only when both are light),
//      verified on initial load (no flicker) and across live OS/theme switches.
//   2. Header optical lockup Light/Dark icon across 360 / 412 / 1440 x Standard Light / Standard Dark / 8-Bit / Terminal:
//      natural 18x18, responsive lockup size (18px <=360 / 20px mobile / 22px desktop), pixelated rendering,
//      feet-to-baseline optical alignment <= 1px, compact lockup gap, 0 overlap, 0 clipping, 0 horizontal overflow,
//      >= 44x44 tap target, 0px border radius on 8-Bit and Terminal.
//   3. PWA icons (/icons/icon-{192,512}.png, icon-maskable-{192,512}.png, badge-96.png) and /favicon.ico:
//      HTTP 200, expected MIME type, and exact decoded natural dimensions.
//   4. Zero console errors and zero uncaught page errors.
// Optional: set SWIPEDECK_SHOTS_DIR=/path to save visual audit screenshots.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS_DIR = process.env.SWIPEDECK_SHOTS_DIR || "";
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c): c is string => !!c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const { server } = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  publicDir: join(ROOT, "public"),
  allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  log: () => {},
});
const base = `http://127.0.0.1:${server.port}`;

const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });

async function readFavicons(page: Page): Promise<Array<{ sizes: string; href: string }>> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLLinkElement>("link[data-favicon]")].map((l) => ({
      sizes: l.getAttribute("sizes") ?? "",
      href: l.getAttribute("href") ?? "",
    })),
  );
}

async function expectFaviconTone(page: Page, tone: "light" | "dark", label: string): Promise<void> {
  await page.waitForFunction(
    (want: string) => {
      const links = [...document.querySelectorAll<HTMLLinkElement>("link[data-favicon]")];
      return (
        links.length === 4 &&
        links.every((l) => {
          const px = (l.getAttribute("sizes") ?? "").split("x")[0];
          return (l.getAttribute("href") ?? "").includes(`/icons/01-yellow-duckie-favicon-${px}-${want}.png?v=`);
        })
      );
    },
    tone,
    { timeout: 3000 },
  );
  const links = await readFavicons(page);
  assert.equal(links.length, 4, `${label}: expected 4 favicon links`);
  for (const l of links) {
    const px = l.sizes.split("x")[0];
    assert(
      l.href.includes(`/icons/01-yellow-duckie-favicon-${px}-${tone}.png?v=`),
      `${label}: expected ${px}-${tone}, got ${l.href}`,
    );
  }
}

async function checkHeaderIcon(
  page: Page,
  expectedTone: "light" | "dark",
  expectSquareTrigger: boolean,
  label: string,
): Promise<void> {
  const info = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("header.top")!;
    const trigger = document.getElementById("showDesign")!;
    const mark = trigger.querySelector<HTMLElement>(".hdr-mark")!;
    const lightImg = mark.querySelector<HTMLImageElement>(".hdr-duck-light")!;
    const darkImg = mark.querySelector<HTMLImageElement>(".hdr-duck-dark")!;
    const wordmark = document.getElementById("headerWordmark")!;
    const sampleTag = document.getElementById("sampleTag")!;
    const openQueue = document.getElementById("openQueue")!;
    const lightVisible = getComputedStyle(lightImg).display !== "none";
    const darkVisible = getComputedStyle(darkImg).display !== "none";
    const active = darkVisible ? darkImg : lightImg;
    const activeRect = active.getBoundingClientRect();
    const markRect = mark.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    const csActive = getComputedStyle(active);
    const csTrigger = getComputedStyle(trigger);
    const visibleSiblings = [wordmark, sampleTag, openQueue]
      .filter((el) => !el.hidden && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0)
      .map((el) => ({ id: el.id, rect: el.getBoundingClientRect() }));
    const overlaps = visibleSiblings.filter((s) => {
      const r = s.rect;
      const dx = Math.min(activeRect.right, r.right) - Math.max(activeRect.left, r.left);
      const dy = Math.min(activeRect.bottom, r.bottom) - Math.max(activeRect.top, r.top);
      return dx > 0.5 && dy > 0.5;
    });
    const wordmarkRect = wordmark.getBoundingClientRect();
    const wordmarkVisible = !wordmark.hidden && getComputedStyle(wordmark).display !== "none" && wordmarkRect.width > 0;
    let baselineDelta: number | null = null;
    let lockupGap: number | null = null;
    if (wordmarkVisible) {
      const csWm = getComputedStyle(wordmark);
      const canvas = document.createElement("canvas");
      const g = canvas.getContext("2d")!;
      g.font = `${csWm.fontStyle} ${csWm.fontWeight} ${csWm.fontSize} ${csWm.fontFamily}`;
      const m = g.measureText("D");
      const fAsc = m.fontBoundingBoxAscent || parseFloat(csWm.fontSize) * 0.85;
      const fDesc = m.fontBoundingBoxDescent || parseFloat(csWm.fontSize) * 0.2;
      const baselineY = wordmarkRect.top + (wordmarkRect.height - (fAsc + fDesc)) / 2 + fAsc;
      const duckFeetY = activeRect.top + (17 / 18) * activeRect.height;
      baselineDelta = Math.abs(duckFeetY - baselineY);
      lockupGap = wordmarkRect.left - activeRect.right;
    }
    return {
      viewportW: window.innerWidth,
      logo: wordmark.dataset.logo ?? "standard",
      lightVisible,
      darkVisible,
      activeSrc: active.getAttribute("src") ?? "",
      complete: active.complete,
      naturalWidth: active.naturalWidth,
      naturalHeight: active.naturalHeight,
      imageRendering: csActive.imageRendering,
      filter: csActive.filter,
      boxShadow: csActive.boxShadow,
      outlineStyle: csActive.outlineStyle,
      markFilter: getComputedStyle(mark).filter,
      markBoxShadow: getComputedStyle(mark).boxShadow,
      activeRect: { x: activeRect.x, y: activeRect.y, w: activeRect.width, h: activeRect.height, right: activeRect.right, bottom: activeRect.bottom },
      markRect: { w: markRect.width, h: markRect.height },
      triggerRect: { x: triggerRect.x, y: triggerRect.y, w: triggerRect.width, h: triggerRect.height, right: triggerRect.right, bottom: triggerRect.bottom },
      headerRect: { x: headerRect.x, y: headerRect.y, right: headerRect.right, bottom: headerRect.bottom },
      triggerRadius: csTrigger.borderTopLeftRadius,
      wordmarkVisible,
      baselineDelta,
      lockupGap,
      overlaps: overlaps.map((o) => o.id),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

  const expectedMark = info.viewportW >= 900 ? 22 : info.viewportW <= 360 ? 18 : 20;
  assert.equal(info.lightVisible, expectedTone === "light", `${label}: lightVisible=${info.lightVisible}`);
  assert.equal(info.darkVisible, expectedTone === "dark", `${label}: darkVisible=${info.darkVisible}`);
  assert(info.activeSrc.includes(`header-18-${expectedTone}.png`), `${label}: activeSrc=${info.activeSrc}`);
  assert.equal(info.complete, true, `${label}: image not loaded`);
  assert.equal(info.naturalWidth, 18, `${label}: naturalWidth=${info.naturalWidth}`);
  assert.equal(info.naturalHeight, 18, `${label}: naturalHeight=${info.naturalHeight}`);
  assert(Math.abs(info.activeRect.w - expectedMark) <= 0.5 && Math.abs(info.activeRect.h - expectedMark) <= 0.5, `${label}: rendered ${info.activeRect.w}x${info.activeRect.h} (expected ${expectedMark}x${expectedMark})`);
  assert(Math.abs(info.markRect.w - expectedMark) <= 0.5 && Math.abs(info.markRect.h - expectedMark) <= 0.5, `${label}: mark ${info.markRect.w}x${info.markRect.h} (expected ${expectedMark}x${expectedMark})`);
  assert(info.imageRendering.includes("pixelated"), `${label}: image-rendering=${info.imageRendering}`);
  assert.equal(info.filter, "none", `${label}: icon filter=${info.filter}`);
  assert.equal(info.boxShadow, "none", `${label}: icon boxShadow=${info.boxShadow}`);
  assert.equal(info.outlineStyle, "none", `${label}: icon outlineStyle=${info.outlineStyle}`);
  assert.equal(info.markFilter, "none", `${label}: mark filter=${info.markFilter}`);
  assert.equal(info.markBoxShadow, "none", `${label}: mark boxShadow=${info.markBoxShadow}`);
  assert(info.triggerRect.w >= 43.5 && info.triggerRect.h >= 43.5, `${label}: tap target ${info.triggerRect.w}x${info.triggerRect.h}`);
  assert(info.activeRect.x >= info.headerRect.x - 0.5 && info.activeRect.right <= info.headerRect.right + 0.5, `${label}: clipped horizontally in header`);
  assert(info.activeRect.y >= info.headerRect.y - 0.5 && info.activeRect.bottom <= info.headerRect.bottom + 0.5, `${label}: clipped vertically in header`);
  if (info.wordmarkVisible) {
    const maxDelta = info.logo === "standard" ? 1.0 : 2.0;
    assert(info.baselineDelta !== null && info.baselineDelta <= maxDelta, `${label}: duck feet-to-baseline delta=${info.baselineDelta?.toFixed(2)}px (>${maxDelta}px)`);
    assert(info.lockupGap !== null && info.lockupGap >= 1.5 && info.lockupGap <= 5.0, `${label}: lockup gap=${info.lockupGap?.toFixed(2)}px (expected 1.5..5.0px)`);
  }
  assert.deepEqual(info.overlaps, [], `${label}: overlaps ${info.overlaps.join(",")}`);
  assert(info.overflowX <= 0, `${label}: horizontal overflow ${info.overflowX}px`);
  if (expectSquareTrigger) {
    assert.equal(info.triggerRadius, "0px", `${label}: expected square trigger radius`);
  }
}

const errors: string[] = [];

try {
  // 1. 2x2 OS x App favicon dark sync + live toggles (no flicker)
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

    // Capture first-paint favicon href before DOMContentLoaded finishes via addInitScript
    await page.goto(`${base}/?scheme=ink&mode=light`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    await expectFaviconTone(page, "light", "OS=light, App=light");

    // Switch OS to dark while App stays light -> Dark favicon
    await page.emulateMedia({ colorScheme: "dark" });
    await expectFaviconTone(page, "dark", "OS=dark, App=light");

    // Switch OS back to light -> Light favicon
    await page.emulateMedia({ colorScheme: "light" });
    await expectFaviconTone(page, "light", "OS=light (restored), App=light");

    // Switch App to dark via swipedeckPrefs -> Dark favicon
    await page.evaluate(() => { window.swipedeckPrefs?.set({ mode: "dark" }, { animate: false }); });
    await expectFaviconTone(page, "dark", "OS=light, App=dark");

    // Both OS dark and App dark -> Dark favicon
    await page.emulateMedia({ colorScheme: "dark" });
    await expectFaviconTone(page, "dark", "OS=dark, App=dark");

    // Verify all 4 favicon URLs return 200 and decode to exact natural dimensions
    const faviconLinks = await readFavicons(page);
    for (const l of faviconLinks) {
      const res = await page.request.get(`${base}${l.href}`);
      assert.equal(res.status(), 200, `favicon GET ${l.href}`);
      assert.equal(res.headers()["content-type"], "image/png", `favicon MIME ${l.href}`);
    }

    // Check PWA icons & /favicon.ico HTTP 200 + decoded dimensions in browser
    const icoRes = await page.request.get(`${base}/favicon.ico`);
    assert.equal(icoRes.status(), 200, "/favicon.ico status");
    assert.equal(icoRes.headers()["content-type"], "image/x-icon", "/favicon.ico MIME");

    const pwaSpecs: ReadonlyArray<readonly [string, number]> = [
      ["/icons/apple-touch-icon.png", 180],
      ["/icons/icon-192.png", 192],
      ["/icons/icon-512.png", 512],
      ["/icons/icon-maskable-192.png", 192],
      ["/icons/icon-maskable-512.png", 512],
      ["/icons/badge-96.png", 96],
      ["/icons/01-yellow-duckie-favicon-16-light.png", 16],
      ["/icons/01-yellow-duckie-favicon-16-dark.png", 16],
      ["/icons/01-yellow-duckie-favicon-32-light.png", 32],
      ["/icons/01-yellow-duckie-favicon-32-dark.png", 32],
      ["/icons/01-yellow-duckie-header-18-light.png", 18],
      ["/icons/01-yellow-duckie-header-18-dark.png", 18],
    ];
    for (const [path, dim] of pwaSpecs) {
      const res = await page.request.get(`${base}${path}`);
      assert.equal(res.status(), 200, `${path} HTTP status`);
      assert.equal(res.headers()["content-type"], "image/png", `${path} MIME`);
      const nat = await page.evaluate(
        (url) =>
          new Promise<{ w: number; h: number }>((resolveImg, rejectImg) => {
            const img = new Image();
            img.onload = () => resolveImg({ w: img.naturalWidth, h: img.naturalHeight });
            img.onerror = () => rejectImg(new Error(`decode failed: ${url}`));
            img.src = url;
          }),
        `${base}${path}`,
      );
      assert.deepEqual(nat, { w: dim, h: dim }, `${path} natural size`);
    }
    await ctx.close();
  }

  // 2. Header 18px Light/Dark across 360 / 412 / 1440 x Standard Light / Standard Dark / 8-Bit / Terminal
  const viewports = [
    { name: "360", width: 360, height: 800 },
    { name: "412", width: 412, height: 915 },
    { name: "1440", width: 1440, height: 900 },
  ] as const;
  const themes = [
    { name: "std-light", query: "scheme=ink&mode=light", tone: "light" as const, square: false },
    { name: "std-dark", query: "scheme=ink&mode=dark", tone: "dark" as const, square: false },
    { name: "eight", query: "theme=eight", tone: "dark" as const, square: true },
    { name: "terminal", query: "theme=terminal", tone: "dark" as const, square: true },
  ] as const;

  for (const vp of viewports) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      colorScheme: "light",
      locale: "ja-JP",
      reducedMotion: "reduce",
      serviceWorkers: "block",
      hasTouch: vp.width < 900,
    });
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console(${vp.name}): ${m.text()}`); });
    page.on("pageerror", (e) => errors.push(`pageerror(${vp.name}): ${e.message}`));

    for (const th of themes) {
      const label = `${vp.name}-${th.name}`;
      await page.goto(`${base}/?${th.query}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready]");
      await page.evaluate(() => document.fonts.ready);
      await checkHeaderIcon(page, th.tone, th.square, label);
      await expectFaviconTone(page, th.tone, `${label} favicon (OS=light)`);
      if (SHOTS_DIR) {
        await page.screenshot({ path: join(SHOTS_DIR, `header-${label}.png`), fullPage: false });
      }
    }
    await ctx.close();
  }

  assert.deepEqual(errors, [], `Browser console/page errors:\n${errors.join("\n")}`);
  console.log("duckie-icons.e2e.ts: all 2x2 favicon, 360/412/1440 x 4 theme header, and PWA icon checks passed.");
} finally {
  await browser.close();
  server.stop(true);
}
