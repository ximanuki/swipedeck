// Item #384 E2E Verification & @2x Screenshot Capture:
// Traditional card "Comment" sheet ("#drawer") "+" media attachments (PNG / 3-page PDF / Markdown),
// Android APK v0.4.0 native <label> + full-bleed <input type="file"> elementFromPoint & filechooser,
// pre-send staging strip with individual "x" removal, inline error (no alert), PC paste & drag-drop,
// attachments-only send, cancel queue clear, Orca --file + wire-path handoff, History Detail (#372)
// image zoom + zero-dep PDF viewer + XSS-safe text preview + Escape priority, and 15-theme audit
// across 360px / 393px / 1440px.
//
// Ephemeral 127.0.0.1:0 server + isolated temp data dir + mock Orca CLI only.
// Captures 4 @2x PNGs (strictly IHDR,IDAT,IEND) into .jade/comment-attach-shots/.

import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium, type Browser, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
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
  if (!found) throw new Error("Set SWIPEDECK_CHROME to your Chrome/Chromium executable.");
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

async function saveShot(page: Page, name: string): Promise<{ path: string; redPct: number }> {
  await sleep(140);
  const out = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(out, clean);
  const redPct = verifyCoreChunksAndRedBudget(out);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(view.getUint32(16, false), expectedW, `${name}: expected @2x width ${expectedW}`);
  return { path: out, redPct };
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
    assert.equal(attachBox.fileAccept, "image/*,application/pdf,text/plain,.md,.json");

    // Verify unsupported file shows inline error (NEVER window.alert)
    await page.evaluate(() => {
      const file = new File(["<svg/>"], "evil.svg", { type: "image/svg+xml" });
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

    // Remove the 2nd image via individual "x" button -> 3 staged items remain (PNG + PDF + MD)
    await page.locator("#commentStaging .staged-item").nth(1).locator('[data-testid="staged-remove"]').tap();
    await page.waitForFunction(() => document.querySelectorAll("#commentStaging .staged-item").length === 3);

    // Fill comment text and capture cm01 (Light) & cm02 (Dark)
    await page.locator('[data-testid="comment-input"]').fill("添付のモックと仕様PDF・メモに沿って余白を調整してください。");
    redReport["cm01-comment-attach-mobile-light.png"] = (await saveShot(page, "cm01-comment-attach-mobile-light.png")).redPct;

    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "cobalt", mode: "dark" });
    });
    await sleep(160);
    redReport["cm02-comment-attach-mobile-dark.png"] = (await saveShot(page, "cm02-comment-attach-mobile-dark.png")).redPct;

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

    // Confirm server delivered --file flags + canonical wire paths to Orca
    assert.equal(sentHandoffs.length, 1, "first comment must be dispatched to Orca");
    assert.equal(sentHandoffs[0]!.item, 41);
    assert.equal(sentHandoffs[0]!.files.length, 3, "Orca must receive 3 --file paths");
    assert(sentHandoffs[0]!.files.every((f) => f.startsWith(realAttDir)), "all --file paths must reside in chat-attachments");
    assert(sentHandoffs[0]!.body.includes("[添付ファイル]"), "handoff body must include [添付ファイル] block");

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

    // Capture cm03-comment-history-detail-light.png
    redReport["cm03-comment-history-detail-light.png"] = (await saveShot(page, "cm03-comment-history-detail-light.png")).redPct;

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
    // 2. Attachments-Only Send (via Clipboard Paste) on Card #42 + Cancel Clear on Card #43
    // =========================================================================
    await page.waitForSelector("#card:visible");
    await page.locator('[data-testid="dock-comment-btn"]').tap();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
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

    // Card #43: Cancel clears staged attachments cleanly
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
    const afterCancelCount = await page.locator("#commentStaging .staged-item").count();
    assert.equal(afterCancelCount, 0, "cancel/close must clear the staged attachment queue");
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
        assert.equal(audit.chipRadius, "2px", `Terminal chip radius must stay sharp: ${JSON.stringify(audit)}`);
        assert.equal(audit.attachRadius, "2px", `Terminal attach radius must stay sharp: ${JSON.stringify(audit)}`);
        assert.equal(audit.composerRadius, "2px", `Terminal composer radius must stay sharp: ${JSON.stringify(audit)}`);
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
    // 4. Desktop 1440×900 @2x Light — Drag & Drop + cm04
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
    await dPage.locator('[data-testid="comment-input"]').fill("デスクトップからもドラッグ＆ドロップで資料を添付できます。");
    const dAudit = await measureDrawerThemeAudit(dPage);
    assert(dAudit.overflowDrawer <= 1 && dAudit.overflowDoc <= 1, `1440px overflow: ${JSON.stringify(dAudit)}`);
    redReport["cm04-comment-attach-desktop-light.png"] = (await saveShot(dPage, "cm04-comment-attach-desktop-light.png")).redPct;

    assert.deepEqual(dErrors, [], `desktop errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    for (const file of [
      "cm01-comment-attach-mobile-light.png",
      "cm02-comment-attach-mobile-dark.png",
      "cm03-comment-history-detail-light.png",
      "cm04-comment-attach-desktop-light.png",
    ]) {
      const p = join(SHOTS, file);
      assert(existsSync(p), `missing shot ${file}`);
    }

    console.log("Comment attachments E2E passed! Audited 16 theme variants (360/393/1440px) & captured 4 @2x PNGs:");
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
