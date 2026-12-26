// E2E verification for:
//   1. Mobile downward swipe-to-dismiss on 3 previously-missed modals:
//      - #historySheet (list view & detail view: grip, headers, scroll-top bodies, scrolled-down non-dismiss,
//        normal row tap & agent-dialog onReturn non-regression)
//      - #agentSessionSheet (grab, header, scroll-top list, scrolled-down non-dismiss,
//        normal row tap & long-press popover non-regression)
//      - Plain-text attachment previews (#chatTextPreview & #historyTextPreview: header & scroll-top body
//        dismiss preview ONLY without closing parent dialog/sheet; desktop >= 900px text selection preserved)
//   2. Queue Zero #qzHistory bot-linked answer history:
//      - Filtered bot -> #qzHistory shows "<Bot> の回答履歴" / "<Bot> history", opens #historySheet filtered to that bot
//      - Filter bar with 1-tap "すべて表示" / "Show all", scoped search + empty states, unfiltered default & Settings non-regression
//   3. All 26 themes WCAG AA contrast (>= 4.5:1), 0px horizontal overflow (360/393/412/1440px),
//      transparent tap highlight, 8-Bit/Terminal 0px corners, >= 44px tap targets, Demo mode non-regression.
//   4. Captures 10 @2x PNG screenshots (strictly IHDR/IDAT/IEND) into .jade/sheet-pull-bot-history-shots/.
// Strictly synthetic dummy data, zero real Orca calls, zero private identifiers.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { bothLists } from "../fixtures/both-lists";
import { startServer } from "../../src/server/index";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { ChatAttachment, ChatChannel, ChatMessage } from "../../src/shared/agent-chat";
import type { HistoryRecord } from "../../src/shared/types";

const ROOT = resolve(import.meta.dir, "../..");
const SAVE_SHOTS = process.env.SWIPEDECK_SHOTS !== "0";
const SHOTS_DIR = process.env.SWIPEDECK_SHEET_PULL_SHOTS || join(ROOT, ".jade", "sheet-pull-bot-history-shots");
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

function stripPngToCoreChunks(png: Buffer): Buffer {
  const sig = png.subarray(0, 8);
  const kept: Buffer[] = [sig];
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString("ascii", off + 4, off + 8);
    const end = off + 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") kept.push(png.subarray(off, end));
    off = end;
    if (type === "IEND") break;
  }
  return Buffer.concat(kept);
}

function saveCleanPng(name: string, raw: Buffer): string {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const out = join(SHOTS_DIR, name);
  const clean = stripPngToCoreChunks(raw);
  writeFileSync(out, clean);
  const buf = readFileSync(out);
  let off = 8;
  const types: string[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    types.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  assert.equal([...new Set(types)].sort().join(","), "IDAT,IEND,IHDR", `${name}: unexpected PNG chunks`);
  return out;
}

/** Dispatches a genuine Chromium CDP touch swipe sequence (real touch -> pointer pipeline). */
async function cdpTouchSwipe(
  cdp: CDPSession,
  opts: { startX: number; startY: number; dx?: number; dy: number; steps?: number; stepDelayMs?: number },
): Promise<void> {
  const dx = opts.dx ?? 0;
  const dy = opts.dy;
  const steps = opts.steps ?? 10;
  const delay = opts.stepDelayMs ?? 12;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(opts.startX), y: Math.round(opts.startY), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(opts.startX + dx * frac), y: Math.round(opts.startY + dy * frac), id: 1 }],
    });
    if (delay > 0) await sleep(delay);
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

/** Dispatches a genuine Chromium CDP touch tap (touchStart -> short hold -> touchEnd). */
async function cdpTouchTap(cdp: CDPSession, x: number, y: number, id = 1): Promise<void> {
  const rx = Math.round(x);
  const ry = Math.round(y);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: rx, y: ry, id }],
  });
  await sleep(20);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

