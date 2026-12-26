// Item #382 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, zero real Orca access):
//   - Verifies removal of the ~41px `.thread-tabs` row and expanded `#agentFeed` vertical height (~422px on 393x852)
//   - Verifies top-right 44x44px `#agentHistory` icon button immediately left of `#agentClose` (clean gap, aria-label, aria-pressed, title)
//   - Verifies 1-tap toggle to Bot history list -> row tap opens Item #372 Markdown detail sheet -> close/Back/Esc returns to history list -> Esc closes dialog
//   - Verifies reopening defaults to messages view; read-only/offline agents still open cleanly in history view
//   - Audits ALL 16 theme variants (Standard Light/Dark + all 14 custom designs) on 393px & 360px & 1440px:
//       * WCAG AA >= 4.5:1 contrast (inactive & active history button + history bar + rows)
//       * >= 44x44px tap targets on history icon, close icon, history back button, and history rows
//       * 0px horizontal overflow across 360px / 393px / 1440px
//       * 0px sharp corners preserved on 8-Bit & Terminal themes
//   - Captures 5 @2x PNGs (strictly IHDR/IDAT/IEND chunks, Signal-Red <= 0.50%, 0 PII) into .jade/agent-history-icon-shots/:
//       ah01-chat-mobile-light.png
//       ah02-chat-mobile-dark.png
//       ah03-history-view-mobile-light.png
//       ah04-history-detail-mobile-light.png
//       ah05-chat-desktop-light.png

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "agent-history-icon-shots");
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

async function measureSignalRedPct(page: Page, pngPath: string): Promise<number> {
  const b64 = readFileSync(pngPath).toString("base64");
  return page.evaluate(async (dataUri) => {
    const img = new Image();
    img.src = dataUri;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    const total = c.width * c.height;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i]!;
      const g = px[i + 1]!;
      const b = px[i + 2]!;
      if (r >= 180 && r - Math.max(g, b) >= 75 && g <= 115 && b <= 115) red++;
    }
    return Math.round((red / total) * 10000) / 100;
  }, `data:image/png;base64,${b64}`);
}

interface ThemeAudit {
  id: string;
  histW: number;
  histH: number;
  closeW: number;
  closeH: number;
  gap: number;
  minContrast: number;
  worstElement: string;
  overflow393: number;
  overflow360: number;
  retroRadii: Record<string, string>;
}

async function auditAgentDialog(page: Page, themeId: string): Promise<{
  histW: number;
  histH: number;
  closeW: number;
  closeH: number;
  gap: number;
  minContrast: number;
  worstElement: string;
  overflow: number;
  retroRadii: Record<string, string>;
}> {
  return page.evaluate(() => {
    const dialog = document.getElementById("agentDialog")!;
    const top = dialog.querySelector(".thread-top")!;
    const feed = document.getElementById("agentFeed")!;
    const histBtn = document.getElementById("agentHistory")!;
    const closeBtn = document.getElementById("agentClose")!;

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
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.722 * 0 + 0.0722 * f(b);
    };
    const contrastRatio = (c1: [number, number, number, number], c2: [number, number, number, number]) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const probes: Array<[string, string]> = [
      ["history-btn", "#agentHistory"],
      ["close-btn", "#agentClose"],
      ["history-back", "#agentHistoryBack"],
      ["history-title", "#agentHistoryTitle"],
      ["row-meta", "#agentFeed .thread-record .thread-meta"],
      ["row-subject", "#agentFeed .thread-record .thread-subject"],
      ["row-answer", "#agentFeed .thread-record .thread-answer"],
      ["row-chevron", "#agentFeed .thread-record-chevron"],
    ];

    let minContrast = Infinity;
    let worstElement = "";
    for (const [label, sel] of probes) {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el || el.hidden || el.offsetParent === null) continue;
      const st = getComputedStyle(el);
      const fg = parseColor(st.color);
      const bg = effectiveBg(el);
      const ratio = Math.round(contrastRatio(fg, bg) * 100) / 100;
      if (ratio < minContrast) {
        minContrast = ratio;
        worstElement = `${label} (${ratio}:1)`;
      }
    }

    const hr = histBtn.getBoundingClientRect();
    const cr = closeBtn.getBoundingClientRect();
    const overflow = Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      dialog.scrollWidth - dialog.clientWidth,
      top.scrollWidth - top.clientWidth,
      feed.scrollWidth - feed.clientWidth,
    );

    const retroRadii: Record<string, string> = {};
    for (const [k, sel] of Object.entries({
      historyBtn: "#agentHistory",
      closeBtn: "#agentClose",
      historyBack: "#agentHistoryBack",
      recordBtn: "#agentFeed .thread-record-btn",
    })) {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (el && !el.hidden) retroRadii[k] = getComputedStyle(el).borderRadius;
    }

    return {
      histW: Math.round(hr.width * 10) / 10,
      histH: Math.round(hr.height * 10) / 10,
      closeW: Math.round(cr.width * 10) / 10,
      closeH: Math.round(cr.height * 10) / 10,
      gap: Math.round((cr.left - hr.right) * 10) / 10,
      minContrast,
      worstElement,
      overflow,
      retroRadii,
    };
  });
}

const HISTORY_ORIGINAL_MD = [
  "## 回答履歴タブ構成の最終整理",
  "",
  "**案 3（タブ廃止＋右上履歴アイコン）** を採用し、会話の吹き出し領域を縦方向に約 `+42px` 広げます。関連設計は [履歴詳細シート](item:372) と [デザイン比較メモ](https://example.com/design-spec) を参照してください。",
  "",
  "- **ヘッダー構成**: `判断待ち` バッジの右に `44×44px` の履歴アイコン、`×` との間に十分な余白を確保",
  "- **原文直結**: 履歴一覧の各行から **Item #372** の Markdown 整形シートへそのまま遷移",
  "- **セキュリティ確認**: `<script>window.__xss=1</script>` / [無効リンク](javascript:alert(1)) は完全に無害化",
  "",
  "| 比較項目 | 旧タブ方式 | 案 3（アイコン方式） |",
  "| --- | :---: | :---: |",
  "| 吹き出し縦領域 | 380px | **422px (+42px)** |",
  "| 履歴到達タップ数 | 1 タップ | 1 タップ |",
  "",
  "> 補足: 8-Bit・Terminal の鋭角テーマを含め全 16 バリアントで WCAG AA 4.5:1 以上を維持します。",
].join("\n");

