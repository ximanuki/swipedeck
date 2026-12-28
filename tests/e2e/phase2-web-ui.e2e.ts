// Phase 2 Web UI/UX E2E suite + 8 retina (@2x) visual captures into .jade/web-next-shots/.
// Covers: Before/After comparison slider (card + fullscreen + 3+ pair selector + gesture arbitration),
// Queue Zero active-work monitor (populated + empty), Bot filter chips + 30m local snooze + restore,
// Custom quick-reply chips (Comment drawer + Clarify sheet + XSS textContent guard),
// Settings QR 1-second connect panel + Claude Code hook guide, and Desktop 1280x800 layout.

import "../isolate-data-dir";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { bothLists } from "../fixtures/both-lists";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "web-next-shots");
const QZ_FIX_SHOTS = join(ROOT, ".jade", "qz-fix-shots");
const QR_PLAN_B_SHOTS = join(ROOT, ".jade", "qr-plan-b-shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** Renders a crisp monochrome architectural specimen PNG for Before/After comparison visuals. */
function makeSpecimenPng(variant: "before" | "after" | "alt", width = 640, height = 360): Buffer {
  const px = new Uint8Array(width * height * 4);
  const fillRect = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
    const x1 = Math.min(width, Math.max(0, Math.round(x0 + w)));
    const y1 = Math.min(height, Math.max(0, Math.round(y0 + h)));
    for (let y = Math.max(0, Math.round(y0)); y < y1; y++) {
      for (let x = Math.max(0, Math.round(x0)); x < x1; x++) {
        const i = (y * width + x) * 4;
        px[i] = r;
        px[i + 1] = g;
        px[i + 2] = b;
        px[i + 3] = 255;
      }
    }
  };

  if (variant === "before") {
    // Light wireframed legacy layout
    fillRect(0, 0, width, height, 232, 233, 236);
    fillRect(0, 0, width, 54, 210, 212, 216);
    fillRect(28, 18, 140, 18, 92, 96, 102);
    fillRect(28, 76, 584, 72, 246, 246, 248);
    fillRect(44, 94, 260, 16, 48, 50, 54);
    fillRect(44, 120, 420, 10, 128, 132, 138);
    fillRect(28, 164, 584, 72, 246, 246, 248);
    fillRect(44, 182, 210, 16, 48, 50, 54);
    fillRect(44, 208, 380, 10, 128, 132, 138);
    fillRect(28, 252, 584, 72, 246, 246, 248);
    fillRect(44, 270, 290, 16, 48, 50, 54);
    fillRect(44, 296, 320, 10, 128, 132, 138);
  } else if (variant === "after") {
    // Smoked Slate dark refined two-column layout
    fillRect(0, 0, width, height, 28, 29, 32);
    fillRect(0, 0, width, 54, 38, 40, 44);
    fillRect(28, 18, 180, 18, 238, 240, 244);
    fillRect(520, 14, 92, 26, 238, 240, 244);
    // Left hero card
    fillRect(28, 76, 344, 252, 44, 46, 51);
    fillRect(48, 98, 220, 22, 244, 244, 246);
    fillRect(48, 134, 290, 12, 168, 172, 178);
    fillRect(48, 156, 250, 12, 142, 146, 152);
    fillRect(48, 266, 164, 38, 242, 242, 244);
    // Right metric tiles
    fillRect(390, 76, 222, 118, 44, 46, 51);
    fillRect(410, 98, 120, 14, 168, 172, 178);
    fillRect(410, 126, 140, 38, 244, 244, 246);
    fillRect(390, 210, 222, 118, 44, 46, 51);
    fillRect(410, 232, 130, 14, 168, 172, 178);
    fillRect(410, 260, 156, 38, 200, 204, 210);
  } else {
    // Alt warm stone specimen
    fillRect(0, 0, width, height, 218, 212, 202);
    fillRect(28, 28, 584, 304, 236, 231, 222);
    fillRect(54, 58, 260, 28, 62, 54, 44);
    fillRect(54, 108, 532, 120, 202, 194, 182);
    fillRect(54, 252, 220, 44, 62, 54, 44);
  }
  return encodePng(width, height, px);
}

async function captureRetina(page: Page, filename: string, dir = SHOTS): Promise<void> {
  const outPath = join(dir, filename);
  await page.screenshot({ path: outPath, animations: "disabled" });
  const bytes = await Bun.file(outPath).arrayBuffer();
  const view = new DataView(bytes);
  const pngW = view.getUint32(16, false);
  const expectedW = (await page.evaluate(() => window.innerWidth)) * 2;
  expect(pngW === expectedW, `${filename} width=${pngW}, expected @2x=${expectedW}`);
}

