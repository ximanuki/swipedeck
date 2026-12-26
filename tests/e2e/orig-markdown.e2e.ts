// Item #368 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, zero real Orca access):
//   - Verifies structured Markdown rendering in 原文 sheet across all 16 theme variants
//     (Standard Light/Dark + all 14 custom designs) at 393×852, plus 360×800 and 1440×900.
//   - Verifies:
//       * Zero raw Markdown symbols (## , **, `, ](item:) in rendered text
//       * Intraword underscores (CONTACT_KV, OMISE_KV, 0001_leads.sql, CLARITY_ON=False, DEV_ALLOW_LOCAL)
//         and wildcard path (/for/*) intact with ZERO <em> conversion
//       * Zero horizontal overflow (0px) on page and #origBody across 360px / 393px / 1440px
//       * WCAG AA >= 4.5:1 contrast across headings, body, lists, code, item-ref chips, tables, quotes, links
//       * 0px sharp border-radius preserved on 8-Bit and Terminal themes
//       * #origBackdrop backdrop-filter: none and #origBody mobile downward flick-to-close intact
//   - Captures 5 @2x PNGs (strictly IHDR/IDAT/IEND chunks, zero PII) into .jade/orig-md-shots/:
//       om01-before-after-mobile.png
//       om02-orig-md-mobile-light-table.png
//       om03-orig-md-mobile-dark.png
//       om04-orig-md-desktop-light.png
//       om05-orig-md-themes.png

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "orig-md-shots");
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

async function captureCleanBuffer(page: Page): Promise<Buffer> {
  await sleep(120);
  const raw = await page.screenshot({ animations: "disabled" });
  return stripPngToCoreChunks(Buffer.from(raw));
}

async function saveShot(page: Page, name: string): Promise<string> {
  const clean = await captureCleanBuffer(page);
  const out = join(SHOTS, name);
  writeFileSync(out, clean);
  const dims = verifyCoreChunksOnly(out);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(dims.width, expectedW, `${name}: expected @2x width ${expectedW}, got ${dims.width}`);
  return out;
}

/** Composites labelled PNG panels side-by-side onto a clean offscreen canvas and writes IHDR/IDAT/IEND PNG. */
async function savePanelComposite(
  page: Page,
  panels: Array<{ label: string; png: Buffer }>,
  name: string,
  gapPx = 28,
  padPx = 28,
  headerPx = 44,
): Promise<string> {
  const b64s = panels.map((p) => ({ label: p.label, data: p.png.toString("base64") }));
  const dataUrl = await page.evaluate(
    async ({ items, gap, pad, header }) => {
      const imgs: HTMLImageElement[] = [];
      for (const it of items) {
        const img = new Image();
        img.src = `data:image/png;base64,${it.data}`;
        await img.decode();
        imgs.push(img);
      }
      const w = pad * 2 + imgs.reduce((a, im) => a + im.naturalWidth, 0) + gap * (imgs.length - 1);
      const maxH = Math.max(...imgs.map((im) => im.naturalHeight));
      const h = pad * 2 + header + maxH;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#16181D";
      ctx.fillRect(0, 0, w, h);

      let x = pad;
      imgs.forEach((im, idx) => {
        ctx.fillStyle = "#E8ECF2";
        ctx.font = "600 22px -apple-system, BlinkMacSystemFont, 'Hiragino Sans', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(items[idx]!.label, x + im.naturalWidth / 2, pad + header / 2 - 2);

        ctx.save();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
        ctx.lineWidth = 2;
        ctx.drawImage(im, x, pad + header);
        ctx.strokeRect(x + 1, pad + header + 1, im.naturalWidth - 2, im.naturalHeight - 2);
        ctx.restore();
        x += im.naturalWidth + gap;
      });
      return canvas.toDataURL("image/png");
    },
    { items: b64s, gap: gapPx, pad: padPx, header: headerPx },
  );
  const raw = Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
  const clean = stripPngToCoreChunks(raw);
  const out = join(SHOTS, name);
  writeFileSync(out, clean);
  verifyCoreChunksOnly(out);
  return out;
}

