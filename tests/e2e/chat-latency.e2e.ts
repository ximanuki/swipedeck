// Item #390 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, zero real Orca CLI access):
//   - Pillar 1 (SWR): 0ms instant reopen from memory cache + quiet sync badge + background update + scroll preservation + zero cross-bot bleed
//   - Pillar 2 (Server TTL/Parallel/Destination reuse): verified via real delayed mock Orca runner
//   - Pillar 3 (Optimistic Send):
//       * Immediate `sending` bubble + cleared composer -> seamless `accepted` transition (0 duplicates)
//       * Optimistic attachment send (image ObjectURL + text chip) -> server URL replacement (0 duplicates)
//       * Rapid 2-message consecutive sends -> strict order + 0 duplicates
//       * 504 `send_unknown` -> calm `unknown` ("送達確認中"), NEVER `failed`, NO resend button, auto-recovers on sync
//       * Definite 502 `chat_rejected` -> `failed` bubble + automatic draft recovery + working Resend
//   - Audits ALL 16 theme variants (Standard Light/Dark + all 14 custom designs) on 360px / 393px / 1440px:
//       * WCAG 2.1 AA >= 4.5:1 contrast for `sending` / `unknown` / `failed` / sync badge / fail buttons
//       * 0px horizontal overflow across 360px / 393px / 1440px
//       * 0px sharp corners preserved on 8-Bit & Terminal themes
//   - Captures 4 @2x PNGs (strictly IHDR/IDAT/IEND chunks, Signal-Red <= 0.50%, 0 PII) into .jade/chat-latency-shots/:
//       cl01-optimistic-sending-mobile-light.png
//       cl02-optimistic-sending-mobile-dark.png
//       cl03-swr-instant-reopen-light.png
//       cl04-send-uncertain-and-desktop-light.png

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { surfaces } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "chat-latency-shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/Chromium",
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

function makeSamplePng(): Buffer {
  const w = 64;
  const h = 48;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 44 + Math.round((x / w) * 60);
      rgba[i + 1] = 88 + Math.round((y / h) * 80);
      rgba[i + 2] = 148;
      rgba[i + 3] = 255;
    }
  }
  return encodePng(w, h, rgba);
}

mkdirSync(SHOTS, { recursive: true });

const FORGE = "Forge";
const RELAY = "Relay";

const state = {
  chatsDelayByBot: { [FORGE]: 20, [RELAY]: 20 } as Record<string, number>,
  sendDelayMs: 40,
  sendMode: "ok" as "ok" | "timeout" | "refused",
  entries: {
    "forge-home": [] as RawAgentReadEntry[],
    "relay-home": [] as RawAgentReadEntry[],
  } as Record<string, RawAgentReadEntry[]>,
  sendCount: 0,
};

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "orca",
  liveEnabled: true,
  demoMode: false,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts("127.0.0.1"),
  lexiconPath: null,
  historyStorePath: null,
  inboxStorePath: null,
  chatAttachmentsDir: null,
  mediaPolicy: buildMediaPolicy({ roots: [] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  adapterOptions: { from: "e2e-latency", botsTtlMs: 8_000 },
  chatCacheTtlMs: 8_000,
  runner: async (args) => {
    const cmd = args.slice(0, 2).join(" ");
    if (cmd === "bot list") {
      return ok({
        bots: [
          { id: "bot-forge-390", name: FORGE, paused: false, chats: { count: 1 } },
          { id: "bot-relay-390", name: RELAY, paused: false, chats: { count: 1 } },
        ],
      });
    }
    if (cmd === "bot chats") {
      const botName = args[args.indexOf("--bot") + 1] ?? FORGE;
      const delay = state.chatsDelayByBot[botName] ?? 20;
      if (delay > 0) await sleep(delay);
      if (botName === RELAY) {
        return ok({ bot: RELAY, chats: [{ id: "relay-home", title: "Home", home: true }] });
      }
      return ok({ bot: FORGE, chats: [{ id: "forge-home", title: "Home", home: true }] });
    }
    if (cmd === "bot item") {
      const botName = args[args.indexOf("--bot") + 1] ?? FORGE;
      if (args[2] === "list" && botName === FORGE) {
        return ok({
          items: [
            {
              number: 390,
              status: "needs-you",
              title: "チャットの開閉・送信ラグ改善方針",
              owner: { name: FORGE },
              question: {
                eventId: "ev-390",
                text: "SWR 即時表示・短 TTL キャッシュ・楽観送信 UI の 3 本柱で反映しますか？",
                decisions: [
                  {
                    question: "実装方針を選択",
                    replies: [
                      { label: "3本柱をすべて反映する", recommended: true },
                      { label: "段階的に適用する" },
                    ],
                  },
                ],
              },
            },
          ],
          counts: { needs_you: 1, in_progress: 0 },
        });
      }
      if (args[2] === "show") {
        return ok({
          item: {
            number: 390,
            status: "needs-you",
            title: "チャットの開閉・送信ラグ改善方針",
            owner: { name: FORGE },
          },
          events: [],
        });
      }
      return ok({ items: [], counts: { needs_you: 0, in_progress: 0 } });
    }
    if (cmd === "worktree ps") {
      return ok({ worktrees: [] });
    }
    if (cmd === "agent read") {
      const chatId = args[2]!;
      return ok({ orcaSessionId: chatId, kind: "chat", state: "done", entries: state.entries[chatId] ?? [] });
    }
    if (cmd === "agent send") {
      state.sendCount++;
      if (state.sendDelayMs > 0) await sleep(state.sendDelayMs);
      if (state.sendMode === "timeout") {
        return { code: 1, timedOut: true, stdout: "", stderr: "" };
      }
      if (state.sendMode === "refused") {
        return ok({ status: "refused", code: "agent_unavailable" });
      }
      return ok({ status: "accepted", receipt: { requestId: `rcpt-${randomUUID()}` } });
    }
    throw new Error("Unexpected CLI command: " + args.join(" "));
  },
});

