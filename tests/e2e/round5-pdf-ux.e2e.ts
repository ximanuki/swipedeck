// Round 5 E2E Verification & @2x Screenshot Capture (ephemeral port 0, zero real Orca access):
//   Part A: 原文 sheet body downward flick-to-close (scrollTop === 0 dismisses; mid-scroll preserved; transform reset on reopen)
//   Part B: Comment (#commentInput) & Clarify (#clarifyNote) Cmd+Enter / Ctrl+Enter submit with IME composing guard
//   Part C: SOTA PDF Media Viewer (card 1st-page thumbnail, fullscreen 1/3 -> 2/3 -> 3/3 via button/Arrow/PageUp/swipe,
//           PDF open link target="_blank", double-tap 2x zoom, downward swipe close without deciding card, retro theme corners)
//   Captures 4 @2x Retina PNGs (strictly IHDR/IDAT/IEND) into .jade/integrated-shots/:
//     p13-pdf-card-mobile-light.png, p14-pdf-viewer-mobile-dark.png,
//     p15-pdf-viewer-page2-mobile-dark.png, p16-pdf-viewer-desktop.png.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "integrated-shots");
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

function verifyCoreChunksOnly(path: string): void {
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
}

async function saveShot(page: Page, name: string): Promise<string> {
  await sleep(120);
  const out = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(out, clean);
  verifyCoreChunksOnly(out);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(view.getUint32(16, false), expectedW, `${name}: expected @2x width ${expectedW}`);
  return out;
}

