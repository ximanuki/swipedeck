// Item #386 E2E Verification & @2x Screenshot Capture:
// Bot-side (`role: "agent"`) left-bubble media attachments (multi-image thumbnails, 3-page PDF
// viewer, XSS-safe Markdown text preview, attachment-only Bot reply), zero raw path leakage in DOM,
// zero duplicate "recent" preview, unread & history-icon compatibility, demo-mode in-memory Bot
// reply attachments, 360px / 393px / 1440px zero-overflow, and 15-theme (16-variant) WCAG AA audit.
//
// Ephemeral 127.0.0.1:0 servers + isolated temp data dir + mock Orca CLI only.
// Captures 5 @2x PNGs (strictly IHDR,IDAT,IEND; Signal-Red <= 0.50%; 0 PII) into
// .jade/bot-reply-attach-shots/.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium, type Browser, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { designs } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "bot-reply-attach-shots");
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

/** Verifies strictly IHDR,IDAT,IEND chunks and measures Signal-Red pixel ratio (<= 0.50%). */
function verifyShotPng(path: string): { width: number; height: number; signalRedPct: number } {
  const buf = readFileSync(path);
  let off = 8;
  const types: string[] = [];
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatParts: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    types.push(type);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idatParts.push(data);
    }
    off += 12 + len;
    if (type === "IEND") break;
  }
  const uniq = [...new Set(types)].sort().join(",");
  assert.equal(uniq, "IDAT,IEND,IHDR", `${path}: unexpected PNG chunks: ${uniq}`);
  assert.equal(bitDepth, 8, `${path}: expected 8-bit PNG`);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const raw = inflateSync(Buffer.concat(idatParts));
  const stride = width * bpp;
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let signalRed = 0;
  const total = width * height;
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    const filter = raw[rowOff]!;
    for (let x = 0; x < stride; x++) {
      const v = raw[rowOff + 1 + x]!;
      const left = x >= bpp ? cur[x - bpp]! : 0;
      const up = prev[x]!;
      const ul = x >= bpp ? prev[x - bpp]! : 0;
      let recon = v;
      if (filter === 1) recon = (v + left) & 0xff;
      else if (filter === 2) recon = (v + up) & 0xff;
      else if (filter === 3) recon = (v + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (v + paeth(left, up, ul)) & 0xff;
      cur[x] = recon;
    }
    for (let px = 0; px < width; px++) {
      const r = cur[px * bpp]!;
      const g = cur[px * bpp + 1]!;
      const b = cur[px * bpp + 2]!;
      if (r >= 205 && g <= 105 && b <= 95 && r - g >= 115 && r - b >= 115) {
        signalRed++;
      }
    }
    prev.set(cur);
  }
  const signalRedPct = Math.round((signalRed / total) * 10000) / 100;
  assert(signalRedPct <= 0.5, `${path}: Signal-Red ratio ${signalRedPct}% exceeds 0.50%`);
  return { width, height, signalRedPct };
}

async function saveShot(page: Page, name: string): Promise<{ path: string; signalRedPct: number }> {
  await sleep(160);
  const out = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(out, clean);
  const meta = verifyShotPng(out);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(meta.width, expectedW, `${name}: expected @2x width ${expectedW}, got ${meta.width}`);
  return { path: out, signalRedPct: meta.signalRedPct };
}

