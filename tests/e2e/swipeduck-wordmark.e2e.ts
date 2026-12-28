// Option C header and studio preview across the normal and playful designs.
// Pass --SWIPEDECK_SHOTS_DIR=/path for optional Retina captures.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";
import { decodePngRgba } from "../../scripts/build";
import { contrastRatio } from "../../src/shared/color-engine";
import { PRESET_SCHEME_IDS } from "../../src/shared/themes";
import { ASSET_VERSION } from "../../src/client/build-meta";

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
    logo: string;
    expectedFontIncludes?: string;
    expectedSwipeWeight?: string;
    expectedDuckWeight?: string;
    expectMonochrome?: boolean;
  },
): Promise<string> {
  const m = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("header.top")!;
    const trigger = document.getElementById("showDesign")!;
    const wm = document.getElementById("headerWordmark")!;
    const swipe = wm.querySelector<HTMLElement>(".wm-swipe")!;
    const duck = wm.querySelector<HTMLElement>(".wm-duck")!;
    const csWm = getComputedStyle(wm);
    const csSwipe = getComputedStyle(swipe);
    const csDuck = getComputedStyle(duck);
    const visible = csWm.display !== "none" && wm.getBoundingClientRect().width > 0;
    const wmRect = wm.getBoundingClientRect();
    const swipeRect = swipe.getBoundingClientRect();
    const duckRect = duck.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    const siblings = header.querySelectorAll(".hdr-mark, button:not(#showDesign)");
    const overlaps = Array.from(siblings).filter((el) => {
      const rect = el.getBoundingClientRect();
      const dx = Math.min(wmRect.right, rect.right) - Math.max(wmRect.left, rect.left);
      const dy = Math.min(wmRect.bottom, rect.bottom) - Math.max(wmRect.top, rect.top);
      return dx > 0 && dy > 0;
    }).map((el) => el.id || el.className);
    const mark = trigger.querySelector<HTMLElement>(".hdr-mark")!;
    const markRect = mark.getBoundingClientRect();
    let baselineDelta: number | null = null;
    let yellowTopVsCap: number | null = null;
    let lockupGap: number | null = null;
    if (visible) {
      const canvas = document.createElement("canvas");
      const g = canvas.getContext("2d")!;
      g.font = `${csWm.fontStyle} ${csWm.fontWeight} ${csWm.fontSize} ${csWm.fontFamily}`;
      const fm = g.measureText("D");
      const fAsc = fm.fontBoundingBoxAscent || parseFloat(csWm.fontSize) * 0.85;
      const fDesc = fm.fontBoundingBoxDescent || parseFloat(csWm.fontSize) * 0.2;
      const baselineY = wmRect.top + (wmRect.height - (fAsc + fDesc)) / 2 + fAsc;
      const capTopY = baselineY - (fm.actualBoundingBoxAscent || parseFloat(csWm.fontSize) * 0.72);
      const duckFeetY = markRect.top + (17 / 18) * markRect.height;
      const duckYellowTopY = markRect.top + (4 / 18) * markRect.height;
      baselineDelta = Math.abs(duckFeetY - baselineY);
      yellowTopVsCap = duckYellowTopY - capTopY;
      lockupGap = wmRect.left - markRect.right;
    }
    return {
      title: document.title,
      logos: [trigger.dataset.logo, wm.dataset.logo, document.getElementById("logoPreview")!.dataset.logo],
      transform: csWm.textTransform,
      ink: getComputedStyle(trigger).color,
      tracking: parseFloat(csDuck.letterSpacing) / parseFloat(csDuck.fontSize),
      gap: parseFloat(csDuck.paddingLeft) / parseFloat(csDuck.fontSize),
      ariaLabel: trigger.getAttribute("aria-label") ?? "",
      textContent: wm.textContent ?? "",
      innerText: wm.innerText ?? "",
      swipeText: swipe.textContent ?? "",
      duckText: duck.textContent ?? "",
      visible,
      fontFamily: csWm.fontFamily,
      swipeWeight: csSwipe.fontWeight,
      duckWeight: csDuck.fontWeight,
      swipeColor: csSwipe.color,
      duckColor: csDuck.color,
      wmRect: { x: wmRect.x, y: wmRect.y, w: wmRect.width, h: wmRect.height, right: wmRect.right, bottom: wmRect.bottom },
      swipeRect: { y: swipeRect.y, h: swipeRect.height },
      duckRect: { y: duckRect.y, h: duckRect.height },
      headerRect: { x: headerRect.x, y: headerRect.y, right: headerRect.right, bottom: headerRect.bottom },
      baselineDelta,
      yellowTopVsCap,
      lockupGap,
      overlaps,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });

  assert.deepEqual(m.logos, [opts.logo, opts.logo, opts.logo], opts.label);
  if (opts.logo === "standard") {
    assert.equal(m.transform, "none", opts.label);
    assert.equal(m.innerText, "SwipeDuck", opts.label);
    assert.equal(m.swipeColor, m.ink, opts.label);
    assert(Math.abs(m.tracking + 0.038) < 0.001 && Math.abs(m.gap - 0.018) < 0.001, opts.label);
  }
  assert.equal(m.title, "SwipeDuck", `${opts.label}: title=${m.title}`);
  assert(m.ariaLabel.startsWith("SwipeDuck ·"), `${opts.label}: aria-label=${m.ariaLabel}`);
  assert.equal(m.textContent, "SwipeDuck", `${opts.label}: textContent="${m.textContent}"`);
  assert.equal(m.swipeText, "Swipe", `${opts.label}: swipeText="${m.swipeText}"`);
  assert.equal(m.duckText, "Duck", `${opts.label}: duckText="${m.duckText}"`);
  assert.equal(m.visible, opts.expectVisible, `${opts.label}: visible=${m.visible}`);
  assert.equal(m.overflowX, 0, `${opts.label}: horizontal overflow ${m.overflowX}px`);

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
    assert(Math.abs(m.swipeRect.y - m.duckRect.y) <= (opts.logo === "standard" ? 0 : 8), `${opts.label}: wrapped across lines (${m.swipeRect.y} vs ${m.duckRect.y})`);
    assert.deepEqual(m.overlaps, [], `${opts.label}: overlaps with ${m.overlaps.join(",")}`);
    // Optical lockup check: tight positive gap and feet-to-baseline alignment on standard Option C wordmark
    assert(m.lockupGap !== null && m.lockupGap > 0, `${opts.label}: symbol overlaps wordmark (gap=${m.lockupGap})`);
    if (opts.logo === "standard") {
      assert(m.baselineDelta !== null && m.baselineDelta <= 1.0, `${opts.label}: feet-to-baseline delta=${m.baselineDelta?.toFixed(2)}px (>1px)`);
      assert(m.yellowTopVsCap !== null && m.yellowTopVsCap <= 1.0, `${opts.label}: yellow head sunk below cap-height (${m.yellowTopVsCap?.toFixed(2)}px)`);
      assert(m.lockupGap <= 5.0, `${opts.label}: standard lockup gap too loose (${m.lockupGap?.toFixed(2)}px)`);
    }
    assert(
      m.wmRect.x >= m.headerRect.x && m.wmRect.right <= m.headerRect.right,
      `${opts.label}: clipped horizontally (${m.wmRect.x}..${m.wmRect.right} vs ${m.headerRect.x}..${m.headerRect.right})`,
    );
    assert(
      m.wmRect.y >= m.headerRect.y && m.wmRect.bottom <= m.headerRect.bottom,
      `${opts.label}: clipped vertically (${m.wmRect.y}..${m.wmRect.bottom} vs ${m.headerRect.y}..${m.headerRect.bottom})`,
    );
  }
  return rgbToHex(m.duckColor);
}

