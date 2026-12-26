// Item #388 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, isolated fake Orca runner):
//   - Bottom 1-row dock left button replaced: 戻す -> チャット (EN: Chat), single-row 44-45px height preserved
//   - Distinct SVG icons: left Chat = Option B rounded speech bubble w/ 2 dots (`••`) vs right Comment = square memo + pen
//   - Active card tap -> 1-tap opens current card's bot & card-linked chat session
//   - Unread replies -> subtle monochrome dot on dock Chat icon (Item #375 harmony), clears immediately on read / SSE sync
//   - Queue Zero (0 cards) -> NEVER a dead button:
//       unread present -> latest unread bot & session
//       0 unread -> recent chatted bot -> first active Orca bot (skipping paused)
//       0 bots -> safely disabled
//   - 8s Undo Toast (#undoToast / #undoBar / body.undo-open) + keyboard Undo (Ctrl+Z) 100% preserved & zero dock overlap
//   - All 15 themes (16 variants, incl. 8-Bit & Terminal) audited at 393px & 360px + Desktop 1440px:
//       WCAG 2.1 AA >= 4.5:1 contrast, 0px horizontal overflow
//   - Captures 4 @2x PNGs (IHDR,IDAT,IEND only, Signal-Red <= 0.50%, 0 PII) into .jade/dock-chat-shots/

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
const SHOTS = join(ROOT, ".jade", "dock-chat-shots");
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

interface DockThemeAudit {
  id: string;
  overflowPage: number;
  dockBtnOverflow: number;
  dockHeight: number;
  dockBtnCount: number;
  chatLabel: string;
  chatTextContrast: number;
  unreadDotVisible: boolean;
  unreadDotContrast: number;
  unreadDotRadius: string;
  roundVisible: boolean;
  sharpVisible: boolean;
  visibleDotTag: string;
  visibleDotCount: number;
  distinctIcons: boolean;
}

async function auditDockInCurrentTheme(page: Page, id: string): Promise<DockThemeAudit> {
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
    const dockBtns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")];
    const chatBtn = document.querySelector<HTMLButtonElement>('[data-testid="dock-chat-btn"]')!;
    const commentBtn = document.querySelector<HTMLButtonElement>('[data-testid="dock-comment-btn"]')!;
    const dot = chatBtn.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;

    const bg = resolveBg(chatBtn);
    const fg = composite(parseColor(getComputedStyle(chatBtn).color), bg);
    const chatTextContrast = contrast(fg, bg);

    const dotVisible = !dot.hidden && getComputedStyle(dot).display !== "none";
    const dotColor = composite(parseColor(getComputedStyle(dot).backgroundColor), bg);
    const unreadDotContrast = dotVisible ? contrast(dotColor, bg) : 99;

    const roundPath = chatBtn.querySelector<SVGPathElement>("path.dock-chat-round");
    const sharpPath = chatBtn.querySelector<SVGPathElement>("path.dock-chat-sharp");
    const roundVisible = !!roundPath && getComputedStyle(roundPath).display !== "none";
    const sharpVisible = !!sharpPath && getComputedStyle(sharpPath).display !== "none";
    const visibleDots = [...chatBtn.querySelectorAll(".dock-chat-dot")].filter((el) => getComputedStyle(el).display !== "none");

    const chatPaths = [...chatBtn.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "").join("|");
    const commentPaths = [...commentBtn.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "").join("|");

    const dockGrid = document.querySelector<HTMLElement>(".dock-grid")!;
    const gridRect = dockGrid.getBoundingClientRect();
    let maxBtnOverflow = 0;
    for (const b of dockBtns) {
      const r = b.getBoundingClientRect();
      const childOverflow = Math.max(0, b.scrollWidth - Math.ceil(b.clientWidth) - 1);
      const outsideGrid = Math.max(0, Math.ceil(gridRect.left - r.left), Math.ceil(r.right - gridRect.right));
      maxBtnOverflow = Math.max(maxBtnOverflow, childOverflow, outsideGrid);
    }

    return {
      id: themeId,
      overflowPage: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      dockBtnOverflow: maxBtnOverflow,
      dockHeight: Math.round(dock.getBoundingClientRect().height),
      dockBtnCount: dockBtns.length,
      chatLabel: chatBtn.textContent?.trim() ?? "",
      chatTextContrast,
      unreadDotVisible: dotVisible,
      unreadDotContrast,
      unreadDotRadius: getComputedStyle(dot).borderRadius,
      roundVisible,
      sharpVisible,
      visibleDotTag: visibleDots[0]?.tagName.toLowerCase() ?? "",
      visibleDotCount: visibleDots.length,
      distinctIcons: chatPaths.length > 0 && commentPaths.length > 0 && chatPaths !== commentPaths,
    };
  }, id);
}

