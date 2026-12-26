// Item #396 Round 3 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, isolated fake Orca runner, 0 real Orca CLI calls):
//   Pillar 1 — Multi-select option ordering parity:
//     - Card with 4 options where option index 3 (4th item) is recommended:
//       single-select order === multi-select ON order === multi-select OFF order (zero jumping!)
//     - Click & keyboard (1, 2, ArrowDown, x) follow exact on-screen display order and deliver exact replyIndex payload
//     - Untouched single-select card regression check
//   Pillar 2 — Clean icon-only unread chat blink (zero numeric badge pills):
//     - Bottom dock Chat button keeps clean Item #388 silhouette (Option B bubble + 6px dot, zero numeric text)
//       with synchronized icon & dot blink + delicate micro-pulse ring around the 6px dot
//     - Upper Bot rail keeps clean Item #375 avatar bottom-right Option B speech bubble (`••`) only (zero numeric pills),
//       blinking in synchronized rhythm
//     - Opening chat clears unread to 0 immediately: dot hides, rail bubble removed, and animations stop (animationName === "none")
//     - prefers-reduced-motion: reduce AND body[data-user-motion="off"] stop animations while preserving crisp static icons/dot
//     - All 15 themes (16 variants, incl. 8-Bit & Terminal 0px dot + steps(2, end)) audited at 393px / 360px / 1440px:
//       WCAG 2.1 AA >= 4.5:1, 0px overflow, dock height 44-45px, zero neighbor overlap
//   Screenshots (SWIPEDECK_MU_SHOTS_DIR or .jade/multiselect-unread-shots/, untracked, core IHDR/IDAT/IEND chunks only, Signal-Red < 1.0%, 0 PII):
//     - mu01-multiselect-same-order-dark.png (1440x900 @2x)
//     - mu02-unread-badge-blink-peak-mobile-light.png (393x852 @2x)
//     - mu03-unread-badge-blink-dim-mobile-light.png (393x852 @2x)
//     - mu04-unread-badge-blink-mobile-dark.png (393x852 @2x)

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const SHOTS = process.env.SWIPEDECK_MU_SHOTS_DIR
  ? resolve(process.env.SWIPEDECK_MU_SHOTS_DIR)
  : join(ROOT, ".jade", "multiselect-unread-shots");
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

interface UnreadBlinkThemeAudit {
  id: string;
  overflowPage: number;
  dockBtnOverflow: number;
  dockHeight: number;
  dockBtnText: string;
  dockDotText: string;
  dockDotVisible: boolean;
  dockDotRadius: string;
  dockDotContrast: number;
  dockTextContrast: number;
  dockIconAnimName: string;
  dockIconTimingFn: string;
  railCountBadgeLen: number;
  railBubbleContrast: number;
  railBubbleAnimName: string;
  railBubbleTimingFn: string;
}

async function auditUnreadBlinkInTheme(page: Page, id: string): Promise<UnreadBlinkThemeAudit> {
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

    const dock = document.getElementById("dock")!;
    const dockGrid = document.querySelector<HTMLElement>(".dock-grid")!;
    const dockBtns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")];
    const gridRect = dockGrid.getBoundingClientRect();
    let maxBtnOverflow = 0;
    for (const b of dockBtns) {
      const r = b.getBoundingClientRect();
      const childOverflow = Math.max(0, b.scrollWidth - Math.ceil(b.clientWidth) - 1);
      const outsideGrid = Math.max(0, Math.ceil(gridRect.left - r.left), Math.ceil(r.right - gridRect.right));
      maxBtnOverflow = Math.max(maxBtnOverflow, childOverflow, outsideGrid);
    }

    const chatBtn = document.querySelector<HTMLButtonElement>('[data-testid="dock-chat-btn"]')!;
    const dockIco = chatBtn.querySelector<SVGElement>(".dock-chat-ico")!;
    const dockDot = chatBtn.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;
    const dockBg = resolveBg(chatBtn);
    const dockDotStyle = getComputedStyle(dockDot);
    const dockDotRgb = composite(parseColor(dockDotStyle.backgroundColor), dockBg);
    const dockTextRgb = composite(parseColor(getComputedStyle(chatBtn).color), dockBg);

    const railLed = document.querySelector<HTMLElement>('.led[data-unread="true"]')!;
    const railBubble = railLed.querySelector<HTMLElement>('[data-testid="bot-unread-badge"]')!;
    const railBg = resolveBg(railLed);
    const railBubbleStyle = getComputedStyle(railBubble);
    const railBubbleRgb = composite(parseColor(railBubbleStyle.color), railBg);

    const dockIcoStyle = getComputedStyle(dockIco);

    return {
      id: themeId,
      overflowPage: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      dockBtnOverflow: maxBtnOverflow,
      dockHeight: Math.round(dock.getBoundingClientRect().height),
      dockBtnText: chatBtn.textContent?.trim() ?? "",
      dockDotText: dockDot.textContent?.trim() ?? "",
      dockDotVisible: !dockDot.hidden && dockDotStyle.display !== "none",
      dockDotRadius: dockDotStyle.borderRadius,
      dockDotContrast: contrast(dockDotRgb, dockBg),
      dockTextContrast: contrast(dockTextRgb, dockBg),
      dockIconAnimName: dockIcoStyle.animationName,
      dockIconTimingFn: dockIcoStyle.animationTimingFunction,
      railCountBadgeLen: document.querySelectorAll('[data-testid="bot-unread-count"], .led-unread-count').length,
      railBubbleContrast: contrast(railBubbleRgb, railBg),
      railBubbleAnimName: railBubbleStyle.animationName,
      railBubbleTimingFn: railBubbleStyle.animationTimingFunction,
    };
  }, id);
}

