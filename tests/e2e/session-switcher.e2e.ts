// E2E verification for Option 1 + Destination Bar conversation switcher (Item #446).
// Strictly synthetic dummy data, zero real Orca calls, zero external paths or names.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { ChatChannel, ChatMessage } from "../../src/shared/agent-chat";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const CAPTURE_DIR = process.env.SWIPEDECK_SWITCHER_SHOTS || "";
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true });

const AGENT = "AtlasBot";
const NOW = new Date(2026, 5, 15, 17, 51, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const KEY = {
  main: "11111111111111111111111111111101",
  home: "11111111111111111111111111111102",
  unreadA: "11111111111111111111111111111103",
  ci404: "11111111111111111111111111111104",
  design: "11111111111111111111111111111105",
  unreadB: "11111111111111111111111111111106",
  portal: "11111111111111111111111111111107",
  survey: "11111111111111111111111111111108",
  closed1: "11111111111111111111111111111109",
} as const;

const BASE_CHANNELS: ChatChannel[] = [
  {
    key: KEY.main,
    source: "orca",
    title: "SWIPEDECK",
    state: "open",
    lastActivityAt: NOW - 2 * MIN,
    lastSnippet: "会話切り替え画面の案を確認しています。もう少しです",
    working: true,
  },
  {
    key: KEY.home,
    source: "orca",
    title: "Home",
    home: true,
    state: "open",
    lastActivityAt: NOW - 26 * HOUR,
    lastSnippet: "了解です。今日の予定は3件です",
  },
  {
    key: KEY.unreadA,
    source: "orca",
    title: "レビュー承認にもとづく、作業チャットの移行と設定確認の長いタイトルです",
    state: "open",
    lastActivityAt: NOW - 5 * MIN,
    lastSnippet: "古いチャットの履歴も移し終えました。確認をお願いします",
  },
  {
    key: KEY.ci404,
    source: "orca",
    title: "AtlasBot: sample-repo 条件付き GitHub Actions 自動マージ構築（Item #404）",
    state: "open",
    lastActivityAt: NOW - 18 * MIN,
    lastSnippet: "CI を待っています。通れば自動でマージされます",
    working: true,
  },
  {
    key: KEY.design,
    source: "orca",
    title: "HTML・PDF 選択式レイアウトテンプレート設計・構築ガイド",
    state: "open",
    lastActivityAt: NOW - 64 * MIN,
    lastSnippet: "PDF 書き出しのテンプレートを3つ足しました",
  },
  {
    key: KEY.unreadB,
    source: "orca",
    title: "shop.example: 管理画面（v2 ブロック構成）技術設計・実装計画",
    state: "open",
    lastActivityAt: NOW - 3 * HOUR,
    lastSnippet: "設計で2点だけ決めてほしいです",
  },
  {
    key: KEY.portal,
    source: "orca",
    title: "shop.example: 現行レイアウト継承・問い合わせ導線アップデート実装（Item #310）",
    state: "open",
    lastActivityAt: NOW - 20 * HOUR,
    lastSnippet: "ステージングに出しました。導線を2か所に増やしています",
  },
  {
    key: KEY.survey,
    source: "orca",
    title: "長文一括回答フォームの共通テンプレート化（Item #377）",
    state: "open",
    lastActivityAt: NOW - 3 * DAY,
    lastSnippet: "共通モジュールにまとめ終わりました",
  },
  {
    key: KEY.closed1,
    source: "orca",
    title: "【取り消し済み】移行リハーサル失敗ログ",
    state: "offline",
    closed: true,
    lastActivityAt: NOW - 4 * DAY,
    lastSnippet: "この会話は取り消しました",
  },
];

const mkMsg = (id: string, role: "owner" | "agent", text: string, minAgo: number): ChatMessage => ({
  id,
  role,
  text,
  at: NOW - minAgo * MIN,
  status: "received",
});

const MESSAGES_BY_KEY: Record<string, ChatMessage[]> = {
  [KEY.main]: [
    mkMsg("m-main-1", "owner", "会話の切り替え画面、実際の画面を想定した確認をお願いできる？", 40),
    mkMsg("m-main-2", "agent", "対応します。ふだんの画面 → 一覧を開く → 切り替えた後、の順で確認します。", 38),
    mkMsg("m-main-3", "owner", "スマホで見やすいように、全画面サイズで確認したい。", 12),
    mkMsg("m-main-4", "agent", "了解です。会話切り替え画面の案を確認しています。もう少しです。", 2),
  ],
  [KEY.ci404]: [
    mkMsg("m-ci-1", "owner", "自動マージの設定、どこまで進んだ？", 70),
    mkMsg("m-ci-2", "agent", "条件付きの自動マージを組みました。指定ラベルが付いていて、CI が全部通った PR だけをマージします。", 66),
    mkMsg("m-ci-3", "owner", "了解。テスト用の PR で一度試してみて。", 30),
    mkMsg("m-ci-4", "agent", "テスト用の PR を作りました。CI を待っています。通れば自動でマージされます。", 18),
  ],
  [KEY.unreadA]: [
    mkMsg("m-ua-1", "owner", "作業チャットの移行、承認します。進めてください。", 50),
    mkMsg("m-ua-2", "agent", "承知しました。新しい作業チャットを用意して、設定を移します。", 48),
    mkMsg("m-ua-3", "agent", "移行先の作業チャットを用意しました。", 7),
    mkMsg("m-ua-4", "agent", "古いチャットの履歴も移し終えました。確認をお願いします。", 5),
  ],
  [KEY.unreadB]: [
    mkMsg("m-ub-1", "owner", "管理画面の構成案ができたら見せてください。", 210),
    mkMsg("m-ub-2", "agent", "設計で2点だけ決めてほしいです。メニュー幅と検索欄の位置を確認お願いします。", 180),
  ],
  [KEY.home]: [
    mkMsg("m-home-1", "owner", "今日の予定を教えて。", 26 * 60 + 2),
    mkMsg("m-home-2", "agent", "了解です。今日の予定は3件です。", 26 * 60),
  ],
  [KEY.closed1]: [
    mkMsg("m-cl-1", "owner", "移行リハーサルの結果はどうだった？", 4 * 24 * 60 + 10),
    mkMsg("m-cl-2", "agent", "この会話は取り消しました。", 4 * 24 * 60),
  ],
};

function makeMockState(includeClosed = true) {
  let current: string = KEY.main;
  const unread: Record<string, number> = {
    [KEY.unreadA]: 2,
    [KEY.unreadB]: 1,
  };
  const channels = () => (includeClosed ? BASE_CHANNELS : BASE_CHANNELS.filter((c) => !c.closed));
  const unreadSummary = () => {
    const byChannel: Record<string, { unreadCount: number; latestAt: number }> = {};
    const unreadKeys: string[] = [];
    let totalUnread = 0;
    for (const c of channels()) {
      const n = unread[c.key] ?? 0;
      if (n > 0) {
        byChannel[c.key] = { unreadCount: n, latestAt: c.lastActivityAt ?? NOW };
        unreadKeys.push(c.key);
        totalUnread += n;
      }
    }
    unreadKeys.sort((a, b) => (byChannel[b]!.latestAt - byChannel[a]!.latestAt) || a.localeCompare(b));
    return {
      ok: true as const,
      totalUnread,
      byAgent: unreadKeys.length
        ? {
            [AGENT]: {
              unreadCount: totalUnread,
              unreadChannels: unreadKeys,
              latestChannelKey: unreadKeys[0]!,
              latestAt: byChannel[unreadKeys[0]!]!.latestAt,
            },
          }
        : {},
      byChannel,
      latest: unreadKeys.length
        ? { agent: AGENT, channelKey: unreadKeys[0]!, at: byChannel[unreadKeys[0]!]!.latestAt }
        : null,
    };
  };
  return {
    getCurrent: () => current,
    setCurrent: (k: string) => {
      current = k;
    },
    markRead: (k: string) => {
      delete unread[k];
    },
    channels,
    unreadSummary,
  };
}

async function attachMockRoutes(page: Page, state: ReturnType<typeof makeMockState>) {
  await page.route("**/api/agent/thread", async (route) => {
    const reqBody = (route.request().postDataJSON?.() ?? {}) as { channel?: string; markRead?: boolean };
    const next = reqBody.channel || state.getCurrent();
    state.setCurrent(next);
    if (reqBody.markRead !== false) state.markRead(next);
    const list = state.channels();
    const cur = list.find((c) => c.key === next);
    await route.fulfill({
      json: {
        ok: true,
        agent: AGENT,
        selected: next,
        channels: list,
        messages: MESSAGES_BY_KEY[next] ?? [],
        history: [],
        working: Boolean(cur?.working),
      },
    });
  });
  await page.route("**/api/agent/unread*", async (route) => {
    await route.fulfill({ json: state.unreadSummary() });
  });
  await page.route("**/api/agent/read", async (route) => {
    const reqBody = (route.request().postDataJSON?.() ?? {}) as { channelKey?: string };
    if (reqBody.channelKey) state.markRead(reqBody.channelKey);
    await route.fulfill({ json: { ok: true, channelKey: reqBody.channelKey ?? "", readAt: NOW, unread: state.unreadSummary() } });
  });
}

async function auditCurrentTheme(page: Page, label: string) {
  const res = await page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const cvs = document.createElement("canvas");
    cvs.width = 1;
    cvs.height = 1;
    const ctx2d = cvs.getContext("2d", { willReadFrequently: true })!;
    const parseColor = (raw: string): RGBA => {
      if (!raw || raw === "transparent" || raw === "rgba(0, 0, 0, 0)") return [0, 0, 0, 0];
      ctx2d.clearRect(0, 0, 1, 1);
      ctx2d.fillStyle = "rgba(0, 0, 0, 0)";
      ctx2d.fillStyle = raw;
      ctx2d.fillRect(0, 0, 1, 1);
      const d = ctx2d.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: RGBA, bg: RGBA): RGBA => {
      const a = fg[3] + bg[3] * (1 - fg[3]);
      if (a <= 0) return [0, 0, 0, 0];
      return [
        (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
        (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
        (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
        a,
      ];
    };
    const resolveBg = (el: Element): RGBA => {
      const chain: Element[] = [];
      for (let cur: Element | null = el; cur; cur = cur.parentElement) chain.push(cur);
      chain.reverse();
      let acc: RGBA = [255, 255, 255, 1];
      for (const node of chain) {
        const c = parseColor(getComputedStyle(node).backgroundColor);
        if (c[3] > 0) acc = composite(c, acc);
      }
      return acc;
    };
    const lum = ([r, g, b]: RGBA) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (el: Element): number => {
      const bg = resolveBg(el);
      const fg = composite(parseColor(getComputedStyle(el).color), bg);
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const dlg = document.getElementById("agentDialog")!;
    const sheet = document.getElementById("agentSessionSheet")!;
    const destBtn = document.getElementById("agentDestBtn")!;
    const nextBtn = document.getElementById("agentNextUnreadBtn")!;
    const closeBtn = document.getElementById("agentSessionSheetClose")!;

    const sheetBg = parseColor(getComputedStyle(sheet).backgroundColor);
    const checks: Record<string, number> = {};
    const debug: Record<string, { fg: RGBA; bg: RGBA; rawFg: string; rawBg: string }> = {};
    const checkSel = (name: string, sel: string) => {
      const el = document.querySelector(sel);
      if (el && (el as HTMLElement).offsetParent !== null) {
        const bg = resolveBg(el);
        const fg = composite(parseColor(getComputedStyle(el).color), bg);
        const ratio = Math.round(contrast(el) * 100) / 100;
        checks[name] = ratio;
        if (ratio < 4.5) debug[name] = { fg, bg, rawFg: getComputedStyle(el).color, rawBg: getComputedStyle(el.closest("#agentDialog, #agentSessionSheet")!).backgroundColor };
      }
    };
    checkSel("destLabel", "#agentDestBtn .cs-to");
    checkSel("destTitle", "#agentDestTitle");
    checkSel("destWork", "#agentDestBtn .cs-work-s");
    checkSel("nextUnread", "#agentNextUnreadBtn");
    checkSel("nextCount", "#agentNextUnreadBtn .cs-count");
    checkSel("sheetTitle", "#agentSessionSheetTitle");
    checkSel("sheetSub", "#agentSessionSheetSub");
    checkSel("rowTitle", "#agentSessionSheet .cs-row .cs-title");
    checkSel("rowSnip", "#agentSessionSheet .cs-row .cs-snip");
    checkSel("rowUnreadTime", "#agentSessionSheet .cs-row.is-unread .cs-time");
    checkSel("rowWork", "#agentSessionSheet .cs-row .cs-work");
    checkSel("rowCount", "#agentSessionSheet .cs-row .cs-count");
    checkSel("closedToggle", "#agentSessionSheet .cs-closed");

    const tapHeights: Record<string, number> = {
      destBtn: Math.round(destBtn.getBoundingClientRect().height),
      nextBtn: nextBtn.hidden ? 99 : Math.round(nextBtn.getBoundingClientRect().height),
      sheetClose: Math.round(closeBtn.getBoundingClientRect().height),
    };
    for (const r of Array.from(sheet.querySelectorAll<HTMLElement>(".cs-row"))) {
      if (r.closest("[hidden]")) continue;
      tapHeights.minRow = Math.min(tapHeights.minRow ?? 999, Math.round(r.getBoundingClientRect().height));
    }
    const closedBtn = sheet.querySelector<HTMLElement>(".cs-closed");
    if (closedBtn) tapHeights.closed = Math.round(closedBtn.getBoundingClientRect().height);

    const destTapHighlight = getComputedStyle(destBtn).getPropertyValue("-webkit-tap-highlight-color");
    const rowEl = sheet.querySelector<HTMLElement>(".cs-row")!;
    const rowTapHighlight = getComputedStyle(rowEl).getPropertyValue("-webkit-tap-highlight-color");

    return {
      overflowDoc: document.documentElement.scrollWidth - window.innerWidth,
      overflowDialog: dlg.scrollWidth - dlg.clientWidth,
      overflowSheet: sheet.scrollWidth - sheet.clientWidth,
      sheetAlpha: sheetBg[3],
      sheetRadiusTopLeft: getComputedStyle(sheet).borderTopLeftRadius,
      destRadius: getComputedStyle(destBtn).borderRadius,
      destTapHighlight,
      rowTapHighlight,
      checks,
      debug,
      tapHeights,
    };
  });

  assert.equal(res.overflowDoc, 0, `${label}: doc overflow ${res.overflowDoc}px`);
  assert.equal(res.overflowDialog, 0, `${label}: dialog overflow ${res.overflowDialog}px`);
  assert.equal(res.overflowSheet, 0, `${label}: sheet overflow ${res.overflowSheet}px`);
  assert.equal(res.sheetAlpha, 1, `${label}: sheet must be opaque (alpha=${res.sheetAlpha})`);
  assert.equal(res.destTapHighlight, "rgba(0, 0, 0, 0)", `${label}: dest tap highlight must be transparent`);
  assert.equal(res.rowTapHighlight, "rgba(0, 0, 0, 0)", `${label}: row tap highlight must be transparent`);
  for (const [k, h] of Object.entries(res.tapHeights)) {
    assert.ok(h >= 44, `${label}: tap height ${k}=${h}px < 44px`);
  }
  for (const [k, ratio] of Object.entries(res.checks)) {
    assert.ok(ratio >= 4.5, `${label}: WCAG AA contrast failed for ${k} (${ratio}:1 < 4.5:1) debug=${JSON.stringify(res.debug[k])}`);
  }
  if (label === "eight" || label === "terminal") {
    assert.equal(res.sheetRadiusTopLeft, "0px", `${label}: sharp 0px sheet corners required`);
    assert.equal(res.destRadius, "0px", `${label}: sharp 0px dest pill corners required`);
  } else {
    assert.notEqual(res.sheetRadiusTopLeft, "0px", `${label}: rounded sheet corners required`);
  }
  return res;
}

const secret = randomUUID() + randomUUID();
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  historyStorePath: null,
  inboxStorePath: null,
  inboxToken: secret,
  lexiconPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("No real Orca access allowed in session-switcher E2E");
  },
  log: () => {},
});
app.inbox!.create({
  title: "会話切り替えの確認",
  agent: AGENT,
  session: "SWIPEDECK",
  question: "会話切り替え画面の構成を確認しますか？",
  options: [{ label: "確認を進める" }, { label: "あとで見る" }],
});