mkdirSync(SHOTS, { recursive: true });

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
  allowedHosts: buildAllowedHosts("127.0.0.1"),
  mediaPolicy: buildMediaPolicy({ roots: [] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("No real Orca CLI calls allowed in agent-history-icon E2E");
  },
});

const baseUrl = server.url.origin;
const forgeCh = { agent: "Forge", session: "Home Chat", channelId: randomUUID() };
const chatRpc = async (args: object) => {
  const res = await fetch(`${baseUrl}/api/inbox/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ ...forgeCh, action: "poll", ...args }),
  });
  assert.equal(res.status, 200);
  return res.json() as Promise<{ messages?: { id: string; text: string }[] }>;
};

let browser: Browser | null = null;

try {
  // Seed 2 pending cards for Forge (so header shows "判断待ち 2") + 1 for ArchiveBot (read-only/offline)
  const { ask: ask1 } = app.inbox!.create({
    title: "回答履歴タブの整理方針",
    agent: "Forge",
    session: "Home Chat",
    question: "タブ行を外して右上履歴アイコンにする案 3 で本実装を進めますか？",
    options: [
      { label: "案 3 で本実装する", detail: "吹き出し領域を +42px 拡大し、右上に 44px 履歴アイコンを配置" },
      { label: "現行 2 タブを維持する", detail: "ヘッダー下のタブ行を残す" },
    ],
  });
  app.inbox!.create({
    title: "テーマ配色コントラスト確認",
    agent: "Forge",
    session: "Home Chat",
    question: "全 15 テーマの WCAG AA 監査を実行しますか？",
    options: [{ label: "今すぐ実行" }, { label: "あとで" }],
  });
  app.inbox!.create({
    title: "アーカイブ確認",
    agent: "ArchiveBot",
    question: "過去のログを確認しますか？",
    options: [{ label: "確認する" }, { label: "スキップ" }],
  });

  // Register Forge chat channel and seed realistic conversation turns matching Option 3 reference
  await chatRpc({ askId: ask1.id });
  const sideChannelId = randomUUID();
  await chatRpc({ channelId: sideChannelId, session: "Design Notes" });

  // Seed rich history records for Forge (distinct answeredAt so #364 deterministically appears at top) + 1 for ArchiveBot
  const seedNow = Date.now();
  app.providerRegistry.history.add({
    agent: "Forge",
    title: "添付メディア（画像・PDF・テキスト）送信対応",
    summary: "チャット入力欄の + ボタンとプレビュー付きで実装する",
    kind: "decide",
    source: "inbox",
    cardId: "inbox:ask-379",
    itemNumber: 379,
    answeredAt: seedNow - 60_000,
    snapshot: {
      question: "Agent Chat へのファイル添付 UX はどれにしますか？",
      options: [
        { label: "+ ボタン＆貼り付け／D&D 対応", selected: true, recommended: true },
        { label: "画像のみ対応", selected: false },
      ],
      original: "### 添付メディア対応\n\nPNG / JPEG / WebP / PDF / TXT / MD / JSON を安全に添付できます。",
    },
  });
  app.providerRegistry.history.add({
    agent: "Forge",
    title: "タブ構成の事前整理（案 3 採用）",
    summary: "案 3（タブ廃止＋右上履歴アイコン）で進める",
    kind: "decide",
    source: "inbox",
    cardId: "inbox:ask-364",
    itemNumber: 364,
    answeredAt: seedNow,
    snapshot: {
      question: "メッセージ横の「回答履歴」タブの扱いを選んでください",
      options: [
        { label: "案 1: 現行 2 タブを維持", description: "見慣れた構成だが吹き出し欄が 41px 狭い", selected: false },
        { label: "案 3: タブ廃止＋右上 44px 履歴アイコン", description: "吹き出し欄 +42px 拡大、1 タップで履歴＆原文詳細へ直結", recommended: true, selected: true },
        { label: "案 2: チャット専用へ一本化", description: "ヘッダー最簡潔だが会話中に履歴を開きにくい", selected: false },
      ],
      original: HISTORY_ORIGINAL_MD,
      doneMeans: "全 15 テーマで WCAG AA 4.5:1 以上・0px オーバーフロー・既存回帰 E2E 全 PASS",
      links: [
        { label: "SwipeDeck 仕様メモ", url: "https://example.com/spec/382" },
        { label: "Blocked XSS", url: "javascript:alert(1)" },
      ],
    },
  });
  app.providerRegistry.history.add({
    agent: "ArchiveBot",
    title: "週次アーカイブの保管期間",
    summary: "90 日保管で確定",
    kind: "decide",
    source: "inbox",
    cardId: "inbox:ask-120",
    itemNumber: 120,
    answeredAt: seedNow - 120_000,
    snapshot: {
      question: "アーカイブ保管期間を選んでください",
      options: [{ label: "90 日保管", selected: true }, { label: "30 日保管", selected: false }],
      original: "### 保管ポリシー\n\n- 90 日後に自動圧縮します。",
    },
  });

  browser = await chromium.launch({ executablePath: chromePath(), headless: true });

  // -------------------------------------------------------------------------
  // 1. Mobile 393×852 @2x Flow + Screenshots ah01–ah04
  // -------------------------------------------------------------------------
  const ctx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.setDefaultTimeout(10_000);

  await page.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #card:visible");
  await page.evaluate(() => {
    localStorage.removeItem("swipedeck.design");
    document.documentElement.removeAttribute("data-design");
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
  });
  await page.evaluate(() => document.fonts.ready);
  await sleep(250);

  // Open Forge chat dialog
  await page.locator("#card .bot-chip").tap();
  await page.locator("#agentDraft:visible").waitFor();

  // Seed 2 realistic message exchanges through real Inbox API so bubbles fill the expanded area nicely
  const sendAndReply = async (ownerText: string, agentReply: string) => {
    await page.locator("#agentDraft").fill(ownerText);
    await page.locator("#agentSend").tap();
    await page.waitForSelector(".thread-line.out[data-state=queued]");
    const polled = await chatRpc({});
    const last = polled.messages?.at(-1);
    assert.ok(last, "expected queued message on inbox poll");
    await chatRpc({ action: "reply", replyTo: last.id, text: agentReply, requestId: randomUUID() });
    await page.getByText(agentReply, { exact: true }).waitFor({ timeout: 6000 });
  };

  await sendAndReply(
    "タブ行を外すと吹き出し欄はどれくらい広がりますか？",
    "上部タブ行は 41px です。\n外すと吹き出し欄が約 11%（+42px）広がります。",
  );
  await sendAndReply(
    "過去の回答履歴も 1 タップで見られると安心ですね。",
    "右上「×」の左隣に 44×44px の履歴アイコンを置きました。タップするとこの Bot の回答履歴と原文詳細をすぐ確認できます。",
  );
  await sleep(150);

  // Verify tab bar is completely removed & modal elevated high with dramatically expanded feed height
  const layoutCheck = await page.evaluate(() => {
    const dialog = document.getElementById("agentDialog")!;
    const top = dialog.querySelector(".thread-top")!;
    const feed = document.getElementById("agentFeed")!;
    const histBtn = document.getElementById("agentHistory")!;
    const closeBtn = document.getElementById("agentClose")!;
    const histBar = document.getElementById("agentHistoryBar")!;
    const dr = dialog.getBoundingClientRect();
    const hr = histBtn.getBoundingClientRect();
    const cr = closeBtn.getBoundingClientRect();
    return {
      hasTabs: !!document.querySelector(".thread-tabs"),
      hasOldMessagesBtn: !!document.getElementById("agentMessages"),
      hasOldRefreshBtn: !!document.getElementById("agentRefresh"),
      viewAttr: dialog.dataset.view,
      ariaPressed: histBtn.getAttribute("aria-pressed"),
      ariaLabel: histBtn.getAttribute("aria-label") ?? "",
      title: histBtn.getAttribute("title") ?? "",
      histBarHidden: histBar.hidden,
      dialogTop: Math.round(dr.top),
      dialogH: Math.round(dr.height),
      topH: Math.round(top.getBoundingClientRect().height),
      feedH: Math.round(feed.getBoundingClientRect().height),
      histW: Math.round(hr.width),
      histH: Math.round(hr.height),
      closeW: Math.round(cr.width),
      closeH: Math.round(cr.height),
      gap: Math.round(cr.left - hr.right),
      histLeftOfClose: hr.right <= cr.left,
    };
  });
  console.log("Mobile 393x852 layout metrics:", layoutCheck);
  assert.equal(layoutCheck.hasTabs, false, ".thread-tabs must not exist");
  assert.equal(layoutCheck.hasOldMessagesBtn, false, "#agentMessages must not exist");
  assert.equal(layoutCheck.hasOldRefreshBtn, false, "#agentRefresh must not exist");
  assert.equal(layoutCheck.viewAttr, "messages");
  assert.equal(layoutCheck.ariaPressed, "false");
  assert.ok(layoutCheck.ariaLabel.length > 0, "history icon needs aria-label");
  assert.ok(layoutCheck.title.length > 0, "history icon needs title");
  assert.equal(layoutCheck.histBarHidden, true, "history bar must stay hidden in messages view");
  assert.ok(layoutCheck.dialogTop >= 24 && layoutCheck.dialogTop <= 110, `mobile modal top edge must be elevated (24..110px), got ${layoutCheck.dialogTop}px`);
  assert.ok(layoutCheck.dialogH >= 720, `mobile modal height must be >= 720px, got ${layoutCheck.dialogH}px`);
  assert.ok(layoutCheck.feedH >= 600, `expanded feed height expected >= 600px, got ${layoutCheck.feedH}px`);
  assert.ok(layoutCheck.histW >= 44 && layoutCheck.histH >= 44, `history icon tap area must be >=44x44, got ${layoutCheck.histW}x${layoutCheck.histH}`);
  assert.ok(layoutCheck.histLeftOfClose && layoutCheck.gap >= 4, `history icon must sit cleanly left of close (gap=${layoutCheck.gap}px)`);

  // Capture ah01: Mobile Light Chat
  const ah01Path = join(SHOTS, "ah01-chat-mobile-light.png");
  const ah01Dim = saveCleanPng(ah01Path, await page.screenshot({ type: "png" }));
  assert.deepEqual(ah01Dim, { width: 786, height: 1704 });

  // Switch to Dark mode and capture ah02: Mobile Dark Chat
  await page.evaluate(() => {
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "ink", mode: "dark" });
  });
  await sleep(150);
  const ah02Path = join(SHOTS, "ah02-chat-mobile-dark.png");
  const ah02Dim = saveCleanPng(ah02Path, await page.screenshot({ type: "png" }));
  assert.deepEqual(ah02Dim, { width: 786, height: 1704 });

  // Switch back to Light mode -> 1 tap on top-right History icon -> History List view
  await page.evaluate(() => {
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
  });
  await sleep(120);
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[data-view="history"] .thread-record-btn');
  await sleep(120);

  const histViewCheck = await page.evaluate(() => {
    const dialog = document.getElementById("agentDialog")!;
    const histBtn = document.getElementById("agentHistory")!;
    const histBar = document.getElementById("agentHistoryBar")!;
    const histBack = document.getElementById("agentHistoryBack")!;
    const inputWrap = document.getElementById("agentInput")!;
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>("#agentFeed .thread-record-btn"));
    return {
      viewAttr: dialog.dataset.view,
      ariaPressed: histBtn.getAttribute("aria-pressed"),
      histBarHidden: histBar.hidden,
      histBackHidden: histBack.hidden,
      histBackH: Math.round(histBack.getBoundingClientRect().height),
      inputHidden: inputWrap.hidden,
      rowCount: rows.length,
      minRowH: Math.min(...rows.map((r) => Math.round(r.getBoundingClientRect().height))),
      feedText: document.getElementById("agentFeed")!.innerText,
    };
  });
  assert.equal(histViewCheck.viewAttr, "history");
  assert.equal(histViewCheck.ariaPressed, "true");
  assert.equal(histViewCheck.histBarHidden, false);
  assert.equal(histViewCheck.histBackHidden, false);
  assert.ok(histViewCheck.histBackH >= 44, `history back button height >= 44px, got ${histViewCheck.histBackH}`);
  assert.equal(histViewCheck.inputHidden, true, "chat composer must hide in history view");
  assert.equal(histViewCheck.rowCount, 2, "Forge should have 2 history rows");
  assert.ok(histViewCheck.minRowH >= 44, `history row height >= 44px, got ${histViewCheck.minRowH}`);
  assert.ok(!histViewCheck.feedText.includes("ArchiveBot") && !histViewCheck.feedText.includes("週次アーカイブ"), "no cross-bot history leak");

  // Capture ah03: Mobile Light History List
  const ah03Path = join(SHOTS, "ah03-history-view-mobile-light.png");
  const ah03Dim = saveCleanPng(ah03Path, await page.screenshot({ type: "png" }));
  assert.deepEqual(ah03Dim, { width: 786, height: 1704 });

  // Tap first history row -> opens Item #372 Markdown detail sheet directly!
  await page.locator("#agentFeed .thread-record-btn").first().tap();
  await page.waitForSelector('#historyBackdrop:not([hidden]) #historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
  await sleep(150);

  const detailCheck = await page.evaluate(() => {
    const sheet = document.getElementById("historySheet")!;
    const body = document.getElementById("historyDetailBody")!;
    const dialog = document.getElementById("agentDialog") as HTMLDialogElement;
    return {
      dialogOpen: dialog.open,
      sheetView: sheet.dataset.view,
      answerText: body.querySelector('[data-testid="history-detail-answer"]')?.textContent ?? "",
      selectedBadge: body.querySelector('[data-testid="history-detail-selected-badge"]')?.textContent ?? "",
      hasH2: !!body.querySelector(".orig-md-h2"),
      hasTable: !!body.querySelector(".orig-md-table"),
      hasCode: !!body.querySelector(".orig-md-code"),
      itemId: body.querySelector(".orig-md-item-id")?.textContent ?? "",
      xssRan: (window as unknown as { __xss?: number }).__xss === 1,
      rawSymbols: body.innerText.includes("## ") || body.innerText.includes("**案 3"),
      unsafeLinks: body.querySelectorAll('a[href^="javascript:"]').length,
    };
  });
  assert.equal(detailCheck.dialogOpen, false, "#agentDialog suspends cleanly while #372 detail sheet is open");
  assert.equal(detailCheck.sheetView, "detail");
  assert.ok(detailCheck.answerText.includes("案 3"));
  assert.ok(detailCheck.selectedBadge.includes("選択済み"));
  assert.equal(detailCheck.hasH2, true);
  assert.equal(detailCheck.hasTable, true);
  assert.equal(detailCheck.hasCode, true);
  assert.equal(detailCheck.itemId, "#372");
  assert.equal(detailCheck.xssRan, false);
  assert.equal(detailCheck.rawSymbols, false);
  assert.equal(detailCheck.unsafeLinks, 0);

  // Capture ah04: Mobile Light History Detail (#372)
  const ah04Path = join(SHOTS, "ah04-history-detail-mobile-light.png");
  const ah04Dim = saveCleanPng(ah04Path, await page.screenshot({ type: "png" }));
  assert.deepEqual(ah04Dim, { width: 786, height: 1704 });

  // Click "#historyDetailBack" -> closes #historyBackdrop and resumes #agentDialog on history list!
  await page.locator("#historyDetailBack").tap();
  await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
  await page.waitForSelector('#agentDialog[open][data-view="history"] .thread-record-btn');

  // Verify full 3-stage Escape chain: Detail -> History List -> Chat Messages -> Dialog closed
  await page.locator("#agentFeed .thread-record-btn").first().tap();
  await page.waitForSelector('#historyBackdrop:not([hidden]) #historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');

  // Escape #1: Detail sheet -> History List (focus restored inside dialog on clicked row)
  await page.keyboard.press("Escape");
  await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
  await page.waitForSelector('#agentDialog[open][data-view="history"]');
  const focusAfterEsc1 = await page.evaluate(() => ({
    inDialog: Boolean(document.activeElement?.closest("#agentDialog")),
    isHistoryRow: Boolean(document.activeElement?.matches("button[data-history-id]")),
  }));
  assert.equal(focusAfterEsc1.inDialog, true, "Escape #1 must keep focus inside #agentDialog");
  assert.equal(focusAfterEsc1.isHistoryRow, true, "Escape #1 must restore focus to the clicked history row");

  // Escape #2: History List -> Chat Messages (dialog stays open, focus moves to #agentHistory)
  await page.keyboard.press("Escape");
  await page.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  assert.equal(await page.getAttribute("#agentHistory", "aria-pressed"), "false");
  const focusAfterEsc2 = await page.evaluate(() => document.activeElement?.id ?? "");
  assert.equal(focusAfterEsc2, "agentHistory", "Escape #2 must return to chat and focus #agentHistory");

  // Escape #3: Chat Messages -> Dialog closed
  await page.keyboard.press("Escape");
  await page.waitForSelector("#agentDialog", { state: "hidden" });

  // Reopen #agentDialog -> must default back to messages view!
  await page.locator("#card .bot-chip").tap();
  await page.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  assert.equal(await page.getAttribute("#agentHistory", "aria-pressed"), "false");
  assert.equal(await page.getAttribute("#agentHistory", "aria-disabled"), null);

  // Verify direct Chat -> History -> Escape steps back to Chat without closing dialog
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[open][data-view="history"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');

  // Verify both tap return mechanisms from history view: (a) clicking #agentHistory toggle again, (b) clicking #agentHistoryBack
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[data-view="history"]');
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[data-view="messages"] #agentDraft:visible');

  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[data-view="history"]');
  await page.locator("#agentHistoryBack").tap();
  await page.waitForSelector('#agentDialog[data-view="messages"] #agentDraft:visible');

  // Verify virtual-keyboard compact viewport keeps header & composer strictly inside viewport
  await page.setViewportSize({ width: 393, height: 480 });
  await sleep(100);
  const kbFit = await page.evaluate(() => {
    const d = document.getElementById("agentDialog")!.getBoundingClientRect();
    const top = document.querySelector("#agentDialog .thread-top")!.getBoundingClientRect();
    const inp = document.getElementById("agentInput")!.getBoundingClientRect();
    return {
      dialogTop: Math.round(d.top),
      topInside: top.top >= 0 && top.bottom <= window.innerHeight,
      inputInside: inp.top >= top.bottom && inp.bottom <= window.innerHeight + 1,
    };
  });
  assert.equal(kbFit.topInside, true, `keyboard viewport header must stay inside viewport: ${JSON.stringify(kbFit)}`);
  assert.equal(kbFit.inputInside, true, `keyboard viewport composer must stay inside viewport: ${JSON.stringify(kbFit)}`);
  await page.setViewportSize({ width: 393, height: 852 });
  await sleep(300);

  // Verify tapping the top breathing scrim gap above #agentDialog dismisses the modal cleanly
  await page.mouse.click(196, 20);
  await page.waitForSelector("#agentDialog", { state: "hidden" });

  // -------------------------------------------------------------------------
  // 1b. Round 4: Header-row swipe-down-to-dismiss verification (4 patterns)
  // -------------------------------------------------------------------------
  const dragHeader = async (startX: number, startY: number, dy: number, steps: number, stepDelayMs = 12) => {
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(startX, startY + (dy * i) / steps);
      if (stepDelayMs > 0) await sleep(stepDelayMs);
    }
    await page.mouse.up();
    await sleep(120);
  };

  // Reopen Forge chat dialog & verify touch-action: none on .thread-top (Android Chrome PTR guard)
  await page.locator("#card .bot-chip").tap();
  await page.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  const headerTouchAction = await page.evaluate(() => getComputedStyle(document.querySelector("#agentDialog .thread-top")!).touchAction);
  assert.equal(headerTouchAction, "none", ".thread-top must set touch-action: none for Android PTR protection");

  const headerBox = await page.evaluate(() => {
    const r = document.querySelector("#agentDialog .thread-top")!.getBoundingClientRect();
    const hb = document.getElementById("agentHistory")!.getBoundingClientRect();
    return {
      cx: Math.round(r.left + r.width * 0.35),
      cy: Math.round(r.top + r.height * 0.5),
      histX: Math.round(hb.left + hb.width * 0.5),
      histY: Math.round(hb.top + hb.height * 0.5),
    };
  });

  // Pattern 2: Slow short pull (+30px) -> snaps back without closing, top stays 52px & transform/translate cleared
  await dragHeader(headerBox.cx, headerBox.cy, 30, 8, 30);
  const afterShortPull = await page.evaluate(() => {
    const d = document.getElementById("agentDialog") as HTMLDialogElement;
    const cs = getComputedStyle(d);
    return {
      open: d.open,
      view: d.dataset.view,
      top: Math.round(d.getBoundingClientRect().top),
      transform: cs.transform,
      translate: cs.translate,
      pulling: d.dataset.pulling ?? null,
    };
  });
  assert.equal(afterShortPull.open, true, "short +30px pull must NOT close dialog");
  assert.equal(afterShortPull.top, 52, `short pull must snap back to top=52px, got ${afterShortPull.top}`);
  assert.equal(afterShortPull.transform, "none", "short pull must clear transform");
  assert.equal(afterShortPull.translate, "none", "short pull must clear translate");
  assert.equal(afterShortPull.pulling, null);

  // Pattern 1: Large downward swipe (+140px) on header -> closes dialog cleanly; reopen restores top=52px & transform=none
  await dragHeader(headerBox.cx, headerBox.cy, 140, 8, 12);
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  await page.locator("#card .bot-chip").tap();
  await page.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  const afterReopen = await page.evaluate(() => {
    const d = document.getElementById("agentDialog") as HTMLDialogElement;
    const cs = getComputedStyle(d);
    return {
      top: Math.round(d.getBoundingClientRect().top),
      transform: cs.transform,
      translate: cs.translate,
      view: d.dataset.view,
    };
  });
  assert.equal(afterReopen.top, 52, `reopened dialog top expected 52px, got ${afterReopen.top}`);
  assert.equal(afterReopen.transform, "none");
  assert.equal(afterReopen.translate, "none");
  assert.equal(afterReopen.view, "messages");

  // Pattern 3: Downward swipe (+140px) starting over header while in History List view -> closes whole dialog; reopen returns to messages view
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[open][data-view="history"] .thread-record-btn');
  await dragHeader(headerBox.histX, headerBox.histY, 140, 8, 12);
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  await page.locator("#card .bot-chip").tap();
  await page.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  const afterHistSwipeReopen = await page.evaluate(() => {
    const d = document.getElementById("agentDialog") as HTMLDialogElement;
    return { view: d.dataset.view, top: Math.round(d.getBoundingClientRect().top), transform: getComputedStyle(d).transform };
  });
  assert.equal(afterHistSwipeReopen.view, "messages", "reopen after history swipe-close must default to messages");
  assert.equal(afterHistSwipeReopen.top, 52);
  assert.equal(afterHistSwipeReopen.transform, "none");

  // Pattern 4: Normal taps on #agentHistory and #agentClose remain 100% responsive
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[open][data-view="history"]');
  await page.locator("#agentHistory").tap();
  await page.waitForSelector('#agentDialog[open][data-view="messages"]');
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });

  // Verify read-only/offline agent (ArchiveBot: 0 channels, 1 history record) opens cleanly in history view,
  // exposes contextual read-only aria-label/aria-disabled, links to #372, and closes directly on Escape from history
  await page.locator('[data-testid="bot-led-ArchiveBot"]').tap();
  await page.waitForSelector('#agentDialog[open][data-view="history"]');
  assert.equal(await page.locator("#agentHistoryBack").isHidden(), true, "read-only agent hides back-to-chat button");
  assert.equal(await page.locator("#agentInput").isHidden(), true, "read-only agent hides chat input");
  assert.equal(await page.getAttribute("#agentHistory", "aria-pressed"), "true");
  assert.equal(await page.getAttribute("#agentHistory", "aria-label"), "回答履歴");
  assert.equal(await page.getAttribute("#agentHistory", "aria-disabled"), "true");
  await page.locator("#agentFeed .thread-record-btn").first().tap();
  await page.waitForSelector('#historyBackdrop:not([hidden]) #historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
  await page.locator("#historyDetailClose").tap();
  await page.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
  await page.waitForSelector('#agentDialog[open][data-view="history"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector("#agentDialog", { state: "hidden" });

  // Reset filter to All
  await page.locator('[data-testid="bot-led-all"]').tap();
  await sleep(100);

  // -------------------------------------------------------------------------
  // 2. Audit ALL 16 Theme Variants (Standard Light/Dark + 14 custom designs) on 393px & 360px
  // -------------------------------------------------------------------------
  type ThemeVariant = { id: string; url: string; mode?: "light" | "dark" };
  const variants: ThemeVariant[] = [
    { id: "standard-light", url: `${baseUrl}/?design=standard`, mode: "light" },
    { id: "standard-dark", url: `${baseUrl}/?design=standard`, mode: "dark" },
    ...surfaces.map((s) => ({ id: s.id, url: `${baseUrl}/?design=${s.id}` })),
  ];

  const audits: ThemeAudit[] = [];
  for (const v of variants) {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(v.url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready] #card:visible");
    if (v.mode) {
      await page.evaluate((m) => {
        localStorage.removeItem("swipedeck.design");
        document.documentElement.removeAttribute("data-design");
        const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
        w.swipedeckPrefs?.set({ scheme: "ink", mode: m });
      }, v.mode);
      await sleep(80);
    }
    // Open Forge's agent dialog directly via the bot rail pill
    await page.locator('[data-testid="bot-led-Forge"]').click();
    await page.waitForSelector('#agentDialog[open][data-view="messages"]');
    await sleep(60);

    // Audit inactive state (messages view) at 393px
    const msgAudit = await auditAgentDialog(page, v.id);
    // Switch to active state (history view) at 393px
    await page.locator("#agentHistory").click();
    await page.waitForSelector('#agentDialog[data-view="history"] .thread-record-btn');
    await sleep(60);
    const histAudit = await auditAgentDialog(page, v.id);

    // Check 360x800 narrow mobile overflow (both history & messages)
    await page.setViewportSize({ width: 360, height: 800 });
    await sleep(60);
    const hist360 = await auditAgentDialog(page, v.id);
    await page.locator("#agentHistory").click();
    await page.waitForSelector('#agentDialog[data-view="messages"]');
    await sleep(40);
    const msg360 = await auditAgentDialog(page, v.id);

    const minContrast = Math.min(msgAudit.minContrast, histAudit.minContrast);
    const worstElement = msgAudit.minContrast <= histAudit.minContrast ? `msg:${msgAudit.worstElement}` : `hist:${histAudit.worstElement}`;
    const overflow393 = Math.max(msgAudit.overflow, histAudit.overflow);
    const overflow360 = Math.max(msg360.overflow, hist360.overflow);

    audits.push({
      id: v.id,
      histW: msgAudit.histW,
      histH: msgAudit.histH,
      closeW: msgAudit.closeW,
      closeH: msgAudit.closeH,
      gap: msgAudit.gap,
      minContrast,
      worstElement,
      overflow393,
      overflow360,
      retroRadii: histAudit.retroRadii,
    });

    assert.ok(msgAudit.histW >= 44 && msgAudit.histH >= 44, `[${v.id}] history icon < 44x44: ${msgAudit.histW}x${msgAudit.histH}`);
    assert.ok(msgAudit.closeW >= 44 && msgAudit.closeH >= 44, `[${v.id}] close icon < 44x44: ${msgAudit.closeW}x${msgAudit.closeH}`);
    assert.ok(msgAudit.gap >= 4, `[${v.id}] gap between history and close < 4px: ${msgAudit.gap}px`);
    assert.ok(minContrast >= 4.5, `[${v.id}] WCAG AA contrast failed: ${worstElement}`);
    assert.equal(overflow393, 0, `[${v.id}] 393px overflow=${overflow393}px`);
    assert.equal(overflow360, 0, `[${v.id}] 360px overflow=${overflow360}px`);
    if (v.id === "eight" || v.id === "terminal") {
      for (const [k, rad] of Object.entries(histAudit.retroRadii)) {
        assert.equal(rad, "0px", `[${v.id}] ${k} expected 0px sharp corner, got ${rad}`);
      }
    }
  }
  await ctx.close();

  // -------------------------------------------------------------------------
  // 3. Desktop 1440×900 @2x Verification + Screenshot ah05
  // -------------------------------------------------------------------------
  const dCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const dPage = await dCtx.newPage();
  dPage.on("pageerror", (e) => pageErrors.push(e.message));
  dPage.setDefaultTimeout(10_000);

  await dPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
  await dPage.waitForSelector("body[data-ready] #card:visible");
  await dPage.evaluate(() => {
    localStorage.removeItem("swipedeck.design");
    document.documentElement.removeAttribute("data-design");
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
  });
  await dPage.evaluate(() => document.fonts.ready);
  await sleep(200);

  await dPage.locator("#card .bot-chip").click();
  await dPage.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  await sleep(150);

  const desktopAudit = await auditAgentDialog(dPage, "desktop-standard-light");
  assert.ok(desktopAudit.histW >= 44 && desktopAudit.histH >= 44);
  assert.ok(desktopAudit.minContrast >= 4.5, `desktop contrast failed: ${desktopAudit.worstElement}`);
  assert.equal(desktopAudit.overflow, 0, `desktop overflow=${desktopAudit.overflow}px`);
  const desktopBox = await dPage.evaluate(() => {
    const r = document.getElementById("agentDialog")!.getBoundingClientRect();
    return { top: Math.round(r.top), height: Math.round(r.height) };
  });
  console.log("Desktop 1440x900 modal metrics:", desktopBox);
  assert.ok(desktopBox.height >= 720 && desktopBox.height <= 852, `desktop modal height expected 720..852px, got ${desktopBox.height}px`);
  assert.ok(desktopBox.top >= 24, `desktop modal top breathing margin expected >= 24px, got ${desktopBox.top}px`);

  const ah05Path = join(SHOTS, "ah05-chat-desktop-light.png");
  const ah05Dim = saveCleanPng(ah05Path, await dPage.screenshot({ type: "png" }));
  assert.deepEqual(ah05Dim, { width: 2880, height: 1800 });

  // Desktop drill-down to #372 detail & full 3-stage Escape chain
  await dPage.locator("#agentHistory").click();
  await dPage.waitForSelector('#agentDialog[data-view="history"] .thread-record-btn');
  await dPage.locator("#agentFeed .thread-record-btn").first().click();
  await dPage.waitForSelector('#historyBackdrop:not([hidden]) #historyDetailView:not([hidden]) [data-testid="history-detail-markdown"]');
  await dPage.keyboard.press("Escape");
  await dPage.waitForSelector("#historyBackdrop[hidden]", { state: "hidden" });
  await dPage.waitForSelector('#agentDialog[open][data-view="history"]');
  await dPage.keyboard.press("Escape");
  await dPage.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  await dPage.keyboard.press("Escape");
  await dPage.waitForSelector("#agentDialog", { state: "hidden" });

  // Desktop Round 4.1 adversarial mouse guard: release outside header must NEVER leak state or cause ghost hover drag
  await dPage.locator("#card .bot-chip").click();
  await dPage.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  const dHeader = await dPage.evaluate(() => {
    const r = document.querySelector("#agentDialog .thread-top")!.getBoundingClientRect();
    return {
      left: Math.round(r.left),
      top: Math.round(r.top),
      cx: Math.round(r.left + r.width * 0.35),
      cy: Math.round(r.top + r.height * 0.5),
    };
  });
  // (a) Press 6px from top of header, move 8px up outside header, release outside, then hover unpressed +45px inside header
  await dPage.mouse.move(dHeader.cx, dHeader.top + 6);
  await dPage.mouse.down();
  await dPage.mouse.move(dHeader.cx, dHeader.top - 4);
  await dPage.mouse.up();
  await dPage.mouse.move(dHeader.cx, dHeader.top + 48);
  await sleep(60);
  const ghostCheck = await dPage.evaluate(() => {
    const d = document.getElementById("agentDialog") as HTMLDialogElement;
    const cs = getComputedStyle(d);
    return {
      open: d.open,
      pulling: d.dataset.pulling ?? null,
      translate: cs.translate,
      top: Math.round(d.getBoundingClientRect().top),
    };
  });
  assert.equal(ghostCheck.open, true);
  assert.equal(ghostCheck.pulling, null, "unpressed hover after outside release must NEVER ghost-drag");
  assert.equal(ghostCheck.translate, "none");
  assert.equal(ghostCheck.top, 63);

  // (b) Drag horizontally outside header and release, then immediately drag downward +140px -> must NOT be wedged
  await dPage.mouse.move(dHeader.cx, dHeader.cy);
  await dPage.mouse.down();
  await dPage.mouse.move(dHeader.left - 40, dHeader.cy);
  await dPage.mouse.up();
  await sleep(40);
  await dPage.mouse.move(dHeader.cx, dHeader.cy);
  await dPage.mouse.down();
  for (let i = 1; i <= 6; i++) {
    await dPage.mouse.move(dHeader.cx, dHeader.cy + (140 * i) / 6);
    await sleep(10);
  }
  await dPage.mouse.up();
  await dPage.waitForSelector("#agentDialog", { state: "hidden" });
  console.log("Round 4.1 desktop adversarial mouse checks PASS");

  // Verify Signal-Red <= 0.50% across ALL 5 captured screenshots
  const redReport: Record<string, number> = {};
  for (const name of [
    "ah01-chat-mobile-light.png",
    "ah02-chat-mobile-dark.png",
    "ah03-history-view-mobile-light.png",
    "ah04-history-detail-mobile-light.png",
    "ah05-chat-desktop-light.png",
  ]) {
    const pct = await measureSignalRedPct(dPage, join(SHOTS, name));
    redReport[name] = pct;
    assert.ok(pct <= 0.5, `${name}: Signal-Red ${pct}% > 0.50%`);
  }

  await dCtx.close();

  // -------------------------------------------------------------------------
  // 4. Round 4.1 Real CDP Touch + Default Motion Verification (Mobile 393×852)
  // Exercises implicit child touch pointer capture (H2#agentName, SPAN#agentFace,
  // BUTTON#agentHistory) and WAAPI releaseSheet() animations under normal motion.
  // -------------------------------------------------------------------------
  const tCtx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "no-preference",
  });
  const tPage = await tCtx.newPage();
  tPage.on("pageerror", (e) => pageErrors.push(e.message));
  tPage.setDefaultTimeout(10_000);
  const cdp = await tCtx.newCDPSession(tPage);

  const cdpTouchSwipe = async (startX: number, startY: number, dy: number, steps: number, stepDelayMs: number) => {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: Math.round(startX), y: Math.round(startY), id: 1 }],
    });
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: Math.round(startX), y: Math.round(startY + (dy * i) / steps), id: 1 }],
      });
      if (stepDelayMs > 0) await sleep(stepDelayMs);
    }
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };

  await tPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
  await tPage.waitForSelector("body[data-ready] #card:visible");
  await sleep(150);

  const openAndMeasureTouchTargets = async () => {
    await tPage.locator("#card .bot-chip").tap();
    await tPage.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
    await sleep(450); // wait for dialog entry animation to settle
    return tPage.evaluate(() => {
      const center = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      };
      return {
        title: center(document.getElementById("agentName")!),
        face: center(document.getElementById("agentFace")!),
        hist: center(document.getElementById("agentHistory")!),
      };
    });
  };

  // (a) Real CDP touch short pull (+30px slow) on child #agentFace -> snaps back cleanly to top=52px
  const targets1 = await openAndMeasureTouchTargets();
  await cdpTouchSwipe(targets1.face.x, targets1.face.y, 30, 6, 35);
  await sleep(450);
  const afterTouchShort = await tPage.evaluate(() => {
    const d = document.getElementById("agentDialog") as HTMLDialogElement;
    const cs = getComputedStyle(d);
    return { open: d.open, top: Math.round(d.getBoundingClientRect().top), translate: cs.translate, transform: cs.transform };
  });
  assert.equal(afterTouchShort.open, true, "CDP touch +30px slow pull must snap back without closing");
  assert.equal(afterTouchShort.top, 52, `CDP touch snap-back top expected 52px, got ${afterTouchShort.top}`);
  assert.equal(afterTouchShort.translate, "none");
  assert.equal(afterTouchShort.transform, "none");

  // (b) Real CDP touch large swipe (+140px) directly on child H2#agentName -> must NOT be aborted by child lostpointercapture
  await cdpTouchSwipe(targets1.title.x, targets1.title.y, 140, 8, 14);
  await tPage.waitForSelector("#agentDialog", { state: "hidden" });
  console.log("Round 4.1 CDP touch +140px on H2#agentName PASS");

  // (c) Real CDP touch fast flick (+56px in 3 rapid steps, zero extra sleep) on child H2#agentName -> dismisses cleanly
  const targets2 = await openAndMeasureTouchTargets();
  await cdpTouchSwipe(targets2.title.x, targets2.title.y, 56, 3, 0);
  await tPage.waitForSelector("#agentDialog", { state: "hidden" });
  console.log("Round 4.1 CDP touch fast flick on H2#agentName PASS");

  // (d) Real CDP touch swipe (+140px) directly on child BUTTON#agentHistory while in History List view -> closes whole dialog
  const targets3 = await openAndMeasureTouchTargets();
  await tPage.locator("#agentHistory").tap();
  await tPage.waitForSelector('#agentDialog[open][data-view="history"] .thread-record-btn');
  await cdpTouchSwipe(targets3.hist.x, targets3.hist.y, 140, 8, 14);
  await tPage.waitForSelector("#agentDialog", { state: "hidden" });
  console.log("Round 4.1 CDP touch +140px on BUTTON#agentHistory PASS");

  // Reopen after real touch close -> clean top=52px, default messages view
  await tPage.locator("#card .bot-chip").tap();
  await tPage.waitForSelector('#agentDialog[open][data-view="messages"] #agentDraft:visible');
  await sleep(450);
  const afterTouchReopen = await tPage.evaluate(() => {
    const d = document.getElementById("agentDialog") as HTMLDialogElement;
    return { top: Math.round(d.getBoundingClientRect().top), view: d.dataset.view, translate: getComputedStyle(d).translate };
  });
  assert.equal(afterTouchReopen.top, 52);
  assert.equal(afterTouchReopen.view, "messages");
  assert.equal(afterTouchReopen.translate, "none");
  await tCtx.close();

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);

  console.log(`\nItem #382 Theme Audit (${audits.length}/16 variants PASS):`);
  for (const a of audits) {
    console.log(
      `  ${a.id.padEnd(16)} hist=${a.histW}x${a.histH} gap=${a.gap}px minCR=${a.minContrast.toFixed(2)}:1 (${a.worstElement}) ov393=${a.overflow393} ov360=${a.overflow360}`,
    );
  }
  console.log("Signal-Red pixel ratios:", redReport);
  console.log("Passed Item #382 E2E & captured 5 @2x screenshots in", SHOTS);
} finally {
  if (browser) await browser.close();
  app.inbox?.dispose();
  server.stop(true);
}
