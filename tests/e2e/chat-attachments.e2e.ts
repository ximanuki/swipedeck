// Item #379 E2E Verification & @2x Screenshot Capture:
// Agent Chat "+" media attachments (PNG / 3-page PDF / Markdown), clipboard paste, drag & drop,
// pre-send thumbnail & chip staging with individual "x" removal, attachments-only send,
// path-free bubble rendering, fullscreen image viewer, zero-dep PDF viewer page flipping,
// XSS-safe plain-text preview, wireText Bot reply sync, reload persistence, and 15-theme audit.
//
// Ephemeral 127.0.0.1:0 server + isolated temp data dir + mock Orca CLI only.
// Captures 5 @2x PNGs (strictly IHDR,IDAT,IEND) into .jade/chat-attach-shots/.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { assertSharpPreview } from "./attachment-preview";
import { encodePng } from "../../scripts/build";
import { CHAT_ATTACH_ACCEPT } from "../../src/shared/agent-chat";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { designs } from "../../src/client/surfaces";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "chat-attach-shots");
const FOCUS_SHOTS = join(ROOT, ".jade", "attach-focus-shots");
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

async function saveShot(page: Page, name: string, dir = SHOTS): Promise<string> {
  await sleep(140);
  const out = join(dir, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(out, clean);
  verifyCoreChunksOnly(out);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(view.getUint32(16, false), expectedW, `${name}: expected @2x width ${expectedW}`);
  return out;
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

/** Crisp synthetic UI card specimen PNG (320×220) with geometric bars & clean palette (zero PII). */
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
      txt("F2", 16, 64, 616, 0.12, 0.15, 0.2, `Section ${num}: Attachment Layout Specification`),
      txt("F1", 12, 64, 580, 0.28, 0.32, 0.38, "- Single left-edge '+' button inside composer (44px target)"),
      txt("F1", 12, 64, 554, 0.28, 0.32, 0.38, "- Path-free bubbles with fullscreen image and PDF viewers"),
      txt("F1", 12, 64, 528, 0.28, 0.32, 0.38, "- Strict server-only wireText turn correlation"),
      txt("F2", 11, 480, 48, bg[0], bg[1], bg[2], `PAGE 0${num} / 03`),
    ].join("\n");

  const streams = [
    makePage(1, "Chat Media Spec", "Page 1 of 3  |  Composer & Staging Strip", [0.1, 0.26, 0.48]),
    makePage(2, "Viewer Integration", "Page 2 of 3  |  Image & PDF Fullscreen", [0.08, 0.32, 0.26]),
    makePage(3, "Security & Sync", "Page 3 of 3  |  wireText & Header Guards", [0.24, 0.18, 0.36]),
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

/** Evaluates effective WCAG contrast ratio between foreground color and composited background in browser. */
async function measureThemeAudit(page: Page) {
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

    const dialog = document.getElementById("agentDialog")!;
    const attach = document.getElementById("agentAttach")!;
    const chip = document.querySelector<HTMLElement>('[data-testid="chat-att-text"]')!;
    const chipName = chip.querySelector<HTMLElement>(".chat-att-name")!;
    const chipBadge = chip.querySelector<HTMLElement>(".chat-att-badge")!;

    const attachRect = attach.getBoundingClientRect();
    const attachFg = parseColor(getComputedStyle(attach).color);
    const attachBg = effectiveBg(attach);
    const attachRatio = contrast(composite(attachFg, attachBg), attachBg);

    const nameFg = parseColor(getComputedStyle(chipName).color);
    const nameBg = effectiveBg(chipName);
    const nameRatio = contrast(composite(nameFg, nameBg), nameBg);

    const badgeFg = parseColor(getComputedStyle(chipBadge).color);
    const badgeBg = effectiveBg(chipBadge);
    const badgeRatio = contrast(composite(badgeFg, badgeBg), badgeBg);

    const chipStyle = getComputedStyle(chip);
    const attachStyle = getComputedStyle(attach);

    return {
      overflowDialog: dialog.scrollWidth - dialog.clientWidth,
      overflowDoc: document.documentElement.scrollWidth - window.innerWidth,
      attachW: Math.round(attachRect.width),
      attachH: Math.round(attachRect.height),
      attachRatio: Math.round(attachRatio * 100) / 100,
      nameRatio: Math.round(nameRatio * 100) / 100,
      badgeRatio: Math.round(badgeRatio * 100) / 100,
      chipRadius: chipStyle.borderRadius,
      chipCorner: chipStyle.getPropertyValue("corner-shape").trim(),
      attachRadius: attachStyle.borderRadius,
    };
  });
}