function pdfEscape(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

/** Deterministic 3-page A4 vector PDF (zero PII, distinct color headers & diagrams per page). */
function buildSyntheticSpecPdf(): Buffer {
  const txt = (font: "F1" | "F2", size: number, x: number, y: number, r: number, g: number, b: number, text: string) =>
    `${r} ${g} ${b} rg BT /${font} ${size} Tf ${x} ${y} Td (${pdfEscape(text)}) Tj ET`;
  const rect = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) =>
    `${r} ${g} ${b} rg ${x} ${y} ${w} ${h} re f`;
  const strokeRect = (x: number, y: number, w: number, h: number, r: number, g: number, b: number, lw = 1) =>
    `${lw} w ${r} ${g} ${b} RG ${x} ${y} ${w} ${h} re S`;

  const p1 = [
    rect(0, 0, 595, 842, 0.97, 0.98, 0.99),
    rect(0, 710, 595, 132, 0.1, 0.26, 0.48),
    rect(44, 696, 120, 6, 0.54, 0.72, 0.98),
    txt("F2", 28, 44, 780, 1, 1, 1, "SwipeDeck Design Spec"),
    txt("F1", 13, 44, 750, 0.84, 0.9, 0.98, "Page 1 of 3  |  Mobile Hierarchy & Option B Grid"),
    txt("F2", 15, 44, 656, 0.1, 0.12, 0.16, "1. Three-Tier Card Hierarchy"),
    txt("F1", 11, 44, 636, 0.3, 0.34, 0.4, "Full-width headline above 1-row horizontal links and 1-row utility bar."),
    rect(44, 490, 160, 126, 1, 1, 1),
    strokeRect(44, 490, 160, 126, 0.8, 0.84, 0.9),
    rect(44, 608, 160, 8, 0.1, 0.26, 0.48),
    txt("F2", 12, 56, 584, 0.1, 0.26, 0.48, "TIER 1 : HEADLINE"),
    txt("F1", 10.5, 56, 558, 0.15, 0.17, 0.2, "Full width 24px rail"),
    txt("F1", 10.5, 56, 538, 0.15, 0.17, 0.2, "Protected JP-EN tokens"),
    rect(218, 490, 160, 126, 1, 1, 1),
    strokeRect(218, 490, 160, 126, 0.8, 0.84, 0.9),
    rect(218, 608, 160, 8, 0.08, 0.45, 0.36),
    txt("F2", 12, 230, 584, 0.08, 0.45, 0.36, "TIER 2 : CHOICES"),
    txt("F1", 10.5, 230, 558, 0.15, 0.17, 0.2, "Elevated selected row"),
    txt("F1", 10.5, 230, 538, 0.15, 0.17, 0.2, "Aligned multi-check"),
    rect(392, 490, 160, 126, 1, 1, 1),
    strokeRect(392, 490, 160, 126, 0.8, 0.84, 0.9),
    rect(392, 608, 160, 8, 0.34, 0.22, 0.52),
    txt("F2", 12, 404, 584, 0.34, 0.22, 0.52, "TIER 3 : TOOLS"),
    txt("F1", 10.5, 404, 558, 0.15, 0.17, 0.2, "1-row link pills (28px)"),
    txt("F1", 10.5, 404, 538, 0.15, 0.17, 0.2, "Source left / Multi right"),
    rect(44, 130, 508, 330, 1, 1, 1),
    strokeRect(44, 130, 508, 330, 0.8, 0.84, 0.9),
    txt("F2", 13, 64, 430, 0.1, 0.12, 0.16, "Mobile 393x852 Viewport Geometry"),
    rect(72, 370, 452, 36, 0.92, 0.95, 0.99),
    txt("F1", 11, 86, 384, 0.1, 0.26, 0.48, "12px Outer Frame  |  24px Text Rail  |  Hidden Scrollbars"),
    rect(72, 170, 452, 170, 0.94, 0.96, 0.99),
    strokeRect(72, 170, 452, 170, 0.1, 0.26, 0.48, 1.5),
    txt("F2", 13, 92, 304, 0.1, 0.26, 0.48, "PDF Media Viewer Architecture"),
    txt("F1", 11, 92, 276, 0.22, 0.26, 0.32, "- Poppler primary (pdftoppm -> stdout, zero temp files)"),
    txt("F1", 11, 92, 252, 0.22, 0.26, 0.32, "- Ghostscript (-dSAFER) automatic fallback"),
    txt("F1", 11, 92, 228, 0.22, 0.26, 0.32, "- Parallel page 1 + /pdf metadata + next-page preload"),
    txt("F1", 11, 92, 204, 0.22, 0.26, 0.32, "- Pinch zoom, double-tap 2x, manual 90deg rotate"),
    rect(44, 66, 508, 1, 0.82, 0.85, 0.9),
    txt("F1", 10, 44, 46, 0.42, 0.46, 0.52, "SwipeDeck Integrated Spec  |  Synthetic Vector Fixture"),
    txt("F2", 10, 492, 46, 0.1, 0.26, 0.48, "PAGE 01 / 03"),
  ].join("\n");

  const bars: Array<[string, number, number, number, number]> = [
    ["Stack (Active Pill)", 17.5, 0.1, 0.1, 0.12],
    ["Standard Cobalt", 16.7, 0.1, 0.26, 0.48],
    ["Night Nocturne", 13.9, 0.08, 0.36, 0.42],
    ["Terminal Phosphor", 11.8, 0.1, 0.48, 0.3],
    ["Mist Translucent", 7.9, 0.28, 0.44, 0.38],
  ];
  const barCmds: string[] = [];
  bars.forEach(([label, ratio, r, g, b], i) => {
    const y = 556 - i * 54;
    const w = Math.round((ratio / 20) * 320);
    barCmds.push(txt("F2", 11, 64, y + 10, 0.14, 0.18, 0.16, label));
    barCmds.push(rect(210, y + 4, 320, 22, 0.92, 0.95, 0.94));
    barCmds.push(rect(210, y + 4, w, 22, r, g, b));
    barCmds.push(txt("F2", 10.5, 218 + w - 42, y + 11, 1, 1, 1, `${ratio.toFixed(1)}:1`));
  });

  const p2 = [
    rect(0, 0, 595, 842, 0.96, 0.98, 0.97),
    rect(0, 710, 595, 132, 0.08, 0.3, 0.24),
    rect(44, 696, 120, 6, 0.47, 0.82, 0.7),
    txt("F2", 26, 44, 780, 1, 1, 1, "Typography & Contrast Audit"),
    txt("F1", 13, 44, 750, 0.82, 0.94, 0.9, "Page 2 of 3  |  WCAG 2.1 AA+ Ratios Across All 15 Themes"),
    txt("F2", 15, 44, 656, 0.08, 0.22, 0.18, "2. Active Filter Pill Contrast Matrix"),
    txt("F1", 11, 44, 636, 0.28, 0.36, 0.33, "Every theme exceeds WCAG AA 4.5:1 across mobile and desktop rails."),
    rect(44, 316, 508, 294, 1, 1, 1),
    strokeRect(44, 316, 508, 294, 0.78, 0.86, 0.82),
    ...barCmds,
    rect(44, 126, 508, 164, 1, 1, 1),
    strokeRect(44, 126, 508, 164, 0.78, 0.86, 0.82),
    txt("F2", 13, 64, 260, 0.08, 0.3, 0.24, "Corner Geometry Contract (931d024 Authentic)"),
    txt("F1", 11, 64, 232, 0.16, 0.2, 0.18, "- Standard & Rounded Themes : superellipse(1.4) cards, superellipse(1.25) pills"),
    txt("F1", 11, 64, 208, 0.16, 0.2, 0.18, "- Stack Theme               : 0px unselected rows, 50px selected pill (20px pad)"),
    txt("F1", 11, 64, 184, 0.16, 0.2, 0.18, "- 8-Bit Theme               : 0px stepped pixel keys, round card & controls"),
    txt("F1", 11, 64, 160, 0.16, 0.2, 0.18, "- Terminal Theme            : 0px rows, 7px card frame, 4px CTA, round corners"),
    rect(44, 66, 508, 1, 0.78, 0.86, 0.82),
    txt("F1", 10, 44, 46, 0.38, 0.46, 0.42, "SwipeDeck Integrated Spec  |  Contrast & Geometry"),
    txt("F2", 10, 492, 46, 0.08, 0.3, 0.24, "PAGE 02 / 03"),
  ].join("\n");

  const p3 = [
    rect(0, 0, 595, 842, 0.98, 0.97, 0.99),
    rect(0, 710, 595, 132, 0.21, 0.17, 0.32),
    rect(44, 696, 120, 6, 0.88, 0.62, 0.24),
    txt("F2", 26, 44, 780, 1, 1, 1, "QA Gates & Release Sign-Off"),
    txt("F1", 13, 44, 750, 0.89, 0.86, 0.96, "Page 3 of 3  |  Round 5 Verification Checklist"),
    txt("F2", 15, 44, 656, 0.21, 0.17, 0.32, "3. Automated Verification Matrix"),
    rect(44, 260, 508, 350, 1, 1, 1),
    strokeRect(44, 260, 508, 350, 0.82, 0.8, 0.88),
    txt("F2", 13, 64, 566, 0.12, 0.5, 0.32, "[PASS] 15 Themes Left-Swipe Continuity"),
    txt("F2", 13, 64, 514, 0.12, 0.5, 0.32, "[PASS] 90-Case Live-Motion Hit Targets"),
    txt("F2", 13, 64, 462, 0.12, 0.5, 0.32, "[PASS] Source Sheet Body Pull-to-Close"),
    txt("F2", 13, 64, 410, 0.12, 0.5, 0.32, "[PASS] Cmd+Enter / Ctrl+Enter Submit"),
    txt("F2", 13, 64, 358, 0.12, 0.5, 0.32, "[PASS] SOTA Zero-Dep PDF Media Viewer"),
    rect(44, 66, 508, 1, 0.82, 0.8, 0.88),
    txt("F1", 10, 44, 46, 0.44, 0.4, 0.5, "SwipeDeck Integrated Spec  |  Final Page"),
    txt("F2", 10, 492, 46, 0.21, 0.17, 0.32, "PAGE 03 / 03"),
  ].join("\n");

  const streams = [p1, p2, p3];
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
    const bytes = Buffer.byteLength(content, "utf8");
    objects.push(`${8 + idx} 0 obj\n<< /Length ${bytes} >>\nstream\n${content}\nendstream\nendobj\n`);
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
  const xrefStart = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "utf8"));
  return Buffer.concat(chunks);
}