async function setSkin(page: Page, scheme: "smoke", mode: "dark" | "light"): Promise<void> {
  await page.evaluate(
    ([s, m]) => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: s, mode: m });
    },
    [scheme, mode] as const,
  );
  await sleep(100);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(QZ_FIX_SHOTS, { recursive: true });
  mkdirSync(QR_PLAN_B_SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-phase2-"));
  const beforePath = join(tmp, "before-layout.png");
  const afterPath = join(tmp, "after-layout.png");
  const altPath = join(tmp, "alt-layout.png");
  writeFileSync(beforePath, makeSpecimenPng("before"));
  writeFileSync(afterPath, makeSpecimenPng("after"));
  writeFileSync(altPath, makeSpecimenPng("alt"));

  const syntheticLanInterfaces = () => ({
    utun4: [
      {
        address: "100.88.12.34",
        netmask: "255.192.0.0",
        family: "IPv4" as const,
        mac: "00:00:00:00:00:00",
        internal: false,
        cidr: "100.88.12.34/10",
      },
    ],
    en0: [
      {
        address: "192.168.10.24",
        netmask: "255.255.255.0",
        family: "IPv4" as const,
        mac: "00:00:00:00:00:00",
        internal: false,
        cidr: "192.168.10.24/24",
      },
    ],
  });

  const inboxToken = "phase2-inbox-test-token".padEnd(43, "x");
  const liveSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "inbox",
    inboxToken,
    inboxStorePath: null,
    historyStorePath: null,
    lexiconPath: join(tmp, "lexicon.md"),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    demoShareOptions: { loopbackOnly: true, getInterfaces: syntheticLanInterfaces, registerSignals: false },
  });
  const tsLiveSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "inbox",
    inboxToken,
    inboxStorePath: null,
    historyStorePath: null,
    lexiconPath: join(tmp, "lexicon-ts.md"),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    publicUrl: "https://swipedeck-demo.tail-example.ts.net:7443",
    demoShareOptions: { loopbackOnly: true, getInterfaces: syntheticLanInterfaces, registerSignals: false },
  });
  const demoSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true,
    allowedHosts: buildAllowedHosts(""),
  });

  // Mock Orca runner serving 0 pending cards and 6 realistic Markdown-heavy in-progress items
  // to verify Queue Zero safe vertical scrolling, zero top/bottom clipping, and plain-text detail clamping.
  const qzSixRunner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [
              { id: "b1", name: "BuildBot", paused: false },
              { id: "b2", name: "ReleaseBot", paused: false },
              { id: "b3", name: "ReviewBot", paused: false },
            ],
          },
        }),
      };
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "list") {
      const bot = args[args.indexOf("--bot") + 1] ?? "";
      if (args.includes("needs-you")) {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, result: { items: [], counts: { needs_you: 0, in_progress: 2 } } }),
        };
      }
      if (args.includes("in-progress")) {
        const byBot: Record<string, Array<{ number: number; title: string; description: string }>> = {
          BuildBot: [
            {
              number: 189,
              title: "Queue Zero スクロール安全化と詳細テキスト整形",
              description: [
                "## 背景",
                "**Queue Zero** で `activeWork` が 5 件以上あると上下がクリップする問題を修正。",
                "- `.queue-zero` に `overflow-y: auto` と `.qz-inner` を導入",
                "* `.qz-work-detail` を 2 行クランプ",
              ].join("\n"),
            },
            {
              number: 192,
              title: "CI ビルドキャッシュと E2E 並列シャーディング検証",
              description: "### 実施内容\n- `bun.lock` 基準のキャッシュキー検証\n+ **4 スイート** の E2E 実行時間を計測中",
            },
          ],
          ReleaseBot: [
            {
              number: 204,
              title: "v0.3.0 リリースノート下書きとチェックサム生成",
              description: "## リリース確認\n**SHA-256** チェックサムと `CHANGELOG.md` の差分を自動集計しています。\n- 破壊的変更なし",
            },
            {
              number: 207,
              title: "PWA マニフェストと Service Worker キャッシュ更新",
              description: "#### 対象ファイル\n* `public/sw.js` のハッシュ更新\n* __オフライン復旧__ フローの動作確認",
            },
          ],
          ReviewBot: [
            {
              number: 215,
              title: "アクセシビリティ監査・キーボード導線チェック",
              description: "## 監査項目\n- `aria-label` とフォーカスリングの整合性確認\n- **WCAG AA** コントラスト比の自動検証",
            },
            {
              number: 219,
              title: "SSE 再接続バックオフと状態同期の負荷テスト",
              description: "### 検証メモ\n`live-runtime.ts` の再接続タイマーと **summary** ポーリングの競合がないか確認中。",
            },
          ],
        };
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ ok: true, result: { items: byBot[bot] ?? [] } }),
        };
      }
    }
    return { code: 0, stderr: "", stdout: JSON.stringify({ ok: true, result: {} }) };
  };
  const qzSrv = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "orca",
    runner: bothLists(qzSixRunner),
    inboxStorePath: null,
    historyStorePath: null,
    allowedHosts: buildAllowedHosts(""),
  });

  const liveBase = `http://127.0.0.1:${liveSrv.server.port}`;
  const tsLiveBase = `http://127.0.0.1:${tsLiveSrv.server.port}`;
  const demoBase = `http://127.0.0.1:${demoSrv.server.port}`;
  const qzBase = `http://127.0.0.1:${qzSrv.server.port}`;

  const postAsk = async (ask: Record<string, unknown>): Promise<string> => {
    const res = await fetch(`${liveBase}/api/inbox/asks`, {
      method: "POST",
      headers: { authorization: `Bearer ${inboxToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        options: [
          { label: "新案を採用", effect: "2カラム構成に更新する", reversible: true, recommended: true },
          { label: "旧案を維持", effect: "現行レイアウトのままにする", reversible: true },
        ],
        ...ask,
      }),
    });
    const body = (await res.json()) as { cardId?: string; error?: string };
    expect(res.status === 201 && body.cardId, `postAsk failed: ${body.error ?? res.status}`);
    return body.cardId!;
  };

  let browser: Browser | null = null;
  try {
    const compareCardId = await postAsk({
      agent: "DesignBot",
      title: "トップ画面の Before / After レイアウト比較",
      decide: "新しい 2 カラム Smoked Slate 案に切り替えるか",
      stopped: "デザイン確定待ちでフロント実装が停止中",
      media: [
        { path: beforePath, name: "before-layout.png" },
        { path: afterPath, name: "after-layout.png" },
        { path: altPath, name: "alt-layout.png" },
      ],
    });
    const buildCardId = await postAsk({
      agent: "BuildBot",
      title: "CI キャッシュキー更新",
      decide: "Bun 依存キャッシュのキーをロックファイル基準に変えるか",
      stopped: "PR マージ前の最終確認待ち",
      options: [
        { label: "キャッシュキーを更新", effect: "bun.lock ハッシュで再ビルド時間を短縮する", reversible: true, recommended: true },
        { label: "現行キーを維持", effect: "既存のキャッシュ設定のまま進める", reversible: true },
      ],
    });
    const designCard2Id = await postAsk({
      agent: "DesignBot",
      title: "ダークモード境界線コントラスト調整",
      decide: "カード枠線を 1px hairline のまま明度だけ +6% 上げるか",
    });

    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--disable-gpu"],
    });

    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      screen: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const page = await mobileCtx.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.goto(liveBase, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await setSkin(page, "smoke", "dark");

    // -----------------------------------------------------------------------
    // 1. Feature 1: Before/After Image Comparison Slider + Gesture Arbitration
    // -----------------------------------------------------------------------
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === compareCardId, "card 1 is compare card");
    expect(await page.locator("[data-testid=media-view-toggle], .cm-strip-meta").count() === 0, "the card only shows thumbnails");
    expect(await page.getByTestId("card-media-strip").getAttribute("aria-label") !== null, "attachment count available to screen readers");
    await page.getByTestId("card-media-open-0").click();
    await page.locator("[data-testid=fs-compare-btn]").click();
    await page.waitForSelector("[data-testid=fs-compare-slider]");
    expect((await page.getAttribute("[data-testid=fs-compare-slider]", "data-pct")) === "50", "slider starts at 50%");
    expect(await page.locator("[data-testid=fs-compare-pair-bar]").isVisible(), "3+ images show pair selector");

    // Horizontal drag across slider MUST NOT swipe/commit the card
    const sliderBox = (await page.locator("[data-testid=fs-compare-slider]").boundingBox())!;
    expect(sliderBox && sliderBox.width > 120, "slider has non-trivial width");
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.5, sliderBox.y + sliderBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.36, sliderBox.y + sliderBox.height * 0.5, { steps: 10 });
    await page.mouse.up();
    await sleep(120);

    const draggedPct = Number(await page.getAttribute("[data-testid=fs-compare-slider]", "data-pct"));
    expect(draggedPct >= 28 && draggedPct <= 44, `slider moved mid-drag (got ${draggedPct}%)`);
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === compareCardId, "slider drag did NOT commit/swipe card");
    expect(await page.locator("#undoToast").isHidden(), "slider drag triggered zero undo toast / decision");

    // Capture 1 & 2: Compare slider Dark + Light (390x844 @2x)
    await captureRetina(page, "compare-slider-mobile-dark.png");
    await setSkin(page, "smoke", "light");
    await captureRetina(page, "compare-slider-mobile-light.png");
    await setSkin(page, "smoke", "dark");

    // Keyboard ArrowRight / ArrowLeft adjusts handle without committing card
    await page.locator("[data-testid=fs-compare-handle]").focus();
    const beforeKeyPct = Number(await page.getAttribute("[data-testid=fs-compare-slider]", "data-pct"));
    await page.keyboard.press("ArrowRight");
    await sleep(60);
    const afterRightPct = Number(await page.getAttribute("[data-testid=fs-compare-slider]", "data-pct"));
    expect(afterRightPct > beforeKeyPct, `ArrowRight moved handle (${beforeKeyPct} -> ${afterRightPct})`);
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === compareCardId, "ArrowRight on slider did NOT commit card");

    // 3+ image pair selector switches After image cleanly
    await page.locator("[data-testid=fs-compare-select-after]").selectOption("2");
    await sleep(80);
    expect((await page.textContent("[data-testid=fs-compare-pill-after]"))?.includes("alt-layout.png"), "3+ pair selector updated After image");

    // Fullscreen comparison slider
    expect(await page.locator("#fs").isVisible(), "comparison lives in the viewer");
    await page.waitForSelector("[data-testid=fs-compare-slider]");
    const fsBox = (await page.locator("[data-testid=fs-compare-slider]").boundingBox())!;
    await page.mouse.move(fsBox.x + fsBox.width * 0.5, fsBox.y + fsBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(fsBox.x + fsBox.width * 0.72, fsBox.y + fsBox.height * 0.5, { steps: 8 });
    await page.mouse.up();
    await sleep(80);
    const fsPct = Number(await page.getAttribute("[data-testid=fs-compare-slider]", "data-pct"));
    expect(fsPct >= 62 && fsPct <= 80, `fullscreen slider moved smoothly (${fsPct}%)`);
    expect(await page.locator("#fs").isVisible(), "fullscreen remained open during slider drag");
    await page.locator("[data-testid=fs-close-btn]").click();
    await page.waitForSelector("#fs", { state: "hidden" });

    // Closing the viewer returns directly to the strip.
    await page.waitForSelector("[data-testid=card-media-strip]");

    // -----------------------------------------------------------------------
    // 2. Feature 3: Unified Bot Filter Bar & 30-Minute Local Snooze
    // -----------------------------------------------------------------------
    const assertSingleVisibleBotBar = async (p: Page, where: string) => {
      const visibleNavCount = await p.evaluate(() => {
        const navs = [...document.querySelectorAll<HTMLElement>("#app > nav")];
        return navs.filter((el) => !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none").length;
      });
      expect(visibleNavCount === 1, `${where}: expected exactly 1 visible bot-filter bar, got ${visibleNavCount}`);
      expect((await p.locator("[data-testid=bot-filter-bar]").count()) === 0, `${where}: duplicate #botFilterBar must not exist`);
    };

    await assertSingleVisibleBotBar(page, "live multi-bot deck");
    expect(await page.locator("[data-testid=bot-led-bar]").isVisible(), "Unified bot filter bar shown when >=2 bots");
    expect((await page.textContent("[data-testid=bot-led-all] .name")) === "ALL", "ALL filter label matches the dashboard");
    expect((await page.textContent("[data-testid=bot-led-all] .cnt"))?.trim() === "3", "ALL chip shows count 3");
    expect(await page.locator("[data-testid=bot-led-DesignBot]").isVisible(), "DesignBot filter chip visible");
    expect(await page.locator("[data-testid=bot-led-BuildBot]").isVisible(), "BuildBot filter chip visible");

    await page.locator("[data-testid=bot-led-BuildBot]").click();
    await page.locator("#agentDialog[open] #agentQueue").click();
    await sleep(80);
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === buildCardId, "BuildBot filter isolates BuildBot card");
    expect((await page.textContent("#qCount")) === "1", "remaining count reflects filtered view");
    expect((await page.getAttribute("[data-testid=bot-led-BuildBot]", "aria-pressed")) === "true", "BuildBot chip active");
    expect((await page.getAttribute("[data-testid=bot-led-all]", "aria-pressed")) === "false", "ALL chip inactive while filtered");
    await page.locator("[data-testid=bot-led-all]").click();
    await sleep(80);
    expect((await page.textContent("#qCount")) === "3", "ALL filter restores full count");

    // Snooze card 1 locally for 30 minutes (sends NOTHING to server)
    await page.locator("[data-testid=card-snooze-btn]").click();
    await sleep(120);
    expect((await page.textContent("#qCount")) === "2", "snooze hides card locally (count 3 -> 2)");
    expect(await page.locator("[data-testid=header-snooze-pill]").isVisible(), "header snooze restore pill appears");
    expect((await page.textContent("[data-testid=header-snooze-pill]"))?.includes("1"), "header snooze pill shows 1 snoozed");
    const serverAsksAfterSnooze = (await fetch(`${liveBase}/api/inbox/asks?status=pending`, {
      headers: { authorization: `Bearer ${inboxToken}` },
    }).then((r) => r.json())) as { asks: Array<{ cardId: string }> };
    expect(serverAsksAfterSnooze.asks.length === 3, "snooze sent NOTHING to server (all 3 asks remain pending)");
    await assertSingleVisibleBotBar(page, "after snooze");
    const snoozedRailOrder = await page.$$eval("#ledbar .led:not(.led-all) .name", (els) => els.map((e) => e.textContent?.trim()));
    expect(JSON.stringify(snoozedRailOrder) === JSON.stringify(["DesignBot", "BuildBot"]), `stable bot order preserved after snooze (got ${JSON.stringify(snoozedRailOrder)})`);

    // Capture 3: Bot filter chips + snooze button & restore pill (390x844 @2x dark)
    await page.locator("#arenaMsg").evaluate((el) => {
      (el as HTMLElement).hidden = true;
    });
    await captureRetina(page, "filter-snooze-mobile-dark.png");

    // Restore snoozed card in 1 tap
    await page.locator("[data-testid=header-snooze-pill]").click();
    await sleep(100);
    expect((await page.textContent("#qCount")) === "3", "1-tap restore brings snoozed card back");
    expect(await page.locator("[data-testid=header-snooze-pill]").isHidden(), "header snooze pill hides once restored");

    // -----------------------------------------------------------------------
    // 3. Feature 4: Custom Quick-Reply Chips (Comment Drawer + Clarify Sheet)
    // -----------------------------------------------------------------------
    await page.locator("[data-testid=dock-comment-btn]").click();
    await page.waitForSelector("#drawerBackdrop:not([hidden])");

    // Add 2 clean custom chips + test XSS payload rendered strictly as text
    await page.locator("[data-testid=prompt-toggle]").click();
    for (const phrase of ["スクショも添えて", "本番前に最終確認", "<img src=x onerror=alert(1)>"]) {
      await page.locator("[data-testid=prompt-add]").click();
      await page.locator("[data-testid=prompt-text-input]").fill(phrase);
      await page.locator("[data-testid=prompt-save]").click();
      await page.waitForSelector("[data-testid=prompt-editor]", { state: "hidden" });
    }
    expect((await page.locator("#drawerChips img").count()) === 0, "XSS payload rendered strictly with textContent (0 <img>)");
    expect((await page.locator("[data-testid=custom-chip-2]").textContent()) === "<img src=x onerror", "hostile text stays plain text (first 18 characters as the label)");
    // Remove the XSS test chip via its × button
    await page.locator("[data-testid=prompt-item]").nth(2).locator("[data-testid^=prompt-remove-]").click();
    await page.waitForSelector("[data-testid=custom-chip-2]", { state: "detached" });
    await page.locator("[data-testid=prompt-toggle]").click();
    expect((await page.locator("[data-testid=custom-chip-2]").count()) === 0, "custom chip removed via × button");
    // Select first custom chip so drawer shows active custom chip state
    await page.locator("[data-testid=custom-chip-0]").click();
    await sleep(50);

    // Capture 5: Comment drawer with custom chips (390x844 @2x dark)
    await page.locator("#arenaMsg").evaluate((el) => {
      (el as HTMLElement).hidden = true;
    });
    await captureRetina(page, "custom-chips-drawer-dark.png");

    // Verify custom chips also persist and work inside Clarify sheet
    await page.locator("[data-testid=comment-close-btn]").click();
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    await page.locator("[data-testid=open-clarify-btn]").click();
    await page.waitForSelector("#clarifyBackdrop:not([hidden])");
    expect((await page.locator("[data-testid=clarify-custom-chip-0]").textContent()) === "スクショも添えて", "custom chips synced to Clarify sheet");
    await page.locator("[data-testid=clarify-custom-chip-0]").click();
    expect((await page.locator("[data-testid=clarify-note]").inputValue()).includes("スクショも添えて"), "tapping custom chip inserts into Clarify note");
    await page.locator("[data-testid=clarify-close-btn]").click();
    await page.waitForSelector("#clarifyBackdrop", { state: "hidden" });

    // -----------------------------------------------------------------------
    // 4. Feature 5: Settings QR 2-Tab Connect Panel, Tailscale Notice,
    //    Local-Only Warning, Isolated Guest Demo Share & Claude Hook Guide
    // -----------------------------------------------------------------------
    await page.locator("[data-testid=open-settings-btn]").click();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    await page.locator("[data-testid=settings-qr-guide-summary]").click();
    await page.waitForSelector("[data-testid=settings-qr-svg] svg.qr-svg");
    expect((await page.locator("[data-testid=settings-qr-svg] script, [data-testid=settings-qr-svg] foreignObject").count()) === 0, "QR SVG has zero script/foreignObject");
    expect((await page.textContent("[data-testid=settings-qr-url]")) === liveBase, "QR URL is sanitized origin only");
    expect((await page.textContent("[data-testid=settings-qr-note]"))?.includes("トークン"), "QR reassurance note visible");
    expect(await page.locator("[data-testid=qr-live-tailscale-notice]").isVisible(), "Tailscale-required notice is prominently visible on Tab 1");
    expect((await page.textContent("[data-testid=qr-live-tailscale-notice]"))?.includes("Tailscale"), "Tailscale notice explains tailnet restriction");
    expect(await page.locator("[data-testid=qr-live-local-warn]").isVisible(), "local_only warning callout visible for 127.0.0.1");
    expect((await page.textContent("[data-testid=qr-live-status-pill]"))?.includes("127.0.0.1"), "local_only status pill visible");

    // Scroll QR panel cleanly into view for Plan B Light local_only warning capture
    await page.evaluate(() => {
      const qr = document.getElementById("settingsQrGuide")!;
      qr.scrollIntoView({ block: "start", behavior: "instant" });
    });
    await sleep(100);
    await setSkin(page, "smoke", "light");
    const localWarnOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(localWarnOverflow <= 0, `zero horizontal overflow on Tab 1 local_only Light (${localWarnOverflow}px)`);
    await captureRetina(page, "qr-live-local-warn-light.png", QR_PLAN_B_SHOTS);
    await setSkin(page, "smoke", "dark");

    // Switch to Tab 2 (Guest demo) -> idle state capture -> Start -> active LAN QR capture -> Stop
    await page.locator("[data-testid=qr-tab-demo]").click();
    await page.waitForSelector("[data-testid=qr-panel-demo]:not([hidden])");
    await page.waitForSelector("[data-testid=qr-demo-start]:not([disabled])");
    expect((await page.textContent("[data-testid=qr-demo-status-pill]"))?.includes("Tailscale 不要"), "Tab 2 status pill indicates isolated & no Tailscale");
    expect((await page.textContent("[data-testid=qr-demo-start]"))?.includes("30 分だけ体験デモを開始"), "Tab 2 idle CTA label matches spec");
    await page.evaluate(() => {
      document.getElementById("settingsQrGuide")!.scrollIntoView({ block: "start", behavior: "instant" });
    });
    await sleep(100);
    await captureRetina(page, "qr-demo-idle-dark.png", QR_PLAN_B_SHOTS);

    // Start isolated 30-min guest demo share
    await page.locator("[data-testid=qr-demo-start]").click();
    await page.waitForSelector("[data-testid=qr-demo-active]:not([hidden])");
    await page.waitForSelector("[data-testid=qr-demo-svg] svg.qr-svg");
    const demoUrl = (await page.textContent("[data-testid=qr-demo-url]")) ?? "";
    expect(/^http:\/\/192\.168\.10\.24:\d+$/.test(demoUrl), `Tab 2 active LAN demo URL matches synthetic RFC1918 IP (got ${demoUrl})`);
    expect((await page.locator("[data-testid=qr-demo-svg] script, [data-testid=qr-demo-svg] foreignObject").count()) === 0, "Demo QR SVG has zero script/foreignObject");
    expect((await page.textContent("[data-testid=qr-demo-remaining]"))?.includes("あと"), "Tab 2 shows remaining auto-stop minutes");
    expect(await page.locator("[data-testid=qr-demo-stop]").isVisible(), "Tab 2 shows stop button");

    // Verify the spawned isolated demo listener is truly live and strictly isolated
    const demoPort = liveSrv.app.demoShare?.activePort;
    expect(typeof demoPort === "number" && demoPort > 0, "isolated demo listener bound to an active port");
    const isoHealth = (await fetch(`http://127.0.0.1:${demoPort}/api/health`).then((r) => r.json())) as {
      ok: boolean;
      demoMode: boolean;
      liveEnabled: boolean;
      providers: { orca: boolean; inbox: boolean };
    };
    expect(isoHealth.ok && isoHealth.demoMode && !isoHealth.liveEnabled && !isoHealth.providers.orca && !isoHealth.providers.inbox, "isolated demo listener reports demoMode=true, liveEnabled=false, zero providers");
    const isoCtrl = await fetch(`http://127.0.0.1:${demoPort}/api/demo-share/status`);
    expect(isoCtrl.status === 403, `demo listener refuses /api/demo-share/status with 403 (got ${isoCtrl.status})`);

    await page.evaluate(() => {
      document.getElementById("settingsQrGuide")!.scrollIntoView({ block: "start", behavior: "instant" });
    });
    await sleep(100);
    const demoActiveOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(demoActiveOverflow <= 0, `zero horizontal overflow on Tab 2 active Dark (${demoActiveOverflow}px)`);
    await captureRetina(page, "qr-demo-active-dark.png", QR_PLAN_B_SHOTS);

    // Stop guest demo cleanly and verify return to idle
    await page.locator("[data-testid=qr-demo-stop]").click();
    await page.waitForSelector("[data-testid=qr-demo-idle]:not([hidden])");
    expect(liveSrv.app.demoShare?.status().active === false, "guest demo listener stopped cleanly after clicking stop");

    // Return to Tab 1 for existing Settings QR + Hook guide captures
    await page.locator("[data-testid=qr-tab-live]").click();
    await page.waitForSelector("[data-testid=qr-panel-live]:not([hidden])");

    await page.locator("[data-testid=settings-mcp-guide-summary]").click();
    await sleep(80);
    const hookJson = await page.textContent("[data-testid=mcp-claude-hook-json]");
    expect(hookJson?.includes("hook claude") && !hookJson.includes(inboxToken), "Settings MCP guide shows token-free Claude hook snippet");
    const hookPreCheck = await page.evaluate(() => {
      const pre = document.querySelector<HTMLElement>("[data-testid=mcp-claude-hook-json]")?.parentElement;
      return {
        whiteSpace: pre ? getComputedStyle(pre).whiteSpace : "",
        overflowX: pre ? getComputedStyle(pre).overflowX : "",
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(hookPreCheck.whiteSpace === "pre" && hookPreCheck.overflowX === "auto", `Claude hook snippet keeps white-space:pre + overflow-x:auto (${JSON.stringify(hookPreCheck)})`);
    expect(hookPreCheck.pageOverflow <= 0, `zero horizontal page overflow with Settings MCP guide open (${hookPreCheck.pageOverflow}px)`);

    // Scroll Settings body so the full QR panel & Claude Hook guide are clearly framed together
    await page.evaluate(() => {
      const qr = document.getElementById("settingsQrGuide")!;
      qr.scrollIntoView({ block: "start", behavior: "instant" });
    });
    await sleep(120);

    // Capture 6 & 7: Settings QR & Hook guide Dark + Light (390x844 @2x)
    await captureRetina(page, "settings-qr-hook-dark.png");
    await setSkin(page, "smoke", "light");
    await captureRetina(page, "settings-qr-hook-light.png");
    await setSkin(page, "smoke", "dark");
    await page.locator("[data-testid=settings-close-btn]").click();
    await page.waitForSelector("#settingsBackdrop", { state: "hidden" });

    // Capture Plan B Tab 1 with Smart Tailscale URL auto-resolved from SWIPEDECK_PUBLIC_URL
    const tsPage = await mobileCtx.newPage();
    tsPage.on("pageerror", (e) => pageErrors.push(e.message));
    await tsPage.goto(tsLiveBase, { waitUntil: "load" });
    await tsPage.waitForFunction(() => document.body.dataset.ready === "1");
    await setSkin(tsPage, "smoke", "dark");
    await tsPage.locator("[data-testid=open-settings-btn]").click();
    await tsPage.waitForSelector("#settingsBackdrop:not([hidden])");
    await tsPage.locator("[data-testid=settings-qr-guide-summary]").click();
    await tsPage.waitForSelector("[data-testid=settings-qr-svg] svg.qr-svg");
    expect((await tsPage.textContent("[data-testid=settings-qr-url]")) === "https://swipedeck-demo.tail-example.ts.net:7443", "Tab 1 auto-resolves Tailscale URL from SWIPEDECK_PUBLIC_URL");
    expect((await tsPage.textContent("[data-testid=qr-live-status-pill]"))?.includes("Tailscale"), "Tab 1 shows Tailscale status pill");
    expect(await tsPage.locator("[data-testid=qr-live-tailscale-notice]").isVisible(), "Tab 1 shows clear Tailscale-required notice");
    expect(await tsPage.locator("[data-testid=qr-live-local-warn]").isHidden(), "Tab 1 hides local_only warning when Tailscale URL is resolved");
    await tsPage.evaluate(() => {
      document.getElementById("settingsQrGuide")!.scrollIntoView({ block: "start", behavior: "instant" });
    });
    await sleep(100);
    await captureRetina(tsPage, "qr-live-tailscale-dark.png", QR_PLAN_B_SHOTS);
    await tsPage.close();

    // -----------------------------------------------------------------------
    // 5. Feature 2 (Empty activeWork): Snooze all 3 live cards -> Queue Zero stays minimal
    // -----------------------------------------------------------------------
    for (const _ of [compareCardId, buildCardId, designCard2Id]) {
      await page.locator("[data-testid=card-snooze-btn]").click();
      await sleep(600); // within 0.55 s the same button of the next card is taken for a double press
    }
    await page.waitForSelector("#queueZero:not([hidden])");
    await sleep(150);
    expect(await page.locator("[data-testid=qz-active-work]").isHidden(), "Queue Zero renders NOTHING extra when activeWork is empty");
    expect(await page.locator("[data-testid=qz-snooze-pill]").isVisible(), "Queue Zero shows snooze restore pill");
    await page.locator("[data-testid=qz-snooze-pill]").click();
    await page.waitForSelector("#card:not([hidden])");

    // -----------------------------------------------------------------------
    // 6. Feature 2 (Populated activeWork): Demo server Queue Zero active-work monitor
    // -----------------------------------------------------------------------
    const demoPage = await mobileCtx.newPage();
    demoPage.on("pageerror", (e) => pageErrors.push(e.message));
    await demoPage.goto(demoBase, { waitUntil: "load" });
    await demoPage.waitForFunction(() => document.body.dataset.ready === "1");
    await setSkin(demoPage, "smoke", "dark");
    // Filter to BuildBot (0 pending cards in demo deck) -> Queue Zero renders immediately & fetches /api/summary?mode=demo
    await demoPage.locator("[data-testid=bot-led-BuildBot]").click();
    await demoPage.locator("#agentDialog[open] #agentQueue").click();
    await demoPage.waitForSelector("#queueZero:not([hidden])");
    await demoPage.waitForSelector("[data-testid=qz-active-work]:not([hidden])");
    await assertSingleVisibleBotBar(demoPage, "Queue Zero filtered view");
    const qzFilterState = await demoPage.evaluate(() => {
      const pressed = [...document.querySelectorAll<HTMLElement>("#ledbar .led[aria-pressed='true']")];
      const build = document.querySelector<HTMLElement>("[data-testid=bot-led-BuildBot]");
      return {
        qCount: document.getElementById("qCount")?.textContent?.trim() ?? "",
        pressedIds: pressed.map((el) => el.dataset.testid),
        buildCnt: build?.querySelector(".cnt")?.textContent?.trim() ?? null,
      };
    });
    expect(qzFilterState.qCount === "0", `Queue Zero header count is 0 (got ${qzFilterState.qCount})`);
    expect(
      JSON.stringify(qzFilterState.pressedIds) === JSON.stringify(["bot-led-BuildBot"]) && qzFilterState.buildCnt === "0",
      `Queue Zero active filter highlight matches 残 0 (${JSON.stringify(qzFilterState)})`,
    );
    const workItems = await demoPage.locator("[data-testid=qz-work-item]").count();
    const summary = await demoPage.evaluate(async () =>
      (await (await fetch("/api/summary?mode=demo")).json()).activeWork.map((w: {bot:string}) => w.bot));
    expect(summary.length === 2 && summary.includes("BuildBot") && summary.includes("ReleaseBot"),
      "The combined queue retains activity for both bots");
    expect(workItems === 1, `BuildBot filter shows only its active item (got ${workItems})`);
    const workText = (await demoPage.textContent("[data-testid=qz-active-work]")) ?? "";
    expect(workText.includes("BuildBot") && !workText.includes("ReleaseBot"), "An active filter excludes other bots' work");

    // Capture 4: Queue Zero with active-work monitor populated (390x844 @2x dark)
    await captureRetina(demoPage, "queue-zero-active-work-dark.png");
    await demoPage.close();
    await mobileCtx.close();

    // -----------------------------------------------------------------------
    // 7. Capture 8: Desktop 1280x800 overview (@2x dark)
    // -----------------------------------------------------------------------
    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      screen: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const dPage = await desktopCtx.newPage();
    dPage.on("pageerror", (e) => pageErrors.push(e.message));
    await dPage.goto(liveBase, { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await setSkin(dPage, "smoke", "dark");
    await dPage.getByTestId("card-media-open-0").click();
    await dPage.getByTestId("fs-compare-btn").click();
    await dPage.waitForSelector("[data-testid=fs-compare-slider]");
    const dSlider = (await dPage.locator("[data-testid=fs-compare-slider]").boundingBox())!;
    await dPage.mouse.move(dSlider.x + dSlider.width * 0.5, dSlider.y + dSlider.height * 0.5);
    await dPage.mouse.down();
    await dPage.mouse.move(dSlider.x + dSlider.width * 0.42, dSlider.y + dSlider.height * 0.5, { steps: 6 });
    await dPage.mouse.up();
    await sleep(100);
    await dPage.getByTestId("fs-compare-btn").click();
    expect(await dPage.getByTestId("fs-compare-slider").count() === 0, "single image view restored");
    await dPage.getByTestId("fs-close-btn").click();
    await assertSingleVisibleBotBar(dPage, "desktop 1280x800 overview");
    await captureRetina(dPage, "desktop-1280-overview-dark.png");
    await desktopCtx.close();

    // -----------------------------------------------------------------------
    // 8. Regression: Queue Zero with 6 Markdown-heavy active-work items
    //    Verifies safe scroll, zero top/bottom clipping, and clean 2-line detail
    //    on BOTH 1280x800 desktop (light) and 390x844 mobile (dark).
    // -----------------------------------------------------------------------
    const verifyQueueZeroSixItems = async (
      p: Page,
      label: string,
      opts: { theme: "light" | "dark"; topShot: string; scrolledShot?: string },
    ) => {
      await p.goto(qzBase, { waitUntil: "load" });
      await p.waitForFunction(() => document.body.dataset.ready === "1");
      await setSkin(p, "smoke", opts.theme);
      await p.waitForSelector("#queueZero:not([hidden])");
      await p.waitForFunction(() => document.querySelectorAll("[data-testid=qz-work-item]").length === 6);
      await sleep(120);

      const topMetrics = await p.evaluate(() => {
        const arena = document.getElementById("arena")!;
        const qz = document.getElementById("queueZero")!;
        const mark = qz.querySelector<HTMLElement>(".qz-mark")!;
        const title = qz.querySelector<HTMLElement>(".qz-title")!;
        const details = [...qz.querySelectorAll<HTMLElement>(".qz-work-detail")];
        const qzRect = qz.getBoundingClientRect();
        const markRect = mark.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const qzStyle = getComputedStyle(qz);
        const arenaStyle = getComputedStyle(arena);
        return {
          qzTop: qzRect.top,
          qzBottom: qzRect.bottom,
          markTop: markRect.top,
          titleTop: titleRect.top,
          scrollHeight: qz.scrollHeight,
          clientHeight: qz.clientHeight,
          scrollTop: qz.scrollTop,
          overflowY: qzStyle.overflowY,
          qzTouchAction: qzStyle.touchAction,
          arenaTouchAction: arenaStyle.touchAction,
          detailTexts: details.map((d) => d.textContent ?? ""),
          detailClamps: details.map((d) => ({
            clamp: getComputedStyle(d).webkitLineClamp,
            overflow: getComputedStyle(d).overflow,
          })),
        };
      });

      expect(topMetrics.detailTexts.length === 6, `${label}: expected 6 active-work details (got ${topMetrics.detailTexts.length})`);
      expect(topMetrics.scrollHeight > topMetrics.clientHeight, `${label}: Queue Zero overflows and is scrollable (${topMetrics.scrollHeight} > ${topMetrics.clientHeight})`);
      expect(topMetrics.overflowY === "auto" || topMetrics.overflowY === "scroll", `${label}: .queue-zero overflow-y=${topMetrics.overflowY}`);
      expect(topMetrics.qzTouchAction === "pan-y", `${label}: .queue-zero touch-action=${topMetrics.qzTouchAction}`);
      expect(topMetrics.arenaTouchAction === "pan-y", `${label}: .arena touch-action=${topMetrics.arenaTouchAction}`);
      expect(topMetrics.markTop >= topMetrics.qzTop, `${label}: zero top clipping on .qz-mark (markTop=${topMetrics.markTop} >= qzTop=${topMetrics.qzTop})`);
      expect(topMetrics.titleTop >= topMetrics.qzTop, `${label}: zero top clipping on .qz-title (titleTop=${topMetrics.titleTop} >= qzTop=${topMetrics.qzTop})`);
      for (const [idx, text] of topMetrics.detailTexts.entries()) {
        expect(!text.includes("##"), `${label}: detail[${idx}] has no raw '##': ${text}`);
        expect(!text.includes("**"), `${label}: detail[${idx}] has no raw '**': ${text}`);
        expect(!text.includes("__"), `${label}: detail[${idx}] has no raw '__': ${text}`);
        expect(!text.includes("`"), `${label}: detail[${idx}] has no raw backtick: ${text}`);
        expect(!text.includes("\n"), `${label}: detail[${idx}] is single-paragraph: ${text}`);
      }
      for (const [idx, style] of topMetrics.detailClamps.entries()) {
        expect(style.clamp === "2" && style.overflow === "hidden", `${label}: detail[${idx}] clamped to 2 lines (${JSON.stringify(style)})`);
      }

      await captureRetina(p, opts.topShot, QZ_FIX_SHOTS);

      // Scroll to bottom and verify .qz-actions (再取得 / 回答履歴) reaches visible viewport cleanly
      const bottomMetrics = await p.evaluate(() => {
        const qz = document.getElementById("queueZero")!;
        qz.scrollTop = qz.scrollHeight - qz.clientHeight;
        const qzRect = qz.getBoundingClientRect();
        const actions = qz.querySelector<HTMLElement>(".qz-actions")!;
        const actionsRect = actions.getBoundingClientRect();
        return {
          scrollTop: qz.scrollTop,
          qzTop: qzRect.top,
          qzBottom: qzRect.bottom,
          actionsTop: actionsRect.top,
          actionsBottom: actionsRect.bottom,
        };
      });
      await sleep(80);
      expect(bottomMetrics.scrollTop > 0, `${label}: scrolled down (scrollTop=${bottomMetrics.scrollTop})`);
      expect(
        bottomMetrics.actionsTop >= bottomMetrics.qzTop && bottomMetrics.actionsBottom <= bottomMetrics.qzBottom + 1,
        `${label}: .qz-actions cleanly in view at bottom (actions=[${bottomMetrics.actionsTop}, ${bottomMetrics.actionsBottom}], qz=[${bottomMetrics.qzTop}, ${bottomMetrics.qzBottom}])`,
      );
      expect(await p.locator("[data-testid=qz-refresh-btn]").isVisible(), `${label}: 再取得 button visible`);
      expect(await p.locator("[data-testid=qz-history-btn]").isVisible(), `${label}: 回答履歴 button visible`);

      if (opts.scrolledShot) {
        await captureRetina(p, opts.scrolledShot, QZ_FIX_SHOTS);
      }
    };

    // Desktop 1280x800 Light theme (matching owner's screenshot layout)
    const qzDesktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      screen: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const qzDesktopPage = await qzDesktopCtx.newPage();
    qzDesktopPage.on("pageerror", (e) => pageErrors.push(e.message));
    await verifyQueueZeroSixItems(qzDesktopPage, "qz-6items-desktop-1280-light", {
      theme: "light",
      topShot: "qz-6items-desktop-light.png",
    });
    await qzDesktopCtx.close();

    // Mobile 390x844 Dark theme (top + scrolled to bottom)
    const qzMobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      screen: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const qzMobilePage = await qzMobileCtx.newPage();
    qzMobilePage.on("pageerror", (e) => pageErrors.push(e.message));
    await verifyQueueZeroSixItems(qzMobilePage, "qz-6items-mobile-390-dark", {
      theme: "dark",
      topShot: "qz-6items-mobile-dark.png",
      scrolledShot: "qz-6items-mobile-dark-scrolled.png",
    });
    await qzMobileCtx.close();

    expect(pageErrors.length === 0, `zero page errors expected, got: ${pageErrors.join("; ")}`);
    console.log("✓ phase2-web-ui.e2e.ts passed (all Phase 2 features + 8 retina @2x captures + 3 Queue Zero 6-item captures + 4 QR Plan B captures verified)");
  } finally {
    await browser?.close();
    liveSrv.app.demoShare?.stop();
    tsLiveSrv.app.demoShare?.stop();
    liveSrv.server.stop(true);
    tsLiveSrv.server.stop(true);
    demoSrv.server.stop(true);
    qzSrv.server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
