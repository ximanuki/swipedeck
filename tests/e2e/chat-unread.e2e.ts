// Item #375 Round 2 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, zero real Orca):
//   - Rail Option 1 (simplified): bare speech-bubble SVG silhouette directly at Bot rail avatar bottom-right
//     (zero circular container / zero background fill; thin cutout stroke along contour; >= 2px clearance from orange dot)
//   - No "新着返信 ○件" pill/bar anywhere in DOM (0px vertical shift of Bot rail and deck card; bottom dock untouched)
//   - Rail tap on unread Bot auto-opens latest unread session & clears read state
//   - Agent Chat: subtle `●` dot in session switcher ONLY when another session has unread replies; clears on switch
//   - Lane A P2 regression guard: reply arriving while viewing History tab stays unread until switching to Messages tab
//   - Cross-reload & cross-client SSE read-state sync (`chat-read-state.json` `0o600`)
//   - All 16 theme variants audited: WCAG AA >= 4.5:1, 0px horizontal overflow (360/393/1440),
//     8-Bit & Terminal sharp speech-bubble path active + 0px dot corners
//   - Captures 4 refreshed @2x PNGs (strictly IHDR,IDAT,IEND chunks, Signal-Red <= 0.50%, 0 PII) into .jade/chat-unread-impl-shots/

import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

async function signalRedShare(page: Page, path: string): Promise<number> {
  const b64 = readFileSync(path).toString("base64");
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i]!, gg = px[i + 1]!, b = px[i + 2]!;
      if (r >= 170 && r - gg >= 90 && r - b >= 90) red++;
    }
    return red / (px.length / 4);
  }, b64);
}

interface ThemeAudit {
  id: string;
  overflowPage: number;
  hasUnreadPill: boolean;
  bubbleBg: string;
  bubbleShadow: string;
  bubbleRadius: string;
  bubbleContrastRail: number;
  bubbleContrastInterior: number;
  outlineOnlyVerified: boolean;
  visibleDotCount: number;
  visibleDotTag: string;
  dotClearancePx: number;
  sharpPathVisible: boolean;
  roundPathVisible: boolean;
  dockBtnCount: number;
  dockHeight: number;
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

    const badge = document.querySelector<HTMLElement>('[data-testid="bot-unread-badge"]')!;
    const badgeStyle = getComputedStyle(badge);
    const railBg = resolveBg(badge.closest(".led") ?? document.body);
    const bubbleFg = composite(parseColor(badgeStyle.color), railBg);
    const bubbleContrastRail = contrast(bubbleFg, railBg);

    const roundPath = badge.querySelector(".bb-stroke.bubble-round");
    const sharpPath = badge.querySelector(".bb-stroke.bubble-sharp");
    const roundPathVisible = !!roundPath && getComputedStyle(roundPath).display !== "none";
    const sharpPathVisible = !!sharpPath && getComputedStyle(sharpPath).display !== "none";
    const activeStroke = sharpPathVisible ? sharpPath! : roundPath!;
    const strokeStyle = getComputedStyle(activeStroke);
    const interiorRgb = composite(parseColor(strokeStyle.fill), railBg);
    const strokeRgb = composite(parseColor(strokeStyle.stroke), railBg);
    const bubbleContrastInterior = contrast(strokeRgb, interiorRgb);
    const outlineOnlyVerified =
      strokeStyle.stroke !== "none" &&
      strokeStyle.fill !== strokeStyle.stroke &&
      bubbleContrastInterior >= 4.5;

    const visibleDots = [...badge.querySelectorAll(".bb-dot")].filter((el) => getComputedStyle(el).display !== "none");
    const visibleDotCount = visibleDots.length;
    const visibleDotTag = visibleDots[0]?.tagName.toLowerCase() ?? "";

    const dot = badge.closest(".led")?.querySelector<HTMLElement>(".dot");
    const bRect = badge.getBoundingClientRect();
    const dRect = dot ? dot.getBoundingClientRect() : null;
    const dotClearancePx = dRect && dRect.width > 0 ? Math.round((bRect.top - dRect.bottom) * 10) / 10 : 99;