// The header is transparent over gradients and sometimes a photograph. Measure
// the least favorable pixel under Duck at each width, with only the glyphs hidden.
async function checkContrast(page: Page, label: string, target: "header" | "preview", ink: string, minimum: number) {
  const selector = target === "header" ? "#headerWordmark" : "#logoPreview";
  const clip = await page.locator(selector + " .wm-duck").boundingBox();
  assert(clip, label);
  const { rgba } = decodePngRgba(await page.screenshot({ clip, style: `${selector} { visibility: hidden !important }` }));
  let worst = Infinity;
  let background = "";
  for (let i = 0; i < rgba.length; i += 4) {
    const hex = "#" + Buffer.from(rgba.subarray(i, i + 3)).toString("hex");
    const ratio = contrastRatio(ink, hex);
    if (ratio < worst) {
      worst = ratio;
      background = hex;
    }
  }
  const result = `${label} ${target} ${ink} on ${background} = ${worst.toFixed(3)}:1`;
  assert(worst >= minimum, result);
  console.log(result);
}

async function openEditor(page: Page) {
  await page.click("#openSettings");
  await page.click('#settingsSheet button[data-studio="type"]');
  await page.waitForSelector("#themeEditor[open]");
  await page.evaluate(() => document.fonts.ready);
}