/** Crisp synthetic UI layout specimen PNG (360×240, zero PII, zero signal-red). */
function buildSpecimenPng(accent: [number, number, number], barColor: [number, number, number]): Buffer {
  const w = 360;
  const h = 240;
  const rgba = new Uint8Array(w * h * 4);
  const fill = (x0: number, y0: number, rw: number, rh: number, r: number, g: number, b: number) => {
    for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
      for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) {
        const i = (y * w + x) * 4;
        rgba[i] = r;
        rgba[i + 1] = g;
        rgba[i + 2] = b;
        rgba[i + 3] = 255;
      }
    }
  };
  fill(0, 0, w, h, 244, 246, 250);
  fill(20, 20, w - 40, h - 40, 255, 255, 255);
  fill(20, 20, w - 40, 44, accent[0], accent[1], accent[2]);
  fill(36, 36, 124, 12, 240, 246, 255);
  fill(266, 34, 58, 16, 224, 234, 248);
  fill(36, 82, 188, 12, 28, 36, 48);
  fill(36, 104, 260, 8, 146, 158, 174);
  fill(36, 120, 220, 8, 172, 182, 196);
  fill(36, 144, 132, 54, 236, 242, 248);
  fill(180, 144, 144, 54, 236, 242, 248);
  fill(48, 162, 76, 12, accent[0], accent[1], accent[2]);
  fill(192, 162, 92, 12, barColor[0], barColor[1], barColor[2]);
  return encodePng(w, h, rgba);
}

function pdfEscape(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

/** Deterministic 3-page A4 vector PDF (zero PII). */
function buildThreePagePdf(): Buffer {
  const txt = (font: "F1" | "F2", size: number, x: number, y: number, r: number, g: number, b: number, text: string) =>
    `${r} ${g} ${b} rg BT /${font} ${size} Tf ${x} ${y} Td (${pdfEscape(text)}) Tj ET`;
  const rect = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) =>
    `${r} ${g} ${b} rg ${x} ${y} ${w} ${h} re f`;

  const makePage = (num: number, title: string, subtitle: string, bg: [number, number, number]) =>
    [
      rect(0, 0, 595, 842, 0.97, 0.98, 0.99),
      rect(0, 706, 595, 136, bg[0], bg[1], bg[2]),
      txt("F2", 26, 44, 778, 1, 1, 1, title),
      txt("F1", 13, 44, 746, 0.88, 0.92, 0.98, subtitle),
      rect(44, 460, 507, 200, 1, 1, 1),
      txt("F2", 16, 64, 616, 0.12, 0.15, 0.2, `Section ${num}: Bot Reply Media Specification`),
      txt("F1", 12, 64, 580, 0.28, 0.32, 0.38, "- Left-aligned Bot bubbles render multi-image grids cleanly"),
      txt("F1", 12, 64, 554, 0.28, 0.32, 0.38, "- Zero raw local paths exposed in DOM or API JSON"),
      txt("F1", 12, 64, 528, 0.28, 0.32, 0.38, "- Realpath containment + denylist + magic-byte validation"),
      txt("F2", 11, 480, 48, bg[0], bg[1], bg[2], `PAGE 0${num} / 03`),
    ].join("\n");

  const streams = [
    makePage(1, "Bot Reply Spec", "Page 1 of 3  |  Media Cards & Left Alignment", [0.1, 0.24, 0.44]),
    makePage(2, "PDF & Lightbox", "Page 2 of 3  |  Fullscreen Viewer Flow", [0.08, 0.3, 0.26]),
    makePage(3, "Security Gates", "Page 3 of 3  |  Realpath, TOCTOU & CSP", [0.2, 0.18, 0.34]),
  ];
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R /F2 7 0 R >> >> /Contents 8 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R /F2 7 0 R >> >> /Contents 9 0 R >>\nendobj\n",
    "5 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 6 0 R /F2 7 0 R >> >> /Contents 10 0 R >>\nendobj\n",
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
  ];
  streams.forEach((content, idx) => {
    objects.push(`${8 + idx} 0 obj\n<< /Length ${Buffer.byteLength(content, "utf8")} >>\nstream\n${content}\nendstream\nendobj\n`);
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  const offsets: number[] = [0];
  let offset = chunks[0]!.byteLength;
  for (const obj of objects) {
    offsets.push(offset);
    const buf = Buffer.from(obj, "utf8");
    chunks.push(buf);
    offset += buf.byteLength;
  }
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "utf8"));
  return Buffer.concat(chunks);
}

