// Headless Chrome E2E QA & @2x Retina Screenshot Capture for the SWIPEDECK Smoked Slate shell.
// Verifies an ephemeral demo server across all 6 color schemes × Light/Dark (12 presets) + the live
// OKLCH Custom scheme, C1 icon/favicon, Settings Sheet persistence/dismiss, option tap + 650ms in-card
// hold-to-confirm + Undo, drawers, Bot pills, signal-red pixel ratio <= 0.50%; captures @2x PNGs into
// tmp/round11-shots/ and the Round 18 set (14 shots + board-light/board-dark) into tmp/round18-shots/.

import "../isolate-data-dir";
import { chromium, type Page } from "playwright-core";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "../../src/server/index";
import { inflateSync } from "node:zlib";
import { COLOR_SCHEMES, contrastRatio, DEFAULT_CUSTOM_THEME, paletteToCssVars as paletteVars, deriveCustomPalette, presetToCustomPalette, PRESET_SCHEME_IDS, rgbToOklch, sanitizeCustomStore, THEME_MODES, type ColorSchemeId, type CustomModePalette, type ThemeMode } from "../../src/shared/themes";

const ROOT = resolve(import.meta.dir, "../..");
const CHROME = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"), Bun.which("google-chrome-stable"),
  Bun.which("chromium"), Bun.which("chromium-browser"), Bun.which("chrome"),
].find((path): path is string => !!path && existsSync(path));
const SHOTS_DIR = join(ROOT, "tmp", "round11-shots");
const R12B_SHOTS_DIR = join(ROOT, "tmp", "design-research", "round12b");
const R12C_SHOTS_DIR = join(ROOT, "tmp", "design-research", "round12c");
const R18_SHOTS_DIR = join(ROOT, "tmp", "round18-shots");
const R19_SHOTS_DIR = join(ROOT, "tmp", "round19-shots");

mkdirSync(SHOTS_DIR, { recursive: true });
mkdirSync(R12B_SHOTS_DIR, { recursive: true });
mkdirSync(R12C_SHOTS_DIR, { recursive: true });

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Exact PNG Signal-Red Pixel Ratio Measurement (Pure Node zlib, zero deps)
// ---------------------------------------------------------------------------
function measureSignalRedRatio(pngPath: string): { redPixels: number; totalPixels: number; pct: number } {
  const buf = readFileSync(pngPath);
  assert(buf.toString("ascii", 1, 4) === "PNG", `Invalid PNG: ${pngPath}`);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const recon = new Uint8Array(height * stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowOff = y * (stride + 1) + 1;
    const outOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowOff + x]!;
      const a = x >= bpp ? recon[outOff + x - bpp]! : 0;
      const b = y > 0 ? recon[outOff - stride + x]! : 0;
      const c = y > 0 && x >= bpp ? recon[outOff - stride + x - bpp]! : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;
      recon[outOff + x] = out;
    }
  }

  let redPixels = 0;
  const totalPixels = width * height;
  for (let i = 0; i < totalPixels; i++) {
    const off = i * bpp;
    const r = recon[off]!;
    const g = recon[off + 1]!;
    const b = recon[off + 2]!;
    // Signal red pixel detector: distinctly red-dominant saturated pixels (excluding bot avatar warmth by checking strong R-G and R-B)
    if (r >= 165 && r - g >= 75 && r - b >= 75) redPixels++;
  }
  return { redPixels, totalPixels, pct: (redPixels / totalPixels) * 100 };
}

async function checkDomInvariants(page: Page, label: string, expectedScheme: ColorSchemeId, expectedMode: ThemeMode) {
  const m = await page.evaluate(() => {
    const html = document.documentElement;
    const header = document.querySelector<HTMLElement>("[data-testid=app-header]")!;
    const markWrap = document.querySelector<HTMLElement>("[data-testid=brand-mark-c1]")!;
    const markImgs = [...markWrap.querySelectorAll<HTMLImageElement>(".hdr-duck-img")];
    const markImg = markImgs.find((el) => getComputedStyle(el).display !== "none") ?? markImgs[0]!;
    const wr = markWrap.getBoundingClientRect();
    const sr = markImg.getBoundingClientRect();
    const imgs = [...document.querySelectorAll<HTMLImageElement>("img")].filter((i) => i.getClientRects().length > 0);
    const brokenImgs = imgs.filter((i) => !(i.complete && i.naturalWidth > 0)).map((i) => i.src);
    const card = document.getElementById("card")!;
    const cardConfirm = card.querySelector<HTMLElement>("[data-testid=card-confirm-btn]");
    const cardSwitcher = card.querySelector<HTMLElement>("[data-testid=card-in-switcher]");
    const isVisible = (el: HTMLElement | null) => !!el && getComputedStyle(el).display !== "none" && el.getClientRects().length > 0;
    const dockConfirmExists = !!document.getElementById("dockConfirm") || !!document.getElementById("dock")!.querySelector("[data-hold-confirm]");
    const cardConfirmVis = isVisible(cardConfirm);
    const dockSwitcherExists = !!document.getElementById("dockSwitcher") || !!document.querySelector("[data-testid=dock-switcher]");
    const backs = ["cardBack1", "cardBack2"].map((id) => isVisible(document.getElementById(id)));
    const cardSwitcherVis = isVisible(cardSwitcher);
    const dock = document.getElementById("dock")!;
    const dockVisBtns = [...dock.querySelectorAll<HTMLElement>("button")].filter((b) => isVisible(b));
    const dockLabels = dockVisBtns.map((b) => (b.textContent ?? "").trim());
    const dockRows = new Set(dockVisBtns.map((b) => Math.round(b.getBoundingClientRect().top))).size;
    const dockH = Math.round(dock.getBoundingClientRect().height);
    const settingsBtn = document.querySelector<HTMLElement>("[data-testid=open-settings-btn]")!;
    const settingsRect = settingsBtn.getBoundingClientRect();
    const commentBtn = document.querySelector<HTMLElement>("[data-testid=dock-comment-btn]")!;
    const commentRect = commentBtn.getBoundingClientRect();
    const cardHead = card.querySelector<HTMLElement>(".card-head");
    const hasTopNoteBtn = !!card.querySelector("[data-testid=card-note-btn]") || (cardHead?.textContent ?? "").includes("+ひとこと");
    const hasTopCommentHeader = !!document.getElementById("openCommentHeader");
    const topRight = document.querySelector<HTMLElement>(".top-right")!;
    const refreshBtn = topRight.querySelector<HTMLElement>("#refreshQueue[data-testid=refresh-queue-btn]");
    const refreshRect = refreshBtn?.getBoundingClientRect();
    const refreshLeftOfGear = !!refreshRect && refreshRect.right <= settingsRect.left && Math.abs(refreshRect.top - settingsRect.top) < 1;
    const sandboxUi = ["modeBadge", "runModeSeg", "runModeSandbox", "runModeLive", "liveBackdrop", "qzSandbox"].filter((id) => document.getElementById(id));
    const hasLegacyFifth = html.outerHTML.includes("第5");
    return {
      scheme: html.getAttribute("data-scheme"),
      legacyStyleAttr: html.getAttribute("data-style"),
      mode: html.getAttribute("data-mode"),
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
      overflowX: html.scrollWidth - window.innerWidth,
      headerH: Math.round(header.getBoundingClientRect().height),
      markWrapW: Math.round(wr.width),
      markWrapH: Math.round(wr.height),
      markFits: sr.left >= wr.left - 0.5 && sr.right <= wr.right + 0.5 && sr.top >= wr.top - 0.5 && sr.bottom <= wr.bottom + 0.5 && sr.width <= wr.width + 0.5 && sr.height <= wr.height + 0.5,
      hasU2699: html.outerHTML.includes("\u2699"),
      brokenImgs,
      imgCount: imgs.length,
      symbols: document.querySelectorAll(".agent-symbol .line-icon").length,
      cardOverflowY: card.hidden ? 0 : card.scrollHeight - card.clientHeight,
      dockConfirmExists,
      cardConfirmVis,
      dockSwitcherExists,
      backs,
      dockLabels,
      cardSwitcherVis,
      dockVisCount: dockVisBtns.length,
      dockRows,
      dockH,
      settingsTop: Math.round(settingsRect.top),
      commentVis: isVisible(commentBtn),
      commentTop: Math.round(commentRect.top),
      commentBottom: Math.round(commentRect.bottom),
      hasTopNoteBtn,
      hasTopCommentHeader,
      hasLegacyFifth,
      refreshLeftOfGear,
      topRightButtons: topRight.querySelectorAll("button").length,
      sandboxUi,
      bodyMode: document.body.dataset.mode,
    };
  });
  assert(m.scheme === expectedScheme && m.legacyStyleAttr === null, `${label}: expected scheme ${expectedScheme}, got ${m.scheme} (data-style=${m.legacyStyleAttr})`);
  assert(m.mode === expectedMode, `${label}: expected mode ${expectedMode}, got ${m.mode}`);
  assert(m.overflowX <= 0, `${label}: horizontal overflow ${m.overflowX}px`);
  assert(m.headerH === (m.viewportW >= 900 ? 60 : m.viewportH <= 620 ? 40 : 44), `${label}: header height inconsistent with breakpoint, got ${m.headerH}px`);
  assert(m.settingsTop < 50, `${label}: Settings Gear must remain in top header (y=${m.settingsTop})`);
  assert(!m.hasTopCommentHeader, `${label}: top-right #openCommentHeader must be removed (only Refresh + Settings Gear remain)`);
  assert(m.refreshLeftOfGear && m.topRightButtons === 2, `${label}: top-right must hold Refresh (left) + Settings Gear only (${m.topRightButtons} buttons, refreshLeftOfGear=${m.refreshLeftOfGear})`);
  assert(m.sandboxUi.length === 0 && m.bodyMode === "live", `${label}: ZERO SANDBOX UI, LIVE boot (left=${m.sandboxUi.join(",")}, mode=${m.bodyMode})`);
  assert(!m.hasLegacyFifth, `${label}: legacy 第5 copy must not exist in DOM`);
  assert(!m.hasTopNoteBtn, `${label}: card meta header must NOT contain +ひとこと / card-note-btn`);
  assert(m.commentVis, `${label}: lower dock コメント button must be visible`);
  if (m.viewportH >= 800) {
    assert(m.commentTop >= 680 && m.commentBottom <= m.viewportH, `${label}: コメント must sit in lower thumb zone y>=680 (got ${m.commentTop}..${m.commentBottom})`);
  }
  const expectedMark = m.viewportW >= 900 ? 22 : m.viewportW <= 360 ? 18 : 20;
  assert(m.markWrapW === expectedMark && m.markWrapH === expectedMark && m.markFits, `${label}: Kid Duckie icon fits ${expectedMark}x${expectedMark} wrapper (${JSON.stringify(m)})`);
  assert(!m.hasU2699, `${label}: found forbidden U+2699 glyph in DOM`);
  assert(m.brokenImgs.length === 0 && (expectedScheme === "ink" ? m.symbols === 1 : m.imgCount >= 4), `${label}: brokenImgs=${JSON.stringify(m.brokenImgs)} count=${m.imgCount}`);
  assert(m.cardOverflowY <= 1, `${label}: card vertical overflow ${m.cardOverflowY}px`);
  // Unified Smoked Slate shell in EVERY scheme: stacked rear cards, in-card switcher + confirm, 4-button capsule.
  assert(m.backs.every(Boolean), `${label}: stacked rear cards .card-back-1/.card-back-2 must be visible (${JSON.stringify(m.backs)})`);
  assert(m.dockVisCount === 4 && m.dockRows === 1 && m.dockH <= 64, `${label}: capsule dock must be single-row 4 buttons (${JSON.stringify(m)})`);
  assert(JSON.stringify(m.dockLabels) === JSON.stringify(["チャット", "辞書", "わからん", "コメント"]), `${label}: dock labels ${JSON.stringify(m.dockLabels)}`);
  assert(m.cardConfirmVis && !m.dockConfirmExists, `${label}: ONLY the in-card confirm bar exists (zero #dockConfirm)`);
  assert(m.cardSwitcherVis && !m.dockSwitcherExists, `${label}: ONLY the in-card switcher exists (zero #dockSwitcher)`);
}

async function setPresetViaSettings(page: Page, scheme: ColorSchemeId, mode: ThemeMode) {
  await page.click("[data-testid=open-settings-btn]");
  await page.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
  await page.click(`[data-testid=scheme-opt-${scheme}]`);
  await page.click(`[data-testid=mode-opt-${mode}]`);
  await page.click("[data-testid=settings-close-btn]");
  await page.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });
  await sleep(240);
}

