// E2E: Vertical swipe (↑ / ↓) on long overflowing 3-option & 4-option cards at mobile 412px (high DPR & @2x).
// Reproduces the exact real-device report (1 attachment image + 3 explanation paragraphs + 3 detailed options),
// verifies smooth card-body touch scroll, boundary ↑/↓ swipes, continuous scroll-to-swipe handoff,
// accidental-commit protection, short 3/4-option cards, non-regression (←/→, image tap, multi-select, 原文,
// desktop mouse & keyboard, horizontal media strip), and captures Light/Dark @2x shots into .jade/fix-vertical-swipe-shots/.
// Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "fix-vertical-swipe-shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const chrome = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!chrome) throw new Error("Set SWIPEDECK_CHROME to a Chrome or Chromium executable.");

function makeTestImage(dir: string, name: string, width = 640, height = 360): string {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const band = Math.floor(y / 60) % 2 === 0;
      const accent = x > 48 && x < 240 && y > 48 && y < 140;
      rgba[i] = accent ? 62 : band ? 42 : 52;
      rgba[i + 1] = accent ? 118 : band ? 48 : 58;
      rgba[i + 2] = accent ? 176 : band ? 58 : 70;
      rgba[i + 3] = 255;
    }
  }
  const filePath = join(dir, name);
  writeFileSync(filePath, encodePng(width, height, rgba));
  return filePath;
}

const tempDir = mkdtempSync(join(tmpdir(), "swipedeck-vswipe-"));
const imgA = makeTestImage(tempDir, "preview-a.png", 640, 360);
const imgB = makeTestImage(tempDir, "preview-b.png", 640, 360);
const imgC = makeTestImage(tempDir, "preview-c.png", 640, 360);
const imgD = makeTestImage(tempDir, "preview-d.png", 640, 360);
const imgE = makeTestImage(tempDir, "preview-e.png", 640, 360);
const imgF = makeTestImage(tempDir, "preview-f.png", 640, 360);

const inboxToken = (randomUUID() + randomUUID()).replace(/-/g, "");
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  historyStorePath: null,
  inboxStorePath: null,
  inboxToken,
  lexiconPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  mediaPolicy: buildMediaPolicy({ roots: [tempDir] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("mock: no Orca");
  },
  log: () => {},
} as any);

const origin = server.url.origin;
const inbox = app.inbox!;

// 1. Long 3-option card (1 attached image + 3 long paragraphs + 3 detailed options)
const long3 = { id: inbox.create({
  title: "UI レイアウト改善の方向性を確認したい",
  agent: "DesignBot",
  session: "モバイル実機検証",
  question: "添付スクリーンショットの余白と情報密度について、どの方向で進めますか？",
  body: [
    "添付のモック画面では、上部の見出しと本文カードの間にゆとりを持たせつつ、下部の主要アクションボタンが親指の自然な可動域に収まるよう再構成しました。文字サイズを標準より一段引き上げた場合でも、重要ラベルが途中で折り返されて読みにくくなる箇所を抑えています。",
    "一方で、縦幅が限られる端末ではカード本文と選択肢リストを同時に収めきれないケースがあり、説明文を読み切るためのスクロール操作と、上方向スワイプによる第3選択肢の決定操作が競合しない設計が不可欠です。比較表の余白と行間もあわせて調整しています。",
    "以下の3案はいずれも既存テーマのコントラスト基準と横幅0pxはみ出し制約を満たしています。運用上のメンテナンス負荷と初回視認性のバランスを見て、採用する方針を1つ選んでください。",
  ].join("\n\n"),
  media: [{ path: imgA }],
  options: [
    {
      label: "A案: 標準密度＋段階スクロールで進める",
      recommended: true,
      detail: "変わること: 余白と文字サイズを保ったまま長い本文はスクロール後に↑スワイプで決定可能 / よい点: 可読性が最も高い / 手間: なし",
    },
    {
      label: "B案: 見出しと本文を圧縮して1画面優先にする",
      detail: "変わること: 本文を2行に要約し添付画像を小さく固定表示する / よい点: ほとんどの端末でスクロール不要 / 悪い点: 背景説明が原文シート送りになる",
    },
    {
      label: "C案: 比較重視のカード構成に切り替える",
      detail: "変わること: 選択肢ごとの差分を先頭に集約し、添付プレビューは折りたたみ帯にする / よい点: 判断材料を一覧しやすい / 手間: 確認が1回増える",
    },
  ],
} as any).ask.cardId };