const RICH_MARKDOWN_ORIGINAL = [
  "## 本番リリース構成の最終確認",
  "",
  "ステージング検証が完了しました。以下の **3点** を反映して本番切替へ進めます（関連: [ステージング事前確認](item:42)）。",
  "",
  "### 1. 変更サマリー",
  "",
  "1. **公開予定日と切替手順**",
  "   - ステージング最終確認: `2026-05-01 10:00 JST`",
  "   - 本番ロールアウト手順: [リリース手順書](item:310)",
  "   - 対象ルート: `/for/*` およびワイルドカード /for/* を許可",
  "2. **環境変数とデータ移行**",
  "   - `CONTACT_HOSTS=example.com,www.example.com,docs.example.com`",
  "   - KV バインディング: CONTACT_KV と OMISE_KV を本番名前空間へ接続",
  "   - SQL マイグレーション: 0001_leads.sql を適用（`CLARITY_ON=False`・DEV_ALLOW_LOCAL 無効化）",
  "",
  "---",
  "",
  "### 2. 設定差分テーブル",
  "",
  "| 設定項目 | ステージング | 本番反映後 |",
  "| :--- | :---: | ---: |",
  "| **KV 接続先** | `CONTACT_KV` (staging) | `CONTACT_KV` (prod) |",
  "| **分析フラグ** | `CLARITY_ON=False` | `CLARITY_ON=False` |",
  "| **許可ホスト** | `staging.example.com` | `example.com` |",
  "",
  "> **重要**: 本番切替の直前に [ロールバック手順](item:312) を手元で確認してください。",
  "> ステータス監視は [公開ステータスページ](https://example.com/status)（https://example.com/docs/release）で追跡できます。",
  "",
  "```sql",
  "-- 0001_leads.sql",
  "CREATE TABLE IF NOT EXISTS leads (",
  "  id INTEGER PRIMARY KEY,",
  "  email TEXT NOT NULL,",
  "  created_at TEXT DEFAULT CURRENT_TIMESTAMP",
  ");",
  "```",
  "",
  "補足: ~~旧エンドポイント `/v1/contact`~~ は廃止済み。*最小ダウンタイム*で切り替えます。",
].join("\n");

const RICH_DONE_MEANS = [
  "- `0001_leads.sql` の適用と `CONTACT_KV` 疎通確認が完了",
  "- [本番切替後スモークテスト](item:43) が全件グリーン",
].join("\n");

function fakeOrca(): Runner {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = {
    number: 368,
    owner: { name: "ReleaseBot" },
    title: "本番リリース構成の最終確認",
    status: "needs_you",
    description: "Release setup",
    doneMeans: RICH_DONE_MEANS,
    question: {
      eventId: "evt-368-md",
      text: RICH_MARKDOWN_ORIGINAL,
      decisions: [
        {
          question: "`CONTACT_KV` と `0001_leads.sql` の本番反映方針を選んでください",
          replies: [
            {
              label: "**推奨**: ステージング検証済み構成で本番反映",
              detail: "前提 [ステージング事前確認](item:42) 完了済み・`CLARITY_ON=False` を維持",
              recommended: true,
            },
            {
              label: "設定値のみ再確認して保留",
              detail: "`CONTACT_HOSTS=example.com,www.example.com` の対象ホストを再点検",
              recommended: false,
            },
          ],
        },
      ],
    },
  };
  return async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots: [{ id: "1", name: "ReleaseBot", paused: false, chats: { count: 1 } }] });
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      return ok({ items: [item], counts: { needs_you: 1 } });
    }
    if (args[2] === "show") {
      return ok({ item, events: [] });
    }
    return ok({});
  };
}

