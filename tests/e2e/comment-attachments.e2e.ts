// Item #384 Round 2 E2E Verification & @2x Screenshot Capture:
// Clean 1-line initial comment composer (~50px) that progressively auto-grows across 1->2->3->4 lines
// (then scrolls internally from line 5+), resets cleanly to 1 line on clear/send/reopen, keeps the
// Android APK v0.4.0 native <label> + full-bleed <input type="file"> elementFromPoint & filechooser,
// pre-send staging strip with individual "x" removal, inline error (no alert), PC paste & drag-drop,
// attachments-only send, draft restoration, Orca --file + path-free handoff, History Detail (#372)
// image zoom + zero-dep PDF viewer + XSS-safe text preview + Escape priority, and 15-theme audit
// across 360px / 393px / 1440px.
//
// Ephemeral 127.0.0.1:0 server + isolated temp data dir + mock Orca CLI only.
// Captures 5 @2x PNGs (strictly IHDR,IDAT,IEND) into .jade/comment-attach-shots/.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium, type Browser, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { CHAT_ATTACH_ACCEPT } from "../../src/shared/agent-chat";
import { designs } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "comment-attach-shots");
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

function verifyCoreChunksAndRedBudget(path: string): number {
  const buf = readFileSync(path);
  let off = 8;
  const types: string[] = [];
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idatParts: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    types.push(type);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idatParts.push(data);
    }
    off += 12 + len;
    if (type === "IEND") break;
  }
  const uniq = [...new Set(types)].sort().join(",");
  assert.equal(uniq, "IDAT,IEND,IHDR", `${path}: unexpected PNG chunks: ${uniq}`);

  // Decode PNG scanlines to verify Signal-Red pixel share <= 0.50%
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const raw = inflateSync(Buffer.concat(idatParts));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowOff = y * stride;
    const srcOff = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const cur = raw[srcOff + x]!;
      const left = x >= bpp ? recon[rowOff + x - bpp]! : 0;
      const up = y > 0 ? recon[rowOff - stride + x]! : 0;
      const ul = x >= bpp && y > 0 ? recon[rowOff - stride + x - bpp]! : 0;
      let val = cur;
      if (filter === 1) val = (cur + left) & 0xff;
      else if (filter === 2) val = (cur + up) & 0xff;
      else if (filter === 3) val = (cur + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (cur + paeth(left, up, ul)) & 0xff;
      recon[rowOff + x] = val;
    }
  }
  let redCount = 0;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const o = i * bpp;
    const r = recon[o]!;
    const g = recon[o + 1]!;
    const b = recon[o + 2]!;
    if (r >= 200 && g <= 105 && b <= 95 && r - g >= 110 && r - b >= 110) redCount++;
  }
  const pct = (redCount / total) * 100;
  assert(pct <= 0.5, `${path}: Signal-Red share ${pct.toFixed(3)}% exceeds 0.50%`);
  return Math.round(pct * 1000) / 1000;
}

async function saveShot(page: Page, name: string): Promise<{ path: string; redPct: number; buf: Buffer }> {
  await sleep(140);
  const out = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(out, clean);
  const redPct = verifyCoreChunksAndRedBudget(out);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(view.getUint32(16, false), expectedW, `${name}: expected @2x width ${expectedW}`);
  return { path: out, redPct, buf: clean };
}

async function captureCleanPng(page: Page): Promise<Buffer> {
  await sleep(140);
  const raw = await page.screenshot({ animations: "disabled" });
  return stripPngToCoreChunks(Buffer.from(raw));
}

async function measureComposer(page: Page) {
  return page.evaluate(() => {
    const comp = document.getElementById("commentComposer")!;
    const inp = document.getElementById("commentInput") as HTMLTextAreaElement;
    const btn = document.getElementById("commentAttach")!;
    const stg = document.getElementById("commentStaging")!;
    const compRect = comp.getBoundingClientRect();
    const inpRect = inp.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const stgRect = stg.getBoundingClientRect();
    return {
      compH: Math.round(compRect.height),
      inpH: Math.round(inpRect.height),
      btnH: Math.round(btnRect.height),
      btnCenterY: Math.round(btnRect.top + btnRect.height / 2),
      inpCenterY: Math.round(inpRect.top + inpRect.height / 2),
      stagingHidden: stg.hidden,
      stagingH: Math.round(stgRect.height),
      multiline: comp.dataset.multiline ?? "",
      overflowY: getComputedStyle(inp).overflowY,
      scrollHeight: inp.scrollHeight,
      clientHeight: inp.clientHeight,
    };
  });
}

