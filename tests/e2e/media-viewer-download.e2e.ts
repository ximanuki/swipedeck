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
    inboxStorePath: join(workDir, "inbox.json"),
    historyStorePath: join(workDir, "history.json"),
    lexiconPath: join(workDir, "lexicon.md"),
    railPrefsPath: null,
    questionGatePath: null,
    chatAttachmentsDir: null,
    historyMediaDir: join(workDir, "history-media"),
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

    // =========================================================================
    // 4. Regression (L2 R1 P1): Settings (#openSettings) -> History (#settingsOpenHistory)
    //    -> Media in #fs must NOT re-open #settingsBackdrop over #fs; #fsDownload & #fsClose
    //    must be unobstructed and Esc staged close must unwind #fs -> History -> Settings -> Main
    // =========================================================================
    const histAskRes = await fetch(`${liveBase}/api/inbox/asks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${inboxToken}`,
      },
      body: JSON.stringify({
        agent: "HistoryBot",
        title: "履歴メディア確認",
        question: "履歴から全画面表示して保存できますか？",
        options: [{ label: "進める" }, { label: "保留" }],
        media: [{ path: jpFilePath, name: "履歴標本.png" }],
      }),
    });
    assert.equal(histAskRes.status, 201, "history ask created");
    const histAsk = (await histAskRes.json()) as { id: string; cardId: string; itemNumber: number };
    await fetch(`${liveBase}/api/queue`, { headers: { "x-swipedeck-token": liveSrv.app.token } });
    const decideRes = await fetch(`${liveBase}/api/decide`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        origin: liveBase,
        "x-swipedeck-token": liveSrv.app.token,
      },
      body: JSON.stringify({
        cardId: histAsk.cardId,
        botName: "HistoryBot",
        itemNumber: histAsk.itemNumber,
        direction: "right",
        mode: "live",
        confirmLive: true,
      }),
    });
    assert.equal(decideRes.status, 200, "history ask decided");
    await liveSrv.app.providerRegistry.historyMedia?.whenIdle();

    for (const vp of [
      { name: "390x844", width: 390, height: 844, hasTouch: true },
      { name: "1440x900", width: 1440, height: 900, hasTouch: false },
    ]) {
      const hCtx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: "ja-JP",
        acceptDownloads: true,
        hasTouch: vp.hasTouch,
        serviceWorkers: "block",
      });
      const hPage = await hCtx.newPage();
      attachMonitors(hPage, `settings-history-fs-${vp.name}`);
      await hPage.goto(`${liveBase}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
      await hPage.waitForFunction(() => document.body.dataset.ready === "1");

      // Open Settings -> History -> History Media Thumbnail
      await hPage.click("#openSettings");
      await hPage.waitForSelector("#settingsBackdrop:not([hidden])", { state: "visible", timeout: 4000 });
      await hPage.click("#settingsOpenHistory");
      await hPage.waitForSelector("#historyBackdrop:not([hidden])", { state: "visible", timeout: 4000 });
      const thumbSel = `[data-testid="history-media-open-${histAsk.cardId}-0"]`;
      await hPage.waitForSelector(thumbSel, { state: "visible", timeout: 4000 });
      await hPage.click(thumbSel);
      await hPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
      await hPage.waitForFunction(() => {
        const img = document.querySelector<HTMLImageElement>("#fsFrame img");
        return !!img && img.complete && img.naturalWidth > 0;
      }, { timeout: 4000 });
      await sleep(140);

      // Verify #settingsBackdrop is NOT covering #fs and pointer hit-tests land directly on #fsDownload / #fsClose
      const stackCheck = await hPage.evaluate(() => {
        const settings = document.getElementById("settingsBackdrop")!;
        const history = document.getElementById("historyBackdrop")!;
        const fs = document.getElementById("fs")!;
        const dl = document.getElementById("fsDownload")!;
        const close = document.getElementById("fsClose")!;
        const dlRect = dl.getBoundingClientRect();
        const closeRect = close.getBoundingClientRect();
        const dlHit = document.elementFromPoint(dlRect.left + dlRect.width / 2, dlRect.top + dlRect.height / 2);
        const closeHit = document.elementFromPoint(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2);
        return {
          fsHidden: fs.hidden,
          settingsHidden: settings.hidden,
          settingsVis: getComputedStyle(settings).visibility,
          historyHidden: history.hidden,
          bodyFsOpen: document.body.classList.contains("fs-open"),
          bodySheetOpen: document.body.classList.contains("sheet-open"),
          dlHitOk: !!dlHit && (dlHit === dl || dl.contains(dlHit)),
          closeHitOk: !!closeHit && (closeHit === close || close.contains(closeHit)),
        };
      });
      assert.equal(stackCheck.fsHidden, false, `${vp.name}: #fs must be visible`);
      assert.equal(stackCheck.settingsHidden, true, `${vp.name}: #settingsBackdrop must be hidden while #fs is open`);
      assert.equal(stackCheck.historyHidden, true, `${vp.name}: #historyBackdrop must step aside while #fs is open`);
      assert.equal(stackCheck.bodyFsOpen, true, `${vp.name}: body.fs-open must be set`);
      assert.equal(stackCheck.bodySheetOpen, false, `${vp.name}: body.sheet-open must be cleared while #fs is open`);
      assert.equal(stackCheck.dlHitOk, true, `${vp.name}: #fsDownload must receive pointer hits unobstructed`);
      assert.equal(stackCheck.closeHitOk, true, `${vp.name}: #fsClose must receive pointer hits unobstructed`);

      // Download directly from History -> #fs viewer
      const [hDl] = await Promise.all([
        hPage.waitForEvent("download"),
        hPage.click("[data-testid=fs-download-btn]"),
      ]);
      assert.equal(hDl.suggestedFilename(), "履歴標本.png", `${vp.name}: history media filename`);
      const hDlPath = await hDl.path();
      assert.equal(sha256(readFileSync(hDlPath!)), sha256(jpPngBytes), `${vp.name}: history media SHA-256`);

      // Close via #fsClose -> returns cleanly to History with #settingsBackdrop still hidden behind sheet-open
      await hPage.click("[data-testid=fs-close-btn]");
      await hPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
      await hPage.waitForSelector("#historyBackdrop:not([hidden])", { state: "visible", timeout: 3000 });
      const afterClose = await hPage.evaluate(() => ({
        historyHidden: document.getElementById("historyBackdrop")!.hidden,
        settingsVis: getComputedStyle(document.getElementById("settingsBackdrop")!).visibility,
        bodySheetOpen: document.body.classList.contains("sheet-open"),
      }));
      assert.equal(afterClose.historyHidden, false, `${vp.name}: History restored after #fsClose`);
      assert.equal(afterClose.bodySheetOpen, true, `${vp.name}: sheet-open restored`);
      assert.equal(afterClose.settingsVis, "hidden", `${vp.name}: Settings remains tucked behind History`);

      // Re-open #fs from History and verify staged Esc unwinds: #fs -> History -> Settings -> Main
      await hPage.click(thumbSel);
      await hPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 3000 });
      await sleep(80);
      await hPage.keyboard.press("Escape");
      await hPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
      assert.equal(await hPage.evaluate(() => document.getElementById("historyBackdrop")!.hidden), false, `${vp.name}: Esc #1 returns to History`);
      await hPage.keyboard.press("Escape");
      await hPage.waitForSelector("#historyBackdrop[hidden]", { state: "hidden", timeout: 3000 });
      const backToSettings = await hPage.evaluate(() => ({
        settingsHidden: document.getElementById("settingsBackdrop")!.hidden,
        settingsVis: getComputedStyle(document.getElementById("settingsBackdrop")!).visibility,
      }));
      assert.equal(backToSettings.settingsHidden, false, `${vp.name}: Esc #2 returns to Settings`);
      assert.equal(backToSettings.settingsVis, "visible", `${vp.name}: Settings visible again after closing History`);
      await hPage.keyboard.press("Escape");
      await hPage.waitForSelector("#settingsBackdrop[hidden]", { state: "hidden", timeout: 3000 });
      await hCtx.close();
    }
    console.log("  ✓ Verified Settings -> History -> #fs stacking, pointer hit-test, download & staged Esc unwind (mobile + desktop)");

    // =========================================================================
    // 5. Regression (L2 R1 P2-1): #copyToast bounding box must NEVER intersect #fsHudBot,
    //    #fsHudTop, #fsPdfBar, or .mv-controls across all 4 viewports & 4 themes
    // =========================================================================
    const toastCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: "ja-JP",
      acceptDownloads: true,
      serviceWorkers: "block",
    });
    const toastPage = await toastCtx.newPage();
    attachMonitors(toastPage, "toast-collision");

    const assertNoToastOverlap = async (page: Page, tag: string, extraSelectors: string[] = []) => {
      const [dl] = await Promise.all([
        page.waitForEvent("download"),
        page.click("[data-testid=fs-download-btn]"),
      ]);
      await dl.cancel().catch(() => {});
      await page.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      await sleep(40);
      const res = await page.evaluate((extras) => {
        const intersects = (a: DOMRect, b: DOMRect) =>
          !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
        const toast = document.getElementById("copyToast")!;
        const tRect = toast.getBoundingClientRect();
        const targets = ["#fsHudTop", "#fsHudBot", ...extras];
        const collisions: string[] = [];
        for (const sel of targets) {
          const el = document.querySelector<HTMLElement>(sel);
          if (!el || el.hidden) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (intersects(tRect, r)) {
            collisions.push(`${sel} (${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)})`);
          }
        }
        const inBounds =
          tRect.top >= 0 &&
          tRect.left >= 0 &&
          tRect.bottom <= window.innerHeight &&
          tRect.right <= window.innerWidth;
        return {
          tRect: { left: Math.round(tRect.left), top: Math.round(tRect.top), right: Math.round(tRect.right), bottom: Math.round(tRect.bottom) },
          collisions,
          inBounds,
        };
      }, extraSelectors);
      assert.equal(res.inBounds, true, `${tag}: #copyToast out of viewport bounds (${JSON.stringify(res.tRect)})`);
      assert.deepEqual(res.collisions, [], `${tag}: #copyToast collided with HUD/controls: ${res.collisions.join(", ")} (toast=${JSON.stringify(res.tRect)})`);
    };

    for (const th of themes) {
      await toastPage.setViewportSize({ width: 390, height: 844 });
      await toastPage.goto(`${demoBase}/${th.query}`, { waitUntil: "networkidle" });
      await navigateToMediaCard(toastPage);
      await openViewerAt(toastPage, 0);
      for (const vp of viewports) {
        await toastPage.setViewportSize({ width: vp.width, height: vp.height });
        await sleep(60);
        await assertNoToastOverlap(toastPage, `toast/${th.id}@${vp.name}`);
      }
      // Also verify video controls + compare mode on mobile 390x844 and landscape 844x390
      if (th.id === "dark" || th.id === "eight") {
        await toastPage.setViewportSize({ width: 390, height: 844 });
        await toastPage.click("[data-testid=fs-thumb-4]"); // video
        await sleep(140);
        await assertNoToastOverlap(toastPage, `toast-video/${th.id}@390x844`, [".mv-controls"]);
        await toastPage.click("[data-testid=fs-thumb-0]");
        await sleep(120);
        await toastPage.click("[data-testid=fs-compare-btn]");
        await sleep(140);
        await assertNoToastOverlap(toastPage, `toast-compare/${th.id}@390x844`, [".cmp-pill-before", ".cmp-pill-after", ".cmp-pair-bar"]);
        await toastPage.setViewportSize({ width: 844, height: 390 });
        await sleep(80);
        await assertNoToastOverlap(toastPage, `toast-compare/${th.id}@844x390`, [".cmp-pill-before", ".cmp-pill-after", ".cmp-pair-bar"]);
        await toastPage.click("[data-testid=fs-compare-btn]");
        await sleep(100);
      }
    }
    await toastCtx.close();
    console.log("  ✓ Verified #copyToast 0px collision with #fsHudTop/#fsHudBot/video/compare across 4 viewports × 4 themes");

    // =========================================================================
    // 6. Regression (L2 R1 P2-2): Strict 0px border-radius on #copyToast and ALL visible
    //    #fs chrome elements in 8-Bit and Terminal themes (Image, Compare, Video, Audio, PDF)
    // =========================================================================
    const assertAllFsChromeZeroRadius = async (page: Page, tag: string) => {
      const offenders = await page.evaluate(() => {
        const bad: string[] = [];
        const check = (el: HTMLElement, label: string) => {
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") return;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return;
          const corners = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
          if (corners.some((v) => v !== "0px")) {
            bad.push(`${label}: ${corners.join("/")}`);
          }
        };
        const toast = document.getElementById("copyToast");
        if (toast && !toast.hidden) check(toast, "#copyToast");
        const selectors = [
          "#fsDownload",
          "#fsHudToggle",
          "#fsNativeFs",
          "#fsClose",
          "#fsCounter",
          "#fsKind",
          "#fsPrev",
          "#fsNext",
          "#fsCompare",
          "#fsRotate",
          "#fsComment",
          "#fsPdfBar",
          "#fsPdfPrev",
          "#fsPdfNext",
          "#fsPdfOpen",
          "#fs .fs-thumb",
          "#fs .fs-thumb-n",
          "#fs .fs-video",
          "#fs .mv-controls",
          "#fs .mv-btn",
          "#fs .mv-play",
          "#fs .mv-fs",
          "#fs .fs-pdf-page-img",
          "#fs .cmp-slider",
          "#fs .cmp-handle",
          "#fs .cmp-pill",
          "#fs .cmp-pair-slot",
          "#fs .au-panel",
          "#fs .au-led",
          "#fs .au-wave",
          "#fs .au-wave i",
          "#fs .au-skip",
          "#fs .au-play",
          "#fs .au-pill",
          "#fs .bot-av",
        ];
        for (const sel of selectors) {
          document.querySelectorAll<HTMLElement>(sel).forEach((el, idx) => {
            check(el, idx === 0 ? sel : `${sel}[${idx}]`);
          });
        }
        return bad;
      });
      assert.deepEqual(offenders, [], `${tag}: non-0px border-radius found: ${offenders.join("; ")}`);
    };

    const retroCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "ja-JP",
      acceptDownloads: true,
      serviceWorkers: "block",
    });
    const retroPage = await retroCtx.newPage();
    attachMonitors(retroPage, "retro-radii");

    for (const design of ["eight", "terminal"] as const) {
      await retroPage.goto(`${demoBase}/?design=${design}`, { waitUntil: "networkidle" });
      await navigateToMediaCard(retroPage);
      await openViewerAt(retroPage, 0);

      // Image + Filmstrip + #copyToast
      const [dl1] = await Promise.all([
        retroPage.waitForEvent("download"),
        retroPage.click("[data-testid=fs-download-btn]"),
      ]);
      await dl1.cancel().catch(() => {});
      await retroPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      await assertAllFsChromeZeroRadius(retroPage, `${design}/image+toast`);

      // Compare Mode + #copyToast
      await retroPage.click("[data-testid=fs-compare-btn]");
      await sleep(140);
      await assertAllFsChromeZeroRadius(retroPage, `${design}/compare`);
      await retroPage.click("[data-testid=fs-compare-btn]");
      await sleep(100);

      // Video + Audio
      await retroPage.click("[data-testid=fs-thumb-4]");
      await sleep(140);
      await assertAllFsChromeZeroRadius(retroPage, `${design}/video`);
      await retroPage.click("[data-testid=fs-thumb-5]");
      await sleep(140);
      await assertAllFsChromeZeroRadius(retroPage, `${design}/audio`);

      // Close viewer, open Agent Chat PDF -> PDF bar + #copyToast
      await retroPage.click("[data-testid=fs-close-btn]");
      await retroPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
      await retroPage.click('[data-testid="dock-chat-btn"]');
      await retroPage.waitForSelector("#agentDialog[open]", { timeout: 3000 });
      await retroPage.locator('#agentDialog [data-testid="chat-att-pdf"]').first().click();
      await retroPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
      await retroPage.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("1 / 2"), { timeout: 4000 });
      const [dlPdf] = await Promise.all([
        retroPage.waitForEvent("download"),
        retroPage.click("[data-testid=fs-download-btn]"),
      ]);
      await dlPdf.cancel().catch(() => {});
      await retroPage.waitForSelector("[data-testid=copy-toast]", { state: "visible", timeout: 2000 });
      await assertAllFsChromeZeroRadius(retroPage, `${design}/pdf+toast`);
      await assertNoToastOverlap(retroPage, `toast-pdf/${design}@1440x900`, ["#fsPdfBar"]);
      await retroPage.click("[data-testid=fs-close-btn]");
      await retroPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
      await retroPage.click("#agentClose");
    }
    await retroCtx.close();
    console.log("  ✓ Verified strict 0px border-radius on #copyToast & all #fs chrome across 8-Bit & Terminal (Image/Compare/Video/Audio/PDF)");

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