async function checkPreview(page: Page, label: string, accent: string, minimum: number) {
  const preview = await page.locator("#logoPreview").evaluate((el) => {
    const choice = el.closest(".te-choice")!;
    const swipe = getComputedStyle(el.querySelector(".wm-swipe")!);
    const duck = getComputedStyle(el.querySelector(".wm-duck")!);
    const rect = el.getBoundingClientRect();
    const box = choice.getBoundingClientRect();
    return {
      text: (el as HTMLElement).innerText,
      font: swipe.fontFamily,
      weights: [swipe.fontWeight, duck.fontWeight],
      tracking: parseFloat(duck.letterSpacing) / parseFloat(duck.fontSize),
      gap: parseFloat(duck.paddingLeft) / parseFloat(duck.fontSize),
      ink: swipe.color,
      primary: getComputedStyle(choice).color,
      accent: duck.color,
      logo: (el as HTMLElement).dataset.logo,
      fits: rect.width > 0 && rect.left >= box.left && rect.right <= box.right && rect.top >= box.top && rect.bottom <= box.bottom,
    };
  });
  assert.equal(preview.text, "SwipeDuck", label);
  assert(preview.font.includes("SD Inter"), label);
  assert.deepEqual(preview.weights, ["490", "780"], label);
  assert(Math.abs(preview.tracking + 0.044) < 0.001 && Math.abs(preview.gap - 0.018) < 0.001, label);
  assert.equal(preview.ink, preview.primary, label);
  assert.equal(preview.fits, true, label);
  assert.equal(rgbToHex(preview.accent), accent, label);
  assert.equal(preview.logo, "standard", label);
  assert(await page.locator(".te-choice .te-symbol-mark").isHidden(), label);
  await checkContrast(page, label, "preview", rgbToHex(preview.accent), minimum);
}

async function checkSymbol(page: Page, label: string, mode: string) {
  const select = page.locator('[data-appearance="logo"]');
  const mark = page.locator("#themeEditor .te-choice .te-symbol-mark");
  const image = mark.locator("img:visible");
  const src = `/icons/01-yellow-duckie-header-18-${mode}.png?v=${ASSET_VERSION}`;
  const autoVisible = await page.locator("#sampleTag").isVisible();
  for (const value of ["standard", ""]) {
    await select.selectOption("symbol");
    await checkHeaderWordmark(page, { label, logo: "standard", expectVisible: false });
    assert(await page.locator("#logoPreview").isHidden(), label);
    assert.equal(await image.count(), 1, label);
    assert.equal(await image.getAttribute("src"), src, label);
    assert.equal(await page.locator("#showDesign .hdr-mark img:visible").getAttribute("src"), src, label);
    const geometry = await image.evaluate(async (el: HTMLImageElement) => {
      await el.decode();
      const rect = el.getBoundingClientRect();
      return [el.naturalWidth, el.naturalHeight, rect.width, rect.height, getComputedStyle(el).imageRendering];
    });
    assert.deepEqual(geometry, [18, 18, 18, 18, "pixelated"], label);

    await select.selectOption(value);
    assert(await mark.isHidden(), label);
    assert(await page.locator("#logoPreview").isVisible(), label);
    assert.equal(await page.locator("#logoPreview").innerText(), "SwipeDuck", label);
    assert.equal(await page.locator("#headerWordmark").isVisible(), value === "standard" || autoVisible, label);
  }
  console.log(`${label} symbol ${mode} 18×18, text hidden, Standard and Auto restored`);
}