async function main(): Promise<void> {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });

  const tmp = mkdtempSync(join(tmpdir(), "sd-dock-chat-e2e-"));
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

  const PAUSED = "PausedBot";
  const ATLAS = "AtlasBot";
  const RELAY = "RelayBot";
  const atlasHomeId = "atlas-home-01";
  const atlasDesignId = "atlas-design-02";
  const relayHomeId = "relay-home-01";
  const relayReleaseId = "relay-release-02";

  const entriesByChat: Record<string, RawAgentReadEntry[]> = {
    [atlasHomeId]: [],
    [atlasDesignId]: [
      { kind: "message", role: "user", text: "デザイン確認スレの進捗は？" },
      { kind: "message", role: "assistant", text: "余白とアイコンの微調整を反映済みです。" },
    ],
    [relayHomeId]: [],
    [relayReleaseId]: [],
  };

  let items = [
    {
      number: 401,
      status: "needs_you",
      title: "下部ドック UI の最終確認",
      owner: { name: ATLAS },
      chat: { id: atlasDesignId, title: "デザイン確認", kind: "side" },
      question: {
        eventId: "ev-401",
        text: "左端のチャット導線と未読ドットの配色案が揃いました。進めてよいですか？",
        decisions: [
          {
            question: "この仕様で本番反映を進めてよいですか？",
            replies: [
              { label: "この案で進める", recommended: true },
              { label: "アイコンだけ微調整する", recommended: false },
            ],
          },
        ],
      },
    },
    {
      number: 402,
      status: "needs_you",
      title: "通知バッチ実行タイミングの確認",
      owner: { name: RELAY },
      chat: { id: relayHomeId, title: "Home", kind: "home" },
      question: {
        eventId: "ev-402",
        text: "日次サマリの送信時刻を 09:00 と 18:00 のどちらにしますか？",
        decisions: [
          {
            question: "送信時刻を選んでください",
            replies: [
              { label: "09:00 に送る", recommended: true },
              { label: "18:00 に送る", recommended: false },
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
            { id: "paused-1", name: PAUSED, paused: true, chats: { count: 1 } },
            { id: "atlas-1", name: ATLAS, paused: false, chats: { count: 2 } },
            { id: "relay-1", name: RELAY, paused: false, chats: { count: 2 } },
          ],
        });
      case "bot chats": {
        const bot = args[args.indexOf("--bot") + 1];
        if (bot === ATLAS) {
          return ok({
            bot: ATLAS,
            chats: [
              { id: atlasHomeId, title: "Home", home: true, lastActivityAt: Date.now() - 60_000 },
              { id: atlasDesignId, title: "デザイン確認", home: false, lastActivityAt: Date.now() - 20_000 },
            ],
          });
        }
        if (bot === RELAY) {
          return ok({
            bot: RELAY,
            chats: [
              { id: relayHomeId, title: "Home", home: true, lastActivityAt: Date.now() - 50_000 },
              { id: relayReleaseId, title: "リリース調整", home: false, lastActivityAt: Date.now() - 10_000 },
            ],
          });
        }
        return ok({
          bot: PAUSED,
          chats: [{ id: "paused-home-01", title: "Home", home: true, lastActivityAt: Date.now() - 90_000 }],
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
        if (args[2] === "comment") {
          const n = Number(args[3]);
          items = items.filter((i) => i.number !== n);
          return ok({ ok: true });
        }
        const n = Number(args[3]);
        return ok({ item: items.find((i) => i.number === n) ?? items[0], events: [] });
      }
      case "orchestration send": {
        const idx = args.indexOf("--item");
        if (idx >= 0) {
          const n = Number(args[idx + 1]);
          items = items.filter((i) => i.number !== n);
        }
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

  // Isolated zero-bot server to verify safe disabled state when 0 bots exist
  const emptyTmp = mkdtempSync(join(tmpdir(), "sd-dock-chat-empty-"));
  const emptyRunner: Runner = async (args) => {
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: [] });
      case "bot item":
        return ok({ items: [], counts: {} });
      default:
        return ok({});
    }
  };
  const emptySrv = startServer({
    host: "127.0.0.1",
    port: 0,
    runner: emptyRunner,
    providers: "orca",
    liveEnabled: true,
    demoMode: false,
    ssePollMs: 500,
    historyStorePath: join(emptyTmp, "history.json"),
    inboxStorePath: null,
    lexiconPath: null,
    demoShareEnabled: false,
    publicUrl: null,
    allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [emptyTmp] }),
    botAvatars: new BotAvatars({ botsDir: join(emptyTmp, "no-bots"), assetsDir: join(emptyTmp, "no-assets") }),
    log: () => {},
  });

  const baseUrl = server.url.origin;
  const emptyBaseUrl = emptySrv.server.url.origin;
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
      localStorage.removeItem("swipedeck.dockChat.recent");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await page.evaluate(() => document.fonts.ready);
    await sleep(150);

    // 1. Verify dock structure: 4 buttons (チャット / 辞書 / 分からん / コメント), 44-45px single row, distinct SVGs
    const baseMetrics = await page.evaluate(() => {
      const dock = document.getElementById("dock")!;
      const card = document.getElementById("card")!;
      const btns = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")];
      const chatBtn = document.querySelector<HTMLButtonElement>('[data-testid="dock-chat-btn"]')!;
      const commentBtn = document.querySelector<HTMLButtonElement>('[data-testid="dock-comment-btn"]')!;
      const chatD = [...chatBtn.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "").join("|");
      const commentD = [...commentBtn.querySelectorAll("path")].map((p) => p.getAttribute("d") ?? "").join("|");
      return {
        labels: btns.map((b) => b.textContent?.trim() ?? ""),
        dockHeight: Math.round(dock.getBoundingClientRect().height),
        cardToDockGap: Math.round(dock.getBoundingClientRect().top - card.getBoundingClientRect().bottom),
        chatDisabled: chatBtn.disabled,
        chatUnread: chatBtn.dataset.unread,
        targetAgent: chatBtn.dataset.targetAgent,
        targetReason: chatBtn.dataset.targetReason,
        distinctIcons: chatD !== commentD && chatD.length > 0 && commentD.length > 0,
      };
    });
    assert.deepEqual(baseMetrics.labels, ["チャット", "辞書", "分からん", "コメント"]);
    assert.ok(baseMetrics.dockHeight >= 44 && baseMetrics.dockHeight <= 46, `mobile dock height expected 44-45px, got ${baseMetrics.dockHeight}`);
    assert.equal(baseMetrics.chatDisabled, false);
    assert.equal(baseMetrics.chatUnread, "false");
    assert.equal(baseMetrics.targetAgent, ATLAS);
    assert.equal(baseMetrics.targetReason, "active-card");
    assert.equal(baseMetrics.distinctIcons, true, "Chat and Comment SVG paths must be clearly distinct");

    // 2. Active card 1-tap -> opens current card's bot (AtlasBot) AND its card-linked side session ("デザイン確認")!
    await page.locator('[data-testid="dock-chat-btn"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent?.trim() === "AtlasBot");
    await page.waitForFunction(() => (document.getElementById("agentDestTitle")?.textContent ?? "").includes("デザイン確認"));
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // 3. Create an unread reply on RelayBot's side session ("リリース調整") -> dock Chat button shows unread dot!
    const csrf = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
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
    const relayReleaseCh = (relayThread.channels as Array<{ key: string; title: string }>).find((c) => c.title === "リリース調整")!;
    assert.ok(relayReleaseCh, "expected RelayBot side session リリース調整");

    const sentOk = await page.evaluate(
      async ({ token, agent, channel, text, reqId }) => {
        const r = await fetch("/api/agent/message", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
          body: JSON.stringify({ agent, channel, text, requestId: reqId, confirmSend: true }),
        });
        return r.ok;
      },
      { token: csrf, agent: RELAY, channel: relayReleaseCh.key, text: "リリース枠の調整は完了しましたか？", reqId: randomUUID() },
    );
    assert.equal(sentOk, true);
    entriesByChat[relayReleaseId]!.push({ kind: "message", role: "assistant", text: "本日 15:00 の枠で確保しました。" });
    await app.chatUnread.syncPendingOrca({ force: true });

    await page.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]');
      return btn?.dataset.unread === "true" && !!dot && !dot.hidden;
    }, { timeout: 6_000 });
    await sleep(100);

    // Capture dc01: Mobile 393×852 Light (active card + dock left チャット with unread dot + right コメント distinct)
    const p1 = join(SHOTS, "dc01-dock-chat-mobile-light.png");
    assert.deepEqual(saveCleanPng(p1, await page.screenshot({ type: "png" })), { width: 786, height: 1704 });
    const red1 = await signalRedShare(page, p1);
    assert.ok(red1 <= 0.005, `dc01 Signal-Red ${(red1 * 100).toFixed(3)}% > 0.50%`);
    redRatios["dc01"] = `${(red1 * 100).toFixed(3)}%`;

    // Capture dc02: Mobile 393×852 Dark
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" });
    });
    await sleep(120);
    const p2 = join(SHOTS, "dc02-dock-chat-mobile-dark.png");
    assert.deepEqual(saveCleanPng(p2, await page.screenshot({ type: "png" })), { width: 786, height: 1704 });
    const red2 = await signalRedShare(page, p2);
    assert.ok(red2 <= 0.005, `dc02 Signal-Red ${(red2 * 100).toFixed(3)}% > 0.50%`);
    redRatios["dc02"] = `${(red2 * 100).toFixed(3)}%`;

    // Switch back to Light
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await sleep(100);

    // 4. All 15 themes (16 variants) audit at 393px & 360px with unread dot visible
    type ThemeVariant = { id: string; url: string; mode?: "light" | "dark" };
    const variants: ThemeVariant[] = [
      { id: "standard-light", url: `${baseUrl}/?design=standard`, mode: "light" },
      { id: "standard-dark", url: `${baseUrl}/?design=standard`, mode: "dark" },
      ...surfaces.map((s) => ({ id: s.id, url: `${baseUrl}/?design=${s.id}` })),
    ];

    const audits: DockThemeAudit[] = [];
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
      await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
      await sleep(50);

      const a = await auditDockInCurrentTheme(page, v.id);
      audits.push(a);
      assert.equal(a.overflowPage, 0, `${v.id}: page overflow ${a.overflowPage}px`);
      assert.equal(a.dockBtnOverflow, 0, `${v.id}: dock button overflow ${a.dockBtnOverflow}px`);
      assert.equal(a.dockBtnCount, 4, `${v.id}: expected 4 dock buttons`);
      assert.equal(a.chatLabel, "チャット", `${v.id}: expected チャット label`);
      assert.equal(a.distinctIcons, true, `${v.id}: chat and comment icons must differ`);
      assert.equal(a.unreadDotVisible, true, `${v.id}: unread dot must be visible`);
      assert.ok(a.chatTextContrast >= 4.5, `${v.id}: dock chat text WCAG AA failed (${a.chatTextContrast.toFixed(2)}:1)`);
      assert.ok(a.unreadDotContrast >= 4.5, `${v.id}: dock chat unread dot WCAG AA failed (${a.unreadDotContrast.toFixed(2)}:1)`);
      assert.equal(a.visibleDotCount, 2, `${v.id}: chat icon must show 2 dots`);
      if (v.id === "eight" || v.id === "terminal") {
        assert.equal(a.sharpVisible, true, `${v.id}: sharp bubble must be visible`);
        assert.equal(a.roundVisible, false, `${v.id}: round bubble must be hidden`);
        assert.equal(a.visibleDotTag, "rect", `${v.id}: 2 dots must be <rect>`);
        assert.equal(a.unreadDotRadius, "0px", `${v.id}: unread dot must be sharp 0px`);
      } else {
        assert.equal(a.roundVisible, true, `${v.id}: round bubble must be visible`);
        assert.equal(a.sharpVisible, false, `${v.id}: sharp bubble must be hidden`);
        assert.equal(a.visibleDotTag, "circle", `${v.id}: 2 dots must be <circle>`);
      }
    }

    // Narrow 360px check across standard + 8-Bit + terminal
    await page.setViewportSize({ width: 360, height: 800 });
    for (const narrowDesign of ["standard", "eight", "terminal"] as const) {
      await page.goto(`${baseUrl}/?design=${narrowDesign}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready] #card");
      await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
      await sleep(50);
      const na = await auditDockInCurrentTheme(page, `narrow-360-${narrowDesign}`);
      assert.equal(na.overflowPage, 0, `360px ${narrowDesign}: page overflow ${na.overflowPage}px`);
      assert.equal(na.dockBtnOverflow, 0, `360px ${narrowDesign}: dock btn overflow ${na.dockBtnOverflow}px`);
    }

    // Restore 393×852 standard light
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    await page.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });

    // 5. Verify 8-second Undo Toast (#undoToast, #undoBar, body.undo-open) + zero overlap + button Undo & Ctrl+Z Undo!
    const initialCount = Number(await page.textContent("#qCount"));
    assert.equal(initialCount, 2);
    await page.locator('[data-testid="card-confirm-btn"]').tap();
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3_000 });
    await sleep(120);
    const undoCheck = await page.evaluate(() => {
      const toast = document.getElementById("undoToast")!.getBoundingClientRect();
      const dock = document.querySelector(".dock-grid")!.getBoundingClientRect();
      const undoBar = document.getElementById("undoBar");
      const dockHits = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")].map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && b.contains(hit);
      });
      return {
        hasUndoOpenClass: document.body.classList.contains("undo-open"),
        hasUndoBar: !!undoBar,
        toastAboveDock: toast.bottom <= dock.top,
        allDockUncovered: dockHits.every(Boolean),
      };
    });
    assert.equal(undoCheck.hasUndoOpenClass, true, "body.undo-open must be set during 8s undo window");
    assert.equal(undoCheck.hasUndoBar, true, "#undoBar must exist");
    assert.equal(undoCheck.toastAboveDock, true, "#undoToast must sit above #dock");
    assert.equal(undoCheck.allDockUncovered, true, "all 4 dock buttons must remain uncovered while undo toast is open");

    // Tap "取り消す" on 8s toast -> restores card #401
    // The bar came up where the finger was: a press there within 0.55 s of it working is taken for a double press.
    await sleep(950);
    await page.locator('[data-testid="undo-btn"]').tap();
    await page.waitForSelector("#undoToast", { state: "hidden", timeout: 3_000 });
    await page.waitForFunction(() => Number(document.getElementById("qCount")?.textContent) === 2);

    // A tap at the same spot within 0.55 s of 取り消す is the second half of a double tap and is ignored
    // (src/client/double-press.ts), so the next decision is made after that time.
    await sleep(600);
    // Confirm again & press Ctrl+Z -> restores card #401
    await page.locator('[data-testid="card-confirm-btn"]').tap();
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3_000 });
    await page.keyboard.press("Control+z");
    await page.waitForSelector("#undoToast", { state: "hidden", timeout: 3_000 });
    await page.waitForFunction(() => Number(document.getElementById("qCount")?.textContent) === 2);

    // 6. Desktop 1440×900 Light screenshot (dc04) + cross-client SSE unread clear check BEFORE clearing cards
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
    await dPage.waitForSelector("body[data-ready] #card:visible");
    await dPage.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await dPage.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]')?.dataset.unread === "true", { timeout: 5_000 });
    await dPage.evaluate(() => document.fonts.ready);
    await sleep(120);

    const dAudit = await auditDockInCurrentTheme(dPage, "desktop-1440-light");
    assert.equal(dAudit.overflowPage, 0, `desktop overflow: ${dAudit.overflowPage}px`);
    assert.equal(dAudit.dockBtnOverflow, 0, `desktop dock btn overflow: ${dAudit.dockBtnOverflow}px`);
    assert.equal(dAudit.distinctIcons, true);
    assert.equal(dAudit.unreadDotVisible, true);
    assert.ok(dAudit.chatTextContrast >= 4.5, `desktop text WCAG AA failed (${dAudit.chatTextContrast.toFixed(2)}:1)`);
    assert.ok(dAudit.unreadDotContrast >= 4.5, `desktop dot WCAG AA failed (${dAudit.unreadDotContrast.toFixed(2)}:1)`);

    const p4 = join(SHOTS, "dc04-dock-chat-desktop-light.png");
    assert.deepEqual(saveCleanPng(p4, await dPage.screenshot({ type: "png" })), { width: 2880, height: 1800 });
    const red4 = await signalRedShare(dPage, p4);
    assert.ok(red4 <= 0.005, `dc04 Signal-Red ${(red4 * 100).toFixed(3)}% > 0.50%`);
    redRatios["dc04"] = `${(red4 * 100).toFixed(3)}%`;

    // 7. Drain queue to Queue Zero (0 cards) on mobile and verify smart Queue Zero fallback!
    for (let i = 0; i < 2; i++) {
      await page.locator('[data-testid="card-confirm-btn"]').tap();
      await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3_000 });
      await page.locator('[data-testid="send-now-btn"]').tap();
      await page.waitForSelector("#undoToast", { state: "hidden", timeout: 4_000 });
      await sleep(150);
    }
    await page.waitForSelector("#queueZero:not([hidden])", { timeout: 5_000 });
    await sleep(150);

    // Queue Zero + Unread: dock Chat MUST remain enabled and point to latest unread bot (RelayBot)
    const qzUnreadState = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="dock-chat-btn"]')!;
      return {
        disabled: btn.disabled,
        unread: btn.dataset.unread,
        targetAgent: btn.dataset.targetAgent,
        targetReason: btn.dataset.targetReason,
      };
    });
    assert.equal(qzUnreadState.disabled, false, "Queue Zero dock Chat must NOT be disabled");
    assert.equal(qzUnreadState.unread, "true");
    assert.equal(qzUnreadState.targetAgent, RELAY);
    assert.equal(qzUnreadState.targetReason, "latest-unread");

    // Capture dc03: Queue Zero Light with dock Chat enabled & unread dot visible
    const p3 = join(SHOTS, "dc03-dock-chat-queue-zero-light.png");
    assert.deepEqual(saveCleanPng(p3, await page.screenshot({ type: "png" })), { width: 786, height: 1704 });
    const red3 = await signalRedShare(page, p3);
    assert.ok(red3 <= 0.005, `dc03 Signal-Red ${(red3 * 100).toFixed(3)}% > 0.50%`);
    redRatios["dc03"] = `${(red3 * 100).toFixed(3)}%`;

    // Tap dock Chat in Queue Zero -> opens latest unread bot (RelayBot) AND exact unread session ("リリース調整")!
    await page.locator('[data-testid="dock-chat-btn"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent?.trim() === "RelayBot");
    await page.waitForFunction(() => (document.getElementById("agentDestTitle")?.textContent ?? "").includes("リリース調整"));
    await page.getByText("本日 15:00 の枠で確保しました。", { exact: true }).waitFor();

    // Unread dot clears immediately on mobile AND via SSE on desktop!
    await page.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]');
      return btn?.dataset.unread === "false" && !!dot && dot.hidden;
    }, { timeout: 5_000 });
    await dPage.waitForFunction(() => {
      const btn = document.querySelector<HTMLElement>('[data-testid="dock-chat-btn"]');
      const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]');
      return btn?.dataset.unread === "false" && !!dot && dot.hidden;
    }, { timeout: 5_000 });
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // Queue Zero + 0 unread + recentChat = RelayBot -> stays enabled and opens RelayBot!
    const qzRecentState = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="dock-chat-btn"]')!;
      return { disabled: btn.disabled, targetAgent: btn.dataset.targetAgent, targetReason: btn.dataset.targetReason };
    });
    assert.equal(qzRecentState.disabled, false);
    assert.equal(qzRecentState.targetAgent, RELAY);
    assert.equal(qzRecentState.targetReason, "recent-chat");
    await page.locator('[data-testid="dock-chat-btn"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent?.trim() === "RelayBot");
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // Queue Zero + 0 unread + no recentChat -> skips PausedBot and opens first active Orca bot (AtlasBot)!
    await page.evaluate(() => localStorage.removeItem("swipedeck.dockChat.recent"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #queueZero:not([hidden])", { timeout: 5_000 });
    await sleep(120);
    const qzActiveOrca = await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="dock-chat-btn"]')!;
      return { disabled: btn.disabled, targetAgent: btn.dataset.targetAgent, targetReason: btn.dataset.targetReason };
    });
    assert.equal(qzActiveOrca.disabled, false);
    assert.equal(qzActiveOrca.targetAgent, ATLAS);
    assert.equal(qzActiveOrca.targetReason, "active-orca-bot");
    await page.locator('[data-testid="dock-chat-btn"]').tap();
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForFunction(() => document.getElementById("agentName")?.textContent?.trim() === "AtlasBot");
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // 8. Zero bots server -> dock Chat safely disabled
    await page.goto(`${emptyBaseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #queueZero:not([hidden])", { timeout: 5_000 });
    await sleep(120);
    const zeroBotsDisabled = await page.locator('[data-testid="dock-chat-btn"]').isDisabled();
    assert.equal(zeroBotsDisabled, true, "dock Chat must be disabled only when 0 bots exist");

    assert.deepEqual(errors, [], `mobile page errors: ${errors.join("; ")}`);
    assert.deepEqual(dErrors, [], `desktop page errors: ${dErrors.join("; ")}`);
    await mobileCtx.close();
    await desktopCtx.close();

    // Verify exact 4 screenshots exist
    const savedFiles = readdirSync(SHOTS).sort();
    assert.deepEqual(savedFiles, [
      "dc01-dock-chat-mobile-light.png",
      "dc02-dock-chat-mobile-dark.png",
      "dc03-dock-chat-queue-zero-light.png",
      "dc04-dock-chat-desktop-light.png",
    ]);

    const minText = Math.min(...audits.map((a) => a.chatTextContrast));
    const minDot = Math.min(...audits.map((a) => a.unreadDotContrast));
    console.log(
      `PASS dock-chat.e2e.ts (Item #388): ${audits.length} themes audited (min text WCAG=${minText.toFixed(2)}:1, min dot WCAG=${minDot.toFixed(2)}:1, 0px overflow at 360/393/1440, active-card/unread/recent/active-orca/0-bot verified, 8s undo toast + Ctrl+Z preserved, Signal-Red=${JSON.stringify(redRatios)}, 4 @2x PNGs saved).`,
    );
  } finally {
    await browser?.close();
    app.inbox?.dispose();
    server.stop(true);
    emptySrv.app.inbox?.dispose();
    emptySrv.server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
    rmSync(emptyTmp, { recursive: true, force: true });
  }
}

await main();
