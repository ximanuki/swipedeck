// Item #372 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, zero real Orca access):
//   - Answers a rich card in the UI -> opens History -> taps the answered row -> verifies:
//       * Answer highlight card, original question & options (with selected badge)
//       * Shared Item #368 Markdown rendering (headings, bold, nested lists, table, code, #N chip, safe link)
//       * Zero raw Markdown symbols (## , **, ](item:) & XSS completely neutralized
//   - Taps a legacy Orca history row (no saved snapshot) -> verifies on-demand `orca bot item show`
//     retrieval (`Orca から取得`) rendered cleanly with Markdown
//   - Taps a legacy summary-only history row -> verifies graceful fallback notice
//   - Verifies "← 戻る" returns to history list, and closing keeps the deck intact (plus Esc & backdrop dismiss)
//   - Audits ALL 16 theme variants (Standard Light/Dark + all 14 custom designs) for:
//       * WCAG AA >= 4.5:1 contrast across detail UI & Markdown elements
//       * 0px horizontal overflow across 360px / 393px / 1440px
//       * >= 44px tap targets on interactive history rows, Back button, and Close button
//       * 0px sharp corners preserved on 8-Bit and Terminal themes
//   - Captures 4 @2x PNGs (strictly IHDR/IDAT/IEND chunks, zero private identifiers) into .jade/history-detail-shots/:
//       hd01-history-list-mobile-light.png
//       hd02-history-detail-mobile-light.png
//       hd03-history-detail-mobile-dark.png
//       hd04-history-detail-desktop-light.png

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "history-detail-shots");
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
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

/** Strips non-essential PNG chunks so output contains strictly IHDR, IDAT, IEND. */
function stripPngToCoreChunks(png: Buffer): Buffer {
  const sig = png.subarray(0, 8);
  const kept: Buffer[] = [sig];
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString("ascii", off + 4, off + 8);
    const end = off + 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") {
      kept.push(png.subarray(off, end));
    }
    off = end;
    if (type === "IEND") break;
  }
  return Buffer.concat(kept);
}

