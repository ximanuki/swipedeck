// Item #375 Phase 2 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, zero real Orca):
//   - Rail Option 1: bottom-right small speech-bubble SVG badge on Bot rail avatar (no collision with needs-you dot)
//   - Entry Option B: quiet 1-tap unread chip near header/rail (bottom dock 4 buttons untouched, card bottom 10px / CTA ~22px non-regression)
//   - Agent Chat: 1-tap auto-opens latest unread session; subtle `●` dot in session switcher ONLY when >=2 sessions had unread,
//     and clears automatically when switching to the remaining unread session
//   - Cross-reload & 2nd-client read-state persistence (chat-read-state.json 0o600)
//   - All 16 theme variants audited: WCAG AA >= 4.5:1, 0px horizontal overflow (360/393/1440), >= 44px tap target,
//     8-Bit & Terminal 0px sharp corners preserved
//   - Captures 4 @2x PNGs (strictly IHDR,IDAT,IEND chunks, zero PII) into .jade/chat-unread-impl-shots/

import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "chat-unread-impl-shots");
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
  if (!found) throw new Error("Set SWIPEDECK_CHROME to your Chrome/Chromium executable.");
  return found;
}

/** Strips ancillary PNG chunks so output contains strictly IHDR, IDAT, IEND. */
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

interface ThemeAudit {
  id: string;
  overflowPage: number;
  chipTapHeight: number;
  dockBtnCount: number;
  dockHeight: number;
  minContrast: number;
  worstElement: string;
  retroRadii: Record<string, string>;
}