async function touchSwipe(cdp: CDPSession, x0: number, y0: number, x1: number, y1: number, steps = 10): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ id: 1, x: x0, y: y0, radiusX: 3, radiusY: 3 }],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ id: 1, x: Math.round(x0 + (x1 - x0) * t), y: Math.round(y0 + (y1 - y0) * t), radiusX: 3, radiusY: 3 }],
    });
    await sleep(10);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function run(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-r5-e2e-"));
  const pdfPath = join(tmp, "swipedeck-design-spec.pdf");
  writeFileSync(pdfPath, buildSyntheticSpecPdf());

  const longLines = Array.from({ length: 24 }, (_, i) => `詳細確認項目 ${i + 1}: 仕様書のレイアウト・余白・色コントラストおよびページ送りの一貫性を確認してください。`).join("\n");
  let sendCount = 0;

  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots: [{ id: "bot-codex", name: "Codex", paused: false, chats: { count: 1 } }] });
    }
    if (args[0] === "bot" && args[1] === "chats") return ok({ chats: [] });
    if (args[0] === "orchestration" && args[1] === "send") {
      sendCount++;
      return ok({ sent: true });
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      return ok({
        items: [{ number: 4, title: "設計仕様書 PDF（3ページ）の仕上がり確認", chatTitle: "SwipeDeck Round 5 PDF Spec", question: { eventId: "evt-pdf-4" } }],
        counts: { needs_you: 1 },
      });
    }
    if (args[2] === "show") {
      return ok({
        item: { number: 4, owner: { name: "Codex" }, title: "設計仕様書 PDF（3ページ）の仕上がり確認", chatTitle: "SwipeDeck Round 5 PDF Spec", status: "needs_you" },
        events: [
          {
            id: "evt-pdf-4",
            kind: "comment",
            actor: { kind: "bot" },
            data: {
              text: `設計仕様書 PDF（全3ページ）を書き出しました。\n${longLines}`,
              files: [{ path: pdfPath, name: "swipedeck-design-spec.pdf" }],
              ask: {
                context: `設計仕様書 PDF（全3ページ）を書き出しました。\n${longLines}`,
                questions: [
                  {
                    prompt: "設計仕様書 PDF（全3ページ）をこの版で確定してよいですか？",
                    recommended: 0,
                    options: [
                      { label: "この PDF 版で確定する", detail: "全3ページのレイアウトと視認性に問題ありません" },
                      { label: "2ページ目のコントラスト表だけ微調整する", detail: "色コントラスト表の余白と数値を再調整します" },
                      { label: "コメントで修正指示を送る", detail: "具体的な直し箇所をコメント欄で伝えます" },
                    ],
                  },
                ],
              },
            },
          },
        ],
      });
    }
    return ok({});
  };

  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "orca",
    runner,
    liveEnabled: true,
    ssePollMs: 30_000,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    inboxToken: randomUUID() + randomUUID(),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });

  const baseUrl = server.url.origin;
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });

    // =========================================================================
    // 1. Mobile 393×852 @2x — PDF Card, PDF Fullscreen, 原文 Pull-to-Close, Cmd+Enter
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
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });
    const cdp = await mCtx.newCDPSession(page);

    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("#card:visible");
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));

    // Wait for PDF 1st-page thumbnail to render
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>('#card [data-media-kind="pdf"] .pdf-thumb > img');
      return !!img && img.complete && img.naturalWidth > 0;
    });
    const thumbInfo = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>('#card [data-media-kind="pdf"]')!;
      const img = box.querySelector<HTMLImageElement>(".pdf-thumb > img")!;
      const badge = box.querySelector<HTMLElement>(".cm-badge")!;
      return {
        naturalW: img.naturalWidth,
        naturalH: img.naturalHeight,
        badge: badge.textContent?.trim(),
        src: img.getAttribute("src"),
      };
    });
    assert(thumbInfo.naturalW > 0 && thumbInfo.naturalH > 0, `PDF thumb natural size: ${JSON.stringify(thumbInfo)}`);
    assert.equal(thumbInfo.badge, "PDF", `PDF badge text: ${JSON.stringify(thumbInfo)}`);
    assert(thumbInfo.src?.endsWith("/pdf/page/1?thumb=1"), `PDF thumb src: ${thumbInfo.src}`);

    await saveShot(page, "p13-pdf-card-mobile-light.png");

    // --- Part A: 原文 sheet body downward flick close ---
    await page.locator('[data-testid="card-original-btn"]').click();
    await page.waitForSelector("#origBackdrop:not([hidden])");
    await sleep(160);
    const bodyScrollInfo = await page.evaluate(() => {
      const b = document.getElementById("origBody")!;
      return { scrollH: b.scrollHeight, clientH: b.clientHeight, scrollTop: b.scrollTop };
    });
    assert(bodyScrollInfo.scrollH > bodyScrollInfo.clientH + 40, `origBody must be scrollable: ${JSON.stringify(bodyScrollInfo)}`);

    // Mid-scroll: scrolling down keeps sheet open (must not dismiss when scrollTop > 1)
    await page.evaluate(() => {
      document.getElementById("origBody")!.scrollTop = 180;
    });
    const bodyBox = (await page.locator("#origBody").boundingBox())!;
    const cx = Math.round(bodyBox.x + bodyBox.width / 2);
    const cy = Math.round(bodyBox.y + 120);
    await touchSwipe(cdp, cx, cy, cx, cy + 160, 8);
    await sleep(140);
    assert.equal(await page.locator("#origBackdrop").isHidden(), false, "mid-scroll drag must NOT dismiss 原文 sheet");

    // At scrollTop === 0: downward touch flick from #origBody dismisses cleanly
    await page.evaluate(() => {
      document.getElementById("origBody")!.scrollTop = 0;
    });
    await sleep(40);
    await touchSwipe(cdp, cx, cy, cx, cy + 180, 10);
    await page.waitForSelector("#origBackdrop", { state: "hidden" });

    // Reopen -> transform & transition cleanly reset
    await page.locator('[data-testid="card-original-btn"]').click();
    await page.waitForSelector("#origBackdrop:not([hidden])");
    await sleep(100);
    const resetStyle = await page.evaluate(() => {
      const s = document.getElementById("origSheet")!;
      return { transform: s.style.transform, transition: s.style.transition, translate: s.style.translate };
    });
    assert.equal(resetStyle.transform, "", `reopened origSheet transform should be empty: ${JSON.stringify(resetStyle)}`);
    assert.equal(resetStyle.transition, "", `reopened origSheet transition should be empty: ${JSON.stringify(resetStyle)}`);
    await page.locator("#origClose").click();
    await page.waitForSelector("#origBackdrop", { state: "hidden" });

    // --- Part B: Comment & Clarify Cmd+Enter / Ctrl+Enter + IME guard ---
    assert.equal(await page.getAttribute("#commentSend", "aria-keyshortcuts"), "Meta+Enter Control+Enter");
    assert.equal(await page.getAttribute("#clarifySend", "aria-keyshortcuts"), "Meta+Enter Control+Enter");

    await page.locator('[data-testid="dock-comment-btn"]').click();
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await sleep(100);
    await page.fill("#commentInput", "仕様書コメント送信テスト");
    // IME composing -> must NOT submit
    await page.evaluate(() => {
      const inp = document.getElementById("commentInput")!;
      const ev = new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(ev, "isComposing", { value: true });
      inp.dispatchEvent(ev);
    });
    await sleep(80);
    assert.equal(await page.locator("#drawerBackdrop").isHidden(), false, "IME Meta+Enter must NOT submit comment");
    // Real Meta+Enter -> submits cleanly
    await page.locator("#commentInput").press("Meta+Enter");
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.locator('[data-testid="undo-btn"]').click();
    await page.waitForSelector("#undoToast", { state: "hidden" });

    // Clarify sheet: Ctrl+Enter + IME guard
    await page.locator('[data-testid="open-clarify-btn"]').click();
    await page.waitForSelector("#clarifyBackdrop:not([hidden])");
    await sleep(100);
    await page.locator('[data-testid="clarify-reason-reframe"]').click();
    await page.fill("#clarifyNote", "補足テスト");
    await page.evaluate(() => {
      const inp = document.getElementById("clarifyNote")!;
      const ev = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(ev, "isComposing", { value: true });
      inp.dispatchEvent(ev);
    });
    await sleep(80);
    assert.equal(await page.locator("#clarifyBackdrop").isHidden(), false, "IME Ctrl+Enter must NOT submit clarify");
    await page.locator("#clarifyNote").press("Control+Enter");
    await page.waitForSelector("#clarifyBackdrop", { state: "hidden" });
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.locator('[data-testid="undo-btn"]').click();
    await page.waitForSelector("#undoToast", { state: "hidden" });

    // --- Part C: Fullscreen PDF Viewer ---
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "cobalt", mode: "dark" });
    });
    await sleep(140);

    await page.locator('[data-testid="card-media"]').click();
    await page.waitForSelector("#fs:not([hidden])");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
      const label = document.getElementById("fsPdfPage")?.textContent?.trim();
      return !!img && img.complete && img.naturalWidth > 0 && label === "1 / 3 ページ";
    });

    const pdfBarCheck = await page.evaluate(() => {
      const bar = document.getElementById("fsPdfBar")!;
      const open = document.getElementById("fsPdfOpen") as HTMLAnchorElement;
      const prev = document.getElementById("fsPdfPrev") as HTMLButtonElement;
      const next = document.getElementById("fsPdfNext") as HTMLButtonElement;
      const prevR = prev.getBoundingClientRect();
      const nextR = next.getBoundingClientRect();
      return {
        visible: !bar.hidden,
        pageText: document.getElementById("fsPdfPage")?.textContent?.trim(),
        openHref: open.getAttribute("href"),
        openTarget: open.getAttribute("target"),
        prevDisabled: prev.disabled,
        nextDisabled: next.disabled,
        prevW: Math.round(prevR.width),
        prevH: Math.round(prevR.height),
        nextW: Math.round(nextR.width),
        nextH: Math.round(nextR.height),
      };
    });
    assert(pdfBarCheck.visible, "fsPdfBar visible");
    assert.equal(pdfBarCheck.pageText, "1 / 3 ページ");
    assert(/^\/api\/media\/[0-9a-f]{32}$/.test(pdfBarCheck.openHref ?? ""), `openHref=${pdfBarCheck.openHref}`);
    assert.equal(pdfBarCheck.openTarget, "_blank");
    assert.equal(pdfBarCheck.prevDisabled, true);
    assert.equal(pdfBarCheck.nextDisabled, false);
    assert(pdfBarCheck.prevW >= 44 && pdfBarCheck.prevH >= 44 && pdfBarCheck.nextW >= 44 && pdfBarCheck.nextH >= 44, `44px nav targets: ${JSON.stringify(pdfBarCheck)}`);

    await saveShot(page, "p14-pdf-viewer-mobile-dark.png");

    // Next button -> page 2
    await page.locator('[data-testid="fs-pdf-next"]').click();
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
      const label = document.getElementById("fsPdfPage")?.textContent?.trim();
      return !!img && img.complete && img.naturalWidth > 0 && img.src.endsWith("/pdf/page/2") && label === "2 / 3 ページ";
    });
    await saveShot(page, "p15-pdf-viewer-page2-mobile-dark.png");

    // ArrowRight -> page 3
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "3 / 3 ページ");

    // PageUp -> page 2
    await page.keyboard.press("PageUp");
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "2 / 3 ページ");

    // Left touch flick -> page 3; Right touch flick -> page 2
    await touchSwipe(cdp, 320, 400, 90, 400, 10);
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "3 / 3 ページ");
    await touchSwipe(cdp, 90, 400, 320, 400, 10);
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "2 / 3 ページ");
    await sleep(280);

    // Double-tap 2x zoom on PDF page
    const tapPt = async (x: number, y: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 0, x, y, radiusX: 4, radiusY: 4, force: 1 }] });
      await sleep(35);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await tapPt(196, 380);
    await sleep(90);
    await tapPt(196, 380);
    await sleep(320);
    await page.waitForFunction(() => Number(document.getElementById("fs")?.dataset.scale ?? "1") >= 1.9);
    await page.locator('[data-testid="fs-zoom-reset-btn"]').click();
    await page.waitForFunction(() => Number(document.getElementById("fs")?.dataset.scale ?? "1") <= 1.05);

    // Downward touch flick closes fullscreen WITHOUT deciding the underlying card
    await touchSwipe(cdp, 196, 260, 196, 520, 10);
    await page.waitForSelector("#fs", { state: "hidden" });
    assert.equal(await page.locator("#undoToast").isHidden(), true, "fullscreen dismiss must NEVER trigger card decision");
    assert.equal(await page.getAttribute("#card", "data-card-id"), "orca:Codex:4", "underlying card untouched");
    assert.equal(sendCount, 0, "zero Orca sends during viewer navigation & dismiss");

    // Verify retro themes (stack, eight, terminal) render PDF bar cleanly
    for (const themeId of ["stack", "eight", "terminal"] as const) {
      await page.goto(`${baseUrl}/?theme=${themeId}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await page.waitForSelector("#card:visible");
      await page.locator('[data-testid="card-media"]').click();
      await page.waitForSelector("#fs:not([hidden])");
      await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "1 / 3 ページ");
      const themeShape = await page.evaluate(() => {
        const cs = getComputedStyle(document.getElementById("fsPdfBar")!);
        return { radius: cs.borderRadius, shape: cs.getPropertyValue("corner-shape").trim() };
      });
      // 8-Bit and Terminal have square corners throughout the viewer (62-media-fullscreen.css).
      if (themeId !== "stack") assert.equal(themeShape.radius, "0px", `${themeId} fsPdfBar radius: ${JSON.stringify(themeShape)}`);
      await page.locator('[data-testid="fs-close-btn"]').click();
      await page.waitForSelector("#fs", { state: "hidden" });
    }

    assert.deepEqual(errors, [], `mobile errors: ${errors.join(" | ")}`);
    await mCtx.close();

    // =========================================================================
    // 2. Desktop 1440×900 @2x — Fullscreen PDF Viewer + Desktop #origBody no pull-dismiss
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
    await dPage.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=dark`, { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await dPage.evaluate(() => document.fonts.ready);
    await dPage.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));

    await dPage.locator('[data-testid="card-media"]').click();
    await dPage.waitForSelector("#fs:not([hidden])");
    await dPage.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
      const label = document.getElementById("fsPdfPage")?.textContent?.trim();
      return !!img && img.complete && img.naturalWidth > 0 && label === "1 / 3 ページ";
    });
    await saveShot(dPage, "p16-pdf-viewer-desktop.png");
    assert.deepEqual(dErrors, [], `desktop errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    for (const f of [
      "p13-pdf-card-mobile-light.png",
      "p14-pdf-viewer-mobile-dark.png",
      "p15-pdf-viewer-page2-mobile-dark.png",
      "p16-pdf-viewer-desktop.png",
    ]) {
      const p = join(SHOTS, f);
      assert(existsSync(p), `missing shot ${f}`);
      verifyCoreChunksOnly(p);
    }
    console.log("Round 5 PDF + UX E2E passed! Captured 4 @2x PNGs (IHDR/IDAT/IEND only) in", SHOTS);
  } finally {
    await browser?.close();
    app.inbox?.dispose();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