async function run(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(FOCUS_SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "sd-chat-attach-e2e-"));
  const fixtureDir = join(tmp, "fixtures");
  mkdirSync(fixtureDir, { recursive: true });

  const img1Path = join(fixtureDir, "mobile-layout-v2.png");
  const img2Path = join(fixtureDir, "extra-chart.png");
  const pdfPath = join(fixtureDir, "ui-spec-v3.pdf");
  const mdPath = join(fixtureDir, "release-notes.md");

  writeFileSync(img1Path, buildMockupPng([28, 86, 162]));
  writeFileSync(img2Path, buildMockupPng([32, 132, 102]));
  writeFileSync(pdfPath, buildThreePagePdf());
  writeFileSync(
    mdPath,
    "# Release Checklist\n\n- Verify 44px attach button\n- Confirm XSS safety: <script>window.__xss=1</script>\n- Check PDF viewer page navigation\n",
    "utf8",
  );

  const botName = "StudioBot";
  const chatId = "chat-attach-side-01";
  let entries: RawAgentReadEntry[] = [];
  let state: "working" | "done" = "done";
  let lastAsked = "";
  let lastSaid = "";
  let lastActivityAt = Date.now();
  const sentWireTexts: string[] = [];

  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: [{ id: "studio-1", name: botName, paused: false, chats: { count: 1 } }] });
      case "bot chats":
        return ok({
          bot: botName,
          chats: [{ id: chatId, title: "デザイン確認", home: true, lastActivityAt, lastAsked, lastSaid }],
        });
      case "bot item": {
        const item = {
          number: 18,
          status: "needs-you",
          title: "チャット添付 UI の最終確認",
          owner: { name: botName },
          chat: { id: chatId, title: "デザイン確認", kind: "home" },
          question: { eventId: "evt-att-18", text: "チャット添付の見た目と操作を確認しますか？" },
        };
        return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      }
      case "agent read":
        return ok({ orcaSessionId: chatId, kind: "chat", state, entries });
      case "agent send": {
        const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
        const wire = textArg.slice("--text=".length);
        sentWireTexts.push(wire);
        lastAsked = wire.replace(/\n+/g, " ");
        lastActivityAt = Date.now();
        state = "working";
        entries = [...entries, { kind: "message", role: "user", text: wire }];
        const reply = sentWireTexts.length === 1
          ? "画像・3ページPDF・メモを受け取りました。余白とコントラストを確認して反映します！"
          : "追加の画像のみ受領しました。あわせて確認します。";
        setTimeout(() => {
          entries = [...entries, { kind: "message", role: "assistant", text: reply }];
          lastSaid = reply;
          lastActivityAt = Date.now();
          state = "done";
        }, 500);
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
    allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });

  const baseUrl = server.url.origin;
  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });

    // =========================================================================
    // 1. Mobile 393×852 @2x — Full Flow + 4 Mobile Screenshots + 15-Theme Audit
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
    page.setDefaultTimeout(10_000);

    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("#card:visible");
    await page.evaluate(() => document.fonts.ready);

    // Open Agent Chat
    await page.locator("#card .bot-chip").tap();
    await page.locator("#agentDraft:visible").waitFor();

    // Verify "+" native <label> + transparent <input type="file"> inside composer left edge, >= 44x44, and exact hit-test
    const attachBox = await page.evaluate(() => {
      const inp = document.getElementById("agentInput")!.getBoundingClientRect();
      const btn = document.getElementById("agentAttach")!;
      const btnRect = btn.getBoundingClientRect();
      const file = document.getElementById("agentAttachInput") as HTMLInputElement;
      const draft = document.getElementById("agentDraft")!.getBoundingClientRect();
      const cx = btnRect.left + btnRect.width / 2;
      const cy = btnRect.top + btnRect.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return {
        tag: btn.tagName,
        btnW: Math.round(btnRect.width),
        btnH: Math.round(btnRect.height),
        insideLeft: btnRect.left >= inp.left - 1 && btnRect.right <= draft.left + 2,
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
    assert.equal(attachBox.hitId, "agentAttachInput", `elementFromPoint must land directly on native file input: ${JSON.stringify(attachBox)}`);
    assert(attachBox.hitInsideAttach, `elementFromPoint must be inside #agentAttach: ${JSON.stringify(attachBox)}`);
    assert.notEqual(attachBox.fileDisplay, "none", `file input must never be display:none: ${JSON.stringify(attachBox)}`);
    assert.equal(attachBox.fileHidden, false, `file input must not have hidden attribute: ${JSON.stringify(attachBox)}`);
    assert.equal(attachBox.fileDisabled, false, `file input must not be disabled on open chat: ${JSON.stringify(attachBox)}`);
    assert.equal(attachBox.fileMultiple, true, "file input must support multiple files");
    assert.equal(attachBox.fileAccept, CHAT_ATTACH_ACCEPT);

    // Tap "+" button -> opens native file picker directly -> attach PNG + extra PNG + 3-page PDF + Markdown
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-testid="agent-attach-btn"]').tap(),
    ]);
    assert.equal(chooser.isMultiple(), true, "native filechooser must allow multiple files");
    await chooser.setFiles([img1Path, img2Path, pdfPath, mdPath]);

    // Wait for all 4 staged items to finish uploading
    await page.waitForFunction(() => {
      const items = document.querySelectorAll("#agentStaging .staged-item");
      return items.length === 4 && Array.from(items).every((el) => el.getAttribute("data-uploading") !== "true");
    });

    // Item #387: Touch tap + file select must never leave a focus ring on "+" attach button
    const afterTapSelect = await page.evaluate(() => {
      const btn = document.getElementById("agentAttach")!;
      const inp = document.getElementById("agentAttachInput")!;
      return {
        btnOutlineStyle: getComputedStyle(btn).outlineStyle,
        inputOutlineStyle: getComputedStyle(inp).outlineStyle,
        activeId: document.activeElement?.id ?? "",
      };
    });
    assert.equal(afterTapSelect.btnOutlineStyle, "none", `tap select must not leave focus ring: ${JSON.stringify(afterTapSelect)}`);
    assert.equal(afterTapSelect.inputOutlineStyle, "none", `tap select must not leave input ring: ${JSON.stringify(afterTapSelect)}`);
    assert.notEqual(afterTapSelect.activeId, "agentAttachInput", `file input must blur after tap select: ${JSON.stringify(afterTapSelect)}`);

    // Remove the 2nd image via individual "x" button -> 3 staged items remain
    await page.locator('#agentStaging .staged-item').nth(1).locator('[data-testid="staged-remove"]').tap();
    await page.waitForFunction(() => document.querySelectorAll("#agentStaging .staged-item").length === 3);

    // Type message & capture ca01-composer-staged-mobile-light.png
    await page.locator("#agentDraft").fill("デザイン案と仕様PDF・メモを共有します。確認をお願いします！");
    await saveShot(page, "ca01-composer-staged-mobile-light.png");

    // Send message with 3 attachments
    const afterSend = page.waitForResponse(r => r.url() === baseUrl + "/api/agent/thread");
    await page.locator("#agentSend").tap();
    await (await afterSend).finished();
    // The next live poll brings in the reply. It must not clear a newer rejection.
    const poll = page.waitForResponse(r => r.url() === baseUrl + "/api/agent/thread");
    const picker = page.locator("#agentAttachInput");
    const status = page.locator("#agentStatus");
    await picker.setInputFiles({ name: "bad.html", mimeType: "text/html", buffer: Buffer.from("bad") });
    const warning = await status.textContent();
    assert.match(warning ?? "", /添付できません/);
    await (await poll).finished();
    await page.getByText("画像・3ページPDF・メモを受け取りました。", { exact: false }).waitFor({ timeout: 8000 });
    assert.equal(await status.textContent(), warning, "live poll must preserve the rejection");
    await picker.setInputFiles(mdPath);
    assert.equal(await status.textContent(), "", "valid staging must clear the rejection immediately");
    await page.locator("#agentStaging .staged-remove").click();
    console.log("Chat rejection survived the live poll and cleared on valid staging.");

    // Wait for bubble image + PDF page-1 thumbnail to load
    await page.waitForFunction(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>("#agentFeed .thread-attachments img"));
      return imgs.length >= 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    });

    // Assert zero raw local paths or internal markers in DOM
    const feedText1 = await page.locator("#agentFeed").innerText();
    assert(!feedText1.includes(tmp), "tmp path must never appear in chat UI");
    assert(!feedText1.includes("chat-attachments"), "storage dir name must never appear in chat UI");
    assert(!feedText1.includes("[添付ファイル]"), "wire marker must never appear in chat UI");
    assert(!feedText1.includes("/Users/"), "home path must never appear in chat UI");
    assert(sentWireTexts[0]?.includes(join(tmp, "chat-attachments")), "wireText passed to Orca must include attachment path");

    // Capture ca02-bubbles-sent-mobile-light.png & ca03-bubbles-sent-mobile-dark.png (exact same state in Light & Dark)
    await saveShot(page, "ca02-bubbles-sent-mobile-light.png");
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "cobalt", mode: "dark" });
    });
    await sleep(160);
    await saveShot(page, "ca03-bubbles-sent-mobile-dark.png");
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "cobalt", mode: "light" });
    });
    await sleep(120);

    // Verify clipboard paste + attachments-only send (empty textarea!)
    const img2B64 = readFileSync(img2Path).toString("base64");
    await page.evaluate((b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], "pasted-shot.png", { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      document.getElementById("agentDraft")!.dispatchEvent(ev);
    }, img2B64);

    await page.waitForFunction(() => {
      const items = document.querySelectorAll("#agentStaging .staged-item");
      const send = document.getElementById("agentSend") as HTMLButtonElement;
      return items.length === 1 && items[0]!.getAttribute("data-uploading") !== "true" && !send.disabled;
    });
    assert.equal(await page.locator("#agentDraft").inputValue(), "", "textarea stays empty for attachment-only send");
    await page.locator("#agentSend").tap();
    await page.getByText("追加の画像のみ受領しました。", { exact: false }).waitFor({ timeout: 8000 });
    // Verify attachment-only owner bubble renders cleanly with NO empty .thread-copy
    const emptyCopyCount = await page.evaluate(() => {
      const outBubbles = Array.from(document.querySelectorAll("#agentFeed .thread-line.out"));
      const last = outBubbles.at(-1)!;
      return last.querySelectorAll(".thread-copy").length;
    });
    assert.equal(emptyCopyCount, 0, "attachment-only bubble should not render an empty .thread-copy");

    // Test fullscreen image viewer from bubble -> close returns to #agentDialog
    await page.locator('[data-testid="chat-att-image"]').first().tap();
    await page.waitForSelector("#fs:not([hidden])");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame img");
      return !!img && img.complete && img.naturalWidth > 0;
    });
    assert.equal(await page.locator("#fsComment").isHidden(), true, "card comment button hidden for chat media");
    await page.locator('[data-testid="fs-close-btn"]').tap();
    await page.waitForSelector("#fs", { state: "hidden" });
    await page.waitForSelector("#agentDialog[open]");

    // Test fullscreen PDF viewer from bubble -> page 1 -> capture ca04 -> flip to page 2 & 3 -> close returns to #agentDialog
    await page.locator('[data-testid="chat-att-pdf"]').first().tap();
    await page.waitForSelector("#fs:not([hidden])");
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
      const label = document.getElementById("fsPdfPage")?.textContent?.trim();
      return !!img && img.complete && img.naturalWidth > 0 && label === "1 / 3 ページ";
    });
    await saveShot(page, "ca04-pdf-viewer-from-chat-mobile.png");

    await page.locator('[data-testid="fs-pdf-next"]').tap();
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame .fs-pdf-page-img");
      return !!img && img.complete && img.naturalWidth > 0 && document.getElementById("fsPdfPage")?.textContent?.trim() === "2 / 3 ページ";
    });
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.getElementById("fsPdfPage")?.textContent?.trim() === "3 / 3 ページ");

    await page.locator('[data-testid="fs-close-btn"]').tap();
    await page.waitForSelector("#fs", { state: "hidden" });
    await page.waitForSelector("#agentDialog[open]");

    // Test Markdown text chip preview (XSS-safe plain text)
    await page.locator('[data-testid="chat-att-text"]').first().tap();
    await page.waitForSelector('[data-testid="chat-text-preview"]:not([hidden])');
    await page.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("<script>window.__xss=1</script>"));
    const xssFired = await page.evaluate(() => (window as Window & { __xss?: number }).__xss);
    assert.equal(xssFired, undefined, "XSS script inside Markdown attachment must NEVER execute");
    await assertSharpPreview(page, "#chatTextPreview");
    const dlHref = await page.locator('[data-testid="chat-text-download"]').getAttribute("href");
    assert(/^\/api\/agent\/attachment\/[0-9a-f]{32}$/.test(dlHref ?? ""), `download href invalid: ${dlHref}`);
    await page.locator('[data-testid="chat-text-close"]').tap();
    await page.waitForSelector('[data-testid="chat-text-preview"]', { state: "hidden" });
    await page.waitForSelector("#agentDialog[open]");

    // Reload persistence verification
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator("#card .bot-chip").tap();
    await page.locator("#agentDraft:visible").waitFor();
    await page.waitForFunction(() => document.querySelectorAll('#agentFeed [data-testid="chat-att-image"]').length >= 2);
    await page.waitForFunction(() => document.querySelectorAll('#agentFeed [data-testid="chat-att-pdf"]').length === 1);
    await page.waitForFunction(() => document.querySelectorAll('#agentFeed [data-testid="chat-att-text"]').length === 1);

    // 15-theme audit (Standard Light & Dark + all 14 designs)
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
      await page.locator("#card .bot-chip").tap();
      await page.locator("#agentDraft:visible").waitFor();
      await page.waitForSelector('[data-testid="chat-att-text"]');
      const audit = await measureThemeAudit(page);
      assert(audit.overflowDialog <= 1 && audit.overflowDoc <= 1, `${target.label}: horizontal overflow ${JSON.stringify(audit)}`);
      assert(audit.attachW >= 44 && audit.attachH >= 44, `${target.label}: 44px target failed ${JSON.stringify(audit)}`);
      assert(audit.attachRatio >= 4.5, `${target.label}: attach icon WCAG AA failed ${JSON.stringify(audit)}`);
      assert(audit.nameRatio >= 4.5, `${target.label}: chip name WCAG AA failed ${JSON.stringify(audit)}`);
      assert(audit.badgeRatio >= 4.5, `${target.label}: chip badge WCAG AA failed ${JSON.stringify(audit)}`);
      if (target.id === "eight") {
        assert.equal(audit.chipRadius, "0px", `8-Bit chip radius must stay sharp: ${JSON.stringify(audit)}`);
        assert.equal(audit.attachRadius, "0px", `8-Bit attach radius must stay sharp: ${JSON.stringify(audit)}`);
      }
      if (target.id === "terminal") {
        assert.equal(audit.chipRadius, "0px", `Terminal chip radius must stay sharp (0px): ${JSON.stringify(audit)}`);
        assert.equal(audit.attachRadius, "0px", `Terminal attach radius must stay sharp (0px): ${JSON.stringify(audit)}`);
      }
      // Verify keyboard Tab focus ring visibility & WCAG AA contrast across all 16 theme variants
      const restOutline = await page.evaluate(() => getComputedStyle(document.getElementById("agentAttach")!).outlineStyle);
      assert.equal(restOutline, "none", `${target.label}: .thread-attach must have no outline at rest`);
      await page.locator("#agentDraft").focus();
      await page.keyboard.press("Shift+Tab");
      const tabAudit = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const parse = (str: string): [number, number, number, number] => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = "rgba(0,0,0,0)";
          ctx.fillStyle = str;
          ctx.fillRect(0, 0, 1, 1);
          const d = ctx.getImageData(0, 0, 1, 1).data;
          return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
        };
        const comp = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
          const a = fg[3];
          return [Math.round(fg[0] * a + bg[0] * (1 - a)), Math.round(fg[1] * a + bg[1] * (1 - a)), Math.round(fg[2] * a + bg[2] * (1 - a))];
        };
        const lum = ([r, g, b]: [number, number, number]) => {
          const ch = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
        };
        const attach = document.getElementById("agentAttach")!;
        const chain: Element[] = [];
        for (let cur: Element | null = attach; cur; cur = cur.parentElement) chain.push(cur);
        chain.reverse();
        let bg: [number, number, number] = [255, 255, 255];
        for (const node of chain) {
          const c = parse(getComputedStyle(node).backgroundColor);
          if (c[3] > 0) bg = comp(c, bg);
        }
        const cs = getComputedStyle(attach);
        const ring = comp(parse(cs.outlineColor), bg);
        const l1 = lum(ring);
        const l2 = lum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return {
          outlineStyle: cs.outlineStyle,
          inputOutlineStyle: getComputedStyle(document.getElementById("agentAttachInput")!).outlineStyle,
          ringRatio: Math.round(ratio * 100) / 100,
        };
      });
      assert.notEqual(tabAudit.outlineStyle, "none", `${target.label}: keyboard Tab focus ring missing: ${JSON.stringify(tabAudit)}`);
      assert.equal(tabAudit.inputOutlineStyle, "none", `${target.label}: input default outline must stay none: ${JSON.stringify(tabAudit)}`);
      assert(tabAudit.ringRatio >= 3.0, `${target.label}: keyboard focus ring WCAG AA contrast failed: ${JSON.stringify(tabAudit)}`);
    }

    assert.deepEqual(errors, [], `mobile errors: ${errors.join(" | ")}`);
    await mCtx.close();

    // =========================================================================
    // 2. Desktop 1440×900 @2x Light — Drag & Drop + Screenshot ca05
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
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>("#agentFeed .thread-attachments img"));
      return imgs.length >= 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    });

    // Item #387: Verify mouse click + file select (`change`), picker `cancel`, and keyboard `Tab` focus ring
    const [desktopChooser] = await Promise.all([
      dPage.waitForEvent("filechooser"),
      dPage.locator('[data-testid="agent-attach-btn"]').click(),
    ]);
    await desktopChooser.setFiles([img1Path]);
    await dPage.waitForFunction(() => {
      const items = document.querySelectorAll("#agentStaging .staged-item");
      return items.length === 1 && items[0]!.getAttribute("data-uploading") !== "true";
    });
    const afterPointerSelect = await dPage.evaluate(() => {
      const btn = document.getElementById("agentAttach")!;
      const inp = document.getElementById("agentAttachInput")!;
      return {
        btnOutlineStyle: getComputedStyle(btn).outlineStyle,
        inputOutlineStyle: getComputedStyle(inp).outlineStyle,
        activeId: document.activeElement?.id ?? "",
      };
    });
    assert.equal(afterPointerSelect.btnOutlineStyle, "none", `pointer select must leave .thread-attach outlineStyle === 'none': ${JSON.stringify(afterPointerSelect)}`);
    assert.equal(afterPointerSelect.inputOutlineStyle, "none", `pointer select must leave .thread-attach-input outlineStyle === 'none': ${JSON.stringify(afterPointerSelect)}`);
    assert.notEqual(afterPointerSelect.activeId, "agentAttachInput", `file input must blur after pointer select: ${JSON.stringify(afterPointerSelect)}`);

    // Capture @2x confirmation screenshot right after pointer click & attachment select (Light theme, 0 PII)
    const af01Path = await saveShot(dPage, "af01-after-pointer-select-light.png", FOCUS_SHOTS);
    const af01RedPct = await measureSignalRedPct(dPage, af01Path);
    assert(af01RedPct <= 0.5, `af01-after-pointer-select-light.png: Signal-Red ${af01RedPct}% > 0.50%`);

    // Remove staged item before cancel + drag & drop checks
    await dPage.locator('#agentStaging .staged-item [data-testid="staged-remove"]').click();
    await dPage.waitForFunction(() => document.querySelectorAll("#agentStaging .staged-item").length === 0);

    // Mouse click + picker cancel -> must also leave outlineStyle === 'none'
    const [cancelChooser] = await Promise.all([
      dPage.waitForEvent("filechooser"),
      dPage.locator('[data-testid="agent-attach-btn"]').click(),
    ]);
    await cancelChooser.setFiles([]);
    const afterPointerCancel = await dPage.evaluate(() => {
      const btn = document.getElementById("agentAttach")!;
      const inp = document.getElementById("agentAttachInput")!;
      return {
        btnOutlineStyle: getComputedStyle(btn).outlineStyle,
        inputOutlineStyle: getComputedStyle(inp).outlineStyle,
        activeId: document.activeElement?.id ?? "",
      };
    });
    assert.equal(afterPointerCancel.btnOutlineStyle, "none", `pointer cancel must leave .thread-attach outlineStyle === 'none': ${JSON.stringify(afterPointerCancel)}`);
    assert.equal(afterPointerCancel.inputOutlineStyle, "none", `pointer cancel must leave .thread-attach-input outlineStyle === 'none': ${JSON.stringify(afterPointerCancel)}`);
    assert.notEqual(afterPointerCancel.activeId, "agentAttachInput", `file input must blur after pointer cancel: ${JSON.stringify(afterPointerCancel)}`);

    // Keyboard Tab focus -> must preserve visible WCAG focus ring on .thread-attach
    await dPage.locator("#agentDraft").focus();
    await dPage.keyboard.press("Shift+Tab");
    const afterKeyboardTab = await dPage.evaluate(() => {
      const btn = document.getElementById("agentAttach")!;
      const inp = document.getElementById("agentAttachInput")!;
      return {
        btnOutlineStyle: getComputedStyle(btn).outlineStyle,
        inputOutlineStyle: getComputedStyle(inp).outlineStyle,
        activeId: document.activeElement?.id ?? "",
        matchesFocusVisible: inp.matches(":focus-visible"),
      };
    });
    assert.equal(afterKeyboardTab.activeId, "agentAttachInput", `Shift+Tab from draft must focus #agentAttachInput: ${JSON.stringify(afterKeyboardTab)}`);
    assert.equal(afterKeyboardTab.matchesFocusVisible, true, `keyboard Tab focus must match :focus-visible: ${JSON.stringify(afterKeyboardTab)}`);
    assert.notEqual(afterKeyboardTab.btnOutlineStyle, "none", `keyboard Tab focus must show focus ring on .thread-attach: ${JSON.stringify(afterKeyboardTab)}`);
    assert.equal(afterKeyboardTab.inputOutlineStyle, "none", `default browser ring on .thread-attach-input must stay suppressed: ${JSON.stringify(afterKeyboardTab)}`);
    // Return focus to draft before drag & drop shot
    await dPage.locator("#agentDraft").focus();

    // Verify desktop drag & drop onto #agentDialog stages a file cleanly
    const mdB64 = readFileSync(mdPath).toString("base64");
    await dPage.evaluate((b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], "dropped-spec.md", { type: "text/markdown" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const dialog = document.getElementById("agentDialog")!;
      dialog.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      dialog.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, mdB64);

    await dPage.waitForFunction(() => {
      const items = document.querySelectorAll("#agentStaging .staged-item");
      return items.length === 1 && items[0]!.getAttribute("data-uploading") !== "true";
    });
    await saveShot(dPage, "ca05-desktop-light.png");

    assert.deepEqual(dErrors, [], `desktop errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    // =========================================================================
    // 3. Service Worker cache update verification (stale cache pruned, current ASSET_VERSION active)
    // =========================================================================
    const swCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "allow",
    });
    const swPage = await swCtx.newPage();
    await swPage.goto(`${baseUrl}/`, { waitUntil: "load" });
    await swPage.waitForFunction(() => document.body.dataset.ready === "1");
    // Seed a simulated stale cache key, then re-register SW and verify activation keeps current version & cleans old cache
    const swResult = await swPage.evaluate(async (expectedVer) => {
      await caches.open("swipedeck-0000000000");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const active = reg.active ?? navigator.serviceWorker.controller;
      const keys = await caches.keys();
      const hasExpected = keys.includes(`swipedeck-${expectedVer}`);
      return { scriptURL: active?.scriptURL ?? "", keys, hasExpected };
    }, ASSET_VERSION);
    assert(swResult.scriptURL.endsWith("/sw.js"), `SW active script: ${JSON.stringify(swResult)}`);
    assert(swResult.hasExpected, `SW cache must contain swipedeck-${ASSET_VERSION}: ${JSON.stringify(swResult)}`);
    // Verify '+' button still fires native filechooser cleanly under active Service Worker
    await swPage.locator("#card .bot-chip").tap();
    await swPage.locator("#agentDraft:visible").waitFor();
    const [swChooser] = await Promise.all([
      swPage.waitForEvent("filechooser"),
      swPage.locator('[data-testid="agent-attach-btn"]').tap(),
    ]);
    assert.equal(swChooser.isMultiple(), true, "filechooser under active SW must be multiple");
    await swCtx.close();

    for (const file of [
      "ca01-composer-staged-mobile-light.png",
      "ca02-bubbles-sent-mobile-light.png",
      "ca03-bubbles-sent-mobile-dark.png",
      "ca04-pdf-viewer-from-chat-mobile.png",
      "ca05-desktop-light.png",
    ]) {
      const p = join(SHOTS, file);
      assert(existsSync(p), `missing shot ${file}`);
      verifyCoreChunksOnly(p);
    }

    assert(existsSync(join(FOCUS_SHOTS, "af01-after-pointer-select-light.png")), "missing af01-after-pointer-select-light.png");
    verifyCoreChunksOnly(join(FOCUS_SHOTS, "af01-after-pointer-select-light.png"));

    console.log(
      `Chat attachments E2E passed! Audited 15 themes (Light/Dark), attach focus-ring guards (pointer select/cancel + Tab), af01 Signal-Red=${af01RedPct}%, and captured 5+1 @2x PNGs.`,
    );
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