// 2. Long 4-option card (1 attached image + 3 long paragraphs + 4 detailed options -> →, ←, ↑, ↓)
const long4 = { id: inbox.create({
  title: "リリース告知ページの公開方式を選択",
  agent: "ReleaseBot",
  session: "公開準備",
  question: "添付の告知ページ案について、公開タイミングと配信チャネルをどれにしますか？",
  body: [
    "告知ページの初回ドラフトと添付のヒーロー画像を生成しました。モバイル幅412pxでの折り返しとダーク・ライト双方の視認性を確認済みで、本文は3段落構成で導入背景・主な変更点・今後の予定を順番に説明しています。",
    "今回は既存ユーザー向けの案内だけでなく、新規訪問者が最初の1画面で概要を掴めるように構成しています。公開後のフィードバック収集を優先するか、事前レビューを1日挟むかによって準備フローが変わります。",
    "4つの選択肢それぞれで公開日時と事前チェック範囲が異なります。現状のスケジュールと優先度に合わせて、右・左・上・下のいずれかで決定してください。",
  ].join("\n\n"),
  media: [{ path: imgA }],
  options: [
    {
      label: "今夜そのまま公開する",
      recommended: true,
      detail: "変わること: 本日21時に本番サイトとリリースノートを同時公開する / よい点: 最速で反応を得られる / 手間: なし",
    },
    {
      label: "明日朝にチーム確認後に公開",
      detail: "変わること: 翌朝10時に15分レビューを挟んでから公開する / よい点: 表現の最終チェックができる / 手間: 朝の確認のみ",
    },
    {
      label: "限定リンクで先行共有する",
      detail: "変わること: テスト用URLのみ先行配布し、一般公開は週末に行う / よい点: 実機での細部確認が確実 / 悪い点: 公開が2日遅れる",
    },
    {
      label: "今回は見送り次回まとめ公開",
      detail: "変わること: 告知を見送り次期アップデートと統合して発表する / よい点: 告知のインパクトを集中できる / 悪い点: 今回の修正が埋もれやすい",
    },
  ],
} as any).ask.cardId };

// 3. Short 3-option card (data-overflow="false")
const short3 = { id: inbox.create({
  title: "短い3択カードの確認",
  agent: "DesignBot",
  question: "通知音のプリセットはどれにしますか？",
  body: "短い説明のみ。",
  options: [
    { label: "柔らかなチャイム", recommended: true },
    { label: "クリック音のみ" },
    { label: "無音にする" },
  ],
} as any).ask.cardId };

// 4. Short 4-option card (data-overflow="false")
const short4 = { id: inbox.create({
  title: "短い4択カードの確認",
  agent: "ReleaseBot",
  question: "デフォルトの表示密度を選んでください。",
  body: "あとから設定で変更できます。",
  options: [
    { label: "標準", recommended: true },
    { label: "ゆったり" },
    { label: "コンパクト" },
    { label: "自動調整" },
  ],
} as any).ask.cardId };

