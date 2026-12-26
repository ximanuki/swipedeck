// E2E verification for #agentDialog horizontal swipe switching (Item #446):
// - Feed body touch swipe -> adjacent bot in snapshotted top-rail order (no wrap-around)
// - Destination bar touch/pen swipe -> adjacent open conversation in switcher order
// Strictly synthetic dummy data, zero real Orca calls, zero private paths or names.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { startServer } from "../../src/server";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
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

const CAPTURE_DIR = process.env.SWIPEDECK_CHAT_SWIPE_SHOTS || "";
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true });

const BOTS = ["AtlasBot", "BorealBot", "CedarBot"] as const;
type BotName = (typeof BOTS)[number];

const NOW = new Date(2026, 5, 18, 14, 30, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;

const CH = {
  atlasHome: "22222222222222222222222222222101",
  atlasMain: "22222222222222222222222222222102",
  atlasUnread: "22222222222222222222222222222103",
  atlasClosed: "22222222222222222222222222222104",
  borealHome: "22222222222222222222222222222201",
  borealUnread: "22222222222222222222222222222202",
  cedarHome: "22222222222222222222222222222301",
} as const;

const mkMsg = (id: string, role: "owner" | "agent", text: string, minAgo: number): ChatMessage => ({
  id,
  role,
  text,
  at: NOW - minAgo * MIN,
  status: "received",
});

const WIDE_CODE_AND_TABLE_MD = [
  "コードと表を確認してください。",
  "",
  "```ts",
  "const veryLongConfigurationLineForHorizontalScrollTesting = { endpoint: 'https://example.invalid/v1/stream/very/long/path/segment/alpha/beta/gamma', retries: 5, timeoutMs: 30000 };",
  "```",
  "",
  "| ColumnAlpha | ColumnBeta | ColumnGamma | ColumnDelta | ColumnEpsilon | ColumnZeta |",
  "| --- | --- | --- | --- | --- | --- |",
  "| Value-Alpha-Long-001 | Value-Beta-Long-002 | Value-Gamma-Long-003 | Value-Delta-Long-004 | Value-Epsilon-Long-005 | Value-Zeta-Long-006 |",
].join("\n");

const CHANNELS_BY_BOT: Record<BotName, ChatChannel[]> = {
  AtlasBot: [
    {
      key: CH.atlasHome,
      source: "orca",
      title: "Home",
      home: true,
      state: "open",
      lastActivityAt: NOW - 4 * HOUR,
      lastSnippet: "Atlas ホームの会話です",
    },
    {
      key: CH.atlasMain,
      source: "orca",
      title: "SWIPEDECK チャット実装",
      state: "open",
      lastActivityAt: NOW - 2 * MIN,
      lastSnippet: "コードと表を確認してください。",
    },
    {
      key: CH.atlasUnread,
      source: "orca",
      title: "ビルド設定の整理",
      state: "open",
      lastActivityAt: NOW - 10 * MIN,
      lastSnippet: "キャッシュ設定の提案を2件まとめました。",
    },
    {
      key: CH.atlasClosed,
      source: "orca",
      title: "完了済みタスク",
      state: "offline",
      closed: true,
      lastActivityAt: NOW - 30 * HOUR,
      lastSnippet: "この会話は完了しました",
    },
  ],
  BorealBot: [
    {
      key: CH.borealHome,
      source: "orca",
      title: "Home",
      home: true,
      state: "open",
      lastActivityAt: NOW - 3 * HOUR,
      lastSnippet: "Boreal ホームです",
    },
    {
      key: CH.borealUnread,
      source: "orca",
      title: "デザイン配色レビュー",
      state: "open",
      lastActivityAt: NOW - 4 * MIN,
      lastSnippet: "全26テーマのコントラスト確認が完了しました。",
    },
  ],
  CedarBot: [
    {
      key: CH.cedarHome,
      source: "orca",
      title: "Home",
      home: true,
      state: "open",
      lastActivityAt: NOW - 5 * HOUR,
      lastSnippet: "Cedar の作業ログです",
    },
  ],
};

const MESSAGES_BY_CH: Record<string, ChatMessage[]> = {
  [CH.atlasHome]: [
    mkMsg("a-home-1", "owner", "今日の優先タスクを教えて", 250),
    mkMsg("a-home-2", "agent", "Atlas ホームの会話です。最優先はスワイプ切り替えの仕上げです。", 245),
  ],
  [CH.atlasMain]: [
    mkMsg("a-main-1", "owner", "長いコードと表のスクロール挙動を確認したい", 15),
    mkMsg("a-main-2", "agent", WIDE_CODE_AND_TABLE_MD, 2),
  ],
  [CH.atlasUnread]: [
    mkMsg("a-unr-1", "owner", "ビルドのキャッシュ設定を見直して", 30),
    mkMsg("a-unr-2", "agent", "キャッシュ設定の案を1つ目まとめました。", 12),
    mkMsg("a-unr-3", "agent", "キャッシュ設定の提案を2件まとめました。", 10),
  ],
  [CH.atlasClosed]: [
    mkMsg("a-cl-1", "owner", "前回分の確認ありがとう", 1800),
    mkMsg("a-cl-2", "agent", "この会話は完了しました。", 1795),
  ],
  [CH.borealHome]: [
    mkMsg("b-home-1", "owner", "Boreal 側の進捗はどう？", 190),
    mkMsg("b-home-2", "agent", "Boreal ホームです。準備できています。", 185),
  ],
  [CH.borealUnread]: [
    mkMsg("b-unr-1", "owner", "配色チェックをお願いします", 25),
    mkMsg("b-unr-2", "agent", "ダークとライト両方の確認を始めました。", 8),
    mkMsg("b-unr-3", "agent", "全26テーマのコントラスト確認が完了しました。", 4),
  ],
  [CH.cedarHome]: [
    mkMsg("c-home-1", "owner", "Cedar 側のテスト環境は動いてる？", 310),
    mkMsg("c-home-2", "agent", "Cedar の作業ログです。すべて正常に稼働しています。", 305),
  ],
};

function makeMultiBotState() {
  const selectedByBot: Record<BotName, string> = {
    AtlasBot: CH.atlasMain,
    BorealBot: CH.borealHome,
    CedarBot: CH.cedarHome,
  };
  const unread: Record<string, { agent: BotName; count: number; latestAt: number }> = {
    [CH.atlasUnread]: { agent: "AtlasBot", count: 2, latestAt: NOW - 10 * MIN },
    [CH.borealUnread]: { agent: "BorealBot", count: 2, latestAt: NOW - 4 * MIN },
  };
  const lastAtByAgent: Record<BotName, number> = {
    AtlasBot: NOW - 2 * MIN,
    BorealBot: NOW - 4 * MIN,
    CedarBot: NOW - 5 * HOUR,
  };

  const unreadSummary = () => {
    const byChannel: Record<string, { unreadCount: number; latestAt: number }> = {};
    const byAgent: Record<
      string,
      { unreadCount: number; unreadChannels: string[]; latestChannelKey: string; latestAt: number }
    > = {};
    let totalUnread = 0;
    let latest: { agent: string; channelKey: string; at: number } | null = null;
    for (const [key, info] of Object.entries(unread)) {
      if (info.count <= 0) continue;
      byChannel[key] = { unreadCount: info.count, latestAt: info.latestAt };
      totalUnread += info.count;
      const cur = byAgent[info.agent];
      if (!cur) {
        byAgent[info.agent] = {
          unreadCount: info.count,
          unreadChannels: [key],
          latestChannelKey: key,
          latestAt: info.latestAt,
        };
      } else {
        cur.unreadCount += info.count;
        cur.unreadChannels.push(key);
        if (info.latestAt > cur.latestAt) {
          cur.latestAt = info.latestAt;
          cur.latestChannelKey = key;
        }
      }
      if (!latest || info.latestAt > latest.at) {
        latest = { agent: info.agent, channelKey: key, at: info.latestAt };
      }
    }
    return {
      ok: true as const,
      totalUnread,
      byAgent,
      byChannel,
      lastAtByAgent: { ...lastAtByAgent },
      latest,
    };
  };

  return {
    getSelected: (agent: BotName) => selectedByBot[agent],
    setSelected: (agent: BotName, ch: string) => {
      selectedByBot[agent] = ch;
    },
    markRead: (ch: string) => {
      delete unread[ch];
    },
    bumpAgentRecency: (agent: BotName, at: number) => {
      lastAtByAgent[agent] = at;
    },
    unreadSummary,
  };
}

async function attachMockRoutes(
  page: Page,
  state: ReturnType<typeof makeMultiBotState>,
  opts: { longTitleOverride?: () => string | null } = {},
) {
  await page.route("**/api/agent/thread", async (route) => {
    const reqBody = (route.request().postDataJSON?.() ?? {}) as {
      agent?: string;
      channel?: string;
      markRead?: boolean;
    };
    const agent = (BOTS.includes(reqBody.agent as BotName) ? reqBody.agent : "AtlasBot") as BotName;
    const longOverride = opts.longTitleOverride?.() ?? null;
    const channels = CHANNELS_BY_BOT[agent].map((ch) =>
      longOverride && ch.key === CH.atlasMain ? { ...ch, title: longOverride } : ch,
    );
    const next = reqBody.channel || state.getSelected(agent);
    state.setSelected(agent, next);
    if (reqBody.markRead !== false) state.markRead(next);
    await route.fulfill({
      json: {
        ok: true,
        agent,
        selected: next,
        channels,
        messages: MESSAGES_BY_CH[next] ?? [],
        history: [
          {
            id: `hist-${agent}-1`,
            itemNumber: 446,
            kind: "question",
            agent,
            source: "inbox",
            title: `${agent} の過去回答`,
            summary: "テスト用の回答履歴です。",
            answeredAt: NOW - 2 * HOUR,
          },
        ],
        working: false,
      },
    });
  });
  await page.route("**/api/agent/unread*", async (route) => {
    await route.fulfill({ json: state.unreadSummary() });
  });
  await page.route("**/api/agent/read", async (route) => {
    const reqBody = (route.request().postDataJSON?.() ?? {}) as { channelKey?: string };
    if (reqBody.channelKey) state.markRead(reqBody.channelKey);
    await route.fulfill({
      json: { ok: true, channelKey: reqBody.channelKey ?? "", readAt: NOW, unread: state.unreadSummary() },
    });
  });
}

/** Dispatches a genuine Chromium CDP touch swipe sequence (real touch -> pointer pipeline). */
async function cdpTouchSwipe(
  cdp: CDPSession,
  opts: { startX: number; startY: number; dx: number; dy?: number; steps?: number; release?: boolean; stepDelayMs?: number },
) {
  const dy = opts.dy ?? 0;
  const steps = opts.steps ?? 8;
  const release = opts.release ?? true;
  const delay = opts.stepDelayMs ?? 10;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(opts.startX), y: Math.round(opts.startY), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: Math.round(opts.startX + opts.dx * frac),
          y: Math.round(opts.startY + dy * frac),
          id: 1,
        },
      ],
    });
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
  }
  if (release) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  }
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