async function renderGrowthCompareBoard(
  browser: Browser,
  panels: Array<{ badge: string; title: string; detail: string; png: Buffer }>,
): Promise<number> {
  const ctx = await browser.newContext({
    viewport: { width: 1320, height: 1040 },
    screen: { width: 1320, height: 1040 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  try {
    const p = await ctx.newPage();
    const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 1320px;
    height: 1040px;
    background: #F4F6F9;
    color: #161C26;
    font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", sans-serif;
    overflow: hidden;
  }
  .board {
    height: 100%;
    padding: 22px 28px 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
  }
  .head h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: #141A24;
  }
  .head .sub {
    margin: 0;
    font-size: 13px;
    color: #4D596A;
  }
  .grid {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 24px;
  }
  .col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    min-height: 0;
  }
  .cap {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 10px 14px;
    border-radius: 14px;
    background: #FFFFFF;
    border: 1px solid #DCE3EC;
  }
  .cap-top {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .badge {
    display: inline-grid;
    place-items: center;
    min-width: 24px;
    height: 24px;
    padding: 0 7px;
    border-radius: 999px;
    background: #1B4B91;
    color: #FFFFFF;
    font-size: 12px;
    font-weight: 700;
  }
  .title {
    font-size: 14.5px;
    font-weight: 700;
    color: #161C26;
  }
  .detail {
    font-size: 12px;
    color: #4D596A;
    font-variant-numeric: tabular-nums;
  }
  .frame {
    flex: 1;
    min-height: 0;
    aspect-ratio: 393 / 852;
    max-width: 100%;
    border-radius: 22px;
    border: 1px solid #CFD8E3;
    background: #FFFFFF;
    overflow: hidden;
    box-shadow: 0 8px 24px rgb(15 23 42 / 8%);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .frame img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #FFFFFF;
  }
</style>
</head>
<body>
  <div class="board">
    <div class="head">
      <h1>コメント入力欄の段階伸長（1行 → 2〜3行＋添付 → 4行上限）</h1>
      <p class="sub">実画面 393×852（Light / Cobalt）・空欄時は1行カプセル、入力に合わせて最大4行まで自動伸長</p>
    </div>
    <div class="grid">
      ${panels
        .map(
          (item) => `<div class="col">
        <div class="cap">
          <div class="cap-top">
            <span class="badge">${item.badge}</span>
            <span class="title">${item.title}</span>
          </div>
          <div class="detail">${item.detail}</div>
        </div>
        <div class="frame">
          <img src="data:image/png;base64,${item.png.toString("base64")}" alt="${item.title}" />
        </div>
      </div>`,
        )
        .join("\n")}
    </div>
  </div>
</body>
</html>`;
    await p.setContent(html, { waitUntil: "load" });
    await p.waitForFunction(() =>
      Array.from(document.querySelectorAll<HTMLImageElement>("img")).every((img) => img.complete && img.naturalWidth > 0),
    );
    const shot = await saveShot(p, "cm02-comment-growth-3states-compare.png");
    return shot.redPct;
  } finally {
    await ctx.close();
  }
}

/** Crisp synthetic UI card specimen PNG (320×220, zero PII). */
function buildMockupPng(accent: [number, number, number] = [34, 92, 168]): Buffer {
  const w = 320;
  const h = 220;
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
  fill(18, 18, w - 36, h - 36, 255, 255, 255);
  fill(18, 18, w - 36, 42, accent[0], accent[1], accent[2]);
  fill(34, 34, 108, 10, 240, 246, 255);
  fill(34, 76, 170, 12, 30, 38, 52);
  fill(34, 98, 232, 8, 150, 162, 178);
  fill(34, 114, 198, 8, 176, 186, 200);
  fill(34, 138, 116, 44, 234, 240, 248);
  fill(164, 138, 122, 44, 234, 240, 248);
  fill(46, 154, 62, 10, accent[0], accent[1], accent[2]);
  fill(176, 154, 72, 10, 44, 128, 98);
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
      txt("F2", 16, 64, 616, 0.12, 0.15, 0.2, `Section ${num}: Card Comment Attachment Spec`),
      txt("F1", 12, 64, 580, 0.28, 0.32, 0.38, "- Native <label> + full-bleed <input type=file> (44px target)"),
      txt("F1", 12, 64, 554, 0.28, 0.32, 0.38, "- Pre-send thumbnail & chip strip with individual remove"),
      txt("F1", 12, 64, 528, 0.28, 0.32, 0.38, "- History Detail viewer with zero raw filesystem paths"),
      txt("F2", 11, 480, 48, bg[0], bg[1], bg[2], `PAGE 0${num} / 03`),
    ].join("\n");

  const streams = [
    makePage(1, "Comment Media Spec", "Page 1 of 3  |  Unified + Composer", [0.1, 0.26, 0.48]),
    makePage(2, "Bot Handoff Flow", "Page 2 of 3  |  Orca --file & Inbox", [0.08, 0.32, 0.26]),
    makePage(3, "History Detail", "Page 3 of 3  |  Zoom, PDF & Text Preview", [0.24, 0.18, 0.36]),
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

/** Measures WCAG AA contrast, 0px overflow, 44px hit target, and corner geometry inside #drawer. */
async function measureDrawerThemeAudit(page: Page) {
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

    const drawer = document.getElementById("drawer")!;
    const attach = document.getElementById("commentAttach")!;
    const composer = document.getElementById("commentComposer")!;
    const stagedChip = document.querySelector<HTMLElement>("#commentStaging .staged-item:not(.kind-image)")!;
    const stagedName = stagedChip.querySelector<HTMLElement>(".staged-name")!;
    const stagedSize = stagedChip.querySelector<HTMLElement>(".staged-size")!;
    const stagedBadge = stagedChip.querySelector<HTMLElement>(".staged-badge")!;

    const attachRect = attach.getBoundingClientRect();
    const ratioOf = (el: HTMLElement) => {
      const fg = parseColor(getComputedStyle(el).color);
      const bg = effectiveBg(el);
      return Math.round(contrast(composite(fg, bg), bg) * 100) / 100;
    };

    const chipStyle = getComputedStyle(stagedChip);
    const attachStyle = getComputedStyle(attach);
    const compStyle = getComputedStyle(composer);

    return {
      overflowDrawer: drawer.scrollWidth - drawer.clientWidth,
      overflowDoc: document.documentElement.scrollWidth - window.innerWidth,
      attachW: Math.round(attachRect.width),
      attachH: Math.round(attachRect.height),
      attachRatio: ratioOf(attach),
      nameRatio: ratioOf(stagedName),
      sizeRatio: ratioOf(stagedSize),
      badgeRatio: ratioOf(stagedBadge),
      chipRadius: chipStyle.borderRadius,
      attachRadius: attachStyle.borderRadius,
      composerRadius: compStyle.borderRadius,
    };
  });
}

async function run(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  // Remove obsolete Round 1 screenshots so only the 5 Round 2 shots remain.
  for (const f of readdirSync(SHOTS)) {
    if (f.endsWith(".png")) rmSync(join(SHOTS, f), { force: true });
  }
  const tmp = mkdtempSync(join(tmpdir(), "sd-comment-attach-e2e-"));
  const fixtureDir = join(tmp, "fixtures");
  mkdirSync(fixtureDir, { recursive: true });

  const img1Path = join(fixtureDir, "layout-v2.png");
  const img2Path = join(fixtureDir, "secondary-chart.png");
  const pdfPath = join(fixtureDir, "comment-spec.pdf");
  const mdPath = join(fixtureDir, "check-memo.md");

  writeFileSync(img1Path, buildMockupPng([28, 86, 162]));
  writeFileSync(img2Path, buildMockupPng([32, 132, 102]));
  writeFileSync(pdfPath, buildThreePagePdf());
  writeFileSync(
    mdPath,
    "# Comment Checklist\n\n- Confirm 44px native '+' picker\n- XSS payload: <script>window.__xss=1</script>\n- Verify PDF 3-page viewer\n",
    "utf8",
  );

  const botName = "StudioBot";
  const items = [
    {
      number: 41,
      status: "needs-you",
      title: "LP ヒーローセクションの配色調整",
      description: "余白とタイポグラフィの最終バランスを確認してください。",
      doneMeans: "モバイルとデスクトップの両方で承認を得ること",
      owner: { name: botName },
      question: {
        eventId: "evt-cm-41",
        text: "ヒーローの配色案についてコメントまたは承認をお願いします。",
        decisions: [
          {
            question: "ヒーローの配色案はどう進めますか？",
            replies: [
              { label: "この案で進める", detail: "現在の配色と余白をそのまま適用", recommended: true },
              { label: "微調整を依頼", detail: "コメントで修正点を伝える" },
            ],
          },
        ],
      },
    },
    {
      number: 42,
      status: "needs-you",
      title: "添付のみコメントの疎通確認",
      description: "本文が空でも添付ファイルのみで送信できることを確認します。",
      doneMeans: "添付のみコメントが正常に届くこと",
      owner: { name: botName },
      question: {
        eventId: "evt-cm-42",
        text: "スクリーンショットの添付のみ送ってみてください。",
        decisions: [
          {
            question: "どう進めますか？",
            replies: [
              { label: "そのまま進める", recommended: true },
              { label: "差し戻す" },
            ],
          },
        ],
      },
    },
    {
      number: 43,
      status: "needs-you",
      title: "キャンセル時の添付クリアと全テーマ確認",
      description: "全 15 テーマおよび 360px / 393px / 1440px で表示を確認します。",
      doneMeans: "オーバーフロー 0px かつ WCAG AA 準拠であること",
      owner: { name: botName },
      question: {
        eventId: "evt-cm-43",
        text: "テーマ切替時の見た目を確認してください。",
        decisions: [
          {
            question: "問題ありませんか？",
            replies: [
              { label: "問題なし", recommended: true },
              { label: "修正が必要" },
            ],
          },
        ],
      },
    },
  ];
  const activeItems = new Map(items.map((it) => [it.number, it]));
  const sentHandoffs: Array<{ item: number; files: string[]; body: string }> = [];

  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const cmd = args.slice(0, 2).join(" ");
    if (cmd === "bot list") {
      return ok({ bots: [{ id: "studio-1", name: botName, paused: false, chats: { count: 1 } }] });
    }
    if (cmd === "worktree ps" || cmd === "bot work") {
      return ok({ worktrees: [], items: [] });
    }
    if (cmd === "bot item") {
      if (args[2] === "list") {
        const list = [...activeItems.values()];
        return ok({ items: list, counts: { needs_you: list.length } });
      }
      if (args[2] === "show") {
        const num = Number(args[3]);
        const found = items.find((i) => i.number === num);
        return ok({ item: found, events: [] });
      }
    }
    if (cmd === "orchestration send") {
      const itemIdx = args.indexOf("--item");
      const itemNum = itemIdx >= 0 ? Number(args[itemIdx + 1]) : 0;
      const bodyIdx = args.indexOf("--body-file");
      const body = bodyIdx >= 0 && args[bodyIdx + 1] ? readFileSync(args[bodyIdx + 1]!, "utf8") : "";
      const files: string[] = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--file" && args[i + 1]) files.push(args[i + 1]!);
      }
      sentHandoffs.push({ item: itemNum, files, body });
      activeItems.delete(itemNum);
      return ok({ delivered: true });
    }
    throw new Error("unexpected CLI: " + args.join(" "));
  };

  const attDir = join(tmp, "chat-attachments");
  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "orca",
    runner,
    liveEnabled: true,
    demoMode: false,
    ssePollMs: 30_000,
    historyStorePath: join(tmp, "history.json"),
    chatAttachmentsDir: attDir,
    inboxStorePath: null,
    lexiconPath: join(tmp, "LEXICON.md"),
    demoShareEnabled: false,
    publicUrl: null,
    allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });

  const realAttDir = realpathSync(attDir);
  const baseUrl = server.url.origin;
  let browser: Browser | undefined;
  const redReport: Record<string, number> = {};

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });

    // =========================================================================
    // 1. Mobile 393×852 @2x — Full Comment Attachment + History Detail Flow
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
    let alertTriggered = false;
    page.on("dialog", async (d) => {
      alertTriggered = true;
      await d.dismiss();
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });
    page.setDefaultTimeout(10_000);

    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("#card:visible");
    await page.evaluate(() => document.fonts.ready);

    // Open traditional card Comment drawer via bottom dock "コメント"
    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();

    // Verify clean 1-line initial composer (empty state, ~50px total, centered "+", staging hidden)
    const m0 = await measureComposer(page);
    assert(m0.compH <= 58, `initial 1-line composer must be compact (<=58px): ${JSON.stringify(m0)}`);
    assert(m0.inpH <= 48, `initial 1-line textarea must be <=48px: ${JSON.stringify(m0)}`);
    assert.equal(m0.multiline, "false", `initial composer must have data-multiline="false": ${JSON.stringify(m0)}`);
    assert.equal(m0.stagingHidden, true, `staging strip must be hidden when empty: ${JSON.stringify(m0)}`);
    assert.equal(m0.stagingH, 0, `staging strip height must be 0 when empty: ${JSON.stringify(m0)}`);
    assert(
      Math.abs(m0.btnCenterY - m0.inpCenterY) <= 2,
      `+ button and 1-line input must be vertically centered: ${JSON.stringify(m0)}`,
    );

    // Verify native <label> + full-bleed <input type="file"> & exact elementFromPoint hit test (Android APK v0.4.0)
    const attachBox = await page.evaluate(() => {
      const comp = document.getElementById("commentComposer")!.getBoundingClientRect();
      const btn = document.getElementById("commentAttach")!;
      const btnRect = btn.getBoundingClientRect();
      const file = document.getElementById("commentAttachInput") as HTMLInputElement;
      const input = document.getElementById("commentInput")!.getBoundingClientRect();
      const cx = btnRect.left + btnRect.width / 2;
      const cy = btnRect.top + btnRect.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return {
        tag: btn.tagName,
        btnW: Math.round(btnRect.width),
        btnH: Math.round(btnRect.height),
        insideLeft: btnRect.left >= comp.left - 1 && btnRect.right <= input.left + 2,
        hitId: hit?.id ?? "",
        hitInsideAttach: hit ? btn.contains(hit) : false,
        fileDisplay: getComputedStyle(file).display,
        fileHidden: file.hidden,
        fileDisabled: file.disabled,
        fileAccept: file.accept,
        fileMultiple: file.multiple,
      };
    });
    assert.equal(attachBox.tag, "LABEL", `attach control must be native <label>: ${JSON.stringify(attachBox)}`);
    assert(attachBox.btnW >= 44 && attachBox.btnH >= 44, `attach button must be >=44px: ${JSON.stringify(attachBox)}`);
    assert(attachBox.insideLeft, `attach button must sit inside left edge of composer: ${JSON.stringify(attachBox)}`);
    assert.equal(attachBox.hitId, "commentAttachInput", `elementFromPoint must hit native file input: ${JSON.stringify(attachBox)}`);
    assert(attachBox.hitInsideAttach, `elementFromPoint must be inside #commentAttach: ${JSON.stringify(attachBox)}`);
    assert.notEqual(attachBox.fileDisplay, "none", "file input must never be display:none");
    assert.equal(attachBox.fileHidden, false, "file input must not have hidden attribute");
    assert.equal(attachBox.fileDisabled, false, "file input must be enabled");
    assert.equal(attachBox.fileMultiple, true, "file input must allow multiple files");
    assert.equal(attachBox.fileAccept, CHAT_ATTACH_ACCEPT);

    // Capture cm01: clean empty 1-line comment sheet on mobile light (+ keep for 3-state compare)
    const shot1 = await saveShot(page, "cm01-comment-1line-empty-mobile-light.png");
    redReport["cm01-comment-1line-empty-mobile-light.png"] = shot1.redPct;

    // Progressive auto-growth assertions: 1 -> 2 -> 3 -> 4 lines, then capped + scroll at 6 lines
    const commentInput = page.locator('[data-testid="comment-input"]');
    await commentInput.fill("見出しの上下余白を調整して");
    const m1 = await measureComposer(page);
    assert(m1.compH <= 58, `1-line text must remain compact: ${JSON.stringify(m1)}`);
    assert.equal(m1.multiline, "false", `1-line text must keep data-multiline="false": ${JSON.stringify(m1)}`);

    await commentInput.fill("見出しの上下余白を調整して\nモバイルのボタン幅も揃えて");
    const m2 = await measureComposer(page);
    assert(m2.compH > m1.compH + 12, `2 lines must grow taller than 1 line: m1=${m1.compH}, m2=${m2.compH}`);
    assert.equal(m2.multiline, "true", `2 lines must switch to data-multiline="true": ${JSON.stringify(m2)}`);
    assert.equal(m2.overflowY, "hidden", `2 lines must not show scrollbar: ${JSON.stringify(m2)}`);

    await commentInput.fill("見出しの上下余白を調整して\nモバイルのボタン幅も揃えて\n配色はコバルト系で統一希望");
    const m3 = await measureComposer(page);
    assert(m3.compH > m2.compH + 12, `3 lines must grow taller than 2 lines: m2=${m2.compH}, m3=${m3.compH}`);
    assert.equal(m3.overflowY, "hidden", `3 lines must not show scrollbar: ${JSON.stringify(m3)}`);

    const fourLines = [
      "見出しの上下余白を調整して",
      "モバイルのボタン幅も揃えて",
      "配色はコバルト系で統一希望",
      "ライト・ダーク両方で確認希望",
    ].join("\n");
    await commentInput.fill(fourLines);
    const m4 = await measureComposer(page);
    assert(m4.compH > m3.compH + 12, `4 lines must grow taller than 3 lines: m3=${m3.compH}, m4=${m4.compH}`);
    assert.equal(m4.multiline, "true");

    // Capture State 3 (4-line max grown state) for 3-state compare board
    const shot3Buf = await captureCleanPng(page);

    const sixLines = [
      fourLines,
      "5行目からは枠内スクロール",
      "6行目も上限を超えず確認可能",
    ].join("\n");
    await commentInput.fill(sixLines);
    const m6 = await measureComposer(page);
    assert(Math.abs(m6.compH - m4.compH) <= 2, `6 lines must stay capped at 4-line height: m4=${m4.compH}, m6=${m6.compH}`);
    assert.equal(m6.overflowY, "auto", `6 lines must enable internal vertical scroll: ${JSON.stringify(m6)}`);
    assert(m6.scrollHeight > m6.clientHeight + 10, `6 lines must actually be scrollable: ${JSON.stringify(m6)}`);

    // Clearing all text immediately resets composer cleanly back to 1 line
    await commentInput.fill("");
    const mReset = await measureComposer(page);
    assert.equal(mReset.compH, m0.compH, `clearing text must restore initial 1-line height: ${JSON.stringify(mReset)}`);
    assert.equal(mReset.multiline, "false", `clearing text must reset data-multiline="false": ${JSON.stringify(mReset)}`);
    assert.equal(mReset.overflowY, "hidden");

    // Verify unsupported file shows inline error (NEVER window.alert)
    await page.evaluate(() => {
      const file = new File(["<html><body>nope</body></html>"], "evil.html", { type: "text/html" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const drawer = document.getElementById("drawer")!;
      drawer.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector('[data-testid="comment-attach-status"]:not([hidden])');
    assert.equal(alertTriggered, false, "must never call alert() on unsupported file");

    // Tap "+" -> native filechooser fires -> attach 2 PNGs + 3-page PDF + Markdown
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-testid="comment-attach-btn"]').tap(),
    ]);
    assert.equal(chooser.isMultiple(), true, "native filechooser must allow multiple files");
    await chooser.setFiles([img1Path, img2Path, pdfPath, mdPath]);

    // Wait for all 4 staged items to finish uploading (and inline error cleared)
    await page.waitForFunction(() => {
      const items = document.querySelectorAll("#commentStaging .staged-item");
      const statusEl = document.getElementById("commentAttachStatus");
      return (
        items.length === 4 &&
        Array.from(items).every((el) => el.getAttribute("data-uploading") !== "true") &&
        (!statusEl || statusEl.hidden)
      );
    });

    // Verify NO lingering focus ring on "+" button after pointer file selection (change) or cancel
    await sleep(60);
    const afterChangeFocus = await page.evaluate(() => {
      const btn = document.getElementById("commentAttach")!;
      return {
        activeId: document.activeElement?.id ?? "",
        outlineStyle: getComputedStyle(btn).outlineStyle,
      };
    });
    assert.notEqual(
      afterChangeFocus.activeId,
      "commentAttachInput",
      `file input must blur after file selection: ${JSON.stringify(afterChangeFocus)}`,
    );
    assert.equal(
      afterChangeFocus.outlineStyle,
      "none",
      `"+" button must not keep a focus outline after file selection: ${JSON.stringify(afterChangeFocus)}`,
    );

    // Also verify cancel event blurs and leaves zero outline on "+"
    const afterCancelFocus = await page.evaluate(() => {
      const input = document.getElementById("commentAttachInput") as HTMLInputElement;
      const btn = document.getElementById("commentAttach")!;
      input.focus();
      input.dispatchEvent(new Event("cancel"));
      return {
        activeId: document.activeElement?.id ?? "",
        outlineStyle: getComputedStyle(btn).outlineStyle,
      };
    });
    assert.notEqual(
      afterCancelFocus.activeId,
      "commentAttachInput",
      `file input must blur after cancel: ${JSON.stringify(afterCancelFocus)}`,
    );
    assert.equal(
      afterCancelFocus.outlineStyle,
      "none",
      `"+" button must not keep a focus outline after cancel: ${JSON.stringify(afterCancelFocus)}`,
    );

    // Remove the 2nd image via individual "x" button -> 3 staged items remain (PNG + PDF + MD)
    await page.locator("#commentStaging .staged-item").nth(1).locator('[data-testid="staged-remove"]').tap();
    await page.waitForFunction(() => document.querySelectorAll("#commentStaging .staged-item").length === 3);

    // Fill 2-line comment text -> capture State 2 (Light) for 3-state compare & cm03 (Dark)
    await commentInput.fill("添付のモックと仕様PDFに沿って\n余白とボタン幅を調整してください。");
    const mMid = await measureComposer(page);
    assert(mMid.compH > m0.compH + 12 && mMid.compH < m4.compH, `2-3 line state must sit cleanly between 1 and 4 lines: ${JSON.stringify(mMid)}`);
    assert.equal(mMid.multiline, "true");
    const shot2Buf = await captureCleanPng(page);

    redReport["cm02-comment-growth-3states-compare.png"] = await renderGrowthCompareBoard(browser, [
      {
        badge: "①",
        title: "初期状態（1行・未入力）",
        detail: `入力バー高さ ${m0.compH}px・＋中央揃え・添付ストリップ非表示`,
        png: shot1.buf,
      },
      {
        badge: "②",
        title: "2〜3行入力＋添付あり",
        detail: `入力バー高さ ${mMid.compH}px・画像/PDF/MD 添付＋段階伸長`,
        png: shot2Buf,
      },
      {
        badge: "③",
        title: "4行上限まで伸長",
        detail: `入力バー高さ ${m4.compH}px・4行で上限キャップ（5行目〜枠内スクロール）`,
        png: shot3Buf,
      },
    ]);

    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "cobalt", mode: "dark" });
    });
    await sleep(160);
    redReport["cm03-comment-attach-mobile-dark.png"] = (await saveShot(page, "cm03-comment-attach-mobile-dark.png")).redPct;

    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "cobalt", mode: "light" });
    });
    await sleep(120);

    // Send comment & flush immediately via "今すぐ送る"
    await page.locator('[data-testid="comment-send-btn"]').tap();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });
    await page.waitForSelector('[data-testid="undo-toast"]:not([hidden])');
    await sleep(380); // wait past 350ms accidental-tap guard
    await page.locator('[data-testid="send-now-btn"]').tap();
    await page.waitForSelector('[data-testid="undo-toast"]', { state: "hidden" });

    // Confirm canonical paths are confined to Orca --file flags
    assert.equal(sentHandoffs.length, 1, "first comment must be dispatched to Orca");
    assert.equal(sentHandoffs[0]!.item, 41);
    assert.equal(sentHandoffs[0]!.files.length, 3, "Orca must receive 3 --file paths");
    assert(sentHandoffs[0]!.files.every((f) => f.startsWith(realAttDir)), "all --file paths must reside in chat-attachments");
    assert(sentHandoffs[0]!.body.includes("[添付ファイル]"), "handoff body must include [添付ファイル] block");
    assert(!sentHandoffs[0]!.body.includes(tmp) && !sentHandoffs[0]!.body.includes(realAttDir) && !sentHandoffs[0]!.body.includes("chat-attachments"), "Orca --body-file must omit storage paths");

    // Open History Sheet -> open detail for comment #41
    await page.locator("#openQueue").tap();
    await page.locator("#mobileHistory:visible").tap();
    await page.waitForSelector('[data-testid="history-sheet"]:visible');
    await page.locator('#historyList .hist-row-btn').first().tap();
    await page.waitForSelector('[data-testid="history-detail-attachments"]:visible');

    // Wait for image thumb + PDF page-1 thumb to finish loading
    await page.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('#historyDetailBody [data-testid="history-detail-attachments"] img'));
      return imgs.length >= 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    });

    // Verify ZERO raw local paths in History Detail UI
    const detailText = await page.locator("#historyDetailBody").innerText();
    assert(!detailText.includes(tmp), "tmp path must never appear in History Detail");
    assert(!detailText.includes("chat-attachments"), "storage dir must never appear in History Detail");
    assert(!detailText.includes("/Users/"), "home path must never appear in History Detail");
    assert(!detailText.includes("[添付ファイル]"), "wire marker must never appear in History Detail");

    // Capture cm04-comment-history-detail-light.png
    redReport["cm04-comment-history-detail-light.png"] = (await saveShot(page, "cm04-comment-history-detail-light.png")).redPct;

    // 1) Tap image thumbnail -> fullscreen zoom viewer -> close returns to History Detail
    await page.locator('#historyDetailBody [data-testid="chat-att-image"]').first().tap();
    await page.waitForSelector("#fs:not([hidden])");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame img");
      return !!img && img.complete && img.naturalWidth > 0;
    });
    assert.equal(await page.locator("#fsComment").isHidden(), true, "card comment pill hidden for history attachment viewer");
    await page.locator('[data-testid="fs-close-btn"]').tap();
    await page.waitForSelector("#fs", { state: "hidden" });
    await page.waitForSelector('[data-testid="history-detail-view"]:visible');

    // 2) Tap PDF chip -> fullscreen PDF viewer (3 pages) -> flip pages -> close returns to History Detail
    await page.locator('#historyDetailBody [data-testid="chat-att-pdf"]').first().tap();
    await page.waitForSelector("#fs:not([hidden])");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
      return !!img && img.complete && img.naturalWidth > 0 && document.getElementById("fsPdfPage")?.textContent?.trim() === "1 / 3 ページ";
    });
    await page.locator('[data-testid="fs-pdf-next"]').tap();
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "2 / 3 ページ");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "3 / 3 ページ");
    await page.locator('[data-testid="fs-close-btn"]').tap();
    await page.waitForSelector("#fs", { state: "hidden" });
    await page.waitForSelector('[data-testid="history-detail-view"]:visible');

    // 3) Tap Markdown chip -> XSS-safe plain-text preview -> Escape closes preview first
    await page.locator('#historyDetailBody [data-testid="chat-att-text"]').first().tap();
    await page.waitForSelector('[data-testid="history-text-preview"]:not([hidden])');
    await page.waitForFunction(() =>
      (document.getElementById("historyTextBody")?.textContent ?? "").includes("<script>window.__xss=1</script>"),
    );
    const xssFired = await page.evaluate(() => (window as Window & { __xss?: number }).__xss);
    assert.equal(xssFired, undefined, "XSS script inside Markdown attachment must NEVER execute");
    const dlHref = await page.locator('[data-testid="history-text-download"]').getAttribute("href");
    assert(/^\/api\/comment\/attachment\/[0-9a-f]{32}$/.test(dlHref ?? ""), `download href invalid: ${dlHref}`);

    // Escape closes text preview FIRST while keeping #historySheet open
    await page.keyboard.press("Escape");
    await page.waitForSelector('[data-testid="history-text-preview"]', { state: "hidden" });
    await page.waitForSelector('[data-testid="history-detail-view"]:visible');

    // Close history sheet
    await page.locator('[data-testid="history-detail-close"]').tap();
    await page.waitForSelector('[data-testid="history-sheet"]', { state: "hidden" });

    // =========================================================================
    // 2. Attachments-Only Send (via Clipboard Paste) on Card #42 + Draft Restoration on Card #43
    // =========================================================================
    await page.waitForSelector("#card:visible");
    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    const mCard2 = await measureComposer(page);
    assert(mCard2.compH <= 58 && mCard2.multiline === "false", `fresh card drawer must reopen at 1-line height: ${JSON.stringify(mCard2)}`);
    assert.equal(await page.locator('[data-testid="comment-send-btn"]').isDisabled(), true, "empty comment send must start disabled");

    const img2B64 = readFileSync(img2Path).toString("base64");
    await page.evaluate((b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], "pasted-shot.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      document.getElementById("commentInput")!.dispatchEvent(ev);
    }, img2B64);

    await page.waitForFunction(() => {
      const items = document.querySelectorAll("#commentStaging .staged-item");
      const send = document.getElementById("commentSend") as HTMLButtonElement;
      return items.length === 1 && items[0]!.getAttribute("data-uploading") !== "true" && !send.disabled;
    });
    assert.equal(await page.locator('[data-testid="comment-input"]').inputValue(), "", "textarea stays empty for attachment-only send");

    await page.locator('[data-testid="comment-send-btn"]').tap();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });
    await page.waitForSelector('[data-testid="undo-toast"]:not([hidden])');
    await sleep(380);
    await page.locator('[data-testid="send-now-btn"]').tap();
    await page.waitForSelector('[data-testid="undo-toast"]', { state: "hidden" });

    assert.equal(sentHandoffs.length, 2, "attachments-only comment must be dispatched");
    assert.equal(sentHandoffs[1]!.item, 42);
    assert(sentHandoffs[1]!.body.includes("添付ファイル 1 件を送信しました"), "fallback text must appear in attachments-only body");

    // Card #43: Close retains the same card’s staged attachment + Quick-chip memo save/reopen/clear resets to 1 line
    await page.waitForSelector("#card:visible");
    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    const [chooserCancel] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-testid="comment-attach-btn"]').tap(),
    ]);
    await chooserCancel.setFiles([mdPath]);
    await page.waitForFunction(() => document.querySelectorAll("#commentStaging .staged-item").length === 1);
    await page.locator('[data-testid="comment-close-btn"]').tap();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });

    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    const restored = page.locator("#commentStaging .staged-item");
    assert.equal(await restored.count(), 1, "reopening the same card must retain its staged attachment");
    await page.locator("#commentStaging .staged-item:not([data-uploading])").waitFor();
    assert.equal(await restored.locator(".staged-name").textContent(), "check-memo.md");
    // Memos accept text only. Remove the restored file explicitly before testing memo save.
    await restored.locator('[data-testid="staged-remove"]').tap();
    assert.equal(await restored.count(), 0);

    // Quick-chip + Save Memo -> Reopen expands cleanly -> emptying and saving it resets back to 1 line
    await page.locator('[data-testid="quick-chip-0"]').tap();
    await commentInput.fill("ヒーロー余白を広めに調整\nダークモードも確認してください");
    await page.locator('[data-testid="note-save-btn"]').tap();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });

    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    const mSaved = await measureComposer(page);
    assert(mSaved.compH > m0.compH + 12, `reopening saved multi-line memo must auto-grow: ${JSON.stringify(mSaved)}`);
    assert.equal(mSaved.multiline, "true");

    // The same button says what it will do, in both languages, and nothing around it moves (#817).
    const memo = () => page.evaluate(() => {
      const save = document.getElementById("noteSave") as HTMLButtonElement;
      const row = [...save.parentElement!.children].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect());
      const composer = document.querySelector("#drawer .dr-composer")!.getBoundingClientRect();
      return {
        words: [save.textContent, save.getAttribute("aria-label")],
        // Counted from the bottom of the composer: the composer itself grows and shrinks with its text.
        row: row.map((r) => [Math.round(r.top - composer.bottom), Math.round(r.height)]).join(" / "),
      };
    });
    const switchTo = (lang: string) => page.evaluate((l) => document.querySelector<HTMLElement>(`[data-lang-opt="${l}"]`)!.click(), lang);
    const WORDS = {
      ja: { save: ["メモとして添える", "決定に添えるメモとして保存"], remove: ["メモを外す", "保存済みのメモを外す"] },
      en: { save: ["Attach as note", "Save as a note attached to the decision"], remove: ["Remove note", "Remove saved note"] },
    };
    for (const width of [390, 393]) for (const lang of ["ja", "en"] as const) {
      await page.setViewportSize({ width, height: 852 });
      await switchTo(lang);
      const { save, remove } = WORDS[lang];
      await commentInput.fill("x");
      const still = await memo();
      assert.deepEqual(still.words, save);
      const is = async (want: string[], after: string) => {
        const now = await memo();
        assert.deepEqual(now.words, want, `${lang} after ${after}`);
        assert.equal(now.row, still.row, `${width}px ${lang}: the buttons stay where they are after ${after}`);
      };
      await commentInput.fill("");
      await is(remove, "emptying");
      await commentInput.fill("a");
      await is(save, "one letter");
      await commentInput.fill(" \n ");
      await is(remove, "spaces alone");
      await page.locator('[data-testid="quick-chip-0"]').tap();
      await is(save, "a quick reply");
      await page.locator('[data-testid="quick-chip-0"]').tap();
      await commentInput.fill("");
      await is(remove, "taking it out");
      await switchTo(lang === "ja" ? "en" : "ja");
      assert.deepEqual((await memo()).words, WORDS[lang === "ja" ? "en" : "ja"].remove);
      await switchTo(lang);
      await is(remove, "the other language and back");
      await page.locator("#drawer .dr-attach-input").setInputFiles(mdPath);
      await page.locator("#commentStaging .staged-item:not([data-uploading])").waitFor();
      assert.deepEqual((await memo()).words, save);
      assert(await page.locator("#noteSave").isDisabled(), "a memo takes no file");
      await page.locator('#commentStaging [data-testid="staged-remove"]').tap();
      await is(remove, "a file, added and removed");
    }
    await switchTo("ja");
    await page.setViewportSize({ width: 393, height: 852 });

    await commentInput.fill("");
    assert.equal(await page.locator('[data-testid="note-save-btn"]').textContent(), "メモを外す");
    await page.locator('[data-testid="note-save-btn"]').tap();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });
    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    const mCleared = await measureComposer(page);
    assert.equal(mCleared.compH, m0.compH, `clearing memo and reopening must return to 1-line height: ${JSON.stringify(mCleared)}`);
    assert.equal(mCleared.multiline, "false");

    await page.locator('[data-testid="comment-close-btn"]').tap();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });

    // =========================================================================
    // 3. All 15 Themes (16 Variants) Audit @ 393px + Compact 360px Overflow Check
    // =========================================================================
    const themeTargets: Array<{ label: string; url: string; id: string }> = [
      { label: "standard-light", url: `${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, id: "standard" },
      { label: "standard-dark", url: `${baseUrl}/?theme=standard&scheme=cobalt&mode=dark`, id: "standard" },
      ...designs
        .filter((d) => d.id !== "standard")
        .map((d) => ({ label: d.id, url: `${baseUrl}/?theme=${d.id}`, id: d.id })),
    ];

    for (const target of themeTargets) {
      await page.goto(target.url, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await page.waitForSelector("#card:visible");
      await page.locator('[data-testid="dock-comment-btn"]').tap();
      await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
      const [c] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.locator('[data-testid="comment-attach-btn"]').tap(),
      ]);
      await c.setFiles([img1Path, mdPath]);
      await page.waitForFunction(() => {
        const items = document.querySelectorAll("#commentStaging .staged-item");
        return items.length === 2 && Array.from(items).every((el) => el.getAttribute("data-uploading") !== "true");
      });
      const audit = await measureDrawerThemeAudit(page);
      assert(audit.overflowDrawer <= 1 && audit.overflowDoc <= 1, `${target.label}: horizontal overflow ${JSON.stringify(audit)}`);
      assert(audit.attachW >= 44 && audit.attachH >= 44, `${target.label}: 44px target failed ${JSON.stringify(audit)}`);
      assert(audit.attachRatio >= 4.5, `${target.label}: attach icon WCAG AA failed ${JSON.stringify(audit)}`);
      assert(audit.nameRatio >= 4.5, `${target.label}: staged name WCAG AA failed ${JSON.stringify(audit)}`);
      assert(audit.sizeRatio >= 4.5, `${target.label}: staged size WCAG AA failed ${JSON.stringify(audit)}`);
      assert(audit.badgeRatio >= 4.5, `${target.label}: staged badge WCAG AA failed ${JSON.stringify(audit)}`);
      if (target.id === "eight") {
        assert.equal(audit.chipRadius, "0px", `8-Bit chip radius must stay sharp: ${JSON.stringify(audit)}`);
        assert.equal(audit.attachRadius, "0px", `8-Bit attach radius must stay sharp: ${JSON.stringify(audit)}`);
        assert.equal(audit.composerRadius, "0px", `8-Bit composer radius must stay sharp: ${JSON.stringify(audit)}`);
      }
      if (target.id === "terminal") {
        assert.equal(audit.chipRadius, "0px", `Terminal chip radius must stay sharp (0px): ${JSON.stringify(audit)}`);
        assert.equal(audit.attachRadius, "0px", `Terminal attach radius must stay sharp (0px): ${JSON.stringify(audit)}`);
        assert.equal(audit.composerRadius, "0px", `Terminal composer radius must stay sharp (0px): ${JSON.stringify(audit)}`);
      }
    }

    // Also verify 360px narrow mobile width has 0px overflow
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    const [c360] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-testid="comment-attach-btn"]').tap(),
    ]);
    await c360.setFiles([img1Path, pdfPath, mdPath]);
    await page.waitForFunction(() => document.querySelectorAll("#commentStaging .staged-item").length === 3);
    const audit360 = await measureDrawerThemeAudit(page);
    assert(audit360.overflowDrawer <= 1 && audit360.overflowDoc <= 1, `360px overflow: ${JSON.stringify(audit360)}`);

    assert.deepEqual(errors, [], `mobile errors: ${errors.join(" | ")}`);
    await mCtx.close();

    // =========================================================================
    // 4. Desktop 1440×900 @2x Light — 1-line Initial + Drag & Drop + Growth + cm05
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
    await dPage.locator('[data-testid="dock-comment-btn"]').click();
    await dPage.locator('[data-testid="comment-drawer"]:visible').waitFor();

    const dEmpty = await measureComposer(dPage);
    assert(dEmpty.compH <= 58 && dEmpty.multiline === "false", `desktop initial 1-line check failed: ${JSON.stringify(dEmpty)}`);

    // Keyboard navigation (Shift+Tab from textarea -> #commentAttachInput) shows :focus-visible outline
    await dPage.locator('[data-testid="comment-input"]').focus();
    await dPage.keyboard.press("Shift+Tab");
    const kbFocus = await dPage.evaluate(() => {
      const btn = document.getElementById("commentAttach")!;
      const st = getComputedStyle(btn);
      return {
        activeId: document.activeElement?.id ?? "",
        outlineStyle: st.outlineStyle,
        outlineWidth: st.outlineWidth,
      };
    });
    assert.equal(kbFocus.activeId, "commentAttachInput", `Shift+Tab from input should focus #commentAttachInput: ${JSON.stringify(kbFocus)}`);
    assert.equal(kbFocus.outlineStyle, "solid", `keyboard :focus-visible should still show accessible outline: ${JSON.stringify(kbFocus)}`);
    assert.equal(kbFocus.outlineWidth, "2px", `keyboard :focus-visible outline width: ${JSON.stringify(kbFocus)}`);
    await dPage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // Desktop click on "+" -> select file -> verify no lingering ring remains
    const [dChooser] = await Promise.all([
      dPage.waitForEvent("filechooser"),
      dPage.locator('[data-testid="comment-attach-btn"]').click(),
    ]);
    await dChooser.setFiles([]);
    await sleep(60);
    const dAfterClick = await dPage.evaluate(() => ({
      activeId: document.activeElement?.id ?? "",
      outlineStyle: getComputedStyle(document.getElementById("commentAttach")!).outlineStyle,
    }));
    assert.notEqual(dAfterClick.activeId, "commentAttachInput", `desktop file input must blur after picker closes: ${JSON.stringify(dAfterClick)}`);
    assert.equal(dAfterClick.outlineStyle, "none", `desktop "+" must not keep a ring after mouse picker closes: ${JSON.stringify(dAfterClick)}`);

    // Drag & drop PNG + PDF + MD onto #drawer
    const imgB64 = readFileSync(img1Path).toString("base64");
    const pdfB64 = readFileSync(pdfPath).toString("base64");
    const mdB64 = readFileSync(mdPath).toString("base64");
    await dPage.evaluate(
      ({ imgB64, pdfB64, mdB64 }) => {
        const toBytes = (b64: string) => {
          const bin = atob(b64);
          const u = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          return u;
        };
        const dt = new DataTransfer();
        dt.items.add(new File([toBytes(imgB64)], "layout-v2.png", { type: "image/png" }));
        dt.items.add(new File([toBytes(pdfB64)], "comment-spec.pdf", { type: "application/pdf" }));
        dt.items.add(new File([toBytes(mdB64)], "check-memo.md", { type: "text/markdown" }));
        const drawer = document.getElementById("drawer")!;
        drawer.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
        drawer.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
      },
      { imgB64, pdfB64, mdB64 },
    );

    await dPage.waitForFunction(() => {
      const items = document.querySelectorAll("#commentStaging .staged-item");
      return items.length === 3 && Array.from(items).every((el) => el.getAttribute("data-uploading") !== "true");
    });
    await dPage.locator('[data-testid="comment-input"]').fill("デスクトップからもドラッグ＆ドロップで資料を添付できます。\n入力に合わせて4行まで自動で広がります。");
    const dGrown = await measureComposer(dPage);
    assert(dGrown.compH > dEmpty.compH + 12 && dGrown.multiline === "true", `desktop auto-grow failed: ${JSON.stringify(dGrown)}`);
    const dAudit = await measureDrawerThemeAudit(dPage);
    assert(dAudit.overflowDrawer <= 1 && dAudit.overflowDoc <= 1, `1440px overflow: ${JSON.stringify(dAudit)}`);
    redReport["cm05-comment-attach-desktop-light.png"] = (await saveShot(dPage, "cm05-comment-attach-desktop-light.png")).redPct;

    assert.deepEqual(dErrors, [], `desktop errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    for (const file of [
      "cm01-comment-1line-empty-mobile-light.png",
      "cm02-comment-growth-3states-compare.png",
      "cm03-comment-attach-mobile-dark.png",
      "cm04-comment-history-detail-light.png",
      "cm05-comment-attach-desktop-light.png",
    ]) {
      const p = join(SHOTS, file);
      assert(existsSync(p), `missing shot ${file}`);
    }

    console.log("Comment attachments Round 2 E2E passed! Audited 16 theme variants (360/393/1440px) & captured 5 @2x PNGs:");
    console.log("Signal-Red %:", JSON.stringify(redReport));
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
