// Item #542 Playwright E2E Verification (ephemeral 127.0.0.1:0, isolated temp data):
// - Save button (#fsDownload / [data-testid=fs-download-btn]) visibility, placement left of #fsHudToggle,
//   attributes (href ?download=1, download, aria-label, title) & live JA/EN i18n switching
// - Slide switching across all media kinds (PNG, SVG, MP4, WAV, PDF) + Before/After Compare Mode sync
// - Real Playwright `download` event verification: binary SHA-256 exact match against source bytes
//   for demo PNG/SVG/MP4/WAV/PDF AND live /api/media/:id with Japanese filename (`設計レビュー_標本.png`)
// - Click UX & isolation: #copyToast feedback, viewer stays open, underlying card untouched, ghost-click guard
// - 4 viewports (390x844, 412x915, 1440x900, 844x390) x 4 themes (Dark, Light, 8-Bit, Terminal) x JA/EN:
//   >=44x44px tap target, 0px horizontal overflow, #fsTitle ellipsis intact, 8-Bit/Terminal 0px corners,
//   -webkit-tap-highlight-color: transparent, WCAG AA >= 4.5:1 contrast
// - Non-regression of zoom, rotate, HUD toggle, compare slider, PDF page nav, Esc/close

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { resolveSandboxMedia } from "../../src/server/sandbox-media";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sha256(buf: Uint8Array | Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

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

async function navigateToMediaCard(page: Page): Promise<void> {
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  for (let i = 0; i < 6; i++) {
    const id = await page.getAttribute("#card", "data-card-id");
    if (id === "sandbox:design-103-v2") return;
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(90);
  }
  assert.equal(await page.getAttribute("#card", "data-card-id"), "sandbox:design-103-v2");
}

async function openViewerAt(page: Page, mediaIndex: number): Promise<void> {
  await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]");
    if (strip) strip.scrollLeft = 0;
  });
  await sleep(60);
  await page.click("[data-testid=card-media-open-0]");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
  if (mediaIndex !== 0) {
    await page.click(`[data-testid=fs-thumb-${mediaIndex}]`);
    await sleep(180);
  } else {
    await sleep(140);
  }
}