async function setTheme(page: Page, opts: { scheme: string; mode: "light" | "dark"; design?: string | null }): Promise<void> {
  await page.evaluate(
    ({ scheme, mode, design }) =>
      new Promise<void>((resolve) => {
        if (design) {
          document.documentElement.setAttribute("data-design", design);
        } else {
          document.documentElement.removeAttribute("data-design");
        }
        const w = window as Window & {
          swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void };
        };
        w.swipedeckPrefs?.set({ scheme, mode }, { animate: false });
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
    { scheme: opts.scheme, mode: opts.mode, design: opts.design ?? null },
  );
}

const NOW = new Date(2026, 6, 12, 15, 20, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;

const LONG_DETAIL_MD = [
  "## 本番リリース前の確認メモ",
  "",
  "段階ロールアウトの設定値と監視ポイントを整理しました。問題があれば即時ロールバックできます。",
  "",
  ...Array.from({ length: 24 }, (_, i) => `- 確認項目 ${i + 1}: リージョン ${i % 3 === 0 ? "jp-east" : i % 3 === 1 ? "us-west" : "eu-central"} のレイテンシとエラー率を確認済み`),
].join("\n");

const LONG_TEXT_CONTENT = [
  "# deployment-check.txt",
  "",
  ...Array.from({ length: 45 }, (_, i) => `Line ${String(i + 1).padStart(2, "0")}: service=swipedeck-worker region=edge-${i % 4} status=OK latency_ms=${18 + i}`),
].join("\n");

const TEXT_ATTACH_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEXT_ATTACH: ChatAttachment = {
  id: TEXT_ATTACH_ID,
  name: "deployment-check.txt",
  mime: "text/plain",
  kind: "text",
  size: Buffer.byteLength(LONG_TEXT_CONTENT, "utf8"),
  url: `/api/agent/attachment/${TEXT_ATTACH_ID}`,
};

function buildSyntheticHistory(): HistoryRecord[] {
  const records: HistoryRecord[] = [];
  // 8 AtlasBot items so #historyListBody is reliably scrollable on mobile
  for (let i = 0; i < 8; i++) {
    records.push({
      id: `inbox:atlas-${i + 1}`,
      cardId: `inbox:atlasask0000000000000000000${i + 1}`,
      source: "inbox",
      agent: "AtlasBot",
      itemNumber: 310 - i,
      title: i === 0 ? "カナリア配信の監視設定とロールアウト承認" : `AtlasBot 確認タスク ${i + 1}: ビルドキャッシュ最適化`,
      kind: i % 3 === 0 ? "decide" : i % 3 === 1 ? "comment" : "clarify",
      summary: i === 0 ? "段階ロールアウト（10%）で進める" : `AtlasBot 回答サマリー #${i + 1}`,
      answeredAt: NOW - (i + 1) * 8 * MIN,
      ...(i === 0 ? { attachments: [TEXT_ATTACH] } : {}),
      snapshot: {
        question: i === 0 ? "カナリア配信の開始割合を選んでください" : `AtlasBot 質問 #${i + 1}`,
        options: [
          { label: "段階ロールアウト（10%）", description: "15分間エラー率を監視してから拡大", recommended: true, selected: true },
          { label: "全量切替（100%）", description: "全トラフィックを即時移行" },
        ],
        original: LONG_DETAIL_MD,
        doneMeans: "エラー率 0.1% 未満でロールアウト完了",
        ...(i === 0 ? { attachments: [TEXT_ATTACH] } : {}),
      },
    });
  }
  // 4 BorealBot items
  for (let i = 0; i < 4; i++) {
    records.push({
      id: `inbox:boreal-${i + 1}`,
      cardId: `inbox:borealask000000000000000000${i + 1}`,
      source: "inbox",
      agent: "BorealBot",
      itemNumber: 220 - i,
      title: i === 0 ? "デザインシステム配色トークン更新" : `BorealBot UIレビュー #${i + 1}`,
      kind: "decide",
      summary: i === 0 ? "全26テーマ AA 基準で承認" : `BorealBot 承認メモ #${i + 1}`,
      answeredAt: NOW - (i + 2) * 14 * MIN,
      snapshot: {
        question: "配色トークンの更新案を採用しますか？",
        options: [{ label: "採用する", selected: true, recommended: true }],
        original: "コントラスト比 4.5:1 以上を確認しました。",
      },
    });
  }
  // CedarBot intentionally has 0 history records to test bot-scoped empty state!
  return records;
}

const CH_KEYS = Array.from({ length: 20 }, (_, i) => `333333333333333333333333333333${String(i + 1).padStart(2, "0")}`);
const SESSION_CHANNELS: ChatChannel[] = CH_KEYS.map((key, idx) => ({
  key,
  source: "orca",
  title:
    idx === 0
      ? "Home"
      : idx === 1
        ? "SWIPEDECK モーダル下スワイプ操作の改善タスク"
        : idx === 2
          ? "長押しポップオーバー表示用の少し長めの会話タイトル（ステージング環境確認とログ検証）"
          : `リリース準備スレッド #${idx + 1}`,
  home: idx === 0,
  state: "open",
  working: idx === 1,
  lastActivityAt: NOW - (idx + 1) * 5 * MIN,
  lastSnippet: idx === 1 ? "添付ログを確認しました。下スワイプ操作の検証を進めます" : `スレッド ${idx + 1} の最新メッセージです`,
}));

const SESSION_MESSAGES: Record<string, ChatMessage[]> = {
  [CH_KEYS[1]!]: [
    {
      id: "m-1",
      role: "agent",
      text: "確認用ログを添付しました。タップしてテキストプレビューを開けます。",
      at: NOW - 4 * MIN,
      status: "received",
      attachments: [TEXT_ATTACH],
    },
  ],
  [CH_KEYS[2]!]: [
    {
      id: "m-2",
      role: "agent",
      text: "ステージング環境の検証ログです。",
      at: NOW - 8 * MIN,
      status: "received",
    },
  ],
};

function fakeOrca(): Runner {
  return async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    if (args[0] === "bot" && args[1] === "chats") return ok({ chats: [] });
    if (args[0] === "worktree" && args[1] === "ps") {
      return ok({
        worktrees: ["AtlasBot", "BorealBot", "CedarBot"].map((name) => ({
          bot: name,
          botHome: true,
          worktreeId: `home-${name}`,
          agents: [{ state: name === "AtlasBot" ? "working" : "done" }],
        })),
      });
    }
    if (args.slice(0, 3).join(" ") === "bot work list") return ok({ items: [] });
    if (args[0] === "bot" && args[1] === "list") {
      return ok({
        bots: [
          { id: "b-atlas", name: "AtlasBot", paused: false, chats: { count: 2 } },
          { id: "b-boreal", name: "BorealBot", paused: false, chats: { count: 1 } },
          { id: "b-cedar", name: "CedarBot", paused: false, chats: { count: 1 } },
        ],
      });
    }
    if (args[0] === "bot" && args[1] === "item" && args[2] === "list") {
      const bot = args[args.indexOf("--bot") + 1];
      const isInProgress = args.includes("in-progress") || args.includes("in_progress");
      if (bot === "AtlasBot") {
        return ok({
          items: isInProgress
            ? [
                {
                  number: 412,
                  owner: { name: "AtlasBot" },
                  title: "カナリア配信の自動メトリクス収集を実行中",
                  status: "in_progress",
                },
              ]
            : [],
          counts: { needs_you: 0, in_progress: 1 },
        });
      }
      return ok({ items: [], counts: { needs_you: 0, in_progress: 0 } });
    }
    return { code: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` };
  };
}

interface MockRouteControls {
  getThreadPollCount: () => number;
  setPollSnippet: (snippet: string | null) => void;
  setActivePoll: (active: boolean) => void;
}

async function attachMockRoutes(page: Page, history: HistoryRecord[]): Promise<MockRouteControls> {
  let selectedChannel = CH_KEYS[1]!;
  let threadPollCount = 0;
  let pollSnippetOverride: string | null = null;
  let activePoll = false;
  await page.route("**/api/agent/attachment/*", async (route) => {
    await route.fulfill({ status: 200, contentType: "text/plain; charset=utf-8", body: LONG_TEXT_CONTENT });
  });
  await page.route("**/api/agent/thread", async (route) => {
    threadPollCount++;
    const reqBody = (route.request().postDataJSON?.() ?? {}) as { agent?: string; channel?: string };
    if (reqBody.channel) selectedChannel = reqBody.channel;
    const agent = reqBody.agent || "AtlasBot";
    const channels = pollSnippetOverride
      ? SESSION_CHANNELS.map((c, idx) => (idx === 2 ? { ...c, lastSnippet: pollSnippetOverride! } : c))
      : SESSION_CHANNELS;
    await route.fulfill({
      json: {
        ok: true,
        agent,
        selected: selectedChannel,
        channels,
        messages: SESSION_MESSAGES[selectedChannel] ?? SESSION_MESSAGES[CH_KEYS[1]!]!,
        history: history.filter((r) => r.agent.toLowerCase() === agent.toLowerCase()),
        working: activePoll,
      },
    });
  });
  await page.route("**/api/agent/unread*", async (route) => {
    await route.fulfill({
      json: { ok: true, totalUnread: 0, byAgent: {}, byChannel: {}, latest: null },
    });
  });
  await page.route("**/api/agent/read", async (route) => {
    await route.fulfill({
      json: { ok: true, channelKey: selectedChannel, readAt: NOW, unread: { ok: true, totalUnread: 0, byAgent: {}, byChannel: {}, latest: null } },
    });
  });
  return {
    getThreadPollCount: () => threadPollCount,
    setPollSnippet: (snippet) => {
      pollSnippetOverride = snippet;
    },
    setActivePoll: (active) => {
      activePoll = active;
    },
  };
}

async function auditThemeContrastAndLayout(page: Page, label: string): Promise<{ minContrast: number; worst: string }> {
  const res = await page.evaluate(() => {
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
      let acc: [number, number, number, number] = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i--) acc = composite(layers[i]!, acc);
      return acc;
    };
    const lum = ([r, g, b]: [number, number, number, number]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: [number, number, number, number], b: [number, number, number, number]) => {
      const la = lum(a), lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    const selectors = [
      "#historyBotFilterLabel",
      "#historyBotFilterClear",
      "#historyTitle",
      "#historyClose",
    ];
    let minContrast = 99;
    let worst = "";
    for (const sel of selectors) {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el || el.offsetWidth === 0 || el.offsetHeight === 0) continue;
      const bg = effectiveBg(el);
      const fgRaw = parseColor(getComputedStyle(el).color);
      const fg = composite(fgRaw, bg);
      const r = ratio(fg, bg);
      if (r < minContrast) {
        minContrast = r;
        worst = `${sel} (${r.toFixed(2)}:1)`;
      }
    }
    const clearBtn = document.getElementById("historyBotFilterClear")!;
    const clearRect = clearBtn.getBoundingClientRect();
    const clearStyle = getComputedStyle(clearBtn);
    const bar = document.getElementById("historyBotFilter")!;
    const barStyle = getComputedStyle(bar);
    const grip = document.querySelector<HTMLElement>("#historySheet > .dr-grip")!;
    const gripStyle = getComputedStyle(grip);
    const sheet = document.getElementById("historySheet")!;
    return {
      minContrast,
      worst,
      overflowPage: document.documentElement.scrollWidth - window.innerWidth,
      overflowSheet: sheet.scrollWidth - sheet.clientWidth,
      clearHeight: clearRect.height,
      clearWidth: clearRect.width,
      clearTapHighlight: (clearStyle as unknown as Record<string, string>).webkitTapHighlightColor ?? "",
      barRadius: barStyle.borderRadius,
      clearRadius: clearStyle.borderRadius,
      gripRadius: gripStyle.borderRadius,
    };
  });
  assert(res.minContrast >= 4.5, `${label}: contrast < 4.5:1 (${res.worst})`);
  assert(res.overflowPage <= 0, `${label}: page horizontal overflow ${res.overflowPage}px`);
  assert(res.overflowSheet <= 1, `${label}: #historySheet horizontal overflow ${res.overflowSheet}px`);
  assert(res.clearHeight >= 44 && res.clearWidth >= 44, `${label}: #historyBotFilterClear tap target ${res.clearWidth}x${res.clearHeight}`);
  assert(
    res.clearTapHighlight === "rgba(0, 0, 0, 0)" || res.clearTapHighlight === "transparent",
    `${label}: tap highlight not transparent (${res.clearTapHighlight})`,
  );
  if (label === "eight" || label === "terminal") {
    assert.equal(res.barRadius, "0px", `${label}: barRadius must be 0px`);
    assert.equal(res.clearRadius, "0px", `${label}: clearRadius must be 0px`);
    assert.equal(res.gripRadius, "0px", `${label}: gripRadius must be 0px`);
  }
  return { minContrast: res.minContrast, worst: res.worst };
}

async function selectBotFilter(page: Page, botName: string): Promise<void> {
  await page.locator(`[data-testid="bot-led-${botName}"]`).tap();
  await page.waitForSelector("#agentDialog[open] #agentQueue:not([disabled])");
  await page.locator("#agentQueue").tap();
  await page.waitForFunction(() => !(document.getElementById("agentDialog") as HTMLDialogElement).open);
}

async function run(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "sd-pull-hist-e2e-"));
  const histPath = join(tmp, "history.json");
  const history = buildSyntheticHistory();
  writeFileSync(histPath, JSON.stringify({ v: 1, items: history }));

  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner: bothLists(fakeOrca()),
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

  // Also start a demo-mode server for Demo mode non-regression check
  const { server: demoServer } = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true,
    liveEnabled: false,
    ssePollMs: 60_000,
    allowedHosts: buildAllowedHosts(""),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const demoUrl = `http://127.0.0.1:${demoServer.port}`;

  let browser: Browser | undefined;
  const savedShots: string[] = [];

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true });

    // =========================================================================
    // 1. Mobile 412x915 @2x — Full Touch Pull-to-Dismiss + Bot-Filtered History + Shots
    // =========================================================================
    const mobileCtx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      screen: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const page = await mobileCtx.newPage();
    page.setDefaultTimeout(12_000);
    const mockRoutes = await attachMockRoutes(page, history);
    await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #queueZero:not([hidden])");
    await setTheme(page, { scheme: "ink", mode: "dark" });

    // --- 1A. Queue Zero unfiltered vs filtered #qzHistory ---
    assert.equal(await page.locator("#qzHistory").textContent(), "回答履歴");
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row");
    assert.equal(await page.locator("#historyBotFilter").isVisible(), false, "Unfiltered open must hide bot filter bar");
    assert.equal(await page.locator("#historyList .hist-row").count(), 12, "Unfiltered open shows all 12 rows");
    await page.locator("#historyClose").tap();
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // Select AtlasBot filter (via rail -> #agentQueue) -> Queue Zero shows AtlasBot active work + "AtlasBot の回答履歴"
    await selectBotFilter(page, "AtlasBot");
    await page.waitForFunction(() => document.getElementById("qzHistory")?.textContent === "AtlasBot の回答履歴");

    // Capture Shot 01 (Dark) & Shot 02 (Light): Queue Zero with selected bot history button
    if (SAVE_SHOTS) {
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(120);
      savedShots.push(saveCleanPng("01-qz-bot-history-dark.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "light" });
      await sleep(120);
      savedShots.push(saveCleanPng("02-qz-bot-history-light.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(80);
    }

    // Tap #qzHistory while AtlasBot is selected -> opens bot-filtered history sheet!
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyBotFilter:not([hidden])");
    await page.waitForSelector("#historyList .hist-row");
    assert.equal(await page.locator("#historyBotFilterLabel").textContent(), "AtlasBot で絞り込み中");
    assert.equal(await page.locator("#historyCount").textContent(), "8 件");
    assert.equal(await page.locator("#historyList .hist-row").count(), 8, "Bot-filtered history shows only AtlasBot's 8 rows");
    const rowAgents = await page.locator("#historyList .hist-who").allTextContents();
    assert(rowAgents.every((t) => t.startsWith("AtlasBot")), `All rows must belong to AtlasBot: ${rowAgents.join(", ")}`);

    // Capture Shot 03 (Dark) & Shot 04 (Light): Bot-filtered answer history sheet
    if (SAVE_SHOTS) {
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(120);
      savedShots.push(saveCleanPng("03-history-bot-filter-dark.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "light" });
      await sleep(120);
      savedShots.push(saveCleanPng("04-history-bot-filter-light.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(80);
    }

    // Search inside filtered bot: term belonging only to BorealBot yields 0 matches with both Clear search & Show all buttons
    await page.locator("#historySearch").fill("配色トークン");
    await page.waitForSelector('[data-testid="history-nomatch-show-all"]');
    assert.equal(await page.locator("#historyCount").textContent(), "0 件");
    // 1-tap Show all broadens to all bots keeping query -> finds BorealBot's matching row!
    await page.locator('[data-testid="history-nomatch-show-all"]').tap();
    await page.waitForSelector("#historyBotFilter[hidden]", { state: "hidden" });
    assert.equal(await page.locator("#historyList .hist-row").count(), 1, "Clearing bot filter with active search reveals BorealBot match");
    assert.equal(await page.locator("#historyCount").textContent(), "1 件");

    // Reopen filtered for AtlasBot and test 1-tap header clear button (#historyBotFilterClear)
    await page.locator("#historyClose").tap();
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBotFilter:not([hidden])");
    await page.waitForSelector("#historyList .hist-row");
    assert.equal(await page.locator("#historyList .hist-row").count(), 8);
    await page.locator("#historyBotFilterClear").tap();
    await page.waitForSelector("#historyBotFilter[hidden]", { state: "hidden" });
    assert.equal(await page.locator("#historyList .hist-row").count(), 12);
    assert.equal(await page.locator("#historyCount").textContent(), "12 件");
    await page.locator("#historyClose").tap();
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // Settings -> History ignores rail filter (opens full history)
    await page.locator("#openSettings").tap();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    await page.locator("#settingsOpenHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row");
    assert.equal(await page.locator("#historyBotFilter").isVisible(), false, "Settings history must open unfiltered");
    assert.equal(await page.locator("#historyList .hist-row").count(), 12);
    await page.locator("#historyClose").tap();
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    await page.locator("#settingsClose").tap();
    await page.waitForSelector("#settingsBackdrop[hidden]", { state: "hidden" });

    // Select CedarBot (0 history records) -> emptyBot notice + 1-tap Show all
    await selectBotFilter(page, "CedarBot");
    await page.waitForFunction(() => document.getElementById("qzHistory")?.textContent === "CedarBot の回答履歴");
    await page.locator("#qzHistory").tap();
    await page.waitForSelector('[data-testid="history-empty-show-all"]');
    assert.equal(await page.locator("#historyCount").textContent(), "0 件");
    await page.locator('[data-testid="history-empty-show-all"]').tap();
    await page.waitForSelector("#historyList .hist-row");
    assert.equal(await page.locator("#historyList .hist-row").count(), 12);
    await page.locator("#historyClose").tap();
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // Switch back to AtlasBot for pull tests
    await selectBotFilter(page, "AtlasBot");
    await page.waitForFunction(() => document.getElementById("qzHistory")?.textContent === "AtlasBot の回答履歴");

    // --- 1B. Real touch downward swipe-to-dismiss on #historySheet (list + detail + text preview) ---
    const cdp = await mobileCtx.newCDPSession(page);

    // 1B-1: #historySheet .dr-grip swipe down -> closes
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row");
    const gripBox = (await page.locator("#historySheet > .dr-grip").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: gripBox.x + gripBox.width / 2, startY: gripBox.y + gripBox.height / 2, dy: 210 });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // 1B-2: #historyListView > .dr-head swipe down -> closes
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row");
    const listHeadBox = (await page.locator("#historyListView > .dr-head").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: listHeadBox.x + 70, startY: listHeadBox.y + listHeadBox.height / 2, dy: 210 });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // 1B-3: #historyListBody scrolled down -> swipe down scrolls, stays OPEN!
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row");
    const listScrollable = await page.evaluate(() => {
      const b = document.getElementById("historyListBody")!;
      b.scrollTop = 180;
      return { sh: b.scrollHeight, ch: b.clientHeight, st: b.scrollTop };
    });
    assert(listScrollable.sh > listScrollable.ch + 20, `historyListBody should be scrollable: ${JSON.stringify(listScrollable)}`);
    const listBodyBox = (await page.locator("#historyListBody").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: listBodyBox.x + listBodyBox.width / 2, startY: listBodyBox.y + 80, dy: 200 });
    await sleep(220);
    assert.equal(await page.locator("#historyBackdrop").isVisible(), true, "Scrolled list body swipe must NOT dismiss #historySheet");

    // 1B-4: #historyListBody at scrollTop === 0 -> swipe down over a row dismisses cleanly without opening detail!
    await page.evaluate(() => { document.getElementById("historyListBody")!.scrollTop = 0; });
    await cdpTouchSwipe(cdp, { startX: listBodyBox.x + listBodyBox.width / 2, startY: listBodyBox.y + 60, dy: 220 });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // 1B-5: Normal tap on first row opens #historyDetailView (non-regression)
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row-btn");
    await page.locator("#historyList .hist-row-btn").first().tap();
    await page.waitForSelector("#historyDetailView:not([hidden]) [data-testid='history-detail-markdown']");

    // Capture Shot 05 (Dark) & Shot 06 (Light): History detail sheet
    if (SAVE_SHOTS) {
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(120);
      savedShots.push(saveCleanPng("05-history-detail-dark.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "light" });
      await sleep(120);
      savedShots.push(saveCleanPng("06-history-detail-light.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(80);
    }

    // 1B-6: #historyTextPreview open inside #historyDetailView -> pull dismisses ONLY preview!
    await page.locator('#historyDetailBody [data-testid="chat-att-text"]').tap();
    await page.waitForSelector("#historyTextPreview:not([hidden])");
    await page.waitForFunction(() => (document.getElementById("historyTextBody")?.textContent ?? "").includes("Line 01:"));

    // Capture Shot 09 (Dark) & Shot 10 (Light): Plain-text preview modal
    if (SAVE_SHOTS) {
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(120);
      savedShots.push(saveCleanPng("09-text-preview-dark.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "light" });
      await sleep(120);
      savedShots.push(saveCleanPng("10-text-preview-light.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(80);
    }

    // Scrolled-down text body does NOT close #historyTextPreview
    const hTxtScroll = await page.evaluate(() => {
      const b = document.getElementById("historyTextBody")!;
      b.scrollTop = 180;
      return { sh: b.scrollHeight, ch: b.clientHeight, st: b.scrollTop };
    });
    assert(hTxtScroll.sh > hTxtScroll.ch + 20, `historyTextBody should be scrollable: ${JSON.stringify(hTxtScroll)}`);
    const hTxtBodyBox = (await page.locator("#historyTextBody").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: hTxtBodyBox.x + hTxtBodyBox.width / 2, startY: hTxtBodyBox.y + 80, dy: 200 });
    await sleep(220);
    assert.equal(await page.locator("#historyTextPreview").isVisible(), true, "Scrolled #historyTextBody swipe must keep preview open");

    // At scrollTop === 0: downward swipe on #historyTextBody closes preview ONLY, keeping #historySheet + detail open!
    await page.evaluate(() => { document.getElementById("historyTextBody")!.scrollTop = 0; });
    await cdpTouchSwipe(cdp, { startX: hTxtBodyBox.x + hTxtBodyBox.width / 2, startY: hTxtBodyBox.y + 70, dy: 220 });
    await page.waitForSelector("#historyTextPreview[hidden]", { state: "hidden" });
    assert.equal(await page.locator("#historyBackdrop").isVisible(), true, "#historySheet must remain open after dismissing text preview");
    assert.equal(await page.locator("#historyDetailView").isVisible(), true, "#historyDetailView must remain open after dismissing text preview");

    // Reopen #historyTextPreview and dismiss via .chat-text-head downward swipe
    await page.locator('#historyDetailBody [data-testid="chat-att-text"]').tap();
    await page.waitForSelector("#historyTextPreview:not([hidden])");
    const hTxtHeadBox = (await page.locator("#historyTextPreview .chat-text-head").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: hTxtHeadBox.x + 80, startY: hTxtHeadBox.y + hTxtHeadBox.height / 2, dy: 220 });
    await page.waitForSelector("#historyTextPreview[hidden]", { state: "hidden" });
    assert.equal(await page.locator("#historyDetailView").isVisible(), true, "#historyDetailView must remain open after head pull on preview");

    // 1B-7: #historyDetailBody scrolled down -> stays open; scrollTop === 0 -> closes #historyBackdrop
    const detailScroll = await page.evaluate(() => {
      const b = document.getElementById("historyDetailBody")!;
      b.scrollTop = 200;
      return { sh: b.scrollHeight, ch: b.clientHeight, st: b.scrollTop };
    });
    assert(detailScroll.sh > detailScroll.ch + 20, `historyDetailBody should be scrollable: ${JSON.stringify(detailScroll)}`);
    const detailBodyBox = (await page.locator("#historyDetailBody").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: detailBodyBox.x + detailBodyBox.width / 2, startY: detailBodyBox.y + 100, dy: 200 });
    await sleep(220);
    assert.equal(await page.locator("#historyBackdrop").isVisible(), true, "Scrolled #historyDetailBody swipe must NOT dismiss #historySheet");

    await page.evaluate(() => { document.getElementById("historyDetailBody")!.scrollTop = 0; });
    await cdpTouchSwipe(cdp, { startX: detailBodyBox.x + detailBodyBox.width / 2, startY: detailBodyBox.y + 70, dy: 230 });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // 1B-8: #historyDetailView > .hd-head swipe down -> closes #historyBackdrop
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyList .hist-row-btn");
    await page.locator("#historyList .hist-row-btn").first().tap();
    await page.waitForSelector("#historyDetailView:not([hidden])");
    const hdHeadBox = (await page.locator("#historyDetailView > .hd-head").boundingBox())!;
    // Empty space between #historyDetailBack (left) and #historyDetailClose (right)
    await cdpTouchSwipe(cdp, { startX: hdHeadBox.x + hdHeadBox.width * 0.68, startY: hdHeadBox.y + hdHeadBox.height / 2, dy: 220 });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // --- 1C. Chat: openAgentHistoryDetail onReturn + #agentSessionSheet + #chatTextPreview ---
    await page.locator("#dockChat").tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForSelector("#agentDestBtn:visible");

    // 1C-1: openAgentHistoryDetail -> downward swipe closes #historyBackdrop AND resumes #agentDialog on history view!
    await page.locator("#agentHistory").tap();
    await page.waitForSelector('#agentDialog[data-view="history"] button[data-history-id]');
    await page.locator('#agentFeed button[data-history-id]').first().tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyDetailView:not([hidden])");
    const gripBox2 = (await page.locator("#historySheet > .dr-grip").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: gripBox2.x + gripBox2.width / 2, startY: gripBox2.y + gripBox2.height / 2, dy: 220 });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    await page.waitForSelector('#agentDialog[open][data-view="history"]');
    // Return to chat messages view
    await page.locator("#agentHistoryBack").tap();
    await page.waitForSelector('#agentDialog[data-view="messages"]');

    // 1C-2: #chatTextPreview downward swipe closes preview ONLY, leaving #agentDialog open!
    await page.locator('#agentFeed [data-testid="chat-att-text"]').tap();
    await page.waitForSelector("#chatTextPreview:not([hidden])");
    await page.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("Line 01:"));

    // Scrolled down does not dismiss
    await page.evaluate(() => { document.getElementById("chatTextBody")!.scrollTop = 180; });
    const cTxtBodyBox = (await page.locator("#chatTextBody").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: cTxtBodyBox.x + cTxtBodyBox.width / 2, startY: cTxtBodyBox.y + 80, dy: 200 });
    await sleep(220);
    assert.equal(await page.locator("#chatTextPreview").isVisible(), true, "Scrolled #chatTextBody must not dismiss preview");

    // At scrollTop === 0 -> dismisses #chatTextPreview ONLY
    await page.evaluate(() => { document.getElementById("chatTextBody")!.scrollTop = 0; });
    await cdpTouchSwipe(cdp, { startX: cTxtBodyBox.x + cTxtBodyBox.width / 2, startY: cTxtBodyBox.y + 70, dy: 220 });
    await page.waitForSelector("#chatTextPreview[hidden]", { state: "hidden" });
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true, "#agentDialog must stay open");

    // Reopen #chatTextPreview and dismiss via .chat-text-head
    await page.locator('#agentFeed [data-testid="chat-att-text"]').tap();
    await page.waitForSelector("#chatTextPreview:not([hidden])");
    const cTxtHeadBox = (await page.locator("#chatTextPreview .chat-text-head").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: cTxtHeadBox.x + 80, startY: cTxtHeadBox.y + cTxtHeadBox.height / 2, dy: 220 });
    await page.waitForSelector("#chatTextPreview[hidden]", { state: "hidden" });
    assert.equal(await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open), true, "#agentDialog must stay open after preview head pull");

    // 1C-3: #agentSessionSheet downward swipe-to-dismiss + normal tap + long-press popover non-regression
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");

    // Capture Shot 07 (Dark) & Shot 08 (Light): Conversation switcher sheet
    if (SAVE_SHOTS) {
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(120);
      savedShots.push(saveCleanPng("07-session-switcher-dark.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "light" });
      await sleep(120);
      savedShots.push(saveCleanPng("08-session-switcher-light.png", await page.screenshot()));
      await setTheme(page, { scheme: "ink", mode: "dark" });
      await sleep(80);
    }

    // Verify .cs-label ("新しい順") never overlaps the next .cs-row when list overflows (20 channels)
    const labelOverlap = await page.evaluate(() => {
      const label = document.querySelector<HTMLElement>("#agentSessionList .cs-label");
      const next = label?.nextElementSibling as HTMLElement | null;
      if (!label || !next) return null;
      const lr = label.getBoundingClientRect();
      const nr = next.getBoundingClientRect();
      return { labelH: lr.height, overlap: lr.bottom - nr.top };
    });
    assert(labelOverlap && labelOverlap.labelH >= 20 && labelOverlap.overlap <= 1, `cs-label must not shrink or overlap: ${JSON.stringify(labelOverlap)}`);

    // Pull .cs-grab -> closes #agentSessionSheet
    const csGrabBox = (await page.locator("#agentSessionSheet > .cs-grab").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: csGrabBox.x + csGrabBox.width / 2, startY: csGrabBox.y + csGrabBox.height / 2, dy: 220 });
    await page.waitForFunction(() => !(document.getElementById("agentSessionSheet") as HTMLDialogElement).open);

    // Pull .cs-head -> closes #agentSessionSheet
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    const csHeadBox = (await page.locator("#agentSessionSheet > .cs-head").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: csHeadBox.x + 80, startY: csHeadBox.y + csHeadBox.height / 2, dy: 220 });
    await page.waitForFunction(() => !(document.getElementById("agentSessionSheet") as HTMLDialogElement).open);

    // Scrolled #agentSessionList -> swipe down does NOT close sheet
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    const csScroll = await page.evaluate(() => {
      const l = document.getElementById("agentSessionList")!;
      l.scrollTop = 180;
      return { sh: l.scrollHeight, ch: l.clientHeight, st: l.scrollTop };
    });
    assert(csScroll.sh > csScroll.ch + 20, `agentSessionList should be scrollable: ${JSON.stringify(csScroll)}`);
    const csListBox = (await page.locator("#agentSessionList").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: csListBox.x + csListBox.width / 2, startY: csListBox.y + 80, dy: 200 });
    await sleep(220);
    assert.equal(await page.evaluate(() => (document.getElementById("agentSessionSheet") as HTMLDialogElement).open), true, "Scrolled #agentSessionList must stay open");

    // At scrollTop === 0 -> swipe down over a row closes #agentSessionSheet WITHOUT switching selected channel
    const keyBeforePull = await page.locator("#agentDestBtn").getAttribute("data-channel-key");
    await page.evaluate(() => { document.getElementById("agentSessionList")!.scrollTop = 0; });
    await cdpTouchSwipe(cdp, { startX: csListBox.x + csListBox.width / 2, startY: csListBox.y + 60, dy: 220 });
    await page.waitForFunction(() => !(document.getElementById("agentSessionSheet") as HTMLDialogElement).open);
    assert.equal(await page.locator("#agentDestBtn").getAttribute("data-channel-key"), keyBeforePull, "Pull-to-dismiss must not select a row");

    // Long-press on a row opens popover; while popover is open, pull does NOT dismiss sheet
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    const row2Box = (await page.locator('#agentSessionList .cs-row').nth(2).boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: Math.round(row2Box.x + 80), y: Math.round(row2Box.y + row2Box.height / 2), id: 2 }],
    });
    await sleep(520);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForSelector('[data-testid="session-title-popover"]');
    const csHeadBox2 = (await page.locator("#agentSessionSheet > .cs-head").boundingBox())!;
    await cdpTouchSwipe(cdp, { startX: csHeadBox2.x + 80, startY: csHeadBox2.y + csHeadBox2.height / 2, dy: 220 });
    await sleep(220);
    assert.equal(await page.evaluate(() => (document.getElementById("agentSessionSheet") as HTMLDialogElement).open), true, "Sheet must not dismiss while long-press popover is open");
    await page.locator('[data-testid="session-title-dim"]').tap({ position: { x: 12, y: 12 } });
    await page.waitForSelector('[data-testid="session-title-popover"]', { state: "hidden" });

    // Normal tap on row switches channel (enable POLL_ACTIVE_MS=3000ms for [P1-1a] mid-pull poll check)
    mockRoutes.setActivePoll(true);
    const targetRow = page.locator(`#agentSessionList .cs-row[data-channel-key="${CH_KEYS[2]}"]`);
    await targetRow.tap();
    await page.waitForFunction(() => !(document.getElementById("agentSessionSheet") as HTMLDialogElement).open);
    await page.waitForFunction((k) => document.getElementById("agentDestBtn")?.dataset.channelKey === k, CH_KEYS[2]);

    // --- 1C-4: R1 Audit Regression Tests (Real CDP Touch on 412x915) ---

    // [P1-1a] #agentSessionSheet mid-pull background polling (paintSheet()) must defer DOM replacement,
    // clear translate & pulling cleanly on release, flush the polled update, and keep 520ms long-press working!
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    const p1KeyBefore = await page.locator("#agentDestBtn").getAttribute("data-channel-key");
    const p1RowBox = (await page.locator("#agentSessionList .cs-row").nth(1).boundingBox())!;
    const p1X = Math.round(p1RowBox.x + p1RowBox.width / 2);
    const p1Y = Math.round(p1RowBox.y + p1RowBox.height / 2);

    const pollBefore = mockRoutes.getThreadPollCount();
    const polledSnippet = "R1ポーリング更新済みスニペット";
    mockRoutes.setPollSnippet(polledSnippet);

    // Start pulling down slowly to dy=46px (sub-threshold snap-back) and hold while a real background poll runs
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: p1X, y: p1Y, id: 1 }],
    });
    for (let i = 1; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: p1X, y: Math.round(p1Y + (46 * i) / 6), id: 1 }],
      });
      await sleep(35);
    }
    const midPullState = await page.evaluate(() => {
      const s = document.getElementById("agentSessionSheet")!;
      (window as unknown as { __r1TrackedRow?: Element | null }).__r1TrackedRow =
        document.querySelectorAll("#agentSessionList .cs-row")[1] ?? null;
      return { pulling: s.dataset.pulling ?? null, translate: s.style.translate };
    });
    assert.equal(midPullState.pulling, "1", "[P1-1a] sheet must be actively pulling");
    assert(midPullState.translate.includes("46px"), `[P1-1a] unexpected mid-pull translate: ${midPullState.translate}`);

    // Wait for a genuine background /api/agent/thread poll to complete while finger is still held down
    const pollWaitStart = Date.now();
    while (mockRoutes.getThreadPollCount() <= pollBefore && Date.now() - pollWaitStart < 6000) {
      await sleep(100);
    }
    assert(mockRoutes.getThreadPollCount() > pollBefore, "[P1-1a] real background thread poll must fire mid-pull");
    await sleep(80);
    const duringPoll = await page.evaluate(() => {
      const s = document.getElementById("agentSessionSheet")!;
      const tracked = (window as unknown as { __r1TrackedRow?: Element | null }).__r1TrackedRow;
      return {
        pulling: s.dataset.pulling ?? null,
        rowStillConnected: Boolean(tracked && tracked.isConnected),
      };
    });
    assert.equal(duringPoll.pulling, "1", "[P1-1a] pulling must stay active during poll");
    assert.equal(duringPoll.rowStillConnected, true, "[P1-1a] paintSheet() must defer DOM replacement while pulling='1'");

    // Release sub-threshold pull -> translate & pulling clear, deferred poll flushes into DOM
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(320);
    const afterSnap = await page.evaluate(() => {
      const s = document.getElementById("agentSessionSheet") as HTMLDialogElement;
      return {
        open: s.open,
        pulling: s.dataset.pulling ?? null,
        translate: s.style.translate,
        listText: document.getElementById("agentSessionList")?.textContent ?? "",
      };
    });
    assert.equal(afterSnap.open, true, "[P1-1a] sub-threshold release should snap back without closing");
    assert.equal(afterSnap.pulling, null, "[P1-1a] pulling must be cleared after release");
    assert.equal(afterSnap.translate, "", "[P1-1a] translate must be cleared after release");
    assert(afterSnap.listText.includes(polledSnippet), "[P1-1a] deferred paintSheet() must flush after pull ends");
    mockRoutes.setActivePoll(false);
    mockRoutes.setPollSnippet(null);

    // Immediately long-press (520ms) a .cs-row -> popover opens cleanly and does NOT accidentally switch channel
    const lpRowBox = (await page.locator("#agentSessionList .cs-row").nth(1).boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: Math.round(lpRowBox.x + 80), y: Math.round(lpRowBox.y + lpRowBox.height / 2), id: 3 }],
    });
    await sleep(520);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForSelector('[data-testid="session-title-popover"]');
    assert.equal(
      await page.locator("#agentDestBtn").getAttribute("data-channel-key"),
      p1KeyBefore,
      "[P1-1a] long-press after mid-pull poll must NOT accidentally switch channel",
    );
    await page.locator('[data-testid="session-title-dim"]').tap({ position: { x: 12, y: 12 } });
    await page.waitForSelector('[data-testid="session-title-popover"]', { state: "hidden" });

    // [P1-1b] Forced DOM replaceChildren() mid-pull on #agentSessionList (detaching startTarget directly)
    const p1bBox = (await page.locator("#agentSessionList .cs-row").nth(1).boundingBox())!;
    const p1bX = Math.round(p1bBox.x + p1bBox.width / 2);
    const p1bY = Math.round(p1bBox.y + p1bBox.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p1bX, y: p1bY, id: 1 }] });
    for (let i = 1; i <= 5; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: p1bX, y: Math.round(p1bY + (70 * i) / 5), id: 1 }],
      });
      await sleep(14);
    }
    await page.evaluate(() => {
      const list = document.getElementById("agentSessionList")!;
      const clones = Array.from(list.children).map((el) => el.cloneNode(true));
      list.replaceChildren(...clones);
    });
    for (let i = 1; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: p1bX, y: Math.round(p1bY + 70 + (150 * i) / 6), id: 1 }],
      });
      await sleep(14);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForFunction(() => !(document.getElementById("agentSessionSheet") as HTMLDialogElement).open);
    const afterDetachClose = await page.evaluate(() => {
      const s = document.getElementById("agentSessionSheet")!;
      return { pulling: s.dataset.pulling ?? null, translate: s.style.translate };
    });
    assert.equal(afterDetachClose.pulling, null, "[P1-1b] pulling must clear after detached-target swipe dismiss");
    assert.equal(afterDetachClose.translate, "", "[P1-1b] translate must clear after detached-target swipe dismiss");

    // [P2-1] Second-finger static tap (touchStart -> touchEnd, NO touchMove) while finger 1 holds dy=170px
    // on #agentSessionList must NOT false-dismiss; sheet resets cleanly and remains operable!
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    const p2Box = (await page.locator("#agentSessionList .cs-row").nth(1).boundingBox())!;
    const p2X = Math.round(p2Box.x + p2Box.width / 2);
    const p2Y = Math.round(p2Box.y + p2Box.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p2X, y: p2Y, id: 1 }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: p2X, y: Math.round(p2Y + (170 * i) / 8), id: 1 }],
      });
      await sleep(14);
    }
    // Finger 2 static tap without any touchMove
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [
        { x: p2X, y: p2Y + 170, id: 1 },
        { x: p2X + 64, y: p2Y + 170, id: 2 },
      ],
    });
    await sleep(40);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [{ x: p2X, y: p2Y + 170, id: 1 }],
    });
    await sleep(80);
    const p2Mid = await page.evaluate(() => {
      const s = document.getElementById("agentSessionSheet") as HTMLDialogElement;
      return { open: s.open, pulling: s.dataset.pulling ?? null, translate: s.style.translate };
    });
    assert.equal(p2Mid.open, true, "[P2-1] 2nd-finger static tap must NOT dismiss #agentSessionSheet");
    assert.equal(p2Mid.pulling, null, "[P2-1] 2nd-finger touch must clear pulling immediately");
    assert.equal(p2Mid.translate, "", "[P2-1] 2nd-finger touch must clear translate immediately");
    // Release finger 1 -> still open & clean
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(80);
    assert.equal(
      await page.evaluate(() => (document.getElementById("agentSessionSheet") as HTMLDialogElement).open),
      true,
      "[P2-1] releasing finger 1 after multitouch cancel must keep sheet open",
    );

    // [P1-2a] #agentSessionList sub-threshold partial swipe followed +80ms later by real CDP tap on .cs-row
    const p12SessionRowBox = (await page.locator(`#agentSessionList .cs-row[data-channel-key="${CH_KEYS[1]}"]`).boundingBox())!;
    await cdpTouchSwipe(cdp, {
      startX: p12SessionRowBox.x + p12SessionRowBox.width / 2,
      startY: p12SessionRowBox.y + p12SessionRowBox.height / 2,
      dy: 34,
      steps: 10,
      stepDelayMs: 32,
    });
    await sleep(80);
    await cdpTouchTap(cdp, p12SessionRowBox.x + p12SessionRowBox.width / 2, p12SessionRowBox.y + p12SessionRowBox.height / 2, 4);
    await page.waitForFunction(() => !(document.getElementById("agentSessionSheet") as HTMLDialogElement).open);
    await page.waitForFunction((k) => document.getElementById("agentDestBtn")?.dataset.channelKey === k, CH_KEYS[1]);

    await page.locator("#agentClose").tap();
    await page.waitForFunction(() => !(document.getElementById("agentDialog") as HTMLDialogElement).open);

    // [P1-1c] #historyListBody mid-pull replaceChildren() must still complete swipe and clear translate/pulling
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row-btn");
    const hRowBox = (await page.locator("#historyList .hist-row-btn").first().boundingBox())!;
    const hX = Math.round(hRowBox.x + hRowBox.width / 2);
    const hY = Math.round(hRowBox.y + hRowBox.height / 2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: hX, y: hY, id: 1 }] });
    for (let i = 1; i <= 5; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: hX, y: Math.round(hY + (70 * i) / 5), id: 1 }],
      });
      await sleep(14);
    }
    await page.evaluate(() => {
      const list = document.getElementById("historyList")!;
      const clones = Array.from(list.children).map((el) => el.cloneNode(true));
      list.replaceChildren(...clones);
    });
    for (let i = 1; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: hX, y: Math.round(hY + 70 + (150 * i) / 6), id: 1 }],
      });
      await sleep(14);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    const hAfterDetach = await page.evaluate(() => {
      const s = document.getElementById("historySheet")!;
      return { pulling: s.dataset.pulling ?? null, translate: s.style.translate };
    });
    assert.equal(hAfterDetach.pulling, null, "[P1-1c] #historySheet pulling must clear after detached-target swipe");
    assert.equal(hAfterDetach.translate, "", "[P1-1c] #historySheet translate must clear after detached-target swipe");

    // [P1-2b] #historyListBody partial swipe +80ms real CDP tap on .hist-row-btn -> immediately opens detail!
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBackdrop:not([hidden]) #historyList .hist-row-btn");
    const hListRowBox = (await page.locator("#historyList .hist-row-btn").first().boundingBox())!;
    await cdpTouchSwipe(cdp, {
      startX: hListRowBox.x + hListRowBox.width / 2,
      startY: hListRowBox.y + hListRowBox.height / 2,
      dy: 34,
      steps: 10,
      stepDelayMs: 32,
    });
    await sleep(80);
    await cdpTouchTap(cdp, hListRowBox.x + hListRowBox.width / 2, hListRowBox.y + hListRowBox.height / 2, 5);
    await page.waitForSelector("#historyDetailView:not([hidden]) [data-testid='history-detail-markdown']");

    // [P1-2c] #historyDetailBody partial swipe +80ms real CDP tap on [data-testid="chat-att-text"] -> immediately opens preview!
    const hDetailMdBox = (await page.locator("#historyDetailBody [data-testid='history-detail-markdown']").boundingBox())!;
    const hChipBox = (await page.locator('#historyDetailBody [data-testid="chat-att-text"]').boundingBox())!;
    await cdpTouchSwipe(cdp, {
      startX: hDetailMdBox.x + hDetailMdBox.width / 2,
      startY: Math.min(hDetailMdBox.y + 30, hDetailMdBox.y + hDetailMdBox.height / 2),
      dy: 34,
      steps: 10,
      stepDelayMs: 32,
    });
    await sleep(80);
    await cdpTouchTap(cdp, hChipBox.x + hChipBox.width / 2, hChipBox.y + hChipBox.height / 2, 6);
    await page.waitForSelector("#historyTextPreview:not([hidden])");
    await page.locator("#historyTextClose").tap();
    await page.waitForSelector("#historyTextPreview[hidden]", { state: "hidden" });
    await page.locator("#historyDetailClose").tap();
    await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });

    // --- 1D. English locale verification ---
    await page.evaluate(() => {
      localStorage.setItem("swipedeck.lang", "en");
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #queueZero:not([hidden])");
    await selectBotFilter(page, "AtlasBot");
    await page.waitForFunction(() => document.getElementById("qzHistory")?.textContent === "AtlasBot history");
    await page.locator("#qzHistory").tap();
    await page.waitForSelector("#historyBotFilter:not([hidden])");
    assert.equal(await page.locator("#historyBotFilterLabel").textContent(), "Filtered by AtlasBot");
    assert.equal((await page.locator("#historyBotFilterClear").textContent())?.trim(), "Show all");
    await page.locator("#historyClose").tap();
    await page.evaluate(() => {
      localStorage.setItem("swipedeck.lang", "ja");
    });

    await mobileCtx.close();

    // =========================================================================
    // 2. All 26 Themes WCAG AA Contrast + 0px Overflow across 360 / 393 / 412 / 1440px
    // =========================================================================
    const auditCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const auditPage = await auditCtx.newPage();
    auditPage.setDefaultTimeout(12_000);
    await attachMockRoutes(auditPage, history);
    await auditPage.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
    await auditPage.waitForSelector("body[data-ready] #queueZero:not([hidden])");
    await selectBotFilter(auditPage, "AtlasBot");
    await auditPage.locator("#qzHistory").tap();
    await auditPage.waitForSelector("#historyBotFilter:not([hidden])");

    const presets = ["smoke", "sage", "cobalt", "sand", "plum", "ink"] as const;
    let auditedThemes = 0;
    let worstContrast = 99;
    let worstDetail = "";
    for (const scheme of presets) {
      for (const mode of ["light", "dark"] as const) {
        await setTheme(auditPage, { scheme, mode });
        const r = await auditThemeContrastAndLayout(auditPage, `${scheme}-${mode}`);
        if (r.minContrast < worstContrast) {
          worstContrast = r.minContrast;
          worstDetail = `${scheme}-${mode}: ${r.worst}`;
        }
        auditedThemes++;
      }
    }
    const legacyDesigns: Array<{ id: string; mode: "light" | "dark" }> = [
      { id: "eight", mode: "dark" },
      { id: "terminal", mode: "dark" },
      { id: "night", mode: "dark" },
      { id: "marine", mode: "dark" },
      { id: "stack", mode: "light" },
      { id: "onair", mode: "light" },
      { id: "mist", mode: "dark" },
      { id: "dawn", mode: "light" },
      { id: "carbon", mode: "dark" },
      { id: "sky", mode: "dark" },
      { id: "halo", mode: "dark" },
      { id: "daily", mode: "light" },
      { id: "bloom", mode: "light" },
      { id: "porcelain", mode: "light" },
    ];
    for (const d of legacyDesigns) {
      await setTheme(auditPage, { scheme: "ink", mode: d.mode, design: d.id });
      const r = await auditThemeContrastAndLayout(auditPage, d.id);
      if (r.minContrast < worstContrast) {
        worstContrast = r.minContrast;
        worstDetail = `${d.id}: ${r.worst}`;
      }
      auditedThemes++;
    }
    assert.equal(auditedThemes, 26, `Expected 26 audited themes, got ${auditedThemes}`);

    // Overflow check across 360 / 393 / 412 / 1440px (both #historySheet bot filter & Queue Zero button)
    await setTheme(auditPage, { scheme: "ink", mode: "dark" });
    for (const width of [360, 393, 412, 1440]) {
      await auditPage.setViewportSize({ width, height: width === 1440 ? 900 : 852 });
      await sleep(80);
      const ovSheet = await auditPage.evaluate(() => ({
        page: document.documentElement.scrollWidth - window.innerWidth,
        sheet: document.getElementById("historySheet")!.scrollWidth - document.getElementById("historySheet")!.clientWidth,
        gripVisible: getComputedStyle(document.querySelector("#historySheet > .dr-grip")!).display !== "none",
        txtGripVisible: getComputedStyle(document.querySelector("#chatTextPreview .chat-text-grip")!).display !== "none",
      }));
      assert(ovSheet.page <= 0, `width=${width}: page overflow ${ovSheet.page}px`);
      assert(ovSheet.sheet <= 1, `width=${width}: historySheet overflow ${ovSheet.sheet}px`);
      if (width >= 900) {
        assert.equal(ovSheet.gripVisible, false, "Desktop >= 900px must hide .dr-grip");
        assert.equal(ovSheet.txtGripVisible, false, "Desktop >= 900px must hide .chat-text-grip");
      } else {
        assert.equal(ovSheet.gripVisible, true, `Mobile ${width}px must show .dr-grip`);
        assert.equal(ovSheet.txtGripVisible, true, `Mobile ${width}px must show .chat-text-grip`);
      }
    }

    // Desktop 1440px: dragging vertically inside #chatTextBody does NOT dismiss #chatTextPreview (preserves text selection)
    await auditPage.locator("#historyClose").click();
    await auditPage.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    await auditPage.locator("#dockChat").click();
    await auditPage.waitForSelector("#agentDialog[open]");
    await auditPage.locator('#agentFeed [data-testid="chat-att-text"]').click();
    await auditPage.waitForSelector("#chatTextPreview:not([hidden])");
    const deskTxtBox = (await auditPage.locator("#chatTextBody").boundingBox())!;
    await auditPage.mouse.move(deskTxtBox.x + 80, deskTxtBox.y + 40);
    await auditPage.mouse.down();
    await auditPage.mouse.move(deskTxtBox.x + 80, deskTxtBox.y + 240, { steps: 10 });
    await auditPage.mouse.up();
    await sleep(160);
    assert.equal(await auditPage.locator("#chatTextPreview").isVisible(), true, "Desktop drag on #chatTextBody must NOT dismiss preview");
    await auditCtx.close();

    // =========================================================================
    // 3. Demo mode (On Air) non-regression
    // =========================================================================
    const demoCtx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const demoPage = await demoCtx.newPage();
    demoPage.setDefaultTimeout(12_000);
    await demoPage.goto(demoUrl + "/", { waitUntil: "domcontentloaded" });
    await demoPage.waitForSelector("body[data-ready]");
    await demoPage.locator("#openSettings").tap();
    await demoPage.waitForSelector("#settingsBackdrop:not([hidden])");
    await demoPage.locator("#settingsOpenHistory").tap();
    await demoPage.waitForSelector("#historyBackdrop:not([hidden])");
    assert.equal(await demoPage.locator("#historyBotFilter").isVisible(), false, "Demo mode history opens cleanly without bot filter");
    const demoGrip = (await demoPage.locator("#historySheet > .dr-grip").boundingBox())!;
    const demoCdp = await demoCtx.newCDPSession(demoPage);
    await cdpTouchSwipe(demoCdp, { startX: demoGrip.x + demoGrip.width / 2, startY: demoGrip.y + demoGrip.height / 2, dy: 220 });
    await demoPage.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
    await demoCtx.close();

    console.log(
      JSON.stringify({
        ok: true,
        auditedThemes,
        worstContrast: Number(worstContrast.toFixed(2)),
        worstDetail,
        shotsCount: savedShots.length,
        shots: savedShots,
      }),
    );
  } finally {
    await browser?.close();
    server.stop(true);
    demoServer.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await run();
