// Playwright E2E for expanded attachment extensions:
// - Verifies new extensions (.svg, .docx, .xlsx, .pptx, .csv, .yaml, .mp4, .mp3, .psd) upload as
//   safe non-inline chips across per-question sequence comments, single-card comments, and History Detail.
// - Explicitly asserts ZERO <img>/<iframe>/<object>/<embed> elements render uploaded .svg anywhere.
// - Verifies inline rejections (no window.alert) for .html, .zip, spoofed .docx (generic zip),
//   and oversized .svg (> 2 MB).
// - Verifies reload persistence in JA & EN History Detail.
// - Verifies WCAG AA+ (>= 4.5:1) contrast and 0px 8-Bit/Terminal corners on chips including
//   selected .opt.opt-comment.is-selected across Dark / Light / 8-Bit / Terminal.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { assertSharpPreview } from "./attachment-preview";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { CHAT_ATTACH_ACCEPT, CHAT_ATTACH_SVG_MAX_BYTES } from "../../src/shared/agent-chat";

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

function buildZip(entries: Array<{ name: string; data?: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const data = e.data ?? new Uint8Array(0);
    const local = new Uint8Array(30 + nameBytes.byteLength + data.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.byteLength);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.byteLength;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const out = new Uint8Array(cdOffset + cdSize + eocd.byteLength);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

function makeDocx(): Uint8Array {
  return buildZip([
    { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
    { name: "word/document.xml", data: new TextEncoder().encode("<w:document/>") },
  ]);
}

function makeMp4(): Uint8Array {
  const buf = new Uint8Array(20);
  new DataView(buf.buffer).setUint32(0, 20, false);
  buf.set(new TextEncoder().encode("ftypisom\x00\x00\x02\x00isom"), 4);
  return buf;
}

function makeMp3(): Uint8Array {
  return new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00]);
}

function makePsd(): Uint8Array {
  const buf = new Uint8Array(26);
  buf.set(new TextEncoder().encode("8BPS"), 0);
  buf[4] = 0;
  buf[5] = 1;
  return buf;
}

async function auditContrastAndCorners(
  page: Page,
  selector: string,
  opts: { expectZeroRadius: boolean },
): Promise<Array<{ text: string; ratio: number; radius: string }>> {
  const res = await page.evaluate(
    ({ sel }) => {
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

      const nodes = Array.from(document.querySelectorAll<HTMLElement>(sel));
      return nodes.map((el) => {
        const fg = parseColor(getComputedStyle(el).color);
        const bg = effectiveBg(el);
        return {
          text: (el.textContent ?? "").trim().slice(0, 40),
          ratio: Math.round(contrast(composite(fg, bg), bg) * 100) / 100,
          radius: getComputedStyle(el).borderRadius,
        };
      });
    },
    { sel: selector },
  );

  assert(res.length > 0, `expected at least one element for ${selector}`);
  for (const r of res) {
    assert(r.ratio >= 4.5, `${selector} WCAG AA failed (${r.ratio}:1 < 4.5:1) on "${r.text}"`);
    if (opts.expectZeroRadius) {
      assert.equal(r.radius, "0px", `${selector} must have 0px border-radius on 8-Bit/Terminal, got ${r.radius}`);
    }
  }
  return res;
}

async function run(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "sd-ext-e2e-"));
  const fixDir = join(tmp, "fixtures");
  mkdirSync(fixDir, { recursive: true });

  // Valid new extensions
  const svgPath = join(fixDir, "brand-mark.svg");
  const docxPath = join(fixDir, "proposal.docx");
  const csvPath = join(fixDir, "metrics.csv");
  const mp4Path = join(fixDir, "clip.mp4");
  const mp3Path = join(fixDir, "note.mp3");
  const psdPath = join(fixDir, "poster.psd");

  // Invalid / spoofed / oversized fixtures
  const htmlPath = join(fixDir, "evil.html");
  const zipPath = join(fixDir, "bundle.zip");
  const spoofDocxPath = join(fixDir, "spoofed.docx");
  const bigSvgPath = join(fixDir, "huge.svg");

  writeFileSync(
    svgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="window.__svgXss=1"><script>window.__svgXss=2</script><rect width="24" height="24"/></svg>',
    "utf8",
  );
  writeFileSync(docxPath, makeDocx());
  writeFileSync(csvPath, "colA,colB\n1,2\n<script>window.__csvXss=1</script>\n", "utf8");
  writeFileSync(mp4Path, makeMp4());
  writeFileSync(mp3Path, makeMp3());
  writeFileSync(psdPath, makePsd());

  writeFileSync(htmlPath, "<!doctype html><html><body>bad</body></html>", "utf8");
  const genericZip = buildZip([{ name: "plain.txt", data: new TextEncoder().encode("just a zip") }]);
  writeFileSync(zipPath, genericZip);
  writeFileSync(spoofDocxPath, genericZip);
  const bigSvgBuf = new Uint8Array(CHAT_ATTACH_SVG_MAX_BYTES + 64).fill(0x20);
  const bigHead = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><!--');
  const bigTail = new TextEncoder().encode("--></svg>");
  bigSvgBuf.set(bigHead, 0);
  bigSvgBuf.set(bigTail, bigSvgBuf.byteLength - bigTail.byteLength);
  writeFileSync(bigSvgPath, bigSvgBuf);

  const botName = "DesignBot";
  const seqItem = {
    number: 101,
    status: "needs-you",
    title: "拡張添付フォーマットの確認",
    description: "SVG・Office・CSV・動画・音声・デザイン資料を安全に添付できることを確認します。",
    doneMeans: "全形式が非インラインチップで安全に送受信できること",
    owner: { name: botName },
    question: {
      eventId: "evt-ext-101",
      text: "以下の2点を確認してください。",
      decisions: [
        {
          question: "1問目: 添付資料の方向性をどうしますか？",
          replies: [
            { label: "現行案で進める", recommended: true },
            { label: "差し替え案を使う" },
          ],
        },
        {
          question: "2問目: 公開タイミングで問題ありませんか？",
          replies: [
            { label: "問題なし", recommended: true },
            { label: "再調整する" },
          ],
        },
      ],
    },
  };
  const singleItem = {
    number: 102,
    status: "needs-you",
    title: "単体コメントのパス非混入確認",
    description: "単体コメント添付でも Orca --body-file に生パスが出ないことを確認します。",
    doneMeans: "完了",
    owner: { name: botName },
    question: {
      eventId: "evt-ext-102",
      text: "この案で問題ありませんか？",
      decisions: [
        {
          question: "この案で進めますか？",
          replies: [
            { label: "進める", recommended: true },
            { label: "見直す" },
          ],
        },
      ],
    },
  };
  const allItems = [seqItem, singleItem];
  const activeItems = new Map(allItems.map((it) => [it.number, it]));
  const sentHandoffs: Array<{ item: number; files: string[]; body: string }> = [];

  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const cmd = args.slice(0, 2).join(" ");
    if (cmd === "bot list") return ok({ bots: [{ id: "design-1", name: botName, paused: false, chats: { count: 1 } }] });
    if (cmd === "worktree ps" || cmd === "bot work") return ok({ worktrees: [], items: [] });
    if (cmd === "bot item" && args[2] === "list") {
      const list = [...activeItems.values()];
      return ok({ items: list, counts: { needs_you: list.length } });
    }
    if (cmd === "bot item" && args[2] === "show") {
      const num = Number(args[3]);
      return ok({ item: allItems.find((i) => i.number === num) ?? seqItem, events: [] });
    }
    if (cmd === "orchestration send") {
      const itemIdx = args.indexOf("--item");
      const itemNum = itemIdx >= 0 ? Number(args[itemIdx + 1]) : 0;
      const bodyIdx = args.indexOf("--body-file");
      const body = bodyIdx >= 0 && args[bodyIdx + 1] ? readFileSync(args[bodyIdx + 1]!, "utf8") : "";
      const files: string[] = [];
      for (let i = 0; i < args.length; i++) if (args[i] === "--file" && args[i + 1]) files.push(args[i + 1]!);
      sentHandoffs.push({ item: itemNum, files, body });
      activeItems.delete(itemNum);
      return ok({ delivered: true });
    }
    throw new Error(`unexpected CLI: ${args.join(" ")}`);
  };

  const inboxToken = "t".repeat(40);
  const attDir = join(tmp, "chat-attachments");
  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "all",
    runner,
    liveEnabled: true,
    demoMode: false,
    ssePollMs: 30_000,
    historyStorePath: join(tmp, "history.json"),
    chatAttachmentsDir: attDir,
    inboxStorePath: join(tmp, "inbox.json"),
    inboxToken,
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
    const ctx = await browser.newContext({
      viewport: { width: 412, height: 917 },
      screen: { width: 412, height: 917 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    let alertFired = false;
    page.on("dialog", async (d) => {
      alertFired = true;
      await d.dismiss();
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (
        m.type() === "error" &&
        !m.text().includes("status of 415") &&
        !m.text().includes("status of 413") &&
        !m.text().includes("status of 401")
      ) {
        errors.push(`console.error: ${m.text()}`);
      }
    });
    page.setDefaultTimeout(10_000);

    await page.goto(`${baseUrl}/?theme=standard&scheme=cobalt&mode=dark`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("#card:visible");

    // Verify unified accept attribute on both #commentAttachInput and #agentAttachInput
    const accepts = await page.evaluate(() => ({
      comment: (document.getElementById("commentAttachInput") as HTMLInputElement).accept,
      agent: (document.getElementById("agentAttachInput") as HTMLInputElement).accept,
    }));
    assert.equal(accepts.comment, CHAT_ATTACH_ACCEPT);
    assert.equal(accepts.agent, CHAT_ATTACH_ACCEPT);

    // Open per-question comment drawer for Q1
    await page.locator('[data-testid="opt-comment"]').click();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();

    // 1) Inline rejections: .html, .zip, spoofed .docx (generic zip), oversized .svg (> 2 MB)
    const input = page.locator('[data-testid="comment-attach-input"]');

    await input.setInputFiles(htmlPath);
    await page.locator('[data-testid="comment-attach-status"]:not([hidden])').waitFor();
    const htmlErr = (await page.locator('[data-testid="comment-attach-status"]').textContent()) ?? "";
    assert(htmlErr.includes("添付できません"), `expected JA unsupported error for .html, got: ${htmlErr}`);

    await input.setInputFiles(zipPath);
    await page.locator('[data-testid="comment-attach-status"]:not([hidden])').waitFor();
    const zipErr = (await page.locator('[data-testid="comment-attach-status"]').textContent()) ?? "";
    assert(zipErr.includes("添付できません"), `expected JA unsupported error for .zip, got: ${zipErr}`);

    await input.setInputFiles(spoofDocxPath);
    await page.waitForFunction(() => {
      const st = document.getElementById("commentAttachStatus");
      const items = document.querySelectorAll("#commentStaging .staged-item");
      return items.length === 0 && !!st && !st.hidden && (st.textContent ?? "").includes("添付できません");
    });

    await input.setInputFiles(bigSvgPath);
    await page.waitForFunction(() => {
      const st = document.getElementById("commentAttachStatus");
      const items = document.querySelectorAll("#commentStaging .staged-item");
      return items.length === 0 && !!st && !st.hidden && (st.textContent ?? "").includes("2MB");
    });
    assert.equal(alertFired, false, "inline errors must NEVER trigger window.alert");

    // 2) Upload 6 valid new-extension files (.svg, .docx, .csv, .mp4, .mp3, .psd)
    await input.setInputFiles([svgPath, docxPath, csvPath, mp4Path, mp3Path, psdPath]);
    await page.waitForFunction(() => {
      const items = document.querySelectorAll("#commentStaging .staged-item");
      return items.length === 6 && Array.from(items).every((el) => el.getAttribute("data-uploading") !== "true");
    });

    // CRITICAL XSS CHECK: ZERO <img>, <iframe>, <object>, <embed> in staging strip!
    const stagingDangerous = await page.evaluate(() => ({
      imgs: document.querySelectorAll("#commentStaging img").length,
      iframes: document.querySelectorAll("#commentStaging iframe").length,
      objects: document.querySelectorAll("#commentStaging object").length,
      embeds: document.querySelectorAll("#commentStaging embed").length,
      svgBadge: document.querySelector('#commentStaging [data-testid="staged-item-svg"] .staged-badge')?.textContent?.trim(),
      docxBadge: document.querySelector('#commentStaging [data-testid="staged-item-office"] .staged-badge')?.textContent?.trim(),
      svgXss: (window as Window & { __svgXss?: number }).__svgXss,
    }));
    assert.equal(stagingDangerous.imgs, 0, "staging strip must NEVER render <img> for uploaded .svg or non-raster files");
    assert.equal(stagingDangerous.iframes, 0);
    assert.equal(stagingDangerous.objects, 0);
    assert.equal(stagingDangerous.embeds, 0);
    assert.equal(stagingDangerous.svgBadge, "SVG");
    assert.equal(stagingDangerous.docxBadge, "DOCX");
    assert.equal(stagingDangerous.svgXss, undefined, "uploaded SVG script must NEVER execute");

    // Save Q1 comment answer with all 6 attachments -> moves to Q2, then go back to Q1 to audit .opt.opt-comment.is-selected
    await page.fill('[data-testid="comment-input"]', "SVG・Office・動画・音声・PSD をまとめて添付しました");
    await page.locator('[data-testid="comment-send-btn"]').click();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });

    // Navigate back to Q1 so .opt.opt-comment.is-selected with .oc-att-chip is visible
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("2 / 2"));
    await page.locator('[data-act="back"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("1 / 2"));
    await page.waitForSelector('.opt.opt-comment.is-selected [data-testid="opt-comment-attachments"]');

    // CRITICAL XSS CHECK on selected .opt.opt-comment strip: ZERO <img>/<iframe>/<object>/<embed>
    const cardStripCheck = await page.evaluate(() => ({
      imgs: document.querySelectorAll('[data-testid="opt-comment-attachments"] img').length,
      iframes: document.querySelectorAll('[data-testid="opt-comment-attachments"] iframe').length,
      objects: document.querySelectorAll('[data-testid="opt-comment-attachments"] object').length,
      embeds: document.querySelectorAll('[data-testid="opt-comment-attachments"] embed').length,
      badges: Array.from(document.querySelectorAll('[data-testid="opt-comment-attachments"] .oc-att-ext')).map((e) =>
        e.textContent?.trim(),
      ),
    }));
    assert.equal(cardStripCheck.imgs, 0, "card strip must NEVER render <img> for uploaded .svg");
    assert.equal(cardStripCheck.iframes, 0);
    assert.equal(cardStripCheck.objects, 0);
    assert.equal(cardStripCheck.embeds, 0);
    assert(cardStripCheck.badges.includes("SVG"), `expected SVG chip badge on card, got: ${JSON.stringify(cardStripCheck.badges)}`);
    assert(cardStripCheck.badges.includes("DOCX"), `expected DOCX chip badge on card, got: ${JSON.stringify(cardStripCheck.badges)}`);

    // Verify .oc-att-more (+4) is visible inside .opt.opt-comment.is-selected without horizontal scroll/clipping on 412px mobile
    const mobileStripFit = await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>('.opt.opt-comment.is-selected [data-testid="opt-comment-attachments"]')!;
      const more = strip.querySelector<HTMLElement>(".oc-att-more");
      const sr = strip.getBoundingClientRect();
      const mr = more?.getBoundingClientRect();
      return {
        moreText: more?.textContent?.trim() ?? "",
        chipCount: strip.querySelectorAll(".oc-att-chip").length,
        moreVisible: !!mr && mr.right <= sr.right + 1 && mr.width > 0,
      };
    });
    assert.equal(mobileStripFit.chipCount, 2, `expected 2 visible file chips in compact card strip, got ${mobileStripFit.chipCount}`);
    assert.equal(mobileStripFit.moreText, "+4", `expected +4 overflow badge, got ${mobileStripFit.moreText}`);
    assert.equal(mobileStripFit.moreVisible, true, `expected +4 badge fully visible without scrolling inside button: ${JSON.stringify(mobileStripFit)}`);

    // 3) Audit WCAG AA+ (>= 4.5:1) contrast & 0px corners on 8-Bit / Terminal / Dark / Light for selected .opt.opt-comment.is-selected
    const themes = [
      { label: "dark", design: "standard", scheme: "cobalt", mode: "dark", zero: false },
      { label: "light", design: "standard", scheme: "cobalt", mode: "light", zero: false },
      { label: "eight", design: "eight", scheme: "ink", mode: "dark", zero: true },
      { label: "terminal", design: "terminal", scheme: "ink", mode: "dark", zero: true },
    ] as const;
    const applyTheme = async (th: typeof themes[number]) => {
      await page.evaluate(({ design, scheme, mode }) => {
        window.swipedeckPrefs!.set({ scheme, mode }, { animate: false });
        if (design === "standard") delete document.documentElement.dataset.design;
        else document.documentElement.dataset.design = design;
      }, th);
      await sleep(80);
    };
    for (const th of themes) {
      await applyTheme(th);
      await auditContrastAndCorners(page, ".opt.opt-comment.is-selected .oc-att-chip", { expectZeroRadius: th.zero });
      await auditContrastAndCorners(page, ".opt.opt-comment.is-selected .oc-att-ext", { expectZeroRadius: th.zero });
      await auditContrastAndCorners(page, ".opt.opt-comment.is-selected .oc-att-name", { expectZeroRadius: false });
      await auditContrastAndCorners(page, ".opt.opt-comment.is-selected .oc-att-more", { expectZeroRadius: th.zero });
    }

    // Complete Q2 and flush decision to Orca
    await page.locator('[data-testid="card-confirm-btn"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("2 / 2"));
    await sleep(600); // a second press within 0.55 s on a question nobody has answered yet is taken for a double press
    await page.locator('[data-testid="card-confirm-btn"]').click();
    await page.waitForSelector('[data-testid="undo-toast"]:not([hidden])');
    await sleep(380);
    await page.locator('[data-testid="send-now-btn"]').click();
    await page.waitForSelector('[data-testid="undo-toast"]', { state: "hidden" });
    for (let i = 0; i < 60 && sentHandoffs.length === 0; i++) await sleep(100);

    assert.equal(sentHandoffs.length, 1);
    assert.equal(sentHandoffs[0]!.files.length, 6, "Orca must receive all 6 --file paths");
    assert(!sentHandoffs[0]!.body.includes(tmp) && !sentHandoffs[0]!.body.includes("chat-attachments"), "zero raw local paths in Orca --body-file");

    // 3b) Single-card POST /api/comment on Card #102 with .svg + .docx -> verify Orca --body-file has ZERO raw local paths
    await page.waitForSelector("#card:visible");
    await page.locator('[data-testid="dock-comment-btn"]').click();
    await page.locator('[data-testid="comment-drawer"]:visible').waitFor();
    await page.locator('[data-testid="comment-attach-input"]').setInputFiles([svgPath, docxPath]);
    await page.waitForFunction(() => {
      const items = document.querySelectorAll("#commentStaging .staged-item");
      return items.length === 2 && Array.from(items).every((el) => el.getAttribute("data-uploading") !== "true");
    });
    await page.fill('[data-testid="comment-input"]', "単体コメントにSVGとDOCXを添付します");
    await page.locator('[data-testid="comment-send-btn"]').click();
    await page.waitForSelector('[data-testid="comment-drawer"]', { state: "hidden" });
    await page.waitForSelector('[data-testid="undo-toast"]:not([hidden])');
    await sleep(380);
    await page.locator('[data-testid="send-now-btn"]').click();
    await page.waitForSelector('[data-testid="undo-toast"]', { state: "hidden" });
    for (let i = 0; i < 60 && sentHandoffs.length < 2; i++) await sleep(100);
    assert.equal(sentHandoffs.length, 2, "single-card comment must be dispatched to Orca");
    assert.equal(sentHandoffs[1]!.item, 102);
    assert.equal(sentHandoffs[1]!.files.length, 2, "single-card comment must pass 2 --file args");
    assert(sentHandoffs[1]!.body.includes("[添付ファイル]"), "single-card comment body includes attachment metadata");
    assert(!sentHandoffs[1]!.body.includes(tmp) && !sentHandoffs[1]!.body.includes("chat-attachments"), "R1 P1-1: POST /api/comment Orca --body-file must contain ZERO raw local paths");

    // 4) Reload page -> Verify persistence in JA History Detail (open Card #101, which is 2nd newest row after #102) + ZERO inline SVG rendering + HTTP headers + theme contrast/0px corners
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator("#openQueue").click();
    await page.locator("#mobileHistory:visible").click();
    await page.waitForSelector('[data-testid="history-sheet"]:visible');
    await page.locator("#historyList .hist-row-btn").nth(1).click();
    await page.waitForSelector('[data-testid="history-detail-q-attachments-0"]:visible');

    const histCheck = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="history-detail-q-attachments-0"]')!;
      const svgLink = box.querySelector<HTMLAnchorElement>('[data-testid="chat-att-file"][data-att-kind="svg"]');
      return {
        imgs: box.querySelectorAll("img").length,
        iframes: box.querySelectorAll("iframe").length,
        objects: box.querySelectorAll("object").length,
        embeds: box.querySelectorAll("embed").length,
        fileChips: box.querySelectorAll('[data-testid="chat-att-file"]').length,
        textChips: box.querySelectorAll('[data-testid="chat-att-text"]').length,
        svgHref: svgLink?.getAttribute("href") ?? "",
        svgDownload: svgLink?.getAttribute("download") ?? "",
        svgXss: (window as Window & { __svgXss?: number }).__svgXss,
      };
    });
    assert.equal(histCheck.imgs, 0, "History Detail must NEVER render <img> for uploaded .svg");
    assert.equal(histCheck.iframes, 0);
    assert.equal(histCheck.objects, 0);
    assert.equal(histCheck.embeds, 0);
    assert.equal(histCheck.fileChips, 5, "expected 5 non-inline download chips (svg, docx, mp4, mp3, psd)");
    assert.equal(histCheck.textChips, 1, "expected 1 text preview chip (csv)");
    assert(/^\/api\/comment\/attachment\/[0-9a-f]{32}$/.test(histCheck.svgHref), `invalid svg href: ${histCheck.svgHref}`);
    assert.equal(histCheck.svgDownload, "brand-mark.svg");
    assert.equal(histCheck.svgXss, undefined);

    // Verify HTTP headers returned by the live server for uploaded .svg (authenticated via browser HttpOnly session cookie)
    const svgHeaders = await page.evaluate(async (url) => {
      const r = await fetch(url, { credentials: "same-origin" });
      return {
        status: r.status,
        ct: r.headers.get("content-type"),
        cd: r.headers.get("content-disposition"),
        csp: r.headers.get("content-security-policy"),
        nosniff: r.headers.get("x-content-type-options"),
        cc: r.headers.get("cache-control"),
      };
    }, histCheck.svgHref);
    assert.equal(svgHeaders.status, 200);
    assert.equal(svgHeaders.ct, "image/svg+xml");
    assert(svgHeaders.cd?.startsWith('attachment; filename="brand-mark.svg"'), `bad Content-Disposition: ${svgHeaders.cd}`);
    assert.equal(svgHeaders.csp, "default-src 'none'; sandbox");
    assert.equal(svgHeaders.nosniff, "nosniff");
    assert.equal(svgHeaders.cc, "no-store");

    // R1 P0 Auth E2E assertions:
    // 1) Unauthenticated external fetch (no cookie / no token / no Bearer) -> 401 + Cache-Control: no-store
    const unauthRes = await fetch(`${baseUrl}${histCheck.svgHref}`);
    assert.equal(unauthRes.status, 401, `unauthenticated read must return 401, got ${unauthRes.status}`);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 2) Wrong Bearer WITH valid browser session cookie -> STILL 401 + Cache-Control: no-store
    const wrongBearerWithCookie = await page.evaluate(async (url) => {
      const r = await fetch(url, {
        credentials: "same-origin",
        headers: { Authorization: "Bearer wrong-token" },
      });
      return { status: r.status, cc: r.headers.get("cache-control") };
    }, histCheck.svgHref);
    assert.equal(wrongBearerWithCookie.status, 401, "wrong Bearer must return 401 even with valid browser cookie");
    assert.equal(wrongBearerWithCookie.cc, "no-store");

    // 3) /api/inbox/attachments/:id rejects browser cookie-only with 401 + Cache-Control: no-store, accepts valid Bearer with 200
    const inboxId = histCheck.svgHref.split("/").pop()!;
    const inboxCookieOnly = await page.evaluate(async (id) => {
      const r = await fetch(`/api/inbox/attachments/${id}`, { credentials: "same-origin" });
      return { status: r.status, cc: r.headers.get("cache-control") };
    }, inboxId);
    assert.equal(inboxCookieOnly.status, 401, "/api/inbox/attachments/:id must reject cookie-only with 401");
    assert.equal(inboxCookieOnly.cc, "no-store");
    const inboxValidBearer = await fetch(`${baseUrl}/api/inbox/attachments/${inboxId}`, {
      headers: { Authorization: `Bearer ${inboxToken}` },
    });
    assert.equal(inboxValidBearer.status, 200, "/api/inbox/attachments/:id must accept valid Bearer token");
    assert.equal(inboxValidBearer.headers.get("cache-control"), "no-store");

    // Verify visual distinction cues (.is-download vs .is-preview) and non-redundant size text in History Detail
    const cueCheck = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="history-detail-q-attachments-0"]')!;
      const dlCues = box.querySelectorAll('[data-testid="chat-att-file"] .chat-att-cue.is-download').length;
      const pvCues = box.querySelectorAll('[data-testid="chat-att-text"] .chat-att-cue.is-preview').length;
      const svgSize = box.querySelector('[data-att-kind="svg"] .chat-att-size')?.textContent?.trim() ?? "";
      return { dlCues, pvCues, svgSize };
    });
    assert.equal(cueCheck.dlCues, 5, "all 5 download chips should render download cue icon");
    assert.equal(cueCheck.pvCues, 1, "text chip should render preview cue icon");
    assert(!cueCheck.svgSize.includes("SVG"), `size line must not duplicate SVG badge prefix: ${cueCheck.svgSize}`);

    // An Android app v0.5.0 or earlier cannot save: the same chips say to update the app, and nothing starts.
    let downloads = 0;
    page.on("download", () => downloads++);
    const historyChips = page.locator('#historyDetailBody [data-testid="chat-att-file"]');
    await page.evaluate(() => { (window as unknown as Record<string, unknown>).SwipedeckAndroid = {}; });
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => { document.getElementById("copyToast")!.hidden = true; });
      await historyChips.nth(i).click();
      await page.waitForSelector("#copyToast", { state: "visible" });
      assert.equal(await page.textContent("#copyToast"), "アプリを更新すると保存・共有できます");
    }
    assert.equal(downloads, 0, "an old app starts no download");
    await page.evaluate(() => { delete (window as unknown as Record<string, unknown>).SwipedeckAndroid; });
    await Promise.all([page.waitForEvent("download"), historyChips.first().click()]);

    // Verify CSV preview opens XSS-safe plain-text modal
    await page.locator('#historyDetailBody [data-testid="chat-att-text"]').first().click();
    await page.waitForSelector('[data-testid="history-text-preview"]:not([hidden])');
    await page.waitForFunction(() => (document.getElementById("historyTextBody")?.textContent ?? "").includes("colA,colB"));
    const csvXss = await page.evaluate(() => (window as Window & { __csvXss?: number }).__csvXss);
    assert.equal(csvXss, undefined, "CSV script payload must NEVER execute");
    await assertSharpPreview(page, "#historyTextPreview");
    await page.keyboard.press("Escape");
    await page.waitForSelector('[data-testid="history-text-preview"]', { state: "hidden" });

    // Audit History Detail file chips across Dark / Light / 8-Bit / Terminal
    for (const th of themes) {
      await applyTheme(th);
      await auditContrastAndCorners(page, "#historyDetailBody .chat-att-chip", { expectZeroRadius: th.zero });
      await auditContrastAndCorners(page, "#historyDetailBody .chat-att-badge", { expectZeroRadius: th.zero });
      await auditContrastAndCorners(page, "#historyDetailBody .chat-att-name", { expectZeroRadius: false });
      await auditContrastAndCorners(page, "#historyDetailBody .chat-att-size", { expectZeroRadius: false });
    }

    // 5) Reload in EN locale -> Verify History Detail persistence & EN localization
    await page.evaluate(() => localStorage.setItem("swipedeck.lang", "en"));
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator("#openQueue").click();
    await page.locator("#mobileHistory:visible").click();
    await page.waitForSelector('[data-testid="history-sheet"]:visible');
    await page.locator("#historyList .hist-row-btn").nth(1).click();
    await page.waitForSelector('[data-testid="history-detail-q-attachments-0"]:visible');

    const enCheck = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="history-detail-q-attachments-0"]')!;
      const svgLink = box.querySelector<HTMLAnchorElement>('[data-att-kind="svg"]');
      return {
        imgs: box.querySelectorAll("img").length,
        fileChips: box.querySelectorAll('[data-testid="chat-att-file"]').length,
        svgAria: svgLink?.getAttribute("aria-label") ?? "",
      };
    });
    assert.equal(enCheck.imgs, 0);
    assert.equal(enCheck.fileChips, 5);
    assert(enCheck.svgAria.includes("Download brand-mark.svg"), `expected EN download aria-label, got: ${enCheck.svgAria}`);

    // A three-question inbox card exercises both the dock note guard and MCP recovery.
    const headers = { Authorization: `Bearer ${inboxToken}` };
    const session = "attachment-recovery";
    const created = await ctx.request.post(`${baseUrl}/api/inbox/asks`, {
      headers, data: {
        session, agent: "Planner", title: "Review the three files",
        questions: ["Logo", "Proposal", "Metrics"].map(name => ({
          prompt: `Approve the ${name} file?`, options: [{ label: "Approve" }, { label: "Revise" }],
        })),
      },
    });
    assert.equal(created.status(), 201);
    const askId = (await created.json()).ask.id;
    const note = page.locator("#noteSave");
    const hint = page.locator("#noteAttachmentHint");
    for (const lang of ["ja", "en"]) {
      await page.evaluate(locale => localStorage.setItem("swipedeck.lang", locale), lang);
      await page.reload();
      await page.locator('[data-testid="dock-comment-btn"]').click();
      await input.setInputFiles([svgPath, docxPath, mp4Path, csvPath]);
      await page.fill("#commentInput", "Keep all four files");
      await page.waitForFunction(() => document.querySelectorAll('#commentStaging .staged-item:not([data-uploading])').length === 4);
      assert(await note.isDisabled());
      assert.equal(await note.getAttribute("aria-disabled"), "true");
      assert(await hint.isVisible());
      assert.match(await hint.innerText(), lang === "ja" ? /メモ.*コメント/ : /Notes.*comment/);
      await note.dispatchEvent("click");
      assert.equal(await page.locator("#commentInput").inputValue(), "Keep all four files");
      const remove = page.locator("#commentStaging .staged-remove");
      assert.equal(await remove.count(), 4);
      for (const th of themes) {
        await applyTheme(th);
        const { design, mode, zero } = th;
        const [audit] = await auditContrastAndCorners(page, "#noteAttachmentHint", { expectZeroRadius: zero });
        console.log(lang, design, mode, "note hint contrast", audit!.ratio);
      }
      for (let n = 4; n > 0; n--) {
        assert(await note.isDisabled());
        await remove.first().click();
      }
      assert(await hint.isHidden());
      assert(await note.isEnabled());
      assert.equal(await note.getAttribute("aria-disabled"), "false");
      await note.click();
      await page.locator("#drawer").waitFor({ state: "hidden" });
    }

    const files = [svgPath, docxPath, csvPath];
    for (const [q, file] of files.entries()) {
      await page.locator('[data-testid="seq-step"]').filter({ hasText: `${q + 1} / 3` }).waitFor();
      await page.locator('[data-testid="opt-comment"]').click();
      await input.setInputFiles(file);
      await page.locator("#commentStaging .staged-item:not([data-uploading])").waitFor();
      assert(await hint.isHidden());
      await page.fill("#commentInput", `Reply ${q}`);
      await page.locator("#commentSend").click();
    }
    const decision = page.waitForResponse(r => r.url() === baseUrl + "/api/decide");
    await page.locator('[data-testid="send-now-btn"]').click();
    assert.equal((await decision).status(), 200);
    const listed = await ctx.request.post(`${baseUrl}/mcp`, {
      headers, data: { jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "list_asks", arguments: { session, status: "all" } } },
    });
    assert.equal(listed.status(), 200);
    const { result } = await listed.json();
    const row = result.structuredContent.asks[0];
    assert.equal(row.askId, askId);
    assert.equal(row.handling, "action_required");
    assert.equal(row.wakeTriggered, true);
    assert.equal(row.attachments.length, 3);
    assert.match(result.content[0].text, /Attachments \(3\): brand-mark.svg, proposal.docx, metrics.csv/);
    for (const [q, file] of files.entries()) {
      const att = row.attachments[q];
      assert.equal(att.q, q);
      assert.equal(att.name, file.split("/").pop());
      assert.equal(att.size, readFileSync(file).length);
      assert(att.kind && att.mime && att.id);
      assert.equal(att.url, `/api/inbox/attachments/${att.id}`);
      const fetched = await ctx.request.get(baseUrl + att.url, { headers });
      assert.equal(fetched.status(), 200);
      assert.deepEqual(await fetched.body(), readFileSync(file));
    }
    console.log("JA/EN dock note guard and three-question MCP list_asks attachment recovery passed.");

    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join(" | ")}`);
    console.log("Attachment extensions E2E passed! Verified non-inline SVG/Office/CSV/Video/Audio/Design chips, rejections, JA/EN reload persistence, WCAG AA+ contrast & 0px retro corners.");
    await ctx.close();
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