/** Dispatches a synthetic pointer swipe sequence on a target element. */
async function swipeElement(
  page: Page,
  selector: string,
  opts: {
    startX: number;
    startY: number;
    dx: number;
    dy?: number;
    steps?: number;
    pointerType?: "touch" | "pen" | "mouse";
    pointerId?: number;
    release?: boolean;
    dispatchClickAfter?: boolean;
  },
) {
  await page.evaluate(
    ({ sel, startX, startY, dx, dy, steps, pointerType, pointerId, release, dispatchClickAfter }) => {
      const target = document.querySelector<HTMLElement>(sel);
      if (!target) throw new Error(`swipeElement target not found: ${sel}`);
      const base = {
        bubbles: true,
        cancelable: true,
        pointerType,
        isPrimary: true,
        button: 0,
        buttons: 1,
        pointerId,
      };
      target.dispatchEvent(new PointerEvent("pointerdown", { ...base, clientX: startX, clientY: startY }));
      for (let i = 1; i <= steps; i++) {
        const frac = i / steps;
        window.dispatchEvent(
          new PointerEvent("pointermove", {
            ...base,
            clientX: startX + dx * frac,
            clientY: startY + dy * frac,
          }),
        );
      }
      if (release) {
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            ...base,
            buttons: 0,
            clientX: startX + dx,
            clientY: startY + dy,
          }),
        );
        if (dispatchClickAfter) {
          target.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              detail: 1,
              clientX: startX + dx,
              clientY: startY + dy,
            }),
          );
        }
      }
    },
    {
      sel: selector,
      startX: opts.startX,
      startY: opts.startY,
      dx: opts.dx,
      dy: opts.dy ?? 0,
      steps: opts.steps ?? 6,
      pointerType: opts.pointerType ?? "touch",
      pointerId: opts.pointerId ?? 21,
      release: opts.release ?? true,
      dispatchClickAfter: opts.dispatchClickAfter ?? false,
    },
  );
}

async function auditSwipeTheme(page: Page, label: string) {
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
    const hint = document.getElementById("agentSwipeHint")!;
    const destBtn = document.getElementById("agentDestBtn")!;

    const checks: Record<string, number> = {};
    const checkSel = (name: string, sel: string) => {
      const el = document.querySelector(sel);
      if (el && (el as HTMLElement).offsetParent !== null) {
        checks[name] = Math.round(contrast(el) * 100) / 100;
      }
    };
    checkSel("hintName", '[data-testid="agent-swipe-hint-name"]');
    checkSel("hintUnread", '[data-testid="agent-swipe-hint-unread"]');
    checkSel("destLabel", "#agentDestBtn .cs-to");
    checkSel("destTitle", "#agentDestTitle");

    return {
      overflowDoc: document.documentElement.scrollWidth - window.innerWidth,
      overflowDialog: dlg.scrollWidth - dlg.clientWidth,
      hintHeight: Math.round(hint.getBoundingClientRect().height),
      destHeight: Math.round(destBtn.getBoundingClientRect().height),
      hintRadius: getComputedStyle(hint).borderRadius,
      hintTapHighlight: getComputedStyle(hint).getPropertyValue("-webkit-tap-highlight-color"),
      destTapHighlight: getComputedStyle(destBtn).getPropertyValue("-webkit-tap-highlight-color"),
      checks,
    };
  });

  assert.equal(res.overflowDoc, 0, `${label}: doc overflow ${res.overflowDoc}px`);
  assert.equal(res.overflowDialog, 0, `${label}: dialog overflow ${res.overflowDialog}px`);
  assert.ok(res.hintHeight >= 44, `${label}: hint height ${res.hintHeight}px < 44px`);
  assert.ok(res.destHeight >= 44, `${label}: dest height ${res.destHeight}px < 44px`);
  assert.equal(res.hintTapHighlight, "rgba(0, 0, 0, 0)", `${label}: hint tap highlight must be transparent`);
  assert.equal(res.destTapHighlight, "rgba(0, 0, 0, 0)", `${label}: dest tap highlight must be transparent`);
  assert.ok(Object.keys(res.checks).length >= 3, `${label}: expected >= 3 contrast checks`);
  for (const [k, ratio] of Object.entries(res.checks)) {
    assert.ok(ratio >= 4.5, `${label}: WCAG AA contrast failed for ${k} (${ratio}:1 < 4.5:1)`);
  }
  if (label === "eight" || label === "terminal") {
    assert.equal(res.hintRadius, "0px", `${label}: sharp 0px hint corners required`);
  } else {
    assert.notEqual(res.hintRadius, "0px", `${label}: rounded hint corners required`);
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
  railPrefsPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("No real Orca access allowed in chat-swipe E2E");
  },
  log: () => {},
});
const root = server.url.origin;

// Seed 3 distinct bots so top rail displays AtlasBot, BorealBot, CedarBot
for (const [idx, bot] of BOTS.entries()) {
  app.inbox!.create({
    title: `${bot} 確認事項 #${idx + 1}`,
    agent: bot,
    session: "SWIPEDECK",
    question: `${bot} のスワイプ検証用カードです。`,
    options: [
      { label: "進める", detail: "この方針で続行する" },
      { label: "保留", detail: "後で確認する" },
    ],
  });
}

const browser = await chromium.launch({ executablePath, headless: true });