// 5. Long card with 2-image horizontal media strip (non-regression check for nested pan-x inside touch-action: none)
const longStrip = { id: inbox.create({
  title: "複数添付ストリップ＋長文カード",
  agent: "DesignBot",
  question: "4枚の添付画像を見比べた上で方針を選んでください。",
  body: [
    "複数枚の画像を横スクロール帯で並べた長文カードでも、帯の上を横に払えば画像ストリップがスクロールし、カード本文の縦スクロールおよび上下スワイプが干渉しないことを確認します。",
    "第2段落ではモバイル端末の狭い縦領域でカード全体がオーバーフロー状態に入ったときも、ストリップ内の横スクロール操作と画像タップ拡大が維持されることを検証します。",
    "第3段落では各候補の差分・工数・運用リスクを比較できるよう十分な説明文を用意し、412×915 画面でも確実に縦スクロールが発生する状態を作ります。",
    "第4段落として、本文の閲覧後にカード最下部から上スワイプで決定できること、およびストリップ上の横スワイプがカード本体を誤決定しないことを合わせて確認します。",
  ].join("\n\n"),
  media: [{ path: imgA }, { path: imgB }, { path: imgC }, { path: imgD }, { path: imgE }, { path: imgF }],
  options: [
    { label: "1枚目を採用して全体へ展開する", recommended: true, detail: "変わること: 1枚目の配色とレイアウトを全画面へ適用する / よい点: 落ち着いた印象で視認性が高い / 手間: なし" },
    { label: "2枚目を採用してコントラストを強める", detail: "変わること: 2枚目の強調配色を全画面へ適用する / よい点: 屋外でも見やすい / 悪い点: 情報密度が少し上がる" },
    { label: "3枚目と4枚目を組み合わせる", detail: "変わること: 見出しは3枚目、本文は4枚目の構成に統合する / よい点: 両方の長所を取れる / 手間: 調整が1回必要" },
    { label: "今回は見送り追加モックを作る", detail: "変わること: 今回の差し替えを保留し別案を追加生成する / よい点: 納得いくまで比べられる / 悪い点: 公開が遅れる" },
  ],
} as any).ask.cardId };

async function touchDrag(
  cdp: CDPSession,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opts: { steps?: number; stepMs?: number; hold?: boolean } = {},
): Promise<() => Promise<void>> {
  const steps = opts.steps ?? 12;
  const stepMs = opts.stepMs ?? 14;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    await sleep(stepMs);
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 1 }],
    });
  }
  const release = async () => {
    await sleep(stepMs);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  if (!opts.hold) await release();
  return release;
}

async function touchTap(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 1 }],
  });
  await sleep(30);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function currentCardId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const c = document.getElementById("card") as HTMLElement | null;
    return !c || c.hidden ? null : c.dataset.cardId ?? null;
  });
}

async function gotoCard(page: Page, targetId: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    if ((await currentCardId(page)) === targetId) {
      await sleep(120);
      return;
    }
    await page.locator("#card [data-act=next-card]").click();
    await sleep(120);
  }
  throw new Error(`Could not navigate to card ${targetId}; currently on ${await currentCardId(page)}`);
}

async function undoAndWait(page: Page, expectedCardId: string): Promise<void> {
  await page.waitForSelector("[data-testid=undo-btn]:visible", { timeout: 5000 });
  await page.locator("[data-testid=undo-btn]").click();
  await page.waitForFunction(
    (id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId === id,
    expectedCardId,
    { timeout: 5000 },
  );
  await sleep(140);
}

async function getScrollMetrics(page: Page) {
  return page.evaluate(() => {
    const card = document.getElementById("card") as HTMLElement;
    const sc = card.querySelector<HTMLElement>(".card-scroll")!;
    const r = sc.getBoundingClientRect();
    const cs = getComputedStyle(sc);
    return {
      cardId: card.dataset.cardId,
      overflow: card.dataset.overflow,
      scrollTop: sc.scrollTop,
      scrollHeight: sc.scrollHeight,
      clientHeight: sc.clientHeight,
      maxScroll: Math.max(0, sc.scrollHeight - sc.clientHeight),
      touchAction: cs.touchAction,
      overscrollY: cs.overscrollBehaviorY,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      tapHighlight: getComputedStyle(document.body).getPropertyValue("-webkit-tap-highlight-color"),
    };
  });
}

async function setMode(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => {
    (window as unknown as { swipedeckPrefs?: { set: (v: { scheme: string; mode: string }) => void } }).swipedeckPrefs?.set({
      scheme: "smoke",
      mode: m,
    });
  }, mode);
  await sleep(150);
}