function verifyCoreChunksOnly(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  let off = 8;
  const types: string[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    types.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  const uniq = [...new Set(types)].sort().join(",");
  assert.equal(uniq, "IDAT,IEND,IHDR", `${path}: unexpected PNG chunks: ${uniq}`);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

function saveCleanPng(path: string, raw: Buffer): { width: number; height: number } {
  const clean = stripPngToCoreChunks(raw);
  writeFileSync(path, clean);
  return verifyCoreChunksOnly(path);
}

const LIVE_CARD_ORIGINAL = [
  "## 本番リリース前の最終確認",
  "",
  "**ロールアウト計画** の承認をお願いします。詳細仕様は [リリース設計](item:245) と [監視チェックリスト](https://example.com/runbook) を参照してください。",
  "",
  "- **対象環境**: `production-jp` (`ROLLOUT_STAGE=canary`)",
  "  - 10% トラフィックから開始し 15 分間エラー率を監視",
  "  - 異常時は自動ロールバック（`AUTO_ROLLBACK=true`）",
  "- XSS テスト: `<script>window.__xss=1</script>` / <img src=x onerror=alert(1)> / [無効リンク](javascript:alert(1))",
  "",
  "| チェック項目 | 結果 | 担当 |",
  "| --- | :---: | --- |",
  "| 単体テスト | PASS | CI |",
  "| 負荷試験 | PASS | PerfBot |",
  "",
  "> 補足: DB マイグレーションは後方互換のため無停止で切替可能です。",
].join("\n");

const LEGACY_ORCA_LIVE_ORIGINAL = [
  "### キャッシュ TTL 変更の背景",
  "",
  "- 過去アイテム [API 応答改善](item:188) の後続タスクです。",
  "- 対象キー: `CACHE_TTL_SEC=120`",
  "",
  "1. ステージングでヒット率 **94.2%** を確認",
  "2. 本番反映後 24 時間メトリクスを観察",
].join("\n");

function fakeOrca(): Runner {
  let cardAnswered = false;
  return async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    if (args[0] === "bot" && args[1] === "list") {
      return ok({
        bots: [
          { id: "b-rel", name: "ReleaseBot", paused: false, chats: { count: 1 } },
          { id: "b-ops", name: "OpsBot", paused: false, chats: { count: 1 } },
        ],
      });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "list") {
      const bot = args[args.indexOf("--bot") + 1];
      if (bot === "ReleaseBot") {
        const items = cardAnswered
          ? [{ number: 247, owner: { name: "ReleaseBot" }, title: "次期デザインガイドの確認", status: "needs_you" }]
          : [
              { number: 246, owner: { name: "ReleaseBot" }, title: "v2.4 カナリア配信の開始確認", status: "needs_you" },
              { number: 247, owner: { name: "ReleaseBot" }, title: "次期デザインガイドの確認", status: "needs_you" },
            ];
        return ok({ items, counts: { needs_you: items.length, in_progress: cardAnswered ? 1 : 0 } });
      }
      return ok({ items: [], counts: { needs_you: 0, in_progress: 0 } });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "show") {
      const num = Number(args[3]);
      if (num === 246) {
        return ok({
          item: {
            number: 246,
            owner: { name: "ReleaseBot" },
            title: "v2.4 カナリア配信の開始確認",
            description: "v2.4 release",
            doneMeans: "エラー率 0.1% 未満で全量ロールアウト完了",
            status: "needs_you",
            links: [
              { kind: "doc", title: "Release Notes v2.4", url: "https://example.com/releases/v2.4" },
              { kind: "bad", title: "Blocked", url: "javascript:alert(1)" },
            ],
          },
          events: [
            {
              id: "ev-246",
              kind: "comment",
              at: Date.now() - 120_000,
              actor: { kind: "bot", botId: "b-rel" },
              data: {
                ask: {
                  context: LIVE_CARD_ORIGINAL,
                  questions: [
                    {
                      prompt: "v2.4 のロールアウト方式を選んでください",
                      options: [
                        { label: "カナリア配信（10%）で開始", detail: "起きること: 10% へ先行適用し 15 分監視 ／ 戻せる" },
                        { label: "全トラフィックへ即時適用", detail: "起きること: 全リージョン同時切替 ／ 戻せる" },
                        { label: "明日のメンテ枠へ延期", detail: "起きること: 配信を保留して待機 ／ 戻せる" },
                      ],
                      recommended: 0,
                    },
                  ],
                },
              },
            },
          ],
        });
      }
      if (num === 247) {
        return ok({
          item: {
            number: 247,
            owner: { name: "ReleaseBot" },
            title: "次期デザインガイドの確認",
            description: "次期リリースの配色トークン確認",
            status: "needs_you",
          },
          events: [
            {
              id: "ev-247",
              kind: "comment",
              at: Date.now() - 60_000,
              actor: { kind: "bot", botId: "b-rel" },
              data: {
                ask: {
                  context: "新しいコントラスト基準の確認カードです。",
                  questions: [
                    {
                      prompt: "この方針で進めますか？",
                      options: [
                        { label: "承認する", detail: "ガイドを更新" },
                        { label: "修正を依頼", detail: "再調整" },
                      ],
                      recommended: 0,
                    },
                  ],
                },
              },
            },
          ],
        });
      }
      if (num === 189) {
        return ok({
          item: {
            number: 189,
            owner: { name: "OpsBot" },
            title: "API キャッシュ TTL を 120 秒へ延長",
            description: "Cache TTL update",
            doneMeans: "本番 CDN 設定の反映と監視完了",
            status: "done",
            links: [{ kind: "doc", title: "Cache Benchmark", url: "https://example.com/cache-bench" }],
          },
          events: [
            {
              id: "ev-189",
              kind: "comment",
              at: Date.now() - 3_600_000,
              actor: { kind: "bot", botId: "b-ops" },
              data: {
                ask: {
                  context: LEGACY_ORCA_LIVE_ORIGINAL,
                  questions: [
                    {
                      prompt: "キャッシュ TTL を 120 秒へ引き上げますか？",
                      options: [
                        { label: "120秒で反映する", detail: "応答速度を約 18% 改善" },
                        { label: "現行60秒を維持", detail: "変更なし" },
                      ],
                      recommended: 0,
                    },
                  ],
                },
              },
            },
          ],
        });
      }
      return { code: 1, stdout: "", stderr: "item not found" };
    }
    if (args[0] === "orchestration" && args[1] === "send") {
      cardAnswered = true;
      return { code: 0, stdout: "sent", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
  };
}

interface ThemeAudit {
  id: string;
  overflowPage: number;
  overflowBody: number;
  minContrast: number;
  worstElement: string;
  backBtnHeight: number;
  closeBtnHeight: number;
  retroRadii: Record<string, string>;
}

async function auditDetailInCurrentTheme(page: Page, themeId: string): Promise<ThemeAudit> {
  return page.evaluate((id) => {
    const body = document.getElementById("historyDetailBody")!;
    const backBtn = document.getElementById("historyDetailBack")!;
    const closeBtn = document.getElementById("historyDetailClose")!;

    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const parseColor = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number, number] => {
      const a = fg[3] + bg[3] * (1 - fg[3]);
      if (a <= 0) return [0, 0, 0, 0];
      return [
        (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
        (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
        (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
        a,
      ];
    };
    const effectiveBg = (el: Element): [number, number, number, number] => {
      const layers: Array<[number, number, number, number]> = [];
      let cur: Element | null = el;
      while (cur) {
        const c = parseColor(getComputedStyle(cur).backgroundColor);
        if (c[3] > 0) layers.push(c);
        cur = cur.parentElement;
      }
      let out: [number, number, number, number] = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i--) out = composite(layers[i]!, out);
      return out;
    };
    const luminance = ([r, g, b]: [number, number, number, number]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrastRatio = (c1: [number, number, number, number], c2: [number, number, number, number]) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const probes: Array<[string, string]> = [
      ["back-btn", "#historyDetailBack"],
      ["title", "#historyDetailBody .hd-title"],
      ["time", "#historyDetailBody .hd-time"],
      ["answer", "#historyDetailBody .hd-answer-text"],
      ["sec-title", "#historyDetailBody .hd-sec-title"],
      ["prompt", "#historyDetailBody .hd-question-prompt"],
      ["opt-label", "#historyDetailBody .hd-opt-label"],
      ["opt-desc", "#historyDetailBody .hd-opt-desc"],
      ["selected-badge", "#historyDetailBody .hd-opt-selected-badge"],
      ["md-h2", "#historyDetailBody .orig-md-h2"],
      ["md-p", "#historyDetailBody .orig-md-p"],
      ["md-code", "#historyDetailBody .orig-md-code"],
      ["md-item-id", "#historyDetailBody .orig-md-item-id"],
      ["md-th", "#historyDetailBody .orig-md-table th"],
      ["md-td", "#historyDetailBody .orig-md-table td"],
      ["md-quote", "#historyDetailBody .orig-md-quote"],
      ["md-link", "#historyDetailBody .orig-md-link"],
    ];

    let minContrast = Infinity;
    let worstElement = "";
    for (const [label, sel] of probes) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const st = getComputedStyle(el);
      const fg = parseColor(st.color);
      const bg = effectiveBg(el);
      const ratio = Math.round(contrastRatio(fg, bg) * 100) / 100;
      if (ratio < minContrast) {
        minContrast = ratio;
        worstElement = `${label} (${ratio}:1)`;
      }
    }

    const retroSelectors: Record<string, string> = {
      backBtn: "#historyDetailBack",
      answerCard: "#historyDetailBody .hd-answer-card",
      optItem: "#historyDetailBody .hd-opt-item",
      selectedBadge: "#historyDetailBody .hd-opt-selected-badge",
      origSec: "#historyDetailBody .hd-orig-sec",
      mdCode: "#historyDetailBody .orig-md-code",
      mdTable: "#historyDetailBody .orig-md-table-wrap",
    };
    const retroRadii: Record<string, string> = {};
    for (const [k, sel] of Object.entries(retroSelectors)) {
      const el = document.querySelector(sel);
      if (el) retroRadii[k] = getComputedStyle(el).borderRadius;
    }

    return {
      id,
      overflowPage: document.documentElement.scrollWidth - window.innerWidth,
      overflowBody: body.scrollWidth - body.clientWidth,
      minContrast,
      worstElement,
      backBtnHeight: Math.round(backBtn.getBoundingClientRect().height),
      closeBtnHeight: Math.round(closeBtn.getBoundingClientRect().height),
      retroRadii,
    };
  }, themeId);
}

async function openHistoryViaUi(page: Page, isDesktop: boolean): Promise<void> {
  if (isDesktop) {
    await page.click("#desktopHistory");
  } else {
    await page.click("#openQueue");
    await page.waitForSelector("#mobileHistory:visible");
    await page.click("#mobileHistory");
  }
  await page.waitForSelector("#historyBackdrop:not([hidden])");
  await page.waitForSelector("#historyList .hist-row-btn");
  await page.waitForFunction(() => {
    const sh = document.getElementById("historySheet");
    return !!sh && sh.getAnimations().length === 0;
  });
  await sleep(100);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "sd-hist-detail-e2e-"));
  const histPath = join(tmp, "history.json");

  // Seed 2 legacy history items (1 past Orca item without snapshot -> orca-live; 1 old inbox item -> summary-only)
  const now = Date.now();
  writeFileSync(
    histPath,
    JSON.stringify({
      v: 1,
      items: [
        {
          id: "orca:legacy189",
          cardId: "orca:OpsBot:189",
          source: "orca",
          agent: "OpsBot",
          itemNumber: 189,
          title: "API キャッシュ TTL を 120 秒へ延長",
          kind: "decide",
          summary: "120秒で反映する",
          answeredAt: now - 1_800_000,
        },
        {
          id: "inbox:legacy000",
          cardId: "inbox:111111111111111111111111",
          source: "inbox",
          agent: "DocsAgent",
          itemNumber: 12,
          title: "旧フォーマットの回答履歴（スナップショットなし）",
          kind: "comment",
          summary: "表現を簡潔にして進めてください",
          answeredAt: now - 7_200_000,
        },
      ],
    }),
  );

  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner: fakeOrca(),
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 60_000,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: histPath,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true });

    // -----------------------------------------------------------------------
    // 1. Mobile 393×852 @2x — Answer a card, inspect list, detail, orca-live, summary-only, back & close
    // -----------------------------------------------------------------------
    const mobileCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
    });
    const page = await mobileCtx.newPage();
    page.setDefaultTimeout(10_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card");
    await page.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await page.evaluate(() => document.fonts.ready);
    await sleep(120);

    // Answer card #246 (select first recommended option & commit immediately)
    await page.click('.opts [data-act="select-opt"]');
    await page.click('[data-testid="card-confirm-btn"]');
    await page.waitForSelector('#undoToast:not([hidden]) #sendNowBtn');
    await page.click("#sendNowBtn");
    // Wait until the decision is recorded in history
    await page.waitForFunction(async () => {
      const r = await fetch("/api/history?limit=10");
      const j = (await r.json()) as { items: Array<{ itemNumber: number }> };
      return j.items.some((x) => x.itemNumber === 246);
    });
    await sleep(150);

    // Open History list on mobile light
    await openHistoryViaUi(page, false);

    // Verify all 3 history rows are interactive >=44px tap targets with chevrons
    const listCheck = await page.evaluate(() => {
      const btns = [...document.querySelectorAll<HTMLButtonElement>("#historyList .hist-row-btn")];
      return {
        count: btns.length,
        minHeight: Math.min(...btns.map((b) => Math.round(b.getBoundingClientRect().height))),
        chevrons: document.querySelectorAll("#historyList .hist-chevron").length,
        overflowPage: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.equal(listCheck.count, 3, "expected 3 history items");
    assert.ok(listCheck.minHeight >= 44, `history row tap target ${listCheck.minHeight}px < 44px`);
    assert.equal(listCheck.chevrons, 3, "expected chevron on every row");
    assert.equal(listCheck.overflowPage, 0, "0px overflow on mobile history list");

    // Capture hd01: mobile light history list
    const hd01 = saveCleanPng(join(SHOTS, "hd01-history-list-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(hd01, { width: 786, height: 1704 });

    // Tap the newly answered card (#246, first row) -> verify snapshot detail view
    await page.click("#historyList .hist-row-btn >> nth=0");
    await page.waitForSelector('#historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
    await sleep(120);

    const detailCheck = await page.evaluate(() => {
      const body = document.getElementById("historyDetailBody")!;
      const md = body.querySelector('[data-testid="history-detail-markdown"]')!;
      const text = md.textContent ?? "";
      const rawSymbols = ["## ", "**", "](item:", "](https://"].filter((s) => text.includes(s));
      const links = [...body.querySelectorAll<HTMLAnchorElement>("a")].map((a) => a.href);
      return {
        title: body.querySelector('[data-testid="history-detail-title"]')?.textContent ?? "",
        answer: body.querySelector('[data-testid="history-detail-answer"] .hd-answer-text')?.textContent ?? "",
        selectedBadge: body.querySelector('[data-testid="history-detail-selected-badge"]')?.textContent ?? "",
        optionCount: body.querySelectorAll(".hd-opt-item").length,
        hasH2: !!md.querySelector(".orig-md-h2"),
        hasTable: !!md.querySelector(".orig-md-table"),
        hasItemChip: md.querySelector(".orig-md-item-id")?.textContent === "#245",
        hasQuote: !!md.querySelector(".orig-md-quote"),
        hasNestedList: !!md.querySelector(".orig-md-ul .orig-md-ul"),
        rawSymbols,
        scriptCount: body.querySelectorAll("script").length,
        evilImgCount: body.querySelectorAll("img[src='x']").length,
        xssGlobal: Boolean((window as Window & { __xss?: unknown }).__xss),
        jsLinks: links.filter((u) => u.startsWith("javascript:")),
        safeLinks: links.filter((u) => u.startsWith("https://example.com/")),
        overflowPage: document.documentElement.scrollWidth - window.innerWidth,
        overflowBody: body.scrollWidth - body.clientWidth,
      };
    });
    assert.ok(detailCheck.title.includes("v2.4 カナリア配信"), `unexpected title: ${detailCheck.title}`);
    assert.ok(detailCheck.answer.includes("カナリア配信（10%）で開始"), `unexpected answer: ${detailCheck.answer}`);
    assert.ok(detailCheck.selectedBadge.includes("選択済み"), "missing selected badge");
    assert.equal(detailCheck.optionCount, 3, "expected all 3 options");
    assert.ok(detailCheck.hasH2 && detailCheck.hasTable && detailCheck.hasItemChip && detailCheck.hasQuote && detailCheck.hasNestedList, "missing Markdown structures");
    assert.deepEqual(detailCheck.rawSymbols, [], `raw Markdown symbols leaked: ${detailCheck.rawSymbols.join(", ")}`);
    assert.equal(detailCheck.scriptCount, 0);
    assert.equal(detailCheck.evilImgCount, 0);
    assert.equal(detailCheck.xssGlobal, false);
    assert.deepEqual(detailCheck.jsLinks, []);
    assert.ok(detailCheck.safeLinks.length >= 2, "expected safe https links");
    assert.equal(detailCheck.overflowPage, 0);
    assert.equal(detailCheck.overflowBody, 0);

    // Capture hd02: mobile light history detail
    const hd02 = saveCleanPng(join(SHOTS, "hd02-history-detail-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(hd02, { width: 786, height: 1704 });

    // Switch to dark mode and capture hd03
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" });
    });
    await sleep(120);
    const hd03 = saveCleanPng(join(SHOTS, "hd03-history-detail-mobile-dark.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(hd03, { width: 786, height: 1704 });

    // Click "← 履歴一覧へ戻る" -> back to list
    await page.click("#historyDetailBack");
    await page.waitForSelector("#historyListView:not([hidden])");
    await page.waitForSelector("#historyDetailView[hidden]", { state: "hidden" });

    // Tap legacy Orca history item (#189, 2nd row) -> verifies on-demand `orca-live` extraction + Markdown
    await page.click("#historyList .hist-row-btn >> nth=1");
    await page.waitForSelector('#historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
    await sleep(100);
    const liveOrcaCheck = await page.evaluate(() => {
      const body = document.getElementById("historyDetailBody")!;
      return {
        pill: body.querySelector('[data-testid="history-detail-original"] .hd-sec-pill')?.textContent ?? "",
        hasH3: !!body.querySelector(".orig-md-h3"),
        itemId: body.querySelector(".orig-md-item-id")?.textContent ?? "",
        selectedBadge: body.querySelector('[data-testid="history-detail-selected-badge"]')?.textContent ?? "",
      };
    });
    assert.equal(liveOrcaCheck.pill, "Orca から取得");
    assert.ok(liveOrcaCheck.hasH3, "expected rendered h3 from orca-live");
    assert.equal(liveOrcaCheck.itemId, "#188");
    assert.ok(liveOrcaCheck.selectedBadge.includes("選択済み"));

    // Return to list, tap legacy summary-only item (3rd row) -> verifies graceful notice
    await page.click("#historyDetailBack");
    await page.waitForSelector("#historyListView:not([hidden])");
    await page.click("#historyList .hist-row-btn >> nth=2");
    await page.waitForSelector('#historyDetailView:not([hidden]) [data-testid="history-detail-summary-only"]');
    const fallbackText = await page.textContent('[data-testid="history-detail-summary-only"]');
    assert.ok(fallbackText?.includes("元の原文スナップショットが残っていません"), `unexpected fallback: ${fallbackText}`);

    // Return to list, close history sheet, verify deck card #247 is still intact
    await page.click("#historyDetailBack");
    await page.waitForSelector("#historyListView:not([hidden])");
    await page.click("#historyClose");
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    const deckCardVisible = await page.isVisible("#card");
    assert.ok(deckCardVisible, "deck card should remain visible after closing history");

    // Verify Escape closes history detail cleanly
    await openHistoryViaUi(page, false);
    await page.click("#historyList .hist-row-btn >> nth=0");
    await page.waitForSelector('#historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
    await page.keyboard.press("Escape");
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // -----------------------------------------------------------------------
    // 2. Audit ALL 16 Theme Variants on Mobile 393×852 (+ 360×800 overflow check)
    // -----------------------------------------------------------------------
    type ThemeVariant = { id: string; url: string; mode?: "light" | "dark" };
    const variants: ThemeVariant[] = [
      { id: "standard-light", url: `${baseUrl}/?design=standard`, mode: "light" },
      { id: "standard-dark", url: `${baseUrl}/?design=standard`, mode: "dark" },
      ...surfaces.map((s) => ({ id: s.id, url: `${baseUrl}/?design=${s.id}` })),
    ];

    const audits: ThemeAudit[] = [];
    for (const v of variants) {
      await page.goto(v.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #card");
      if (v.mode) {
        await page.evaluate((m) => {
          localStorage.removeItem("swipedeck.design");
          document.documentElement.removeAttribute("data-design");
          const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
          w.swipedeckPrefs?.set({ scheme: "ink", mode: m });
        }, v.mode);
        await sleep(100);
      }
      await openHistoryViaUi(page, false);
      await page.click("#historyList .hist-row-btn >> nth=0");
      await page.waitForSelector('#historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
      await sleep(80);
      const a = await auditDetailInCurrentTheme(page, v.id);
      audits.push(a);

      assert.equal(a.overflowPage, 0, `${v.id}: page overflow ${a.overflowPage}px`);
      assert.equal(a.overflowBody, 0, `${v.id}: detail body overflow ${a.overflowBody}px`);
      assert.ok(a.minContrast >= 4.5, `${v.id}: WCAG AA failed: ${a.worstElement}`);
      assert.ok(a.backBtnHeight >= 44, `${v.id}: back button height ${a.backBtnHeight}px < 44px`);
      assert.ok(a.closeBtnHeight >= 44, `${v.id}: close button height ${a.closeBtnHeight}px < 44px`);
      if (v.id === "eight" || v.id === "terminal") {
        for (const [elName, rad] of Object.entries(a.retroRadii)) {
          assert.equal(rad, "0px", `${v.id}: ${elName} expected 0px radius, got ${rad}`);
        }
      }
    }

    // 360px narrow mobile overflow check
    await page.setViewportSize({ width: 360, height: 800 });
    await sleep(80);
    const narrowAudit = await auditDetailInCurrentTheme(page, "narrow-360");
    assert.equal(narrowAudit.overflowPage, 0, `360px page overflow: ${narrowAudit.overflowPage}px`);
    assert.equal(narrowAudit.overflowBody, 0, `360px detail overflow: ${narrowAudit.overflowBody}px`);

    assert.deepEqual(pageErrors, [], `unexpected mobile page errors: ${pageErrors.join("; ")}`);
    await mobileCtx.close();

    // -----------------------------------------------------------------------
    // 3. Desktop 1440×900 @2x — Light Detail Verification & Screenshot hd04
    // -----------------------------------------------------------------------
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
    });
    const dPage = await desktopCtx.newPage();
    dPage.setDefaultTimeout(10_000);
    const dErrors: string[] = [];
    dPage.on("pageerror", (e) => dErrors.push(e.message));

    await dPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await dPage.waitForSelector("body[data-ready] #card");
    await dPage.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await dPage.evaluate(() => document.fonts.ready);
    await sleep(120);

    await openHistoryViaUi(dPage, true);
    await dPage.click("#historyList .hist-row-btn >> nth=0");
    await dPage.waitForSelector('#historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
    await sleep(120);

    const dAudit = await auditDetailInCurrentTheme(dPage, "desktop-1440-light");
    assert.equal(dAudit.overflowPage, 0, `desktop overflow: ${dAudit.overflowPage}px`);
    assert.equal(dAudit.overflowBody, 0, `desktop detail overflow: ${dAudit.overflowBody}px`);
    assert.ok(dAudit.minContrast >= 4.5, `desktop WCAG AA failed: ${dAudit.worstElement}`);

    const hd04 = saveCleanPng(join(SHOTS, "hd04-history-detail-desktop-light.png"), await dPage.screenshot({ type: "png" }));
    assert.deepEqual(hd04, { width: 2880, height: 1800 });

    assert.deepEqual(dErrors, [], `unexpected desktop page errors: ${dErrors.join("; ")}`);
    await desktopCtx.close();

    const minAll = Math.min(...audits.map((a) => a.minContrast));
    console.log(
      `PASS history-detail.e2e.ts: ${audits.length} themes audited (min WCAG contrast=${minAll.toFixed(2)}:1, 0px overflow at 360/393/1440, 8-Bit/Terminal 0px corners verified, 4 @2x PNGs saved).`,
    );
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