    const dock = document.getElementById("dock")!;
    const dockBtns = document.querySelectorAll(".dock .dock-btn");

    return {
      id: themeId,
      overflowPage: document.documentElement.scrollWidth - window.innerWidth,
      hasUnreadPill: !!document.querySelector("#chatUnreadBar, #chatUnreadChip, [data-testid=chat-unread-bar], [data-testid=chat-unread-chip]"),
      bubbleBg: badgeStyle.backgroundColor,
      bubbleShadow: badgeStyle.boxShadow,
      bubbleRadius: badgeStyle.borderRadius,
      bubbleContrastRail,
      bubbleContrastInterior,
      outlineOnlyVerified,
      visibleDotCount,
      visibleDotTag,
      dotClearancePx,
      sharpPathVisible,
      roundPathVisible,
      dockBtnCount: dockBtns.length,
      dockHeight: Math.round(dock.getBoundingClientRect().height),
    };
  }, id);
}

async function main(): Promise<void> {
  // Clean old shots so no stale Round 1 filenames remain
  rmSync(SHOTS, { recursive: true, force: true });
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
  const redRatios: Record<string, string> = {};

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

    // 0. Baseline: no unread pill in DOM, 0 rail badges, capture exact vertical coordinates
    const baselineLayout = await page.evaluate(() => {
      const ledbar = document.getElementById("ledbar")!;
      const dock = document.getElementById("dock")!;
      const dockBtns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")].map(
        (b) => b.querySelector<HTMLElement>(".dock-chat-label")?.textContent?.trim() ?? b.textContent?.trim() ?? "",
      );
      const card = document.getElementById("card")!;
      const cta = card.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const cardRect = card.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const ctaRect = cta.getBoundingClientRect();
      return {
        hasPill: !!document.querySelector("#chatUnreadBar, #chatUnreadChip"),
        badgeCount: document.querySelectorAll('[data-testid="bot-unread-badge"]').length,
        ledbarTop: Math.round(ledbar.getBoundingClientRect().top),
        cardTop: Math.round(cardRect.top),
        dockHeight: Math.round(dockRect.height),
        dockBtns,
        cardToDockGap: Math.round(dockRect.top - cardRect.bottom),
        ctaToDockGap: Math.round(dockRect.top - ctaRect.bottom),
      };
    });
    assert.equal(baselineLayout.hasPill, false, "unread pill must not exist in DOM");
    assert.equal(baselineLayout.badgeCount, 0, "no rail unread badge at start");
    assert.deepEqual(baselineLayout.dockBtns, ["チャット", "辞書", "分からん", "コメント"]);
    assert.ok(baselineLayout.dockHeight >= 44 && baselineLayout.dockHeight <= 46, `unexpected dock height: ${baselineLayout.dockHeight}`);

    // 1. Send messages in BOTH AtlasBot sessions ("Home" and "デザイン確認"), then let replies arrive while chat is closed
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

    await sendMsg(ATLAS, homeCh.key, "ホーム側の進捗を教えて");
    entriesByChat[atlasHomeId]!.push({ kind: "message", role: "assistant", text: "ホーム側の監視設定は問題なく稼働中です。" });
    await app.chatUnread.syncPendingOrca({ force: true });
    await sleep(30);

    await sendMsg(ATLAS, designCh.key, "モバイルの余白修正は終わりましたか？");
    entriesByChat[atlasDesignId]!.push({ kind: "message", role: "assistant", text: "モバイル余白とヘッダー配置の調整を完了しました。" });

    // Wait for SSE background poll to show bare speech-bubble mark on AtlasBot rail avatar
    await page.waitForSelector('[data-testid="bot-led-AtlasBot"][data-unread-count="2"] [data-testid="bot-unread-badge"]', { timeout: 8_000 });
    await sleep(120);

    const unreadUiCheck = await page.evaluate(() => {
      const ledbar = document.getElementById("ledbar")!;
      const badge = document.querySelector<HTMLElement>('[data-testid="bot-led-AtlasBot"] [data-testid="bot-unread-badge"]')!;
      const dot = document.querySelector<HTMLElement>('[data-testid="bot-led-AtlasBot"] .dot')!;
      const dock = document.getElementById("dock")!;
      const dockBtns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")].map(
        (b) => b.querySelector<HTMLElement>(".dock-chat-label")?.textContent?.trim() ?? b.textContent?.trim() ?? "",
      );
      const card = document.getElementById("card")!;
      const cta = card.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const bs = getComputedStyle(badge);
      const bRect = badge.getBoundingClientRect();
      const dRect = dot.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const ctaRect = cta.getBoundingClientRect();
      return {
        hasPill: !!document.querySelector("#chatUnreadBar, #chatUnreadChip"),
        ledbarTop: Math.round(ledbar.getBoundingClientRect().top),
        cardTop: Math.round(cardRect.top),
        badgeCount: document.querySelectorAll('[data-testid="bot-unread-badge"]').length,
        bubbleBg: bs.backgroundColor,
        bubbleShadow: bs.boxShadow,
        bubbleRadius: bs.borderRadius,
        dotClearancePx: Math.round((bRect.top - dRect.bottom) * 10) / 10,
        overflowPage: document.documentElement.scrollWidth - window.innerWidth,
        dockHeight: Math.round(dockRect.height),
        dockBtns,
        cardToDockGap: Math.round(dockRect.top - cardRect.bottom),
        ctaToDockGap: Math.round(dockRect.top - ctaRect.bottom),
      };
    });
    assert.equal(unreadUiCheck.hasPill, false, "unread pill must remain absent");
    assert.equal(unreadUiCheck.ledbarTop, baselineLayout.ledbarTop, "0px vertical shift on Bot rail");
    assert.equal(unreadUiCheck.cardTop, baselineLayout.cardTop, "0px vertical shift on deck card");
    assert.equal(unreadUiCheck.badgeCount, 1);
    assert.equal(unreadUiCheck.bubbleBg, "rgba(0, 0, 0, 0)", "speech bubble must have no circular background fill");
    assert.equal(unreadUiCheck.bubbleShadow, "none", "speech bubble must have no circular box-shadow");
    assert.equal(unreadUiCheck.bubbleRadius, "0px", "speech bubble container must not be circular");
    assert.ok(unreadUiCheck.dotClearancePx >= 2, `orange dot clearance ${unreadUiCheck.dotClearancePx}px < 2px`);
    assert.equal(unreadUiCheck.overflowPage, 0, "0px overflow on mobile");
    assert.deepEqual(unreadUiCheck.dockBtns, baselineLayout.dockBtns, "bottom dock buttons unchanged");
    assert.equal(unreadUiCheck.dockHeight, baselineLayout.dockHeight, "bottom dock height unchanged");
    assert.equal(unreadUiCheck.cardToDockGap, baselineLayout.cardToDockGap, "card-to-dock gap unchanged");
    assert.equal(unreadUiCheck.ctaToDockGap, baselineLayout.ctaToDockGap, "CTA-to-dock gap unchanged");

    // Capture cui01: Mobile Light (393x852 @2x = 786x1704, no pill, bare speech-bubble)
    const p1 = join(SHOTS, "cui01-unread-rail-mobile-light.png");
    assert.deepEqual(saveCleanPng(p1, await page.screenshot({ type: "png" })), { width: 786, height: 1704 });
    const red1 = await signalRedShare(page, p1);
    assert.ok(red1 <= 0.005, `cui01 Signal-Red ${(red1 * 100).toFixed(3)}% > 0.50%`);
    redRatios["cui01"] = `${(red1 * 100).toFixed(3)}%`;

    // Switch to Dark & capture cui02
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" });
    });
    await sleep(120);
    const p2 = join(SHOTS, "cui02-unread-rail-mobile-dark.png");
    assert.deepEqual(saveCleanPng(p2, await page.screenshot({ type: "png" })), { width: 786, height: 1704 });
    const red2 = await signalRedShare(page, p2);
    assert.ok(red2 <= 0.005, `cui02 Signal-Red ${(red2 * 100).toFixed(3)}% > 0.50%`);
    redRatios["cui02"] = `${(red2 * 100).toFixed(3)}%`;

    // Back to Light for multi-session dialog verification & cui03
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await sleep(120);

    // 2. Tap AtlasBot directly on the Bot rail -> auto-opens latest unread ("デザイン確認") + shows multi-session `●` dot for Home
    await page.locator('[data-testid="bot-led-AtlasBot"]').tap();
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
      return { title, dotHidden: dot.hidden, dotRect: dot.getBoundingClientRect(), opts };
    });
    assert.equal(multiDotCheck.title, "デザイン確認", "rail tap must open latest unread session");
    assert.equal(multiDotCheck.dotHidden, false, "multi-session unread dot must be visible while Home is unread");
    assert.ok(multiDotCheck.dotRect.width >= 6 && multiDotCheck.dotRect.height >= 6);
    assert.ok(multiDotCheck.opts.some((o) => o.text.startsWith("● ") && o.text.includes("Home")));

    const p3 = join(SHOTS, "cui03-multi-session-dot-mobile-light.png");
    assert.deepEqual(saveCleanPng(p3, await page.screenshot({ type: "png" })), { width: 786, height: 1704 });
    const red3 = await signalRedShare(page, p3);
    assert.ok(red3 <= 0.005, `cui03 Signal-Red ${(red3 * 100).toFixed(3)}% > 0.50%`);
    redRatios["cui03"] = `${(red3 * 100).toFixed(3)}%`;

    // 3. Switch to Home session -> marks Home read -> `●` dot and rail speech-bubble both disappear
    await page.locator("#agentChannel").selectOption(homeCh.key);
    await page.getByText("ホーム側の監視設定は問題なく稼働中です。", { exact: true }).waitFor();
    await page.waitForSelector('[data-testid="agent-channel-unread-dot"][hidden]', { state: "hidden" });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="bot-unread-badge"]').length === 0);
    const optsAfterRead = await page.locator("#agentChannel option").allTextContents();
    assert.ok(optsAfterRead.every((o) => !o.startsWith("● ")));

    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // 4. Lane A R2 P2 regression guard: reply arrives via SSE while viewing History tab (BEFORE next 3s poll,
    //    NO #agentRefresh click!) -> stays unread on History tab, then immediate tap on Messages tab fetches
    //    the fresh thread, renders the reply right away, and marks read with fresh server timestamp (0 unread)!
    await page.locator('[data-testid="bot-led-RelayBot"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForSelector("#agentDraft:visible");
    const relayKey = await page.evaluate(
      async ({ token, agent }) => {
        const r = await fetch("/api/agent/thread", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
          body: JSON.stringify({ agent }),
        });
        return (await r.json()).selected as string;
      },
      { token: csrf, agent: RELAY },
    );
    await sendMsg(RELAY, relayKey, "保持期間の件、確認お願いします");
    // Switch to History tab BEFORE the reply arrives!
    await page.locator("#agentHistory").tap();
    assert.equal(await page.locator("#agentHistory").getAttribute("aria-pressed"), "true");

    // Reply arrives and server pushes SSE `chat_unread_changed` immediately (without clicking #agentRefresh!)
    entriesByChat[relayHomeId]!.push({ kind: "message", role: "assistant", text: "30日間で設定案を用意しました。" });
    await app.chatUnread.syncPendingOrca({ force: true });
    await page.waitForSelector('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]', { timeout: 4_000 });
    const unreadOnHistory = await page.evaluate(async () => (await (await fetch("/api/agent/unread?sync=0")).json()).totalUnread as number);
    assert.equal(unreadOnHistory, 1, "SSE reply arriving on History tab must NOT be auto-marked read");

    // Immediately switch back to Messages view via top-right history icon (well before 3s poll) -> fresh thread fetched, reply rendered & unread cleared!
    const switchT0 = Date.now();
    await page.locator("#agentHistory").tap();
    assert.equal(await page.locator("#agentHistory").getAttribute("aria-pressed"), "false");
    await page.getByText("30日間で設定案を用意しました。", { exact: true }).waitFor({ timeout: 2_000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="bot-unread-badge"]').length === 0, { timeout: 2_000 });
    const unreadAfterSwitch = await page.evaluate(async () => (await (await fetch("/api/agent/unread?sync=0")).json()).totalUnread as number);
    assert.equal(unreadAfterSwitch, 0, "switching from History to Messages must immediately mark read with fresh timestamp");
    assert.ok(Date.now() - switchT0 < 2_500, "Messages tab recovery must not wait for 3s poll");
    assert.equal(await page.locator('[data-testid="agent-channel-unread-dot"]').isHidden(), true, "single unread session must not show ● dot");
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // 5. Reload & read-state persistence verification (0o600 chat-read-state.json)
    const readStateFile = join(tmp, "chat-read-state.json");
    assert.equal(existsSync(readStateFile), true, "chat-read-state.json must be persisted");
    assert.equal(statSync(readStateFile).mode & 0o777, 0o600, "chat-read-state.json must be 0o600");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await sleep(250);
    assert.equal(await page.locator('[data-testid="bot-unread-badge"]').count(), 0, "rail badge must remain clear after reload");

    // 6. Trigger fresh unread reply for 16-theme WCAG/shape audit + 360px overflow + Desktop screenshot
    await sendMsg(ATLAS, designCh.key, "最終確認お願いします");
    entriesByChat[atlasDesignId]!.push({ kind: "message", role: "assistant", text: "最終確認OKです。いつでも反映できます。" });
    await page.waitForSelector('[data-testid="bot-led-AtlasBot"] [data-testid="bot-unread-badge"]', { timeout: 8_000 });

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
      await page.waitForSelector('[data-testid="bot-unread-badge"]', { timeout: 5_000 });
      await sleep(60);

      const a = await auditUnreadInCurrentTheme(page, v.id);
      audits.push(a);
      assert.equal(a.hasUnreadPill, false, `${v.id}: unread pill must not exist`);
      assert.equal(a.overflowPage, 0, `${v.id}: page overflow ${a.overflowPage}px`);
      assert.equal(a.bubbleBg, "rgba(0, 0, 0, 0)", `${v.id}: bubble must have transparent background`);
      assert.equal(a.bubbleShadow, "none", `${v.id}: bubble must have no box-shadow`);
      assert.equal(a.outlineOnlyVerified, true, `${v.id}: Option B must be outline-only with knocked-out interior`);
      assert.equal(a.visibleDotCount, 2, `${v.id}: Option B must render exactly 2 dots`);
      assert.ok(a.bubbleContrastRail >= 4.5, `${v.id}: bubble vs rail WCAG AA failed (${a.bubbleContrastRail.toFixed(2)}:1)`);
      assert.ok(a.bubbleContrastInterior >= 4.5, `${v.id}: bubble vs interior WCAG AA failed (${a.bubbleContrastInterior.toFixed(2)}:1)`);
      assert.ok(a.dotClearancePx >= 2, `${v.id}: orange dot clearance ${a.dotClearancePx}px < 2px`);
      assert.equal(a.dockBtnCount, 4, `${v.id}: dock must have 4 buttons`);
      if (v.id === "eight" || v.id === "terminal") {
        assert.equal(a.sharpPathVisible, true, `${v.id}: sharp rectangular bubble path must be visible`);
        assert.equal(a.roundPathVisible, false, `${v.id}: round capsule path must be hidden`);
        assert.equal(a.visibleDotTag, "rect", `${v.id}: 2 dots must be sharp <rect>`);
      } else {
        assert.equal(a.roundPathVisible, true, `${v.id}: round capsule path must be visible`);
        assert.equal(a.sharpPathVisible, false, `${v.id}: sharp path must be hidden`);
        assert.equal(a.visibleDotTag, "circle", `${v.id}: 2 dots must be <circle>`);
      }
    }

    // 360px narrow mobile overflow check
    await page.setViewportSize({ width: 360, height: 800 });
    await sleep(80);
    const narrowAudit = await auditUnreadInCurrentTheme(page, "narrow-360");
    assert.equal(narrowAudit.overflowPage, 0, `360px overflow: ${narrowAudit.overflowPage}px`);

    assert.deepEqual(errors, [], `mobile page errors: ${errors.join("; ")}`);
    await mobileCtx.close();

    // 7. Desktop 1440×900 @2x Light screenshot (cui04) + cross-client SSE sync check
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
    await dPage.waitForSelector('[data-testid="bot-unread-badge"]', { timeout: 5_000 });
    await dPage.evaluate(() => document.fonts.ready);
    await sleep(120);

    const dAudit = await auditUnreadInCurrentTheme(dPage, "desktop-1440-light");
    assert.equal(dAudit.hasUnreadPill, false, "desktop must have no unread pill");
    assert.equal(dAudit.overflowPage, 0, `desktop overflow: ${dAudit.overflowPage}px`);
    assert.equal(dAudit.outlineOnlyVerified, true, "desktop Option B must be outline-only");
    assert.equal(dAudit.visibleDotCount, 2, "desktop Option B must render 2 dots");
    assert.ok(dAudit.bubbleContrastRail >= 4.5, `desktop rail WCAG AA failed (${dAudit.bubbleContrastRail.toFixed(2)}:1)`);
    assert.ok(dAudit.bubbleContrastInterior >= 4.5, `desktop interior WCAG AA failed (${dAudit.bubbleContrastInterior.toFixed(2)}:1)`);
    assert.equal(dAudit.bubbleBg, "rgba(0, 0, 0, 0)");

    const p4 = join(SHOTS, "cui04-unread-desktop-light.png");
    assert.deepEqual(saveCleanPng(p4, await dPage.screenshot({ type: "png" })), { width: 2880, height: 1800 });
    const red4 = await signalRedShare(dPage, p4);
    assert.ok(red4 <= 0.005, `cui04 Signal-Red ${(red4 * 100).toFixed(3)}% > 0.50%`);
    redRatios["cui04"] = `${(red4 * 100).toFixed(3)}%`;

    // Cross-client SSE sync: mark read via server API -> desktop rail badge clears automatically!
    const dToken = await dPage.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
    const markRes = await fetch(`${baseUrl}/api/agent/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": dToken, Origin: baseUrl },
      body: JSON.stringify({ channelKey: designCh.key }),
    });
    assert.equal(markRes.status, 200);
    await dPage.waitForFunction(() => document.querySelectorAll('[data-testid="bot-unread-badge"]').length === 0, { timeout: 5_000 });

    assert.deepEqual(dErrors, [], `desktop page errors: ${dErrors.join("; ")}`);
    await desktopCtx.close();

    // Verify strictly 4 refreshed screenshots exist
    const savedFiles = readdirSync(SHOTS).sort();
    assert.deepEqual(savedFiles, [
      "cui01-unread-rail-mobile-light.png",
      "cui02-unread-rail-mobile-dark.png",
      "cui03-multi-session-dot-mobile-light.png",
      "cui04-unread-desktop-light.png",
    ]);

    const minAll = Math.min(...audits.map((a) => Math.min(a.bubbleContrastRail, a.bubbleContrastInterior)));
    console.log(
      `PASS chat-unread.e2e.ts (Round 3 Option B): ${audits.length} themes audited (min WCAG=${minAll.toFixed(2)}:1, outline-only capsule + 2 dots verified, 0px overflow at 360/393/1440, 0px vertical shift, no circular badge, no unread pill, History->Messages SSE race guard, 8-Bit/Terminal sharp rect+2dots, Signal-Red=${JSON.stringify(redRatios)}, 4 @2x PNGs saved).`,
    );
  } finally {
    await browser?.close();
    app.inbox?.dispose();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