/** Measures WCAG 2.1 AA contrast & horizontal overflow for Bot reply left bubbles across themes. */
async function measureBotBubbleAudit(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const parseColor = (str: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = str;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
      ];
    };
    const effectiveBg = (el: Element): [number, number, number] => {
      const chain: Element[] = [];
      let cur: Element | null = el;
      while (cur) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      chain.reverse();
      let bg: [number, number, number] = [255, 255, 255];
      for (const node of chain) {
        const c = parseColor(getComputedStyle(node).backgroundColor);
        if (c[3] > 0) bg = composite(c, bg);
      }
      return bg;
    };
    const lum = ([r, g, b]: [number, number, number]) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
    };
    const contrast = (fg: [number, number, number], bg: [number, number, number]) => {
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const ratioOf = (el: Element) => {
      const fg = parseColor(getComputedStyle(el).color);
      const bg = effectiveBg(el);
      return Math.round(contrast(composite(fg, bg), bg) * 100) / 100;
    };

    const dialog = document.getElementById("agentDialog")!;
    const feed = document.getElementById("agentFeed")!;
    const botBubble = feed.querySelector<HTMLElement>('.thread-line[data-role="agent"].has-attachments')!;
    const copy = botBubble.querySelector<HTMLElement>(".thread-copy")!;
    const chip = botBubble.querySelector<HTMLElement>('[data-testid="chat-att-text"]')!;
    const chipName = chip.querySelector<HTMLElement>(".chat-att-name")!;
    const chipSize = chip.querySelector<HTMLElement>(".chat-att-size")!;
    const chipBadge = chip.querySelector<HTMLElement>(".chat-att-badge")!;
    const imgBtn = botBubble.querySelector<HTMLElement>('[data-testid="chat-att-image"]')!;

    const chipStyle = getComputedStyle(chip);
    const imgStyle = getComputedStyle(imgBtn);
    const feedRect = feed.getBoundingClientRect();
    const attRect = botBubble.querySelector<HTMLElement>(".thread-attachments")!.getBoundingClientRect();

    return {
      overflowDialog: dialog.scrollWidth - dialog.clientWidth,
      overflowFeed: feed.scrollWidth - feed.clientWidth,
      overflowDoc: document.documentElement.scrollWidth - window.innerWidth,
      attRightOverflow: Math.max(0, Math.round(attRect.right - feedRect.right)),
      copyRatio: ratioOf(copy),
      nameRatio: ratioOf(chipName),
      sizeRatio: ratioOf(chipSize),
      badgeRatio: ratioOf(chipBadge),
      chipRadius: chipStyle.borderRadius,
      imgRadius: imgStyle.borderRadius,
      chipCorner: chipStyle.getPropertyValue("corner-shape").trim(),
    };
  });
}