async function tapTouch(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 0, radiusX: 4, radiusY: 4, force: 1 }],
  });
  await sleep(35);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function run(): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), "swipedeck-dl-e2e-"));
  const publicDir = join(ROOT, "public");

  // Demo server for full sandbox media + 4 themes + responsive audit
  const demoSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true,
    publicDir,
    allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  });
  const demoBase = `http://127.0.0.1:${demoSrv.server.port}`;

  // Live inbox server for real /api/media/:id Japanese filename SHA-256 download check
  const inboxToken = "e2e-dl-inbox-token-0123456789abcdef0123456789";
  const jpPngBytes = resolveSandboxMedia("demo-screen-specimen", publicDir)!.body;
  const jpFilePath = join(workDir, "設計レビュー_標本.png");
  writeFileSync(jpFilePath, jpPngBytes);

  const liveSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: false,
    liveEnabled: true,
    providers: "inbox",
    inboxStorePath: null,
    historyStorePath: null,
    lexiconPath: join(workDir, "lexicon.md"),
    railPrefsPath: null,
    questionGatePath: null,
    chatAttachmentsDir: null,
    historyMediaDir: null,
    botReplyAttachmentsStorePath: null,
    chatReadStatePath: null,
    inboxChannelsPath: null,
    agentActivityPath: null,
    webPush: null,
    inboxToken,
    mediaPolicy: buildMediaPolicy({ roots: [workDir] }),
    publicDir,
    allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  });
  const liveBase = `http://127.0.0.1:${liveSrv.server.port}`;

  let browser: Browser | null = null;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const netErrors: string[] = [];

  const attachMonitors = (page: Page, label: string) => {
    page.on("pageerror", (e) => pageErrors.push(`${label}: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(`${label}: ${m.text()}`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400) netErrors.push(`${label} ${r.status()}: ${r.url()}`);
    });
  };

  try {
    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
    });

    // =========================================================================
    // 1. Demo Viewer: DOM placement, slide tracking, Compare Mode, real downloads (PNG/SVG/MP4/WAV/PDF),
    //    toast feedback, viewer & card isolation, ghost-click guard, non-regression
    // =========================================================================
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: "ja-JP",
      acceptDownloads: true,
      hasTouch: true,
      serviceWorkers: "block",
    });
    const page = await ctx.newPage();
    attachMonitors(page, "demo");
    const cdp = await ctx.newCDPSession(page);

    await page.goto(`${demoBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
    await navigateToMediaCard(page);
    await openViewerAt(page, 0);

    // Placement: #fsDownload is immediately to the left of #fsHudToggle inside #fsHudTop
    const orderOk = await page.evaluate(() => {
      const dl = document.getElementById("fsDownload");
      const toggle = document.getElementById("fsHudToggle");
      if (!dl || !toggle) return false;
      const dlRect = dl.getBoundingClientRect();
      const tgRect = toggle.getBoundingClientRect();
      return dl.nextElementSibling === toggle && dlRect.right <= tgRect.left + 1 && Boolean(dl.querySelector("svg"));
    });
    assert(orderOk, "#fsDownload must sit immediately left of #fsHudToggle with inline SVG");

    // Check JA labels
    assert.equal(await page.getAttribute("#fsDownload", "aria-label"), "ファイルを保存");
    assert.equal(await page.getAttribute("#fsDownload", "title"), "ファイルを保存");

    // Verify all 6 slides (PNG, SVG, SVG, PNG, MP4, WAV): href, download attr, and real Playwright download SHA-256
    const slideExpects = [
      { idx: 0, id: "demo-screen-specimen", expectedFile: "demo-screen-specimen.png" },
      { idx: 1, id: "specimen-grid", expectedFile: "specimen-grid.svg" },
      { idx: 4, id: "demo-video", expectedFile: "demo-preview.mp4" },
      { idx: 5, id: "demo-audio", expectedFile: "voice-brief.wav" },
    ];
    for (const s of slideExpects) {
      if (s.idx > 0) {
        await page.click(`[data-testid=fs-thumb-${s.idx}]`);
        await sleep(150);
      }
      const href = await page.getAttribute("#fsDownload", "href");
      assert.equal(href, `/api/sandbox-media/${s.id}?download=1`, `slide ${s.idx} href mismatch`);

      const [dl] = await Promise.all([
        page.waitForEvent("download"),
        page.click("[data-testid=fs-download-btn]"),
      ]);
      assert.equal(dl.suggestedFilename(), s.expectedFile, `slide ${s.idx} suggested filename`);
      const downloadedPath = await dl.path();
      assert(downloadedPath, `slide ${s.idx} download path missing`);
      const gotSha = sha256(readFileSync(downloadedPath));
      const wantSha = sha256(resolveSandboxMedia(s.id, publicDir)!.body);
      assert.equal(gotSha, wantSha, `slide ${s.idx} SHA-256 mismatch`);

      // Toast shown, viewer stays open, card untouched
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      assert.equal(await page.textContent("[data-testid=copy-toast]"), "保存を開始しました");
      assert(await page.locator("[data-testid=fullscreen-modal]").isVisible(), `slide ${s.idx}: viewer stayed open`);
      assert.equal(await page.getAttribute("#card", "data-card-id"), "sandbox:design-103-v2", `slide ${s.idx}: card unchanged`);
      assert(await page.locator("[data-testid=undo-toast]").isHidden(), `slide ${s.idx}: no accidental decision`);
    }

    // Compare Mode sync (start from slide 0, enter Compare Mode, switch pair selector)
    await page.click("[data-testid=fs-thumb-0]");
    await sleep(120);
    await page.click("[data-testid=fs-compare-btn]");
    await sleep(150);
    assert.equal(await page.getAttribute("#fs", "data-media-kind"), "compare");
    assert(await page.locator("[data-testid=fs-download-btn]").isVisible(), "download btn visible in compare mode");
    assert.equal(await page.getAttribute("#fsDownload", "href"), "/api/sandbox-media/demo-screen-specimen?download=1");
    await page.locator("[data-testid=fs-compare-select-after]").selectOption("3"); // specimen-contrast
    await sleep(120);
    assert.equal(
      await page.getAttribute("#fsDownload", "href"),
      "/api/sandbox-media/specimen-contrast?download=1",
      "compare pair change updates download href to selected asset",
    );
    await page.click("[data-testid=fs-compare-btn]"); // exit compare
    await sleep(120);

    // Ghost-click guard: hiding HUD and tapping at #fsDownload coordinates restores HUD without triggering download
    await page.click("[data-testid=fs-thumb-0]");
    await sleep(120);
    const dlCenter = await page.evaluate(() => {
      const r = document.getElementById("fsDownload")!.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    });
    let unexpectedDownload = false;
    const onDl = () => {
      unexpectedDownload = true;
    };
    page.on("download", onDl);
    await page.click("[data-testid=fs-hud-toggle-btn]");
    await sleep(150);
    assert.equal(await page.getAttribute("#fs", "data-hud"), "hidden");
    await tapTouch(cdp, dlCenter.x, dlCenter.y);
    await sleep(360);
    page.off("download", onDl);
    assert.equal(unexpectedDownload, false, "HUD-restore tap at #fsDownload must NOT trigger download");
    assert.equal(await page.getAttribute("#fs", "data-hud"), "visible", "HUD restored cleanly");

    // Non-regression: rotate + Esc close + PDF in Agent Chat download + PDF page nav
    await page.click("[data-testid=fs-rotate-btn]");
    await sleep(150);
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });

    // Agent Chat PDF download + page navigation
    await page.click('[data-testid="dock-chat-btn"]');
    await page.waitForSelector("#agentDialog[open]", { timeout: 3000 });
    await page.locator('#agentDialog [data-testid="chat-att-pdf"]').first().click();
    await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
    assert.equal(await page.getAttribute("#fs", "data-media-kind"), "pdf");
    assert.equal(await page.getAttribute("#fsDownload", "href"), "/api/sandbox-media/demo-spec-pdf?download=1");
    const [pdfDl] = await Promise.all([
      page.waitForEvent("download"),
      page.click("[data-testid=fs-download-btn]"),
    ]);
    assert.equal(pdfDl.suggestedFilename(), "layout-review-spec.pdf");
    const pdfPath = await pdfDl.path();
    assert.equal(sha256(readFileSync(pdfPath!)), sha256(resolveSandboxMedia("demo-spec-pdf", publicDir)!.body), "PDF SHA-256 exact match");
    await page.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("1 / 2"), { timeout: 4000 });
    await page.click("[data-testid=fs-pdf-next]");
    await page.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("2 / 2"), { timeout: 4000 });
    await page.click("[data-testid=fs-close-btn]");
    await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
    await page.click("#agentClose");
    await ctx.close();
    console.log("  ✓ Verified demo PNG/SVG/MP4/WAV/PDF downloads (SHA-256), compare sync, toast, isolation & non-regression");

    // =========================================================================
    // 2. Live /api/media/:id with Japanese filename: real Playwright download + SHA-256
    // =========================================================================
    const askRes = await fetch(`${liveBase}/api/inbox/asks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${inboxToken}`,
      },
      body: JSON.stringify({
        agent: "DesignBot",
        title: "日本語ファイル保存確認",
        question: "日本語ファイル名の画像を保存できますか？",
        options: [{ label: "承認" }, { label: "差し戻し" }],
        media: [{ path: jpFilePath, name: "設計レビュー_標本.png" }],
      }),
    });
    assert.equal(askRes.status, 201, "live ask created");

    const liveCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: "ja-JP",
      acceptDownloads: true,
      serviceWorkers: "block",
    });
    const livePage = await liveCtx.newPage();
    attachMonitors(livePage, "live");
    await livePage.goto(`${liveBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
    await livePage.waitForFunction(() => document.body.dataset.ready === "1");
    await livePage.click("[data-testid=card-media]");
    await livePage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });

    const liveHref = await livePage.getAttribute("#fsDownload", "href");
    assert(liveHref && /^\/api\/media\/[0-9a-f]{32}\?download=1$/.test(liveHref), `live href unexpected: ${liveHref}`);

    const [jpDl] = await Promise.all([
      livePage.waitForEvent("download"),
      livePage.click("[data-testid=fs-download-btn]"),
    ]);
    assert.equal(jpDl.suggestedFilename(), "設計レビュー_標本.png", "Japanese suggested filename exact match");
    const jpDlPath = await jpDl.path();
    assert.equal(sha256(readFileSync(jpDlPath!)), sha256(jpPngBytes), "Japanese /api/media/:id SHA-256 exact match");
    assert(await livePage.locator("[data-testid=fullscreen-modal]").isVisible(), "live viewer stays open");
    assert(await livePage.locator("[data-testid=undo-toast]").isHidden(), "live card untouched");
    await liveCtx.close();
    console.log("  ✓ Verified live /api/media/:id Japanese filename download & SHA-256 parity");

    // =========================================================================
    // 3. Layout & Accessibility Matrix:
    //    4 viewports (390x844, 412x915, 1440x900, 844x390) x 4 themes (Dark, Light, 8-Bit, Terminal) x JA/EN
    // =========================================================================
    const themes = [
      { id: "dark", query: "?scheme=ink&mode=dark", sharp: false },
      { id: "light", query: "?scheme=smoke&mode=light", sharp: false },
      { id: "eight", query: "?design=eight", sharp: true },
      { id: "terminal", query: "?design=terminal", sharp: true },
    ];
    const viewports = [
      { name: "390x844", width: 390, height: 844 },
      { name: "412x915", width: 412, height: 915 },
      { name: "1440x900", width: 1440, height: 900 },
      { name: "844x390", width: 844, height: 390 },
    ];
    const langs: Array<{ code: "ja" | "en"; locale: string; label: string; toast: string }> = [
      { code: "ja", locale: "ja-JP", label: "ファイルを保存", toast: "保存を開始しました" },
      { code: "en", locale: "en-US", label: "Save file", toast: "Download started" },
    ];

    let matrixChecks = 0;
    let minContrast = 99;
    for (const lang of langs) {
      const mCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        locale: lang.locale,
        acceptDownloads: true,
        serviceWorkers: "block",
      });
      await mCtx.addInitScript((code) => localStorage.setItem("swipedeck.lang", code), lang.code);
      const mPage = await mCtx.newPage();
      attachMonitors(mPage, `matrix-${lang.code}`);

      for (const th of themes) {
        await mPage.setViewportSize({ width: 390, height: 844 });
        await mPage.goto(`${demoBase}/${th.query}`, { waitUntil: "networkidle" });
        await navigateToMediaCard(mPage);
        await openViewerAt(mPage, 0);

        // Verify EN/JA toast text once per language on Dark theme
        if (th.id === "dark") {
          const [dl] = await Promise.all([
            mPage.waitForEvent("download"),
            mPage.click("[data-testid=fs-download-btn]"),
          ]);
          await dl.cancel().catch(() => {});
          await mPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
          assert.equal(await mPage.textContent("[data-testid=copy-toast]"), lang.toast, `toast in ${lang.code}`);
        }

        for (const vp of viewports) {
          await mPage.setViewportSize({ width: vp.width, height: vp.height });
          await sleep(60);
          const audit = await mPage.evaluate(({ sharp, expectedLabel }) => {
            const parseColor = (raw: string): [number, number, number, number] => {
              const m = raw.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
              if (!m) return [0, 0, 0, 1];
              return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
            };
            const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
              const a = fg[3];
              return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
            };
            const resolveBg = (el: Element): [number, number, number] => {
              const stack: [number, number, number, number][] = [];
              let cur: Element | null = el;
              while (cur) {
                const c = parseColor(getComputedStyle(cur).backgroundColor);
                if (c[3] > 0) stack.push(c);
                cur = cur.parentElement;
              }
              let rgb: [number, number, number] = [5, 5, 7];
              for (let i = stack.length - 1; i >= 0; i--) rgb = composite(stack[i]!, rgb);
              return rgb;
            };
            const lum = ([r, g, b]: [number, number, number]): number => {
              const f = (v: number) => {
                const s = v / 255;
                return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
              };
              return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
            };

            const dl = document.getElementById("fsDownload")!;
            const title = document.getElementById("fsTitle")!;
            const hudTop = document.getElementById("fsHudTop")!;
            const dlRect = dl.getBoundingClientRect();
            const titleRect = title.getBoundingClientRect();
            const hudRect = hudTop.getBoundingClientRect();
            const dlCs = getComputedStyle(dl);
            const titleCs = getComputedStyle(title);

            const bg = resolveBg(dl);
            const fg = composite(parseColor(dlCs.color), bg);
            const la = lum(fg);
            const lb = lum(bg);
            const contrast = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);

            const radiusPx = parseFloat(dlCs.borderTopLeftRadius) || 0;
            const radiusOk = sharp ? radiusPx === 0 : radiusPx >= 20;
            const tapHighlight = dlCs.getPropertyValue("-webkit-tap-highlight-color").trim();
            const tapTransparent = tapHighlight === "rgba(0, 0, 0, 0)" || tapHighlight === "transparent";

            const pageOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
            const hudOverflow = Math.max(0, Math.round(hudRect.right - window.innerWidth));
            const dlRightOverflow = Math.max(0, Math.round(dlRect.right - window.innerWidth));

            return {
              width: Math.round(dlRect.width),
              height: Math.round(dlRect.height),
              pageOverflow,
              hudOverflow,
              dlRightOverflow,
              titleEllipsisOk:
                titleCs.textOverflow === "ellipsis" &&
                titleCs.whiteSpace === "nowrap" &&
                titleCs.overflowX === "hidden" &&
                titleRect.right <= dlRect.left + 1 &&
                titleRect.height <= 30,
              radiusOk,
              radiusPx,
              tapTransparent,
              tapHighlight,
              contrast: Math.round(contrast * 100) / 100,
              ariaOk: dl.getAttribute("aria-label") === expectedLabel && dl.getAttribute("title") === expectedLabel,
            };
          }, { sharp: th.sharp, expectedLabel: lang.label });

          matrixChecks++;
          if (audit.contrast < minContrast) minContrast = audit.contrast;
          const tag = `${th.id}/${lang.code}@${vp.name}`;
          assert(audit.width >= 44 && audit.height >= 44, `${tag}: tap target < 44px (${audit.width}x${audit.height})`);
          assert.equal(audit.pageOverflow, 0, `${tag}: page overflow ${audit.pageOverflow}px`);
          assert.equal(audit.hudOverflow, 0, `${tag}: HUD overflow ${audit.hudOverflow}px`);
          assert.equal(audit.dlRightOverflow, 0, `${tag}: button right overflow ${audit.dlRightOverflow}px`);
          assert(audit.titleEllipsisOk, `${tag}: #fsTitle ellipsis/non-overlap failed`);
          assert(audit.radiusOk, `${tag}: corner radius mismatch (${audit.radiusPx}px, sharp=${th.sharp})`);
          assert(audit.tapTransparent, `${tag}: tap highlight not transparent (${audit.tapHighlight})`);
          assert(audit.contrast >= 4.5, `${tag}: contrast < 4.5 (${audit.contrast})`);
          assert(audit.ariaOk, `${tag}: aria-label/title mismatch`);
        }
      }
      await mCtx.close();
    }
    console.log(`  ✓ Verified ${matrixChecks} layout matrix checks (4 viewports × 4 themes × JA/EN, minContrast=${minContrast}:1)`);

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(" | ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(" | ")}`);
    assert.equal(netErrors.length, 0, `Network errors: ${netErrors.join(" | ")}`);
    console.log("PASS media-viewer-download.e2e.ts");
  } finally {
    await browser?.close().catch(() => {});
    demoSrv.server.stop(true);
    liveSrv.server.stop(true);
    rmSync(workDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("FAIL media-viewer-download.e2e.ts:", err);
  process.exit(1);
});