const baseUrl = server.url.origin;
let browser: Browser | null = null;
const shotResults: Array<{ file: string; width: number; height: number; redPct: number }> = [];

async function auditThemeStates(page: Page) {
  return page.evaluate(() => {
    const dialog = document.getElementById("agentDialog")!;
    const top = dialog.querySelector(".thread-top")!;
    const feed = document.getElementById("agentFeed")!;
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
    const contrast = (c1: [number, number, number, number], c2: [number, number, number, number]) => {
      const l1 = luminance(c1);
      const l2 = luminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const probes: Array<[string, string]> = [
      ["sync-badge", "#agentSyncBadge"],
      ["sending-copy", '#agentFeed .thread-line.out[data-state="sending"] .thread-copy'],
      ["sending-meta", '#agentFeed .thread-line.out[data-state="sending"] .thread-meta'],
      ["unknown-copy", '#agentFeed .thread-line.out[data-state="unknown"] .thread-copy'],
      ["unknown-meta", '#agentFeed .thread-line.out[data-state="unknown"] .thread-meta'],
      ["failed-copy", '#agentFeed .thread-line.out[data-state="failed"] .thread-copy'],
      ["failed-meta", '#agentFeed .thread-line.out[data-state="failed"] .thread-meta'],
      ["failed-resend", '#agentFeed .thread-line.out[data-state="failed"] .thread-fail-btn'],
    ];

    let minContrast = Infinity;
    let worst = "";
    let checked = 0;
    for (const [label, sel] of probes) {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el || el.hidden || el.offsetParent === null) continue;
      checked++;
      const fg = parseColor(getComputedStyle(el).color);
      const bg = effectiveBg(el);
      const ratio = Math.round(contrast(fg, bg) * 100) / 100;
      if (ratio < minContrast) {
        minContrast = ratio;
        worst = `${label} (${ratio}:1)`;
      }
    }
    const overflow = Math.max(
      document.documentElement.scrollWidth - window.innerWidth,
      dialog.scrollWidth - dialog.clientWidth,
      top.scrollWidth - top.clientWidth,
      feed.scrollWidth - feed.clientWidth,
    );
    const badgeRadius = getComputedStyle(document.getElementById("agentSyncBadge")!).borderRadius;
    const btnEl = document.querySelector('#agentFeed .thread-line.out[data-state="failed"] .thread-fail-btn') as HTMLElement | null;
    const btnRadius = btnEl ? getComputedStyle(btnEl).borderRadius : "";
    return { checked, minContrast, worst, overflow, badgeRadius, btnRadius };
  });
}