async function run() {
  assert(CHROME && existsSync(CHROME), "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

  // Print programmatic WCAG/OKLCH summary across all 12 presets
  console.log("=== Programmatic 10-Preset WCAG 2.1 & OKLCH Audit (6 color schemes × Light/Dark) ===");
  for (const spec of COLOR_SCHEMES) {
    for (const mode of THEME_MODES) {
      const t = spec[mode];
      const maxC = Math.max(
        rgbToOklch(t.canvas).C,
        rgbToOklch(t.card).C,
        rgbToOklch(t.well).C,
        rgbToOklch(t.optionBg).C,
        rgbToOklch(t.optionSelectedBg).C,
        rgbToOklch(t.border).C,
        rgbToOklch(t.inkPrimary).C,
        rgbToOklch(t.inkSecondary).C,
        rgbToOklch(t.inkMuted).C,
      );
      const pCard = contrastRatio(t.inkPrimary, t.card);
      const mSel = Math.min(contrastRatio(t.inkMuted, t.optionSelectedBg), contrastRatio(t.inkMuted, t.canvas), contrastRatio(t.inkMuted, t.well));
      const rCta = contrastRatio(t.ctaSignalRed, t.ctaBg);
      const rOpt = contrastRatio(t.optionSignalRed, t.optionSelectedBg);
      console.log(
        `  ${spec.id.padEnd(18)} [${mode.padEnd(5)}] | maxC=${maxC.toFixed(4)} | Ink1/Card=${pCard.toFixed(2)}:1 | MutedMin=${mSel.toFixed(2)}:1 | Red/CTA=${rCta.toFixed(2)}:1 | Red/Opt=${rOpt.toFixed(2)}:1`,
      );
    }
  }

  const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-themes-")));
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true,
    // Temp lexicon: the demo server never reads or writes the owner's LEXICON.md.
    lexiconPath: join(tmpDir, "LEXICON.md"),
    // Demo mode never runs the Orca CLI; a runner that fails loudly proves it.
    runner: async () => ({ code: 99, stdout: "", stderr: "themes-v2 e2e must not call Orca" }),
  });
  const BASE_URL = `http://127.0.0.1:${server.port}`;
  console.log(`demo server ${BASE_URL}`);

  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required", "--disable-gpu"],
  });

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const netErrors: string[] = [];

  try {
    // -----------------------------------------------------------------------
    // 1. Mobile 390×844 @2x Full Interactive QA + 6 Mobile Screenshots
    // -----------------------------------------------------------------------
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const page = await mobileCtx.newPage();
    page.on("pageerror", (e) => pageErrors.push(`mobile: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(`mobile: ${m.text()}`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400) netErrors.push(`mobile ${r.status()}: ${r.url()}`);
    });

    await page.goto(BASE_URL, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await sleep(300);

    // Default: ink / dark
    await checkDomInvariants(page, "default-ink-dark", "ink", "dark");
    const shot01 = join(SHOTS_DIR, "01-mobile-ink-dark.png");
    await page.screenshot({ path: shot01 });
    console.log("  ✓ Captured 01-mobile-ink-dark.png");

    // Verify ALL 12 presets via Settings Sheet
    for (const scheme of PRESET_SCHEME_IDS) {
      for (const mode of THEME_MODES) {
        await setPresetViaSettings(page, scheme, mode);
        await checkDomInvariants(page, `${scheme}/${mode}`, scheme, mode);
        const want = COLOR_SCHEMES.find((c) => c.id === scheme)![mode].canvas;
        assert((await page.getAttribute('meta[name="theme-color"]', "content")) === want, `${scheme}/${mode} theme-color ${want}`);
      }
    }
    console.log("  ✓ Verified all 12 presets (6 color schemes × Light/Dark) via Settings Sheet");

    // Capture the 4 additional hero mobile theme views
    await setPresetViaSettings(page, "sage", "dark");
    const shot02 = join(SHOTS_DIR, "02-mobile-sage-dark.png");
    await page.screenshot({ path: shot02 });
    console.log("  ✓ Captured 02-mobile-sage-dark.png");

    await setPresetViaSettings(page, "cobalt", "dark");
    const shot03 = join(SHOTS_DIR, "03-mobile-cobalt-dark.png");
    await page.screenshot({ path: shot03 });
    console.log("  ✓ Captured 03-mobile-cobalt-dark.png");

    await setPresetViaSettings(page, "sand", "dark");
    const shot04 = join(SHOTS_DIR, "04-mobile-sand-dark.png");
    await page.screenshot({ path: shot04 });
    console.log("  ✓ Captured 04-mobile-sand-dark.png");

    await setPresetViaSettings(page, "plum", "dark");
    const shot05 = join(SHOTS_DIR, "05-mobile-plum-dark.png");
    await page.screenshot({ path: shot05 });
    console.log("  ✓ Captured 05-mobile-plum-dark.png");

    // Verify persistence across page.reload()
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await sleep(200);
    await checkDomInvariants(page, "reload-persisted-studio-terminal-dark", "plum", "dark");
    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem("swipedeck.v2.prefs") || "{}"));
    assert(persisted.scheme === "plum" && persisted.mode === "dark", `localStorage mismatch: ${JSON.stringify(persisted)}`);
    console.log("  ✓ Verified localStorage persistence across reload");

    // Settings Sheet open screenshot (Smoked Dark + Settings Sheet open)
    await setPresetViaSettings(page, "smoke", "dark");
    await page.click("[data-testid=open-settings-btn]");
    await page.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
    await sleep(250);
    const shot06 = join(SHOTS_DIR, "06-mobile-settings-sheet-open.png");
    await page.screenshot({ path: shot06 });
    console.log("  ✓ Captured 06-mobile-settings-sheet-open.png");

    // Dismiss via Escape key
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });

    // Re-open & dismiss via clicking scrim backdrop
    await page.click("[data-testid=open-settings-btn]");
    await page.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
    await sleep(300); // scrim ignores clicks for 250 ms after opening (ghost-click guard, Round 19c)
    await page.mouse.click(195, 60);
    await page.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });
    console.log("  ✓ Verified Settings Sheet dismiss via Escape and backdrop scrim");

    // Option tap selection + dynamic confirm CTA + 650ms hold-to-confirm + Undo
    await setPresetViaSettings(page, "smoke", "light");
    const firstCardId = await page.getAttribute("#card", "data-card-id");
    assert(firstCardId === "sandbox:release-93-v2", `Expected release-93-v2 first, got ${firstCardId}`);

    // Tap option 2 (reversible) -> CTA switches to この選択で決定
    await page.click("[data-testid=opt-left]");
    await sleep(100);
    assert((await page.getAttribute("[data-testid=opt-left]", "aria-selected")) === "true", "opt-left selected");
    assert((await page.getAttribute("[data-testid=card-confirm-btn]", "data-irreversible")) === "false", "CTA reversible for opt-left");

    // P2-2: Reversible CTA must NOT submit on pointerdown; dragging off cancels, full click submits
    const revBox = (await page.locator("[data-testid=card-confirm-btn]").boundingBox())!;
    await page.mouse.move(revBox.x + revBox.width / 2, revBox.y + revBox.height / 2);
    await page.mouse.down();
    await sleep(140);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "P2-2: pointerdown alone did not submit reversible answer");
    assert(await page.locator("[data-testid=undo-toast]").isHidden(), "P2-2: no undo toast on pointerdown");
    // Drag off button before releasing -> cancels cleanly
    await page.mouse.move(10, 10);
    await page.mouse.up();
    await sleep(160);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "P2-2: pointerup outside button did not submit");
    // Real click submits reversible answer -> Undo restores
    await page.click("[data-testid=card-confirm-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await sleep(950); // double-press guard on same spot (350ms toast guard + 550ms window)
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "P2-2: click submitted reversible answer and Undo restored");
    console.log("  ✓ Verified P2-2: reversible CTA confirms strictly on click (not pointerdown)");

    // P2-3: ArrowDown decides the 4th option (no あとで tray); once sent, u / Ctrl+Z never bring it back
    const countBeforeDown = Number(await page.textContent("#qCount"));
    const downCardId = await page.getAttribute("#card", "data-card-id");
    assert((await page.$$("[data-testid=opt-down]")).length === 1, "P2-3: the 4-option card lists a ↓ row");
    await page.keyboard.press("ArrowDown");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await page.click("[data-testid=send-now-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert(Number(await page.textContent("#qCount")) === countBeforeDown - 1, "ArrowDown decided option 4: visible count -1");
    assert(await page.locator("[data-testid=undo-toast]").isHidden(), "P2-3: 8s undo toast hidden once sent");
    assert(!(await page.locator("[data-testid=dock-chat-btn]").isDisabled()), "P2-3: dock チャット stays enabled when bots are present");
    await page.keyboard.press("u");
    await page.keyboard.press("Control+z");
    await sleep(160);
    assert(Number(await page.textContent("#qCount")) === countBeforeDown - 1, "P2-3: u / Ctrl+Z did not bring back a sent card");
    assert((await page.getAttribute("#card", "data-card-id")) !== downCardId, "P2-3: the sent card stays gone");
    const qzIds = await page.$$eval("[id^=qz]", (els) => els.map((e) => e.id).sort());
    assert(JSON.stringify(qzIds) === JSON.stringify(["qzBots", "qzCombo", "qzDone", "qzHistory", "qzRefresh", "qzSub"]), `P2-3: no あとで tray UI exists (${qzIds.join(", ")})`);
    // Reload to restore full sandbox deck for remaining checks
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await sleep(220);
    console.log("  ✓ Verified P2-3: ArrowDown decides option 4; u / Ctrl+Z never revive a sent card");

    // P2-5: Legacy swipedeck.skin migration in real browser
    for (const [legacy, expStyle, expMode] of [
      ["darkroom", "sand", "dark"],
      ["ringisho", "smoke", "light"],
      ["instrument", "smoke", "dark"],
    ] as const) {
      await page.evaluate((k) => {
        localStorage.clear();
        localStorage.setItem("swipedeck.skin", k);
      }, legacy);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await checkDomInvariants(page, `legacy-migration-${legacy}`, expStyle, expMode);
    }
    await setPresetViaSettings(page, "smoke", "light");
    console.log("  ✓ Verified P2-5: legacy swipedeck.skin migration (darkroom / ringisho / instrument)");

    // Tap option 1 (irreversible) -> CTA switches to 長押しで確定
    await page.click("[data-testid=opt-right]");
    await sleep(100);
    assert((await page.getAttribute("[data-testid=opt-right]", "aria-selected")) === "true", "opt-right selected");
    assert((await page.getAttribute("[data-testid=card-confirm-btn]", "data-irreversible")) === "true", "CTA irreversible for opt-right");

    // P1 / P2-1 Regression: 1300ms long hold on in-card confirm (> 650ms hold + 240ms fly-out + busy clear)
    // must advance strictly 1 card (never swallow the next card on mouse.up), and subsequent click on card #2 works.
    const countBeforeLongHold = Number(await page.textContent("#qCount"));
    const btnBox = (await page.locator("[data-testid=card-confirm-btn]").boundingBox())!;
    await page.mouse.move(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
    await page.mouse.down();
    await sleep(1300);
    await page.mouse.up();
    await sleep(280);
    assert(await page.locator("[data-testid=undo-toast]").isVisible(), "P1: undo toast visible after 1300ms hold");
    assert(
      Number(await page.textContent("#qCount")) === countBeforeLongHold - 1,
      `P1: 1300ms hold-release must decrease count by strictly 1 (expected ${countBeforeLongHold - 1}, got ${await page.textContent("#qCount")})`,
    );
    const secondCardId = await page.getAttribute("#card", "data-card-id");
    assert(secondCardId === "sandbox:release-93", `P1: card #2 (sandbox:release-93) must remain active and untouched (got ${secondCardId})`);

    // Subsequent normal click on card #2 (reversible) must still work cleanly (suppressNextClick reset)
    await page.click("[data-testid=card-confirm-btn]");
    await sleep(320);
    assert(
      Number(await page.textContent("#qCount")) === countBeforeLongHold - 2,
      `P1: subsequent click on card #2 works cleanly (expected ${countBeforeLongHold - 2}, got ${await page.textContent("#qCount")})`,
    );
    // Undo twice to restore back to firstCardId
    await page.click("[data-testid=undo-btn]");
    await sleep(200);
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(250);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Undo restored first card after 1300ms hold + card #2 click");
    console.log("  ✓ Verified P1/P2-1: 1300ms long hold-release advances strictly 1 card, card #2 untouched and clickable");

    // Verify smoked-slate in-card 650ms hold-to-confirm + Undo
    await setPresetViaSettings(page, "cobalt", "dark");
    const ccBox = (await page.locator("[data-testid=card-confirm-btn]").boundingBox())!;
    await page.mouse.move(ccBox.x + ccBox.width / 2, ccBox.y + ccBox.height / 2);
    await page.mouse.down();
    await sleep(760);
    await page.mouse.up();
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    // The bar came up where the finger was: a press there within 0.55 s of it working is taken for a double press.
    await sleep(950);
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(250);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Smoked-slate hold + undo restored first card");
    console.log("  ✓ Verified smoked-slate in-card 650ms hold-to-confirm + Undo");

    // Round 11d Real Mobile Touch E2E Regression (CDP Input.dispatchTouchEvent + page.tap)
    // Exercises Chrome's real touch sequence: pointerdown -> gotpointercapture -> pointerup -> lostpointercapture -> click(detail=1)
    const cdp = await mobileCtx.newCDPSession(page);
    const touchTapCenter = async (selector: string) => {
      const box = (await page.locator(selector).boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 0, radiusX: 4, radiusY: 4, force: 1 }] });
      await sleep(45);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const touchHoldCenter = async (selector: string, holdMs: number) => {
      const box = (await page.locator(selector).boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 0, radiusX: 4, radiusY: 4, force: 1 }] });
      await sleep(holdMs);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };

    // 1. Real touch tap on reversible in-card confirm in smoke
    await setPresetViaSettings(page, "smoke", "light");
    const touchCount0 = Number(await page.textContent("#qCount"));
    await page.tap("[data-testid=opt-left]");
    await sleep(100);
    await touchTapCenter("[data-testid=card-confirm-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 1,
      `Touch tap on smoke reversible in-card confirm must decrement count by 1 (got ${await page.textContent("#qCount")})`,
    );
    await sleep(950); // the same spot again: see above
    await page.tap("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Restored first card after smoke touch tap");

    // 2. Real touch tap on reversible in-card confirm button in smoked-slate
    await setPresetViaSettings(page, "cobalt", "dark");
    await page.tap("[data-testid=opt-left]");
    await sleep(100);
    await touchTapCenter("[data-testid=card-confirm-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 1,
      `Touch tap on smoked-slate reversible in-card confirm must decrement count by 1 (got ${await page.textContent("#qCount")})`,
    );
    await sleep(950); // the same spot again: see above
    await page.tap("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Restored first card after smoked-slate touch tap");

    // 3. Real 1300ms touch hold on irreversible in-card confirm commits strictly 1 card, leaving card #2 touch-tappable
    await setPresetViaSettings(page, "smoke", "light");
    await page.tap("[data-testid=opt-right]");
    await sleep(100);
    await touchHoldCenter("[data-testid=card-confirm-btn]", 1300);
    await sleep(280);
    assert(await page.locator("[data-testid=undo-toast]").isVisible(), "1300ms touch hold showed undo toast");
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 1,
      `1300ms touch hold must decrement count by strictly 1 (got ${await page.textContent("#qCount")})`,
    );
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "Card #2 remains active after 1300ms touch hold");
    // Touch tap card #2 (reversible) -> must commit cleanly
    await touchTapCenter("[data-testid=card-confirm-btn]");
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 2,
      `Touch tap on card #2 after 1300ms touch hold must decrement count to ${touchCount0 - 2} (got ${await page.textContent("#qCount")})`,
    );
    await page.tap("[data-testid=undo-btn]");
    await sleep(180);
    await page.tap("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Restored first card after touch E2E checks");
    console.log("  ✓ Verified Round 11d real mobile touch E2E (smoke tap, cobalt tap, 1300ms touch hold + card #2 tap)");

    // Round 11e: Keyboard autorepeat (Space / Enter 1300ms) + smoked-slate Undo toast clearance
    // 1. Space key autorepeat over 1300ms on focused in-card confirm commits strictly 1 card
    //    The in-card confirm is rebuilt per card, so every synthetic key event goes to the button the hold
    //    started on (window.__holdBtn) exactly like real keys stay on the focused, then detached, element.
    await setPresetViaSettings(page, "smoke", "light");
    await page.tap("[data-testid=opt-right]");
    await sleep(80);
    await page.focus("[data-testid=card-confirm-btn]");
    await page.evaluate(() => delete (window as unknown as { __holdBtn?: HTMLElement }).__holdBtn);
    await page.evaluate(() => {
      const btn = ((window as unknown as { __holdBtn?: HTMLElement }).__holdBtn ??= document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!);
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true, repeat: false }));
    });
    for (let t = 0; t < 12; t++) {
      await sleep(105);
      await page.evaluate(() => {
        const btn = ((window as unknown as { __holdBtn?: HTMLElement }).__holdBtn ??= document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!);
        btn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true, repeat: true }));
      });
    }
    await page.evaluate(() => {
      const btn = ((window as unknown as { __holdBtn?: HTMLElement }).__holdBtn ??= document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!);
      btn.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true, cancelable: true }));
      // Simulate browser-synthesized keyup -> click(detail=0) on Space release
      btn.dispatchEvent(new MouseEvent("click", { detail: 0, bubbles: true, cancelable: true }));
    });
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 1,
      `Space 1300ms autorepeat must commit strictly 1 card (expected ${touchCount0 - 1}, got ${await page.textContent("#qCount")})`,
    );
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "Card #2 untouched after Space 1300ms hold");
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);

    // 2. Enter key autorepeat over 1300ms on focused in-card confirm commits strictly 1 card, then clean Enter commits card #2
    await page.focus("[data-testid=card-confirm-btn]");
    await page.evaluate(() => delete (window as unknown as { __holdBtn?: HTMLElement }).__holdBtn);
    await page.evaluate(() => {
      const btn = ((window as unknown as { __holdBtn?: HTMLElement }).__holdBtn ??= document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!);
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, repeat: false }));
    });
    for (let t = 0; t < 12; t++) {
      await sleep(105);
      await page.evaluate(() => {
        const btn = ((window as unknown as { __holdBtn?: HTMLElement }).__holdBtn ??= document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!);
        const ev = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, repeat: true });
        btn.dispatchEvent(ev);
        // Native browser only dispatches click on Enter keydown if not defaultPrevented
        if (!ev.defaultPrevented) btn.dispatchEvent(new MouseEvent("click", { detail: 0, bubbles: true, cancelable: true }));
      });
    }
    await page.evaluate(() => {
      const btn = ((window as unknown as { __holdBtn?: HTMLElement }).__holdBtn ??= document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!);
      btn.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    });
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 1,
      `Enter 1300ms autorepeat must commit strictly 1 card (expected ${touchCount0 - 1}, got ${await page.textContent("#qCount")})`,
    );
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "Card #2 untouched after Enter 1300ms hold");
    // Subsequent clean Enter press on card #2 must commit cleanly
    await page.focus("[data-testid=card-confirm-btn]");
    await page.keyboard.press("Enter");
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 2,
      `Subsequent clean Enter on card #2 must commit (expected ${touchCount0 - 2}, got ${await page.textContent("#qCount")})`,
    );
    // After keyboard confirmation the buttons can be enabled while the bar still guards early presses.
    await page.click("[data-testid=undo-toast]:not([data-guard]) [data-testid=undo-btn]", { timeout: 3000 });
    await sleep(180);
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);

    // 3. smoked-slate: Undo toast has ZERO intersection with card #2's in-card bottom action row (switcher + confirm bar), and tapping card #2 works while toast is open
    await setPresetViaSettings(page, "cobalt", "dark");
    await touchHoldCenter("[data-testid=card-confirm-btn]", 780);
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await sleep(320);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "Advanced to card #2 in smoked-slate");
    const toastBox = (await page.locator("[data-testid=undo-toast]").boundingBox())!;
    const card2ConfirmBox = (await page.locator("[data-testid=card-confirm-btn]").boundingBox())!;
    const card2SwitcherBox = (await page.locator("[data-testid=card-in-switcher]").boundingBox())!;
    const boxesOverlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    assert(
      !boxesOverlap(toastBox, card2ConfirmBox),
      `smoked-slate #undoToast (${JSON.stringify(toastBox)}) must NOT overlap card #2 confirm bar (${JSON.stringify(card2ConfirmBox)})`,
    );
    assert(
      !boxesOverlap(toastBox, card2SwitcherBox),
      `smoked-slate #undoToast (${JSON.stringify(toastBox)}) must NOT overlap card #2 switcher (${JSON.stringify(card2SwitcherBox)})`,
    );
    await touchTapCenter("[data-testid=card-confirm-btn]");
    await sleep(280);
    assert(
      Number(await page.textContent("#qCount")) === touchCount0 - 2,
      `Tapping card #2 in-card confirm while toast is open must commit (expected ${touchCount0 - 2}, got ${await page.textContent("#qCount")})`,
    );
    await page.click("[data-testid=undo-btn]");
    await sleep(180);
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Restored first card after Round 11e E2E checks");
    console.log("  ✓ Verified Round 11e E2E (Space/Enter 1300ms autorepeat, clean Enter follow-up, toast clearance)");

    // Round 12 E2E: Lower thumb-zone コメント button + Prev/Next Card Switcher across ALL 5 styles
    for (const style of PRESET_SCHEME_IDS) {
      await setPresetViaSettings(page, style, style === "smoke" ? "light" : "dark");
      const prevSel = "[data-testid=card-in-prev-btn]";
      const nextSel = "[data-testid=card-in-next-btn]";
      const posSel = "[data-testid=card-in-pos]";

      // Verify lower thumb-zone コメント position + note draft + indicator dot
      const cmtBox = (await page.locator("[data-testid=dock-comment-btn]").boundingBox())!;
      assert(cmtBox.y >= 680, `${style}: コメント must be in lower thumb zone y>=680 (got ${cmtBox.y})`);
      assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "false", `${style}: initial data-has-note=false`);

      // Verify ALL view navigation (mouse click + CDP touch tap + wrap-around, non-destructive)
      assert((await page.textContent(posSel))?.trim() === "1 / 8", `${style}: initial pos 1 / 8`);
      await page.click(nextSel);
      await sleep(120);
      assert((await page.textContent(posSel))?.trim() === "2 / 8", `${style}: click next -> 2 / 8`);
      assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", `${style}: card 2 active`);
      assert(await page.locator("[data-testid=undo-toast]").isHidden(), `${style}: switching never submits`);

      // CDP touch tap back to 1 / 8, then wrap to 8 / 8, then wrap back to 1 / 8
      await touchTapCenter(prevSel);
      await sleep(120);
      assert((await page.textContent(posSel))?.trim() === "1 / 8", `${style}: touch prev -> 1 / 8`);
      await touchTapCenter(prevSel);
      await sleep(120);
      assert((await page.textContent(posSel))?.trim() === "8 / 8", `${style}: touch prev wrap -> 8 / 8`);
      assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:multi-select-120", `${style}: card 8 active on wrap`);
      await touchTapCenter(nextSel);
      await sleep(120);
      assert((await page.textContent(posSel))?.trim() === "1 / 8", `${style}: touch next wrap -> 1 / 8`);
      assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, `${style}: back to card 1`);
    }

    // Verify drafted note + selected option persistence across card switch round-trip + mid-hold cancellation
    await setPresetViaSettings(page, "smoke", "light");
    await page.click("[data-testid=opt-left]");
    await sleep(80);
    await page.click("[data-testid=dock-comment-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "visible" });
    await page.fill("[data-testid=comment-input]", "切替後も保持するメモ");
    await sleep(160);
    // Capture 04-mobile-unified-comment-drawer.png (@2x) showing both メモとして添える and コメントで返信して次へ
    await page.screenshot({ path: join(R12C_SHOTS_DIR, "04-mobile-unified-comment-drawer.png") });
    await page.click("[data-testid=note-save-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "hidden" });
    assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "true", "data-has-note=true after save");

    // Switch to card 2 (no note) and back to card 1 -> note and opt-left selection preserved!
    await touchTapCenter("[data-testid=card-in-next-btn]");
    await sleep(120);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "moved to card 2");
    assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "false", "card 2 has no note");
    await touchTapCenter("[data-testid=card-in-prev-btn]");
    await sleep(120);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "returned to card 1");
    assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "true", "card 1 note indicator preserved");
    assert((await page.textContent("[data-testid=card-note]"))!.includes("切替後も保持するメモ"), "card 1 note text preserved");
    assert((await page.getAttribute("[data-testid=opt-left]", "aria-selected")) === "true", "card 1 selected option preserved");

    // Re-open unified drawer -> restores saved memo text, then empty it and press メモを外す
    await page.click("[data-testid=dock-comment-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "visible" });
    assert((await page.inputValue("[data-testid=comment-input]")) === "切替後も保持するメモ", "unified drawer restores saved memo");
    assert((await page.textContent("[data-testid=note-save-btn]")) === "メモとして添える", "the memo is still there to save");
    await page.fill("[data-testid=comment-input]", "");
    assert((await page.textContent("[data-testid=note-save-btn]")) === "メモを外す", "emptied: the same button takes the memo off");
    await page.click("[data-testid=note-save-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "hidden" });
    assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "false", "data-has-note=false after clear");

    await page.click("[data-testid=opt-right]");
    await sleep(80);
    const holdBtnBox = (await page.locator("[data-testid=card-confirm-btn]").boundingBox())!;
    await page.mouse.move(holdBtnBox.x + holdBtnBox.width / 2, holdBtnBox.y + holdBtnBox.height / 2);
    await page.mouse.down();
    await sleep(300);
    // Switch card mid-hold -> must cancel hold timer immediately without submitting card 1
    await page.evaluate(() => document.querySelector<HTMLElement>("[data-testid=card-in-next-btn]")!.click());
    await sleep(500);
    await page.mouse.up();
    await sleep(150);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "mid-hold switch landed on card 2");
    assert(await page.locator("[data-testid=undo-toast]").isHidden(), "mid-hold switch cancelled hold (no undo toast)");
    assert(Number(await page.textContent("#qCount")) === 8, "mid-hold switch did not submit card 1 (count stays 8)");
    await page.click("[data-testid=card-in-prev-btn]");
    await sleep(120);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "back on card 1 after mid-hold test");

    // Verify Bot-filtered switcher scoping (ReleaseBot: 1/2 <-> 2/2; OpsBot: 1/1 disabled)
    await page.click("[data-testid=bot-led-ReleaseBot]");
    await page.locator("#agentDialog[open] #agentQueue").click();
    await sleep(120);
    assert((await page.textContent("[data-testid=card-in-pos]"))?.trim() === "1 / 2", "ReleaseBot filter starts 1 / 2");
    await touchTapCenter("[data-testid=card-in-next-btn]");
    await sleep(120);
    assert((await page.textContent("[data-testid=card-in-pos]"))?.trim() === "2 / 2", "ReleaseBot filter next -> 2 / 2");
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "ReleaseBot card 2 active");
    await touchTapCenter("[data-testid=card-in-next-btn]");
    await sleep(120);
    assert((await page.textContent("[data-testid=card-in-pos]"))?.trim() === "1 / 2", "ReleaseBot filter wraps -> 1 / 2");

    await page.click("[data-testid=bot-led-OpsBot]");
    await page.locator("#agentDialog[open] #agentQueue").click();
    await sleep(120);
    assert((await page.textContent("[data-testid=card-in-pos]"))?.trim() === "1 / 1", "OpsBot single card -> 1 / 1");
    assert(await page.locator("[data-testid=card-in-prev-btn]").isDisabled(), "OpsBot single card prev disabled");
    assert(await page.locator("[data-testid=card-in-next-btn]").isDisabled(), "OpsBot single card next disabled");
    await page.click("[data-testid=bot-led-all]");
    await sleep(120);
    assert((await page.textContent("[data-testid=card-in-pos]"))?.trim() === "1 / 8", "ALL filter restored 1 / 8");
    console.log("  ✓ Verified Round 12 E2E (lower コメント + ‹ 1/N › switcher across all 6 schemes, touch/mouse, filter scoping, note/option preservation, mid-hold cancel)");

    // -----------------------------------------------------------------------
    // Round 12b Part A: Hold-to-confirm center-text (50%, 50%) hit-target & CDP touch hold
    // -----------------------------------------------------------------------
    await setPresetViaSettings(page, "smoke", "light");
    await page.click("[data-testid=opt-right]");
    await sleep(80);

    // 1. elementFromPoint(50%, 50%) on the in-card confirm returns the button itself (not child text/span)
    const dockHit = await page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { hitId: hit?.id ?? null, tag: hit?.tagName ?? null, isSame: hit === btn };
    });
    assert(dockHit.isSame, `Part A: elementFromPoint(50%,50%) on the in-card confirm must return button itself (${JSON.stringify(dockHit)})`);

    // 2. elementFromPoint(50%, 50%) on .card-confirm-bar in smoked-slate returns button itself
    await setPresetViaSettings(page, "cobalt", "dark");
    const ccHit = await page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { testid: hit?.getAttribute("data-testid") ?? null, isSame: hit === btn };
    });
    assert(ccHit.isSame, `Part A: elementFromPoint(50%,50%) on .card-confirm-bar must return button itself (${JSON.stringify(ccHit)})`);

    // 3. Open #holdBackdrop modal via swipe-right on irreversible card -> check #holdBtn elementFromPoint(50%,50%) & real CDP touch hold on center text
    await setPresetViaSettings(page, "smoke", "light");
    const cardCenter = (await page.locator("#card").boundingBox())!;
    const cx = Math.round(cardCenter.x + cardCenter.width / 2);
    const cy = Math.round(cardCenter.y + cardCenter.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: cx, y: cy, id: 0, radiusX: 4, radiusY: 4, force: 1 }] });
    for (let s = 1; s <= 12; s++) {
      await sleep(18);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: cx + s * 14, y: cy, id: 0, radiusX: 4, radiusY: 4, force: 1 }] });
    }
    await sleep(18);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForSelector("[data-testid=hold-sheet]", { state: "visible", timeout: 3000 });
    await sleep(220);

    const holdHit = await page.evaluate(() => {
      const btn = document.getElementById("holdBtn")!;
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { hitId: hit?.id ?? null, isSame: hit === btn, w: Math.round(r.width) };
    });
    assert(holdHit.isSame && holdHit.w > 280, `Part A: elementFromPoint(50%,50%) on #holdBtn must return button itself (${JSON.stringify(holdHit)})`);

    // Short press (200ms) on center text does not confirm; shows 最後まで押さえてください
    await touchHoldCenter("[data-testid=hold-btn]", 200);
    await sleep(120);
    assert(await page.locator("[data-testid=hold-sheet]").isVisible(), "Part A: short press keeps hold-sheet open");
    assert((await page.textContent("#holdBtnText"))!.includes("最後まで押さえてください"), "Part A: short press prompt shown");

    // Full 780ms CDP touch hold right on the center text (50%, 50%) completes cleanly!
    await touchHoldCenter("[data-testid=hold-btn]", 780);
    await page.waitForSelector("[data-testid=hold-sheet]", { state: "hidden", timeout: 3000 });
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await sleep(260);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "Part A: #holdBtn center-text CDP hold committed card #1");
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Part A: Undo restored card #1");

    // Also verify direct-hold CDP touch hold on center text of the in-card confirm completes cleanly
    await touchHoldCenter("[data-testid=card-confirm-btn]", 780);
    await page.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
    await sleep(260);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:release-93", "Part A: in-card confirm center-text CDP hold committed card #1");
    await sleep(950); // the same spot again: see above
    await page.click("[data-testid=undo-btn]");
    await page.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
    await sleep(220);
    console.log("  ✓ Verified Round 12b Part A (elementFromPoint 50%/50% on #holdBtn/.card-confirm-bar + CDP center-text hold)");

    // -----------------------------------------------------------------------
    // Round 12b Part B: Unlimited 6-Item Mixed Media Strip & Safe Fullscreen Viewer (Photo/SVG/Video/Audio)
    // -----------------------------------------------------------------------
    // Navigate via switcher to card 3/7 (sandbox:design-103-v2, 6 mixed media items)
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(100);
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(220);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:design-103-v2", "Part B: navigated to 6-media card");
    assert((await page.textContent("[data-testid=card-in-pos]"))?.trim() === "3 / 8", "Part B: position is 3 / 8");

    // Verify 6 tiles rendered inside horizontally scrollable strip with zero page horizontal overflow
    const stripMetrics = await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]")!;
      const tiles = [...strip.querySelectorAll<HTMLElement>(".cm-tile")];
      return {
        count: tiles.length,
        kinds: tiles.map((t) => t.dataset.mediaKind),
        scrollable: strip.scrollWidth > strip.clientWidth,
        pageOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert(stripMetrics.count === 6 && stripMetrics.scrollable && stripMetrics.pageOverflowX <= 0, `Part B: 6-tile strip metrics (${JSON.stringify(stripMetrics)})`);
    assert(JSON.stringify(stripMetrics.kinds) === JSON.stringify(["image", "svg", "svg", "image", "video", "audio"]), `Part B: mixed kinds ${JSON.stringify(stripMetrics.kinds)}`);

    // Capture 08-mobile-media-card-strip.png & Round 12c 05-mobile-media-card-strip.png (@2x)
    const shot08 = join(R12B_SHOTS_DIR, "08-mobile-media-card-strip.png");
    await page.screenshot({ path: shot08 });
    copyFileSync(shot08, join(R12C_SHOTS_DIR, "05-mobile-media-card-strip.png"));
    console.log("  ✓ Captured 05/08-mobile-media-card-strip.png");

    // Scroll strip to audio tile (index 5), test inline audio play/pause, verify it auto-pauses when viewer opens
    await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]")!;
      strip.scrollLeft = strip.scrollWidth;
    });
    await sleep(150);
    await page.click("[data-testid=card-audio-toggle-5]");
    await sleep(250);
    const inlineAudioPlaying = await page.evaluate(() => {
      const a = document.querySelector<HTMLAudioElement>("audio[data-inline-audio='5']")!;
      return { paused: a.paused, currentTime: a.currentTime };
    });
    assert(!inlineAudioPlaying.paused, `Part B: inline audio started playing (${JSON.stringify(inlineAudioPlaying)})`);

    // Open fullscreen viewer directly at index 0 (photo) -> inline audio must auto-pause!
    await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]")!;
      strip.scrollLeft = 0;
    });
    await sleep(120);
    await page.click("[data-testid=card-media-open-0]");
    await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 3000 });
    await sleep(260);
    const inlinePausedOnViewer = await page.evaluate(() => document.querySelector<HTMLAudioElement>("audio[data-inline-audio='5']")!.paused);
    assert(inlinePausedOnViewer, "Part B: inline card audio auto-paused when viewer opened");
    assert((await page.textContent("[data-testid=fs-counter]")) === "1 / 6", "Part B: viewer opened at 1 / 6");

    // Round 12c P1-3: #fsPrev/#fsNext live inside #fsHudBot (#fsNavRow), NOT floating over photo text!
    const navInHudBot = await page.evaluate(() => {
      const bot = document.getElementById("fsHudBot")!;
      const prev = document.getElementById("fsPrev")!;
      const next = document.getElementById("fsNext")!;
      return bot.contains(prev) && bot.contains(next);
    });
    assert(navInHudBot, "Round 12c P1-3: #fsPrev and #fsNext must reside inside #fsHudBot");

    // Capture 09-mobile-media-viewer-photo.png & Round 12c 06-mobile-media-viewer-photo.png (@2x)
    const shot09 = join(R12B_SHOTS_DIR, "09-mobile-media-viewer-photo.png");
    await page.screenshot({ path: shot09 });
    copyFileSync(shot09, join(R12C_SHOTS_DIR, "06-mobile-media-viewer-photo.png"));
    console.log("  ✓ Captured 06/09-mobile-media-viewer-photo.png");

    // Round 12c Claude-6: Touch double-tap on photo zooms 1.00 -> 2.00 (1st tap does NOT close!) and back to 1.00
    const tapPt = async (x: number, y: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 0, radiusX: 4, radiusY: 4, force: 1 }] });
      await sleep(35);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await tapPt(195, 360);
    await sleep(90);
    await tapPt(195, 360);
    await sleep(320);
    assert(await page.locator("[data-testid=fullscreen-modal]").isVisible(), "Claude-6: touch double-tap kept viewer open");
    assert((await page.getAttribute("#fs", "data-scale")) === "2.00", `Claude-6: touch double-tap zoomed to 2.00 (got ${await page.getAttribute("#fs", "data-scale")})`);
    await tapPt(195, 360);
    await sleep(90);
    await tapPt(195, 360);
    await sleep(320);
    assert((await page.getAttribute("#fs", "data-scale")) === "1.00", `Claude-6: second touch double-tap reset to 1.00 (got ${await page.getAttribute("#fs", "data-scale")})`);

    // Round 12c P0-1/P1-4: Rotate photo on 390x844 -> strictly bounded between #fsHudTop and #fsHudBot!
    await page.click("[data-testid=fs-rotate-btn]");
    await sleep(300);
    const rot390 = await page.evaluate(() => {
      const f = document.getElementById("fsFrame")!.getBoundingClientRect();
      const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return { fTop: Math.round(f.top), fBot: Math.round(f.bottom), hudTopBot: Math.round(top.bottom), hudBotTop: Math.round(bot.top) };
    });
    assert(rot390.fTop >= rot390.hudTopBot - 1 && rot390.fBot <= rot390.hudBotTop + 1, `P1-4: 390x844 rotated frame bounded inside HUDs (${JSON.stringify(rot390)})`);
    await page.click("[data-testid=fs-rotate-btn]");
    await sleep(280);

    // CDP horizontal flick left inside viewer -> navigates 1 / 6 -> 2 / 6, NEVER decides card
    const cdpFlick = async (x0: number, y0: number, dx: number, dy: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0, id: 0, radiusX: 4, radiusY: 4, force: 1 }] });
      for (let s = 1; s <= 10; s++) {
        await sleep(16);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: Math.round(x0 + (dx * s) / 10), y: Math.round(y0 + (dy * s) / 10), id: 0, radiusX: 4, radiusY: 4, force: 1 }],
        });
      }
      await sleep(16);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await cdpFlick(290, 420, -180, 4);
    await sleep(260);
    assert((await page.textContent("[data-testid=fs-counter]")) === "2 / 6", "Part B: horizontal flick moved to 2 / 6");
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:design-103-v2", "Part B: card unchanged after viewer flick");
    assert(await page.locator("[data-testid=undo-toast]").isHidden(), "Part B: no undo toast after viewer flick");

    // Jump via filmstrip to Video (index 4 -> 5 / 6): Item #395 enables 90° rotation on video (#fsRotate visible)!
    await page.click("[data-testid=fs-thumb-4]");
    await sleep(260);
    assert((await page.textContent("[data-testid=fs-counter]")) === "5 / 6", "Part B: jumped to video 5 / 6");
    assert(await page.locator("[data-testid=fs-rotate-btn]").isVisible(), "Item #395: #fsRotate must be visible on video");
    await page.click("[data-testid=fs-video-play]");
    await sleep(280);
    await page.click("[data-testid=fs-video-speed]");
    const videoState = await page.evaluate(() => {
      const v = document.querySelector<HTMLVideoElement>("#fsFrame video")!;
      return { paused: v.paused, rate: v.playbackRate, readyState: v.readyState };
    });
    assert(!videoState.paused && videoState.rate === 1.5, `Part B: video playing at 1.5x (${JSON.stringify(videoState)})`);

    // Capture video player shot as well
    const shot10Video = join(R12B_SHOTS_DIR, "10b-mobile-media-viewer-video.png");
    await page.screenshot({ path: shot10Video });

    // Advance to Audio (index 5 -> 6 / 6), verify video stopped cleanly & #fsRotate hidden
    await page.click("[data-testid=fs-next-btn]");
    await sleep(260);
    assert((await page.textContent("[data-testid=fs-counter]")) === "6 / 6", "Part B: advanced to audio 6 / 6");
    assert(await page.locator("[data-testid=fs-rotate-btn]").isHidden(), "P0-1/Claude-2: #fsRotate must be hidden on audio");
    assert((await page.evaluate(() => document.querySelectorAll("#fsFrame video").length)) === 0, "Part B: previous video removed/stopped on slide change");
    await page.click("[data-testid=fs-audio-play]");
    await page.click("[data-testid=fs-audio-speed]");
    await sleep(320);
    const audioState = await page.evaluate(() => {
      const a = document.querySelector<HTMLAudioElement>("#fsFrame audio")!;
      return { paused: a.paused, rate: a.playbackRate, currentTime: a.currentTime, duration: a.duration };
    });
    assert(!audioState.paused && audioState.rate === 1.25 && audioState.currentTime > 0, `Part B: audio playing at 1.25x (${JSON.stringify(audioState)})`);

    // Capture 10-mobile-media-viewer-audio-video.png (@2x)
    const shot10 = join(R12B_SHOTS_DIR, "10-mobile-media-viewer-audio-video.png");
    await page.screenshot({ path: shot10 });
    console.log("  ✓ Captured tmp/design-research/round12b/10-mobile-media-viewer-audio-video.png");

    // Round 12c Claude-3 + P1-3: Opening unified drawer from #fsComment auto-pauses audio AND hides #fsPrev/#fsNext!
    await page.click("[data-testid=fs-comment-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "visible" });
    await sleep(160);
    const drawerCheck = await page.evaluate(() => {
      const a = document.querySelector<HTMLAudioElement>("#fsFrame audio")!;
      const prevVis = getComputedStyle(document.getElementById("fsPrev")!).visibility;
      const nextVis = getComputedStyle(document.getElementById("fsNext")!).visibility;
      return { audioPaused: a.paused, prevVis, nextVis };
    });
    assert(drawerCheck.audioPaused, "Claude-3: opening unified comment drawer from viewer auto-paused active audio");
    assert(drawerCheck.prevVis === "hidden" && drawerCheck.nextVis === "hidden", `P1-3: #fsPrev/#fsNext hidden behind comment drawer (${JSON.stringify(drawerCheck)})`);
    await page.click("[data-testid=comment-close-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "hidden" });
    await sleep(160);

    // Round 12c Claude-1: Horizontal touch flick starting on passive .au-name surface inside .au-panel navigates 6/6 -> 5/6!
    const auNameBox = (await page.locator(".au-name").boundingBox())!;
    await cdpFlick(Math.round(auNameBox.x + 24), Math.round(auNameBox.y + auNameBox.height / 2), 180, 4);
    await sleep(260);
    assert((await page.textContent("[data-testid=fs-counter]")) === "5 / 6", `Claude-1: flick right from .au-name navigated 6/6 -> 5/6 (got ${await page.textContent("[data-testid=fs-counter]")})`);

    // Downward flick inside viewer closes cleanly (card undecided & untouched)
    await cdpFlick(195, 160, 0, 210);
    await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
    await sleep(180);
    assert((await page.getAttribute("#card", "data-card-id")) === "sandbox:design-103-v2", "Part B: down flick returned to exact same card undecided");
    assert(await page.locator("[data-testid=undo-toast]").isHidden(), "Part B: down flick never decided the card");

    // Navigate back to card 1/7 for subsequent drawer checks
    await page.click("[data-testid=card-in-prev-btn]");
    await sleep(80);
    await page.click("[data-testid=card-in-prev-btn]");
    await sleep(120);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "Part B: returned to card 1/7");
    console.log("  ✓ Verified Round 12b/12c Part B (6-media strip, inline audio, touch double-tap zoom, passive .au-panel flick, drawer auto-pause, video/audio rotate hidden)");

    // Open/close 原文, 統一コメント・メモドロワー, 分からん, 辞書 drawers
    await page.click("[data-testid=card-original-btn]");
    await page.waitForSelector("[data-testid=orig-sheet]", { state: "visible" });
    assert((await page.textContent("[data-testid=orig-text]"))!.length > 200, "Original text populated");
    await page.click("[data-testid=orig-close-btn]");
    await page.waitForSelector("[data-testid=orig-sheet]", { state: "hidden" });

    await page.click("[data-testid=dock-comment-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "visible" });
    await page.fill("[data-testid=comment-input]", "確認済み");
    await page.click("[data-testid=note-save-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "hidden" });
    assert((await page.textContent("[data-testid=card-note]"))!.includes("確認済み"), "Note chip rendered");
    assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "true", "data-has-note=true");
    // Clear note cleanly
    await page.click("[data-testid=dock-comment-btn]");
    await page.fill("[data-testid=comment-input]", "");
    assert((await page.textContent("[data-testid=note-save-btn]")) === "メモを外す", "the emptied memo can be taken off");
    await page.click("[data-testid=note-save-btn]");
    await page.waitForSelector("[data-testid=comment-drawer]", { state: "hidden" });
    assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "false", "data-has-note=false after clear");

    await page.click("[data-testid=open-clarify-btn]");
    await page.waitForSelector("[data-testid=clarify-sheet]", { state: "visible" });
    await page.click("[data-testid=clarify-reason-term]");
    await page.waitForSelector("[data-testid=term-pick]", { state: "visible" });
    await page.click("[data-testid=clarify-close-btn]");
    await page.waitForSelector("[data-testid=clarify-sheet]", { state: "hidden" });

    await page.click("[data-testid=open-lexicon-btn]");
    await page.waitForSelector("[data-testid=lex-sheet]", { state: "visible" });
    await page.click("[data-testid=lex-close-btn]");
    await page.waitForSelector("[data-testid=lex-sheet]", { state: "hidden" });
    console.log("  ✓ Verified 原文 / 統一コメント・メモ / 分からん / 辞書 drawers");

    // Switch Bot pills
    await page.click("[data-testid=bot-led-DesignBot]");
    await page.locator("#agentDialog[open] #agentQueue").click();
    await sleep(200);
    assert((await page.getAttribute("#card", "data-card-id"))!.includes("design"), "Bot pill filtered to DesignBot");
    await page.click("[data-testid=bot-led-OpsBot]");
    await page.locator("#agentDialog[open] #agentQueue").click();
    await sleep(200);
    assert((await page.getAttribute("#card", "data-card-id"))!.includes("ops"), "Bot pill filtered to OpsBot");
    await page.click("[data-testid=bot-led-all]");
    await sleep(200);
    assert((await page.getAttribute("#card", "data-card-id")) === firstCardId, "ALL pill restored full deck");
    console.log("  ✓ Verified Bot rail pill filtering (DesignBot / OpsBot / ALL)");

    // Measure rendered signal-red pixel ratios on all 5 theme shots (<= 0.50%)
    console.log("=== Rendered Signal-Red Pixel Ratio Audit (Gate: <= 0.50%) ===");
    for (const [name, p] of [
      ["01-mobile-ink-dark", shot01],
      ["02-mobile-sage-dark", shot02],
      ["03-mobile-cobalt-dark", shot03],
      ["04-mobile-sand-dark", shot04],
      ["05-mobile-plum-dark", shot05],
    ] as const) {
      const m = measureSignalRedRatio(p);
      console.log(`  ${name.padEnd(36)} | redPx=${String(m.redPixels).padStart(5)} / ${m.totalPixels} = ${m.pct.toFixed(3)}%`);
      assert(m.pct <= 0.5, `${name}: signal red ratio ${m.pct.toFixed(3)}% > 0.50%`);
    }

    await mobileCtx.close();

    // -----------------------------------------------------------------------
    // 1b. Round 12c Small Viewport (320×568 @2x) Comprehensive Audit across all 6 schemes + Video/Audio Viewer + Smoked Toast
    // -----------------------------------------------------------------------
    const seCtx = await browser.newContext({
      viewport: { width: 320, height: 568 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const sePage = await seCtx.newPage();
    sePage.on("pageerror", (e) => pageErrors.push(`se320: ${e.message}`));
    sePage.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(`se320: ${m.text()}`);
    });
    sePage.on("response", (r) => {
      if (r.status() >= 400) netErrors.push(`se320 ${r.status()}: ${r.url()}`);
    });

    for (const style of PRESET_SCHEME_IDS) {
      await sePage.goto(`${BASE_URL}/?scheme=${style}&mode=${style === "smoke" ? "light" : "dark"}`, { waitUntil: "networkidle" });
      await sePage.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(180);
      const m = await sePage.evaluate(() => {
        const card = document.getElementById("card")!;
        const cr = card.getBoundingClientRect();
        const sc = card.querySelector<HTMLElement>(".card-scroll")!;
        const row = card.querySelector<HTMLElement>("[data-testid=card-bottom-row]");
        const rr = row && getComputedStyle(row).display !== "none" ? row.getBoundingClientRect() : null;
        const dock = document.getElementById("dock")!.getBoundingClientRect();
        // Scroll to bottom of .card-scroll if overflow enabled -> verify option 4 becomes reachable inside card
        if (card.dataset.overflow === "true") sc.scrollTop = sc.scrollHeight;
        const opt4 = card.querySelector<HTMLElement>("[data-testid=opt-down]")?.getBoundingClientRect();
        sc.scrollTop = 0;
        return {
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
          cardBot: Math.round(cr.bottom),
          dockTop: Math.round(dock.top),
          dockBot: Math.round(dock.bottom),
          rowInCard: !rr || (rr.bottom <= cr.bottom + 1 && rr.top >= cr.top && rr.bottom <= 568),
          opt4Visible: !opt4 || opt4.bottom <= cr.bottom + 2,
          overflowFlag: card.dataset.overflow,
        };
      });
      assert(m.overflowX <= 0, `320x568 ${style}: horizontal overflow ${m.overflowX}px`);
      assert(m.dockBot <= 568 && m.cardBot <= m.dockTop + 1, `320x568 ${style}: card/dock bounds (${JSON.stringify(m)})`);
      assert(m.rowInCard, `320x568 ${style}: .card-bottom-row clipped outside card (${JSON.stringify(m)})`);
      assert(m.opt4Visible, `320x568 ${style}: option 4 not reachable (${JSON.stringify(m)})`);

      if (style === "cobalt") {
        await sePage.screenshot({ path: join(R12C_SHOTS_DIR, "02-mobile-320-cobalt.png") });
        // Trigger undo toast on 320x568 smoked-slate (select reversible opt-left & click in-card confirm)
        await sePage.click("[data-testid=opt-left]");
        await sleep(80);
        await sePage.click("[data-testid=card-confirm-btn]");
        await sePage.waitForSelector("[data-testid=undo-toast]", { state: "visible", timeout: 3000 });
        await sleep(280);
        const toastCheck = await sePage.evaluate(() => {
          const t = document.getElementById("undoToast")!.getBoundingClientRect();
          const row = document.querySelector<HTMLElement>("[data-testid=card-bottom-row]")!.getBoundingClientRect();
          const overlap = t.left < row.right && t.right > row.left && t.top < row.bottom && t.bottom > row.top;
          return { toastTop: Math.round(t.top), rowBot: Math.round(row.bottom), overlap };
        });
        assert(!toastCheck.overlap, `320x568 smoked-slate #undoToast overlapped .card-bottom-row (${JSON.stringify(toastCheck)})`);
        await sePage.screenshot({ path: join(R12C_SHOTS_DIR, "03-mobile-320-cobalt-toast.png") });
        await sleep(950); // the same spot again: see above
        await sePage.click("[data-testid=undo-btn]");
        await sePage.waitForSelector("[data-testid=undo-toast]", { state: "hidden", timeout: 3000 });
        await sleep(200);
      }
    }

    // 320x568 Video & Audio Viewer collision checks (P1-2)
    await sePage.goto(`${BASE_URL}/?scheme=smoke&mode=light`, { waitUntil: "networkidle" });
    await sePage.waitForFunction(() => document.body.dataset.ready === "1");
    await sePage.click("[data-testid=card-in-next-btn]");
    await sleep(80);
    await sePage.click("[data-testid=card-in-next-btn]");
    await sleep(160);
    await sePage.click("[data-testid=card-media-open-0]");
    await sePage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
    await sleep(200);

    // Check rotated photo on 320x568 bounded inside HUDs
    await sePage.click("[data-testid=fs-rotate-btn]");
    await sleep(280);
    const rot320 = await sePage.evaluate(() => {
      const f = document.getElementById("fsFrame")!.getBoundingClientRect();
      const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return { fTop: Math.round(f.top), fBot: Math.round(f.bottom), hudTopBot: Math.round(top.bottom), hudBotTop: Math.round(bot.top) };
    });
    assert(rot320.fTop >= rot320.hudTopBot - 1 && rot320.fBot <= rot320.hudBotTop + 1, `320x568 rotated photo inside HUDs (${JSON.stringify(rot320)})`);
    await sePage.click("[data-testid=fs-rotate-btn]");
    await sleep(220);

    // Video 5/6 on 320x568: .mv-mute within 320px, zero collision with #fsHudBot / #fsPrev / #fsNext, #fsRotate visible (Item #395)
    await sePage.click("[data-testid=fs-thumb-4]");
    await sleep(240);
    assert(await sePage.locator("[data-testid=fs-rotate-btn]").isVisible(), "320x568 video: #fsRotate visible (Item #395)");
    const vid320 = await sePage.evaluate(() => {
      const ctrl = document.querySelector<HTMLElement>(".mv-controls")!.getBoundingClientRect();
      const mute = document.querySelector<HTMLElement>("[data-testid=fs-video-mute]")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return { ctrlRight: Math.round(ctrl.right), muteRight: Math.round(mute.right), ctrlBot: Math.round(ctrl.bottom), botTop: Math.round(bot.top) };
    });
    assert(vid320.muteRight <= 320 && vid320.ctrlBot <= vid320.botTop + 1, `320x568 video controls collision/overflow (${JSON.stringify(vid320)})`);
    await sePage.screenshot({ path: join(R12C_SHOTS_DIR, "07-mobile-320-viewer-video.png") });

    // Audio 6/6 on 320x568: .au-panel zero collision with #fsHudTop and #fsHudBot, #fsRotate hidden
    await sePage.click("[data-testid=fs-thumb-5]");
    await sleep(240);
    assert(await sePage.locator("[data-testid=fs-rotate-btn]").isHidden(), "320x568 audio: #fsRotate hidden");
    const au320 = await sePage.evaluate(() => {
      const panel = document.querySelector<HTMLElement>(".au-panel")!.getBoundingClientRect();
      const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return { panelTop: Math.round(panel.top), panelBot: Math.round(panel.bottom), topBot: Math.round(top.bottom), botTop: Math.round(bot.top) };
    });
    assert(au320.panelTop >= au320.topBot - 1 && au320.panelBot <= au320.botTop + 1, `320x568 audio panel collision (${JSON.stringify(au320)})`);
    await sePage.screenshot({ path: join(R12C_SHOTS_DIR, "08-mobile-320-viewer-audio.png") });
    await seCtx.close();
    console.log("  ✓ Verified Round 12c 320×568 small-viewport audit (all 6 schemes, toast, video & audio viewer zero-collision)");

    // -----------------------------------------------------------------------
    // 2. Desktop 1280×860 @2x QA & 1440×900 Rotated Photo + Mouse Drag-Scroll Audit
    // -----------------------------------------------------------------------
    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const dPage = await desktopCtx.newPage();
    dPage.on("pageerror", (e) => pageErrors.push(`desktop: ${e.message}`));
    dPage.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(`desktop: ${m.text()}`);
    });
    dPage.on("response", (r) => {
      if (r.status() >= 400) netErrors.push(`desktop ${r.status()}: ${r.url()}`);
    });
    await dPage.goto(`${BASE_URL}/?scheme=plum&mode=dark`, { waitUntil: "networkidle" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await sleep(250);
    await checkDomInvariants(dPage, "desktop-plum-dark", "plum", "dark");
    const shot07 = join(SHOTS_DIR, "07-desktop-multi-theme.png");
    await dPage.screenshot({ path: shot07 });
    console.log("  ✓ Captured 07-desktop-multi-theme.png (1280×860 @2x)");

    // Resize to 1440×900: test desktop mouse drag-to-scroll on .card-media-strip + rotated photo HUD bounds
    await dPage.setViewportSize({ width: 1440, height: 900 });
    await dPage.click("[data-testid=card-in-next-btn]");
    await sleep(80);
    await dPage.click("[data-testid=card-in-next-btn]");
    await sleep(200);
    const stripBox = (await dPage.locator("[data-testid=card-media-strip]").boundingBox())!;
    await dPage.mouse.move(stripBox.x + stripBox.width - 24, stripBox.y + stripBox.height / 2);
    await dPage.mouse.down();
    await dPage.mouse.move(stripBox.x + 24, stripBox.y + stripBox.height / 2, { steps: 10 });
    await dPage.mouse.up();
    await sleep(160);
    const dragScrollLeft = await dPage.evaluate(() => document.querySelector<HTMLElement>("[data-testid=card-media-strip]")!.scrollLeft);
    assert(dragScrollLeft > 20, `Desktop mouse drag-scroll on .card-media-strip failed (scrollLeft=${dragScrollLeft})`);
    assert(await dPage.locator("[data-testid=fullscreen-modal]").isHidden(), "Desktop drag-scroll did not accidentally open fullscreen");

    // Open photo 1/6 & click 縦横切替 -> assert strictly bounded inside #fsHudTop and #fsHudBot on 1440×900
    await dPage.evaluate(() => (document.querySelector<HTMLElement>("[data-testid=card-media-strip]")!.scrollLeft = 0));
    await sleep(100);
    await dPage.click("[data-testid=card-media-open-0]");
    await dPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
    await sleep(220);
    await dPage.click("[data-testid=fs-rotate-btn]");
    await sleep(300);
    const rot1440 = await dPage.evaluate(() => {
      const f = document.getElementById("fsFrame")!.getBoundingClientRect();
      const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return { fTop: Math.round(f.top), fBot: Math.round(f.bottom), hudTopBot: Math.round(top.bottom), hudBotTop: Math.round(bot.top) };
    });
    assert(rot1440.fTop >= rot1440.hudTopBot - 1 && rot1440.fBot <= rot1440.hudBotTop + 1, `1440x900 rotated photo inside HUDs (${JSON.stringify(rot1440)})`);
    await dPage.screenshot({ path: join(R12C_SHOTS_DIR, "09-desktop-1440-rotated-photo.png") });
    console.log("  ✓ Verified 1440×900 desktop drag-scroll & HUD-bounded photo rotation (09-desktop-1440-rotated-photo.png)");
    await desktopCtx.close();

    // -----------------------------------------------------------------------
    // 4. Round 18: 6 color schemes + Custom × Light/Dark — Settings switching + reload persistence,
    //    live OKLCH customizer (color inputs, tint slider, quick chips, reset), 14 @2x shots + 2 contact boards
    // -----------------------------------------------------------------------
    mkdirSync(R18_SHOTS_DIR, { recursive: true });
    const r18Ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const rp = await r18Ctx.newPage();
    rp.on("pageerror", (e) => pageErrors.push(`round18: ${e.message}`));
    rp.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(`round18: ${m.text()}`);
    });
    rp.on("response", (r) => {
      if (r.status() >= 400) netErrors.push(`round18 ${r.status()}: ${r.url()}`);
    });
    const ready = async () => {
      await rp.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(260);
    };
    await rp.goto(BASE_URL, { waitUntil: "networkidle" });
    await rp.evaluate(() => localStorage.clear());
    await rp.reload({ waitUntil: "networkidle" });
    await ready();

    const rgb = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
    };
    const painted = () =>
      rp.evaluate(() => {
        const root = document.documentElement;
        const bar = document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
        const sel = document.querySelector<HTMLElement>(".opt.is-selected");
        const stored = JSON.parse(localStorage.getItem("swipedeck.v2.prefs") || "{}");
        return {
          scheme: root.getAttribute("data-scheme"),
          mode: root.getAttribute("data-mode"),
          bg: getComputedStyle(document.body).backgroundColor,
          card: getComputedStyle(document.getElementById("card")!).backgroundColor,
          cta: getComputedStyle(bar).backgroundColor,
          ctaInk: getComputedStyle(bar).color,
          ring: sel ? getComputedStyle(sel).borderTopColor : null,
          inlineCanvas: root.style.getPropertyValue("--canvas"),
          inlineCount: [...root.style].filter((p) => p.startsWith("--")).length,
          themeColor: document.querySelector('meta[name="theme-color"]')!.getAttribute("content"),
          stored,
        };
      });
    const expectPainted = async (label: string, pal: { canvas: string; card: string; ctaBg: string; ctaInk: string; selectedAccentBar: string }, custom: boolean) => {
      const p = await painted();
      assert(p.bg === rgb(pal.canvas), `${label}: body ${p.bg} != canvas ${pal.canvas}`);
      assert(p.card === rgb(pal.card), `${label}: card ${p.card} != ${pal.card}`);
      assert(p.cta === rgb(pal.ctaBg) && p.ctaInk === rgb(pal.ctaInk), `${label}: CTA ${p.cta}/${p.ctaInk} != ${pal.ctaBg}/${pal.ctaInk}`);
      if (p.ring !== null) assert(p.ring === rgb(pal.selectedAccentBar), `${label}: selection ring ${p.ring} != ${pal.selectedAccentBar}`);
      assert(p.themeColor === pal.canvas, `${label}: theme-color ${p.themeColor} != ${pal.canvas}`);
      if (custom) assert(p.inlineCount === 27 && p.inlineCanvas === pal.canvas, `${label}: custom must write 27 inline vars (${p.inlineCount}, ${p.inlineCanvas})`);
      else assert(p.inlineCount === 0, `${label}: presets must clear inline custom vars (${p.inlineCount} left)`);
      return p;
    };
    const openSettings18 = async () => {
      await rp.click("[data-testid=open-settings-btn]");
      await rp.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
      await sleep(260);
    };
    const closeSettings18 = async () => {
      await rp.click("[data-testid=settings-close-btn]");
      await rp.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });
      await sleep(200);
    };
    const setInput = async (selector: string, value: string) => {
      await rp.$eval(
        selector,
        (el, v) => {
          const input = el as HTMLInputElement;
          input.value = v;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        },
        value,
      );
      await sleep(60);
    };
    const r18Shot = async (name: string, redGate = true) => {
      const file = join(R18_SHOTS_DIR, name);
      await rp.screenshot({ path: file });
      if (redGate) {
        const red = measureSignalRedRatio(file);
        assert(red.pct <= 0.5, `${name}: Signal Red pixel ratio ${red.pct.toFixed(3)}% > 0.50%`);
      }
      console.log(`  ✓ Captured tmp/round18-shots/${name}`);
      return file;
    };
    const specOf = (id: string) => COLOR_SCHEMES.find((c) => c.id === id)!;

    let shotNo = 1;
    const pad = (n: number) => String(n).padStart(2, "0");
    for (const mode of THEME_MODES) {
      for (const scheme of PRESET_SCHEME_IDS) {
        await setPresetViaSettings(rp, scheme, mode);
        await rp.reload({ waitUntil: "networkidle" });
        await ready();
        await checkDomInvariants(rp, `round18 ${scheme}/${mode} after reload`, scheme, mode);
        const p = await expectPainted(`${scheme}/${mode}`, specOf(scheme)[mode], false);
        assert(p.stored.scheme === scheme && p.stored.mode === mode, `${scheme}/${mode}: persisted prefs ${JSON.stringify(p.stored)}`);
        await r18Shot(`${pad(shotNo++)}-${scheme}-${mode}.png`);
      }

      const MINE: CustomModePalette = { canvas: "#E9EEF5", card: "#FFFFFF", text: "#0E1B2E", accent: "#144B3C", autoGuard: false };
      const full = (c: CustomModePalette) => sanitizeCustomStore({ light: c, dark: c }).light;
      if (mode === "light") {
        // First trip into Custom from 06 Ink seeds BOTH un-edited polarities from that preset (the deck does not jump).
        await openSettings18();
        assert(await rp.locator("[data-testid=custom-scheme-panel]").isHidden(), "customizer hidden while a preset is active");
        await rp.click("[data-testid=scheme-opt-custom]");
        await sleep(200);
        assert(await rp.locator("[data-testid=custom-scheme-panel]").isVisible(), "customizer opens on Custom");
        const seeded = await painted();
        assert(
          JSON.stringify(seeded.stored.custom) === JSON.stringify({ light: presetToCustomPalette("ink", "light"), dark: presetToCustomPalette("ink", "dark") }) &&
            seeded.stored.customEdited.light === false,
          `seeded from ink: ${JSON.stringify(seeded.stored)}`,
        );
        await expectPainted("custom seeded from ink", deriveCustomPalette(presetToCustomPalette("ink", "light"), "light"), true);
        assert((await rp.textContent("#settingsPresetMeta"))?.trim() === "Custom · LIGHT", "meta reads Custom · LIGHT");

        // Live edits through the 4 direct rows (pickers) — instant, no transition class.
        await setInput("#customCanvasColor", MINE.canvas.toLowerCase());
        await setInput("#customCardColor", MINE.card.toLowerCase());
        await setInput("#customTextColor", MINE.text.toLowerCase());
        await setInput("#customAccentColor", MINE.accent.toLowerCase());
        assert(!(await rp.evaluate(() => document.documentElement.classList.contains("skin-switching"))), "live input edits skip the transition");
        assert((await rp.inputValue("#customAccentHex")) === MINE.accent, "hex readout follows the picker");
        await expectPainted("custom live inputs", deriveCustomPalette(MINE, "light"), true);
        const badge = (await rp.textContent("[data-testid=custom-contrast-badge]"))!.trim();
        assert(/^対比 \d+\.\d:1 (AAA|AA|低め)$/.test(badge), `contrast badge ${badge}`);
        await closeSettings18();

        // Reload: persisted custom config re-paints before first frame.
        await rp.reload({ waitUntil: "networkidle" });
        await ready();
        await checkDomInvariants(rp, "round18 custom/light after reload", "custom", "light");
        const reloaded = await expectPainted("custom after reload", deriveCustomPalette(MINE, "light"), true);
        assert(JSON.stringify(reloaded.stored.custom.light) === JSON.stringify(full(MINE)) && reloaded.stored.customEdited.light === true, `persisted custom ${JSON.stringify(reloaded.stored)}`);
        await r18Shot(`${pad(shotNo++)}-custom-light.png`);

        // Settings with presets (02 Sage Light) for the board; edited custom colors survive the trip.
        await setPresetViaSettings(rp, "sage", "light");
        await openSettings18();
        assert((await rp.textContent("#settingsPresetMeta"))?.trim() === "02 Sage · LIGHT", "meta reads 02 Sage · LIGHT");
        await r18Shot("13-settings-presets-light.png", false);
        await rp.click("[data-testid=scheme-opt-custom]");
        await sleep(200);
        const back = (await painted()).stored;
        assert(JSON.stringify(back.custom.light) === JSON.stringify(full(MINE)), "edited custom.light restored after a preset round-trip");
        // The un-edited dark polarity re-seeds from 02 Sage.
        assert(JSON.stringify(back.custom.dark) === JSON.stringify(presetToCustomPalette("sage", "dark")), `dark re-seeded from sage: ${JSON.stringify(back.custom.dark)}`);
        await closeSettings18();
      } else {
        await setPresetViaSettings(rp, "custom", "dark");
        await rp.reload({ waitUntil: "networkidle" });
        await ready();
        await checkDomInvariants(rp, "round18 custom/dark after reload", "custom", "dark");
        await expectPainted("custom/dark (re-seeded from 06 Ink)", deriveCustomPalette(presetToCustomPalette("ink", "dark"), "dark"), true);
        await r18Shot(`${pad(shotNo++)}-custom-dark.png`);
        await openSettings18();
        await r18Shot("14-settings-customizer-dark.png", false);

        // 初期値に戻す -> DEFAULT_CUSTOM_THEME.dark only; light keeps MINE; a preset clears the inline vars.
        await rp.click("[data-testid=custom-scheme-reset]");
        await sleep(240);
        const reset = await painted();
        assert(JSON.stringify(reset.stored.custom.dark) === JSON.stringify(full(DEFAULT_CUSTOM_THEME.dark)) && reset.stored.customEdited.dark === false, `reset ${JSON.stringify(reset.stored)}`);
        assert(JSON.stringify(reset.stored.custom.light) === JSON.stringify(full(MINE)), "reset leaves custom.light alone");
        assert((await rp.inputValue("#customCanvasHex")) === "#000000" && (await rp.inputValue("#customAccentHex")) === "#FF8A00", "reset readouts");
        await expectPainted("custom reset", deriveCustomPalette(DEFAULT_CUSTOM_THEME.dark, "dark"), true);
        await rp.click("[data-testid=scheme-opt-sand]");
        await sleep(240);
        assert(await rp.locator("[data-testid=custom-scheme-panel]").isHidden(), "customizer hides on a preset");
        await expectPainted("back to sand/dark", specOf("sand").dark, false);
        await rp.click("[data-testid=scheme-opt-custom]");
        await sleep(240);
        assert(JSON.stringify((await painted()).stored.custom.dark) === JSON.stringify(presetToCustomPalette("sand", "dark")), "un-edited Custom dark re-seeds from 04 Sand");
        await rp.click("[data-testid=scheme-opt-smoke]");
        await sleep(200);
        await closeSettings18();
        await expectPainted("smoke/dark final", specOf("smoke").dark, false);
      }
    }
    console.log("  ✓ Verified Round 18: 6 schemes × Light/Dark via Settings + reload, live OKLCH customizer (inputs, slider, chips, persistence, reset, preset round-trip)");

    // Contact boards: all 6 presets + Custom + Settings, side by side with clear labels (@2x).
    const boardItems = (mode: ThemeMode) => {
      const offset = mode === "light" ? 0 : PRESET_SCHEME_IDS.length + 1;
      const cells = PRESET_SCHEME_IDS.map((id, i) => {
        const spec = specOf(id);
        const pal = spec[mode];
        return { code: spec.code, title: spec.label, sub: mode.toUpperCase(), chips: [pal.canvas, pal.card, pal.ctaBg], file: `${pad(offset + i + 1)}-${id}-${mode}.png` };
      });
      const cust = mode === "light" ? deriveCustomPalette({ canvas: "#E9EEF5", card: "#FFFFFF", text: "#0E1B2E", accent: "#144B3C", autoGuard: false }, mode) : deriveCustomPalette(presetToCustomPalette("ink", "dark"), mode);
      cells.push({ code: "+", title: "Custom", sub: mode === "light" ? "4 色 · 直接指定" : "Ink から複製", chips: [cust.canvas, cust.card, cust.ctaBg], file: `${pad(offset + PRESET_SCHEME_IDS.length + 1)}-custom-${mode}.png` });
      cells.push(
        mode === "light"
          ? { code: "SET", title: "設定シート", sub: "6 案 + Custom", chips: [], file: "13-settings-presets-light.png" }
          : { code: "SET", title: "Custom 調整", sub: "背景 · カード · 文字 · アクセント", chips: [], file: "14-settings-customizer-dark.png" },
      );
      return cells;
    };
    for (const mode of THEME_MODES) {
      const dark = mode === "dark";
      const cells = boardItems(mode)
        .map(
          (c) => `<figure>
            <figcaption><b>${c.code}</b><span>${c.title}</span><small>${c.sub}</small></figcaption>
            <img src="data:image/png;base64,${readFileSync(join(R18_SHOTS_DIR, c.file)).toString("base64")}" />
            <div class="chips">${c.chips.map((h) => `<i style="background:${h}"></i><code>${h}</code>`).join("")}</div>
          </figure>`,
        )
        .join("");
      const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
        * { box-sizing: border-box; }
        body { margin: 0; width: 2000px; height: 820px; overflow: hidden; padding: 28px 32px; display: flex; flex-direction: column; gap: 18px;
          background: ${dark ? "#161616" : "#E9E9E9"}; color: ${dark ? "#F2F2F2" : "#151515"};
          font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif; }
        header { display: flex; align-items: baseline; justify-content: space-between; border-bottom: 1px solid ${dark ? "#3A3A3A" : "#C8C8C8"}; padding-bottom: 12px; }
        h1 { margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.01em; }
        header span { font-family: "SF Mono", ui-monospace, monospace; font-size: 12px; opacity: 0.7; }
        .row { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 18px; }
        figure { margin: 0; display: flex; flex-direction: column; gap: 8px; }
        figcaption { display: flex; align-items: baseline; gap: 7px; white-space: nowrap; min-width: 0; overflow: hidden; }
        figcaption b { font-family: "SF Mono", ui-monospace, monospace; font-size: 12px; padding: 2px 7px; border-radius: 999px; background: ${dark ? "#F2F2F2" : "#1B1B1B"}; color: ${dark ? "#141414" : "#F2F2F2"}; }
        figcaption span { font-size: 16px; font-weight: 800; }
        figcaption small { font-size: 10.5px; opacity: 0.66; overflow: hidden; text-overflow: ellipsis; }
        img { width: 100%; border-radius: 22px; border: 1px solid ${dark ? "#3A3A3A" : "#C4C4C4"}; display: block; }
        .chips { display: flex; align-items: center; gap: 4px; min-height: 16px; font-family: "SF Mono", ui-monospace, monospace; font-size: 9.5px; }
        .chips i { width: 12px; height: 12px; border-radius: 4px; border: 1px solid rgba(128,128,128,.5); display: inline-block; }
        .chips code { margin-right: 4px; opacity: 0.8; }
      </style></head><body>
        <header><h1>SWIPEDECK · 6 カラースキーム + Custom · ${dark ? "DARK" : "LIGHT"}</h1><span>Smoked Slate shell only · OKLCH customizer · WCAG 2.1 auto-corrected · 390×844 @2x</span></header>
        <div class="row">${cells}</div>
      </body></html>`;
      const bCtx = await browser.newContext({ viewport: { width: 2000, height: 820 }, deviceScaleFactor: 2 });
      const bPage = await bCtx.newPage();
      await bPage.setContent(html, { waitUntil: "load" });
      await sleep(150);
      const out = join(R18_SHOTS_DIR, `board-${mode}.png`);
      await bPage.screenshot({ path: out });
      await bCtx.close();
      assert(statSync(out).size > 100_000, `board-${mode}.png too small`);
      console.log(`  ✓ Composed tmp/round18-shots/board-${mode}.png (2000×820 @2x)`);
    }
    for (const f of [
      ...THEME_MODES.flatMap((mode, mi) => [...PRESET_SCHEME_IDS.map((id, i) => `${pad(mi * (PRESET_SCHEME_IDS.length + 1) + i + 1)}-${id}-${mode}.png`), `${pad((mi + 1) * (PRESET_SCHEME_IDS.length + 1))}-custom-${mode}.png`]),
      "13-settings-presets-light.png",
      "14-settings-customizer-dark.png",
    ]) {
      const sz = statSync(join(R18_SHOTS_DIR, f)).size;
      assert(sz > 50_000, `Round 18 screenshot ${f} too small (${sz} bytes)`);
    }
    await r18Ctx.close();

    // -----------------------------------------------------------------------
    // 5. Round 19: full-freedom 4-color customizer (4 verbatim colors per polarity, opt-in auto-guard,
    //    detail overrides, copy / reset), responsive sheet, side-chat pill, @2x shots + contact sheet.
    // -----------------------------------------------------------------------
    mkdirSync(R19_SHOTS_DIR, { recursive: true });
    const r19Ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block" });
    const q = await r19Ctx.newPage();
    q.on("pageerror", (e) => pageErrors.push(`round19: ${e.message}`));
    q.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(`round19: ${m.text()}`);
    });
    q.on("response", (r) => {
      if (r.status() >= 400) netErrors.push(`round19 ${r.status()}: ${r.url()}`);
    });
    // Side-chat pill: the demo deck is Home-only, so the first card is relabelled as a side-chat card.
    await q.route("**/api/queue*", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { cards?: Array<Record<string, unknown>> };
      if (body.cards?.[0]) {
        body.cards[0].chatTitle = "Release 0.2 リリース判断（サイドチャット）";
        body.cards[0].chatKind = "side";
      }
      await route.fulfill({ response: res, json: body });
    });
    const q19Ready = async () => {
      await q.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(260);
    };
    await q.goto(BASE_URL + "/?scheme=smoke&mode=light", { waitUntil: "networkidle" });
    await q.evaluate(() => localStorage.clear());
    await q.reload({ waitUntil: "networkidle" });
    await q19Ready();
    await q.evaluate(() => history.replaceState(null, "", "/"));
    const rgb19 = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
    };
    const st19 = () =>
      q.evaluate(() => {
        const root = document.documentElement;
        const bar = document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
        return {
          scheme: root.getAttribute("data-scheme"),
          mode: root.getAttribute("data-mode"),
          surface: root.getAttribute("data-surface"),
          bg: getComputedStyle(document.body).backgroundColor,
          card: getComputedStyle(document.getElementById("card")!).backgroundColor,
          cta: getComputedStyle(bar).backgroundColor,
          vars: Object.fromEntries([...root.style].filter((p) => p.startsWith("--")).map((p) => [p, root.style.getPropertyValue(p)])),
          themeColor: document.querySelector('meta[name="theme-color"]')!.getAttribute("content"),
          stored: JSON.parse(localStorage.getItem("swipedeck.v2.prefs") || "{}"),
          skinSwitching: root.classList.contains("skin-switching"),
        };
      });
    const open19 = async () => {
      if (await q.locator("[data-testid=settings-sheet]").isVisible()) return;
      await q.click("[data-testid=open-settings-btn]");
      await q.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
      await sleep(260);
    };
    const close19 = async () => {
      await q.click("[data-testid=settings-close-btn]");
      await q.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });
      await sleep(200);
    };
    const picker = async (selector: string, value: string) => {
      await q.$eval(
        selector,
        (el, v) => {
          const input = el as HTMLInputElement;
          input.value = v;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        },
        value,
      );
      await sleep(60);
    };
    const typeHex = async (selector: string, text: string) => {
      await q.click(selector);
      await q.fill(selector, text);
      await sleep(60);
    };
    const shot19 = async (name: string) => {
      const file = join(R19_SHOTS_DIR, name);
      await q.screenshot({ path: file });
      assert(statSync(file).size > 30_000, `${name} too small`);
      console.log(`  ✓ Captured tmp/round19-shots/${name}`);
      return file;
    };
    const full19 = (c: CustomModePalette) => sanitizeCustomStore({ light: c, dark: c }).light;

    // a) Into Custom from 01 Smoke Light: seeded verbatim from Smoke (both polarities), nothing jumps.
    await open19();
    await q.click("[data-testid=scheme-opt-custom]");
    await sleep(220);
    let s19 = await st19();
    assert(s19.scheme === "custom" && s19.bg === rgb19(COLOR_SCHEMES[0]!.light.canvas), `custom seeded from smoke light (${s19.bg})`);
    assert(JSON.stringify(s19.stored.custom.dark) === JSON.stringify(presetToCustomPalette("smoke", "dark")), "dark seeded from smoke too");

    // b) Direct edits in Light mode: hex text for canvas (with and without '#'), pickers for card / text / accent.
    await typeHex("[data-testid=custom-canvas-hex]", "00");
    s19 = await st19();
    assert(s19.stored.custom.light.canvas === COLOR_SCHEMES[0]!.light.canvas, "half-typed hex never overwrites the stored color");
    await q.locator("[data-testid=custom-canvas-hex]").blur();
    await sleep(80);
    assert((await q.inputValue("[data-testid=custom-canvas-hex]")) === COLOR_SCHEMES[0]!.light.canvas, "invalid hex reverts on blur");
    await typeHex("[data-testid=custom-canvas-hex]", "000000");
    s19 = await st19();
    assert(s19.bg === "rgb(0, 0, 0)" && !s19.skinSwitching, `canvas applies live on a valid 6-hex (${s19.bg})`);
    await q.locator("[data-testid=custom-canvas-hex]").blur();
    await sleep(60);
    assert((await q.inputValue("[data-testid=custom-canvas-hex]")) === "#000000", "hex normalized on blur");
    await typeHex("[data-testid=custom-card-hex]", "#121216");
    await q.locator("[data-testid=custom-card-hex]").press("Enter");
    await picker("[data-testid=custom-text-color]", "#f5f5f7");
    await picker("[data-testid=custom-accent-color]", "#ff8a00");
    s19 = await st19();
    const amber: CustomModePalette = { canvas: "#000000", card: "#121216", text: "#F5F5F7", accent: "#FF8A00", autoGuard: false };
    assert(s19.bg === "rgb(0, 0, 0)" && s19.card === rgb19("#121216") && s19.cta === "rgb(255, 138, 0)", `verbatim OLED amber (${s19.bg} / ${s19.card} / ${s19.cta})`);
    assert(s19.themeColor === "#000000" && s19.surface === "dark", `theme-color ${s19.themeColor}, data-surface ${s19.surface} (dark canvas in Light)`);
    assert(JSON.stringify(s19.vars) === JSON.stringify(Object.fromEntries(Object.entries(paletteVars(deriveCustomPalette(amber, "light"))))), "27 inline vars = deriveCustomPalette(amber)");
    assert(s19.stored.customEdited.light === true && s19.stored.customEdited.dark === false, `edited flags ${JSON.stringify(s19.stored.customEdited)}`);
    const badge19 = (await q.textContent("[data-testid=custom-contrast-badge]"))!.trim();
    assert(/^対比 1\d\.\d:1 AAA$/.test(badge19), `contrast pill ${badge19}`);

    // c) 自動補正: low-contrast text is rescued only while the guard is ON; canvas / card stay exact.
    await picker("[data-testid=custom-text-color]", "#2a2a2e");
    assert(/低め$/.test((await q.textContent("[data-testid=custom-contrast-badge]"))!.trim()), "pill flags low contrast");
    await q.click("[data-testid=custom-guard-toggle]");
    await sleep(240);
    assert((await q.getAttribute("[data-testid=custom-guard-toggle]", "aria-checked")) === "true", "guard switch on");
    s19 = await st19();
    assert(s19.stored.custom.light.autoGuard === true, "autoGuard persisted");
    assert(contrastRatio(s19.vars["--ink-primary"]!, "#121216") >= 7 && s19.bg === "rgb(0, 0, 0)" && s19.card === rgb19("#121216"), `guard rescues ink only (${s19.vars["--ink-primary"]})`);
    assert(/AAA$/.test((await q.textContent("[data-testid=custom-contrast-badge]"))!.trim()), "pill AAA under guard");
    await q.click("[data-testid=custom-guard-toggle]");
    await sleep(240);
    assert((await st19()).vars["--ink-primary"] === "#2A2A2E", "guard OFF -> verbatim text again");
    await picker("[data-testid=custom-text-color]", "#f5f5f7");

    // d) Detail overrides: open <details>, override 枠線 + 下部ドック, clear one with ×.
    assert((await q.textContent("#customAdvCount"))?.trim() === "自動", "override count starts at 自動");
    assert(await q.locator("[data-testid=adv-border-clear]").isHidden(), "× hidden while auto");
    await q.click("[data-testid=custom-adv-details] > summary");
    await sleep(120);
    assert(await q.locator("[data-testid=adv-border-hex]").isVisible(), "details expand");
    const autoBorder = deriveCustomPalette(amber, "light").border;
    assert((await q.inputValue("[data-testid=adv-border-hex]")) === autoBorder, `auto border shown (${autoBorder})`);
    // Round 19b: focus ring + invalid cue live on the .cs-adv-item (the input itself has outline: none).
    await typeHex("[data-testid=adv-border-hex]", "zzzzzz");
    const advCue = await q.evaluate(() => {
      const item = document.querySelector<HTMLElement>('[data-adv-item="border"]')!;
      const cs = getComputedStyle(item);
      return { outline: cs.outlineStyle, outlineW: cs.outlineWidth, shadow: cs.boxShadow, invalid: item.querySelector(".cs-adv-ctrl")!.classList.contains("is-invalid") };
    });
    assert(advCue.outline === "solid" && advCue.outlineW === "2px", `adv hex focus ring on the item ${JSON.stringify(advCue)}`);
    assert(advCue.invalid && /inset/.test(advCue.shadow), `adv invalid cue ${JSON.stringify(advCue)}`);
    assert((await st19()).stored.custom.light.border === null, "invalid adv hex never stored");
    await typeHex("[data-testid=adv-border-hex]", "3A3A44");
    await q.locator("[data-testid=adv-border-hex]").blur();
    await picker("[data-testid=adv-dockBg-color]", "#0a0a0c");
    s19 = await st19();
    assert(s19.vars["--border"] === "#3A3A44" && s19.vars["--dock-bg"] === "#0A0A0C", `overrides painted (${s19.vars["--border"]} / ${s19.vars["--dock-bg"]})`);
    assert((await q.textContent("#customAdvCount"))?.trim() === "2 件", "override count 2 件");
    assert(await q.locator("[data-testid=adv-border-clear]").isVisible(), "× shown once overridden");
    await shot19("02-settings-custom-expanded.png");
    await q.click("[data-testid=adv-border-clear]");
    await sleep(240);
    s19 = await st19();
    assert(s19.stored.custom.light.border === null && s19.vars["--border"] === autoBorder && s19.vars["--dock-bg"] === "#0A0A0C", "× clears only that slot back to auto");
    assert((await q.textContent("#customAdvCount"))?.trim() === "1 件", "override count 1 件");
    await q.click("[data-testid=adv-dockBg-clear]");
    await sleep(240);
    await q.click("[data-testid=custom-adv-details] > summary");
    await sleep(120);

    // e) Light / Dark independent: Dark gets Phosphor Terminal; both survive a reload.
    await q.click("[data-testid=mode-opt-dark]");
    await sleep(260);
    s19 = await st19();
    assert(s19.bg === rgb19(COLOR_SCHEMES[0]!.dark.canvas), `dark shows its own (smoke-seeded) custom (${s19.bg})`);
    const phosphor: CustomModePalette = { canvas: "#000000", card: "#050A05", text: "#86EFAC", accent: "#22C55E", autoGuard: false };
    for (const [k, v] of Object.entries({ canvas: "000000", card: "050a05", text: "86EFAC", accent: "#22c55e" })) {
      await typeHex(`[data-testid=custom-${k}-hex]`, v);
      await q.locator(`[data-testid=custom-${k}-hex]`).blur();
    }
    await sleep(120);
    await close19();
    await q.reload({ waitUntil: "networkidle" });
    await q19Ready();
    s19 = await st19();
    assert(s19.mode === "dark" && s19.cta === rgb19("#22C55E") && s19.card === rgb19("#050A05"), `phosphor dark after reload (${s19.cta})`);
    assert(JSON.stringify(s19.stored.custom.dark) === JSON.stringify(full19(phosphor)) && JSON.stringify(s19.stored.custom.light) === JSON.stringify(full19(amber)), `independent persistence ${JSON.stringify(s19.stored.custom)}`);
    await shot19("05-deck-phosphor-terminal.png");
    await open19();
    await shot19("01-settings-custom-collapsed.png");
    await q.click("[data-testid=mode-opt-light]");
    await sleep(260);
    s19 = await st19();
    assert(s19.bg === "rgb(0, 0, 0)" && s19.cta === "rgb(255, 138, 0)", "light keeps OLED amber");

    // f) 既存案からコピー (Plum) on Light, then 初期値に戻す (Light only).
    await q.selectOption("[data-testid=custom-copy-preset]", "plum");
    await sleep(260);
    s19 = await st19();
    assert(JSON.stringify(s19.stored.custom.light) === JSON.stringify(presetToCustomPalette("plum", "light")) && s19.stored.customEdited.light === true, "copy from Plum");
    assert((await q.$eval("[data-testid=custom-copy-preset]", (el) => (el as HTMLSelectElement).selectedIndex)) === 0, "copy select resets to index 0");
    assert(s19.bg === rgb19(COLOR_SCHEMES[4]!.light.canvas), "copied plum painted");
    await q.click("[data-testid=custom-scheme-reset]");
    await sleep(260);
    s19 = await st19();
    assert(JSON.stringify(s19.stored.custom.light) === JSON.stringify(full19(DEFAULT_CUSTOM_THEME.light)) && s19.stored.customEdited.light === false, "reset light to defaults");
    assert(JSON.stringify(s19.stored.custom.dark) === JSON.stringify(full19(phosphor)), "reset leaves dark alone");
    assert(s19.bg === rgb19("#F2F2F4") && s19.cta === rgb19("#1A427A"), "default light painted");

    // g) Back to a preset: inline vars and data-surface removed; preset CSS takes over.
    await q.click("[data-testid=scheme-opt-cobalt]");
    await sleep(260);
    s19 = await st19();
    assert(Object.keys(s19.vars).length === 0 && s19.surface === null && s19.bg === rgb19(COLOR_SCHEMES[2]!.light.canvas), `preset cleans inline vars (${Object.keys(s19.vars).length})`);
    await close19();

    // h) Responsive: Custom with <details> open at 390×844 and 320×568 — no horizontal overflow, nothing clipped.
    await q.click("[data-testid=open-settings-btn]");
    await q.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
    await q.click("[data-testid=scheme-opt-custom]");
    await sleep(220);
    await q.click("[data-testid=custom-adv-details] > summary");
    await sleep(120);
    for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
      await q.setViewportSize(vp);
      await sleep(260);
      const lay = await q.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>("[data-testid=settings-sheet]")!;
        const body = sheet.querySelector<HTMLElement>(".st-body") ?? sheet;
        const panel = document.getElementById("customSchemePanel")!;
        const sr = sheet.getBoundingClientRect();
        const pr = panel.getBoundingClientRect();
        const ctrls = [...panel.querySelectorAll<HTMLElement>("input, button, select, summary")].filter((e) => e.getClientRects().length > 0);
        const outside = ctrls.filter((e) => {
          const r = e.getBoundingClientRect();
          return r.left < pr.left - 0.5 || r.right > pr.right + 0.5;
        }).map((e) => e.dataset.testid ?? e.id ?? e.tagName);
        const overflowing = [...panel.querySelectorAll<HTMLElement>("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible" && !["INPUT", "SELECT"].includes(e.tagName)).map((e) => e.className || e.tagName);
        return {
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          sheetOverflow: sheet.scrollWidth - sheet.clientWidth,
          bodyOverflow: body.scrollWidth - body.clientWidth,
          sheetH: sr.height,
          vh: window.innerHeight,
          sheetInView: sr.left >= -0.5 && sr.right <= window.innerWidth + 0.5,
          outside,
          overflowing,
          bodyScrollable: body.scrollHeight > body.clientHeight,
          details: (document.getElementById("customAdvDetails") as HTMLDetailsElement).open,
        };
      });
      assert(lay.details, `${vp.width}: details stay open`);
      assert(lay.docOverflow <= 0 && lay.sheetOverflow <= 0 && lay.bodyOverflow <= 0, `${vp.width}×${vp.height}: horizontal overflow ${JSON.stringify(lay)}`);
      assert(lay.sheetInView && lay.outside.length === 0, `${vp.width}: controls clipped ${JSON.stringify(lay.outside)}`);
      assert(lay.sheetH <= lay.vh * 0.86 + 1, `${vp.width}: sheet within 86dvh (${lay.sheetH} / ${lay.vh})`);
      // The last controls are reachable by scrolling the sheet body and fully visible once there.
      for (const id of ["custom-copy-preset", "custom-scheme-reset", "adv-dockBg-hex"]) {
        await q.locator(`[data-testid=${id}]`).scrollIntoViewIfNeeded();
        await sleep(60);
        const r = await q.locator(`[data-testid=${id}]`).boundingBox();
        assert(!!r && r.x >= 0 && r.x + r.width <= vp.width + 0.5 && r.y >= 0 && r.y + r.height <= vp.height + 0.5, `${vp.width}: ${id} visible after scroll ${JSON.stringify(r)}`);
      }
      if (vp.width === 320) await shot19("08-settings-320-expanded.png");
      console.log(`  ✓ Round 19 sheet ${vp.width}×${vp.height}: details open, overflow 0, all controls reachable`);
    }
    await q.setViewportSize({ width: 390, height: 844 });
    await sleep(200);
    await q.click("[data-testid=custom-adv-details] > summary");
    await close19();

    // i) Live deck renders of unlocked palettes via strict URL params (+ side-chat pill).
    const decks: Array<{ file: string; mode: ThemeMode; q: string; pal: CustomModePalette; label: string }> = [
      { file: "03-deck-pure-oled-amber.png", mode: "dark", q: "canvas=000000&card=121216&text=F5F5F7&accent=FF8A00&guard=0", pal: amber, label: "Pure OLED × Amber" },
      { file: "04-deck-crisp-paper-red.png", mode: "light", q: "canvas=FFFFFF&card=FFFFFF&text=111111&accent=D7261E&guard=0", pal: { canvas: "#FFFFFF", card: "#FFFFFF", text: "#111111", accent: "#D7261E", autoGuard: false }, label: "Crisp Paper × Red" },
      { file: "05-deck-phosphor-terminal.png", mode: "dark", q: "canvas=000000&card=050A05&text=86EFAC&accent=22C55E&guard=0", pal: phosphor, label: "Phosphor Terminal" },
    ];
    for (const d of decks) {
      await q.goto(`${BASE_URL}/?scheme=custom&mode=${d.mode}&${d.q}`, { waitUntil: "networkidle" });
      await q19Ready();
      const st = await st19();
      const want = deriveCustomPalette(d.pal, d.mode);
      assert(st.bg === rgb19(want.canvas) && st.card === rgb19(want.card) && st.cta === rgb19(want.ctaBg) && st.themeColor === want.canvas, `${d.label}: verbatim render (${st.bg} ${st.card} ${st.cta})`);
      assert(want.canvas === d.pal.canvas && want.ctaBg === d.pal.accent, `${d.label}: engine verbatim`);
      const pill = await q.evaluate(() => {
        const p = document.querySelector<HTMLElement>("[data-testid=card-chat-pill]");
        const head = document.querySelector<HTMLElement>(".card-head");
        if (!p || !head) return null;
        const r = p.getBoundingClientRect();
        const h = head.getBoundingClientRect();
        return { text: p.textContent, ellipsis: p.scrollWidth > p.clientWidth, within: r.right <= h.right + 0.5 && r.left >= h.left - 0.5, title: p.title, h: r.height };
      });
      assert(pill && pill.text?.startsWith("Release 0.2") && pill.within && pill.title.includes("サイドチャット"), `${d.label}: side-chat pill ${JSON.stringify(pill)}`);
      await shot19(d.file);
    }
    // Side-chat pill at 320 px: single line, ellipsized, never wider than the header.
    await q.setViewportSize({ width: 320, height: 568 });
    await sleep(300);
    const pill320 = await q.evaluate(() => {
      const p = document.querySelector<HTMLElement>("[data-testid=card-chat-pill]")!;
      const head = document.querySelector<HTMLElement>(".card-head")!;
      const chip = document.querySelector<HTMLElement>(".who-top .bot-chip")!;
      const r = p.getBoundingClientRect();
      return { lines: Math.round(r.height / 15), right: r.right, headRight: head.getBoundingClientRect().right, sameRow: Math.abs(r.top + r.height / 2 - (chip.getBoundingClientRect().top + chip.getBoundingClientRect().height / 2)) < 4, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, ws: getComputedStyle(p).whiteSpace, to: getComputedStyle(p).textOverflow };
    });
    assert(pill320.lines <= 1 && pill320.right <= pill320.headRight + 0.5 && pill320.sameRow && pill320.doc <= 0 && pill320.ws === "nowrap" && pill320.to === "ellipsis", `320 side-chat pill ${JSON.stringify(pill320)}`);
    await shot19("06-side-chat-pill-320.png");
    await q.setViewportSize({ width: 390, height: 844 });
    await sleep(200);
    // Zoomed crop of the card header with the side-chat pill.
    const headBox = await q.locator(".card-head").boundingBox();
    assert(!!headBox, "card head box");
    await q.screenshot({ path: join(R19_SHOTS_DIR, "07-side-chat-pill-crop.png"), clip: { x: Math.max(0, headBox!.x - 8), y: Math.max(0, headBox!.y - 8), width: Math.min(390, headBox!.width + 16), height: headBox!.height + 16 } });
    // Home cards keep no pill.
    const homePills = await q.evaluate(() => document.querySelectorAll("[data-testid=card-chat-pill]").length);
    assert(homePills === 1, `exactly one card (the routed side-chat one) shows a pill (${homePills})`);
    console.log("  ✓ Verified Round 19 4-color customizer: hex + picker edits, verbatim black / amber, guard, details overrides + ×, Light/Dark persistence, copy, reset, preset cleanup, responsive 390/320, side-chat pill");

    // j) Contact sheet board-round19.png.
    const r19Cells = [
      { file: "01-settings-custom-collapsed.png", code: "A", title: "設定 · 4 色カスタム", sub: "4 色を直接指定（ダーク）" },
      { file: "02-settings-custom-expanded.png", code: "A+", title: "詳細パーツ展開", sub: "枠線 · 下部ドック上書き" },
      { file: "03-deck-pure-oled-amber.png", code: "01", title: "Pure OLED × Amber", sub: "#000000 / #121216 / #FF8A00" },
      { file: "04-deck-crisp-paper-red.png", code: "02", title: "Crisp Paper × Red", sub: "#FFFFFF / #FFFFFF / #D7261E" },
      { file: "05-deck-phosphor-terminal.png", code: "03", title: "Phosphor Terminal", sub: "#000000 / #050A05 / #86EFAC" },
      { file: "06-side-chat-pill-320.png", code: "320", title: "サイドチャット表示", sub: "320×568 · 1 行で省略" },
      { file: "08-settings-320-expanded.png", code: "320", title: "設定 320×568", sub: "詳細展開でもはみ出しなし" },
    ];
    const r19Html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; }
      body { margin: 0; width: 2200px; height: 980px; overflow: hidden; padding: 28px 32px; display: flex; flex-direction: column; gap: 18px; background: #161618; color: #F2F2F2; font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif; }
      header { display: flex; align-items: baseline; justify-content: space-between; border-bottom: 1px solid #3A3A3A; padding-bottom: 12px; }
      h1 { margin: 0; font-size: 24px; font-weight: 800; }
      header span { font-family: "SF Mono", ui-monospace, monospace; font-size: 12px; opacity: 0.7; }
      .row { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 18px; align-items: start; }
      figure { margin: 0; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
      figcaption { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      figcaption b { align-self: flex-start; font-family: "SF Mono", ui-monospace, monospace; font-size: 11px; padding: 2px 7px; border-radius: 999px; background: #F2F2F2; color: #141414; }
      figcaption span { font-size: 15px; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      figcaption small { font-size: 10.5px; opacity: 0.7; font-family: "SF Mono", ui-monospace, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .frame { width: 100%; aspect-ratio: 390 / 844; display: flex; align-items: flex-start; justify-content: center; }
      img { max-width: 100%; max-height: 100%; border-radius: 20px; border: 1px solid #3A3A3A; display: block; }
      .crop { margin-top: 6px; }
      .crop img { border-radius: 12px; max-height: none; width: 100%; }
    </style></head><body>
      <header><h1>SWIPEDECK Round 19 · 4 色完全自由 + 詳細パーツ · サイドチャット表示</h1><span>verbatim colors · auto-guard opt-in · Light / Dark 独立保存 · @2x</span></header>
      <div class="row">${r19Cells
        .map((c) => `<figure><figcaption><b>${c.code}</b><span>${c.title}</span><small>${c.sub}</small></figcaption><div class="frame"><img src="data:image/png;base64,${readFileSync(join(R19_SHOTS_DIR, c.file)).toString("base64")}" /></div>${c.file.startsWith("06") ? `<div class="crop"><img src="data:image/png;base64,${readFileSync(join(R19_SHOTS_DIR, "07-side-chat-pill-crop.png")).toString("base64")}" /></div>` : ""}</figure>`)
        .join("")}</div>
    </body></html>`;
    const b19 = await browser.newContext({ viewport: { width: 2200, height: 980 }, deviceScaleFactor: 2 });
    const b19p = await b19.newPage();
    await b19p.setContent(r19Html, { waitUntil: "load" });
    await sleep(200);
    const board19 = join(R19_SHOTS_DIR, "board-round19.png");
    await b19p.screenshot({ path: board19 });
    await b19.close();
    assert(statSync(board19).size > 200_000, "board-round19.png too small");
    console.log("  ✓ Composed tmp/round19-shots/board-round19.png (2200×980 @2x)");
    await r19Ctx.close();

    // -----------------------------------------------------------------------
    // 3. Composite Overview Sheet (1840×1120 @2x) pairing all 5 mobile themes + Settings Sheet
    // -----------------------------------------------------------------------
    const toDataUri = (p: string) => `data:image/png;base64,${readFileSync(p).toString("base64")}`;
    const items = [
      { code: "06", title: "Ink", sub: "Dark", src: toDataUri(shot01) },
      { code: "02", title: "Sage", sub: "Dark", src: toDataUri(shot02) },
      { code: "03", title: "Cobalt", sub: "Dark", src: toDataUri(shot03) },
      { code: "04", title: "Sand", sub: "Dark", src: toDataUri(shot04) },
      { code: "05", title: "Plum", sub: "Dark", src: toDataUri(shot05) },
      { code: "SET", title: "設定シート", sub: "6 案 + Custom × Light/Dark", src: toDataUri(shot06) },
    ];
    const overviewHtml = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; }
      body {
        margin: 0; width: 1840px; height: 1120px; overflow: hidden;
        background: #E4E4E4; color: #161616;
        font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
        padding: 36px 40px 32px; display: flex; flex-direction: column; gap: 22px;
      }
      header { display: flex; align-items: flex-end; justify-content: space-between; border-bottom: 1px solid #C6C6C6; padding-bottom: 16px; }
      .eyebrow { font-family: "SF Mono", ui-monospace, monospace; font-size: 11px; letter-spacing: 0.1em; color: #555; }
      h1 { margin: 5px 0 0; font-size: 26px; font-weight: 800; letter-spacing: -0.02em; }
      .pills { display: flex; gap: 8px; }
      .pill { font-family: "SF Mono", ui-monospace, monospace; font-size: 11px; font-weight: 650; padding: 5px 11px; border-radius: 999px; background: #EBEBEB; border: 1px solid #C4C4C4; color: #222; }
      .grid { flex: 1; display: grid; grid-template-columns: repeat(6, 1fr); gap: 20px; align-items: start; }
      .col { display: flex; flex-direction: column; gap: 10px; align-items: center; }
      .meta { width: 100%; display: flex; flex-direction: column; gap: 2px; }
      .code { font-family: "SF Mono", ui-monospace, monospace; font-size: 10px; font-weight: 700; color: #555; letter-spacing: 0.08em; }
      .ttl { font-size: 15px; font-weight: 800; color: #141414; }
      .sub { font-size: 11px; color: #555; }
      .frame {
        width: 100%; aspect-ratio: 390 / 844;
        border-radius: 26px; overflow: hidden;
        border: 1px solid #B8B8B8;
        box-shadow: 0 14px 32px rgba(0,0,0,0.14);
        background: #1B1B1B;
      }
      .frame img { display: block; width: 100%; height: 100%; object-fit: cover; }
      footer { display: flex; justify-content: space-between; font-family: "SF Mono", ui-monospace, monospace; font-size: 11px; color: #555; border-top: 1px solid #C6C6C6; padding-top: 12px; }
    </style></head><body>
      <header>
        <div>
          <div class="eyebrow">SWIPEDECK PRODUCTION SKIN · PHASE 4 · ${BASE_URL}</div>
          <h1>5 Color Schemes × Light/Dark (10 Presets) + Custom · Smoked Slate Shell</h1>
        </div>
        <div class="pills">
          <span class="pill">5 SCHEMES × 2 MODES = 10</span>
          <span class="pill">MARK C1 · STACKED APERTURE</span>
          <span class="pill">WCAG AA/AAA · RED &lt;= 0.50%</span>
        </div>
      </header>
      <div class="grid">
        ${items
          .map(
            (it) => `<div class="col">
              <div class="meta">
                <span class="code">${it.code}</span>
                <span class="ttl">${it.title}</span>
                <span class="sub">${it.sub}</span>
              </div>
              <div class="frame"><img src="${it.src}" alt="${it.title}" /></div>
            </div>`,
          )
          .join("")}
      </div>
      <footer>
        <span>Kid Duckie 01 Icons + OS/App Synced Favicons · Zero U+2699 · Zero Pink/Brick Washes</span>
        <span>Captured @2x Retina from ${BASE_URL}</span>
      </footer>
    </body></html>`;

    const ovCtx = await browser.newContext({ viewport: { width: 1840, height: 1120 }, deviceScaleFactor: 2 });
    const ovPage = await ovCtx.newPage();
    await ovPage.setContent(overviewHtml, { waitUntil: "load" });
    await sleep(150);
    const shot00 = join(SHOTS_DIR, "00-all-5-schemes-overview.png");
    await ovPage.screenshot({ path: shot00 });
    console.log("  ✓ Captured 00-all-5-schemes-overview.png (1840×1120 @2x)");
    await ovCtx.close();

    // Item #744 R3 regression: all 15 themes x 390/360/320 x JA & EN confirm label fit,
    // Sky switcher containment & zero confirm overlap, plus snooze/recovery pill --hdr-mark-shift reset.
    const r3Themes = [
      ["standard", "scheme=ink&mode=dark"],
      ["carbon", "theme=carbon"],
      ["daily", "theme=daily"],
      ["mist", "theme=mist"],
      ["dawn", "theme=dawn"],
      ["marine", "theme=marine"],
      ["night", "theme=night"],
      ["sky", "theme=sky"],
      ["bloom", "theme=bloom"],
      ["stack", "theme=stack"],
      ["porcelain", "theme=porcelain"],
      ["halo", "theme=halo"],
      ["eight", "theme=eight"],
      ["terminal", "theme=terminal"],
      ["onair", "theme=onair"],
    ] as const;
    for (const [locale, lang] of [["ja-JP", "JA"], ["en-US", "EN"]] as const) {
      for (const [width, height] of [[390, 844], [360, 800], [320, 568]] as const) {
        const ctx = await browser.newContext({
          viewport: { width, height },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          locale,
          reducedMotion: "reduce",
          serviceWorkers: "block",
        });
        const p = await ctx.newPage();
        p.on("pageerror", (e) => pageErrors.push(`r3-${width}-${lang}: ${e.message}`));
        p.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`r3-${width}-${lang}: ${m.text()}`); });
        for (const [themeName, query] of r3Themes) {
          const tag = `r3-${width}-${lang}-${themeName}`;
          await p.goto(`${BASE_URL}/?${query}`, { waitUntil: "domcontentloaded" });
          await p.waitForSelector("body[data-ready] #card .card-confirm-bar");
          await p.evaluate(() => document.fonts.ready);
          const check = await p.evaluate(() => {
            const sw = document.querySelector<HTMLElement>("#card .card-in-switcher")!;
            const cb = document.querySelector<HTMLElement>("#card .card-confirm-bar")!;
            const lbl = cb.querySelector<HTMLElement>(".cc-label")!;
            const btns = [...sw.querySelectorAll<HTMLElement>(".in-sw-btn")];
            const swR = sw.getBoundingClientRect();
            const cbR = cb.getBoundingClientRect();
            const btnRects = btns.map((b) => b.getBoundingClientRect());
            const btnOutside = btnRects.some((br) => br.left < swR.left - 0.5 || br.right > swR.right + 0.5);
            const btnOverlapCb = btnRects.some((br) =>
              Math.min(br.right, cbR.right) - Math.max(br.left, cbR.left) > 0.5 &&
              Math.min(br.bottom, cbR.bottom) - Math.max(br.top, cbR.top) > 0.5,
            );
            const minBtnW = Math.min(...btnRects.map((br) => br.width));
            const minBtnH = Math.min(...btnRects.map((br) => br.height));
            const ev = document.querySelector<HTMLElement>("#card .evidence-toggle");
            const evVis = !!ev && getComputedStyle(ev).display !== "none" && ev.getClientRects().length > 0;
            return {
              lblSW: lbl.scrollWidth,
              lblCW: lbl.clientWidth,
              swRight: swR.right,
              cbLeft: cbR.left,
              gap: cbR.left - swR.right,
              btnOutside,
              btnOverlapCb,
              minBtnW,
              minBtnH,
              evVis,
              evSW: ev ? ev.scrollWidth : 0,
              evCW: ev ? ev.clientWidth : 0,
              overflowX: document.documentElement.scrollWidth - window.innerWidth,
            };
          });
          assert(check.lblSW <= check.lblCW + 0.5, `${tag}: .cc-label truncated (${check.lblSW} > ${check.lblCW})`);
          assert(!check.btnOutside, `${tag}: .in-sw-btn overflowed .card-in-switcher`);
          assert(!check.btnOverlapCb && check.gap >= 4, `${tag}: switcher/confirm overlap or tight gap (gap=${check.gap.toFixed(1)}px)`);
          const minBtnDim = width >= 360 ? 32 : 28;
          assert(check.minBtnW >= minBtnDim - 0.5 && check.minBtnH >= minBtnDim - 0.5, `${tag}: .in-sw-btn too small (${check.minBtnW.toFixed(1)}x${check.minBtnH.toFixed(1)} < ${minBtnDim}px)`);
          if (width === 320) {
            if (themeName !== "standard") assert(check.evVis, `${tag}: expected visible .evidence-toggle at 320px`);
            if (check.evVis) assert(check.evSW <= check.evCW + 0.5, `${tag}: .evidence-toggle truncated at 320px (${check.evSW} > ${check.evCW})`);
          }
          assert(check.overflowX <= 0, `${tag}: horizontal overflow ${check.overflowX}px`);
        }
        await ctx.close();
      }
    }
    // Verify Sky desktop page-dots + snooze/recovery pill --hdr-mark-shift reset at mobile & desktop
    for (const [width, height, expectDots] of [[390, 844, false], [1440, 900, true]] as const) {
      const ctx = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 2,
        locale: "ja-JP",
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      const p = await ctx.newPage();
      await p.goto(`${BASE_URL}/?theme=sky`, { waitUntil: "domcontentloaded" });
      await p.waitForSelector("body[data-ready] #card .card-confirm-bar");
      const res = await p.evaluate(() => {
        const sw = document.querySelector<HTMLElement>("#card .card-in-switcher")!;
        const cb = document.querySelector<HTMLElement>("#card .card-confirm-bar")!;
        const dots = sw.querySelector<HTMLElement>(".page-dots");
        const btns = [...sw.querySelectorAll<HTMLElement>(".in-sw-btn")];
        const swR = sw.getBoundingClientRect();
        const cbR = cb.getBoundingClientRect();
        const shifts: Record<string, string> = {};
        for (const id of ["headerSnoozePill", "headerRecoveryPill"]) {
          const pill = document.getElementById(id)!;
          pill.hidden = false;
          shifts[id] = getComputedStyle(document.getElementById("showDesign")!).getPropertyValue("--hdr-mark-shift").trim();
          pill.hidden = true;
        }
        return {
          dotsVis: !!dots && getComputedStyle(dots).display !== "none",
          btnOutside: btns.some((b) => { const br = b.getBoundingClientRect(); return br.left < swR.left - 0.5 || br.right > swR.right + 0.5; }),
          overlap: btns.some((b) => { const br = b.getBoundingClientRect(); return Math.min(br.right, cbR.right) - Math.max(br.left, cbR.left) > 0.5; }),
          shifts,
        };
      });
      assert(res.dotsVis === expectDots, `r3 sky ${width}x${height}: dotsVis=${res.dotsVis} (expected ${expectDots})`);
      assert(!res.btnOutside && !res.overlap, `r3 sky ${width}x${height}: btnOutside=${res.btnOutside} overlap=${res.overlap}`);
      assert(res.shifts.headerSnoozePill === "0px", `r3 ${width}x${height}: snooze pill --hdr-mark-shift=${res.shifts.headerSnoozePill}`);
      assert(res.shifts.headerRecoveryPill === "0px", `r3 ${width}x${height}: recovery pill --hdr-mark-shift=${res.shifts.headerRecoveryPill}`);
      await ctx.close();
    }
    console.log("  ✓ Verified Item #744 R3: 15 themes × 390/360/320 × JA/EN confirm fit, .in-sw-btn min dims, 320px .evidence-toggle zero-truncation, Sky switcher containment, and pill --hdr-mark-shift reset");

    // Item #744 R4 regression: rendered contrast >= 4.5:1 for card 8/8 multi-select confirm CTA
    // in both 0-selected (aria-disabled="true") and 1-selected (enabled) states across all 15 themes × JA/EN + editions.
    const decodePngBuf = (buf: Buffer) => {
      let pos = 8, width = 0, height = 0, colorType = 6;
      const idat: Buffer[] = [];
      while (pos < buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString("ascii", pos + 4, pos + 8);
        const data = buf.subarray(pos + 8, pos + 8 + len);
        if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); colorType = data[9]!; }
        else if (type === "IDAT") idat.push(data);
        else if (type === "IEND") break;
        pos += 12 + len;
      }
      const bpp = colorType === 6 ? 4 : 3;
      const stride = width * bpp;
      const raw = inflateSync(Buffer.concat(idat));
      const recon = new Uint8Array(height * stride);
      const paeth = (a: number, b: number, c: number) => {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      };
      for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)]!;
        const ro = y * (stride + 1) + 1;
        const oo = y * stride;
        for (let x = 0; x < stride; x++) {
          const val = raw[ro + x]!;
          const a = x >= bpp ? recon[oo + x - bpp]! : 0;
          const b = y > 0 ? recon[oo - stride + x]! : 0;
          const c = y > 0 && x >= bpp ? recon[oo - stride + x - bpp]! : 0;
          let out = val;
          if (filter === 1) out = (val + a) & 0xff;
          else if (filter === 2) out = (val + b) & 0xff;
          else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
          else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;
          recon[oo + x] = out;
        }
      }
      return { width, height, bpp, data: recon };
    };
    const cssColorToRgba = (str: string): { r: number; g: number; b: number; a: number } => {
      const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/);
      if (m) {
        const rawA = m[4];
        const a = rawA === undefined ? 1 : rawA.endsWith("%") ? Number(rawA.slice(0, -1)) / 100 : Number(rawA);
        return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1 };
      }
      const s = str.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/);
      assert(s, `Cannot parse CSS color: ${str}`);
      const rawA = s![4];
      const a = rawA === undefined ? 1 : rawA.endsWith("%") ? Number(rawA.slice(0, -1)) / 100 : Number(rawA);
      return {
        r: Math.round(Number(s![1]) * 255),
        g: Math.round(Number(s![2]) * 255),
        b: Math.round(Number(s![3]) * 255),
        a: Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1,
      };
    };
    const rgbToHex = (rgb: readonly [number, number, number]): string =>
      "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
    const hexToRgb = (hex: string): [number, number, number] => {
      const h = hex.replace(/^#/, "");
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    };
    const rgbDist = (a: readonly [number, number, number], b: readonly [number, number, number]): number =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const compositeOver = (fg: { r: number; g: number; b: number; a: number }, bg: readonly [number, number, number]): [number, number, number] => {
      const a = Math.max(0, Math.min(1, fg.a));
      return [
        Math.round(fg.r * a + bg[0] * (1 - a)),
        Math.round(fg.g * a + bg[1] * (1 - a)),
        Math.round(fg.b * a + bg[2] * (1 - a)),
      ];
    };
    const measureConfirmContrast = async (p: Page) => {
      const info = await p.evaluate(() => {
        const btn = document.querySelector<HTMLElement>("#card .card-confirm-bar")!;
        const lbl = (btn.querySelector<HTMLElement>(".cc-label") ?? btn.querySelector<HTMLElement>(".confirm-label"))!;
        const bcs = getComputedStyle(btn);
        const lcs = getComputedStyle(lbl);
        const br = btn.getBoundingClientRect();
        const lr = lbl.getBoundingClientRect();
        let effectiveOpacity = 1;
        for (let cur: HTMLElement | null = lbl; cur; cur = cur.parentElement) {
          const op = Number.parseFloat(getComputedStyle(cur).opacity);
          if (Number.isFinite(op)) effectiveOpacity *= Math.max(0, Math.min(1, op));
        }
        const excludeRects = [...btn.querySelectorAll<HTMLElement>(".cc-dot, .cc-hint")]
          .filter((el) => getComputedStyle(el).display !== "none" && el.getClientRects().length > 0)
          .map((el) => {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          });
        return {
          disabled: btn.getAttribute("aria-disabled"),
          fg: lcs.color,
          effectiveOpacity,
          bgImage: bcs.backgroundImage,
          bgColor: bcs.backgroundColor,
          borderRadius: bcs.borderRadius,
          borderColor: bcs.borderColor,
          btnRect: { x: br.x, y: br.y, width: br.width, height: br.height },
          lblRect: { x: lr.x, y: lr.y, width: lr.width, height: lr.height },
          excludeRects,
        };
      });
      const shot = await p.screenshot({
        type: "png",
        clip: {
          x: Math.floor(info.btnRect.x),
          y: Math.floor(info.btnRect.y),
          width: Math.ceil(info.btnRect.width),
          height: Math.ceil(info.btnRect.height),
        },
      });
      const png = decodePngBuf(shot);
      const dpr = png.width / Math.ceil(info.btnRect.width);
      const ox = Math.floor(info.btnRect.x);
      const oy = Math.floor(info.btnRect.y);
      const lx0 = Math.max(1, Math.round((info.lblRect.x - ox) * dpr));
      const lx1 = Math.min(png.width - 2, Math.round((info.lblRect.x - ox + info.lblRect.width) * dpr));
      const insetX = Math.min(Math.round(info.btnRect.height / 2) + 2, Math.floor(info.btnRect.width / 4));
      const bx0 = Math.max(1, Math.round((info.btnRect.x - ox + insetX) * dpr));
      const bx1 = Math.min(png.width - 2, Math.round((info.btnRect.x - ox + info.btnRect.width - insetX) * dpr));
      const exBoxes = info.excludeRects.map((r) => ({
        x0: Math.round((r.x - ox - 2) * dpr),
        x1: Math.round((r.x - ox + r.width + 2) * dpr),
        y0: Math.round((r.y - oy - 2) * dpr),
        y1: Math.round((r.y - oy + r.height + 2) * dpr),
      }));
      const fgRgba = cssColorToRgba(info.fg);
      const fgAlpha = fgRgba.a * info.effectiveOpacity;
      const rawFgRgb: [number, number, number] = [fgRgba.r, fgRgba.g, fgRgba.b];

      const readPx = (x: number, y: number): [number, number, number] => {
        const o = (y * png.width + x) * png.bpp;
        return [png.data[o]!, png.data[o + 1]!, png.data[o + 2]!];
      };
      const maxDiff = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
        Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

      const sampleBand = (name: "top" | "mid" | "bot", frac: number) => {
        const yc = Math.round((info.lblRect.y - oy + info.lblRect.height * frac) * dpr);
        const yStart = Math.max(0, yc - 1);
        const yEnd = Math.min(png.height - 1, yc + 1);
        let samples: Array<[number, number, number]> = [];
        for (let y = yStart; y <= yEnd; y++) {
          for (let x = lx0; x <= lx1; x++) {
            const p0 = readPx(x, y);
            const pl = readPx(x - 1, y);
            const pr = readPx(x + 1, y);
            if (maxDiff(p0, pl) <= 12 && maxDiff(p0, pr) <= 12) samples.push(p0);
          }
        }
        if (samples.length < 16) {
          for (let y = yStart; y <= yEnd; y++) {
            for (let x = bx0; x <= bx1; x++) {
              if (x >= lx0 - 2 && x <= lx1 + 2) continue;
              if (exBoxes.some((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) continue;
              samples.push(readPx(x, y));
            }
          }
        }
        if (samples.length < 8) {
          for (let y = yStart; y <= yEnd; y++) {
            for (let x = lx0; x <= lx1; x++) samples.push(readPx(x, y));
          }
        }
        assert(samples.length > 0, `No background pixels sampled for ${name} band inside .cc-label`);
        const buckets = new Map<number, { count: number; sr: number; sg: number; sb: number }>();
        for (const [r, g, b] of samples) {
          const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          const cur = buckets.get(key);
          if (cur) { cur.count++; cur.sr += r; cur.sg += g; cur.sb += b; }
          else buckets.set(key, { count: 1, sr: r, sg: g, sb: b });
        }
        const ranked = [...buckets.values()]
          .map((b) => ({ count: b.count, rgb: [b.sr / b.count, b.sg / b.count, b.sb / b.count] as [number, number, number] }))
          .sort((a, b) => b.count - a.count);
        let modeRgb = ranked[0]!.rgb;
        if (rgbDist(modeRgb, rawFgRgb) <= 18) {
          const alt = ranked.find((b) => rgbDist(b.rgb, rawFgRgb) > 24 && b.count >= samples.length * 0.25);
          if (alt) modeRgb = alt.rgb;
        }
        const estFg = compositeOver({ r: fgRgba.r, g: fgRgba.g, b: fgRgba.b, a: fgAlpha }, modeRgb);
        const bgPixels = rgbDist(modeRgb, estFg) > 20
          ? samples.filter((px) => rgbDist(px, modeRgb) <= rgbDist(px, estFg))
          : samples;
        const pool = bgPixels.length > 0 ? bgPixels : samples;
        const rs = pool.map((p) => p[0]).sort((a, b) => a - b);
        const gs = pool.map((p) => p[1]).sort((a, b) => a - b);
        const bs = pool.map((p) => p[2]).sort((a, b) => a - b);
        const mid = Math.floor(pool.length / 2);
        const bgRgb: [number, number, number] = [rs[mid]!, gs[mid]!, bs[mid]!];
        const effFgRgb = compositeOver({ r: fgRgba.r, g: fgRgba.g, b: fgRgba.b, a: fgAlpha }, bgRgb);
        const bgHex = rgbToHex(bgRgb);
        const fgHex = rgbToHex(effFgRgb);
        return { name, bgRgb, bgHex, fgHex, ratio: contrastRatio(fgHex, bgHex) };
      };

      const top = sampleBand("top", 0.2);
      const mid = sampleBand("mid", 0.5);
      const bot = sampleBand("bot", 0.8);
      const worstBand = [top, mid, bot].reduce((a, b) => (b.ratio < a.ratio ? b : a));
      return {
        ...info,
        fgAlpha,
        bands: { top, mid, bot },
        worstBand,
        fgHex: worstBand.fgHex,
        bgHex: worstBand.bgHex,
        ratio: worstBand.ratio,
      };
    };

    const r4Targets: ReadonlyArray<readonly [string, string]> = [
      ...r3Themes,
      ["standard-smoke-light", "scheme=smoke&mode=light"],
      ["standard-cobalt-light", "scheme=cobalt&mode=light"],
      ["marine-reef", "theme=marine&variant=Reef"],
      ["marine-regatta", "theme=marine&variant=Regatta"],
      ["marine-deep", "theme=marine&variant=Deep"],
      ["porcelain-celadon", "theme=porcelain&variant=Celadon"],
      ["sky-sunrise", "theme=sky&variant=Sunrise"],
      ["halo-ultraviolet", "theme=halo&variant=Ultraviolet"],
      ["night-plum", "theme=night&variant=Plum"],
      ["terminal-amber", "theme=terminal&variant=Amber"],
    ];
    for (const [locale, lang] of [["ja-JP", "JA"], ["en-US", "EN"]] as const) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale,
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      const p = await ctx.newPage();
      p.on("pageerror", (e) => pageErrors.push(`r4-${lang}: ${e.message}`));
      p.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`r4-${lang}: ${m.text()}`); });
      const targets = lang === "JA" ? r4Targets : r3Themes;
      let checkedOpacitySensitivity = false;
      for (const [themeName, query] of targets) {
        const tag = `r4-${lang}-${themeName}`;
        await p.goto(`${BASE_URL}/?${query}`, { waitUntil: "domcontentloaded" });
        await p.waitForSelector("body[data-ready] #card .card-confirm-bar");
        await p.evaluate(async () => {
          await document.fonts.ready;
          const bg = getComputedStyle(document.body).backgroundImage + " " + getComputedStyle(document.getElementById("card")!).backgroundImage;
          const urls = [...bg.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!);
          await Promise.all(urls.map((u) => new Promise((res) => { const im = new Image(); im.onload = im.onerror = res; im.src = u; })));
        });
        await p.click("[data-testid=card-in-prev-btn]");
        await p.waitForFunction(() => document.getElementById("card")?.getAttribute("data-card-id") === "sandbox:multi-select-120");
        await sleep(50);
        const m0 = await measureConfirmContrast(p);
        assert(m0.disabled === "true", `${tag}: card 8/8 with 0 selected must have aria-disabled="true"`);
        assert(m0.ratio >= 4.5, `${tag} (0-sel): worst-band (${m0.worstBand.name}) contrast ${m0.ratio.toFixed(2)}:1 < 4.5:1 (fg=${m0.fgHex} on bg=${m0.bgHex}, opacity=${m0.fgAlpha})`);
        if (lang === "JA" && !checkedOpacitySensitivity) {
          checkedOpacitySensitivity = true;
          await p.evaluate(() => { document.querySelector<HTMLElement>("#card .card-confirm-bar .cc-label")!.style.opacity = "0.4"; });
          const fadedLbl = await measureConfirmContrast(p);
          assert(fadedLbl.ratio < 4.5, `${tag}: opacity-aware contrast check must fail when label fades to 0.4 (got ${fadedLbl.ratio.toFixed(2)}:1)`);
          await p.evaluate(() => {
            document.querySelector<HTMLElement>("#card .card-confirm-bar .cc-label")!.style.opacity = "";
            document.querySelector<HTMLElement>("#card .card-confirm-bar")!.style.opacity = "0.4";
          });
          const fadedBtn = await measureConfirmContrast(p);
          assert(fadedBtn.ratio < 4.5, `${tag}: opacity-aware contrast check must fail when button fades to 0.4 (got ${fadedBtn.ratio.toFixed(2)}:1)`);
          await p.evaluate(() => { document.querySelector<HTMLElement>("#card .card-confirm-bar")!.style.opacity = ""; });
        }
        if (themeName === "eight") assert(m0.borderRadius === "0px", `${tag}: 8-Bit disabled CTA must keep 0px radius (got ${m0.borderRadius})`);
        if (themeName === "terminal") assert(m0.borderColor === "rgb(64, 90, 76)", `${tag}: Terminal disabled CTA must keep --border-strong (got ${m0.borderColor})`);
        await p.click("#card .opts .opt");
        await p.waitForFunction(() => document.querySelector("#card .card-confirm-bar")?.getAttribute("aria-disabled") !== "true");
        await sleep(50);
        const m1 = await measureConfirmContrast(p);
        assert(m1.ratio >= 4.5, `${tag} (1-sel): worst-band (${m1.worstBand.name}) contrast ${m1.ratio.toFixed(2)}:1 < 4.5:1 (top=${m1.bands.top.ratio.toFixed(2)}, mid=${m1.bands.mid.ratio.toFixed(2)}, bot=${m1.bands.bot.ratio.toFixed(2)}, fg=${m1.fgHex} on bg=${m1.bgHex})`);
        if (themeName === "marine" && lang === "JA") {
          console.log(`    Marine enabled bands: top=${m1.bands.top.ratio.toFixed(2)}:1 (${m1.bands.top.bgHex}), mid=${m1.bands.mid.ratio.toFixed(2)}:1 (${m1.bands.mid.bgHex}), bot=${m1.bands.bot.ratio.toFixed(2)}:1 (${m1.bands.bot.bgHex}), worst=${m1.ratio.toFixed(2)}:1`);
        }
      }
      await ctx.close();
    }
    console.log("  ✓ Verified Item #744 R4/R5: all 15 themes × JA/EN + editions card 8/8 0-selected & 1-selected worst-band opacity-aware contrast >= 4.5:1");

    // Item #744 R5 regression: saved custom confirm-button colors (body[data-own-cta]) across all 5 affected themes
    // (night, marine, sky, porcelain, halo) with dark (#1a1a2e) and warm mid-tone (#cc8844) custom colors persisted via Settings + reload.
    const r5CustomThemes = ["night", "marine", "sky", "porcelain", "halo"] as const;
    const r5CustomColors = ["#1a1a2e", "#cc8844"] as const;
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale: "ja-JP",
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      const p = await ctx.newPage();
      p.on("pageerror", (e) => pageErrors.push(`r5-custom-cta: ${e.message}`));
      p.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`r5-custom-cta: ${m.text()}`); });
      for (const themeName of r5CustomThemes) {
        for (const customHex of r5CustomColors) {
          const tag = `r5-custom-${themeName}-${customHex}`;
          await p.goto(`${BASE_URL}/?theme=${themeName}`, { waitUntil: "domcontentloaded" });
          await p.waitForSelector("body[data-ready='1'] #card .card-confirm-bar");
          await p.click("#openSettings");
          await p.click('[data-studio="visual"]');
          await p.waitForSelector("#edit-visual:visible");
          await p.locator("[data-tint=cta]").evaluate((el, v) => {
            (el as HTMLInputElement).value = v;
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }, customHex);
          await p.click("#themeSave");
          await p.waitForSelector('#themeStatus[data-state="saved"]:visible');
          await p.click("#themeCancel");
          await p.waitForSelector("#themeEditor", { state: "hidden" });
          await p.click("#settingsClose");
          await p.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });
          await p.reload({ waitUntil: "domcontentloaded" });
          await p.waitForSelector("body[data-ready='1'][data-own-cta] #card .card-confirm-bar");
          await p.evaluate(async () => {
            await document.fonts.ready;
            const bg = getComputedStyle(document.body).backgroundImage + " " + getComputedStyle(document.getElementById("card")!).backgroundImage;
            const urls = [...bg.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!);
            await Promise.all(urls.map((u) => new Promise((res) => { const im = new Image(); im.onload = im.onerror = res; im.src = u; })));
          });
          const savedVar = await p.evaluate(() => document.body.style.getPropertyValue("--personal-cta").trim().toLowerCase());
          assert(savedVar === customHex, `${tag}: expected persisted --personal-cta=${customHex}, got ${savedVar}`);

          await p.click("[data-testid=card-in-prev-btn]");
          await p.waitForFunction(() => document.getElementById("card")?.getAttribute("data-card-id") === "sandbox:multi-select-120");
          await sleep(50);

          const m0 = await measureConfirmContrast(p);
          assert(m0.disabled === "true", `${tag}: card 8/8 0-selected must have aria-disabled="true"`);
          assert(m0.ratio >= 4.5, `${tag} (0-sel): worst-band (${m0.worstBand.name}) contrast ${m0.ratio.toFixed(2)}:1 < 4.5:1 (fg=${m0.fgHex} on bg=${m0.bgHex})`);

          await p.click("#card .opts .opt");
          await p.waitForFunction(() => document.querySelector("#card .card-confirm-bar")?.getAttribute("aria-disabled") !== "true");
          await sleep(50);

          const m1 = await measureConfirmContrast(p);
          assert(m1.bgImage === "none", `${tag} (1-sel): enabled CTA backgroundImage must be none (not overwritten by theme gradient, got ${m1.bgImage})`);
          const targetRgb = hexToRgb(customHex);
          for (const band of [m1.bands.top, m1.bands.mid, m1.bands.bot]) {
            const diff = Math.max(
              Math.abs(band.bgRgb[0] - targetRgb[0]),
              Math.abs(band.bgRgb[1] - targetRgb[1]),
              Math.abs(band.bgRgb[2] - targetRgb[2]),
            );
            assert(diff <= 8, `${tag} (1-sel ${band.name}): rendered bg ${band.bgHex} did not match saved custom CTA ${customHex} (maxChannelDiff=${diff})`);
          }
          assert(m1.ratio >= 4.5, `${tag} (1-sel): worst-band (${m1.worstBand.name}) contrast ${m1.ratio.toFixed(2)}:1 < 4.5:1 (fg=${m1.fgHex} on bg=${m1.bgHex})`);
        }
      }
      await ctx.close();
    }
    console.log("  ✓ Verified Item #744 R5: saved custom CTA (#1a1a2e & #cc8844) across night/marine/sky/porcelain/halo persisted via Settings + reload with exact custom bg and >= 4.5:1 contrast (0-sel & 1-sel)");

    // Item #744 R6 regression: Card 1 hold confirm button pixel-ink vertical optical centering
    // across marine, carbon, standard (dark/light), sky, eight, and terminal in both JA & EN.
    const r6Targets: ReadonlyArray<readonly [string, string]> = [
      ["marine", "theme=marine"],
      ["carbon", "theme=carbon"],
      ["standard-dark", "scheme=ink&mode=dark"],
      ["standard-light", "scheme=ink&mode=light"],
      ["sky", "theme=sky"],
      ["eight", "theme=eight"],
      ["terminal", "theme=terminal"],
    ];
    const measureConfirmInkCenters = async (p: Page, dpr = 2) => {
      const geom = await p.evaluate(() => {
        const btn = document.querySelector<HTMLElement>("#card .card-confirm-bar")!;
        const lock = btn.querySelector<SVGElement>(".cc-left .line-icon")!;
        const lbl = btn.querySelector<HTMLElement>(".cc-label")!;
        const hint = btn.querySelector<HTMLElement>(".cc-hint");
        const br = btn.getBoundingClientRect();
        const lr = lock.getBoundingClientRect();
        const tr = lbl.getBoundingClientRect();
        const hr = hint && getComputedStyle(hint).display !== "none" && hint.getClientRects().length > 0 ? hint.getBoundingClientRect() : null;
        return {
          btn: { x: br.left, y: br.top, w: br.width, h: br.height },
          lock: { x0: lr.left - br.left, x1: lr.right - br.left },
          label: { x0: tr.left - br.left, x1: tr.right - br.left },
          hint: hr ? { x0: hr.left - br.left, x1: hr.right - br.left } : null,
        };
      });
      const clip = {
        x: Math.floor(geom.btn.x),
        y: Math.floor(geom.btn.y),
        width: Math.ceil(geom.btn.x + geom.btn.w) - Math.floor(geom.btn.x),
        height: Math.ceil(geom.btn.y + geom.btn.h) - Math.floor(geom.btn.y),
      };
      const offsetX = geom.btn.x - clip.x;
      const offsetY = geom.btn.y - clip.y;
      const btnCenterY = offsetY + geom.btn.h / 2;
      const fg = decodePngBuf(await p.screenshot({ clip }));
      await p.evaluate(() => {
        const btn = document.querySelector<HTMLElement>("#card .card-confirm-bar")!;
        for (const sel of [".cc-left", ".cc-hint"]) {
          const el = btn.querySelector<HTMLElement>(sel);
          if (el) el.style.visibility = "hidden";
        }
      });
      const bg = decodePngBuf(await p.screenshot({ clip }));
      await p.evaluate(() => {
        const btn = document.querySelector<HTMLElement>("#card .card-confirm-bar")!;
        for (const sel of [".cc-left", ".cc-hint"]) {
          const el = btn.querySelector<HTMLElement>(sel);
          if (el) el.style.visibility = "";
        }
      });
      const spanInk = (x0Css: number, x1Css: number) => {
        const xStart = Math.max(0, Math.floor(x0Css * dpr));
        const xEnd = Math.min(fg.width - 1, Math.ceil(x1Css * dpr));
        let maxDiff = 0;
        for (let y = 0; y < fg.height; y++) {
          for (let x = xStart; x <= xEnd; x++) {
            const idx = (y * fg.width + x) * fg.bpp;
            const d = Math.max(
              Math.abs(fg.data[idx]! - bg.data[idx]!),
              Math.abs(fg.data[idx + 1]! - bg.data[idx + 1]!),
              Math.abs(fg.data[idx + 2]! - bg.data[idx + 2]!),
            );
            if (d > maxDiff) maxDiff = d;
          }
        }
        assert(maxDiff >= 18, `Expected visible ink pixels in [${x0Css.toFixed(1)}, ${x1Css.toFixed(1)}], got maxDiff=${maxDiff}`);
        const thresh = Math.max(20, maxDiff * 0.25);
        let topPx = fg.height;
        let botPx = -1;
        for (let y = 0; y < fg.height; y++) {
          for (let x = xStart; x <= xEnd; x++) {
            const idx = (y * fg.width + x) * fg.bpp;
            const d = Math.max(
              Math.abs(fg.data[idx]! - bg.data[idx]!),
              Math.abs(fg.data[idx + 1]! - bg.data[idx + 1]!),
              Math.abs(fg.data[idx + 2]! - bg.data[idx + 2]!),
            );
            if (d >= thresh) {
              if (y < topPx) topPx = y;
              if (y > botPx) botPx = y;
            }
          }
        }
        assert(botPx >= topPx, "No ink rows exceeded threshold");
        const topY = topPx / dpr;
        const bottomY = (botPx + 1) / dpr;
        return { topY, bottomY, height: bottomY - topY, centerY: (topY + bottomY) / 2 };
      };
      return {
        btnCenterY,
        lock: spanInk(offsetX + geom.lock.x0 - 1, offsetX + geom.lock.x1 + 1),
        label: spanInk(offsetX + geom.label.x0 - 1, offsetX + geom.label.x1 + 1),
        hint: geom.hint ? spanInk(offsetX + geom.hint.x0 - 1, offsetX + geom.hint.x1 + 1) : null,
      };
    };
    for (const [locale, lang] of [["ja-JP", "JA"], ["en-US", "EN"]] as const) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale,
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      const p = await ctx.newPage();
      p.on("pageerror", (e) => pageErrors.push(`r6-${lang}: ${e.message}`));
      p.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`r6-${lang}: ${m.text()}`); });
      for (const [themeName, query] of r6Targets) {
        const tag = `r6-${lang}-${themeName}`;
        await p.goto(`${BASE_URL}/?${query}`, { waitUntil: "domcontentloaded" });
        await p.waitForSelector("body[data-ready='1'] #card .card-confirm-bar");
        await p.evaluate(() => document.fonts.ready);
        await sleep(40);
        const m = await measureConfirmInkCenters(p, 2);
        const lblDelta = Math.abs(m.label.centerY - m.btnCenterY);
        const lockDelta = Math.abs(m.lock.centerY - m.btnCenterY);
        const pairDelta = Math.abs(m.label.centerY - m.lock.centerY);
        assert(m.label.height >= 8.5, `${tag}: label ink height ${m.label.height.toFixed(2)}px looks clipped`);
        assert(lblDelta <= 1.2, `${tag}: |labelInkCenterY - btnCenterY| = ${lblDelta.toFixed(2)}px > 1.2px`);
        assert(lockDelta <= 1.2, `${tag}: |lockInkCenterY - btnCenterY| = ${lockDelta.toFixed(2)}px > 1.2px`);
        assert(pairDelta <= 1.2, `${tag}: |labelInkCenterY - lockInkCenterY| = ${pairDelta.toFixed(2)}px > 1.2px`);
      }
      await ctx.close();
    }
    console.log("  ✓ Verified Item #744 R6: Card 1 confirm-button pixel-ink vertical centering (<= 1.2px) across marine/carbon/standard(dark+light)/sky/eight/terminal × JA/EN");

    assert(pageErrors.length === 0, `pageErrors: ${pageErrors.join(" | ")}`);
    assert(consoleErrors.length === 0, `consoleErrors: ${consoleErrors.join(" | ")}`);
    assert(netErrors.length === 0, `netErrors: ${netErrors.join(" | ")}`);

    // Verify all 8 baseline files + Round 12b media viewer shots exist and are non-empty
    const expectedFiles = [
      "00-all-5-schemes-overview.png",
      "01-mobile-ink-dark.png",
      "02-mobile-sage-dark.png",
      "03-mobile-cobalt-dark.png",
      "04-mobile-sand-dark.png",
      "05-mobile-plum-dark.png",
      "06-mobile-settings-sheet-open.png",
      "07-desktop-multi-theme.png",
    ];
    for (const f of expectedFiles) {
      const sz = statSync(join(SHOTS_DIR, f)).size;
      assert(sz > 10_000, `Screenshot ${f} too small (${sz} bytes)`);
    }
    for (const f of ["01-mobile-ink-dark.png", "03-mobile-cobalt-dark.png", "06-mobile-settings-sheet-open.png", "07-desktop-multi-theme.png"]) {
      copyFileSync(join(SHOTS_DIR, f), join(R12B_SHOTS_DIR, f));
    }
    for (const f of [
      "08-mobile-media-card-strip.png",
      "09-mobile-media-viewer-photo.png",
      "10-mobile-media-viewer-audio-video.png",
      "10b-mobile-media-viewer-video.png",
    ]) {
      const sz = statSync(join(R12B_SHOTS_DIR, f)).size;
      assert(sz > 10_000, `Round 12b screenshot ${f} too small (${sz} bytes)`);
    }
    copyFileSync(join(SHOTS_DIR, "01-mobile-ink-dark.png"), join(R12C_SHOTS_DIR, "01-mobile-ink-dark.png"));
    for (const f of [
      "01-mobile-ink-dark.png",
      "02-mobile-320-cobalt.png",
      "03-mobile-320-cobalt-toast.png",
      "04-mobile-unified-comment-drawer.png",
      "05-mobile-media-card-strip.png",
      "06-mobile-media-viewer-photo.png",
      "07-mobile-320-viewer-video.png",
      "08-mobile-320-viewer-audio.png",
      "09-desktop-1440-rotated-photo.png",
    ]) {
      const sz = statSync(join(R12C_SHOTS_DIR, f)).size;
      assert(sz > 10_000, `Round 12c screenshot ${f} too small (${sz} bytes)`);
    }
    console.log("\nALL E2E QA CHECKS PASSED (pageerror=0, console.error=0, netErrors=0, brokenImgs=0, red<=0.50%, Round 12c @2x PNGs verified)");
  } finally {
    await browser.close();
    server.stop(true);
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("E2E QA FAILED:", err);
  process.exit(1);
});