async function touchDrag(cdp: CDPSession, x0: number, y0: number, x1: number, y1: number, steps = 8): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ id: 1, x: x0, y: y0, radiusX: 4, radiusY: 4 }],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ id: 1, x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, radiusX: 4, radiusY: 4 }],
    });
    await sleep(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

interface ThemeAudit {
  id: string;
  overflowPage: number;
  overflowBody: number;
  backdropFilter: string;
  rawSymbolsFound: string[];
  intactTokensMissing: string[];
  emCorruptedTokens: string[];
  minContrast: number;
  worstElement: string;
  contrasts: Array<{ label: string; ratio: number; fg: string; bg: string }>;
  retroRadii: Record<string, string>;
}

async function auditOrigSheet(page: Page, themeId: string, containerId: "origBody" | "readerBody" = "origBody"): Promise<ThemeAudit> {
  return page.evaluate(({ id, bodyId }) => {
    type RGBA = [number, number, number, number];
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;

    function parseColor(cssColor: string): RGBA {
      if (!cssColor || cssColor === "transparent" || cssColor === "rgba(0, 0, 0, 0)") return [0, 0, 0, 0];
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    }

    function composite(fg: RGBA, bg: RGBA): RGBA {
      const a = fg[3];
      const outA = a + bg[3] * (1 - a);
      if (outA <= 0) return [0, 0, 0, 0];
      return [
        (fg[0] * a + bg[0] * bg[3] * (1 - a)) / outA,
        (fg[1] * a + bg[1] * bg[3] * (1 - a)) / outA,
        (fg[2] * a + bg[2] * bg[3] * (1 - a)) / outA,
        outA,
      ];
    }

    function effectiveBg(el: Element | null): RGBA {
      const layers: RGBA[] = [];
      let cur: Element | null = el;
      while (cur) {
        const bg = parseColor(getComputedStyle(cur).backgroundColor);
        if (bg[3] > 0.001) layers.push(bg);
        cur = cur.parentElement;
      }
      // Base canvas fallback (light vs dark)
      const isDark = document.documentElement.dataset.mode === "dark";
      let acc: RGBA = isDark ? [16, 16, 18, 1] : [250, 249, 246, 1];
      for (let i = layers.length - 1; i >= 0; i--) {
        acc = composite(layers[i]!, acc);
      }
      return acc;
    }

    function luminance(c: RGBA): number {
      const toLin = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLin(c[0]) + 0.7152 * toLin(c[1]) + 0.0722 * toLin(c[2]);
    }

    function contrastRatio(fgRaw: RGBA, bg: RGBA): number {
      const fg = fgRaw[3] < 0.999 ? composite(fgRaw, bg) : fgRaw;
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    const origBody = document.getElementById(bodyId)!;
    const origBackdrop = document.getElementById("origBackdrop")!;
    const bodyText = origBody.textContent ?? "";

    const rawChecks = ["## ", "### ", "**", "`", "](item:", "~~"];
    const rawSymbolsFound = rawChecks.filter((tok) => bodyText.includes(tok));

    const requiredTokens = ["CONTACT_KV", "OMISE_KV", "0001_leads.sql", "CLARITY_ON=False", "DEV_ALLOW_LOCAL", "/for/*"];
    const intactTokensMissing = requiredTokens.filter((tok) => !bodyText.includes(tok));

    const emTexts = [...origBody.querySelectorAll("em")].map((e) => e.textContent ?? "");
    const emCorruptedTokens = requiredTokens.filter((tok) =>
      emTexts.some((em) => em.includes(tok) || tok.includes(em.trim())),
    );

    const probes: Array<[string, string]> = [
      ["h2", `#${bodyId} .orig-md-h2`],
      ["h3", `#${bodyId} .orig-md-h3`],
      ["p", `#${bodyId} .orig-md-p`],
      ["li", `#${bodyId} .orig-md-li`],
      ["code", `#${bodyId} .orig-md-code`],
      ["pre>code", `#${bodyId} .orig-md-pre > code`],
      ["item-id", `#${bodyId} .orig-md-item-id`],
      ["item-title", `#${bodyId} .orig-md-item-title`],
      ["th", `#${bodyId} .orig-md-table th`],
      ["td", `#${bodyId} .orig-md-table td`],
      ["quote", `#${bodyId} .orig-md-quote`],
      ["link", `#${bodyId} .orig-md-link`],
    ];

    const contrasts: Array<{ label: string; ratio: number; fg: string; bg: string }> = [];
    for (const [label, sel] of probes) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const st = getComputedStyle(el);
      const fg = parseColor(st.color);
      const bg = effectiveBg(el);
      const ratio = Math.round(contrastRatio(fg, bg) * 100) / 100;
      contrasts.push({
        label,
        ratio,
        fg: `rgb(${Math.round(fg[0])},${Math.round(fg[1])},${Math.round(fg[2])})`,
        bg: `rgb(${Math.round(bg[0])},${Math.round(bg[1])},${Math.round(bg[2])})`,
      });
    }

    let minContrast = Infinity;
    let worstElement = "";
    for (const c of contrasts) {
      if (c.ratio < minContrast) {
        minContrast = c.ratio;
        worstElement = `${c.label} (${c.ratio}:1 fg=${c.fg} bg=${c.bg})`;
      }
    }

    const retroSelectors: Record<string, string> = {
      code: `#${bodyId} .orig-md-code`,
      itemRef: `#${bodyId} .orig-md-item-ref`,
      itemId: `#${bodyId} .orig-md-item-id`,
      quote: `#${bodyId} .orig-md-quote`,
      tableWrap: `#${bodyId} .orig-md-table-wrap`,
      codeblock: `#${bodyId} .orig-md-codeblock`,
    };
    const retroRadii: Record<string, string> = {};
    for (const [k, sel] of Object.entries(retroSelectors)) {
      const el = document.querySelector(sel);
      if (el) retroRadii[k] = getComputedStyle(el).borderRadius;
    }

    return {
      id,
      overflowPage: document.documentElement.scrollWidth - window.innerWidth,
      overflowBody: origBody.scrollWidth - origBody.clientWidth,
      backdropFilter: getComputedStyle(origBackdrop).backdropFilter,
      rawSymbolsFound,
      intactTokensMissing,
      emCorruptedTokens,
      minContrast,
      worstElement,
      contrasts,
      retroRadii,
    };
  }, { id: themeId, bodyId: containerId });
}

async function openOriginalSheet(page: Page): Promise<void> {
  await page.waitForSelector("body[data-ready] #card");
  await page.evaluate(() => document.fonts.ready);
  await page.click('[data-testid="card-original-btn"]');
  await page.waitForSelector("#origBackdrop:not([hidden])");
  await page.waitForFunction(() => {
    const bd = document.getElementById("origBackdrop");
    const sh = document.getElementById("origSheet");
    return !!bd && !!sh && bd.getAnimations().length === 0 && sh.getAnimations().length === 0;
  });
  await sleep(80);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "sd-orig-md-"));
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner: fakeOrca(),
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 60000,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  let browser: Browser | undefined;

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true });

    // -----------------------------------------------------------------------
    // 1. Mobile 393×852 @2x — Audit ALL 16 Theme Variants + Capture Shots
    // -----------------------------------------------------------------------
    const mobileCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
    });
    const page = await mobileCtx.newPage();
    page.setDefaultTimeout(8000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    type ThemeVariant = { id: string; label: string; url: string; mode?: "light" | "dark" };
    const variants: ThemeVariant[] = [
      { id: "standard-light", label: "Standard Light", url: `${baseUrl}/?design=standard`, mode: "light" },
      { id: "standard-dark", label: "Standard Dark", url: `${baseUrl}/?design=standard`, mode: "dark" },
      ...surfaces.map((s) => ({ id: s.id, label: s.name, url: `${baseUrl}/?design=${s.id}` })),
    ];

    const themeBuffers = new Map<string, Buffer>();
    const auditResults: ThemeAudit[] = [];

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
        await sleep(120);
      }
      await openOriginalSheet(page);
      const audit = await auditOrigSheet(page, v.id);
      auditResults.push(audit);

      assert.equal(audit.rawSymbolsFound.length, 0, `${v.id}: raw symbols leaked: ${audit.rawSymbolsFound.join(", ")}`);
      assert.equal(audit.intactTokensMissing.length, 0, `${v.id}: missing tokens: ${audit.intactTokensMissing.join(", ")}`);
      assert.equal(audit.emCorruptedTokens.length, 0, `${v.id}: underscore/path corrupted to <em>: ${audit.emCorruptedTokens.join(", ")}`);
      assert(audit.overflowPage <= 0, `${v.id}: page horizontal overflow ${audit.overflowPage}px`);
      assert(audit.overflowBody <= 1, `${v.id}: #origBody horizontal overflow ${audit.overflowBody}px`);
      assert(
        audit.backdropFilter === "none" || audit.backdropFilter === "",
        `${v.id}: #origBackdrop backdropFilter expected none, got ${audit.backdropFilter}`,
      );
      assert(
        audit.minContrast >= 4.5,
        `${v.id}: WCAG AA contrast failed — worst ${audit.worstElement} (${JSON.stringify(audit.contrasts)})`,
      );
      if (v.id === "eight" || v.id === "terminal") {
        for (const [k, rad] of Object.entries(audit.retroRadii)) {
          assert.equal(rad, "0px", `${v.id}: retro sharp corner expected 0px on ${k}, got ${rad}`);
        }
      }

      if (v.id === "standard-light") {
        const afterBuf = await captureCleanBuffer(page);
        themeBuffers.set("Standard Light", afterBuf);

        // Capture scrolled lower half (om02) showing section heading, table, blockquote, code block, options
        await page.evaluate(() => {
          const body = document.getElementById("origBody")!;
          const h3s = body.querySelectorAll<HTMLElement>(".orig-md-h3");
          const target = h3s[1] ?? body.querySelector<HTMLElement>(".orig-md-table-wrap");
          if (target) {
            const delta = target.getBoundingClientRect().top - body.getBoundingClientRect().top;
            body.scrollTop = Math.max(0, body.scrollTop + delta - 12);
          }
        });
        await saveShot(page, "om02-orig-md-mobile-light-table.png");

        // Scroll back to top and simulate legacy plain-text rendering for Before/After comparison (om01)
        await page.evaluate((rawOrig) => {
          const body = document.getElementById("origBody")!;
          body.scrollTop = 0;
          const decideEl = body.querySelector<HTMLElement>(".or-decide");
          if (decideEl) decideEl.textContent = "`CONTACT_KV` と `0001_leads.sql` の本番反映方針を選んでください";
          const origEl = body.querySelector<HTMLElement>('[data-testid="orig-text"]')!;
          origEl.classList.remove("orig-md");
          origEl.style.whiteSpace = "pre-wrap";
          origEl.textContent = rawOrig;
        }, RICH_MARKDOWN_ORIGINAL);
        const beforeBuf = await captureCleanBuffer(page);
        await savePanelComposite(
          page,
          [
            { label: "BEFORE — Plain Text (Raw Markdown Symbols)", png: beforeBuf },
            { label: "AFTER — Structured Markdown Rendering", png: afterBuf },
          ],
          "om01-before-after-mobile.png",
        );

        // Reload clean Standard Light to test #origBody downward touch flick-to-close
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector("body[data-ready] #card");
        await page.evaluate(() => {
          localStorage.removeItem("swipedeck.design");
          document.documentElement.removeAttribute("data-design");
          const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
          w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
        });
        await openOriginalSheet(page);
        const cdp = await mobileCtx.newCDPSession(page);
        const box = (await page.locator("#origBody").boundingBox())!;
        // Mid-scroll drag must NOT dismiss
        await page.evaluate(() => {
          document.getElementById("origBody")!.scrollTop = 140;
        });
        await touchDrag(cdp, box.x + box.width / 2, box.y + 80, box.x + box.width / 2, box.y + 320);
        await sleep(180);
        assert.equal(await page.locator("#origBackdrop").isHidden(), false, "mid-scroll drag must not dismiss 原文 sheet");
        // At scrollTop === 0, downward flick dismisses cleanly
        await page.evaluate(() => {
          document.getElementById("origBody")!.scrollTop = 0;
        });
        await touchDrag(cdp, box.x + box.width / 2, box.y + 80, box.x + box.width / 2, box.y + 360);
        await page.waitForSelector("#origBackdrop", { state: "hidden" });
      } else if (v.id === "standard-dark") {
        await saveShot(page, "om03-orig-md-mobile-dark.png");
      } else if (v.id === "mist" || v.id === "night" || v.id === "terminal") {
        themeBuffers.set(v.label, await captureCleanBuffer(page));
      }
    }

    // Build 4-theme composite (om05)
    await savePanelComposite(
      page,
      [
        { label: "Standard Light", png: themeBuffers.get("Standard Light")! },
        { label: "Mist", png: themeBuffers.get("Mist")! },
        { label: "Night", png: themeBuffers.get("Night")! },
        { label: "Terminal (0px sharp)", png: themeBuffers.get("Terminal")! },
      ],
      "om05-orig-md-themes.png",
      24,
      24,
      44,
    );
    await mobileCtx.close();

    // -----------------------------------------------------------------------
    // 2. Narrow Mobile 360×800 — Zero horizontal overflow check
    // -----------------------------------------------------------------------
    const narrowCtx = await browser.newContext({
      viewport: { width: 360, height: 800 },
      screen: { width: 360, height: 800 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
    });
    const narrowPage = await narrowCtx.newPage();
    narrowPage.setDefaultTimeout(8000);
    narrowPage.on("pageerror", (e) => pageErrors.push(e.message));
    await narrowPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await narrowPage.waitForSelector("body[data-ready] #card");
    await narrowPage.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    await openOriginalSheet(narrowPage);
    const narrowAudit = await auditOrigSheet(narrowPage, "360-light");
    assert(narrowAudit.overflowPage <= 0, `360px page overflow ${narrowAudit.overflowPage}px`);
    assert(narrowAudit.overflowBody <= 1, `360px #origBody overflow ${narrowAudit.overflowBody}px`);
    assert(narrowAudit.minContrast >= 4.5, `360px contrast failed: ${narrowAudit.worstElement}`);
    await narrowCtx.close();

    // -----------------------------------------------------------------------
    // 3. Desktop 1440×900 @2x — Standard Light Screenshot + Audit
    // -----------------------------------------------------------------------
    const deskCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
    });
    const deskPage = await deskCtx.newPage();
    deskPage.setDefaultTimeout(8000);
    deskPage.on("pageerror", (e) => pageErrors.push(e.message));
    await deskPage.goto(`${baseUrl}/?design=standard`, { waitUntil: "domcontentloaded" });
    await deskPage.waitForSelector("body[data-ready] #card");
    await deskPage.evaluate(() => {
      localStorage.removeItem("swipedeck.design");
      document.documentElement.removeAttribute("data-design");
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: "ink", mode: "light" });
    });
    // On wide desktop (>= 1200px), clicking 原文 opens the side #reader panel (#readerBody)
    await deskPage.evaluate(() => document.fonts.ready);
    await deskPage.click('[data-testid="card-original-btn"]');
    await deskPage.waitForSelector("#reader:not([hidden]) #readerBody .orig-md");
    await sleep(160);
    const deskAudit = await auditOrigSheet(deskPage, "desktop-1440", "readerBody");
    assert.equal(deskAudit.rawSymbolsFound.length, 0, `desktop raw symbols: ${deskAudit.rawSymbolsFound.join(", ")}`);
    assert.equal(deskAudit.intactTokensMissing.length, 0, `desktop missing tokens: ${deskAudit.intactTokensMissing.join(", ")}`);
    assert.equal(deskAudit.emCorruptedTokens.length, 0, `desktop corrupted tokens: ${deskAudit.emCorruptedTokens.join(", ")}`);
    assert(deskAudit.overflowPage <= 0, `1440px page overflow ${deskAudit.overflowPage}px`);
    assert(deskAudit.overflowBody <= 1, `1440px #readerBody overflow ${deskAudit.overflowBody}px`);
    assert(deskAudit.minContrast >= 4.5, `1440px contrast failed: ${deskAudit.worstElement}`);
    await saveShot(deskPage, "om04-orig-md-desktop-light.png");
    await deskCtx.close();

    assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join("; ")}`);

    console.log("ORIG_MD_E2E_PASS");
    for (const r of auditResults) {
      console.log(
        `  [${r.id.padEnd(14)}] overflow=${r.overflowPage}/${r.overflowBody}px minContrast=${r.minContrast}:1 (${r.worstElement})`,
      );
    }
    console.log(`  [360-light     ] overflow=${narrowAudit.overflowPage}/${narrowAudit.overflowBody}px minContrast=${narrowAudit.minContrast}:1`);
    console.log(`  [desktop-1440  ] overflow=${deskAudit.overflowPage}/${deskAudit.overflowBody}px minContrast=${deskAudit.minContrast}:1`);
  } finally {
    await browser?.close().catch(() => {});
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

await main();