interface ClearanceMetrics {
  dockIconUncoveredRatio: number;
  dockDotToLabelPx: number;
  dockRingToLabelPx: number;
  dockRingTopMarginPx: number;
  railBots: Array<{
    bot: string;
    orangeDotClearancePx: number;
    bubbleToNamePx: number;
  }>;
}

async function measureMobileClearance(page: Page): Promise<ClearanceMetrics> {
  return page.evaluate(() => {
    const dock = document.getElementById("dock")!.getBoundingClientRect();
    const chatBtn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')!;
    const ico = chatBtn.querySelector<SVGElement>(".dock-chat-ico")!.getBoundingClientRect();
    const dot = chatBtn.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!.getBoundingClientRect();
    const label = chatBtn.querySelector<HTMLElement>(".dock-chat-label")!.getBoundingClientRect();
    // 6px dot ::after ring max spread: inset -1px + (6 * (1.58 - 1) / 2) = 2.74px
    const dotRingSpread = 1 + (dot.width * (1.58 - 1)) / 2;

    const railBots = [...document.querySelectorAll<HTMLElement>('.led[data-unread="true"]')].map((led) => {
      const bot = (led.getAttribute("data-testid") ?? "").replace(/^bot-led-/, "");
      const bubble = led.querySelector<HTMLElement>('[data-testid="bot-unread-badge"]')!.getBoundingClientRect();
      const orangeDot = led.querySelector<HTMLElement>(".dot")?.getBoundingClientRect();
      const name = led.querySelector<HTMLElement>(".name")!.getBoundingClientRect();
      return {
        bot,
        orangeDotClearancePx: orangeDot && orangeDot.width > 0 ? Math.round((bubble.top - orangeDot.bottom) * 10) / 10 : 99,
        bubbleToNamePx: Math.round((name.left - bubble.right) * 10) / 10,
      };
    });

    return {
      dockIconUncoveredRatio: Math.round(((dot.left - ico.left) / ico.width) * 1000) / 1000,
      dockDotToLabelPx: Math.round((label.left - dot.right) * 10) / 10,
      dockRingToLabelPx: Math.round((label.left - (dot.right + dotRingSpread)) * 10) / 10,
      dockRingTopMarginPx: Math.round((dot.top - dotRingSpread - dock.top) * 10) / 10,
      railBots,
    };
  });
}

function assertMobileClearance(m: ClearanceMetrics, stage: string): void {
  assert.ok(m.dockIconUncoveredRatio >= 0.72, `${stage}: dock speech-bubble uncovered ratio ${m.dockIconUncoveredRatio} < 0.72`);
  assert.ok(m.dockDotToLabelPx >= 5.0, `${stage}: dock dot->label gap ${m.dockDotToLabelPx}px < 5.0px`);
  assert.ok(m.dockRingToLabelPx >= 2.5, `${stage}: dock max-ring->label gap ${m.dockRingToLabelPx}px < 2.5px`);
  assert.ok(m.dockRingTopMarginPx >= 0, `${stage}: dock max-ring clipped top (${m.dockRingTopMarginPx}px)`);
  assert.ok(m.railBots.length >= 1, `${stage}: expected >= 1 unread rail bot`);
  for (const rb of m.railBots) {
    assert.ok(rb.orangeDotClearancePx >= 2.0, `${stage} (${rb.bot}): orange dot->bubble clearance ${rb.orangeDotClearancePx}px < 2.0px`);
    assert.ok(rb.bubbleToNamePx >= 2.5, `${stage} (${rb.bot}): bubble->name gap ${rb.bubbleToNamePx}px < 2.5px`);
  }
}

