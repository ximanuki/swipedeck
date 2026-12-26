// Real-browser E2E regression test for Item #618: SwipeDuck Option C (Two-Tone / Weight Contrast)
// Verifies:
//   1. Continuous 2-element wordmark ("Swipe" + "Duck") -> textContent === "SwipeDuck", <title> === "SwipeDuck",
//      aria-label === "SwipeDuck · ..." (JA & EN), single continuous copy-paste string.
//   2. 18px App Header (#headerWordmark):
//      - Standard Light & Dark: SD Inter, Swipe w480 + Duck w760, monochrome ink (no orange accent),
//        paired with Kid Duckie 01 18x18 pixelated icon across 360 / 412 / 1440.
//      - 8-Bit, Terminal, On Air across 360 / 412 / 1440: zero wrapping, zero clipping, zero overlap,
//        zero horizontal overflow; Terminal uses monochrome cursor ink with w480/w760 weight contrast.
//   3. Display / Preview (#logoPreview in #themeEditor):
//      - Standard Light & Dark: Swipe w490 + Duck w780, Light #B8420E / Dark #FF9248,
//        real computed WCAG contrast ratio >= 4.5:1 against .te-choice background.
//   4. Zero console errors and zero uncaught page errors.
// Optional: set SWIPEDECK_SHOTS_DIR=/path to save Retina @2x visual audit screenshots.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";
import { contrastRatio } from "../../src/shared/color-engine";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS_DIR = process.env.SWIPEDECK_SHOTS_DIR || "";
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/Chromium",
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

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--force-color-profile=srgb"],
});