const errors: string[] = [];
const normal = [
  ...PRESET_SCHEME_IDS.flatMap(scheme => [["standard", "light", scheme], ["standard", "dark", scheme]] as const),
  ["carbon", "dark"], ["daily", "light"],
  ["mist", "dark"], ["mist", "light"], ["dawn", "light"], ["marine", "dark"],
  ["night", "dark"], ["sky", "dark"], ["bloom", "light"], ["stack", "light"],
  ["porcelain", "light"], ["halo", "dark"],
] as const;
const playful = [
  ["eight", "SD pixel", "400", "400"],
  ["terminal", "SD terminal", "480", "760"],
  ["onair", "SD stack", "700", "700"],
] as const;
const headerAccents: Record<string, string> = { dawn: "#A03809", stack: "#A03809", marine: "#FFC088", sky: "#FFECD6" };

try {
  for (const [width, height] of [[360, 800], [390, 844], [412, 915], [1440, 900]] as const) {
    const ctx = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: 2, locale: width === 412 ? "en-US" : "ja-JP",
      reducedMotion: "reduce", serviceWorkers: "block", hasTouch: width < 900,
    });
    const page = await ctx.newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(`console(${width}): ${m.text()}`); });
    page.on("pageerror", (e) => errors.push(`pageerror(${width}): ${e.message}`));

    async function load(query: string) {
      await page.goto(`${base}/?${query}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #headerWordmark[data-logo]", { state: "attached" });
      await page.evaluate(() => document.fonts.ready);
    }

    async function checkVisibility(label: string, logo: string, font: string, swipe: string, duck: string) {
      const opts = { logo, expectedFontIncludes: font, expectedSwipeWeight: swipe, expectedDuckWeight: duck, expectMonochrome: logo !== "standard" };
      const color = await checkHeaderWordmark(page, { ...opts, label, expectVisible: width > 375 });
      if (width === 360) {
        // Simulate an inbox with no demo tag, then an explicit preference.
        // Leave data-logo untouched so we always check the app's resolution.
        await page.locator("#sampleTag").evaluate((el) => { (el as HTMLElement).hidden = true; });
        assert(await page.locator("#headerWordmark").isHidden(), label);
        await page.evaluate((value) => { document.body.dataset.userLogo = value; }, logo);
        return checkHeaderWordmark(page, { ...opts, label: label + "-visible", expectVisible: true });
      }
      return color;
    }

    if (width === 390) {
      // skin-init runs in the head before the application hydrates the logo.
      await page.route("**/dist/app.js*", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
      await page.goto(base + "/?theme=carbon");
      assert.deepEqual(await page.locator("#headerWordmark").evaluate((el) => {
        const style = getComputedStyle(el);
        return [document.documentElement.dataset.design, el.hasAttribute("data-logo"), style.textTransform, style.fontWeight];
      }), ["carbon", false, "none", "480"]);
      await page.unroute("**/dist/app.js*");
    }

    for (const [design, mode, scheme] of normal) {
      const label = [width, design, scheme, mode].filter(Boolean).join("-");
      await load(`${scheme ? "scheme=" + scheme : "theme=" + design}&mode=${mode}`);
      if (scheme) assert.equal(await page.getAttribute("html", "data-scheme"), scheme, label);
      // Mist is a dark-only edition. Its light URL falls back to Standard.
      const active = design === "mist" && mode === "light" ? "standard" : design;
      assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.design ?? "standard", document.documentElement.dataset.mode]), [active, mode], label);
      const baseAccent = mode === "light" ? "#B8420E" : "#FF9248";
      const minimum = active === "carbon" ? 7 : 4.5;
      const color = await checkVisibility(label, "standard", "SD Inter", "480", "760");
      const tintedLight = scheme && scheme !== "ink" && mode === "light";
      assert.equal(color, tintedLight ? "#A03809" : headerAccents[active] ?? baseAccent, label);
      await checkContrast(page, label, "header", color, scheme && mode === "dark" ? 6.9 : minimum);
      if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, `header-${label}.png`) });
      if (width === 412) assert.equal(await page.getAttribute("#showDesign", "aria-label"), "SwipeDuck · Change theme");
      await openEditor(page);
      if (width === 360) await page.locator("#sampleTag").evaluate((el) => { (el as HTMLElement).hidden = true; });
      assert.equal(await page.getAttribute("#themeEditorTitle", "data-logo"), active, label);
      await checkPreview(page, label, ["marine", "mist", "sky"].includes(active) ? "#FFBA80" : baseAccent, minimum);
      if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, `studio-${label}.png`) });

      if (scheme) {
        const auto = await page.locator('[data-appearance="logo"] option[value=""]').textContent();
        assert.equal(auto, width === 412 ? "Automatic (symbol in inbox)" : "自動（受信箱はシンボルのみ）", label);
        await checkSymbol(page, label, mode);
      }
      if (active === "mist") {
        // An explicit light surface wins over the edition's dark mode.
        await page.evaluate(() => { document.documentElement.dataset.surface = "light"; });
        for (const selector of ["#headerWordmark", "#logoPreview"]) {
          const ink = await page.locator(selector + " .wm-duck").evaluate((el) => getComputedStyle(el).color);
          assert.equal(rgbToHex(ink), "#B8420E", label);
        }
      }
      if (active === "carbon") {
        const select = page.locator('[data-appearance="logo"]');
        await select.selectOption("carbon");
        await checkHeaderWordmark(page, { label, logo: "carbon", expectVisible: true, expectedFontIncludes: "SD carbon", expectMonochrome: true });
        assert(await page.locator("#logoPreview").isVisible(), label);
        assert(await page.locator(".te-symbol-mark").isHidden(), label);
        await checkSymbol(page, label, mode);
        await select.selectOption("standard");
        await checkHeaderWordmark(page, { label, logo: "standard", expectVisible: true, expectedFontIncludes: "SD Inter" });
        assert.equal(await page.getAttribute("#themeEditorTitle", "data-logo"), "carbon");
        for (const attr of ["data-own-bg", "data-own-photo", "data-own-selection", "data-variant", "data-scheme"]) {
          const inherited = await page.evaluate((attr) => {
            const target = attr === "data-scheme" ? document.documentElement : document.body;
            const original = target.getAttribute(attr);
            target.setAttribute(attr, "custom");
            const result = ["#headerWordmark", "#logoPreview"].every((selector) => {
              const el = document.querySelector(selector)!;
              return getComputedStyle(el.querySelector(".wm-duck")!).color === getComputedStyle(el).color;
            });
            if (original === null) target.removeAttribute(attr);
            else target.setAttribute(attr, original);
            return result;
          }, attr);
          assert(inherited, label + " " + attr);
        }
      }
    }
    for (const [logo, font, swipe, duck] of playful) {
      await load("theme=" + logo);
      await checkVisibility(`${width}-${logo}`, logo, font, swipe, duck);
      if (SHOTS_DIR) await page.screenshot({ path: join(SHOTS_DIR, `header-${width}-${logo}.png`) });
      if (logo === "eight" || logo === "onair") {
        await openEditor(page);
        await page.selectOption('[data-appearance="logo"]', "standard");
        await checkPreview(page, `${width}-${logo}-explicit-standard`, logo === "eight" ? "#FFBA80" : "#A03809", 4.5);
      }
    }
    await ctx.close();
  }
  assert.deepEqual(errors, [], `Browser console/page errors:\n${errors.join("\n")}`);
  console.log("PASS Option C, playful logos and editor overrides at 360/390/412/1440. Zero overflow, clipping, overlap, console or page errors.");
} finally {
  await browser.close();
  server.stop(true);
}