try {
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });

  // =========================================================================
  // PART 1: Mobile Light (393x852 @2x) — Optimistic Send, Rapid Consecutive
  //         Sends, Attachments, SWR 0ms Reopen, Cross-Bot Race Guard
  // =========================================================================
  const mobileCtx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const page = await mobileCtx.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.setDefaultTimeout(10_000);

  await page.goto(baseUrl + "/?theme=daily", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('body[data-ready] [data-testid="bot-led-Forge"]');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);

  // Open Forge (cold open) and send one baseline turn so thread has rich context
  await page.locator('[data-testid="bot-led-Forge"]').tap();
  await page.locator("#agentDraft:visible").waitFor();
  state.sendDelayMs = 40;
  await page.locator("#agentDraft").fill("ビルドの進捗と次の確認事項を教えてください。");
  await page.locator("#agentSend").tap();
  await page.waitForSelector('.thread-line.out[data-state="accepted"]');
  state.entries["forge-home"]!.push(
    { kind: "message", role: "user", text: "ビルドの進捗と次の確認事項を教えてください。" },
    { kind: "message", role: "assistant", text: "単体テストと E2E の準備が完了しました。次の一手を確認できます。" },
  );
  // Trigger fresh sync via close/reopen to land bot reply
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  await page.locator('[data-testid="bot-led-Forge"]').tap();
  await page.getByText("単体テストと E2E の準備が完了しました。次の一手を確認できます。", { exact: true }).waitFor();

  // --- Test 1A: Optimistic Send UI (cl01 Light @2x) ---
  state.sendDelayMs = 700;
  const optText = "ありがとうございます！そのまま最適化を適用してください。";
  await page.locator("#agentDraft").fill(optText);
  const optPaint = await page.evaluate(() => {
    const t0 = performance.now();
    (document.getElementById("agentSend") as HTMLButtonElement).click();
    const bubble = document.querySelector('#agentFeed .thread-line.out[data-state="sending"]');
    const cleared = (document.getElementById("agentDraft") as HTMLTextAreaElement).value === "";
    return {
      ms: Math.round((performance.now() - t0) * 10) / 10,
      hasSending: Boolean(bubble),
      cleared,
    };
  });
  assert.equal(optPaint.hasSending, true, "Optimistic sending bubble must appear synchronously");
  assert.equal(optPaint.cleared, true, "Composer must clear immediately on optimistic send");
  assert(optPaint.ms < 40, `Optimistic paint too slow: ${optPaint.ms}ms`);

  // Capture cl01-optimistic-sending-mobile-light.png while `sending` bubble is live!
  const shot1 = join(SHOTS, "cl01-optimistic-sending-mobile-light.png");
  const s1Dims = saveCleanPng(shot1, await page.screenshot());
  const s1Red = await measureSignalRedPct(page, shot1);
  assert.equal(s1Dims.width, 786);
  assert.equal(s1Dims.height, 1704);
  assert(s1Red <= 0.5, `cl01 Signal-Red too high: ${s1Red}%`);
  shotResults.push({ file: "cl01-optimistic-sending-mobile-light.png", ...s1Dims, redPct: s1Red });

  // Wait for server receipt -> seamless transition `sending -> accepted` with 0 duplicates!
  await page.waitForSelector('.thread-line.out[data-state="accepted"]');
  const optMatches = await page.locator("#agentFeed .thread-line.out", { hasText: optText }).count();
  assert.equal(optMatches, 1, "Confirmed optimistic send must leave exactly 1 bubble (0 duplicates)");

  // --- Test 1B: Rapid 2-message consecutive sends (non-blocking composer, strict order, 0 duplicates) ---
  state.sendDelayMs = 350;
  await page.locator("#agentDraft").fill("連投メッセージ 1通目");
  await page.locator("#agentSend").tap();
  await page.waitForFunction(() => (document.getElementById("agentDraft") as HTMLTextAreaElement).value === "");
  await page.locator("#agentDraft").fill("連投メッセージ 2通目");
  await page.locator("#agentSend").tap();
  const bothSending = await page.evaluate(() => {
    const texts = Array.from(document.querySelectorAll('#agentFeed .thread-line.out[data-state="sending"] .thread-copy')).map(
      (el) => el.textContent,
    );
    return texts;
  });
  assert.deepEqual(bothSending, ["連投メッセージ 1通目", "連投メッセージ 2通目"], "Both rapid sends must appear immediately in exact order");
  await page.waitForFunction(
    () => document.querySelectorAll('#agentFeed .thread-line.out[data-state="sending"]').length === 0,
    { timeout: 6000 },
  );
  const rapidCount1 = await page.locator("#agentFeed .thread-line.out", { hasText: "連投メッセージ 1通目" }).count();
  const rapidCount2 = await page.locator("#agentFeed .thread-line.out", { hasText: "連投メッセージ 2通目" }).count();
  assert.equal(rapidCount1, 1, "Rapid send #1 must have 0 duplicates");
  assert.equal(rapidCount2, 1, "Rapid send #2 must have 0 duplicates");

  // --- Test 1C: Optimistic Attachment Send (PNG image + TXT file) ---
  state.sendDelayMs = 450;
  await page.setInputFiles("#agentAttachInput", [
    { name: "latency-preview.png", mimeType: "image/png", buffer: makeSamplePng() },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Latency check note", "utf8") },
  ]);
  await page.waitForFunction(
    () =>
      document.querySelectorAll("#agentStaging .staged-item").length === 2 &&
      document.querySelectorAll('#agentStaging .staged-item[data-uploading="true"]').length === 0,
  );
  await page.locator("#agentDraft").fill("添付ファイルも楽観表示で確認します。");
  await page.locator("#agentSend").tap();
  const optAttCheck = await page.evaluate(() => {
    const sending = document.querySelector('#agentFeed .thread-line.out[data-state="sending"]');
    return {
      hasImage: Boolean(sending?.querySelector('[data-testid="chat-att-image"] img')),
      hasText: Boolean(sending?.querySelector('[data-testid="chat-att-text"]')),
      stagingCleared: document.querySelectorAll("#agentStaging .staged-item").length === 0,
    };
  });
  assert.equal(optAttCheck.hasImage, true, "Optimistic bubble must render image preview immediately");
  assert.equal(optAttCheck.hasText, true, "Optimistic bubble must render text chip immediately");
  assert.equal(optAttCheck.stagingCleared, true, "Staging strip must clear immediately on send");
  await page.waitForFunction(
    () => document.querySelectorAll('#agentFeed .thread-line.out[data-state="sending"]').length === 0,
    { timeout: 6000 },
  );
  assert.equal(
    await page.locator("#agentFeed .thread-line.out", { hasText: "添付ファイルも楽観表示で確認します。" }).count(),
    1,
    "Attachment optimistic send must settle with 0 duplicates",
  );

  // --- Test 1D: SWR 0ms Instant Reopen + Background Sync Badge (cl03 Light @2x) ---
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  app.invalidateChatCache();
  state.chatsDelayByBot[FORGE] = 750;
  state.entries["forge-home"]!.push(
    { kind: "message", role: "user", text: optText },
    { kind: "message", role: "assistant", text: "裏同期で届いた最新の更新メッセージです。" },
  );

  const swrOpen = await page.evaluate(() => {
    const btn = document.querySelector<HTMLElement>('[data-testid="bot-led-Forge"]')!;
    const t0 = performance.now();
    btn.click();
    const bubbles = document.querySelectorAll("#agentFeed .thread-line").length;
    const reval = document.getElementById("agentDialog")?.getAttribute("data-revalidating") === "true";
    const syncVisible = !document.getElementById("agentSyncBadge")!.hidden;
    const draftVisible = (document.getElementById("agentDraft") as HTMLTextAreaElement).offsetParent !== null;
    return {
      ms: Math.round((performance.now() - t0) * 10) / 10,
      bubbles,
      reval,
      syncVisible,
      draftVisible,
    };
  });
  assert(swrOpen.bubbles >= 4, `SWR reopen must immediately show cached bubbles, got ${swrOpen.bubbles}`);
  assert.equal(swrOpen.reval, true, "SWR reopen must set data-revalidating=true");
  assert.equal(swrOpen.syncVisible, true, "SWR reopen must show quiet sync badge");
  assert.equal(swrOpen.draftVisible, true, "SWR reopen must keep composer immediately usable");
  assert(swrOpen.ms < 40, `SWR reopen too slow: ${swrOpen.ms}ms`);

  // Capture cl03-swr-instant-reopen-light.png while cached thread + sync badge are live!
  const shot3 = join(SHOTS, "cl03-swr-instant-reopen-light.png");
  const s3Dims = saveCleanPng(shot3, await page.screenshot());
  const s3Red = await measureSignalRedPct(page, shot3);
  assert.equal(s3Dims.width, 786);
  assert.equal(s3Dims.height, 1704);
  assert(s3Red <= 0.5, `cl03 Signal-Red too high: ${s3Red}%`);
  shotResults.push({ file: "cl03-swr-instant-reopen-light.png", ...s3Dims, redPct: s3Red });

  // Wait for background revalidation to finish -> new reply appears & sync badge hides!
  await page.getByText("裏同期で届いた最新の更新メッセージです。", { exact: true }).waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.getElementById("agentSyncBadge")!.hidden === true);

  // --- Test 1E: Cross-Bot Race Guard (Slow Bot A vs Fast Bot B -> zero bleed!) ---
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  app.invalidateChatCache();
  state.chatsDelayByBot[FORGE] = 700;
  state.chatsDelayByBot[RELAY] = 20;
  // Open Forge (triggers slow 700ms network fetch) -> immediately close -> open Relay!
  await page.locator('[data-testid="bot-led-Forge"]').tap();
  await page.waitForSelector("#agentDialog[open]");
  await page.locator("#agentClose").tap();
  await page.waitForSelector("#agentDialog", { state: "hidden" });
  await page.locator('[data-testid="bot-led-Relay"]').tap();
  await page.locator("#agentDraft:visible").waitFor();
  assert.equal(await page.locator("#agentName").textContent(), RELAY);
  // Wait longer than Forge's slow 700ms fetch to ensure Forge's late response NEVER bleeds into Relay!
  await page.waitForTimeout(900);
  assert.equal(await page.locator("#agentName").textContent(), RELAY);
  const relayFeedText = await page.locator("#agentFeed").innerText();
  assert(!relayFeedText.includes(optText), "Forge message must NEVER bleed into Relay thread!");
  assert(!relayFeedText.includes("裏同期で届いた"), "Forge reply must NEVER bleed into Relay thread!");

  // --- Test 1F: Clear failure (502 chat_rejected) -> draft recovery + Resend ---
  state.chatsDelayByBot[FORGE] = 20;
  state.sendDelayMs = 30;
  state.sendMode = "refused";
  const failText = "明確エラー時の下書き復元確認メッセージ";
  await page.locator("#agentDraft").fill(failText);
  await page.locator("#agentSend").tap();
  await page.waitForSelector('.thread-line.out[data-state="failed"]');
  assert.equal(await page.locator("#agentDraft").inputValue(), failText, "Clear failure must automatically restore draft when composer is empty");
  assert.equal(await page.locator('[data-testid="thread-resend-btn"]').count(), 1, "Failed bubble must provide Resend button");

  // Recover by clicking Resend once backend is healthy
  state.sendMode = "ok";
  await page.locator('[data-testid="thread-resend-btn"]').tap();
  await page.waitForSelector('.thread-line.out[data-state="accepted"]');
  assert.equal(await page.locator('.thread-line.out[data-state="failed"]').count(), 0, "Failed bubble must clear after successful Resend");
  assert.equal(await page.locator("#agentDraft").inputValue(), "", "Auto-restored draft must clear after Resend");
  assert.equal(await page.locator("#agentFeed .thread-line.out", { hasText: failText }).count(), 1, "Resent message must have 0 duplicates");

  // --- Test 1G: 504 send_unknown False-Failure Prevention + Auto-Recovery ---
  state.sendMode = "timeout";
  const ambText = "送達不明時は絶対に失敗表示にしない確認";
  await page.locator("#agentDraft").fill(ambText);
  await page.locator("#agentSend").tap();
  await page.waitForSelector('.thread-line.out[data-state="unknown"]');
  assert.equal(await page.locator('.thread-line.out[data-state="failed"]').count(), 0, "504 send_unknown must NEVER render as failed!");
  assert.equal(await page.locator('[data-testid="thread-resend-btn"]').count(), 0, "504 send_unknown must NEVER show a Resend button!");
  assert.equal(await page.locator("#agentDraft").inputValue(), "", "504 send_unknown must NOT restore draft (prevents duplicate send)");
  const metaText = await page.locator('.thread-line.out[data-state="unknown"] .thread-meta').textContent();
  assert(metaText?.includes("送達確認中"), `Unexpected unknown meta text: ${metaText}`);
  assert.equal(await page.locator('[data-testid="agent-retry-btn"]').count(), 1, "Status bar must show reload/sync button");

  // Simulate delivery actually landed + bot replied -> sync recovers cleanly to received with 0 duplicates!
  state.sendMode = "ok";
  state.entries["relay-home"]!.push(
    { kind: "message", role: "user", text: ambText },
    { kind: "message", role: "assistant", text: "問題なく届いていました。処理完了です。" },
  );
  await page.locator('[data-testid="agent-retry-btn"]').tap();
  await page.getByText("問題なく届いていました。処理完了です。", { exact: true }).waitFor();
  assert.equal(await page.locator("#agentFeed .thread-line.out", { hasText: ambText }).count(), 1, "Recovered uncertain message must have 0 duplicates");
  assert.equal(await page.locator('.thread-line.out[data-state="received"]', { hasText: ambText }).count(), 1);
  assert.deepEqual(pageErrors, []);
  await mobileCtx.close();

  // =========================================================================
  // PART 2: Mobile Dark (393x852 @2x) — Capture cl02-optimistic-sending-mobile-dark.png
  // =========================================================================
  const darkCtx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const darkPage = await darkCtx.newPage();
  await darkPage.goto(baseUrl + "/?theme=night", { waitUntil: "domcontentloaded" });
  await darkPage.waitForSelector('body[data-ready] [data-testid="bot-led-Forge"]');
  await darkPage.evaluate(() => document.fonts.ready);
  await darkPage.waitForTimeout(250);
  state.sendMode = "ok";
  state.sendDelayMs = 700;
  await darkPage.locator('[data-testid="bot-led-Forge"]').tap();
  await darkPage.locator("#agentDraft:visible").waitFor();
  await darkPage.locator("#agentDraft").fill("ダークテーマでの楽観送信表示を確認します。");
  await darkPage.evaluate(() => (document.getElementById("agentSend") as HTMLButtonElement).click());
  await darkPage.waitForSelector('.thread-line.out[data-state="sending"]');

  const shot2 = join(SHOTS, "cl02-optimistic-sending-mobile-dark.png");
  const s2Dims = saveCleanPng(shot2, await darkPage.screenshot());
  const s2Red = await measureSignalRedPct(darkPage, shot2);
  assert.equal(s2Dims.width, 786);
  assert.equal(s2Dims.height, 1704);
  assert(s2Red <= 0.5, `cl02 Signal-Red too high: ${s2Red}%`);
  shotResults.push({ file: "cl02-optimistic-sending-mobile-dark.png", ...s2Dims, redPct: s2Red });
  await darkCtx.close();

  // =========================================================================
  // PART 3: Desktop Light (1440x900 @2x) — Capture cl04-send-uncertain-and-desktop-light.png
  //         showing confirmed accepted bubble + calm uncertain (504) bubble distinction
  // =========================================================================
  const deskCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const deskPage = await deskCtx.newPage();
  await deskPage.goto(baseUrl + "/?theme=daily", { waitUntil: "domcontentloaded" });
  await deskPage.waitForSelector('body[data-ready] [data-testid="bot-led-Relay"]');
  await deskPage.evaluate(() => document.fonts.ready);
  await deskPage.waitForTimeout(250);
  state.sendDelayMs = 30;
  state.sendMode = "ok";
  await deskPage.locator('[data-testid="bot-led-Relay"]').click();
  await deskPage.locator("#agentDraft:visible").waitFor();
  await deskPage.locator("#agentDraft").fill("デスクトップ画面から確定送信を確認します。");
  await deskPage.locator("#agentSend").click();
  await deskPage
    .locator('.thread-line.out[data-state="accepted"]', { hasText: "デスクトップ画面から確定送信を確認します。" })
    .waitFor();

  // Now send a message that receives 504 send_unknown to show clear visual distinction next to accepted!
  state.sendMode = "timeout";
  await deskPage.locator("#agentDraft").fill("タイムアウト応答時は確認中として安全に保留します。");
  await deskPage.locator("#agentSend").click();
  await deskPage
    .locator('.thread-line.out[data-state="unknown"]', { hasText: "タイムアウト応答時は確認中として安全に保留します。" })
    .waitFor();

  const deskLayout = await deskPage.evaluate(() => {
    const dialog = document.getElementById("agentDialog")!;
    const statusText = document.querySelector("#agentStatus .thread-status-text")!.getBoundingClientRect();
    const retryBtn = document.querySelector("#agentStatus .thread-retry")!.getBoundingClientRect();
    return {
      overflow: Math.max(document.documentElement.scrollWidth - window.innerWidth, dialog.scrollWidth - dialog.clientWidth),
      stackedCleanly: retryBtn.top >= statusText.bottom - 1,
    };
  });
  assert.equal(deskLayout.overflow, 0, `Desktop 1440px horizontal overflow: ${deskLayout.overflow}`);
  assert.equal(deskLayout.stackedCleanly, true, "Lane B P2-1: Reload button must stack cleanly below guidance text without orphan wrap");

  const shot4 = join(SHOTS, "cl04-send-uncertain-and-desktop-light.png");
  const s4Dims = saveCleanPng(shot4, await deskPage.screenshot());
  const s4Red = await measureSignalRedPct(deskPage, shot4);
  assert.equal(s4Dims.width, 2880);
  assert.equal(s4Dims.height, 1800);
  assert(s4Red <= 0.5, `cl04 Signal-Red too high: ${s4Red}%`);
  shotResults.push({ file: "cl04-send-uncertain-and-desktop-light.png", ...s4Dims, redPct: s4Red });
  await deskCtx.close();

  // =========================================================================
  // PART 4: All 15 Themes (16 Variants Light/Dark) Contrast (WCAG AA >= 4.5:1),
  //         0px Horizontal Overflow (360 / 393 / 1440), and Retro 0px Corners
  // =========================================================================
  const variants: Array<{ id: string; url: string; retro: boolean }> = [
    { id: "standard-light", url: "/?theme=standard&mode=light", retro: false },
    { id: "standard-dark", url: "/?theme=standard&mode=dark", retro: false },
    ...surfaces.map((s) => ({
      id: s.id,
      url: `/?theme=${s.id}`,
      retro: s.id === "eight" || s.id === "terminal",
    })),
  ];

  const auditCtx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const auditPage = await auditCtx.newPage();
  state.sendDelayMs = 20;
  state.sendMode = "ok";

  for (const v of variants) {
    await auditPage.setViewportSize({ width: 393, height: 852 });
    await auditPage.goto(baseUrl + v.url, { waitUntil: "domcontentloaded" });
    await auditPage.waitForSelector('body[data-ready] [data-testid="bot-led-Forge"]');
    if (v.id === "standard-light") {
      await auditPage.evaluate(() => {
        document.documentElement.dataset.design = "standard";
        document.documentElement.dataset.mode = "light";
      });
    } else if (v.id === "standard-dark") {
      await auditPage.evaluate(() => {
        document.documentElement.dataset.design = "standard";
        document.documentElement.dataset.mode = "dark";
      });
    }
    await auditPage.locator('[data-testid="bot-led-Forge"]').click();
    await auditPage.locator("#agentDraft:visible").waitFor();

    // Inject representative `sending` / `unknown` / `failed` + sync badge DOM nodes in-modal for simultaneous 16-variant audit
    await auditPage.evaluate(() => {
      const dialog = document.getElementById("agentDialog")!;
      dialog.dataset.revalidating = "true";
      const badge = document.getElementById("agentSyncBadge")!;
      badge.hidden = false;
      document.getElementById("agentSyncLabel")!.textContent = "同期中";
      const feed = document.getElementById("agentFeed")!;
      const makeRow = (st: "sending" | "unknown" | "failed", label: string) => {
        const row = document.createElement("div");
        row.className = "thread-line out";
        row.dataset.role = "owner";
        row.dataset.state = st;
        const copy = document.createElement("div");
        copy.className = "thread-copy";
        copy.textContent = `監査メッセージ (${st})`;
        const meta = document.createElement("div");
        meta.className = "thread-meta";
        const iconEl = document.createElement("span");
        iconEl.className = st === "sending" ? "thread-spin" : st === "unknown" ? "thread-uncertain-dot" : "thread-fail-dot";
        meta.append(iconEl, document.createTextNode(`10:00 · ${label}`));
        row.append(copy, meta);
        if (st === "failed") {
          const actions = document.createElement("div");
          actions.className = "thread-fail-actions";
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "thread-fail-btn";
          btn.textContent = "再送";
          actions.append(btn);
          row.append(actions);
        }
        return row;
      };
      feed.replaceChildren(
        makeRow("sending", "送信中"),
        makeRow("unknown", "送達確認中"),
        makeRow("failed", "送信できませんでした"),
      );
    });

    const audit393 = await auditThemeStates(auditPage);
    assert(audit393.checked >= 8, `${v.id}: expected >=8 contrast probes, got ${audit393.checked}`);
    assert(audit393.minContrast >= 4.5, `${v.id} (393px): WCAG AA failed — worst=${audit393.worst}`);
    assert.equal(audit393.overflow, 0, `${v.id} (393px): horizontal overflow ${audit393.overflow}px`);
    if (v.retro) {
      assert.equal(audit393.badgeRadius, "0px", `${v.id}: sync badge must keep 0px sharp corners`);
      assert.equal(audit393.btnRadius, "0px", `${v.id}: failed button must keep 0px sharp corners`);
    }

    await auditPage.setViewportSize({ width: 360, height: 740 });
    const audit360 = await auditThemeStates(auditPage);
    assert.equal(audit360.overflow, 0, `${v.id} (360px): horizontal overflow ${audit360.overflow}px`);

    await auditPage.setViewportSize({ width: 1440, height: 900 });
    const audit1440 = await auditThemeStates(auditPage);
    assert.equal(audit1440.overflow, 0, `${v.id} (1440px): horizontal overflow ${audit1440.overflow}px`);
  }
  await auditCtx.close();

  // =========================================================================
  // PART 5: Round 2 Regression E2E (P1-1 mid-send poll + 502, P1-2 live image
  //         resend & restore+dismiss ObjectURL safety, P2-2 guards)
  // =========================================================================
  const regCtx = await browser.newContext({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const regPage = await regCtx.newPage();
  const regErrors: string[] = [];
  regPage.on("pageerror", (e) => regErrors.push(e.message));
  regPage.setDefaultTimeout(10_000);

  await regPage.goto(baseUrl + "/?theme=daily", { waitUntil: "domcontentloaded" });
  await regPage.waitForSelector('body[data-ready] [data-testid="bot-led-Relay"]');
  await regPage.locator('[data-testid="bot-led-Relay"]').tap();
  await regPage.locator("#agentDraft:visible").waitFor();

  // --- P1-1: Mid-send background poll returns server `sending` row, then POST fails 502 ---
  let sawMidSendPoll = false;
  regPage.on("response", async (res) => {
    if (res.url().endsWith("/api/agent/thread") && res.status() === 200) {
      const json = (await res.json().catch(() => null)) as { messages?: Array<{ text: string; status: string }> } | null;
      if (json?.messages?.some((m) => m.text === "裏ポーリング競合の回帰確認" && m.status === "sending")) {
        sawMidSendPoll = true;
      }
    }
  });
  state.sendDelayMs = 600;
  state.sendMode = "refused";
  await regPage.locator("#agentDraft").fill("裏ポーリング競合の回帰確認");
  await regPage.locator("#agentSend").tap();
  await regPage.waitForSelector('.thread-line.out[data-state="sending"]');
  // Wait briefly so server has persisted tentative `sending` row, then trigger real visibilitychange background poll!
  await sleep(180);
  await regPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await regPage.waitForSelector('.thread-line.out[data-state="failed"]', { timeout: 6000 });
  assert.equal(sawMidSendPoll, true, "P1-1 setup: mid-send poll must have observed server sending row");
  assert.equal(
    await regPage.locator('.thread-line.out[data-state="failed"]', { hasText: "裏ポーリング競合の回帰確認" }).count(),
    1,
    "P1-1: mid-send poll must not break transition to failed state",
  );
  assert.equal(await regPage.locator('[data-testid="thread-resend-btn"]').count(), 1, "P1-1: Resend button must appear");
  // Trigger another background poll after failure -> failed bubble must NOT disappear!
  await regPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await sleep(250);
  assert.equal(
    await regPage.locator('.thread-line.out[data-state="failed"]', { hasText: "裏ポーリング競合の回帰確認" }).count(),
    1,
    "P1-1: failed bubble must survive subsequent polls",
  );
  await regPage.locator('[data-testid="thread-dismiss-btn"]').tap();
  await regPage.locator("#agentDraft").fill("");

  // --- P1-2A: Failed live image -> Restore Draft -> Dismiss failed bubble -> staged img stays valid (naturalWidth > 0) ---
  state.sendDelayMs = 80;
  state.sendMode = "refused";
  await regPage.setInputFiles("#agentAttachInput", [
    { name: "restore-img.png", mimeType: "image/png", buffer: makeSamplePng() },
  ]);
  await regPage.waitForFunction(
    () =>
      document.querySelectorAll("#agentStaging .staged-item").length === 1 &&
      document.querySelectorAll('#agentStaging .staged-item[data-uploading="true"]').length === 0,
  );
  await regPage.locator("#agentDraft").fill("画像復元テスト");
  await regPage.locator("#agentSend").tap();
  await regPage.waitForSelector('.thread-line.out[data-state="failed"]');
  // Clear auto-restored staging and type another note so Restore button is exercised
  await regPage.locator("#agentStaging .staged-remove").tap();
  await regPage.locator("#agentDraft").fill("別テキスト");
  await regPage.locator('[data-testid="thread-restore-btn"]').tap();
  await regPage.locator('[data-testid="thread-dismiss-btn"]').tap();
  await regPage.waitForFunction(() => {
    const img = document.querySelector<HTMLImageElement>("#agentStaging .staged-thumb");
    return Boolean(img && img.complete && img.naturalWidth > 0);
  });
  const restoredImgInfo = await regPage.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>("#agentStaging .staged-thumb")!;
    return { src: img.src, naturalWidth: img.naturalWidth };
  });
  assert(!restoredImgInfo.src.startsWith("blob:"), `P1-2A: restored thumbnail must not use blob URL (${restoredImgInfo.src})`);
  assert(restoredImgInfo.src.includes("/api/agent/attachment/"), `P1-2A: expected server attachment URL (${restoredImgInfo.src})`);
  assert(restoredImgInfo.naturalWidth > 0, "P1-2A: restored thumbnail must load cleanly");

  // --- P1-2B: Failed live image -> Resend -> sending & accepted bubble img uses valid server URL (naturalWidth > 0) ---
  await regPage.locator("#agentSend").tap(); // still refused -> creates a fresh failed image bubble
  await regPage.waitForSelector('.thread-line.out[data-state="failed"]');
  state.sendMode = "ok";
  state.sendDelayMs = 450;
  await regPage.locator('[data-testid="thread-resend-btn"]').tap();
  await regPage.waitForSelector('.thread-line.out[data-state="sending"] [data-testid="chat-att-image"] img');
  await regPage.waitForFunction(() => {
    const img = document.querySelector<HTMLImageElement>('.thread-line.out[data-state="sending"] [data-testid="chat-att-image"] img');
    return Boolean(img && img.complete && img.naturalWidth > 0);
  });
  const resendSendingImg = await regPage.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>('.thread-line.out[data-state="sending"] [data-testid="chat-att-image"] img')!;
    return { src: img.src, naturalWidth: img.naturalWidth };
  });
  assert(!resendSendingImg.src.startsWith("blob:"), `P1-2B: resent image must not reuse revoked blob URL (${resendSendingImg.src})`);
  assert(resendSendingImg.src.includes("/api/agent/attachment/"), `P1-2B: expected server URL (${resendSendingImg.src})`);
  assert(resendSendingImg.naturalWidth > 0, "P1-2B: resent image must render with naturalWidth > 0");
  await regPage.waitForFunction(
    () => document.querySelectorAll('.thread-line.out[data-state="sending"]').length === 0,
    { timeout: 6000 },
  );

  // --- P2-2A: Subsequent successful M2 must NOT clear earlier 504 M1's sameLost guard ---
  state.sendDelayMs = 30;
  state.sendMode = "timeout";
  const ambM1 = "先行504メッセージM1";
  await regPage.locator("#agentDraft").fill(ambM1);
  await regPage.locator("#agentSend").tap();
  await regPage.locator('.thread-line.out[data-state="unknown"]', { hasText: ambM1 }).waitFor();

  state.sendMode = "ok";
  await regPage.locator("#agentDraft").fill("後続の正常メッセージM2");
  await regPage.locator("#agentSend").tap();
  await regPage.locator('.thread-line.out[data-state="accepted"]', { hasText: "後続の正常メッセージM2" }).waitFor();

  // Re-typing M1 must still disable Send because M1 is still unconfirmed!
  await regPage.locator("#agentDraft").fill(ambM1);
  assert.equal(
    await regPage.locator("#agentSend").isDisabled(),
    true,
    "P2-2A: subsequent M2 success must not clear earlier 504 M1 sameLost resend guard",
  );
  await regPage.locator("#agentDraft").fill("");

  // --- P2-2B: Clear failure must NOT mix old failed text into a newly staged attachment-only draft ---
  state.sendDelayMs = 450;
  state.sendMode = "refused";
  await regPage.locator("#agentDraft").fill("古い失敗メッセージテキスト");
  await regPage.locator("#agentSend").tap();
  await regPage.waitForSelector('.thread-line.out[data-state="sending"]');
  // Immediately stage a new attachment while the first send is in flight (text stays empty)
  await regPage.setInputFiles("#agentAttachInput", [
    { name: "new-draft-only.png", mimeType: "image/png", buffer: makeSamplePng() },
  ]);
  await regPage.waitForSelector('.thread-line.out[data-state="failed"]', { timeout: 6000 });
  assert.equal(
    await regPage.locator("#agentDraft").inputValue(),
    "",
    "P2-2B: failed send must not inject old text when user already staged a new attachment",
  );
  assert.deepEqual(regErrors, []);
  await regCtx.close();

  console.log("Passed chat-latency E2E: SWR 0ms reopen, cross-bot race guard, optimistic send/attachments/rapid/504/502, Round 2 P1-1/P1-2/P2-2 regressions, 16 theme variants (WCAG AA >= 4.5:1, 0px overflow).");
  console.log("Screenshots:", JSON.stringify(shotResults, null, 2));
} finally {
  if (browser) await browser.close();
  app.inbox?.dispose();
  server.stop(true);
}