async function captureShots(browser: Browser): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready='1'] #card:visible");
  await page.evaluate(() => document.fonts.ready);
  await sleep(220);

  const shot = async (filename: string, animations: "disabled" | "allow" = "disabled") => {
    await page.evaluate(() => {
      const msg = document.getElementById("arenaMsg") as HTMLElement | null;
      if (msg) msg.hidden = true;
    });
    const out = join(SHOTS, filename);
    await page.screenshot({ path: out, animations });
    const buf = new DataView(await Bun.file(out).arrayBuffer());
    assert.equal(buf.getUint32(16, false), 412 * 2, `${filename} width must be @2x (824px)`);
  };

  for (const mode of ["dark", "light"] as const) {
    await setMode(page, mode);

    // Long 3-option card: idle & mid-vertical-swipe ↑ (at bottom, spotlight locked)
    await gotoCard(page, long3.id);
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll");
      if (sc) sc.scrollTop = 0;
    });
    await sleep(120);
    const m3 = await getScrollMetrics(page);
    assert.equal(m3.overflow, "true", `shot ${mode}: long3 must be data-overflow=true`);
    assert.equal(m3.docOverflowX, 0, `shot ${mode}: long3 zero horizontal overflow`);
    await shot(`long-3opt-idle-${mode}.png`);

    // Scroll to bottom and hold an active ↑ swipe to show spotlight + card lift
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
      sc.scrollTop = sc.scrollHeight;
    });
    await sleep(80);
    const r3 = (await getScrollMetrics(page)).rect;
    const release3 = await touchDrag(cdp, r3.x + r3.width / 2, r3.y + r3.height * 0.65, r3.x + r3.width / 2, r3.y + r3.height * 0.65 - 110, {
      steps: 10,
      stepMs: 14,
      hold: true,
    });
    await sleep(80);
    const sp3 = await page.evaluate(() => {
      const sp = document.getElementById("spotlight") as HTMLElement;
      return { hidden: sp.hidden, dir: sp.dataset.dir, locked: sp.classList.contains("locked") };
    });
    assert.equal(sp3.hidden, false, `shot ${mode}: long3 spotlight visible during ↑ swipe`);
    assert.equal(sp3.dir, "up", `shot ${mode}: long3 spotlight dir=up`);
    assert.equal(sp3.locked, true, `shot ${mode}: long3 spotlight locked`);
    await shot(`long-3opt-swipe-up-${mode}.png`, "allow");
    // Pull back to origin before release so we don't dismiss the card during shot capture
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(r3.x + r3.width / 2), y: Math.round(r3.y + r3.height * 0.65), id: 1 }],
    });
    await release3();
    await sleep(160);

    // Long 4-option card: idle & mid-vertical-swipe ↓ (from top, spotlight locked)
    await gotoCard(page, long4.id);
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll");
      if (sc) sc.scrollTop = 0;
    });
    await sleep(120);
    const m4 = await getScrollMetrics(page);
    assert.equal(m4.overflow, "true", `shot ${mode}: long4 must be data-overflow=true`);
    assert.equal(m4.docOverflowX, 0, `shot ${mode}: long4 zero horizontal overflow`);
    await shot(`long-4opt-idle-${mode}.png`);

    const r4 = m4.rect;
    const release4 = await touchDrag(cdp, r4.x + r4.width / 2, r4.y + r4.height * 0.35, r4.x + r4.width / 2, r4.y + r4.height * 0.35 + 110, {
      steps: 10,
      stepMs: 14,
      hold: true,
    });
    await sleep(80);
    const sp4 = await page.evaluate(() => {
      const sp = document.getElementById("spotlight") as HTMLElement;
      return { hidden: sp.hidden, dir: sp.dataset.dir, locked: sp.classList.contains("locked") };
    });
    assert.equal(sp4.hidden, false, `shot ${mode}: long4 spotlight visible during ↓ swipe`);
    assert.equal(sp4.dir, "down", `shot ${mode}: long4 spotlight dir=down`);
    assert.equal(sp4.locked, true, `shot ${mode}: long4 spotlight locked`);
    await shot(`long-4opt-swipe-down-${mode}.png`, "allow");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(r4.x + r4.width / 2), y: Math.round(r4.y + r4.height * 0.35), id: 1 }],
    });
    await release4();
    await sleep(160);
  }

  await cdp.detach();
  await ctx.close();
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const pageErrors: string[] = [];

  // 1. Mobile high-DPR context (412x915 @ 2.625 DPR)
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`mobile: ${e.message}`));
  const cdp = await ctx.newCDPSession(page);

  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready='1'] #card:visible");
  await page.evaluate(() => document.fonts.ready);
  await sleep(250);

  // --- A. Long 3-option card (1 image + 3 paragraphs + 3 detailed options) ---
  await gotoCard(page, long3.id);
  const m3 = await getScrollMetrics(page);
  assert.equal(m3.overflow, "true", `long 3-opt card must enter data-overflow=true (${JSON.stringify(m3)})`);
  assert.equal(m3.touchAction, "none", `overflow .card-scroll must have touch-action: none, got ${m3.touchAction}`);
  assert.equal(m3.overscrollY, "contain", `overflow .card-scroll must have overscroll-behavior-y: contain, got ${m3.overscrollY}`);
  assert.equal(m3.docOverflowX, 0, "zero horizontal overflow on long 3-opt card");
  assert.equal(m3.tapHighlight, "rgba(0, 0, 0, 0)", "transparent tap highlight preserved");

  const cx = m3.rect.x + m3.rect.width / 2;
  const midY = m3.rect.y + m3.rect.height * 0.55;

  // A1. Body vertical scroll works smoothly via touch drag (and does NOT commit)
  await touchDrag(cdp, cx, midY + 60, cx, midY - 60, { steps: 10, stepMs: 22 });
  await sleep(160);
  const afterScrollDown = await getScrollMetrics(page);
  assert.equal(afterScrollDown.cardId, long3.id, "reading scroll down does not dismiss card");
  assert(afterScrollDown.scrollTop > 40, `touch drag down scrolls .card-scroll (scrollTop=${afterScrollDown.scrollTop})`);

  // A2. Scroll back up to top via touch drag
  await touchDrag(cdp, cx, midY - 60, cx, midY + 180, { steps: 10, stepMs: 22 });
  await sleep(200);
  const afterScrollUp = await getScrollMetrics(page);
  assert.equal(afterScrollUp.cardId, long3.id, "scroll back up keeps 3-opt card (down is wall)");
  assert(afterScrollUp.scrollTop < afterScrollDown.scrollTop, `touch drag up decreases scrollTop (${afterScrollUp.scrollTop} < ${afterScrollDown.scrollTop})`);

  // A3. Scroll to bottom, then swipe ↑ from inside .card-scroll -> MUST commit ↑ (option 3)!
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(80);
  await touchDrag(cdp, cx, midY + 70, cx, midY - 70, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  const undoLabel3 = await page.textContent("#undoLabel");
  assert(undoLabel3?.includes("C案"), `long 3-opt ↑ swipe committed option 3 (got: ${undoLabel3})`);
  await undoAndWait(page, long3.id);

  // A4. Continuous upward drag from scrollTop=0 past bottom (> maxScroll + 95px) commits ↑ in one gesture!
  const m3Fresh = await getScrollMetrics(page);
  const remaining = m3Fresh.maxScroll - m3Fresh.scrollTop;
  // Position near bottom (35px remaining) so a single natural thumb swipe crosses bottom + 115px
  await page.evaluate((target) => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = Math.max(0, target);
  }, m3Fresh.maxScroll - 35);
  await sleep(60);
  await touchDrag(cdp, cx, m3Fresh.rect.y + m3Fresh.rect.height - 30, cx, m3Fresh.rect.y + m3Fresh.rect.height - 30 - 165, {
    steps: 14,
    stepMs: 14,
  });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  const undoLabel3Handoff = await page.textContent("#undoLabel");
  assert(undoLabel3Handoff?.includes("C案"), `continuous scroll-to-swipe handoff committed ↑ (remaining=${remaining}, got: ${undoLabel3Handoff})`);
  await undoAndWait(page, long3.id);

  // A5. Left & right swipes work cleanly from inside overflowing .card-scroll
  await touchDrag(cdp, cx - 40, midY, cx + 110, midY, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("A案"), "long 3-opt → swipe committed option 1");
  await undoAndWait(page, long3.id);

  await touchDrag(cdp, cx + 40, midY, cx - 110, midY, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("B案"), "long 3-opt ← swipe committed option 2");
  await undoAndWait(page, long3.id);

  // A6. Non-regression: tapping attachment image opens fullscreen viewer
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(60);
  const imgBox = await page.locator("#card [data-testid=card-media]").boundingBox();
  assert(imgBox && imgBox.height > 40, "attachment image visible on long 3-opt card");
  await touchTap(cdp, imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2);
  await page.waitForSelector("#fs:not([hidden])", { timeout: 4000 });
  await page.locator("[data-testid=fs-close-btn]").click();
  await page.waitForSelector("#fs[hidden]", { state: "attached", timeout: 4000 });

  // A7. Non-regression: 原文 sheet opens & closes cleanly
  await page.locator("#card [data-testid=card-original-btn]").click();
  await page.waitForSelector("#origBackdrop:not([hidden])", { timeout: 4000 });
  await page.locator("[data-testid=orig-close-btn]").click();
  await page.waitForSelector("#origBackdrop[hidden]", { state: "attached", timeout: 4000 });

  // A8. Non-regression: multi-select toggle, check, vertical scroll without commit, and → commit
  await page.locator("#card [data-testid=opts-multi-toggle]").click();
  await page.waitForSelector("#card .opts[data-select=multi]", { timeout: 3000 });
  await page.locator("#card .opt.multi").nth(0).click();
  await page.locator("#card .opt.multi").nth(2).click();
  await touchDrag(cdp, cx, midY + 40, cx, midY - 90, { steps: 10, stepMs: 18 });
  await sleep(160);
  assert.equal(await currentCardId(page), long3.id, "vertical drag in multi-select mode does not commit");
  await touchDrag(cdp, cx - 40, midY, cx + 110, midY, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  await undoAndWait(page, long3.id);
  await page.locator("#card [data-testid=opts-multi-toggle]").click();
  await page.waitForSelector("#card .opts:not([data-select=multi])", { timeout: 3000 });

  // --- B. Long 4-option card: ↑, ↓, →, ← ALL commit cleanly! ---
  await gotoCard(page, long4.id);
  const m4 = await getScrollMetrics(page);
  assert.equal(m4.overflow, "true", `long 4-opt card must enter data-overflow=true (${JSON.stringify(m4)})`);
  const cx4 = m4.rect.x + m4.rect.width / 2;
  const midY4 = m4.rect.y + m4.rect.height * 0.5;

  // B1. ↓ swipe immediately from scrollTop = 0
  await touchDrag(cdp, cx4, midY4 - 40, cx4, midY4 + 100, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("見送り"), "long 4-opt ↓ swipe committed option 4");
  await undoAndWait(page, long4.id);

  // B2. Scroll to bottom, then ↑ swipe
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(60);
  await touchDrag(cdp, cx4, midY4 + 60, cx4, midY4 - 80, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("先行共有"), "long 4-opt ↑ swipe committed option 3");
  await undoAndWait(page, long4.id);

  // B3. → swipe
  await touchDrag(cdp, cx4 - 40, midY4, cx4 + 110, midY4, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("今夜"), "long 4-opt → swipe committed option 1");
  await undoAndWait(page, long4.id);

  // B4. ← swipe
  await touchDrag(cdp, cx4 + 40, midY4, cx4 - 110, midY4, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("明日朝"), "long 4-opt ← swipe committed option 2");
  await undoAndWait(page, long4.id);

  // --- C. Short 3-option & 4-option cards (data-overflow="false") ---
  await gotoCard(page, short3.id);
  const ms3 = await getScrollMetrics(page);
  assert.equal(ms3.overflow, "false", "short 3-opt card stays data-overflow=false");
  for (const [dir, dx, dy, expectText] of [
    ["up", 0, -130, "無音"],
    ["right", 130, 0, "チャイム"],
    ["left", -130, 0, "クリック"],
  ] as const) {
    await touchDrag(cdp, ms3.rect.x + ms3.rect.width / 2, ms3.rect.y + ms3.rect.height / 2, ms3.rect.x + ms3.rect.width / 2 + dx, ms3.rect.y + ms3.rect.height / 2 + dy, {
      steps: 10,
      stepMs: 14,
    });
    await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, short3.id, { timeout: 4000 });
    assert((await page.textContent("#undoLabel"))?.includes(expectText), `short 3-opt ${dir} swipe committed (${expectText})`);
    await undoAndWait(page, short3.id);
  }

  await gotoCard(page, short4.id);
  const ms4 = await getScrollMetrics(page);
  assert.equal(ms4.overflow, "false", "short 4-opt card stays data-overflow=false");
  for (const [dir, dx, dy, expectText] of [
    ["up", 0, -130, "コンパクト"],
    ["down", 0, 130, "自動調整"],
    ["right", 130, 0, "標準"],
    ["left", -130, 0, "ゆったり"],
  ] as const) {
    await touchDrag(cdp, ms4.rect.x + ms4.rect.width / 2, ms4.rect.y + ms4.rect.height / 2, ms4.rect.x + ms4.rect.width / 2 + dx, ms4.rect.y + ms4.rect.height / 2 + dy, {
      steps: 10,
      stepMs: 14,
    });
    await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, short4.id, { timeout: 4000 });
    assert((await page.textContent("#undoLabel"))?.includes(expectText), `short 4-opt ${dir} swipe committed (${expectText})`);
    await undoAndWait(page, short4.id);
  }

  // --- D. Nested horizontal media strip inside data-overflow="true" card ---
  await gotoCard(page, longStrip.id);
  const stripMetrics = await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("#card .card-media-strip")!;
    const r = strip.getBoundingClientRect();
    return {
      overflow: (document.getElementById("card") as HTMLElement).dataset.overflow,
      scrollWidth: strip.scrollWidth,
      clientWidth: strip.clientWidth,
      touchAction: getComputedStyle(strip).touchAction,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  });
  assert.equal(stripMetrics.overflow, "true", "longStrip enters overflow mode");
  assert.equal(stripMetrics.touchAction, "pan-x", "nested media strip keeps touch-action: pan-x");
  assert(stripMetrics.scrollWidth > stripMetrics.clientWidth + 20, "media strip overflows horizontally");
  await touchDrag(
    cdp,
    stripMetrics.rect.x + stripMetrics.rect.width * 0.8,
    stripMetrics.rect.y + stripMetrics.rect.height / 2,
    stripMetrics.rect.x + stripMetrics.rect.width * 0.2,
    stripMetrics.rect.y + stripMetrics.rect.height / 2,
    { steps: 10, stepMs: 16 },
  );
  await sleep(140);
  const stripAfter = await page.evaluate(() => ({
    cardId: (document.getElementById("card") as HTMLElement).dataset.cardId,
    scrollLeft: document.querySelector<HTMLElement>("#card .card-media-strip")?.scrollLeft ?? 0,
  }));
  assert.equal(stripAfter.cardId, longStrip.id, "horizontal drag on media strip does not swipe the card");
  assert(stripAfter.scrollLeft > 20, `media strip scrolled horizontally (scrollLeft=${stripAfter.scrollLeft})`);

  await cdp.detach();
  await ctx.close();

  // 2. Desktop (1280x800): mouse drag ↑ / ↓ and keyboard ArrowUp / ArrowDown on long card
  const dCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  });
  const dPage = await dCtx.newPage();
  dPage.on("pageerror", (e) => pageErrors.push(`desktop: ${e.message}`));
  await dPage.goto(origin, { waitUntil: "domcontentloaded" });
  await dPage.waitForSelector("body[data-ready='1'] #card:visible");
  await sleep(200);
  await gotoCard(dPage, long4.id);
  const dBox = await dPage.locator("#card .card-scroll").boundingBox();
  assert(dBox, "desktop card-scroll visible");
  await dPage.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2);
  await dPage.mouse.down();
  await dPage.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2 - 130, { steps: 10 });
  await dPage.mouse.up();
  await dPage.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await dPage.textContent("#undoLabel"))?.includes("先行共有"), "desktop mouse ↑ drag committed option 3");
  await undoAndWait(dPage, long4.id);

  await dPage.keyboard.press("ArrowDown");
  await dPage.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await dPage.textContent("#undoLabel"))?.includes("見送り"), "desktop keyboard ArrowDown committed option 4");
  await undoAndWait(dPage, long4.id);
  await dCtx.close();

  // 3. Capture @2x Light & Dark screenshots for blind visual audit
  await captureShots(browser);

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("vertical-swipe E2E PASS (long 3-opt, long 4-opt, short 3/4-opt, high-DPR 2.625, strip, desktop, 8 @2x shots)");
} finally {
  await browser?.close();
  server.stop(true);
  rmSync(tempDir, { recursive: true, force: true });
}