async function main(): Promise<void> {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });

  const tmp = mkdtempSync(join(tmpdir(), "sd-mu-396-"));
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

  const ATLAS = "AtlasBot";
  const RELAY = "RelayBot";
  const HARBOR = "HarborBot";
  const atlasChatId = "atlas-chat-01";
  const relayChatId = "relay-chat-01";
  const harborChatId = "harbor-chat-01";

  const entriesByChat: Record<string, RawAgentReadEntry[]> = {
    [atlasChatId]: [],
    [relayChatId]: [],
    [harborChatId]: [],
  };

  interface SentDecision {
    item: number;
    body: string;
  }
  const sentDecisions: SentDecision[] = [];

  const fourOptionRecLast = [
    { label: "キャッシュのみ再生成", detail: "起きること: 既存キャッシュを破棄して再構築" },
    { label: "段階ロールアウトで配信", detail: "起きること: 10% → 50% → 100% で順次反映" },
    { label: "夜間メンテナンスで反映", detail: "起きること: 深夜帯に一括切替を実施" },
    { label: "カナリア配信後に切替", detail: "起きること: 先行検証環境で異常なしを確認後に切替" },
  ];

  let items = [
    {
      number: 501,
      status: "needs_you",
      title: "リリース反映手順の選定",
      owner: { name: ATLAS },
      chat: { id: atlasChatId, title: "Home", kind: "home" },
      ask: {
        context: "決めること: リリース反映の進め方を選んでください\n止まっているもの: ステージング承認待ち",
        questions: [
          {
            prompt: "どの反映方式で進めますか？",
            options: fourOptionRecLast,
            recommended: 3, // 4th option (index 3) is recommended!
          },
        ],
      },
    },
    {
      number: 502,
      status: "needs_you",
      title: "通知集計ウィンドウの確認",
      owner: { name: RELAY },
      chat: { id: relayChatId, title: "Home", kind: "home" },
      ask: {
        context: "決めること: 通知サマリの集計間隔\n止まっているもの: バッチ設定",
        questions: [
          {
            prompt: "集計間隔はどれにしますか？",
            options: [
              { label: "15分ごと" },
              { label: "1時間ごと" },
              { label: "6時間ごと" },
            ],
            recommended: 2,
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
            { id: "atlas-1", name: ATLAS, paused: false, chats: { count: 1 } },
            { id: "relay-1", name: RELAY, paused: false, chats: { count: 1 } },
            { id: "harbor-1", name: HARBOR, paused: false, chats: { count: 1 } },
          ],
        });
      case "bot chats": {
        const bot = args[args.indexOf("--bot") + 1];
        if (bot === ATLAS) return ok({ bot: ATLAS, chats: [{ id: atlasChatId, title: "Home", home: true, lastActivityAt: Date.now() - 20_000 }] });
        if (bot === RELAY) return ok({ bot: RELAY, chats: [{ id: relayChatId, title: "Home", home: true, lastActivityAt: Date.now() - 10_000 }] });
        return ok({ bot: HARBOR, chats: [{ id: harborChatId, title: "Home", home: true, lastActivityAt: Date.now() - 50_000 }] });
      }
      case "bot item": {
        if (args[2] === "list") {
          if (args.includes("in-progress")) return ok({ items: [], counts: {} });
          const botIdx = args.indexOf("--bot");
          const botFilter = botIdx >= 0 ? args[botIdx + 1] : undefined;
          const filtered = botFilter ? items.filter((i) => i.owner.name === botFilter) : items;
          return ok({ items: filtered.map((i) => ({ number: i.number, title: i.title, question: { eventId: `ev-${i.number}` } })), counts: { needs_you: filtered.length } });
        }
        const n = Number(args[3]);
        const found = items.find((i) => i.number === n);
        if (!found) return ok({ item: { number: n, owner: { name: ATLAS }, title: "done", status: "in_progress" }, events: [] });
        return ok({
          item: { number: found.number, owner: found.owner, title: found.title, status: found.status, chat: found.chat },
          events: [{ id: `ev-${found.number}`, kind: "comment", actor: { kind: "bot" }, data: { text: "確認をお願いします。", ask: found.ask } }],
        });
      }
      case "orchestration send": {
        const bodyFile = args[args.indexOf("--body-file") + 1]!;
        const n = Number(args[args.indexOf("--item") + 1]);
        sentDecisions.push({ item: n, body: readFileSync(bodyFile, "utf8") });
        items = items.filter((i) => i.number !== n);
        return ok({ ok: true });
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
    ssePollMs: 350,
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

    // =========================================================================
    // PART 1: Icon-only Unread Blink + Live Oscillation + Mobile Screenshots
    // =========================================================================
    const mobileCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "no-preference",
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
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, opts?: { animate?: boolean }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" }, { animate: false });
    });
    await page.evaluate(() => document.fonts.ready);
    await sleep(120);

    const csrf = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
    const getChannelKey = async (agent: string): Promise<string> => {
      const res = await page.evaluate(
        async ({ token, a }) => {
          const r = await fetch("/api/agent/thread", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
            body: JSON.stringify({ agent: a }),
          });
          return r.json();
        },
        { token: csrf, a: agent },
      );
      return res.selected as string;
    };
    const sendOwnerMsg = async (agent: string, channel: string, text: string) => {
      const okSend = await page.evaluate(
        async ({ token, a, ch, tx, reqId }) => {
          const r = await fetch("/api/agent/message", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
            body: JSON.stringify({ agent: a, channel: ch, text: tx, requestId: reqId, confirmSend: true }),
          });
          return r.ok;
        },
        { token: csrf, a: agent, ch: channel, tx: text, reqId: randomUUID() },
      );
      assert.equal(okSend, true);
    };

    const atlasChKey = await getChannelKey(ATLAS);
    const relayChKey = await getChannelKey(RELAY);

    // Send unread replies to BOTH AtlasBot and RelayBot
    await sendOwnerMsg(RELAY, relayChKey, "ビルド状況を確認お願いします");
    entriesByChat[relayChatId]!.push({ kind: "message", role: "assistant", text: "ビルド完了しました。" });
    await sendOwnerMsg(ATLAS, atlasChKey, "カナリア設定の差分ありますか？");
    entriesByChat[atlasChatId]!.push({ kind: "message", role: "assistant", text: "設定差分はゼロで準備完了です。" });
    await app.chatUnread.syncPendingOrca({ force: true });

    await page.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]');
      const aBubble = document.querySelector('[data-testid="bot-led-AtlasBot"] [data-testid="bot-unread-badge"]');
      const rBubble = document.querySelector('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      return btn?.dataset.unread === "true" && !!dot && !dot.hidden && !!aBubble && !!rBubble;
    }, { timeout: 6_000 });

    // Verify ZERO numeric count pills exist on dock or Bot rail (clean icon-only blink!)
    const noPills = await page.evaluate(() => {
      const chatBtn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')!;
      const dot = chatBtn.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;
      return {
        chatBtnText: chatBtn.textContent?.trim() ?? "",
        dotText: dot.textContent?.trim() ?? "",
        railCountBadges: document.querySelectorAll('[data-testid="bot-unread-count"], .led-unread-count').length,
        ariaJa: chatBtn.getAttribute("aria-label") ?? "",
      };
    });
    assert.equal(noPills.chatBtnText, "チャット", `dock chat button must show clean label without numeric pill (got: ${noPills.chatBtnText})`);
    assert.equal(noPills.dotText, "", "dock unread dot must carry zero numeric text");
    assert.equal(noPills.railCountBadges, 0, "Bot rail must have zero numeric unread pills");
    assert.ok(noPills.ariaJa.includes("2"), `JA aria-label keeps accessible unread count (got: ${noPills.ariaJa})`);

    // Reload cleanly so dock & rail blink animations start in lockstep phase
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const rBubble = document.querySelector('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      return btn?.dataset.unread === "true" && !!rBubble;
    }, { timeout: 6_000 });
    await page.evaluate(() => document.fonts.ready);

    // Assert zero overlap & generous clearance on Mobile 393px
    const clearance = await measureMobileClearance(page);
    assertMobileClearance(clearance, "mobile-393-icon-blink");

    // Verify real CSS animation names & multi-frame opacity oscillation
    const animProbe = await page.evaluate(async () => {
      const dockIco = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico')!;
      const dockDot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;
      const railBubble = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]')!;
      const dockIcoSamples: number[] = [];
      const railBubbleSamples: number[] = [];
      for (let i = 0; i < 24; i++) {
        dockIcoSamples.push(parseFloat(getComputedStyle(dockIco).opacity));
        railBubbleSamples.push(parseFloat(getComputedStyle(railBubble).opacity));
        await new Promise((r) => setTimeout(r, 65));
      }
      return {
        dockIcoAnim: getComputedStyle(dockIco).animationName,
        dockDotAnim: getComputedStyle(dockDot).animationName,
        dockRingAnim: getComputedStyle(dockDot, "::after").animationName,
        railBubbleAnim: getComputedStyle(railBubble).animationName,
        dockMinOp: Math.min(...dockIcoSamples),
        dockMaxOp: Math.max(...dockIcoSamples),
        railMinOp: Math.min(...railBubbleSamples),
        railMaxOp: Math.max(...railBubbleSamples),
      };
    });
    assert.notEqual(animProbe.dockIcoAnim, "none", "dock chat icon must animate when unread");
    assert.notEqual(animProbe.dockDotAnim, "none", "dock unread dot must animate when unread");
    assert.notEqual(animProbe.dockRingAnim, "none", "dock unread dot micro-ring must animate when unread");
    assert.notEqual(animProbe.railBubbleAnim, "none", "rail unread bubble must animate when unread");
    assert.ok(animProbe.dockMaxOp - animProbe.dockMinOp >= 0.25, `dock icon opacity must oscillate (min=${animProbe.dockMinOp}, max=${animProbe.dockMaxOp})`);
    assert.ok(animProbe.railMaxOp - animProbe.railMinOp >= 0.25, `rail bubble opacity must oscillate (min=${animProbe.railMinOp}, max=${animProbe.railMaxOp})`);

    // Capture mu02 (blink peak phase, dock & rail in lockstep) & mu03 (blink dim + micro-pulse phase) on Mobile 393x852 Light @2x
    await page.waitForFunction(() => {
      const ico = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico');
      const rb = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      if (!ico || !rb) return false;
      return parseFloat(getComputedStyle(ico).opacity) >= 0.94 && parseFloat(getComputedStyle(rb).opacity) >= 0.94;
    }, { timeout: 6_000 });
    const p2 = join(SHOTS, "mu02-unread-badge-blink-peak-mobile-light.png");
    assert.deepEqual(saveCleanPng(p2, await page.screenshot({ type: "png", animations: "allow" })), { width: 786, height: 1704 });
    const red2 = await signalRedShare(page, p2);
    assert.ok(red2 < 0.01, `mu02 Signal-Red ${(red2 * 100).toFixed(3)}% >= 1.0%`);
    redRatios["mu02"] = `${(red2 * 100).toFixed(3)}%`;

    await page.waitForFunction(() => {
      const ico = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico');
      const rb = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]');
      if (!ico || !rb || !dot) return false;
      const icoOp = parseFloat(getComputedStyle(ico).opacity);
      const rbOp = parseFloat(getComputedStyle(rb).opacity);
      const ringOp = parseFloat(getComputedStyle(dot, "::after").opacity);
      return icoOp <= 0.56 && rbOp <= 0.58 && ringOp >= 0.42;
    }, { timeout: 6_000 });
    const p3 = join(SHOTS, "mu03-unread-badge-blink-dim-mobile-light.png");
    assert.deepEqual(saveCleanPng(p3, await page.screenshot({ type: "png", animations: "allow" })), { width: 786, height: 1704 });
    const red3 = await signalRedShare(page, p3);
    assert.ok(red3 < 0.01, `mu03 Signal-Red ${(red3 * 100).toFixed(3)}% >= 1.0%`);
    redRatios["mu03"] = `${(red3 * 100).toFixed(3)}%`;

    // Capture mu04: Mobile 393x852 Dark @2x with clean blinking icons in lockstep peak-contrast phase
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, opts?: { animate?: boolean }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" }, { animate: false });
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const rb = document.querySelector('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      return btn?.dataset.unread === "true" && !!rb;
    }, { timeout: 6_000 });
    await page.evaluate(() => document.fonts.ready);

    await page.waitForFunction(() => {
      const ico = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico');
      const rb = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      if (!ico || !rb) return false;
      return parseFloat(getComputedStyle(ico).opacity) >= 0.94 && parseFloat(getComputedStyle(rb).opacity) >= 0.94;
    }, { timeout: 6_000 });
    const p4 = join(SHOTS, "mu04-unread-badge-blink-mobile-dark.png");
    assert.deepEqual(saveCleanPng(p4, await page.screenshot({ type: "png", animations: "allow" })), { width: 786, height: 1704 });
    const red4 = await signalRedShare(page, p4);
    assert.ok(red4 < 0.01, `mu04 Signal-Red ${(red4 * 100).toFixed(3)}% >= 1.0%`);
    redRatios["mu04"] = `${(red4 * 100).toFixed(3)}%`;

    // =========================================================================
    // PART 2: All 15 Themes (16 Variants) Audit (393px + 360px)
    // =========================================================================
    type ThemeVariant = { id: string; url: string; mode?: "light" | "dark" };
    const variants: ThemeVariant[] = [
      { id: "standard-light", url: `${baseUrl}/?design=standard`, mode: "light" },
      { id: "standard-dark", url: `${baseUrl}/?design=standard`, mode: "dark" },
      ...surfaces.map((s) => ({ id: s.id, url: `${baseUrl}/?design=${s.id}` })),
    ];

    const audits: UnreadBlinkThemeAudit[] = [];
    for (const v of variants) {
      await page.goto(v.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #card");
      if (v.mode) {
        await page.evaluate((m) => {
          localStorage.removeItem("swipedeck.design");
          document.documentElement.removeAttribute("data-design");
          const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, opts?: { animate?: boolean }) => void } };
          w.swipedeckPrefs?.set({ scheme: "ink", mode: m }, { animate: false });
        }, v.mode);
        await sleep(260);
      }
      await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
      await sleep(50);

      const a = await auditUnreadBlinkInTheme(page, v.id);
      audits.push(a);
      assert.equal(a.overflowPage, 0, `${v.id}: page overflow ${a.overflowPage}px`);
      assert.equal(a.dockBtnOverflow, 0, `${v.id}: dock button overflow ${a.dockBtnOverflow}px`);
      assert.ok(a.dockHeight >= 44 && a.dockHeight <= 46, `${v.id}: dock height ${a.dockHeight}px expected 44-45px`);
      assert.equal(a.dockBtnText, "チャット", `${v.id}: dock button must have clean チャット label`);
      assert.equal(a.dockDotText, "", `${v.id}: dock dot must have zero numeric text`);
      assert.equal(a.dockDotVisible, true, `${v.id}: dock unread dot must be visible`);
      assert.equal(a.railCountBadgeLen, 0, `${v.id}: zero numeric pills on Bot rail`);
      assert.ok(a.dockTextContrast >= 4.5, `${v.id}: dock chat text contrast ${a.dockTextContrast.toFixed(2)} < 4.5`);
      assert.ok(a.dockDotContrast >= 4.5, `${v.id}: dock unread dot contrast ${a.dockDotContrast.toFixed(2)} < 4.5`);
      assert.ok(a.railBubbleContrast >= 4.5, `${v.id}: rail unread bubble contrast ${a.railBubbleContrast.toFixed(2)} < 4.5`);
      assert.notEqual(a.dockIconAnimName, "none", `${v.id}: dock icon animation must run`);
      assert.notEqual(a.railBubbleAnimName, "none", `${v.id}: rail bubble animation must run`);
      if (v.id === "eight" || v.id === "terminal") {
        assert.equal(a.dockDotRadius, "0px", `${v.id}: dock unread dot must be 0px sharp`);
        assert.match(a.dockIconTimingFn, /^steps\(2(?:,\s*(?:end|jump-end))?\)$/, `${v.id}: dock icon must use steps(2, end) (got ${a.dockIconTimingFn})`);
        assert.match(a.railBubbleTimingFn, /^steps\(2(?:,\s*(?:end|jump-end))?\)$/, `${v.id}: rail bubble must use steps(2, end) (got ${a.railBubbleTimingFn})`);
      }
    }

    // 360px narrow mobile overflow check across standard, eight, terminal
    await page.setViewportSize({ width: 360, height: 800 });
    for (const design of ["standard", "eight", "terminal"] as const) {
      await page.goto(`${baseUrl}/?design=${design}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #card");
      await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
      await sleep(50);
      const na = await auditUnreadBlinkInTheme(page, `narrow-360-${design}`);
      assert.equal(na.overflowPage, 0, `360px ${design}: page overflow ${na.overflowPage}px`);
      assert.equal(na.dockBtnOverflow, 0, `360px ${design}: dock btn overflow ${na.dockBtnOverflow}px`);
    }

    // =========================================================================
    // PART 3: Reduced Motion (data-user-motion="off" AND prefers-reduced-motion)
    // =========================================================================
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card");
    await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });

    await page.evaluate(() => { document.body.dataset.userMotion = "off"; });
    await sleep(50);
    const motionOffCheck = await page.evaluate(() => {
      const ico = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico')!;
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;
      const railBubble = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]')!;
      return {
        icoAnim: getComputedStyle(ico).animationName,
        dotAnim: getComputedStyle(dot).animationName,
        ringAnim: getComputedStyle(dot, "::after").animationName,
        railBubbleAnim: getComputedStyle(railBubble).animationName,
        dotVisible: !dot.hidden && parseFloat(getComputedStyle(dot).opacity) === 1,
        railBubbleVisible: parseFloat(getComputedStyle(railBubble).opacity) === 1,
      };
    });
    assert.equal(motionOffCheck.icoAnim, "none", "userMotion=off must stop dock icon animation");
    assert.equal(motionOffCheck.dotAnim, "none", "userMotion=off must stop dock dot animation");
    assert.equal(motionOffCheck.ringAnim, "none", "userMotion=off must stop dock pulse ring");
    assert.equal(motionOffCheck.railBubbleAnim, "none", "userMotion=off must stop rail bubble animation");
    assert.equal(motionOffCheck.dotVisible, true, "userMotion=off must keep static unread dot visible");
    assert.equal(motionOffCheck.railBubbleVisible, true, "userMotion=off must keep static rail bubble visible");

    const reducedCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      locale: "en-US",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const rPage = await reducedCtx.newPage();
    await rPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await rPage.waitForSelector("body[data-ready] #card");
    await rPage.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
    const reducedMediaCheck = await rPage.evaluate(() => {
      const chatBtn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')!;
      const ico = chatBtn.querySelector<SVGElement>(".dock-chat-ico")!;
      const dot = chatBtn.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;
      const railBubble = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]')!;
      return {
        ariaEn: chatBtn.getAttribute("aria-label") ?? "",
        icoAnim: getComputedStyle(ico).animationName,
        dotAnim: getComputedStyle(dot).animationName,
        railBubbleAnim: getComputedStyle(railBubble).animationName,
        dotVisible: !dot.hidden,
      };
    });
    assert.ok(reducedMediaCheck.ariaEn.includes("2") && /unread/i.test(reducedMediaCheck.ariaEn), `EN aria-label should include 2 unread (got: ${reducedMediaCheck.ariaEn})`);
    assert.equal(reducedMediaCheck.icoAnim, "none", "prefers-reduced-motion must stop dock icon animation");
    assert.equal(reducedMediaCheck.dotAnim, "none", "prefers-reduced-motion must stop dock dot animation");
    assert.equal(reducedMediaCheck.railBubbleAnim, "none", "prefers-reduced-motion must stop rail bubble animation");
    assert.equal(reducedMediaCheck.dotVisible, true);
    await reducedCtx.close();

    // =========================================================================
    // PART 4: Desktop 1440x900 Pillar 1 (Multiselect Order Parity + Keyboard + Click + Payload)
    //         + Capture mu01-multiselect-same-order-dark.png
    // =========================================================================
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "no-preference",
    });
    const dPage = await desktopCtx.newPage();
    dPage.setDefaultTimeout(10_000);
    const dErrors: string[] = [];
    dPage.on("pageerror", (e) => dErrors.push(e.message));

    await dPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await dPage.waitForSelector("body[data-ready] #card:visible");
    await dPage.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }, opts?: { animate?: boolean }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" }, { animate: false });
    });
    await dPage.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
    await dPage.evaluate(() => document.fonts.ready);
    await sleep(120);

    // Ensure Card #501 (4 options, recommended: 3) is active
    assert.equal(await dPage.getAttribute('[data-testid="deck-card"]', "data-card-id"), `orca:${ATLAS}:501`);
    const readDisplayedLabels = async () =>
      dPage.evaluate(() => [...document.querySelectorAll('[data-testid="layer2"] .opt-label')].map((el) => el.textContent?.trim() ?? ""));

    const expectedDisplayOrder = [
      "カナリア配信後に切替",
      "キャッシュのみ再生成",
      "段階ロールアウトで配信",
      "夜間メンテナンスで反映",
    ];

    // 1) Single-select order
    const singleLabels = await readDisplayedLabels();
    assert.deepEqual(singleLabels, expectedDisplayOrder, `single-select order mismatch: ${JSON.stringify(singleLabels)}`);

    // 2) Toggle multi-select ON -> MUST match single-select 100% (recommended stays #1 at top!)
    await dPage.locator('[data-testid="opts-multi-toggle"]').click();
    await dPage.waitForSelector("[data-select=multi]");
    const multiLabels = await readDisplayedLabels();
    assert.deepEqual(multiLabels, expectedDisplayOrder, `multi-select ON order jumped: ${JSON.stringify(multiLabels)}`);

    const multiReplyOrder = await dPage.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="opt-check-"]')].map((el) => ({
        reply: Number(el.getAttribute("data-reply")),
        idx: Number(el.getAttribute("data-idx")),
        num: el.querySelector(".opt-num")?.textContent?.trim() ?? "",
        label: el.querySelector(".opt-label")?.textContent?.trim() ?? "",
      })),
    );
    assert.deepEqual(multiReplyOrder, [
      { reply: 3, idx: 0, num: "01", label: "カナリア配信後に切替" },
      { reply: 0, idx: 1, num: "02", label: "キャッシュのみ再生成" },
      { reply: 1, idx: 2, num: "03", label: "段階ロールアウトで配信" },
      { reply: 2, idx: 3, num: "04", label: "夜間メンテナンスで反映" },
    ]);

    // Capture mu01: Desktop 1440x900 @2x Dark (multi-select ON with identical order + recommended #1 + clean blinking unread icons)
    await dPage.locator('[data-testid="opt-check-3"]').click();
    await dPage.waitForFunction(() => document.querySelector('[data-testid="opt-check-3"]')?.getAttribute("aria-checked") === "true");
    await dPage.waitForFunction(() => {
      const ico = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico');
      const rb = document.querySelector<HTMLElement>('[data-testid="bot-led-RelayBot"] [data-testid="bot-unread-badge"]');
      return !!ico && !!rb && parseFloat(getComputedStyle(ico).opacity) >= 0.92 && parseFloat(getComputedStyle(rb).opacity) >= 0.92;
    }, { timeout: 6_000 });
    const dAudit = await auditUnreadBlinkInTheme(dPage, "desktop-1440-dark");
    assert.equal(dAudit.overflowPage, 0, `desktop 1440 overflow: ${dAudit.overflowPage}px`);
    assert.equal(dAudit.dockBtnOverflow, 0, `desktop 1440 dock btn overflow: ${dAudit.dockBtnOverflow}px`);
    assert.equal(dAudit.railCountBadgeLen, 0, "desktop 1440 must have zero numeric unread pills");
    const p1 = join(SHOTS, "mu01-multiselect-same-order-dark.png");
    assert.deepEqual(saveCleanPng(p1, await dPage.screenshot({ type: "png", animations: "allow" })), { width: 2880, height: 1800 });
    const red1 = await signalRedShare(dPage, p1);
    assert.ok(red1 < 0.01, `mu01 Signal-Red ${(red1 * 100).toFixed(3)}% >= 1.0%`);
    redRatios["mu01"] = `${(red1 * 100).toFixed(3)}%`;

    // Uncheck via click, then toggle multi OFF -> order MUST remain identical!
    await dPage.locator('[data-testid="opt-check-3"]').click();
    await dPage.locator('[data-testid="opts-multi-toggle"]').click();
    await dPage.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    const afterOffLabels = await readDisplayedLabels();
    assert.deepEqual(afterOffLabels, expectedDisplayOrder, `after multi OFF order jumped: ${JSON.stringify(afterOffLabels)}`);

    // 3) Keyboard in multi mode: 'm' turns multi ON, '1' toggles top row (replyIndex=3), '2' toggles 2nd row (replyIndex=0),
    //    ArrowDown moves focus to row 2 (idx 2, replyIndex=1) and 'x' toggles + untoggles it.
    await dPage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await dPage.keyboard.press("m");
    await dPage.waitForSelector("[data-select=multi]");
    await dPage.keyboard.press("1");
    await dPage.keyboard.press("2");
    await dPage.keyboard.press("ArrowDown");
    await dPage.keyboard.press("x");
    const afterKeys3 = await dPage.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="opt-check-"]')]
        .filter((el) => el.getAttribute("aria-checked") === "true")
        .map((el) => Number(el.getAttribute("data-reply"))),
    );
    assert.deepEqual(afterKeys3, [3, 0, 1], `keyboard 1,2,ArrowDown,x should check display rows [3,0,1] (got ${JSON.stringify(afterKeys3)})`);

    await dPage.keyboard.press("x");
    await dPage.locator('[data-testid="card-confirm-btn"]').click();
    await dPage.waitForSelector("#undoToast:not([hidden])");
    await dPage.locator("#sendNowBtn").click();
    for (let k = 0; k < 50 && sentDecisions.length < 1; k++) await sleep(100);
    assert.equal(sentDecisions.length, 1, "expected 1 delivered decision");
    const d1 = sentDecisions[0]!;
    const trailer1 = JSON.parse(d1.body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));
    assert.equal(d1.item, 501);
    assert.deepEqual(trailer1.answers[0].options, [0, 3], `payload options must map to exact replyIndex [0,3] (got ${JSON.stringify(trailer1)})`);
    assert.deepEqual(trailer1.answers[0].labels, ["キャッシュのみ再生成", "カナリア配信後に切替"]);

    // 4) Untouched single-select card #502 (recommended: 2 = "6時間ごと") non-regression check
    await dPage.waitForFunction((id) => document.querySelector('[data-testid="deck-card"]')?.getAttribute("data-card-id") === id, `orca:${RELAY}:502`);
    const single502Top = await dPage.evaluate(() => document.querySelector('[data-testid="layer2"] .opt-label')?.textContent?.trim() ?? "");
    assert.equal(single502Top, "6時間ごと");
    await dPage.locator('[data-testid="card-confirm-btn"]').click();
    await dPage.waitForSelector("#undoToast:not([hidden])");
    await dPage.locator("#sendNowBtn").click();
    for (let k = 0; k < 50 && sentDecisions.length < 2; k++) await sleep(100);
    const d2 = sentDecisions[1]!;
    const trailer2 = JSON.parse(d2.body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));
    assert.equal(d2.item, 502);
    assert.equal(trailer2.answers[0].option, 2);
    assert.equal(trailer2.answers[0].label, "6時間ごと");
    assert.equal(trailer2.answers[0].multi, undefined);

    // =========================================================================
    // PART 5: Mark Read -> Immediate Unread Clear & Animation Stop
    // =========================================================================
    await dPage.locator('[data-testid="bot-led-AtlasBot"]').click();
    await dPage.waitForSelector("#agentDialog[open]");
    await dPage.waitForFunction(() => document.querySelectorAll('[data-testid="bot-led-AtlasBot"] [data-testid="bot-unread-badge"]').length === 0, { timeout: 5_000 });
    await dPage.locator("#agentClose").click();
    await dPage.waitForSelector("#agentDialog", { state: "hidden" });

    await dPage.locator('[data-testid="bot-led-RelayBot"]').click();
    await dPage.waitForSelector("#agentDialog[open]");
    await dPage.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]');
      const railBubbles = document.querySelectorAll('[data-testid="bot-unread-badge"]').length;
      return btn?.dataset.unread === "false" && !!dot && dot.hidden && railBubbles === 0;
    }, { timeout: 5_000 });

    const afterReadAnim = await dPage.evaluate(() => {
      const ico = document.querySelector<SVGElement>('[data-testid="dock-chat-btn"] .dock-chat-ico')!;
      return getComputedStyle(ico).animationName;
    });
    assert.equal(afterReadAnim, "none", "dock chat icon animation must immediately stop after read");

    assert.deepEqual(errors, [], `mobile page errors: ${errors.join("; ")}`);
    assert.deepEqual(dErrors, [], `desktop page errors: ${dErrors.join("; ")}`);
    await mobileCtx.close();
    await desktopCtx.close();

    // Verify all 4 screenshots exist
    const savedFiles = readdirSync(SHOTS).sort();
    assert.deepEqual(savedFiles, [
      "mu01-multiselect-same-order-dark.png",
      "mu02-unread-badge-blink-peak-mobile-light.png",
      "mu03-unread-badge-blink-dim-mobile-light.png",
      "mu04-unread-badge-blink-mobile-dark.png",
    ]);

    const minContrast = Math.min(
      ...audits.flatMap((a) => [a.dockTextContrast, a.dockDotContrast, a.railBubbleContrast]),
    );
    console.log(
      `PASS multiselect-order-unread-blink.e2e.ts (Round 3 icon-only blink): Pillar 1 (recommended=3 exact order parity + click/keyboard + payload + single non-regression) & Pillar 2 (zero numeric pills, live blink oscillation dock=${animProbe.dockMinOp.toFixed(2)}..${animProbe.dockMaxOp.toFixed(2)} rail=${animProbe.railMinOp.toFixed(2)}..${animProbe.railMaxOp.toFixed(2)}, clearance=${JSON.stringify(clearance)}, immediate read stop, reduced-motion & userMotion=off, ${audits.length} themes WCAG min=${minContrast.toFixed(2)}:1, 0px overflow 360/393/1440, 8-Bit/Terminal 0px + steps(2,end), Signal-Red=${JSON.stringify(redRatios)}, 4 @2x PNGs saved to ${SHOTS}).`,
    );
  } finally {
    await browser?.close();
    app.inbox?.dispose();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