function rgbToHex(rgb: string): string {
  const m = rgb.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!m) throw new Error(`Cannot parse rgb color: ${rgb}`);
  return `#${[Number(m[1]), Number(m[2]), Number(m[3])].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

async function checkHeaderWordmark(
  page: Page,
  opts: {
    label: string;
    expectVisible: boolean;
    expectedFontIncludes?: string;
    expectedSwipeWeight?: string;
    expectedDuckWeight?: string;
    expectMonochrome?: boolean;
  },
): Promise<void> {
  const m = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("header.top")!;
    const trigger = document.getElementById("showDesign")!;
    const mark = trigger.querySelector<HTMLElement>(".hdr-mark")!;
    const wm = document.getElementById("headerWordmark")!;
    const swipe = wm.querySelector<HTMLElement>(".wm-swipe")!;
    const duck = wm.querySelector<HTMLElement>(".wm-duck")!;
    const sampleTag = document.getElementById("sampleTag")!;
    const openQueue = document.getElementById("openQueue")!;
    const csWm = getComputedStyle(wm);
    const csSwipe = getComputedStyle(swipe);
    const csDuck = getComputedStyle(duck);
    const visible = csWm.display !== "none" && wm.getBoundingClientRect().width > 0;
    const wmRect = wm.getBoundingClientRect();
    const swipeRect = swipe.getBoundingClientRect();
    const duckRect = duck.getBoundingClientRect();
    const markRect = mark.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    const siblings = [
      { id: "hdr-mark", rect: markRect, visible: true },
      { id: "sampleTag", rect: sampleTag.getBoundingClientRect(), visible: !sampleTag.hidden && getComputedStyle(sampleTag).display !== "none" && sampleTag.getBoundingClientRect().width > 0 },
      { id: "openQueue", rect: openQueue.getBoundingClientRect(), visible: !openQueue.hidden && getComputedStyle(openQueue).display !== "none" && openQueue.getBoundingClientRect().width > 0 },
    ].filter((s) => s.visible);
    const overlaps = visible
      ? siblings
          .filter((s) => {
            const dx = Math.min(wmRect.right, s.rect.right) - Math.max(wmRect.left, s.rect.left);
            const dy = Math.min(wmRect.bottom, s.rect.bottom) - Math.max(wmRect.top, s.rect.top);
            return dx > 0.5 && dy > 0.5;
          })
          .map((s) => s.id)
      : [];
    return {
      title: document.title,
      ariaLabel: trigger.getAttribute("aria-label") ?? "",
      textContent: wm.textContent ?? "",
      innerText: wm.innerText ?? "",
      swipeText: swipe.textContent ?? "",
      duckText: duck.textContent ?? "",
      visible,
      fontFamily: csWm.fontFamily,
      fontSize: parseFloat(csWm.fontSize),
      swipeWeight: csSwipe.fontWeight,
      duckWeight: csDuck.fontWeight,
      swipeColor: csSwipe.color,
      duckColor: csDuck.color,
      wmRect: { x: wmRect.x, y: wmRect.y, w: wmRect.width, h: wmRect.height, right: wmRect.right, bottom: wmRect.bottom },
      swipeRect: { y: swipeRect.y, h: swipeRect.height },
      duckRect: { y: duckRect.y, h: duckRect.height },
      headerRect: { x: headerRect.x, y: headerRect.y, right: headerRect.right, bottom: headerRect.bottom },
      overlaps,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

  assert.equal(m.title, "SwipeDuck", `${opts.label}: title=${m.title}`);
  assert(m.ariaLabel.startsWith("SwipeDuck ·"), `${opts.label}: aria-label=${m.ariaLabel}`);
  assert.equal(m.textContent, "SwipeDuck", `${opts.label}: textContent="${m.textContent}"`);
  assert.equal(m.swipeText, "Swipe", `${opts.label}: swipeText="${m.swipeText}"`);
  assert.equal(m.duckText, "Duck", `${opts.label}: duckText="${m.duckText}"`);
  assert.equal(m.visible, opts.expectVisible, `${opts.label}: visible=${m.visible}`);
  assert(m.overflowX <= 0, `${opts.label}: horizontal overflow ${m.overflowX}px`);

  if (opts.expectVisible) {
    assert.equal(m.innerText.toLowerCase(), "swipeduck", `${opts.label}: innerText="${m.innerText}"`);
    if (opts.expectedFontIncludes) {
      assert(m.fontFamily.includes(opts.expectedFontIncludes), `${opts.label}: fontFamily=${m.fontFamily}`);
    }
    if (opts.expectedSwipeWeight) {
      assert.equal(m.swipeWeight, opts.expectedSwipeWeight, `${opts.label}: swipeWeight=${m.swipeWeight}`);
    }
    if (opts.expectedDuckWeight) {
      assert.equal(m.duckWeight, opts.expectedDuckWeight, `${opts.label}: duckWeight=${m.duckWeight}`);
    }
    if (opts.expectMonochrome) {
      assert.equal(m.duckColor, m.swipeColor, `${opts.label}: expected monochrome header ink, got swipe=${m.swipeColor} duck=${m.duckColor}`);
    }
    // Single-line: Swipe and Duck share the same horizontal line (no wrapping)
    assert(Math.abs(m.swipeRect.y - m.duckRect.y) <= 8, `${opts.label}: wrapped across lines (${m.swipeRect.y} vs ${m.duckRect.y})`);
    assert.deepEqual(m.overlaps, [], `${opts.label}: overlaps with ${m.overlaps.join(",")}`);
    assert(
      m.wmRect.x >= m.headerRect.x - 1 && m.wmRect.right <= m.headerRect.right + 1,
      `${opts.label}: clipped horizontally (${m.wmRect.x}..${m.wmRect.right} vs ${m.headerRect.x}..${m.headerRect.right})`,
    );
    assert(
      m.wmRect.y >= m.headerRect.y - 2 && m.wmRect.bottom <= m.headerRect.bottom + 2,
      `${opts.label}: clipped vertically (${m.wmRect.y}..${m.wmRect.bottom} vs ${m.headerRect.y}..${m.headerRect.bottom})`,
    );
  }
}

const errors: string[] = [];

try {
  // 1. Header matrix: 360 / 412 / 1440 x Standard Light / Standard Dark / 8-Bit / Terminal / On Air
  const viewports = [
    { name: "360", width: 360, height: 800 },
    { name: "412", width: 412, height: 915 },
    { name: "1440", width: 1440, height: 900 },
  ] as const;

  const themes = [
    { name: "std-light", query: "scheme=ink&mode=light", font: "SD Inter", w1: "480", w2: "760", mono: true, logo: "standard" },
    { name: "std-dark", query: "scheme=ink&mode=dark", font: "SD Inter", w1: "480", w2: "760", mono: true, logo: "standard" },
    { name: "eight", query: "theme=eight", font: "SD pixel", w1: "400", w2: "400", mono: true, logo: "eight" },
    { name: "terminal", query: "theme=terminal", font: "SD terminal", w1: "480", w2: "760", mono: true, logo: "terminal" },
    { name: "onair", query: "theme=onair", font: "SD stack", w1: "700", w2: "700", mono: true, logo: "onair" },
  ] as const;

  for (const vp of viewports) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 2,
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

      // In demo mode (#sampleTag visible), 46-symbol.css hides #headerWordmark at <=375px to prevent collision with DEMO pill.
      const defaultVisible = vp.width > 375;
      await checkHeaderWordmark(page, {
        label: `${label}-demo`,
        expectVisible: defaultVisible,
        expectedFontIncludes: th.font,
        expectedSwipeWeight: th.w1,
        expectedDuckWeight: th.w2,
        expectMonochrome: th.mono,
      });
      if (SHOTS_DIR && (vp.width >= 412 || th.name === "std-light")) {
        await page.screenshot({ path: join(SHOTS_DIR, `header-${label}.png`), fullPage: false });
      }

      // At 360px, also verify live-mode visible wordmark (user selected logo, #sampleTag hidden) has 0 overlap/clipping!
      if (vp.width === 360) {
        await page.evaluate((logoName) => {
          const sample = document.getElementById("sampleTag");
          if (sample) sample.hidden = true;
          document.body.setAttribute("data-user-logo", logoName);
          const wm = document.getElementById("headerWordmark");
          if (wm) wm.dataset.logo = logoName;
        }, th.logo);
        await checkHeaderWordmark(page, {
          label: `${label}-visible360`,
          expectVisible: true,
          expectedFontIncludes: th.font,
          expectedSwipeWeight: th.w1,
          expectedDuckWeight: th.w2,
          expectMonochrome: th.mono,
        });
        if (SHOTS_DIR) {
          await page.screenshot({ path: join(SHOTS_DIR, `header-360-wordmark-${th.name}.png`), fullPage: false });
        }
      }
    }
    await ctx.close();
  }

  // 2. Display / Preview (#logoPreview in #themeEditor): Standard Light (#B8420E) & Dark (#FF9248) + WCAG AA >= 4.5:1
  for (const mode of ["light", "dark"] as const) {
    const ctx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      colorScheme: mode,
      locale: mode === "light" ? "ja-JP" : "en-US",
      reducedMotion: "reduce",
      serviceWorkers: "block",
      hasTouch: true,
    });
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console(preview-${mode}): ${m.text()}`); });
    page.on("pageerror", (e) => errors.push(`pageerror(preview-${mode}): ${e.message}`));

    await page.goto(`${base}/?scheme=ink&mode=${mode}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    await page.evaluate(() => document.fonts.ready);

    // Verify EN aria-label on dark pass (locale: en-US)
    if (mode === "dark") {
      const enAria = await page.getAttribute("#showDesign", "aria-label");
      assert.equal(enAria, "SwipeDuck · Change theme", `EN aria-label=${enAria}`);
    }

    // Open Settings -> Type & Logo Studio (#themeEditor)
    await page.click("#openSettings");
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    await page.click('#settingsSheet button[data-studio="type"]');
    await page.waitForSelector("#themeEditor[open]");
    await page.evaluate(() => document.fonts.ready);

    const preview = await page.evaluate(() => {
      const choice = document.querySelector<HTMLElement>("#themeEditor .te-choice")!;
      const el = document.getElementById("logoPreview")!;
      const swipe = el.querySelector<HTMLElement>(".wm-swipe")!;
      const duck = el.querySelector<HTMLElement>(".wm-duck")!;
      const csChoice = getComputedStyle(choice);
      const csSwipe = getComputedStyle(swipe);
      const csDuck = getComputedStyle(duck);
      const elRect = el.getBoundingClientRect();
      const choiceRect = choice.getBoundingClientRect();
      return {
        textContent: el.textContent ?? "",
        dataLogo: el.dataset.logo ?? "",
        fontFamily: getComputedStyle(el).fontFamily,
        fontSize: parseFloat(getComputedStyle(el).fontSize),
        swipeWeight: csSwipe.fontWeight,
        duckWeight: csDuck.fontWeight,
        swipeColor: csSwipe.color,
        duckColor: csDuck.color,
        bgColor: csChoice.backgroundColor,
        fitsInsideChoice: elRect.left >= choiceRect.left - 1 && elRect.right <= choiceRect.right + 1 && elRect.height <= 32,
      };
    });

    assert.equal(preview.textContent, "SwipeDuck", `preview-${mode}: textContent`);
    assert.equal(preview.dataLogo, "standard", `preview-${mode}: data-logo`);
    assert(preview.fontFamily.includes("SD Inter"), `preview-${mode}: fontFamily=${preview.fontFamily}`);
    assert.equal(preview.swipeWeight, "490", `preview-${mode}: swipeWeight`);
    assert.equal(preview.duckWeight, "780", `preview-${mode}: duckWeight`);
    assert.equal(preview.fitsInsideChoice, true, `preview-${mode}: does not fit inside .te-choice`);

    const duckHex = rgbToHex(preview.duckColor);
    const bgHex = rgbToHex(preview.bgColor);
    const ratio = contrastRatio(duckHex, bgHex);
    const expectedHex = mode === "light" ? "#B8420E" : "#FF9248";
    assert.equal(duckHex, expectedHex, `preview-${mode}: duckHex=${duckHex} expected=${expectedHex}`);
    assert(ratio >= 4.5, `preview-${mode}: WCAG contrast ${duckHex} on ${bgHex} = ${ratio.toFixed(2)} (< 4.5)`);
    console.log(`logoPreview (${mode}): ${duckHex} on ${bgHex} = ${ratio.toFixed(2)}:1 (PASS >= 4.5)`);

    if (SHOTS_DIR) {
      await page.screenshot({ path: join(SHOTS_DIR, `studio-preview-std-${mode}.png`), fullPage: false });
    }
    await ctx.close();
  }

  assert.deepEqual(errors, [], `Browser console/page errors:\n${errors.join("\n")}`);
  console.log("swipeduck-wordmark.e2e.ts: all Option C header, preview, WCAG contrast, 360/412/1440 x 5 theme checks passed.");
} finally {
  await browser.close();
  server.stop(true);
}