async function auditUnreadInCurrentTheme(page: Page, id: string): Promise<ThemeAudit> {
  return page.evaluate((themeId) => {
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
      let rgb: [number, number, number] = [255, 255, 255];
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
    const contrast = (a: [number, number, number], b: [number, number, number]): number => {
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };

    const targets: Array<{ name: string; el: Element | null }> = [
      { name: "rail-bubble", el: document.querySelector('[data-testid="bot-unread-badge"]') },
      { name: "chip-label", el: document.querySelector("#chatUnreadChip .cuc-label") },
      { name: "chip-chevron", el: document.querySelector("#chatUnreadChip .cuc-chevron") },
      { name: "chip-icon", el: document.querySelector("#chatUnreadChip .cuc-icon") },
    ];
    let minContrast = 99;
    let worstElement = "none";
    for (const item of targets) {
      if (!item.el) continue;
      const bg = resolveBg(item.el);
      const fg = composite(parseColor(getComputedStyle(item.el).color), bg);
      const ratio = contrast(fg, bg);
      if (ratio < minContrast) {
        minContrast = ratio;
        worstElement = `${item.name}=${ratio.toFixed(2)}`;
      }
    }

    const chip = document.getElementById("chatUnreadChip")!;
    const dockGrid = document.querySelector<HTMLElement>(".dock-grid")!;
    const dockBtns = document.querySelectorAll(".dock .dock-btn");

    const retroSelectors: Record<string, string> = {
      "rail-bubble": '[data-testid="bot-unread-badge"]',
      "chip-pill": "#chatUnreadChip .cuc-pill",
      "chip-icon": "#chatUnreadChip .cuc-icon",
    };
    const retroRadii: Record<string, string> = {};
    for (const [name, sel] of Object.entries(retroSelectors)) {
      const el = document.querySelector(sel);
      if (el) retroRadii[name] = getComputedStyle(el).borderRadius;
    }

    return {
      id: themeId,
      overflowPage: document.documentElement.scrollWidth - window.innerWidth,
      chipTapHeight: Math.round(chip.getBoundingClientRect().height),
      dockBtnCount: dockBtns.length,
      dockHeight: Math.round(dockGrid.getBoundingClientRect().height),
      minContrast,
      worstElement,
      retroRadii,
    };
  }, id);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "sd-chat-unread-e2e-"));
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

  const ATLAS = "AtlasBot";
  const RELAY = "RelayBot";
  const atlasHomeId = "atlas-home-01";
  const atlasDesignId = "atlas-design-02";
  const relayHomeId = "relay-home-01";

  const entriesByChat: Record<string, RawAgentReadEntry[]> = {
    [atlasHomeId]: [
      { kind: "message", role: "user", text: "PC側の定期バッチ確認" },
      { kind: "message", role: "assistant", text: "PC側のログのみ（SwipeDeck未読にしない）" },
    ],
    [atlasDesignId]: [],
    [relayHomeId]: [],
  };

  const items = [
    {
      number: 301,
      status: "needs_you",
      title: "リリース前チェックリストの承認",
      owner: { name: ATLAS },
      chat: { id: atlasDesignId, title: "デザイン確認", kind: "side" },
      question: {
        eventId: "ev-301",
        text: "ステージング環境で全チェックが完了しました。本番反映を進めてよいですか？",
        decisions: [
          {
            question: "本番リリースはどのタイミングで開始しますか？",
            replies: [
              { label: "今すぐカナリア配信で開始", recommended: true },
              { label: "午後の定例後にまとめて反映", recommended: false },
              { label: "明朝の低負荷時間帯に予約", recommended: false },
            ],
          },
        ],
      },
    },
    {
      number: 302,
      status: "needs_you",
      title: "通知ログ保持期間の確認",
      owner: { name: RELAY },
      chat: { id: relayHomeId, title: "Home", kind: "home" },
      question: {
        eventId: "ev-302",
        text: "監査ログの保持期間を 30 日と 90 日のどちらにしますか？",
        decisions: [
          {
            question: "監査ログの保持期間を選んでください",
            replies: [
              { label: "30日間（標準）", recommended: true },
              { label: "90日間（長期）", recommended: false },
            ],
          },
        ],
      },
    },
  ];

  const runner: Runner = async (args) => {
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({
          bots: [
            { id: "atlas-1", name: ATLAS, paused: false, chats: { count: 2 } },
            { id: "relay-1", name: RELAY, paused: false, chats: { count: 1 } },
          ],
        });
      case "bot chats": {
        const bot = args[args.indexOf("--bot") + 1];
        if (bot === ATLAS) {
          return ok({
            bot: ATLAS,
            chats: [
              { id: atlasHomeId, title: "Home", home: true, lastActivityAt: Date.now() - 60_000 },
              { id: atlasDesignId, title: "デザイン確認", home: false, lastActivityAt: Date.now() - 30_000 },
            ],
          });
        }
        return ok({
          bot: RELAY,
          chats: [{ id: relayHomeId, title: "Home", home: true, lastActivityAt: Date.now() - 40_000 }],
        });
      }
      case "bot item": {
        if (args[2] === "list") {
          if (args.includes("in-progress")) return ok({ items: [], counts: {} });
          const botIdx = args.indexOf("--bot");
          const botFilter = botIdx >= 0 ? args[botIdx + 1] : undefined;
          const filtered = botFilter ? items.filter((i) => i.owner.name === botFilter) : items;
          return ok({ items: filtered, counts: { needs_you: filtered.length } });
        }
        const n = Number(args[3]);
        return ok({ item: items.find((i) => i.number === n) ?? items[0], events: [] });
      }
      case "agent read": {
        const id = args[2]!;
        return ok({ orcaSessionId: id, kind: "chat", state: "done", entries: entriesByChat[id] ?? [] });
      }
      case "agent send": {
        const id = args[args.indexOf("--id") + 1]!;
        const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
        const sentText = textArg.slice("--text=".length);
        entriesByChat[id] = [...(entriesByChat[id] ?? []), { kind: "message", role: "user", text: sentText }];
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      }
      default:
        throw new Error("unexpected CLI: " + args.join(" "));
    }
  };

  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner,
    providers: "orca",
    liveEnabled: true,
    demoMode: false,
    ssePollMs: 400,
    chatUnreadSyncCooldownMs: 0,
    historyStorePath: join(tmp, "history.json"),
    inboxStorePath: null,
    lexiconPath: null,
    demoShareEnabled: false,
    publicUrl: null,
    allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });

  const baseUrl = server.url.origin;
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    const mobileCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await mobileCtx.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await page.evaluate(() => document.fonts.ready);
    await sleep(150);

    // 0. Baseline: PC-side logs exist, but SwipeDeck never spoke -> 0 unread, no chip, no badge
    assert.equal(await page.locator("#chatUnreadBar").isHidden(), true, "unread bar must start hidden");
    assert.equal(await page.locator('[data-testid="bot-unread-badge"]').count(), 0, "no rail unread badge at start");

    // Capture baseline dock & card bottom metrics before unread appears
    const baselineLayout = await page.evaluate(() => {
      const dock = document.getElementById("dock")!;
      const dockBtns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")].map((b) => b.textContent?.trim() ?? "");
      const card = document.getElementById("card")!;
      const cta = card.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const cardRect = card.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const ctaRect = cta.getBoundingClientRect();
      return {
        dockHeight: Math.round(dockRect.height),
        dockBtns,
        cardToDockGap: Math.round(dockRect.top - cardRect.bottom),
        ctaToDockGap: Math.round(dockRect.top - ctaRect.bottom),
      };
    });
    assert.deepEqual(baselineLayout.dockBtns, ["戻す", "辞書", "分からん", "コメント"]);
    assert.ok(baselineLayout.dockHeight >= 44 && baselineLayout.dockHeight <= 46, `unexpected dock height: ${baselineLayout.dockHeight}`);
    assert.ok(baselineLayout.cardToDockGap >= 9 && baselineLayout.cardToDockGap <= 12, `unexpected card-to-dock gap: ${baselineLayout.cardToDockGap}`);
    assert.ok(baselineLayout.ctaToDockGap >= 19 && baselineLayout.ctaToDockGap <= 25, `unexpected CTA-to-dock gap: ${baselineLayout.ctaToDockGap}`);

    // 1. Send messages in BOTH AtlasBot sessions ("Home" and "デザイン確認"), then close chat
    const csrf = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
    const threadRes = await page.evaluate(
      async ({ token, agent }) => {
        const r = await fetch("/api/agent/thread", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
          body: JSON.stringify({ agent }),
        });
        return r.json();
      },
      { token: csrf, agent: ATLAS },
    );
    const homeCh = (threadRes.channels as Array<{ key: string; title: string; home?: boolean }>).find((c) => c.home)!;
    const designCh = (threadRes.channels as Array<{ key: string; title: string }>).find((c) => c.title === "デザイン確認")!;
    assert.ok(homeCh && designCh, "expected both AtlasBot sessions");

    const sendMsg = async (agent: string, channel: string, text: string) => {
      const okSend = await page.evaluate(
        async ({ token, agent: a, channel: ch, text: tx, reqId }) => {
          const r = await fetch("/api/agent/message", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
            body: JSON.stringify({ agent: a, channel: ch, text: tx, requestId: reqId, confirmSend: true }),
          });
          return r.ok;
        },
        { token: csrf, agent, channel, text, reqId: randomUUID() },
      );
      assert.equal(okSend, true);
    };

    // Send first to Home, wait briefly, then send to デザイン確認 so デザイン確認's reply is strictly newer
    await sendMsg(ATLAS, homeCh.key, "ホーム側の進捗を教えて");
    entriesByChat[atlasHomeId]!.push({ kind: "message", role: "assistant", text: "ホーム側の監視設定は問題なく稼働中です。" });
    await app.chatUnread.syncPendingOrca({ force: true });
    await sleep(30);

    await sendMsg(ATLAS, designCh.key, "モバイルの余白修正は終わりましたか？");
    entriesByChat[atlasDesignId]!.push({ kind: "message", role: "assistant", text: "モバイル余白とヘッダー配置の調整を完了しました。" });

    // Wait for SSE background poll to surface the 2 unread replies automatically (chat stays closed!)
    await page.waitForSelector('#chatUnreadBar:not([hidden]) [data-testid="chat-unread-chip"][data-unread-count="2"]', { timeout: 8_000 });
    await page.waitForSelector('[data-testid="bot-led-AtlasBot"] [data-testid="bot-unread-badge"]', { timeout: 5_000 });
    await sleep(120);

    // Verify Rail Option 1 + Entry Option B + Non-regression while unread is visible
    const unreadUiCheck = await page.evaluate(() => {
      const chip = document.getElementById("chatUnreadChip")!;
      const badge = document.querySelector<HTMLElement>('[data-testid="bot-led-AtlasBot"] [data-testid="bot-unread-badge"]')!;
      const dot = document.querySelector<HTMLElement>('[data-testid="bot-led-AtlasBot"] .dot')!;
      const dock = document.getElementById("dock")!;
      const dockBtns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")].map((b) => b.textContent?.trim() ?? "");
      const card = document.getElementById("card")!;
      const cta = card.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const bRect = badge.getBoundingClientRect();
      const dRect = dot.getBoundingClientRect();
      const overlap = !(bRect.right <= dRect.left || dRect.right <= bRect.left || bRect.bottom <= dRect.top || dRect.bottom <= bRect.top);
      const cardRect = card.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const ctaRect = cta.getBoundingClientRect();
      return {
        chipText: chip.textContent?.trim() ?? "",
        chipRole: chip.getAttribute("role"),
        chipTapHeight: Math.round(chip.getBoundingClientRect().height),
        badgeCount: document.querySelectorAll('[data-testid="bot-unread-badge"]').length,
        dotBubbleOverlap: overlap,
        overflowPage: document.documentElement.scrollWidth - window.innerWidth,
        dockHeight: Math.round(dockRect.height),
        dockBtns,
        cardToDockGap: Math.round(dockRect.top - cardRect.bottom),
        ctaToDockGap: Math.round(dockRect.top - ctaRect.bottom),
      };
    });
    assert.ok(unreadUiCheck.chipText.includes("新着返信 2件"), `unexpected chip text: ${unreadUiCheck.chipText}`);
    assert.equal(unreadUiCheck.chipRole, "button");
    assert.ok(unreadUiCheck.chipTapHeight >= 44, `chip tap height ${unreadUiCheck.chipTapHeight} < 44px`);
    assert.equal(unreadUiCheck.badgeCount, 1);
    assert.equal(unreadUiCheck.dotBubbleOverlap, false, "needs-you dot must not collide with unread bubble");
    assert.equal(unreadUiCheck.overflowPage, 0, "0px overflow on mobile with unread chip");
    assert.deepEqual(unreadUiCheck.dockBtns, baselineLayout.dockBtns, "bottom dock buttons must be unchanged");
    assert.equal(unreadUiCheck.dockHeight, baselineLayout.dockHeight, "bottom dock height must be unchanged");
    assert.equal(unreadUiCheck.cardToDockGap, baselineLayout.cardToDockGap, "card-to-dock gap must be unchanged");
    assert.equal(unreadUiCheck.ctaToDockGap, baselineLayout.ctaToDockGap, "CTA-to-dock gap must be unchanged");

    // Capture cui01: Mobile Light (393x852 @2x = 786x1704)
    const cui01 = saveCleanPng(join(SHOTS, "cui01-unread-chip-rail-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(cui01, { width: 786, height: 1704 });

    // Switch to Dark & capture cui02
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" });
    });
    await sleep(120);
    const cui02 = saveCleanPng(join(SHOTS, "cui02-unread-chip-rail-mobile-dark.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(cui02, { width: 786, height: 1704 });

    // Back to Light for multi-session dialog verification & cui03
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await sleep(120);

    // 2. Tap the quiet unread chip (1-tap jump!) -> opens デザイン確認 automatically & shows multi-session `●` dot for Home
    await page.locator("#chatUnreadChip").tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.getByText("モバイル余白とヘッダー配置の調整を完了しました。", { exact: true }).waitFor();
    await page.waitForSelector('[data-testid="agent-channel-unread-dot"]:not([hidden])');
    await sleep(120);

    const multiDotCheck = await page.evaluate(() => {
      const title = document.getElementById("agentChannelTitle")?.textContent ?? "";
      const dot = document.getElementById("agentChannelUnreadDot")!;
      const opts = [...document.querySelectorAll<HTMLOptionElement>("#agentChannel option")].map((o) => ({
        value: o.value,
        text: o.textContent ?? "",
      }));
      return {
        title,
        dotHidden: dot.hidden,
        dotRect: dot.getBoundingClientRect(),
        opts,
      };
    });
    assert.equal(multiDotCheck.title, "デザイン確認", "1-tap must open latest unread session");
    assert.equal(multiDotCheck.dotHidden, false, "multi-session unread dot must be visible while Home is still unread");
    assert.ok(multiDotCheck.dotRect.width >= 6 && multiDotCheck.dotRect.height >= 6, "dot must be rendered");
    assert.ok(multiDotCheck.opts.some((o) => o.text.startsWith("● ") && o.text.includes("Home")), `Home option must have ● prefix: ${JSON.stringify(multiDotCheck.opts)}`);

    // Capture cui03: Multi-session dot in Agent Chat (Mobile Light)
    const cui03 = saveCleanPng(join(SHOTS, "cui03-multi-session-dot-mobile-light.png"), await page.screenshot({ type: "png" }));
    assert.deepEqual(cui03, { width: 786, height: 1704 });

    // 3. Switch to Home session -> marks Home read -> `●` dot, top chip, and rail badge ALL disappear!
    await page.locator("#agentChannel").selectOption(homeCh.key);
    await page.getByText("ホーム側の監視設定は問題なく稼働中です。", { exact: true }).waitFor();
    await page.waitForSelector('[data-testid="agent-channel-unread-dot"][hidden]', { state: "hidden" });
    await page.waitForSelector("#chatUnreadBar[hidden]", { state: "hidden" });
    assert.equal(await page.locator('[data-testid="bot-unread-badge"]').count(), 0, "rail badge must clear once all sessions read");
    const optsAfterRead = await page.locator("#agentChannel option").allTextContents();
    assert.ok(optsAfterRead.every((o) => !o.startsWith("● ")), `no ● prefix should remain: ${JSON.stringify(optsAfterRead)}`);

    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // 4. Single unread session (RelayBot): tapping Bot on rail auto-opens unread session, clears read, and NEVER shows `●` dot
    const relayThread = await page.evaluate(
      async ({ token, agent }) => {
        const r = await fetch("/api/agent/thread", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
          body: JSON.stringify({ agent }),
        });
        return r.json();
      },
      { token: csrf, agent: RELAY },
    );
    const relayKey = relayThread.selected as string;
    await sendMsg(RELAY, relayKey, "保持期間の件、確認お願いします");
    entriesByChat[relayHomeId]!.push({ kind: "message", role: "assistant", text: "30日間で設定案を用意しました。" });
    await page.waitForSelector('#chatUnreadBar:not([hidden]) [data-testid="chat-unread-chip"][data-unread-count="1"]', { timeout: 8_000 });
    await page.waitForSelector('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]', { timeout: 5_000 });

    await page.locator('[data-testid="bot-led-RelayBot"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.getByText("30日間で設定案を用意しました。", { exact: true }).waitFor();
    assert.equal(await page.locator('[data-testid="agent-channel-unread-dot"]').isHidden(), true, "single unread session must NOT show ● dot");
    await page.waitForSelector("#chatUnreadBar[hidden]", { state: "hidden" });
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // 5. Reload & read-state persistence verification (0o600 chat-read-state.json)
    const readStateFile = join(tmp, "chat-read-state.json");
    assert.equal(existsSync(readStateFile), true, "chat-read-state.json must be persisted");
    assert.equal(statSync(readStateFile).mode & 0o777, 0o600, "chat-read-state.json must be 0o600");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await sleep(300);
    assert.equal(await page.locator("#chatUnreadBar").isHidden(), true, "read state must persist across reload");
    assert.equal(await page.locator('[data-testid="bot-unread-badge"]').count(), 0, "rail badge must remain clear after reload");

    // 6. Trigger fresh unread reply for 16-theme audit + 360px overflow + Desktop screenshot
    await sendMsg(ATLAS, designCh.key, "最終確認お願いします");
    entriesByChat[atlasDesignId]!.push({ kind: "message", role: "assistant", text: "最終確認OKです。いつでも反映できます。" });
    await page.waitForSelector('#chatUnreadBar:not([hidden]) [data-testid="chat-unread-chip"][data-unread-count="1"]', { timeout: 8_000 });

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
      }
      await page.waitForSelector('#chatUnreadBar:not([hidden]) [data-testid="chat-unread-chip"]', { timeout: 5_000 });
      await page.waitForSelector('[data-testid="bot-unread-badge"]', { timeout: 5_000 });
      await sleep(60);

      const a = await auditUnreadInCurrentTheme(page, v.id);
      audits.push(a);
      assert.equal(a.overflowPage, 0, `${v.id}: page overflow ${a.overflowPage}px`);
      assert.ok(a.minContrast >= 4.5, `${v.id}: WCAG AA contrast failed: ${a.worstElement}`);
      assert.ok(a.chipTapHeight >= 44, `${v.id}: chip tap height ${a.chipTapHeight}px < 44px`);
      assert.equal(a.dockBtnCount, 4, `${v.id}: dock must have 4 buttons`);
      if (v.id === "eight" || v.id === "terminal") {
        for (const [elName, rad] of Object.entries(a.retroRadii)) {
          assert.equal(rad, "0px", `${v.id}: ${elName} expected 0px radius, got ${rad}`);
        }
      }
    }

    // 360px narrow mobile overflow check
    await page.setViewportSize({ width: 360, height: 800 });
    await sleep(80);
    const narrowAudit = await auditUnreadInCurrentTheme(page, "narrow-360");
    assert.equal(narrowAudit.overflowPage, 0, `360px overflow: ${narrowAudit.overflowPage}px`);

    assert.deepEqual(errors, [], `mobile page errors: ${errors.join("; ")}`);
    await mobileCtx.close();

    // 7. Desktop 1440×900 @2x Light screenshot (cui04) + cross-client sync check
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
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
    await dPage.waitForSelector('#chatUnreadBar:not([hidden]) [data-testid="chat-unread-chip"]', { timeout: 5_000 });
    await dPage.waitForSelector('[data-testid="bot-unread-badge"]', { timeout: 5_000 });
    await dPage.evaluate(() => document.fonts.ready);
    await sleep(120);

    const dAudit = await auditUnreadInCurrentTheme(dPage, "desktop-1440-light");
    assert.equal(dAudit.overflowPage, 0, `desktop overflow: ${dAudit.overflowPage}px`);
    assert.ok(dAudit.minContrast >= 4.5, `desktop WCAG AA failed: ${dAudit.worstElement}`);
    assert.ok(dAudit.chipTapHeight >= 44, `desktop chip tap height ${dAudit.chipTapHeight} < 44px`);

    // Verify no overlap between header/ledbar and chatUnreadBar on desktop
    const desktopPlacement = await dPage.evaluate(() => {
      const top = document.querySelector<HTMLElement>(".top")!.getBoundingClientRect();
      const bar = document.getElementById("chatUnreadBar")!.getBoundingClientRect();
      return { topBottom: Math.round(top.bottom), barTop: Math.round(bar.top) };
    });
    assert.ok(desktopPlacement.barTop >= desktopPlacement.topBottom, `desktop unread bar overlaps header: ${JSON.stringify(desktopPlacement)}`);

    const cui04 = saveCleanPng(join(SHOTS, "cui04-unread-desktop-light.png"), await dPage.screenshot({ type: "png" }));
    assert.deepEqual(cui04, { width: 2880, height: 1800 });

    // Cross-client SSE sync: mark read via server API from another client -> desktop tab clears automatically!
    const dToken = await dPage.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
    const markRes = await fetch(`${baseUrl}/api/agent/read`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SwipeDeck-Token": dToken,
        Origin: baseUrl,
      },
      body: JSON.stringify({ channelKey: designCh.key }),
    });
    assert.equal(markRes.status, 200);
    await dPage.waitForSelector("#chatUnreadBar[hidden]", { state: "hidden", timeout: 5_000 });
    assert.equal(await dPage.locator('[data-testid="bot-unread-badge"]').count(), 0, "SSE must clear badge on other client");

    assert.deepEqual(dErrors, [], `desktop page errors: ${dErrors.join("; ")}`);
    await desktopCtx.close();

    const minAll = Math.min(...audits.map((a) => a.minContrast));
    console.log(
      `PASS chat-unread.e2e.ts: ${audits.length} themes audited (min WCAG=${minAll.toFixed(2)}:1, 0px overflow at 360/393/1440, dock & card-bottom non-regression, 8-Bit/Terminal 0px corners, SSE cross-client sync, 4 @2x PNGs saved).`,
    );
  } finally {
    await browser?.close();
    app.inbox?.dispose();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