try {
  // -------------------------------------------------------------------------
  // 1. Core functional suite: bot swipe, snapshot lock, drafts/quotes, guards,
  //    scrollable <pre>/<table> protection, PC mouse protection, dest-bar swipe
  // -------------------------------------------------------------------------
  {
    const state = makeMultiBotState();
    const ctx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "no-preference",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await attachMockRoutes(page, state);
    await page.goto(root + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #ledbar:not([hidden])");

    // Verify top rail order: AtlasBot (index 0), BorealBot (index 1), CedarBot (index 2)
    const railBots = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")).map((b) => b.dataset.bot),
    );
    assert.deepEqual(railBots, ["AtlasBot", "BorealBot", "CedarBot"], `unexpected rail order: ${JSON.stringify(railBots)}`);

    // Open AtlasBot from top rail (opens its unread channel CH.atlasUnread? Wait: let's open AtlasBot directly)
    await page.locator('[data-testid="bot-led-AtlasBot"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForSelector("#agentDestBtn:visible");
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot");
    // AtlasBot opened on its unread channel ("ビルド設定の整理"), switch to CH.atlasMain via dest-bar swipe right?
    // Wait: sheet order for AtlasBot open channels is: Home (0), SWIPEDECK チャット実装 (1), ビルド設定の整理 (2)
    // Current is ビルド設定の整理 (index 2) -> verify "ここから新着 2件" divider is shown on initial unread arrival!
    assert.equal(await page.locator('[data-testid="chat-new-divider"]').textContent(), "ここから新着 2件");

    // --- Dest-bar swipe: switch from ビルド設定の整理 (2) -> SWIPEDECK チャット実装 (1) via right swipe ---
    const destBox = (await page.locator("#agentDestBtn").boundingBox())!;
    await swipeElement(page, "#agentDestBtn", {
      startX: destBox.x + 40,
      startY: destBox.y + destBox.height / 2,
      dx: 48,
      dy: 2,
      pointerType: "touch",
      dispatchClickAfter: true,
    });
    await page.waitForFunction(
      () => document.getElementById("agentDestTitle")?.textContent?.includes("SWIPEDECK チャット実装"),
    );
    // Sheet MUST NOT have opened from the swipe's trailing click!
    assert.equal(
      await page.evaluate(() => (document.getElementById("agentSessionSheet") as HTMLDialogElement).open),
      false,
      "dest-bar swipe must suppress trailing click so sheet does not open",
    );

    // Wait for #agentDialog entrance animation to fully settle (opacity: 1) before screenshots
    await page.waitForFunction(() => {
      const dlg = document.getElementById("agentDialog")!;
      return dlg.getAnimations().every((a) => a.playState !== "running") && getComputedStyle(dlg).opacity === "1";
    });

    // --- Save draft & quote reply on AtlasBot (SWIPEDECK チャット実装) ---
    await page.locator("#agentDraft").fill("Atlasの下書きテキスト");
    await page.evaluate(() => {
      const trig = document.querySelector<HTMLButtonElement>('#agentFeed .thread-line[data-role="agent"] .thread-actions-trigger');
      trig?.click();
    });
    await page.waitForSelector('[data-testid="chat-msg-menu"]:not([hidden])');
    await page.locator('[data-testid="chat-msg-menu"] button', { hasText: "返信" }).click();
    await page.waitForSelector("#agentReplyBar:not([hidden])");

    // --- Boundary rubber-band at start (AtlasBot is index 0 -> swipe right must NOT wrap to CedarBot) ---
    const feedBox = (await page.locator("#agentFeed").boundingBox())!;
    const feedMidY = feedBox.y + feedBox.height * 0.5;
    await swipeElement(page, "#agentFeed", {
      startX: 120,
      startY: feedMidY,
      dx: 120,
      dy: 2,
      release: false,
      pointerId: 30,
    });
    const edgeStartState = await page.evaluate(() => ({
      edge: document.getElementById("agentDialog")!.dataset.swipeEdge ?? "",
      hintHidden: document.getElementById("agentSwipeHint")!.hidden,
      tx: new DOMMatrixReadOnly(getComputedStyle(document.getElementById("agentFeed")!).transform).m41,
    }));
    assert.equal(edgeStartState.edge, "start", "start boundary must set data-swipe-edge=start");
    assert.equal(edgeStartState.hintHidden, true, "boundary rubber-band must not show fake neighbor hint");
    assert.ok(edgeStartState.tx > 0 && edgeStartState.tx <= 28.5, `start rubber-band must be <= 28px, got ${edgeStartState.tx}`);
    await page.evaluate(() => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 30, clientX: 240, clientY: 400 }));
    });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "start boundary swipe must not wrap around");

    // --- Android 28px edge guard (left & right edges ignored) ---
    await swipeElement(page, "#agentFeed", { startX: 12, startY: feedMidY, dx: 120, dy: 0 });
    await swipeElement(page, "#agentFeed", { startX: 400, startY: feedMidY, dx: -120, dy: 0 });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "edge touches within 28px must be ignored");

    // --- PC mouse drag must NEVER trigger bot switch ---
    await swipeElement(page, "#agentFeed", {
      startX: 300,
      startY: feedMidY,
      dx: -160,
      dy: 0,
      pointerType: "mouse",
    });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "mouse drag must never switch bots");

    // --- Horizontal scrollable <pre> and <table> protection ---
    const preMetrics = await page.evaluate(() => {
      const pre = document.querySelector<HTMLElement>("#agentFeed .orig-md-pre.md-scroll")!;
      pre.scrollLeft = 0;
      const r = pre.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, overflow: pre.scrollWidth - pre.clientWidth };
    });
    assert.ok(preMetrics.overflow > 20, `expected horizontally scrollable <pre>, overflow=${preMetrics.overflow}`);
    // Swipe left on <pre> while scrollLeft=0 (has room to scroll right) -> must NOT switch bot
    await swipeElement(page, "#agentFeed .orig-md-pre.md-scroll", {
      startX: Math.min(340, Math.max(60, preMetrics.x)),
      startY: preMetrics.y,
      dx: -120,
      dy: 0,
    });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "<pre> with horizontal scroll room must block bot switch");

    // Check <table> inside .md-scroll while scrollLeft=0 -> must NOT switch bot
    const tblMetrics = await page.evaluate(() => {
      const tblWrap = document.querySelector<HTMLElement>("#agentFeed .md-table-frame .md-scroll")!;
      tblWrap.scrollLeft = 0;
      const td = tblWrap.querySelector<HTMLElement>("td")!;
      const r = td.getBoundingClientRect();
      return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2, overflow: tblWrap.scrollWidth - tblWrap.clientWidth };
    });
    assert.ok(tblMetrics.overflow > 20, `expected horizontally scrollable <table>, overflow=${tblMetrics.overflow}`);
    await swipeElement(page, "#agentFeed .md-table-frame .md-scroll td", {
      startX: Math.min(340, Math.max(60, tblMetrics.x)),
      startY: tblMetrics.y,
      dx: -120,
      dy: 0,
    });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "<table> with horizontal scroll room must block bot switch");

    // --- State guards: long-press menu / select mode / history mode / switcher sheet / text preview ---
    // (a) Message menu open (even a touch outside menu that dismisses it must NOT start a swipe!)
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('#agentFeed .thread-line[data-role="agent"] .thread-actions-trigger')?.click();
    });
    await page.waitForSelector('[data-testid="chat-msg-menu"]:not([hidden])');
    await swipeElement(page, "#agentFeed", { startX: 300, startY: feedMidY, dx: -120, dy: 0, dispatchClickAfter: true });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "open message menu must block feed swipe");

    // (b) Select mode
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('#agentFeed .thread-line[data-role="agent"] .thread-actions-trigger')?.click();
    });
    await page.waitForSelector('[data-testid="chat-msg-menu"]:not([hidden])');
    await page.locator('[data-testid="chat-msg-menu"] button', { hasText: "選択" }).click();
    await page.waitForSelector("#agentSelectBar:not([hidden])");
    await swipeElement(page, '#agentFeed .thread-line[data-selecting="true"] .thread-copy', { startX: 260, startY: feedMidY, dx: -120, dy: 0 });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "select mode must block feed swipe");
    await page.locator("#agentSelectDone").click();
    await page.waitForSelector("#agentSelectBar", { state: "hidden" });

    // (c) History mode
    await page.locator("#agentHistory").click();
    await page.waitForSelector("#agentHistoryBar:not([hidden])");
    await swipeElement(page, "#agentFeed", { startX: 300, startY: feedMidY, dx: -120, dy: 0 });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "history mode must block feed swipe");
    await page.locator("#agentHistoryBack").click();
    await page.waitForSelector("#agentHistoryBar", { state: "hidden" });

    // (d) Session switcher sheet open (also verifies normal tap on #agentDestBtn opens sheet!)
    await page.locator("#agentDestBtn").tap();
    await page.waitForSelector("#agentSessionSheet[open]");
    await swipeElement(page, "#agentFeed", { startX: 300, startY: feedMidY, dx: -120, dy: 0 });
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "open session sheet must block feed swipe");
    await page.locator("#agentSessionSheetClose").tap();
    await page.waitForSelector("#agentSessionSheet", { state: "hidden" });

    // (e) Multi-touch cancels swipe cleanly
    await page.evaluate((y) => {
      const feed = document.getElementById("agentFeed")!;
      feed.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true, button: 0, pointerId: 41, clientX: 300, clientY: y }));
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "touch", isPrimary: true, button: 0, pointerId: 41, clientX: 220, clientY: y }));
      // Second finger arrives
      feed.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: false, button: 0, pointerId: 42, clientX: 160, clientY: y }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 41, clientX: 180, clientY: y }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: false, pointerId: 42, clientX: 160, clientY: y }));
    }, feedMidY);
    assert.equal(await page.locator("#agentName").textContent(), "AtlasBot", "multi-touch must cancel swipe");

    // --- Scroll <pre> all the way to the right, then swipe left -> MUST show edge hint and switch to BorealBot! ---
    await page.evaluate(() => {
      const pre = document.querySelector<HTMLElement>("#agentFeed .orig-md-pre.md-scroll")!;
      pre.scrollLeft = pre.scrollWidth - pre.clientWidth;
    });
    // Drag halfway past threshold without releasing to inspect edge hint & capture screenshot
    await swipeElement(page, "#agentFeed .orig-md-pre.md-scroll", {
      startX: 320,
      startY: preMetrics.y,
      dx: -96,
      dy: 0,
      release: false,
      pointerId: 50,
    });
    const hintMid = await page.evaluate(() => {
      const hint = document.getElementById("agentSwipeHint")!;
      return {
        hidden: hint.hidden,
        side: hint.dataset.side,
        ready: hint.dataset.ready,
        name: hint.querySelector('[data-testid="agent-swipe-hint-name"]')?.textContent ?? "",
        unread: hint.querySelector('[data-testid="agent-swipe-hint-unread"]')?.textContent ?? "",
      };
    });
    assert.equal(hintMid.hidden, false, "edge hint must appear during horizontal feed swipe");
    assert.equal(hintMid.side, "right", "left swipe must reveal right edge hint");
    assert.equal(hintMid.ready, "true", "dragging >= 64px must mark hint ready");
    assert.equal(hintMid.name, "BorealBot");
    assert.equal(hintMid.unread, "2", "edge hint must show neighbor bot unread count");

    // Release -> switches to BorealBot seamlessly WITHOUT closing dialog!
    // Also bump BorealBot recency so rail would reorder BorealBot ahead of AtlasBot in the background.
    state.bumpAgentRecency("BorealBot", NOW + 60_000);
    await page.evaluate((y) => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 50, clientX: 224, clientY: y }));
    }, preMetrics.y);

    await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
    await page.waitForSelector('[data-testid="chat-new-divider"]');
    assert.equal(
      await page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open),
      true,
      "dialog must remain open across bot switch",
    );
    assert.equal(await page.locator('[data-testid="chat-new-divider"]').textContent(), "ここから新着 2件");
    assert.equal(await page.locator("#agentDraft").inputValue(), "", "BorealBot must start with its own clean draft");
    assert.equal(await page.locator("#agentReplyBar").isHidden(), true, "AtlasBot quote must not leak to BorealBot");

    // Type a draft in BorealBot
    await page.locator("#agentDraft").fill("Borealの下書き");

    // Swipe left again -> CedarBot (index 2, end of rail)
    await swipeElement(page, "#agentFeed", { startX: 320, startY: feedMidY, dx: -100, dy: 0, pointerId: 51 });
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "CedarBot");

    // Boundary rubber-band at end (CedarBot is last -> swipe left must NOT wrap to AtlasBot)
    await swipeElement(page, "#agentFeed", { startX: 320, startY: feedMidY, dx: -110, dy: 0, release: false, pointerId: 52 });
    const edgeEndState = await page.evaluate(() => ({
      edge: document.getElementById("agentDialog")!.dataset.swipeEdge ?? "",
      tx: new DOMMatrixReadOnly(getComputedStyle(document.getElementById("agentFeed")!).transform).m41,
    }));
    assert.equal(edgeEndState.edge, "end");
    assert.ok(edgeEndState.tx < 0 && Math.abs(edgeEndState.tx) <= 28.5, `end rubber-band must be <= 28px, got ${edgeEndState.tx}`);
    await page.evaluate((y) => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 52, clientX: 210, clientY: y }));
    }, feedMidY);
    assert.equal(await page.locator("#agentName").textContent(), "CedarBot", "end boundary swipe must not wrap");

    // Reverse swipe right -> back to BorealBot (preserving BorealBot draft)
    await swipeElement(page, "#agentFeed", { startX: 100, startY: feedMidY, dx: 100, dy: 0, pointerId: 53 });
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
    await page.waitForFunction(() => (document.getElementById("agentDraft") as HTMLTextAreaElement).value === "Borealの下書き");

    // Reverse swipe right AGAIN -> back to AtlasBot (proving snapshot order stayed [AtlasBot, BorealBot, CedarBot]!)
    await swipeElement(page, "#agentFeed", { startX: 100, startY: feedMidY, dx: 100, dy: 0, pointerId: 54 });
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "AtlasBot");
    await page.waitForFunction(() => (document.getElementById("agentDraft") as HTMLTextAreaElement).value === "Atlasの下書きテキスト");
    assert.equal(await page.locator("#agentReplyBar").isVisible(), true, "AtlasBot quote reply must survive bot switch round-trip!");

    // --- Dest-bar swipe full cycle on AtlasBot (open sessions: Home [0], SWIPEDECK [1], ビルド設定の整理 [2]; closed excluded!) ---
    // Currently on SWIPEDECK (1). Swipe right -> Home (0)
    const destBox2 = (await page.locator("#agentDestBtn").boundingBox())!;
    // Capture mid dest-bar swipe in Dark mode
    await swipeElement(page, "#agentDestBtn", {
      startX: destBox2.x + 36,
      startY: destBox2.y + destBox2.height / 2,
      dx: 42,
      dy: 0,
      release: false,
      pointerId: 60,
    });
    const destMid = await page.evaluate(() => ({
      swiping: document.getElementById("agentDestBtn")!.dataset.swiping,
      ready: document.getElementById("agentDestBtn")!.dataset.swipeReady,
      overflowDialog: document.getElementById("agentDialog")!.scrollWidth - document.getElementById("agentDialog")!.clientWidth,
    }));
    assert.equal(destMid.swiping, "true");
    assert.equal(destMid.ready, "true");
    assert.equal(destMid.overflowDialog, 0, "dest swipe must maintain 0px dialog overflow");
    await page.evaluate(({ x, y }) => {
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 60, clientX: x, clientY: y }));
    }, { x: destBox2.x + 78, y: destBox2.y + destBox2.height / 2 });
    await page.waitForFunction(() => document.getElementById("agentDestTitle")?.textContent?.includes("Home"));

    // At Home (index 0): swipe right must NOT wrap around
    await swipeElement(page, "#agentDestBtn", {
      startX: destBox2.x + 36,
      startY: destBox2.y + destBox2.height / 2,
      dx: 48,
      dy: 0,
      pointerId: 61,
      dispatchClickAfter: true,
    });
    assert.ok((await page.locator("#agentDestTitle").textContent())?.includes("Home"), "dest swipe at start must not wrap");
    assert.equal(await page.evaluate(() => (document.getElementById("agentSessionSheet") as HTMLDialogElement).open), false);

    // Swipe left twice: Home (0) -> SWIPEDECK (1, restores draft & quote!) -> ビルド設定の整理 (2)
    await swipeElement(page, "#agentDestBtn", {
      startX: destBox2.x + 140,
      startY: destBox2.y + destBox2.height / 2,
      dx: -48,
      dy: 0,
      pointerId: 62,
    });
    await page.waitForFunction(() => document.getElementById("agentDestTitle")?.textContent?.includes("SWIPEDECK チャット実装"));
    assert.equal(await page.locator("#agentDraft").inputValue(), "Atlasの下書きテキスト");
    assert.equal(await page.locator("#agentReplyBar").isVisible(), true);

    await swipeElement(page, "#agentDestBtn", {
      startX: destBox2.x + 140,
      startY: destBox2.y + destBox2.height / 2,
      dx: -48,
      dy: 0,
      pointerId: 63,
    });
    await page.waitForFunction(() => document.getElementById("agentDestTitle")?.textContent?.includes("ビルド設定の整理"));

    // At last open session (2): swipe left must NOT enter closed session ("完了済みタスク") and must NOT wrap!
    await swipeElement(page, "#agentDestBtn", {
      startX: destBox2.x + 140,
      startY: destBox2.y + destBox2.height / 2,
      dx: -56,
      dy: 0,
      pointerId: 64,
      dispatchClickAfter: true,
    });
    assert.ok(
      (await page.locator("#agentDestTitle").textContent())?.includes("ビルド設定の整理"),
      "dest swipe must exclude closed conversations and never wrap",
    );

    assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
    await ctx.close();
  }
  console.log("PASS core feed bot swipe, snapshot lock, draft/quote preservation, guards, <pre>/<table> protection, and dest-bar swipe.");

  // -------------------------------------------------------------------------
  // 1b. Clean symmetric 412px @2x Dark & Light screenshot capture (fresh unread state each)
  // -------------------------------------------------------------------------
  if (CAPTURE_DIR) {
    for (const mode of ["dark", "light"] as const) {
      const state = makeMultiBotState();
      const ctx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale: "ja-JP",
        serviceWorkers: "block",
        reducedMotion: "no-preference",
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(12_000);
      let longMainTitle: string | null = null;
      await attachMockRoutes(page, state, { longTitleOverride: () => longMainTitle });
      await page.goto(root + "/", { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #ledbar:not([hidden])");
      await page.evaluate(
        (m) =>
          new Promise<void>((resolve) => {
            const w = window as Window & {
              swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void };
            };
            w.swipedeckPrefs?.set({ scheme: "ink", mode: m }, { animate: false });
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
        mode,
      );

      await page.locator('[data-testid="bot-led-AtlasBot"]').tap();
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForSelector("#agentDestBtn:visible");
      // Wait for #agentDialog open entrance animation to finish completely (opacity: 1)
      await page.waitForFunction(() => {
        const dlg = document.getElementById("agentDialog")!;
        return dlg.getAnimations().every((a) => a.playState !== "running") && getComputedStyle(dlg).opacity === "1";
      });

      // Switch to SWIPEDECK チャット実装 so resting state is clean and unread BorealBot=2 is still fresh
      const destBoxInit = (await page.locator("#agentDestBtn").boundingBox())!;
      await swipeElement(page, "#agentDestBtn", {
        startX: destBoxInit.x + 40,
        startY: destBoxInit.y + destBoxInit.height / 2,
        dx: 48,
        dy: 0,
        pointerId: 101,
      });
      await page.waitForFunction(() =>
        document.getElementById("agentDestTitle")?.textContent?.includes("SWIPEDECK チャット実装"),
      );
      await page.waitForTimeout(260);
      await page.screenshot({ path: join(CAPTURE_DIR, `01-rest-${mode}.png`) });

      // 02: Mid feed swipe showing BorealBot edge hint WITH unread badge "2"
      const feedBox = (await page.locator("#agentFeed").boundingBox())!;
      const feedMidY = feedBox.y + feedBox.height * 0.5;
      await swipeElement(page, "#agentFeed", {
        startX: 320,
        startY: feedMidY,
        dx: -96,
        dy: 0,
        release: false,
        pointerId: 102,
      });
      await page.waitForSelector('[data-testid="agent-swipe-hint-unread"]');
      await page.waitForTimeout(80);
      await page.screenshot({ path: join(CAPTURE_DIR, `02-bot-swipe-hint-${mode}.png`) });

      // 03: Release -> BorealBot switched WITH "ここから新着 2件" divider
      await page.evaluate((y) => {
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            pointerType: "touch",
            isPrimary: true,
            pointerId: 102,
            clientX: 224,
            clientY: y,
          }),
        );
      }, feedMidY);
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
      await page.waitForSelector('[data-testid="chat-new-divider"]');
      await page.waitForTimeout(260);
      await page.screenshot({ path: join(CAPTURE_DIR, `03-bot-switched-${mode}.png`) });

      // Return to AtlasBot with a long conversation title for P2-1 destination-bar right-swipe capture
      longMainTitle = "SWIPEDECK チャット実装：モバイル横スワイプと送信先バー詳細確認スレッド";
      await swipeElement(page, "#agentFeed", { startX: 100, startY: feedMidY, dx: 100, dy: 0, pointerId: 103 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "AtlasBot");
      await page.waitForFunction(() =>
        document.getElementById("agentDestTitle")?.textContent?.includes("モバイル横スワイプと送信先バー詳細確認スレッド"),
      );
      await page.waitForTimeout(260);

      // 04: Mid dest-bar right swipe (dx=+70px, long title clipped cleanly with 0px chevron overlap)
      const destBox = (await page.locator("#agentDestBtn").boundingBox())!;
      await swipeElement(page, "#agentDestBtn", {
        startX: destBox.x + 40,
        startY: destBox.y + destBox.height / 2,
        dx: 70,
        dy: 0,
        release: false,
        pointerId: 104,
      });
      await page.waitForTimeout(80);
      const shotOverlap = await page.evaluate(() => {
        const title = document.getElementById("agentDestTitle")!.getBoundingClientRect();
        const clip = document.querySelector<HTMLElement>("#agentDestBtn .cs-dcol-clip")!.getBoundingClientRect();
        const chev = document.querySelector<SVGElement>("#agentDestBtn > svg.line-icon")!.getBoundingClientRect();
        return {
          titleRight: Math.round(title.right * 10) / 10,
          clipRight: Math.round(clip.right * 10) / 10,
          chevLeft: Math.round(chev.left * 10) / 10,
        };
      });
      assert.ok(
        shotOverlap.titleRight <= shotOverlap.chevLeft && shotOverlap.clipRight <= shotOverlap.chevLeft,
        `04-dest-swipe-${mode}: long title overlapped chevron: ${JSON.stringify(shotOverlap)}`,
      );
      await page.screenshot({ path: join(CAPTURE_DIR, `04-dest-swipe-${mode}.png`) });

      // 05: Release -> switched to Home cleanly
      await page.evaluate(
        ({ x, y }) => {
          window.dispatchEvent(
            new PointerEvent("pointerup", {
              bubbles: true,
              pointerType: "touch",
              isPrimary: true,
              pointerId: 104,
              clientX: x,
              clientY: y,
            }),
          );
        },
        { x: destBox.x + 110, y: destBox.y + destBox.height / 2 },
      );
      await page.waitForFunction(() => document.getElementById("agentDestTitle")?.textContent?.includes("Home"));
      await page.waitForTimeout(260);
      await page.screenshot({ path: join(CAPTURE_DIR, `05-dest-switched-${mode}.png`) });

      await ctx.close();
    }
  }

  // -------------------------------------------------------------------------
  // 2. All 26 themes WCAG AA contrast + 0px overflow across 360/393/412/1440px
  // -------------------------------------------------------------------------
  {
    const state = makeMultiBotState();
    const ctx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    await attachMockRoutes(page, state);
    await page.goto(root + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #ledbar:not([hidden])");
    await page.locator('[data-testid="bot-led-AtlasBot"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForSelector("#agentDestBtn:visible");

    // Hold active horizontal swipe so #agentSwipeHint (with BorealBot + unread badge "2") is visible for auditing
    const feedBox = (await page.locator("#agentFeed").boundingBox())!;
    await swipeElement(page, "#agentFeed", {
      startX: 300,
      startY: feedBox.y + feedBox.height * 0.5,
      dx: -92,
      dy: 0,
      release: false,
      pointerId: 80,
    });
    await page.waitForSelector('#agentSwipeHint:not([hidden])[data-ready="true"]');

    const presets = ["smoke", "sage", "cobalt", "sand", "plum", "ink"] as const;
    let audited = 0;
    let minContrast = 99;
    for (const scheme of presets) {
      for (const mode of ["light", "dark"] as const) {
        await page.evaluate(
          ({ s, m }) =>
            new Promise<void>((resolve) => {
              document.documentElement.removeAttribute("data-design");
              const w = window as Window & {
                swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void };
              };
              w.swipedeckPrefs?.set({ scheme: s, mode: m }, { animate: false });
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }),
          { s: scheme, m: mode },
        );
        const r = await auditSwipeTheme(page, `${scheme}-${mode}`);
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
        ({ id, m }) =>
          new Promise<void>((resolve) => {
            const w = window as Window & {
              swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void };
            };
            w.swipedeckPrefs?.set({ scheme: "ink", mode: m }, { animate: false });
            document.documentElement.setAttribute("data-design", id);
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
        { id: d.id, m: d.mode },
      );
      const r = await auditSwipeTheme(page, d.id);
      minContrast = Math.min(minContrast, ...Object.values(r.checks));
      audited++;
    }

    // Check 0px horizontal overflow across 360 / 393 / 412 / 1440px
    await page.evaluate(() => {
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, o?: { animate?: boolean }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" }, { animate: false });
    });
    for (const width of [360, 393, 412, 1440]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 812 });
      await page.waitForTimeout(50);
      const ov = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - window.innerWidth,
        dlg: document.getElementById("agentDialog")!.scrollWidth - document.getElementById("agentDialog")!.clientWidth,
      }));
      assert.deepEqual(ov, { doc: 0, dlg: 0 }, `viewport ${width}px must have 0px overflow`);
    }

    await ctx.close();
    console.log(
      `PASS theme & responsive audit: ${audited} themes verified (min WCAG=${minContrast.toFixed(2)}:1, 0px overflow at 360/393/412/1440px, >=44px targets, transparent tap highlight, 8-Bit/Terminal 0px sharp).`,
    );
  }

  // -------------------------------------------------------------------------
  // 3. --demo mode non-regression & safe bot swipe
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
        viewport: { width: 412, height: 915 },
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
      await page.waitForSelector("body[data-ready] #ledbar:not([hidden])");

      const demoBots = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")).map((b) => b.dataset.bot!),
      );
      assert.ok(demoBots.length >= 2, `expected >= 2 demo bots, got ${demoBots.length}`);
      await page.locator(`[data-testid="bot-led-${demoBots[0]}"]`).tap();
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForSelector("#agentDestBtn:visible");
      const firstName = await page.locator("#agentName").textContent();

      const feedBox = (await page.locator("#agentFeed").boundingBox())!;
      await swipeElement(page, "#agentFeed", {
        startX: 320,
        startY: feedBox.y + feedBox.height * 0.5,
        dx: -100,
        dy: 0,
        pointerId: 90,
      });
      await page.waitForFunction(
        (prev) => document.getElementById("agentName")?.textContent !== prev,
        firstName,
      );
      assert.deepEqual(errors, [], `demo mode page errors: ${errors.join("; ")}`);
      await ctx.close();
    } finally {
      demoServer.server.stop(true);
    }
    console.log("PASS --demo mode bot swipe & non-regression.");
  }

  // -------------------------------------------------------------------------
  // 4. Real-server (stateless AgentChat + OrcaChats + InboxChats, ZERO page.route)
  //    + Real Chromium CDP Touch regressions for P1-1, P1-2, P1-3, P2-1
  // -------------------------------------------------------------------------
  {
    const realDir = mkdtempSync(join(tmpdir(), "sd-chat-swipe-real-"));
    const realSecret = randomUUID() + randomUUID();
    const realNow = Date.now();
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

    const atlasHomeId = "orca-atlas-home";
    const atlasWorkId = "orca-atlas-work";
    const atlasLongId = "orca-atlas-long";
    const borealHomeId = "orca-boreal-home";
    const borealSideId = "orca-boreal-side";
    const LONG_TITLE =
      "超長い会話タイトルの右スワイプ時シェブロン重なりゼロ検証用モバイル送信先スレッド設定";

    const atlasCardItem = {
      number: 401,
      status: "needs-you",
      title: "チャットスワイプ実装の最終確認",
      owner: { name: "AtlasBot" },
      chat: { id: atlasWorkId, title: "SWIPEDECK チャット実装", kind: "side" },
      question: { eventId: "ev-401", text: "この構成で進めますか？" },
    };

    const entriesByChatId: Record<string, RawAgentReadEntry[]> = {
      [atlasHomeId]: [
        { kind: "message", role: "user", text: "Atlas Home のメモ" },
        { kind: "message", role: "assistant", text: "Atlas Home の応答です。" },
      ],
      [atlasWorkId]: [
        { kind: "message", role: "user", text: "作業スレの進捗を教えて" },
        { kind: "message", role: "assistant", text: "SWIPEDECK チャット実装の作業スレです。引用テスト用のメッセージです。" },
      ],
      [atlasLongId]: [
        { kind: "message", role: "user", text: "長いタイトル確認" },
        { kind: "message", role: "assistant", text: "長い会話タイトルの送信先バースワイプ確認用メッセージです。" },
      ],
      [borealHomeId]: [
        { kind: "message", role: "user", text: "Boreal 側の状況は？" },
        { kind: "message", role: "assistant", text: "Boreal Home は正常稼働中です。" },
      ],
      [borealSideId]: [
        { kind: "message", role: "user", text: "デザイン確認をお願いします" },
        { kind: "message", role: "assistant", text: "デザイン配色レビューを完了しました。" },
      ],
    };

    const realSrv = startServer({
      host: "127.0.0.1",
      port: 0,
      providers: "all",
      liveEnabled: true,
      demoMode: false,
      historyStorePath: join(realDir, "history.json"),
      chatAttachmentsDir: join(realDir, "attachments"),
      inboxStorePath: null,
      inboxToken: realSecret,
      lexiconPath: null,
      railPrefsPath: null,
      demoShareEnabled: false,
      publicUrl: null,
      allowedHosts: ["127.0.0.1"],
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      runner: async (args) => {
        switch (args.slice(0, 2).join(" ")) {
          case "bot list":
            return ok({
              bots: [
                { id: "bot-atlas", name: "AtlasBot", paused: false, chats: { count: 3 } },
                { id: "bot-boreal", name: "BorealBot", paused: false, chats: { count: 2 } },
              ],
            });
          case "bot chats": {
            const botIdx = args.indexOf("--bot");
            const botName = botIdx >= 0 ? args[botIdx + 1] : args[2];
            if (botName === "AtlasBot") {
              return ok({
                bot: "AtlasBot",
                chats: [
                  {
                    id: atlasHomeId,
                    title: "Home",
                    home: true,
                    lastActivityAt: realNow - 4 * HOUR,
                    lastAsked: "Atlas Home のメモ",
                    lastSaid: "Atlas Home の応答です。",
                  },
                  {
                    id: atlasWorkId,
                    title: "SWIPEDECK チャット実装",
                    home: false,
                    lastActivityAt: realNow - 2 * MIN,
                    lastAsked: "作業スレの進捗を教えて",
                    lastSaid: "SWIPEDECK チャット実装の作業スレです。引用テスト用のメッセージです。",
                  },
                  {
                    id: atlasLongId,
                    title: LONG_TITLE,
                    home: false,
                    lastActivityAt: realNow - 5 * MIN,
                    lastAsked: "長いタイトル確認",
                    lastSaid: "長い会話タイトルの送信先バースワイプ確認用メッセージです。",
                  },
                ],
              });
            }
            if (botName === "BorealBot") {
              return ok({
                bot: "BorealBot",
                chats: [
                  {
                    id: borealHomeId,
                    title: "Home",
                    home: true,
                    lastActivityAt: realNow - 3 * HOUR,
                    lastAsked: "Boreal 側の状況は？",
                    lastSaid: "Boreal Home は正常稼働中です。",
                  },
                  {
                    id: borealSideId,
                    title: "デザイン配色レビュー",
                    home: false,
                    lastActivityAt: realNow - 4 * MIN,
                    lastAsked: "デザイン確認をお願いします",
                    lastSaid: "デザイン配色レビューを完了しました。",
                  },
                ],
              });
            }
            return ok({ bot: botName, chats: [] });
          }
          case "bot item":
            return ok(
              args[2] === "list"
                ? { items: [atlasCardItem], counts: { needs_you: 1 } }
                : { item: atlasCardItem, events: [] },
            );
          case "agent read": {
            const id = args[2] ?? "";
            return ok({
              orcaSessionId: id,
              kind: "chat",
              state: "done",
              entries: entriesByChatId[id] ?? [],
            });
          }
          case "agent send": {
            const idIdx = args.indexOf("--id");
            const id = idIdx >= 0 ? (args[idIdx + 1] ?? "") : (args[2] ?? "");
            const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
            const sentText = textArg.slice("--text=".length);
            const list = (entriesByChatId[id] ??= []);
            list.push(
              { kind: "message", role: "user", text: sentText },
              { kind: "message", role: "assistant", text: "SWIPEDECK チャット実装の作業スレ応答です。引用テスト用メッセージ。" },
            );
            return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
          }
          default:
            throw new Error("unexpected mock Orca CLI in real chat-swipe E2E: " + args.join(" "));
        }
      },
      log: () => {},
    });

    try {
      const realRoot = realSrv.server.url.origin;
      const pollInbox = async (body: Record<string, unknown>) => {
        const res = await fetch(realRoot + "/api/inbox/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + realSecret },
          body: JSON.stringify({ action: "poll", ...body }),
        });
        assert.equal(res.status, 200, "inbox poll must succeed");
        return res.json();
      };

      // Seed CedarBot with 2 open external Inbox sessions (no card -> stateless read returns selected=undefined)
      const cedarAlphaId = randomUUID();
      const cedarBetaId = randomUUID();
      const CEDAR_ALPHA_LONG =
        "Session-Alpha：超長い外部インボックス会話タイトル右スワイプ時シェブロン重なりゼロ確認";
      await pollInbox({ agent: "CedarBot", session: CEDAR_ALPHA_LONG, channelId: cedarAlphaId });
      await pollInbox({ agent: "CedarBot", session: "Session-Beta", channelId: cedarBetaId });

      // Seed OfflineExtBot with 0 open channels and 1 history entry -> triggers auto-history read-only fallback
      realSrv.app.providerRegistry.history.add({
        agent: "OfflineExtBot",
        source: "inbox",
        title: "オフライン外部ボットの過去回答",
        summary: "履歴からの脱出スワイプ検証用レコードです。",
        kind: "decide",
        cardId: "inbox:offline-ext-hist-1",
        itemNumber: 446,
      });

      const ctx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale: "ja-JP",
        serviceWorkers: "block",
        reducedMotion: "no-preference",
      });
      const page = await ctx.newPage();
      page.setDefaultTimeout(12_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const cdp = await ctx.newCDPSession(page);

      // Zero page.route interception: every /api/agent/* call hits the real AgentChat server!
      await page.goto(realRoot + "/", { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #ledbar:not([hidden])");

      const railBots = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")).map((b) => b.dataset.bot),
      );
      assert.deepEqual(
        railBots,
        ["AtlasBot", "BorealBot", "OfflineExtBot", "CedarBot"],
        `unexpected real-server rail order: ${JSON.stringify(railBots)}`,
      );

      // --- Regression 1 (P1-1): Non-Home conversation with draft + quote reply + PNG attachment round-trip ---
      await page.locator('[data-testid="bot-led-AtlasBot"]').tap();
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForSelector("#agentDestBtn:visible");
      await page.locator("#agentDestBtn").tap();
      await page.waitForSelector("#agentSessionSheet[open]");
      await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "SWIPEDECK チャット実装" }).tap();
      await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
      await page.waitForFunction(() =>
        document.getElementById("agentDestTitle")?.textContent?.includes("SWIPEDECK チャット実装"),
      );
      // Send one real message so OrcaChats.sync produces a genuine confirmed agent reply bubble for quote-reply
      await page.locator("#agentDraft").fill("作業スレの確認をお願いします");
      await page.locator("#agentSend").tap();
      await page.waitForSelector('#agentFeed .thread-line[data-role="agent"]');

      // Set draft, quote reply, and PNG attachment
      await page.locator("#agentDraft").fill("作業スレの大切な下書き");
      await page.evaluate(() => {
        document
          .querySelector<HTMLButtonElement>('#agentFeed .thread-line[data-role="agent"] .thread-actions-trigger')
          ?.click();
      });
      await page.waitForSelector('[data-testid="chat-msg-menu"]:not([hidden])');
      await page.locator('[data-testid="chat-msg-menu"] button', { hasText: "返信" }).click();
      await page.waitForSelector("#agentReplyBar:not([hidden])");
      await page.locator("#agentAttachInput").setInputFiles({
        name: "audit-diagram.png",
        mimeType: "image/png",
        buffer: TINY_PNG,
      });
      await page.waitForSelector('#agentStaging:not([hidden]) [data-testid="staged-item-image"]:not([data-uploading="true"])');

      const feedBox = (await page.locator("#agentFeed").boundingBox())!;
      const feedMidY = feedBox.y + feedBox.height * 0.45;

      // Real CDP touch swipe left -> BorealBot (must not leak AtlasBot's draft/quote/attachment)
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
      await page.waitForSelector("#agentDestBtn:visible");
      assert.equal(await page.locator("#agentDraft").inputValue(), "", "AtlasBot draft must not leak to BorealBot");
      assert.equal(await page.locator("#agentReplyBar").isHidden(), true, "AtlasBot quote must not leak to BorealBot");
      assert.equal(await page.locator("#agentStaging").isHidden(), true, "AtlasBot PNG staging must not leak to BorealBot");

      // Real CDP touch swipe right -> back to AtlasBot: MUST keep non-Home conversation + draft + quote + PNG!
      await cdpTouchSwipe(cdp, { startX: 90, startY: feedMidY, dx: 150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "AtlasBot");
      await page.waitForFunction(() =>
        document.getElementById("agentDestTitle")?.textContent?.includes("SWIPEDECK チャット実装"),
      );
      await page.waitForTimeout(220);
      assert.ok(
        (await page.locator("#agentDestTitle").textContent())?.includes("SWIPEDECK チャット実装"),
        "P1-1: non-Home conversation must NOT reset to Home on bot round-trip",
      );
      assert.equal(
        await page.locator("#agentDraft").inputValue(),
        "作業スレの大切な下書き",
        "P1-1: draft must survive real-server bot round-trip",
      );
      assert.equal(await page.locator("#agentReplyBar").isVisible(), true, "P1-1: quote reply bar must survive round-trip");
      assert.equal(
        await page.locator('#agentStaging:not([hidden]) img[alt="audit-diagram.png"]').count(),
        1,
        "P1-1: staged PNG attachment must survive round-trip",
      );

      // --- Regression 2 (P1-1): Card / Dock origin non-Home conversation round-trip ---
      await page.locator("#agentClose").tap();
      await page.waitForSelector("#agentDialog", { state: "hidden" });
      await page.waitForSelector('[data-testid="dock-chat-btn"]:visible');
      await page.locator('[data-testid="dock-chat-btn"]').tap();
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForFunction(() =>
        document.getElementById("agentDestTitle")?.textContent?.includes("SWIPEDECK チャット実装"),
      );
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
      await cdpTouchSwipe(cdp, { startX: 90, startY: feedMidY, dx: 150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "AtlasBot");
      await page.waitForTimeout(220);
      assert.ok(
        (await page.locator("#agentDestTitle").textContent())?.includes("SWIPEDECK チャット実装"),
        "P1-1: card/dock-origin non-Home conversation must NOT reset to Home on bot round-trip",
      );

      // --- Regression 4 (P1-2): External offline bot (0 open channels, history only) swipe escape ---
      // Rail order: AtlasBot (0) -> BorealBot (1) -> OfflineExtBot (2) -> CedarBot (3)
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "OfflineExtBot");
      await page.waitForSelector('#agentDialog[data-view="history"][data-offline-external="true"]');
      assert.equal(await page.locator("#agentHistoryBack").isHidden(), true, "auto-history read-only view hides back button");
      assert.equal(await page.locator(".thread-record").count(), 1, "OfflineExtBot must display its history record");

      // Reverse swipe right -> MUST escape OfflineExtBot back to BorealBot with clean reset!
      await cdpTouchSwipe(cdp, { startX: 90, startY: feedMidY, dx: 150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "BorealBot");
      await page.waitForSelector('#agentDialog[data-view="messages"]');
      await page.waitForSelector("#agentInput:visible");
      const escapedState = await page.evaluate(() => {
        const dlg = document.getElementById("agentDialog")!;
        const ta = document.getElementById("agentDraft") as HTMLTextAreaElement;
        return {
          view: dlg.dataset.view,
          offlineExternal: dlg.dataset.offlineExternal ?? "",
          historyBarHidden: document.getElementById("agentHistoryBar")!.hidden,
          draftDisabled: ta.disabled,
          draftReadOnly: ta.readOnly,
        };
      });
      assert.deepEqual(escapedState, {
        view: "messages",
        offlineExternal: "",
        historyBarHidden: true,
        draftDisabled: false,
        draftReadOnly: false,
      });

      // Swipe left back into OfflineExtBot and continue left -> CedarBot (proves both directions escape!)
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "OfflineExtBot");
      await page.waitForSelector('#agentDialog[data-view="history"][data-offline-external="true"]');
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "CedarBot");
      await page.waitForSelector("#agentDestBtn:visible");

      // --- Regression 3 (P1-1): Multi-session external Inbox bot (CedarBot) round-trip ---
      // Stateless real server initially returns selected=undefined ("送信先を選ぶ") for 2 open Inbox sessions
      assert.ok(
        (await page.locator("#agentDestTitle").textContent())?.includes("送信先を選ぶ"),
        "CedarBot with 2 open Inbox sessions should start unselected before user chooses",
      );
      await page.locator("#agentDestBtn").tap();
      await page.waitForSelector("#agentSessionSheet[open]");
      await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "Session-Alpha" }).tap();
      await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
      await page.waitForSelector("#agentInput:visible");
      assert.ok((await page.locator("#agentDestTitle").textContent())?.includes("Session-Alpha"));
      await page.locator("#agentDraft").fill("Cedarの下書き");

      // Swipe away to OfflineExtBot and return to CedarBot -> must keep Session-Alpha & input & draft!
      await cdpTouchSwipe(cdp, { startX: 90, startY: feedMidY, dx: 150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "OfflineExtBot");
      await cdpTouchSwipe(cdp, { startX: 320, startY: feedMidY, dx: -150, dy: 0 });
      await page.waitForFunction(() => document.getElementById("agentName")?.textContent === "CedarBot");
      await page.waitForTimeout(220);
      assert.ok(
        (await page.locator("#agentDestTitle").textContent())?.includes("Session-Alpha"),
        "P1-1: multi-session external Inbox bot must NOT reset to '送信先を選ぶ' on round-trip",
      );
      assert.equal(await page.locator("#agentInput").isVisible(), true, "P1-1: CedarBot input must remain visible");
      assert.equal(
        await page.locator("#agentDraft").inputValue(),
        "Cedarの下書き",
        "P1-1: CedarBot draft must survive round-trip",
      );

      // --- Regression 5b (P2-1 WITH nextUnreadBtn visible): Deliver real unread reply on CedarBot Session-Beta ---
      // First switch to Session-Beta, send 1 message, then return to Session-Alpha (long title) and push a real Inbox reply!
      await page.locator("#agentDestBtn").tap();
      await page.waitForSelector("#agentSessionSheet[open]");
      await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "Session-Beta" }).tap();
      await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
      await page.waitForFunction(() => document.getElementById("agentDestTitle")?.textContent?.includes("Session-Beta"));
      await page.locator("#agentDraft").fill("Beta ping");
      await page.locator("#agentSend").tap();
      await page.waitForSelector('.thread-line.out[data-state="queued"]');
      const betaPoll = (await pollInbox({ agent: "CedarBot", session: "Session-Beta", channelId: cedarBetaId })) as {
        messages?: Array<{ id: string }>;
      };
      assert.ok(betaPoll.messages && betaPoll.messages.length >= 1, "expected queued message on Session-Beta");
      // Return to Session-Alpha (long title) BEFORE pushing reply to Session-Beta so Session-Beta becomes unread!
      await page.locator("#agentDestBtn").tap();
      await page.waitForSelector("#agentSessionSheet[open]");
      await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "Session-Alpha" }).tap();
      await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
      await page.waitForFunction(() => document.getElementById("agentDestTitle")?.textContent?.includes("Session-Alpha"));
      await pollInbox({
        agent: "CedarBot",
        session: "Session-Beta",
        channelId: cedarBetaId,
        action: "reply",
        replyTo: betaPoll.messages[0]!.id,
        text: "Session-Beta からの新着返答です",
        requestId: randomUUID(),
      });
      await page.waitForSelector("#agentNextUnreadBtn:visible", { timeout: 6_000 });

      // (P2-1b) Long title right swipe (dx = +70px) WITH nextUnreadBtn visible (pillShift=0, full colShift!) -> 0px overlap!
      const destBoxWithUnread = (await page.locator("#agentDestBtn").boundingBox())!;
      await cdpTouchSwipe(cdp, {
        startX: Math.max(40, destBoxWithUnread.x + 32),
        startY: destBoxWithUnread.y + destBoxWithUnread.height / 2,
        dx: 70,
        dy: 0,
        release: false,
      });
      await page.waitForTimeout(80);
      const overlapWithUnread = await page.evaluate(() => {
        const title = document.getElementById("agentDestTitle")!.getBoundingClientRect();
        const clip = document.querySelector<HTMLElement>("#agentDestBtn .cs-dcol-clip")!.getBoundingClientRect();
        const chev = document.querySelector<SVGElement>("#agentDestBtn > svg.line-icon")!.getBoundingClientRect();
        const pill = document.getElementById("agentDestBtn")!.getBoundingClientRect();
        const nextBtn = document.getElementById("agentNextUnreadBtn")!.getBoundingClientRect();
        return {
          swiping: document.getElementById("agentDestBtn")!.dataset.swiping ?? "",
          titleRight: Math.round(title.right * 10) / 10,
          clipRight: Math.round(clip.right * 10) / 10,
          chevLeft: Math.round(chev.left * 10) / 10,
          pillRight: Math.round(pill.right * 10) / 10,
          nextLeft: Math.round(nextBtn.left * 10) / 10,
          overlapPx: Math.max(0, Math.round((title.right - chev.left) * 10) / 10),
        };
      });
      assert.equal(overlapWithUnread.swiping, "true", "P2-1b: dest swipe must be active with nextUnreadBtn visible");
      assert.equal(
        overlapWithUnread.overlapPx,
        0,
        `P2-1b: long title overlapped chevron with nextUnreadBtn visible: ${JSON.stringify(overlapWithUnread)}`,
      );
      assert.ok(
        overlapWithUnread.clipRight <= overlapWithUnread.chevLeft,
        `P2-1b: clip box must stay left of chevron: ${JSON.stringify(overlapWithUnread)}`,
      );
      assert.ok(
        overlapWithUnread.pillRight <= overlapWithUnread.nextLeft,
        `P2-1b: pill must not collide with nextUnreadBtn: ${JSON.stringify(overlapWithUnread)}`,
      );
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      await page.waitForTimeout(100);

      // --- Regression 5a (P1-3 & P2-1a WITHOUT nextUnreadBtn): Dest-bar 28px edge guard + long title right-swipe ---
      await page.locator("#agentClose").tap();
      await page.waitForSelector("#agentDialog", { state: "hidden" });
      await page.locator('[data-testid="bot-led-AtlasBot"]').tap();
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForSelector("#agentDestBtn:visible");

      // Pick the long-titled open conversation on AtlasBot
      await page.locator("#agentDestBtn").tap();
      await page.waitForSelector("#agentSessionSheet[open]");
      await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "超長い会話タイトル" }).tap();
      await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
      await page.waitForFunction(() =>
        document.getElementById("agentDestTitle")?.textContent?.includes("超長い会話タイトル"),
      );

      const destBoxReal = (await page.locator("#agentDestBtn").boundingBox())!;
      const destMidY = destBoxReal.y + destBoxReal.height / 2;

      // (P1-3) Left edge within 28px (x = 20px) right touch swipe MUST be ignored!
      await cdpTouchSwipe(cdp, { startX: 20, startY: destMidY, dx: 70, dy: 0 });
      await page.waitForTimeout(160);
      assert.ok(
        (await page.locator("#agentDestTitle").textContent())?.includes("超長い会話タイトル"),
        "P1-3: dest-bar swipe starting at x=20px (<28px edge guard) must NOT switch conversations",
      );

      // (P1-3) Right edge within 28px (x = 392px on 412px screen) left touch swipe MUST also be ignored!
      await cdpTouchSwipe(cdp, { startX: 392, startY: destMidY, dx: -70, dy: 0 });
      await page.waitForTimeout(160);
      assert.ok(
        (await page.locator("#agentDestTitle").textContent())?.includes("超長い会話タイトル"),
        "P1-3: dest-bar swipe starting at x=392px (>innerWidth-28px edge guard) must NOT switch conversations",
      );

      // (P2-1a) Long title right swipe (dx = +70px) WITHOUT nextUnreadBtn -> 0px overlap with chevron!
      assert.equal(await page.locator("#agentNextUnreadBtn").isHidden(), true);
      await cdpTouchSwipe(cdp, { startX: 60, startY: destMidY, dx: 70, dy: 0, release: false });
      await page.waitForTimeout(80);
      const overlapNoUnread = await page.evaluate(() => {
        const title = document.getElementById("agentDestTitle")!.getBoundingClientRect();
        const clip = document.querySelector<HTMLElement>("#agentDestBtn .cs-dcol-clip")!.getBoundingClientRect();
        const chev = document.querySelector<SVGElement>("#agentDestBtn > svg.line-icon")!.getBoundingClientRect();
        return {
          swiping: document.getElementById("agentDestBtn")!.dataset.swiping ?? "",
          titleRight: Math.round(title.right * 10) / 10,
          clipRight: Math.round(clip.right * 10) / 10,
          chevLeft: Math.round(chev.left * 10) / 10,
          overlapPx: Math.max(0, Math.round((title.right - chev.left) * 10) / 10),
        };
      });
      assert.equal(overlapNoUnread.swiping, "true", "P2-1a: dest swipe must be active");
      assert.equal(
        overlapNoUnread.overlapPx,
        0,
        `P2-1a: long title overlapped chevron without nextUnreadBtn: ${JSON.stringify(overlapNoUnread)}`,
      );
      assert.ok(
        overlapNoUnread.clipRight <= overlapNoUnread.chevLeft,
        `P2-1a: clip box must stay left of chevron: ${JSON.stringify(overlapNoUnread)}`,
      );
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });

      assert.deepEqual(errors, [], `real-server CDP regression page errors: ${errors.join("; ")}`);
      await ctx.close();
      console.log(
        "PASS real-server + real CDP touch regressions: P1-1 (non-Home draft/quote/PNG, card/dock origin, multi-session Inbox), P1-2 (offline auto-history escape), P1-3 (dest 28px edge guard), P2-1 (long title 0px overlap with/without nextUnreadBtn).",
      );
    } finally {
      realSrv.app.inbox?.dispose();
      realSrv.server.stop(true);
      rmSync(realDir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
  app.inbox?.dispose();
  server.stop(true);
}