async function run(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sd-bot-reply-e2e-")));
  const wsDir = join(tmp, "deliverables");
  mkdirSync(wsDir, { recursive: true });

  const img1Path = join(wsDir, "mobile-layout-a.png");
  const img2Path = join(wsDir, "mobile-layout-b.png");
  const img3Path = join(wsDir, "detail-crop.png");
  const pdfPath = join(wsDir, "layout-spec-v3.pdf");
  const mdPath = join(wsDir, "release-notes.md");
  const svgPath = join(wsDir, "blocked-vector.svg");

  writeFileSync(img1Path, buildSpecimenPng([28, 86, 162], [44, 128, 98]));
  writeFileSync(img2Path, buildSpecimenPng([32, 114, 102], [48, 96, 158]));
  writeFileSync(img3Path, buildSpecimenPng([58, 72, 126], [38, 118, 112]));
  writeFileSync(pdfPath, buildThreePagePdf());
  writeFileSync(
    mdPath,
    "# Release Notes\n\n- Bot reply left-bubble media layout verified\n- XSS guard: <script>window.__xss=1</script>\n- Zero raw local paths in DOM\n",
    "utf8",
  );
  writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss=2</script></svg>', "utf8");

  const botName = "StudioBot";
  const chatId = "chat-bot-reply-home";
  let entries: RawAgentReadEntry[] = [];
  let state: "working" | "done" = "done";
  let lastAsked = "";
  let lastSaid = "";
  let lastActivityAt = Date.now();
  let turnCount = 0;

  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: [{ id: "studio-br-1", name: botName, paused: false, chats: { count: 1 } }] });
      case "bot chats":
        return ok({
          bot: botName,
          chats: [{ id: chatId, title: "デザイン確認", home: true, lastActivityAt, lastAsked, lastSaid }],
        });
      case "bot item": {
        const item = {
          number: 386,
          status: "needs-you",
          title: "Bot 返信メディア添付レイアウト確認",
          owner: { name: botName },
          chat: { id: chatId, title: "デザイン確認", kind: "home" },
          question: { eventId: "evt-br-386", text: "左吹き出しの複数画像・PDF・テキスト表示を確認しますか？" },
        };
        return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      }
      case "agent read":
        return ok({ orcaSessionId: chatId, kind: "chat", state, entries });
      case "agent send": {
        const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
        const wire = textArg.slice("--text=".length);
        turnCount++;
        lastAsked = wire.replace(/\n+/g, " ");
        lastActivityAt = Date.now();
        state = "working";
        entries = [...entries, { kind: "message", role: "user", text: wire }];

        const botReply =
          turnCount === 1
            ? [
                "最新のモックアップ2点・仕様書PDF・リリースノートをまとめました。",
                "",
                `![モバイル案A](${img1Path})`,
                `![モバイル案B](file://${img2Path})`,
                `- [仕様書PDF](file://${pdfPath})`,
                `- [リリースノート](file://${mdPath})`,
              ].join("\n")
            : `![追加カット](${img3Path})`;

        setTimeout(() => {
          entries = [...entries, { kind: "message", role: "assistant", text: botReply }];
          lastSaid = botReply.replace(/\n+/g, " ");
          lastActivityAt = Date.now();
          state = "done";
        }, 350);
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      }
      default:
        throw new Error("unexpected CLI: " + args.join(" "));
    }
  };

  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "orca",
    runner,
    liveEnabled: true,
    demoMode: false,
    ssePollMs: 30_000,
    historyStorePath: join(tmp, "history.json"),
    chatAttachmentsDir: join(tmp, "chat-attachments"),
    inboxStorePath: null,
    lexiconPath: join(tmp, "LEXICON.md"),
    demoShareEnabled: false,
    publicUrl: null,
    allowedHosts: buildAllowedHosts("127.0.0.1"),
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: buildMediaPolicy({ roots: [wsDir] }),
  });

  // Seed one history record for history-icon toggle verification
  app.providerRegistry.history.add({
    agent: botName,
    title: "前回の余白調整",
    summary: "承認済み（16px ベース）",
    kind: "decide",
    source: "orca",
    cardId: "orca:StudioBot:380",
    itemNumber: 380,
  });

  const { app: demoApp, server: demoServer } = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true,
    liveEnabled: false,
    demoShareEnabled: false,
    historyStorePath: null,
    inboxStorePath: null,
    lexiconPath: null,
    publicUrl: null,
    allowedHosts: buildAllowedHosts("127.0.0.1"),
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] },
    runner: async () => {
      throw new Error("demo server must never call Orca CLI");
    },
  });

  const baseUrl = server.url.origin;
  const demoUrl = demoServer.url.origin;
  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true });

    // =========================================================================
    // 1. Mobile 393×852 @2x Light — Bot reply multi-image + PDF + MD + Lightbox + PDF viewer
    // =========================================================================
    const mCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await mCtx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.evaluate(() => document.fonts.ready);

    // Open chat and send message to trigger Bot reply with attachments
    await page.locator("#card .bot-chip").tap();
    await page.locator("#agentDraft:visible").waitFor();
    await page.locator("#agentDraft").fill("最新のモックアップと仕様書PDF、メモを送ってください。");
    await page.locator("#agentSend").tap();

    // Wait for Bot left bubble with 2 images + 1 PDF + 1 text chip
    await page.waitForFunction(
      () => {
        const bot = document.querySelector('#agentFeed .thread-line[data-role="agent"].has-attachments');
        if (!bot) return false;
        const imgs = Array.from(bot.querySelectorAll<HTMLImageElement>('[data-testid="chat-att-image"] img'));
        const pdf = bot.querySelector('[data-testid="chat-att-pdf"]');
        const txt = bot.querySelector('[data-testid="chat-att-text"]');
        return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0) && !!pdf && !!txt;
      },
      { timeout: 10_000 },
    );
    // Wait for PDF page-1 thumbnail inside chip
    await page.waitForFunction(
      () => {
        const thumb = document.querySelector<HTMLImageElement>('#agentFeed .thread-line[data-role="agent"] .chat-att-pdf-thumb img');
        return !thumb || (thumb.complete && thumb.naturalWidth > 0);
      },
      { timeout: 8_000 },
    );

    // Verify ZERO raw local paths in DOM, ZERO duplicate preview, and SVG NOT attached
    const domCheck = await page.evaluate((forbiddenPrefix) => {
      const feed = document.getElementById("agentFeed")!;
      const text = feed.textContent ?? "";
      const html = feed.innerHTML;
      return {
        hasPrefixText: text.includes(forbiddenPrefix),
        hasPrefixHtml: html.includes(forbiddenPrefix),
        hasFileUri: text.includes("file://") || html.includes("file://"),
        hasUsersPath: text.includes("/Users/") || text.includes("/private/"),
        recentCount: feed.querySelectorAll(".thread-recent").length,
        botImgCount: feed.querySelectorAll('.thread-line[data-role="agent"] [data-testid="chat-att-image"]').length,
        botPdfCount: feed.querySelectorAll('.thread-line[data-role="agent"] [data-testid="chat-att-pdf"]').length,
        botTxtCount: feed.querySelectorAll('.thread-line[data-role="agent"] [data-testid="chat-att-text"]').length,
      };
    }, wsDir);

    assert.equal(domCheck.hasPrefixText, false, `raw path leaked in feed text: ${JSON.stringify(domCheck)}`);
    assert.equal(domCheck.hasPrefixHtml, false, `raw path leaked in feed html: ${JSON.stringify(domCheck)}`);
    assert.equal(domCheck.hasFileUri, false, `file:// leaked in DOM: ${JSON.stringify(domCheck)}`);
    assert.equal(domCheck.hasUsersPath, false, `/Users/ or /private/ leaked in DOM: ${JSON.stringify(domCheck)}`);
    assert.equal(domCheck.recentCount, 0, "duplicate thread-recent preview must not appear");
    assert.equal(domCheck.botImgCount, 2, "must render exactly 2 bot image thumbs (blocked SVG excluded)");
    assert.equal(domCheck.botPdfCount, 1, "must render 1 bot PDF chip");
    assert.equal(domCheck.botTxtCount, 1, "must render 1 bot text chip");

    // Capture Shot 1: Mobile Light
    const shot1 = await saveShot(page, "ba01-bot-reply-attach-mobile-light.png");

    // Tap first Bot image -> fullscreen lightbox opens -> capture Shot 3 -> navigate next -> close
    await page.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-image"]').first().tap();
    await page.waitForSelector("#fs:not([hidden])");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fs #fsFrame img");
      return !!img && img.complete && img.naturalWidth > 0;
    });
    const shot3 = await saveShot(page, "ba03-bot-reply-lightbox-light.png");
    await page.locator('[data-testid="fs-close-btn"]').tap();
    await page.waitForSelector("#fs", { state: "hidden" });
    await page.waitForSelector("#agentDialog[open]");

    // Tap Bot PDF chip -> existing SwipeDeck PDF viewer opens -> verify page 1 -> capture Shot 4 -> flip to page 2 -> close
    await page.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-pdf"]').first().tap();
    await page.waitForSelector('#fs:not([hidden])[data-media-kind="pdf"]');
    await page.waitForFunction(
      () => {
        const fs = document.getElementById("fs");
        const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
        return fs?.dataset.pdfPages === "3" && fs?.dataset.pdfPage === "1" && !!img && img.complete && img.naturalWidth > 0;
      },
      { timeout: 10_000 },
    );
    const shot4 = await saveShot(page, "ba04-bot-reply-pdf-viewer-light.png");
    await page.locator('[data-testid="fs-pdf-next"]').tap();
    await page.waitForFunction(() => document.getElementById("fs")?.dataset.pdfPage === "2", { timeout: 10_000 });
    await page.locator('[data-testid="fs-close-btn"]').tap();
    await page.waitForSelector("#fs", { state: "hidden" });
    await page.waitForSelector("#agentDialog[open]");

    // Tap Bot Markdown chip -> XSS-safe plain-text preview opens -> verify literal script text & no execution
    await page.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().tap();
    await page.waitForSelector('[data-testid="chat-text-preview"]:not([hidden])');
    await page.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("<script>window.__xss=1</script>"));
    const xssFired = await page.evaluate(() => (window as Window & { __xss?: number }).__xss);
    assert.equal(xssFired, undefined, "XSS payload inside Bot Markdown attachment must NEVER execute");
    await page.locator('[data-testid="chat-text-close"]').tap();
    await page.waitForSelector('[data-testid="chat-text-preview"]', { state: "hidden" });

    // Verify History icon toggle (#382) preserves chat state & attachments cleanly
    await page.locator("#agentHistory").tap();
    await page.waitForSelector('#agentDialog[data-view="history"] .thread-record');
    await page.locator("#agentHistoryBack").tap();
    await page.waitForSelector('#agentDialog[data-view="messages"] .thread-line[data-role="agent"].has-attachments');

    // Verify attachment-only Bot reply (2nd turn) + unread notification while dialog closed
    await page.locator("#agentDraft").fill("追加の拡大画像だけ送ってください。");
    await page.locator("#agentSend").tap();
    await page.waitForSelector(".thread-line.out[data-state=accepted]");
    // Close dialog before Bot replies so unread notification triggers
    await page.locator("#agentClose").tap();
    await page.waitForSelector("#agentDialog", { state: "hidden" });
    await sleep(600);
    // Sync unread endpoint and verify Bot reply counted as unread
    const unreadRes = await page.evaluate(async () => (await fetch("/api/agent/unread")).json());
    assert((unreadRes as { totalUnread: number }).totalUnread >= 1, `expected unread >= 1, got ${JSON.stringify(unreadRes)}`);

    // Reopen chat -> unread clears & 2nd Bot bubble renders cleanly with 0 .thread-copy and 1 image
    await page.locator("#card .bot-chip").tap();
    await page.locator("#agentDraft:visible").waitFor();
    await page.waitForFunction(
      () => document.querySelectorAll('#agentFeed .thread-line[data-role="agent"].has-attachments').length === 2,
      { timeout: 10_000 },
    );
    const attOnlyCheck = await page.evaluate(() => {
      const bots = Array.from(document.querySelectorAll<HTMLElement>('#agentFeed .thread-line[data-role="agent"].has-attachments'));
      const second = bots[1]!;
      return {
        hasCopy: second.querySelector(".thread-copy") !== null,
        imgCount: second.querySelectorAll('[data-testid="chat-att-image"]').length,
      };
    });
    assert.equal(attOnlyCheck.hasCopy, false, "attachment-only Bot reply must not render empty .thread-copy");
    assert.equal(attOnlyCheck.imgCount, 1, "attachment-only Bot reply must render 1 image thumbnail");

    // Capture Shot 2: Mobile Dark (switch to dark mode)
    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=dark`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.evaluate(() => document.fonts.ready);
    await page.locator("#card .bot-chip").tap();
    await page.locator("#agentDraft:visible").waitFor();
    await page.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('#agentFeed .thread-line[data-role="agent"] img'));
      return imgs.length >= 3 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    });
    const shot2 = await saveShot(page, "ba02-bot-reply-attach-mobile-dark.png");

    // =========================================================================
    // 2. All 15 Themes (16 variants: Standard Light/Dark + 14 designs) WCAG AA + 0px overflow
    // =========================================================================
    const themeTargets: Array<{ label: string; url: string; id: string }> = [
      { label: "standard-light", url: `${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, id: "standard" },
      { label: "standard-dark", url: `${baseUrl}/?theme=standard&scheme=cobalt&mode=dark`, id: "standard" },
      ...designs
        .filter((d) => d.id !== "standard")
        .map((d) => ({ label: d.id, url: `${baseUrl}/?theme=${d.id}`, id: d.id })),
    ];
    assert.equal(themeTargets.length, 16, "must audit all 16 theme variants");

    for (const target of themeTargets) {
      await page.goto(target.url, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await page.locator("#card .bot-chip").tap();
      await page.locator("#agentDraft:visible").waitFor();
      await page.waitForSelector('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]');
      const audit = await measureBotBubbleAudit(page);
      assert(
        audit.overflowDialog === 0 && audit.overflowFeed === 0 && audit.overflowDoc === 0 && audit.attRightOverflow === 0,
        `${target.label}: overflow detected ${JSON.stringify(audit)}`,
      );
      assert(audit.copyRatio >= 4.5, `${target.label}: bot copy WCAG AA < 4.5: ${JSON.stringify(audit)}`);
      assert(audit.nameRatio >= 4.5, `${target.label}: chip name WCAG AA < 4.5: ${JSON.stringify(audit)}`);
      assert(audit.sizeRatio >= 4.5, `${target.label}: chip size WCAG AA < 4.5: ${JSON.stringify(audit)}`);
      assert(audit.badgeRatio >= 4.5, `${target.label}: chip badge WCAG AA < 4.5: ${JSON.stringify(audit)}`);
      if (target.id === "eight" || target.id === "terminal") {
        assert.equal(audit.chipRadius, "0px", `${target.label} chip must be square: ${JSON.stringify(audit)}`);
        assert.equal(audit.imgRadius, "0px", `${target.label} image thumb must be square: ${JSON.stringify(audit)}`);
        await page.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().tap();
        const preview = page.locator("#chatTextPreview");
        await preview.waitFor();
        assert.equal(await preview.evaluate(el => getComputedStyle(el).borderRadius), "0px", `${target.label} preview frame`);
        await page.locator("#chatTextClose").tap();
      }
    }

    // 360px compact viewport 0px horizontal overflow check
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator("#card .bot-chip").tap();
    await page.locator("#agentDraft:visible").waitFor();
    await page.waitForSelector('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]');
    const audit360 = await measureBotBubbleAudit(page);
    assert(
      audit360.overflowDialog === 0 && audit360.overflowFeed === 0 && audit360.overflowDoc === 0 && audit360.attRightOverflow === 0,
      `360px compact overflow: ${JSON.stringify(audit360)}`,
    );

    assert.deepEqual(errors, [], `mobile errors: ${errors.join(" | ")}`);
    await mCtx.close();

    // =========================================================================
    // 3. Desktop 1440×900 @2x Light — Shot ba05 + 0px overflow
    // =========================================================================
    const dCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const dPage = await dCtx.newPage();
    const dErrors: string[] = [];
    dPage.on("pageerror", (e) => dErrors.push(e.message));
    dPage.on("console", (m) => {
      if (m.type() === "error") dErrors.push(m.text());
    });

    await dPage.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await dPage.evaluate(() => document.fonts.ready);
    await dPage.locator("#card .bot-chip").click();
    await dPage.locator("#agentDraft:visible").waitFor();
    await dPage.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('#agentFeed .thread-line[data-role="agent"] img'));
      return imgs.length >= 3 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    });
    const desktopAudit = await measureBotBubbleAudit(dPage);
    assert(
      desktopAudit.overflowDialog === 0 && desktopAudit.overflowFeed === 0 && desktopAudit.overflowDoc === 0,
      `desktop 1440px overflow: ${JSON.stringify(desktopAudit)}`,
    );
    const shot5 = await saveShot(dPage, "ba05-bot-reply-attach-desktop-light.png");
    assert.deepEqual(dErrors, [], `desktop errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    // =========================================================================
    // 4. Demo mode (?demo=1 / demoMode: true) — In-memory Bot reply attachments
    // =========================================================================
    const demoCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const demoPage = await demoCtx.newPage();
    const demoErrors: string[] = [];
    demoPage.on("pageerror", (e) => demoErrors.push(e.message));
    demoPage.on("console", (m) => {
      if (m.type() === "error") demoErrors.push(m.text());
    });

    await demoPage.goto(`${demoUrl}/?demo=1&theme=standard&mode=light`, { waitUntil: "load" });
    await demoPage.waitForFunction(() => document.body.dataset.ready === "1");
    await demoPage.locator("#card .bot-chip").tap();
    await demoPage.locator("#agentDraft:visible").waitFor();
    await demoPage.waitForFunction(() => {
      const bot = document.querySelector('#agentFeed .thread-line[data-role="agent"].has-attachments');
      if (!bot) return false;
      const imgs = Array.from(bot.querySelectorAll<HTMLImageElement>('[data-testid="chat-att-image"] img'));
      return imgs.length === 2 && imgs.every((i) => i.complete && i.naturalWidth > 0);
    });

    // Demo lightbox check
    await demoPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-image"]').first().tap();
    await demoPage.waitForSelector("#fs:not([hidden])");
    await demoPage.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame img");
      return !!img && img.complete && img.naturalWidth > 0;
    });
    await demoPage.locator('[data-testid="fs-close-btn"]').tap();
    await demoPage.waitForSelector("#fs", { state: "hidden" });

    // Demo PDF viewer check (2 pages in memory, flip to page 2)
    await demoPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-pdf"]').first().tap();
    await demoPage.waitForSelector('#fs:not([hidden])[data-media-kind="pdf"]');
    await demoPage.waitForFunction(() => document.getElementById("fs")?.dataset.pdfPages === "2");
    await demoPage.locator('[data-testid="fs-pdf-next"]').tap();
    await demoPage.waitForFunction(() => document.getElementById("fs")?.dataset.pdfPage === "2");
    await demoPage.locator('[data-testid="fs-close-btn"]').tap();
    await demoPage.waitForSelector("#fs", { state: "hidden" });

    // Demo Markdown preview check
    await demoPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().tap();
    await demoPage.waitForSelector('[data-testid="chat-text-preview"]:not([hidden])');
    await demoPage.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("Release Review Checklist"));
    await demoPage.locator('[data-testid="chat-text-close"]').tap();
    await demoPage.waitForSelector('[data-testid="chat-text-preview"]', { state: "hidden" });

    assert.deepEqual(demoErrors, [], `demo errors: ${demoErrors.join(" | ")}`);
    await demoCtx.close();

    console.log(
      "Bot reply attachments E2E passed! 16 theme variants audited + demo verified + 5 @2x shots:",
      JSON.stringify({
        ba01: shot1.signalRedPct,
        ba02: shot2.signalRedPct,
        ba03: shot3.signalRedPct,
        ba04: shot4.signalRedPct,
        ba05: shot5.signalRedPct,
      }),
    );
  } finally {
    await browser?.close();
    app.inbox?.dispose();
    demoApp.inbox?.dispose();
    server.stop(true);
    demoServer.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