const root = server.url.origin;
const browser = await chromium.launch({ executablePath, headless: true });

try {
  // -------------------------------------------------------------------------
  // 1. S1 full flow + 412px @2x Dark & Light screenshot capture (synthetic data)
  // -------------------------------------------------------------------------
  for (const mode of ["dark", "light"] as const) {
    const state = makeMockState(true);
    const ctx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      timezoneId: "Asia/Tokyo",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.clock.setFixedTime(new Date(NOW + 30_000));
    await page.addInitScript((m) => {
      localStorage.setItem("swipedeck.v2.prefs", JSON.stringify({ scheme: "cobalt", mode: m }));
      localStorage.removeItem("swipedeck.design");
    }, mode);
    await attachMockRoutes(page, state);

    await page.goto(root + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);

    // Open chat dialog
    await page.locator("#card .bot-av-card").first().tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForSelector("#agentDestBar:not([hidden])");
    await page.waitForSelector("#agentNextUnreadBtn:not([hidden])");
    await page.waitForTimeout(250);

    // Header has NO legacy <select> or #agentChannelLabel
    assert.equal(await page.locator("#agentChannel, #agentChannelLabel").count(), 0, "legacy header switcher must be removed");
    assert.equal(await page.locator("#agentDestTitle").textContent(), "SWIPEDECK");
    assert.equal(await page.locator('[data-testid="agent-dest-working"]').textContent(), "作業中");
    assert.equal(await page.locator('[data-testid="agent-next-unread-count"]').textContent(), "2");
    if (CAPTURE_DIR) {
      await page.screenshot({ path: join(CAPTURE_DIR, `S1-1-chat-${mode}.png`) });
    }

    // S1-2: Open bottom sheet
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    await page.waitForTimeout(180);
    assert.equal(await page.locator("#agentSessionSheetTitle").textContent(), "会話を切り替え");
    assert.equal(await page.locator("#agentSessionSheetSub").textContent(), `${AGENT} · 開いている会話 8 · 新着の会話 2`);

    // Verify Home is pinned first, followed by newest-first open conversations
    const rowKeys = await page.locator('#agentSessionList > [data-testid="session-row"]').evaluateAll((els) =>
      els.map((e) => (e as HTMLElement).dataset.channelKey),
    );
    assert.equal(rowKeys[0], KEY.home, "Home must be pinned first");
    assert.equal(rowKeys[1], KEY.main, "newest open conversation comes right after Home");
    assert.equal(rowKeys[2], KEY.unreadA);
    assert.equal(rowKeys[3], KEY.ci404);
    assert.equal(await page.locator('[data-testid="session-closed-toggle"]').textContent()?.then((t) => t?.includes("閉じた会話") && t?.includes("1")), true);
    assert.equal(await page.locator('[data-testid="session-closed-list"]').isHidden(), true);

    if (CAPTURE_DIR) {
      await page.screenshot({ path: join(CAPTURE_DIR, `S1-2-sheet-${mode}.png`) });
    }

    // Expand closed conversations collapsible & verify closed row is visible
    await page.locator('[data-testid="session-closed-toggle"]').tap();
    assert.equal(await page.locator('[data-testid="session-closed-toggle"]').getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator('[data-testid="session-closed-list"]').isHidden(), false);
    assert.equal(await page.locator('[data-testid="session-closed-list"] [data-testid="session-row"]').count(), 1);

    // Long-press / contextmenu full title popover verification
    const longRow = page.locator(`#agentSessionSheet [data-channel-key="${KEY.unreadA}"]`);
    await longRow.dispatchEvent("contextmenu");
    await page.waitForSelector('[data-testid="session-title-popover"]');
    assert.equal(
      await page.locator('[data-testid="session-title-full"]').textContent(),
      "レビュー承認にもとづく、作業チャットの移行と設定確認の長いタイトルです",
    );
    // Escape closes popover ONLY, leaving sheet open!
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('[data-testid="session-title-popover"]').count(), 0);
    assert.equal(await page.locator("#agentSessionSheet[open]").count(), 1);

    // S1-3: Switch to #404 working conversation
    await page.locator(`#agentSessionSheet [data-channel-key="${KEY.ci404}"]`).tap();
    await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
    await page.getByText("テスト用の PR を作りました。", { exact: false }).waitFor();
    assert.equal(await page.locator("#agentDestTitle .cs-dtag").textContent(), "#404");
    assert.equal(await page.locator('[data-testid="agent-dest-working"]').textContent(), "作業中");
    await page.waitForTimeout(180);
    if (CAPTURE_DIR) {
      await page.screenshot({ path: join(CAPTURE_DIR, `S1-3-switched-${mode}.png`) });
    }

    // S1-4: Tap "新着の会話 2 →" -> jumps to unreadA, shows "ここから新着 2件" divider, count updates to 1
    await page.locator("#agentNextUnreadBtn").tap();
    await page.waitForSelector('[data-testid="chat-new-divider"]');
    assert.equal(await page.locator('[data-testid="chat-new-divider"]').textContent(), "ここから新着 2件");
    assert.equal(await page.locator('[data-testid="agent-next-unread-count"]').textContent(), "1");
    await page.waitForTimeout(180);
    if (CAPTURE_DIR) {
      await page.screenshot({ path: join(CAPTURE_DIR, `S1-4-new-arrival-${mode}.png`) });
    }

    // Tap "新着の会話 1 →" -> jumps to unreadB, shows "ここから新着 1件", right button hides & pill expands!
    await page.locator("#agentNextUnreadBtn").tap();
    await page.waitForSelector("#agentNextUnreadBtn[hidden]", { state: "hidden" });
    assert.equal(await page.locator('[data-testid="chat-new-divider"]').textContent(), "ここから新着 1件");
    const expandedPillWidth = await page.locator("#agentDestBtn").evaluate((el) => el.getBoundingClientRect().width);
    const barWidth = await page.locator("#agentDestBar").evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(expandedPillWidth >= barWidth - 2, "dest pill must expand to full width when 0 other unread convs");

    // Verify EN locale switching updates labels cleanly
    await page.evaluate(() => {
      localStorage.setItem("swipedeck.lang", "en");
      document.dispatchEvent(new CustomEvent("swipedeck:locale", { detail: { locale: "en" } }));
    });
    // Trigger locale through built-in settings helper or test directly via query param on fresh page below
    assert.deepEqual(errors, [], `S1 ${mode} page errors: ${errors.join("; ")}`);
    await ctx.close();
  }
  console.log("PASS S1 full flow (Dark & Light 412px @2x).");

  // -------------------------------------------------------------------------
  // 2. Zero closed conversations -> no collapsible button + EN locale + Keyboard a11y + Desktop/Mobile
  // -------------------------------------------------------------------------
  {
    const state = makeMockState(false); // 0 closed conversations
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      locale: "en-US",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.clock.setFixedTime(new Date(NOW + 30_000));
    await attachMockRoutes(page, state);
    await page.goto(root + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.locator("#card .bot-av-card").first().click();
    await page.waitForSelector("#agentDestBtn:visible");

    // EN labels verified
    assert.equal(await page.locator("#agentDestBtn .cs-to").textContent()?.then((t) => t?.includes("Send to") && t?.includes("Working")), true);
    assert.equal(await page.locator("#agentNextUnreadBtn").textContent()?.then((t) => t?.includes("Unread")), true);

    // Keyboard open (Enter on destBtn) -> ArrowDown -> i opens popover -> Escape closes popover -> Escape closes sheet & restores focus
    await page.locator("#agentDestBtn").focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#agentSessionSheet[open]");
    assert.equal(await page.locator("#agentSessionSheetTitle").textContent(), "Switch conversation");
    assert.equal(await page.locator('[data-testid="session-closed-toggle"]').count(), 0, "0 closed conversations must not render collapsible");

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("i");
    await page.waitForSelector('[data-testid="session-title-popover"]');
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('[data-testid="session-title-popover"]').count(), 0);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
    const focusedId = await page.evaluate(() => document.activeElement?.id ?? "");
    assert.equal(focusedId, "agentDestBtn", "closing sheet via Escape must restore focus to #agentDestBtn");

    // Desktop right-aligned sheet geometry & 0px overflow
    await page.locator("#agentDestBtn").click();
    await page.waitForSelector("#agentSessionSheet[open]");
    const desktopGeom = await page.evaluate(() => {
      const dlg = document.getElementById("agentDialog")!.getBoundingClientRect();
      const sheet = document.getElementById("agentSessionSheet")!.getBoundingClientRect();
      return {
        dlgRight: Math.round(dlg.right),
        sheetRight: Math.round(sheet.right),
        overflowDoc: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.equal(desktopGeom.overflowDoc, 0, "desktop overflow must be 0px");
    assert.ok(Math.abs(desktopGeom.dlgRight - desktopGeom.sheetRight) <= 4, "desktop sheet must align over chat panel");

    // Switch viewport to compact 360px mobile -> still 0px overflow!
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(80);
    const narrowOverflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - window.innerWidth,
      dlg: document.getElementById("agentDialog")!.scrollWidth - document.getElementById("agentDialog")!.clientWidth,
      sheet: document.getElementById("agentSessionSheet")!.scrollWidth - document.getElementById("agentSessionSheet")!.clientWidth,
    }));
    assert.deepEqual(narrowOverflow, { doc: 0, dlg: 0, sheet: 0 }, "360px compact viewport must have 0px overflow");
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log("PASS 0-closed guard, EN locale, keyboard navigation, desktop & 360px layout.");

  // -------------------------------------------------------------------------
  // 3. Full theme matrix audit (12 presets + legacy data-design themes incl. 8-Bit & Terminal)
  // -------------------------------------------------------------------------
  {
    const state = makeMockState(true);
    const ctx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    await attachMockRoutes(page, state);
    await page.goto(root + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.locator("#card .bot-av-card").first().tap();
    await page.waitForSelector("#agentDestBtn:visible");
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");

    const presets = ["smoke", "sage", "cobalt", "sand", "plum", "ink"] as const;
    let audited = 0;
    let minContrast = 99;
    for (const scheme of presets) {
      for (const mode of ["light", "dark"] as const) {
        await page.evaluate(
          ({ s, m }) => new Promise<void>((resolve) => {
            document.documentElement.removeAttribute("data-design");
            const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void } };
            w.swipedeckPrefs?.set({ scheme: s, mode: m }, { animate: false });
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
          { s: scheme, m: mode },
        );
        const r = await auditCurrentTheme(page, `${scheme}-${mode}`);
        minContrast = Math.min(minContrast, ...Object.values(r.checks));
        audited++;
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
      await page.evaluate(
        ({ id, m }) => new Promise<void>((resolve) => {
          const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void } };
          w.swipedeckPrefs?.set({ scheme: "ink", mode: m }, { animate: false });
          document.documentElement.setAttribute("data-design", id);
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
        { id: d.id, m: d.mode },
      );
      const r = await auditCurrentTheme(page, d.id);
      minContrast = Math.min(minContrast, ...Object.values(r.checks));
      audited++;
    }
    await ctx.close();
    console.log(`PASS theme audit: ${audited} themes verified (min WCAG=${minContrast.toFixed(2)}:1, 0px overflow, >=44px targets, transparent tap highlight, opaque sheet, 8-Bit/Terminal 0px sharp).`);
  }

  // -------------------------------------------------------------------------
  // 4. --demo mode non-regression check
  // -------------------------------------------------------------------------
  {
    const demoServer = startServer({
      host: "127.0.0.1",
      port: 0,
      liveEnabled: false,
      demoMode: true,
      historyStorePath: null,
      inboxStorePath: null,
      lexiconPath: null,
      demoShareEnabled: false,
      publicUrl: null,
      allowedHosts: ["127.0.0.1"],
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      runner: async () => {
        throw new Error("No Orca in demo mode");
      },
      log: () => {},
    });
    try {
      const ctx = await browser.newContext({
        viewport: { width: 393, height: 852 },
        isMobile: true,
        hasTouch: true,
        locale: "ja-JP",
        serviceWorkers: "block",
        reducedMotion: "reduce",
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(demoServer.server.url.origin + "/", { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #card:visible");
      await page.locator('[data-testid="dock-chat-btn"]').tap();
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForSelector("#agentDestBar:not([hidden])");
      await page.locator("#agentDestBtn").tap();
      await page.waitForSelector("#agentSessionSheet[open]");
      assert.equal(await page.locator('#agentSessionSheet [data-testid="session-row"]').count(), 1);
      await page.locator("#agentSessionSheetClose").tap();
      await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally {
      demoServer.server.stop(true);
    }
    console.log("PASS --demo mode non-regression.");
  }

  // -------------------------------------------------------------------------
  // 5. Regression guards (Audit P1-1 & P1-2):
  //    - Background 3s poll (`working: true`) during touch long-press keeps popover in-bounds (`top >= 12`, visible)
  //    - Synthetic click on `.cs-dim` within 700ms after long-press does NOT dismiss the popover immediately
  //    - Background 3s poll while popover is open preserves `.is-pressed`, `scrollTop`, and `Escape` focus return
  // -------------------------------------------------------------------------
  {
    const state = makeMockState(true);
    let threadReqCount = 0;
    let lastThreadReqAt = 0;
    const ctx = await browser.newContext({
      viewport: { width: 393, height: 640 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.route("**/api/agent/thread", async (route) => {
      threadReqCount += 1;
      lastThreadReqAt = Date.now();
      const reqBody = (route.request().postDataJSON?.() ?? {}) as { channel?: string; markRead?: boolean };
      const next = reqBody.channel || state.getCurrent();
      state.setCurrent(next);
      if (reqBody.markRead !== false) state.markRead(next);
      const list = state.channels();
      const cur = list.find((c) => c.key === next);
      await route.fulfill({
        json: {
          ok: true,
          agent: AGENT,
          selected: next,
          channels: list,
          messages: MESSAGES_BY_KEY[next] ?? [],
          history: [],
          working: Boolean(cur?.working),
        },
      });
    });
    await page.route("**/api/agent/unread*", async (route) => {
      await route.fulfill({ json: state.unreadSummary() });
    });
    await page.route("**/api/agent/read", async (route) => {
      await route.fulfill({ json: { ok: true, channelKey: "", readAt: NOW, unread: state.unreadSummary() } });
    });

    await page.goto(root + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.locator("#card .bot-av-card").first().tap();
    await page.waitForSelector("#agentDestBtn:visible");
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");

    // Scroll the list first and let its scroll event settle before starting the touch hold
    const origScrollTop = await page.evaluate(() => {
      const list = document.getElementById("agentSessionList")!;
      list.scrollTop = 48;
      return list.scrollTop;
    });
    assert.ok(origScrollTop > 0, `expected scrollable sheet list, got scrollTop=${origScrollTop}`);
    await page.waitForTimeout(80);

    // Case A: Poll lands right in the middle of the 420ms touch long-press window (on a scrolled list)
    const waitToMidPoll = Math.max(0, 2820 - (Date.now() - lastThreadReqAt));
    await page.waitForTimeout(waitToMidPoll);
    const pollsBeforeHold = threadReqCount;

    const startHold = () => page.evaluate((targetKey) => {
      const list = document.getElementById("agentSessionList")!;
      const row = list.querySelector<HTMLButtonElement>(`.cs-row[data-channel-key="${targetKey}"]`)!;
      (window as unknown as { __origHoldRow?: HTMLButtonElement }).__origHoldRow = row;
      const r = row.getBoundingClientRect();
      row.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          isPrimary: true,
          button: 0,
          pointerId: 11,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
        }),
      );
    }, KEY.unreadA);

    await startHold();
    // Wait for the 3s poll to land mid-hold AND for the 420ms long-press timer to fire
    await page.waitForSelector('[data-testid="session-title-popover"]', { timeout: 3000 });
    assert.ok(threadReqCount > pollsBeforeHold, "background 3s poll must have fired during long-press");

    const caseA = await page.evaluate(() => {
      const orig = (window as unknown as { __origHoldRow?: HTMLButtonElement }).__origHoldRow;
      const sheet = document.getElementById("agentSessionSheet")!;
      const list = document.getElementById("agentSessionList")!;
      const pop = sheet.querySelector<HTMLElement>('[data-testid="session-title-popover"]')!;
      const sRect = sheet.getBoundingClientRect();
      const pRect = pop.getBoundingClientRect();
      return {
        origConnected: Boolean(orig?.isConnected),
        popStyleTop: parseFloat(pop.style.top || "NaN"),
        visibleInSheet: pRect.height > 40 && pRect.top >= sRect.top && pRect.bottom <= sRect.bottom + 1,
        scrollTop: list.scrollTop,
      };
    });
    assert.equal(caseA.origConnected, false, "P1-1: poll must have replaced original row DOM during long-press");
    assert.ok(caseA.popStyleTop >= 12, `P1-1: popover top must be >= 12px, got ${caseA.popStyleTop}px`);
    assert.equal(caseA.visibleInSheet, true, `P1-1: popover must be visible inside sheet (${JSON.stringify(caseA)})`);
    assert.equal(caseA.scrollTop, origScrollTop, `P1-1: scrollTop must survive poll (${caseA.scrollTop} vs ${origScrollTop})`);

    // P1-2: Synthetic click on `.cs-dim` within 700ms of long-press must NOT dismiss the popover
    const stillOpenAfterEarlyDimClick = await page.evaluate(() => {
      const dim = document.querySelector<HTMLElement>('[data-testid="session-title-dim"]')!;
      dim.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      return Boolean(document.querySelector('[data-testid="session-title-popover"]'));
    });
    assert.equal(stillOpenAfterEarlyDimClick, true, "P1-2: synthetic click on .cs-dim within 700ms must not close popover");

    const releaseHold = () => page.evaluate(() => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 11 }));
    });
    await releaseHold();
    // Zero-detail activation (keyboard / assistive tech) bypasses the touch ghost-click guard.
    await page.locator('[data-testid="session-title-dim"]').dispatchEvent("click", { detail: 0 });
    assert.equal(await page.locator('[data-testid="session-title-popover"]').count(), 0, "non-pointer activation must dismiss immediately");

    // Start a fresh guard and check a later click after it expires.
    await startHold();
    await page.waitForSelector('[data-testid="session-title-popover"]');
    await releaseHold();
    await page.waitForTimeout(760);
    await page.locator('[data-testid="session-title-dim"]').click({ position: { x: 10, y: 10 } });
    assert.equal(await page.locator('[data-testid="session-title-popover"]').count(), 0, "P1-2: .cs-dim click after 700ms must close popover");

    // Case B: Poll fires WHILE popover is open -> `.is-pressed` & `scrollTop` stay intact, Escape returns focus to row (not BODY)
    const scrollBeforeB = await page.evaluate((targetKey) => {
      const list = document.getElementById("agentSessionList")!;
      list.scrollTop = 48;
      const row = list.querySelector<HTMLButtonElement>(`.cs-row[data-channel-key="${targetKey}"]`)!;
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      return list.scrollTop;
    }, KEY.unreadA);
    await page.waitForSelector('[data-testid="session-title-popover"]');
    const pollsBeforeB = threadReqCount;
    // Wait for the next real 3s poll to complete while the popover stays open
    const deadlineB = Date.now() + 5000;
    while (threadReqCount <= pollsBeforeB && Date.now() < deadlineB) {
      await page.waitForTimeout(100);
    }
    assert.ok(threadReqCount > pollsBeforeB, "P1-1 Case B: background poll must fire while popover is open");
    await page.waitForTimeout(80);

    const caseBAfterPoll = await page.evaluate((targetKey) => {
      const list = document.getElementById("agentSessionList")!;
      const pressed = Array.from(list.querySelectorAll<HTMLElement>(".cs-row.is-pressed"));
      return {
        popOpen: Boolean(document.querySelector('[data-testid="session-title-popover"]')),
        pressedCount: pressed.length,
        pressedKey: pressed[0]?.dataset.channelKey ?? null,
        scrollTop: list.scrollTop,
        wantKey: targetKey,
      };
    }, KEY.unreadA);
    assert.equal(caseBAfterPoll.popOpen, true, "P1-1 Case B: popover must remain open across poll");
    assert.equal(caseBAfterPoll.pressedCount, 1, "P1-1 Case B: .is-pressed must persist across poll");
    assert.equal(caseBAfterPoll.pressedKey, KEY.unreadA, "P1-1 Case B: .is-pressed must match active row");
    assert.equal(caseBAfterPoll.scrollTop, scrollBeforeB, "P1-1 Case B: scrollTop must persist across poll");

    await page.keyboard.press("Escape");
    const focusAfterEsc = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return {
        popCount: document.querySelectorAll('[data-testid="session-title-popover"]').length,
        sheetOpen: (document.getElementById("agentSessionSheet") as HTMLDialogElement).open,
        tag: el?.tagName ?? "",
        key: el?.dataset.channelKey ?? null,
      };
    });
    assert.equal(focusAfterEsc.popCount, 0, "P1-1 Case B: Escape must close popover");
    assert.equal(focusAfterEsc.sheetOpen, true, "P1-1 Case B: Escape must keep sheet open");
    assert.equal(focusAfterEsc.tag, "BUTTON", `P1-1 Case B: focus must return to row button, got ${focusAfterEsc.tag}`);
    assert.equal(focusAfterEsc.key, KEY.unreadA, "P1-1 Case B: focus must return to the exact pressed row");

    assert.deepEqual(errors, [], `P1 regression page errors: ${errors.join("; ")}`);
    await ctx.close();
    console.log("PASS P1-1 & P1-2 polling/long-press/popover/.cs-dim regressions.");
  }
} finally {
  await browser.close();
  app.inbox?.dispose();
  server.stop(true);
}
