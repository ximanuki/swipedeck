// Integrated UI (931d024 + Plan B + Round 2) Verification & Comparison E2E.
// Captures @2x Retina PNGs (IHDR/IDAT/IEND only, zero PII/secrets) into .jade/integrated-shots/:
//   p01..p11 individual views +
//   c01-atlas-mobile.png, c02-daily-mobile.png, c03-desktop.png,
//   c04-chat-light-dark.png, c05-themes-showcase.png.
// Zero real Orca access; zero writes outside workspace/.jade/integrated-shots and ephemeral /tmp dirs.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { designs } from "../../src/client/surfaces";
import { bothLists } from "../fixtures/both-lists";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "integrated-shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ATLAS_QUESTION =
  "ATLAS 4コマ全5話+3図解の「全編漫画×図解版」へリンクを更新しました。確認のうえ、docs-wiki 構築を完了してよいですか？";
const DAILY_QUESTION = "12/16 06:22のGrok Bot 回復まで、DailyBotの定時バッチをどう運用しますか？";

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");
  return found;
}

/** Strips all ancillary PNG chunks so only IHDR, IDAT, IEND remain. */
function stripPngToCoreChunks(buf: Buffer): Buffer {
  const sig = buf.subarray(0, 8);
  assert(sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "valid PNG signature");
  const kept: Buffer[] = [sig];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const total = 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") kept.push(buf.subarray(off, off + total));
    off += total;
    if (type === "IEND") break;
  }
  return Buffer.concat(kept);
}

function verifyCoreChunksOnly(path: string): void {
  const buf = readFileSync(path);
  const chunks: string[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    chunks.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  const bad = chunks.filter((c) => c !== "IHDR" && c !== "IDAT" && c !== "IEND");
  assert.equal(bad.length, 0, `${path}: unexpected PNG chunks ${bad.join(", ")}`);
  assert(chunks[0] === "IHDR" && chunks[chunks.length - 1] === "IEND" && chunks.includes("IDAT"), `${path}: invalid core chunks`);
}

/** Generates 4 clean synthetic editorial preview PNGs (16:10, no real/external data) for ATLAS attachments. */
function writeSyntheticSlides(dir: string): string[] {
  const palettes: Array<{ bg: [number, number, number]; card: [number, number, number]; bar: [number, number, number]; accent: [number, number, number] }> = [
    { bg: [244, 245, 248], card: [255, 255, 255], bar: [28, 36, 52], accent: [26, 66, 122] },
    { bg: [241, 245, 243], card: [255, 255, 255], bar: [24, 42, 36], accent: [20, 75, 60] },
    { bg: [24, 28, 36], card: [34, 40, 52], bar: [232, 238, 248], accent: [137, 184, 250] },
    { bg: [28, 30, 34], card: [42, 46, 54], bar: [240, 242, 246], accent: [120, 208, 178] },
  ];
  const w = 320;
  const h = 200;
  return palettes.map((pal, idx) => {
    const rgba = new Uint8Array(w * h * 4);
    const setPx = (x: number, y: number, c: [number, number, number]) => {
      const o = (y * w + x) * 4;
      rgba[o] = c[0];
      rgba[o + 1] = c[1];
      rgba[o + 2] = c[2];
      rgba[o + 3] = 255;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let c = pal.bg;
        if (x >= 18 && x < w - 18 && y >= 18 && y < h - 18) c = pal.card;
        if (x >= 32 && x < 180 + idx * 14 && y >= 34 && y < 48) c = pal.bar;
        if (x >= 32 && x < 104 && y >= 58 && y < 68) c = pal.accent;
        const colW = 78;
        for (let k = 0; k < 3; k++) {
          const cx0 = 32 + k * (colW + 10);
          if (x >= cx0 && x < cx0 + colW && y >= 84 && y < 156) {
            c = k === idx % 3 ? pal.accent : pal.bg;
            if (x >= cx0 + 8 && x < cx0 + colW - 8 && y >= 94 && y < 104) c = k === idx % 3 ? pal.card : pal.bar;
            if (x >= cx0 + 8 && x < cx0 + colW - 22 && y >= 112 && y < 118) c = k === idx % 3 ? pal.card : pal.bar;
          }
        }
        setPx(x, y, c);
      }
    }
    const out = join(dir, `atlas-preview-${idx + 1}.png`);
    writeFileSync(out, encodePng(w, h, rgba));
    return out;
  });
}

function makeFakeOrca(slidePaths: string[]): Runner {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  return async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({
        bots: [
          { id: "bot-forge", name: "Forge", paused: false, chats: { count: 2 } },
          { id: "bot-daily", name: "DailyBot", paused: false, chats: { count: 1 } },
          { id: "bot-codex", name: "Codex", paused: false, chats: { count: 1 } },
        ],
      });
    }
    if (args[0] === "bot" && args[1] === "chats") return ok({ chats: [] });
    if (args[0] === "orchestration") return ok({});
    if (args[2] === "list") {
      const botIdx = args.indexOf("--bot");
      const bot = botIdx >= 0 ? args[botIdx + 1] : undefined;
      if (args.includes("in-progress")) {
        if (bot === "Forge" || !bot) {
          return ok({
            items: [{ number: 12, title: "ATLAS スマホ版レイアウト確認", description: "4コマと3図解のレスポンシブ確認を実施中" }],
            counts: { in_progress: 1 },
          });
        }
        if (bot === "Codex") {
          return ok({
            items: [{ number: 18, title: "回帰テストの最終検証", description: "E2Eと型チェックを実行中" }],
            counts: { in_progress: 1 },
          });
        }
        return ok({ items: [], counts: {} });
      }
      if (bot === "Forge") {
        return ok({
          items: [
            { number: 1, title: "独立リポジトリ版 LLM-Wiki (docs-wiki) の構築", chatTitle: "Workspace: 新しい独立リポジトリ", question: { eventId: "evt-atlas-1" } },
            { number: 3, title: "配布チェック項目の選定", chatTitle: "Workspace: 新しい独立リポジトリ", question: { eventId: "evt-multi-3" } },
          ],
          counts: { needs_you: 2, in_progress: 1 },
        });
      }
      if (bot === "DailyBot") {
        return ok({
          items: [{ number: 2, title: "Grok Bot レートリミット期間の運用", chatTitle: "Daily AI Primary Source X Draft", question: { eventId: "evt-daily-2" } }],
          counts: { needs_you: 1 },
        });
      }
      if (bot === "Codex") {
        return ok({ items: [], counts: { needs_you: 0, in_progress: 1 } });
      }
      return ok({ items: [], counts: {} });
    }
    if (args[2] === "show") {
      const n = Number(args[3]);
      if (n === 1) {
        return ok({
          item: {
            number: 1,
            owner: { name: "Forge" },
            title: "独立リポジトリ版 LLM-Wiki (docs-wiki) の構築",
            chatTitle: "Workspace: 新しい独立リポジトリ",
            status: "needs_you",
          },
          events: [
            {
              id: "evt-atlas-1",
              kind: "comment",
              actor: { kind: "bot" },
              data: {
                text: `${ATLAS_QUESTION}\nプレビュー: https://preview.example.com/a/preview\nリポジトリ: https://github.com/example/docs-wiki`,
                images: slidePaths.map((p, i) => ({ path: p, name: `atlas-preview-${i + 1}.png` })),
                ask: {
                  context: `${ATLAS_QUESTION}\nプレビュー: https://preview.example.com/a/preview\nリポジトリ: https://github.com/example/docs-wiki`,
                  questions: [
                    {
                      prompt: ATLAS_QUESTION,
                      recommended: 0,
                      options: [
                        { label: "この内容で完了する（共通スキル+コマンド運用で開始）", detail: "docs-wiki を正式公開し、共通スキルから利用開始します" },
                        { label: "完了+全 Bot の基本設定へ2行の案内文も展開する", detail: "全 Bot の基本設定へ 2行の参照案内も同時に追加します" },
                        { label: "完了+専任の司書 Bot (Librarian) の作成カードも追加する", detail: "完了後に Librarian Bot 作成用の初期タスクも起票します" },
                        { label: "さらに調整・追加したい箇所がある", detail: "完了せず、フィードバックに合わせて説明書を更新します" },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        });
      }
      if (n === 2) {
        return ok({
          item: {
            number: 2,
            owner: { name: "DailyBot" },
            title: "Grok Bot レートリミット期間の運用",
            chatTitle: "Daily AI Primary Source X Draft",
            status: "needs_you",
          },
          events: [
            {
              id: "evt-daily-2",
              kind: "comment",
              actor: { kind: "bot" },
              data: {
                text: `本番公開向け定時バッチの確認です。${DAILY_QUESTION}`,
                ask: {
                  context: `本番公開向け定時バッチの確認です。${DAILY_QUESTION}`,
                  questions: [
                    {
                      prompt: DAILY_QUESTION,
                      recommended: 0,
                      options: [
                        { label: "12/16 06:22 まで自動停止して待機する", detail: "レートリミット回復まで定時実行をスキップします" },
                        { label: "補助ソースのみで下書き生成を継続する", detail: "Grok Bot 抜きで一次情報の下書きだけ作成します" },
                        { label: "手動トリガー時のみ実行へ切り替える", detail: "定時スケジュールを止め、必要なときだけ起動します" },
                        { label: "代替モデルへ一時切替して通常運用する", detail: "06:22 までのあいだ代替検索経路で運用します" },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        });
      }
      return ok({
        item: {
          number: 3,
          owner: { name: "Forge" },
          title: "配布チェック項目の選定",
          chatTitle: "Workspace: 新しい独立リポジトリ",
          status: "needs_you",
        },
        events: [
          {
            id: "evt-multi-3",
            kind: "comment",
            actor: { kind: "bot" },
            data: {
              text: "今回チェックに含める検証項目を複数選んでください。",
              ask: {
                context: "今回チェックに含める検証項目を複数選んでください。",
                questions: [
                  {
                    prompt: "今回チェックに含める検証項目を複数選んでください。",
                    multi: true,
                    options: [
                      { label: "393px スマホ縦ライン揃えの確認" },
                      { label: "1440px PC レイアウトの確認" },
                      { label: "和欧混植・禁則改行の確認" },
                      { label: "Plan B 会話と回答履歴の確認" },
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
}

async function saveShot(page: Page, name: string): Promise<string> {
  await sleep(120);
  const path = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(path, clean);
  verifyCoreChunksOnly(path);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  const expectedW = (await page.evaluate(() => innerWidth)) * 2;
  assert.equal(view.getUint32(16, false), expectedW, `${name}: expected @2x width ${expectedW}`);
  return path;
}

async function setSkin(page: Page, scheme: string, mode: "light" | "dark"): Promise<void> {
  await page.evaluate(
    ([s, m]) => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
      w.swipedeckPrefs?.set({ scheme: s, mode: m });
    },
    [scheme, mode] as const,
  );
  await sleep(140);
}

/** Renders a clean multi-panel comparison PNG at @2x with IHDR/IDAT/IEND only. */
async function buildComposite(
  browser: Browser,
  outName: string,
  title: string,
  panels: Array<{ badge: string; label: string; imgPath: string }>,
  width: number,
  height: number,
  cols = panels.length,
): Promise<void> {
  const ctx = await browser.newContext({
    viewport: { width, height },
    screen: { width, height },
    deviceScaleFactor: 2,
    locale: "ja-JP",
  });
  const page = await ctx.newPage();
  const dataUrls = panels.map((p) => ({
    badge: p.badge,
    label: p.label,
    src: `data:image/png;base64,${readFileSync(p.imgPath).toString("base64")}`,
  }));
  await page.setContent(`
    <!doctype html>
    <html lang="ja">
    <head><meta charset="utf-8"><style>
      * { box-sizing: border-box; }
      body {
        margin: 0; width: ${width}px; height: ${height}px; padding: 20px 24px 22px;
        background: #121519; color: #F4F6FA;
        font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif;
        display: flex; flex-direction: column; gap: 14px;
      }
      header { display: flex; align-items: baseline; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 10px; }
      h1 { margin: 0; font-size: 16px; font-weight: 750; letter-spacing: -0.015em; }
      .sub { font-family: ui-monospace, Menlo, monospace; font-size: 11px; color: #9BA5B4; }
      .grid { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: 16px; }
      figure { margin: 0; display: flex; flex-direction: column; gap: 6px; min-height: 0; }
      figcaption { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 650; color: #E4EAF2; }
      figcaption span { font-family: ui-monospace, Menlo, monospace; font-size: 10px; padding: 2px 7px; border-radius: 999px; background: rgba(255,255,255,0.09); color: #A8C7FA; }
      .frame { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; background: #0B0D10; border: 1px solid rgba(255,255,255,0.14); border-radius: 14px; overflow: hidden; padding: 6px; }
      img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 8px; display: block; }
    </style></head>
    <body>
      <header>
        <h1>${title}</h1>
        <span class="sub">SwipeDeck Integrated (931d024 + Plan B) · @2x</span>
      </header>
      <div class="grid">
        ${dataUrls
          .map(
            (d) => `<figure><figcaption><span>${d.badge}</span>${d.label}</figcaption><div class="frame"><img src="${d.src}" alt="" /></div></figure>`,
          )
          .join("")}
      </div>
    </body>
    </html>
  `);
  await page.evaluate(async () => {
    await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => {})));
  });
  await saveShot(page, outName);
  await ctx.close();
}

/** Verifies Option B single horizontal bar: 複数選択 left + 原文 right, >= 44px hit targets, horizontal gap >= 30px, center-hittable, descender-safe links, hidden scrollbars. */
async function assertUtilityHitTargets(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => {
    const orig = document.querySelector<HTMLElement>('[data-testid="card-original-btn"]')!;
    const multi = document.querySelector<HTMLElement>('[data-testid="opts-multi-toggle"]')!;
    const scroll = document.querySelector<HTMLElement>("#card .card-scroll")!;
    const or = orig.getBoundingClientRect();
    const mr = multi.getBoundingClientRect();
    const origAfter = getComputedStyle(orig, "::after");
    const multiBefore = getComputedStyle(multi, "::before");

    const origHitH = parseFloat(origAfter.height);
    const origCenterY = (or.top + or.bottom) / 2;
    const multiHitH = parseFloat(multiBefore.height);
    const multiCenterY = (mr.top + mr.bottom) / 2;

    const hitAt = (el: HTMLElement, x: number, y: number) => document.elementFromPoint(x, y)?.closest("button") === el;
    const origMidX = or.left + or.width / 2;
    const multiMidX = mr.left + mr.width / 2;
    const hitOrig = hitAt(orig, origMidX, origCenterY);
    const hitOrigTop = hitAt(orig, origMidX, origCenterY - 21);
    const hitOrigBottom = hitAt(orig, origMidX, origCenterY + 21);
    const hitMulti = hitAt(multi, multiMidX, multiCenterY);
    const hitMultiTop = hitAt(multi, multiMidX, multiCenterY - 21);
    const hitMultiBottom = hitAt(multi, multiMidX, multiCenterY + 21);
    const origTap = getComputedStyle(orig).getPropertyValue("-webkit-tap-highlight-color");
    const multiTap = getComputedStyle(multi).getPropertyValue("-webkit-tap-highlight-color");
    const multiBeforeOrigInDom = (multi.compareDocumentPosition(orig) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const detached = !!orig.closest(".decision-tools")?.classList.contains("pinned-tools");

    const linkTexts = [...document.querySelectorAll<HTMLElement>('[data-testid="card-link-pill"] .clp-text')].map((el) => {
      const cs = getComputedStyle(el);
      const fs = parseFloat(cs.fontSize);
      const lh = parseFloat(cs.lineHeight);
      return {
        fs: Math.round(fs * 100) / 100,
        lh: Math.round(lh * 100) / 100,
        ratio: Math.round((lh / fs) * 100) / 100,
        scrollH: el.scrollHeight,
        clientH: el.clientHeight,
      };
    });

    const scrollStyle = getComputedStyle(scroll);

    return {
      origVisH: Math.round(or.height * 10) / 10,
      multiVisH: Math.round(mr.height * 10) / 10,
      origHitH: Math.round(origHitH * 100) / 100,
      multiHitH: Math.round(multiHitH * 100) / 100,
      midYDiff: Math.round(Math.abs(origCenterY - multiCenterY) * 100) / 100,
      horizGap: Math.round((or.left - mr.right) * 100) / 100,
      hitOrig,
      hitOrigTop,
      hitOrigBottom,
      hitMulti,
      hitMultiTop,
      hitMultiBottom,
      origTap,
      multiTap,
      multiBeforeOrigInDom,
      detached,
      linkTexts,
      scrollbarWidth: scrollStyle.scrollbarWidth,
      scrollPaddingRight: scrollStyle.paddingRight,
    };
  });
  assert(m.origVisH >= 24 && m.origVisH <= 26, `${label}: 原文 visible height=${m.origVisH}px`);
  assert(m.multiVisH >= 24 && m.multiVisH <= 26, `${label}: 複数選択 visible height=${m.multiVisH}px`);
  assert(m.origHitH >= 44, `${label}: 原文::after hit height=${m.origHitH}px < 44px (${JSON.stringify(m)})`);
  assert(m.multiHitH >= 44, `${label}: 複数選択::before hit height=${m.multiHitH}px < 44px (${JSON.stringify(m)})`);
  assert(m.midYDiff <= 2, `${label}: 原文 & 複数選択 not on 1 horizontal row (midYDiff=${m.midYDiff}px, ${JSON.stringify(m)})`);
  assert(m.horizGap >= 30, `${label}: horizontal separation=${m.horizGap}px < 30px (${JSON.stringify(m)})`);
  assert(m.hitOrig && m.hitOrigTop && m.hitOrigBottom, `${label}: elementFromPoint missed 原文 44px hit range (${JSON.stringify(m)})`);
  assert(m.hitMulti && m.hitMultiTop && m.hitMultiBottom, `${label}: elementFromPoint missed 複数選択 44px hit range (${JSON.stringify(m)})`);
  assert.equal(m.origTap, "rgba(0, 0, 0, 0)", `${label}: 原文 tap highlight must be transparent (${m.origTap})`);
  assert.equal(m.multiTap, "rgba(0, 0, 0, 0)", `${label}: 複数選択 tap highlight must be transparent (${m.multiTap})`);
  assert(m.multiBeforeOrigInDom, `${label}: DOM/tab order must place 複数選択 before 原文 (${JSON.stringify(m)})`);
  assert(!m.detached, `${label}: decision-tools unexpectedly detached to card bottom (${JSON.stringify(m)})`);
  assert.equal(m.scrollbarWidth, "none", `${label}: card-scroll scrollbarWidth=${m.scrollbarWidth}`);
  assert.equal(m.scrollPaddingRight, "0px", `${label}: card-scroll paddingRight=${m.scrollPaddingRight}`);
  for (const lt of m.linkTexts) {
    assert(lt.lh >= 1.3 * lt.fs, `${label}: link descender lineHeight ${lt.lh} < 1.3*${lt.fs} (${JSON.stringify(lt)})`);
    assert(lt.scrollH <= lt.clientH + 1, `${label}: link text clipped vertically (${JSON.stringify(lt)})`);
  }
}

/** Verifies active filter pill (#app > .ledbar .led[aria-pressed="true"] and .cnt) clears WCAG AA (>= minRatio). */
async function assertActiveLedContrast(page: Page, label: string, minRatio = 4.5): Promise<void> {
  const m = await page.evaluate(() => {
    const parseRgba = (css: string): [number, number, number, number] => {
      const c = document.createElement("canvas");
      c.width = 1;
      c.height = 1;
      const g = c.getContext("2d")!;
      g.clearRect(0, 0, 1, 1);
      g.fillStyle = css;
      g.fillRect(0, 0, 1, 1);
      const [r = 0, gr = 0, b = 0, a = 0] = g.getImageData(0, 0, 1, 1).data;
      return [r, gr, b, a / 255];
    };
    const blend = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3]),
    ];
    const lum = ([r, g, b]: [number, number, number]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const measure = (sel: string) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return null;
      const chain: HTMLElement[] = [];
      for (let n: HTMLElement | null = el; n; n = n.parentElement) chain.unshift(n);
      let bg: [number, number, number] = [255, 255, 255];
      const canvasVar = getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim();
      if (canvasVar) {
        const cv = parseRgba(canvasVar);
        if (cv[3] > 0) bg = blend(cv, bg);
      }
      for (const n of chain) {
        const b = parseRgba(getComputedStyle(n).backgroundColor);
        if (b[3] > 0) bg = blend(b, bg);
      }
      const fg = blend(parseRgba(getComputedStyle(el).color), bg);
      const l1 = lum(fg);
      const l2 = lum(bg);
      return {
        cr: Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100,
        fg: fg.map(Math.round),
        bg: bg.map(Math.round),
      };
    };
    return {
      led: measure('#app > .ledbar .led[aria-pressed="true"]'),
      cnt: measure('#app > .ledbar .led[aria-pressed="true"] .cnt'),
    };
  });
  assert(m.led && m.led.cr >= minRatio, `${label}: active .led contrast=${m.led?.cr} < ${minRatio} (${JSON.stringify(m)})`);
  assert(m.cnt && m.cnt.cr >= minRatio, `${label}: active .led .cnt contrast=${m.cnt?.cr} < ${minRatio} (${JSON.stringify(m)})`);
}

/** Computes WCAG 2.1 contrast ratio between two resolved CSS colors in the live page. */
async function cssContrast(page: Page, fgCss: string, bgCss: string): Promise<number> {
  return page.evaluate(
    ([fg, bg]) => {
      const toRgb = (css: string) => {
        const c = document.createElement("canvas");
        c.width = 1;
        c.height = 1;
        const g = c.getContext("2d")!;
        g.fillStyle = css;
        g.fillRect(0, 0, 1, 1);
        const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
        return [r!, gr!, b!];
      };
      const lum = ([r, g, b]: number[]) => {
        const ch = [r, g, b].map((v) => {
          const s = v! / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
      };
      const l1 = lum(toRgb(fg));
      const l2 = lum(toRgb(bg));
      return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
    },
    [fgCss, bgCss] as const,
  );
}

/** Verifies none of the protected tokens split across two client rects in an element. */
async function assertUnbrokenTokens(page: Page, selector: string, tokens: string[], label: string): Promise<void> {
  const failures = await page.evaluate(
    ({ sel, list }) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return [`missing selector ${sel}`];
      const text = el.textContent ?? "";
      const out: string[] = [];
      for (const tok of list) {
        const idx = text.indexOf(tok);
        if (idx < 0) continue;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let pos = 0;
        let startNode: Text | null = null;
        let startOff = 0;
        let endNode: Text | null = null;
        let endOff = 0;
        while (walker.nextNode()) {
          const n = walker.currentNode as Text;
          const len = n.data.length;
          if (!startNode && pos + len > idx) {
            startNode = n;
            startOff = idx - pos;
          }
          if (startNode && pos + len >= idx + tok.length) {
            endNode = n;
            endOff = idx + tok.length - pos;
            break;
          }
          pos += len;
        }
        if (!startNode || !endNode) {
          out.push(`${tok}: range not found`);
          continue;
        }
        const range = document.createRange();
        range.setStart(startNode, startOff);
        range.setEnd(endNode, endOff);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
        const ys = new Set(rects.map((r) => Math.round(r.top / 4)));
        if (ys.size > 1) out.push(`${tok} split across ${ys.size} lines`);
      }
      return out;
    },
    { sel: selector, list: tokens },
  );
  assert.deepEqual(failures, [], `${label}: broken protected tokens: ${failures.join("; ")}`);
}

async function run(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-integrated-e2e-"));
  const base23Dir = mkdtempSync(join(tmpdir(), "swipedeck-base-23a0c3a-"));
  const slides = writeSyntheticSlides(tmp);
  const secret = randomUUID() + randomUUID();

  const { app: newApp, server: newServer } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "all",
    runner: bothLists(makeFakeOrca(slides)),
    liveEnabled: true,
    ssePollMs: 10_000,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    inboxToken: secret,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const newUrl = newServer.url.origin;

  newApp.providerRegistry.history.add({
    agent: "Forge",
    title: "説明書の構成",
    summary: "図解に加えて4コマも載せる",
    kind: "decide",
    source: "orca",
    cardId: "orca:Forge:27",
    itemNumber: 27,
  });
  newApp.providerRegistry.history.add({
    agent: "Forge",
    title: "テスト環境への反映範囲",
    summary: "ローカル環境で先に確認する",
    kind: "decide",
    source: "orca",
    cardId: "orca:Forge:25",
    itemNumber: 25,
  });
  newApp.providerRegistry.history.add({
    agent: "Forge",
    title: "オーナー向けガイドの配布形式",
    summary: "HTML と PDF を用意する",
    kind: "decide",
    source: "orca",
    cardId: "orca:Forge:24",
    itemNumber: 24,
  });

  const forgeChannelId = randomUUID();
  const chatRpc = async (body: object) => {
    const res = await fetch(`${newUrl}/api/inbox/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ agent: "Forge", session: "Workspace: 新しい独立リポジトリ", channelId: forgeChannelId, ...body }),
    });
    assert.equal(res.status, 200);
    return res.json() as Promise<{ messages?: Array<{ id: string; text: string }> }>;
  };
  await chatRpc({ action: "poll" });

  let baseServer: { stop(close?: boolean): void; url: URL } | null = null;
  let browser: Browser | null = null;

  try {
    const extract = Bun.spawnSync(["sh", "-c", `git archive 23a0c3a | tar -x -C "${base23Dir}"`], { cwd: ROOT });
    assert.equal(extract.exitCode, 0, `git archive 23a0c3a failed: ${extract.stderr.toString()}`);
    const build23 = Bun.spawnSync(["bun", "scripts/build.ts"], { cwd: base23Dir });
    assert.equal(build23.exitCode, 0, `build 23a0c3a failed: ${build23.stderr.toString()}`);

    const baseMod = (await import(join(base23Dir, "src/server/index.ts"))) as typeof import("../../src/server/index");
    const baseAvatarsMod = (await import(join(base23Dir, "src/server/bot-avatars.ts"))) as typeof import("../../src/server/bot-avatars");
    const baseSecMod = (await import(join(base23Dir, "src/server/security.ts"))) as typeof import("../../src/server/security");
    const started23 = baseMod.startServer({
      host: "127.0.0.1",
      port: 0,
      providers: "orca",
      runner: bothLists(makeFakeOrca(slides)),
      liveEnabled: true,
      ssePollMs: 10_000,
      mediaPolicy: baseSecMod.buildMediaPolicy({ roots: [tmp] }),
      allowedHosts: baseSecMod.buildAllowedHosts(""),
      lexiconPath: join(tmp, "LEXICON-23.md"),
      historyStorePath: null,
      inboxStorePath: null,
      botAvatars: new baseAvatarsMod.BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
      log: () => {},
    });
    baseServer = started23.server;
    const base23Url = started23.server.url.origin;

    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });

    // =========================================================================
    // 1. Mobile 393×852 @2x — ATLAS, DailyBot, Alignment, Selected vs 推奨, 原文, Viewer Compare, Plan B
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

    await page.goto(`${newUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("#card:visible");
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await sleep(200);

    assert.equal(await page.getAttribute("#card", "data-card-id"), "orca:Forge:1");

    // Zero redundant strip bar, zero no-plain notice, 4 thumbnail badges
    assert.equal(await page.locator(".cm-strip-meta, [data-testid=media-view-toggle], [data-testid=no-plain]").count(), 0, "redundant strip bar & no-plain removed");
    assert.equal(await page.locator(".cm-badge").count(), 4, "4 thumbnail index badges shown");
    assert.equal((await page.locator(".cm-badge").first().textContent())?.trim(), "1/4 写真");

    // Simultaneous working orbit ring + needs-you amber dot on Forge
    const forgeRail = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="bot-led-Forge"]')!;
      const dot = el.querySelector<HTMLElement>(".dot")!;
      const arc = el.querySelector<SVGElement>("svg.orbit-arc");
      return {
        led: el.dataset.led,
        working: el.dataset.working,
        dotVisible: getComputedStyle(dot).display !== "none",
        hasArc: !!arc && getComputedStyle(arc).display !== "none",
      };
    });
    assert(forgeRail.led === "needs-you" && forgeRail.working === "true" && forgeRail.dotVisible && forgeRail.hasArc, `simultaneous dot+orbit on Forge: ${JSON.stringify(forgeRail)}`);

    // 393px vertical line alignment (12px outer frame & ALL / 24px card text & symbol)
    const grid = await page.evaluate(() => {
      const allRect = document.querySelector<HTMLElement>('[data-testid="bot-led-all"]')!.getBoundingClientRect();
      const cardRect = document.getElementById("card")!.getBoundingClientRect();
      const decideRect = document.querySelector<HTMLElement>('[data-testid="card-decide"]')!.getBoundingClientRect();
      const optRect = document.querySelector<HTMLElement>("#card .opt")!.getBoundingClientRect();
      const barRect = document.querySelector<SVGRectElement>(".hdr-mark rect")!.getBoundingClientRect();
      const origRect = document.querySelector<HTMLElement>('[data-testid="card-original-btn"]')!.getBoundingClientRect();
      const multiRect = document.querySelector<HTMLElement>('[data-testid="opts-multi-toggle"]')!.getBoundingClientRect();
      const linkRects = [...document.querySelectorAll<HTMLElement>('[data-testid="card-link-pill"]')].map((el) => el.getBoundingClientRect());
      return {
        allLeft: Math.round(allRect.left * 10) / 10,
        cardLeft: Math.round(cardRect.left * 10) / 10,
        decideLeft: Math.round(decideRect.left * 10) / 10,
        optLeft: Math.round(optRect.left * 10) / 10,
        symbolBarLeft: Math.round(barRect.left * 10) / 10,
        origRight: Math.round(origRect.right * 10) / 10,
        origMidY: Math.round(((origRect.top + origRect.bottom) / 2) * 10) / 10,
        multiMidY: Math.round(((multiRect.top + multiRect.bottom) / 2) * 10) / 10,
        multiLeft: Math.round(multiRect.left * 10) / 10,
        optRight: Math.round(optRect.right * 10) / 10,
        origH: Math.round(origRect.height),
        multiH: Math.round(multiRect.height),
        linkCount: linkRects.length,
        linksSingleRowAboveTools:
          linkRects.length === 2
          && Math.abs(linkRects[0]!.top - linkRects[1]!.top) <= 2
          && linkRects.every((r) => r.bottom <= origRect.top + 1),
        decideFullWidth: decideRect.width >= cardRect.width - 28,
        origHasSvg: !!document.querySelector('[data-testid="card-original-btn"] svg'),
        origText: document.querySelector('[data-testid="card-original-btn"]')?.textContent,
      };
    });
    assert(Math.abs(grid.allLeft - 12) <= 1, `ALL left=${grid.allLeft} (expected 12)`);
    assert(Math.abs(grid.cardLeft - 12) <= 1, `card left=${grid.cardLeft} (expected 12)`);
    assert(Math.abs(grid.decideLeft - 24) <= 1, `headline left=${grid.decideLeft} (expected 24)`);
    assert(Math.abs(grid.optLeft - 24) <= 1, `opt left=${grid.optLeft} (expected 24)`);
    assert(Math.abs(grid.symbolBarLeft - 24) <= 1.2, `symbol bar left=${grid.symbolBarLeft} (expected ~24)`);
    assert(Math.abs(grid.multiLeft - 24) <= 1, `複数選択 flush with 24px left rail: ${grid.multiLeft}`);
    assert(Math.abs(grid.origRight - grid.optRight) <= 1.5, `原文 flush with right rail: ${grid.origRight} vs ${grid.optRight}`);
    assert(Math.abs(grid.origMidY - grid.multiMidY) <= 2, `原文 & 複数選択 on 1 horizontal row: ${JSON.stringify(grid)}`);
    assert(grid.origH >= 24 && grid.origH <= 26, `原文 visible pill height=${grid.origH} (expected 24-26px)`);
    assert(grid.multiH >= 24 && grid.multiH <= 26, `複数選択 visible pill height=${grid.multiH} (expected 24-26px)`);
    assert(grid.linkCount === 2 && grid.linksSingleRowAboveTools, `2 links on 1 horizontal row above tools: ${JSON.stringify(grid)}`);
    assert(grid.decideFullWidth, `headline full width: ${JSON.stringify(grid)}`);
    assert(grid.origHasSvg && grid.origText === "原文", `原文 has document SVG & exact text: ${JSON.stringify(grid)}`);
    await assertUtilityHitTargets(page, "ATLAS 393px");

    // Byte-identical textContent & unbroken protected tokens on ATLAS
    assert.equal(await page.textContent('[data-testid="card-decide"]'), ATLAS_QUESTION);
    await assertUnbrokenTokens(page, '[data-testid="card-decide"]', ["ATLAS", "4コマ全5話+3図解", "「全編漫画×図解版」", "docs-wiki"], "ATLAS 393px");

    const p01Path = await saveShot(page, "p01-atlas-mobile-cobalt.png");
    await setSkin(page, "cobalt", "dark");
    await saveShot(page, "p02-atlas-mobile-dark.png");

    // Multi-select dark shot (p12-atlas-multi-dark.png) + zero horizontal jump checkbox alignment & badge bounds
    const singleArrowLeft = await page.evaluate(() => {
      const ar = document.querySelector<HTMLElement>("#card .direction-set .opt .opt-ar")!;
      return Math.round(ar.getBoundingClientRect().left * 10) / 10;
    });
    await page.locator('[data-testid="opts-multi-toggle"]').click();
    await sleep(100);
    for (const idx of [0, 1, 2, 3]) {
      const btn = page.locator(`[data-testid="opt-check-${idx}"]`);
      if ((await btn.getAttribute("aria-checked")) !== "true") {
        await btn.click();
        await sleep(60);
      }
    }
    const multiMetrics = await page.evaluate(() => {
      const checks = [...document.querySelectorAll<HTMLElement>("#card .direction-set[data-select='multi'] .opt.multi > .opt-check")];
      const badge = document.querySelector<HTMLElement>('[data-testid="opts-multi-badge"]')!;
      const multi = document.querySelector<HTMLElement>('[data-testid="opts-multi-toggle"]')!;
      const orig = document.querySelector<HTMLElement>('[data-testid="card-original-btn"]')!;
      const scroll = document.querySelector<HTMLElement>("#card .card-scroll")!;
      const br = badge.getBoundingClientRect();
      const mr = multi.getBoundingClientRect();
      const or = orig.getBoundingClientRect();
      const sr = scroll.getBoundingClientRect();
      return {
        checkCount: checks.length,
        checkLefts: checks.map((c) => Math.round(c.getBoundingClientRect().left * 10) / 10),
        badgeText: badge.textContent?.trim(),
        badgeRight: Math.round(br.right * 10) / 10,
        badgeLeft: Math.round(br.left * 10) / 10,
        multiLeft: Math.round(mr.left * 10) / 10,
        multiRight: Math.round(mr.right * 10) / 10,
        origRight: Math.round(or.right * 10) / 10,
        scrollRight: Math.round(sr.right * 10) / 10,
        sameRow: Math.abs((br.top + br.bottom) / 2 - (mr.top + mr.bottom) / 2) <= 2,
      };
    });
    assert.equal(multiMetrics.checkCount, 4, `all 4 multi checkboxes are direct grid-column 1 children: ${JSON.stringify(multiMetrics)}`);
    for (const cl of multiMetrics.checkLefts) {
      assert(Math.abs(cl - singleArrowLeft) <= 2, `multi checkbox left=${cl} vs single arrow left=${singleArrowLeft} (> 2px jump)`);
    }
    assert.equal(multiMetrics.badgeText, "4/4", `expected 4/4 badge: ${JSON.stringify(multiMetrics)}`);
    assert(multiMetrics.sameRow, `multi badge on same row as pill: ${JSON.stringify(multiMetrics)}`);
    assert(multiMetrics.multiRight <= multiMetrics.badgeLeft + 1, `badge sits cleanly right of multi pill: ${JSON.stringify(multiMetrics)}`);
    assert(multiMetrics.badgeRight <= multiMetrics.scrollRight - 1, `badge inside card bounds: ${JSON.stringify(multiMetrics)}`);
    assert(multiMetrics.multiRight <= multiMetrics.scrollRight + 1, `multi pill inside card bounds: ${JSON.stringify(multiMetrics)}`);
    await saveShot(page, "p12-atlas-multi-dark.png");
    // Toggle multi-select back off cleanly for the remaining single-select shots
    await page.locator('[data-testid="opts-multi-toggle"]').click();
    await sleep(100);

    // Selected opt2 vs receding unselected 推奨 badge
    await setSkin(page, "cobalt", "light");
    await page.locator('[data-testid="opt-left"]').click();
    await sleep(100);
    const selVsRec = await page.evaluate(() => {
      const opt1 = document.querySelector<HTMLElement>('[data-testid="opt-right"]')!;
      const opt2 = document.querySelector<HTMLElement>('[data-testid="opt-left"]')!;
      const rec = opt1.querySelector<HTMLElement>(".opt-rec")!;
      return {
        opt1Selected: opt1.classList.contains("is-selected"),
        opt2Selected: opt2.classList.contains("is-selected"),
        opt1Bg: getComputedStyle(opt1).backgroundColor,
        opt2Bg: getComputedStyle(opt2).backgroundColor,
        recBg: getComputedStyle(rec).backgroundColor,
        ctaBg: getComputedStyle(document.querySelector(".card-confirm-bar")!).backgroundColor,
      };
    });
    assert(!selVsRec.opt1Selected && selVsRec.opt2Selected, "option 2 selected");
    assert.notEqual(selVsRec.opt1Bg, selVsRec.opt2Bg, "selected option has distinct brighter surface");
    assert.notEqual(selVsRec.recBg, selVsRec.ctaBg, "unselected 推奨 badge recedes instead of matching solid CTA");
    await saveShot(page, "p03-atlas-selected-opt2.png");

    // Interactive 原文 sheet synced with card + Round 2 checks
    await page.locator('[data-testid="card-original-btn"]').click();
    await page.waitForSelector("#origBackdrop:not([hidden])");
    await sleep(140);
    assert.equal(await page.locator('[data-testid="orig-choice-1"]').getAttribute("aria-pressed"), "true", "原文 opens with option 2 synced");
    // Check gentle dimming scrim on 原文 (zero heavy backdrop blur) and restored frosted blur on Settings
    const scrimBlur = await page.evaluate(() => getComputedStyle(document.getElementById("origBackdrop")!).backdropFilter);
    assert(scrimBlur === "none" || scrimBlur === "", `origBackdrop blur should be none, got ${scrimBlur}`);
    await page.locator('[data-testid="orig-close-btn"]').click();
    await page.waitForSelector("#origBackdrop", { state: "hidden" });
    await page.locator('[data-testid="open-settings-btn"]').click();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    await sleep(350);
    const settingsBlur = await page.evaluate(() => getComputedStyle(document.getElementById("settingsBackdrop")!).backdropFilter);
    assert(settingsBlur.includes("blur(10px)"), `settingsBackdrop should include blur(10px), got ${settingsBlur}`);
    await page.locator("#settingsClose").click();
    await page.waitForSelector("#settingsBackdrop", { state: "hidden" });
    await page.locator('[data-testid="card-original-btn"]').click();
    await page.waitForSelector("#origBackdrop:not([hidden])");
    await sleep(140);

    await page.locator('[data-testid="orig-choice-2"]').click();
    // 931d024 mobile UX: single-choice selection inside 原文 closes the sheet and syncs the card without submitting
    await page.waitForSelector("#origBackdrop", { state: "hidden" });
    assert.equal(await page.locator("#card .opt.d-up.is-selected").count(), 1, "underlying card synced to option 3");
    assert.equal(await page.locator("#undoToast").isHidden(), true, "原文 selection never submits");
    await page.locator('[data-testid="card-original-btn"]').click();
    await page.waitForSelector("#origBackdrop:not([hidden])");
    await sleep(140);
    assert.equal(await page.locator('[data-testid="orig-choice-2"]').getAttribute("aria-pressed"), "true", "reopened 原文 shows option 3 synced");

    // Round 2 P1-1, P2-1, P2-2 checks
    const origAudit = await page.evaluate(() => {
      const unselectedLi = document.querySelector<HTMLElement>(".or-opts li:not(.is-picked)")!;
      const unselectedPick = unselectedLi.querySelector<HTMLElement>(".or-pick")!;
      const label = document.querySelector<HTMLElement>(".or-opts li .opt-label")!;
      const tokenSpan = document.querySelector<HTMLElement>(".or-opts li .opt-label span");
      const linkHrefs = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="orig-links"] a')].map((a) => a.href);
      const hasNoneLi = !!document.querySelector('[data-testid="orig-links"] li.none');
      return {
        pickBorder: getComputedStyle(unselectedPick).borderColor,
        liBg: getComputedStyle(unselectedLi).backgroundColor,
        labelColor: getComputedStyle(label).color,
        labelSize: getComputedStyle(label).fontSize,
        spanColor: tokenSpan ? getComputedStyle(tokenSpan).color : null,
        spanSize: tokenSpan ? getComputedStyle(tokenSpan).fontSize : null,
        linkHrefs,
        hasNoneLi,
      };
    });
    const radioCr = await cssContrast(page, origAudit.pickBorder, origAudit.liBg);
    assert(radioCr >= 3.2, `原文 unselected radio border contrast=${radioCr}:1 < 3.2:1 (${JSON.stringify(origAudit)})`);
    assert(!origAudit.hasNoneLi && origAudit.linkHrefs.length === 2, `原文 shows both reference links without リンクなし: ${JSON.stringify(origAudit.linkHrefs)}`);
    assert(origAudit.spanColor === origAudit.labelColor && origAudit.spanSize === origAudit.labelSize, `原文 option token ink/size matches label: ${JSON.stringify(origAudit)}`);
    await saveShot(page, "p06-original-sheet-synced.png");
    await page.locator('[data-testid="orig-close-btn"]').click();
    await page.waitForSelector("#origBackdrop", { state: "hidden" });

    // Fullscreen Viewer Compare mode + Round 2 P2-3 opaque pills above divider
    await page.locator('[data-testid="card-media-open-0"]').click();
    await page.waitForSelector("#fs:not([hidden])");
    await page.locator('[data-testid="fs-compare-btn"]').click();
    await page.waitForSelector('[data-testid="fs-compare-slider"]');
    const cmpBox = (await page.locator('[data-testid="fs-compare-slider"]').boundingBox())!;
    await page.mouse.move(cmpBox.x + cmpBox.width * 0.5, cmpBox.y + cmpBox.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(cmpBox.x + cmpBox.width * 0.4, cmpBox.y + cmpBox.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await sleep(120);
    const cmpPillAudit = await page.evaluate(() => {
      const pill = document.querySelector<HTMLElement>('[data-testid="fs-compare-pill-before"]')!;
      const divider = document.querySelector<HTMLElement>('[data-testid="fs-compare-slider"] .cmp-divider')!;
      const bg = getComputedStyle(pill).backgroundColor;
      const m = bg.match(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/);
      const alpha = m ? (m[1] === undefined ? 1 : parseFloat(m[1])) : 0;
      return {
        pillZ: Number(getComputedStyle(pill).zIndex) || 0,
        dividerZ: Number(getComputedStyle(divider).zIndex) || 0,
        alpha,
        bg,
      };
    });
    assert(cmpPillAudit.pillZ > cmpPillAudit.dividerZ && cmpPillAudit.alpha >= 0.92, `compare pill opacity/z-index: ${JSON.stringify(cmpPillAudit)}`);
    await saveShot(page, "p07-viewer-compare.png");
    await page.locator('[data-testid="fs-close-btn"]').click();
    await page.waitForSelector("#fs", { state: "hidden" });

    // DailyBot card (#2): full-width headline, unbroken tokens, >= 44px non-overlapping utility hit targets
    while ((await page.getAttribute("#card", "data-card-id")) !== "orca:DailyBot:2") {
      await page.locator('[data-testid="card-in-next-btn"]').click();
      await sleep(120);
    }
    assert.equal(await page.textContent('[data-testid="card-decide"]'), DAILY_QUESTION);
    await assertUnbrokenTokens(page, '[data-testid="card-decide"]', ["12/16 06:22", "Grok Bot", "DailyBot"], "DailyBot 393px");
    await setSkin(page, "cobalt", "light");
    const dailyFullWidth = await page.evaluate(() => {
      const cardRect = document.getElementById("card")!.getBoundingClientRect();
      const decideRect = document.querySelector<HTMLElement>('[data-testid="card-decide"]')!.getBoundingClientRect();
      return decideRect.width >= cardRect.width - 28;
    });
    assert(dailyFullWidth, "DailyBot headline must stay full width (never squished next to tools)");
    await assertUtilityHitTargets(page, "DailyBot 393px");
    const p04Path = await saveShot(page, "p04-daily-mobile-cobalt.png");
    await setSkin(page, "cobalt", "dark");
    await saveShot(page, "p05-daily-mobile-dark.png");

    // Plan B Agent Dialog (Messages + Reply + History + Dark/Light >= 3.2:1 composer border + squircle corners)
    await setSkin(page, "cobalt", "dark");
    await page.locator('[data-testid="bot-led-Forge"]').click();
    await page.locator("#agentDraft:visible").waitFor();
    await page.locator("#agentDraft").fill("スマホで見たときのサイズ感が気になる。");
    await page.locator("#agentSend").click();
    await page.waitForSelector(".thread-line.out[data-state=queued]");
    const polled = await chatRpc({ action: "poll" });
    assert.equal(polled.messages?.length, 1);
    await chatRpc({
      action: "reply",
      replyTo: polled.messages![0]!.id,
      requestId: randomUUID(),
      text: "スマホ幅のプレビューを4枚、カードに添付しました。",
    });
    await page.getByText("スマホ幅のプレビューを4枚、カードに添付しました。", { exact: true }).waitFor({ timeout: 6000 });

    const chatCorners = await page.evaluate(() => {
      const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!).getPropertyValue("corner-shape").trim();
      return {
        dialog: cs("#agentDialog"),
        bubble: cs("#agentDialog .thread-copy"),
        input: cs("#agentDialog .thread-input"),
        queue: cs("#agentDialog .thread-queue"),
        face: cs("#agentDialog .thread-face"),
        send: cs("#agentDialog .thread-send"),
      };
    });
    assert.equal(chatCorners.dialog, "superellipse(1.4)");
    assert.equal(chatCorners.bubble, "superellipse(1.4)");
    assert.equal(chatCorners.input, "superellipse(1.4)");
    assert.equal(chatCorners.queue, "superellipse(1.25)");
    assert(chatCorners.face === "round" || chatCorners.face === "superellipse(1)");
    assert(chatCorners.send === "round" || chatCorners.send === "superellipse(1)");

    const darkCompColors = await page.evaluate(() => ({
      border: getComputedStyle(document.querySelector("#agentDialog .thread-input")!).borderColor,
      sheetBg: getComputedStyle(document.querySelector("#agentDialog")!).backgroundColor,
    }));
    const darkCompCr = await cssContrast(page, darkCompColors.border, darkCompColors.sheetBg);
    assert(darkCompCr >= 3.2, `Dark Plan B composer border contrast=${darkCompCr}:1 < 3.2:1 (${JSON.stringify(darkCompColors)})`);

    const p08Path = await saveShot(page, "p08-agent-dialog-messages.png");
    await page.locator("#agentHistory").click();
    await page.waitForSelector(".thread-record");
    const p09Path = await saveShot(page, "p09-agent-dialog-history.png");

    await page.locator("#agentHistoryBack").click();
    await setSkin(page, "cobalt", "light");
    const lightCompColors = await page.evaluate(() => ({
      border: getComputedStyle(document.querySelector("#agentDialog .thread-input")!).borderColor,
      sheetBg: getComputedStyle(document.querySelector("#agentDialog")!).backgroundColor,
    }));
    const lightCompCr = await cssContrast(page, lightCompColors.border, lightCompColors.sheetBg);
    assert(lightCompCr >= 3.2, `Light Plan B composer border contrast=${lightCompCr}:1 < 3.2:1 (${JSON.stringify(lightCompColors)})`);
    const p11Path = await saveShot(page, "p11-agent-dialog-light.png");

    await page.locator("#agentClose").click();
    await page.waitForSelector("#agentDialog", { state: "hidden" });

    // Multi-width & 5-step fontScale verification (xs/sm/md/lg/xl × 360/393/430px)
    while ((await page.getAttribute("#card", "data-card-id")) !== "orca:Forge:1") {
      await page.locator('[data-testid="card-in-next-btn"]').click();
      await sleep(100);
    }
    for (const fs of ["xs", "sm", "md", "lg", "xl"] as const) {
      await page.evaluate((scale) => {
        const w = window as Window & { swipedeckPrefs?: { set: (p: { fontScale: string }) => void } };
        w.swipedeckPrefs?.set({ fontScale: scale });
      }, fs);
      await sleep(80);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      assert(ov, `fontScale=${fs}: zero horizontal overflow`);
    }
    await page.evaluate(() => {
      const w = window as Window & { swipedeckPrefs?: { set: (p: { fontScale: string }) => void } };
      w.swipedeckPrefs?.set({ fontScale: "md" });
    });

    for (const w of [360, 393, 430]) {
      await page.setViewportSize({ width: w, height: 852 });
      await sleep(100);
      await assertUnbrokenTokens(page, '[data-testid="card-decide"]', ["ATLAS", "「全編漫画×図解版」", "docs-wiki"], `ATLAS ${w}px`);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      assert(ov, `width ${w}px: zero horizontal overflow`);
    }

    // 1x deviceScaleFactor squircle verification
    const ctx1x = await browser.newContext({
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const p1x = await ctx1x.newPage();
    await p1x.goto(`${newUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await p1x.waitForFunction(() => document.body.dataset.ready === "1");
    const shapes1x = await p1x.evaluate(() => {
      const cs = (sel: string) => getComputedStyle(document.querySelector(sel)!).getPropertyValue("corner-shape").trim();
      return {
        card: cs(".card"),
        orig: cs('[data-testid="card-original-btn"]'),
        multi: cs('[data-testid="opts-multi-toggle"]'),
        link: cs('[data-testid="card-link-pill"]'),
      };
    });
    assert.equal(shapes1x.card, "superellipse(1.4)", "1x card superellipse");
    assert.equal(shapes1x.orig, "superellipse(1.4)", "1x orig superellipse");
    assert.equal(shapes1x.multi, "superellipse(1.4)", "1x multi superellipse");
    assert.equal(shapes1x.link, "superellipse(1.4)", "1x link superellipse");
    await ctx1x.close();

    // Capture 7 additional dev themes on ATLAS (Mist / Night / Dawn / On Air / Stack / 8-Bit / Terminal) for 8-tile c05-themes-showcase.png
    const isRound = (v: string) => v === "round" || v === "superellipse(1)";
    const showcaseThemes: Array<{ id: string; badge: string; label: string; imgPath: string }> = [
      { id: "standard", badge: "STANDARD", label: "Standard (Cobalt Light)", imgPath: p01Path },
    ];
    for (const [id, badge, label] of [
      ["mist", "MIST", "Mist（自然光ガラス）"],
      ["night", "NIGHT", "Night（深夜・Nocturne）"],
      ["dawn", "DAWN", "Dawn（紙と朝霧）"],
      ["onair", "ON AIR", "On Air（放送・48テイク声）"],
      ["stack", "STACK", "Stack（0px行＋50px選択ピル）"],
      ["eight", "8-BIT", "8-Bit（0px段差キー＋round）"],
      ["terminal", "TERMINAL", "Terminal（0px行＋7px枠・round）"],
    ] as const) {
      await page.setViewportSize({ width: 393, height: 852 });
      await page.goto(`${newUrl}/?theme=${id}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await page.waitForSelector("#card:visible");
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
      await sleep(220);
      const ov = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      assert(ov, `theme=${id}: zero horizontal overflow`);
      if (id === "stack" || id === "eight" || id === "terminal") {
        const g = await page.evaluate(() => {
          const read = (sel: string) => {
            const cs = getComputedStyle(document.querySelector<HTMLElement>(sel)!);
            return { radius: cs.borderRadius, shape: cs.getPropertyValue("corner-shape").trim() };
          };
          return {
            card: read("#card"),
            selected: read("#card .opt.is-selected"),
            unselected: read("#card .opt:not(.is-selected)"),
            cta: read("#card .card-confirm-bar"),
          };
        });
        if (id === "stack") {
          assert.equal(g.unselected.radius, "0px", `Stack unselected radius: ${JSON.stringify(g)}`);
          assert(isRound(g.unselected.shape), `Stack unselected shape: ${JSON.stringify(g)}`);
          assert.equal(g.selected.radius, "50px", `Stack selected 50px pill: ${JSON.stringify(g)}`);
          assert.equal(g.selected.shape, "superellipse(1.25)", `Stack selected pill curve: ${JSON.stringify(g)}`);
          const pad = await page.evaluate(() => {
            const cs = getComputedStyle(document.querySelector<HTMLElement>("#card .opt.is-selected")!);
            return { left: cs.paddingLeft, right: cs.paddingRight };
          });
          assert.equal(pad.left, "20px", `Stack selected capsule paddingLeft: ${JSON.stringify(pad)}`);
          assert.equal(pad.right, "20px", `Stack selected capsule paddingRight: ${JSON.stringify(pad)}`);
        } else if (id === "eight") {
          assert.equal(g.selected.radius, "0px", `8-Bit selected radius: ${JSON.stringify(g)}`);
          assert.equal(g.unselected.radius, "0px", `8-Bit unselected radius: ${JSON.stringify(g)}`);
          assert(isRound(g.card.shape), `8-Bit card no squircle leak: ${JSON.stringify(g)}`);
          assert(isRound(g.selected.shape) && isRound(g.unselected.shape), `8-Bit option round: ${JSON.stringify(g)}`);
        } else if (id === "terminal") {
          assert.equal(g.selected.radius, "0px", `Terminal selected radius: ${JSON.stringify(g)}`);
          assert.equal(g.unselected.radius, "0px", `Terminal unselected radius: ${JSON.stringify(g)}`);
          assert.equal(g.card.radius, "7px", `Terminal authentic 7px card: ${JSON.stringify(g)}`);
          assert.equal(g.cta.radius, "4px", `Terminal authentic 4px CTA: ${JSON.stringify(g)}`);
          assert(isRound(g.card.shape) && isRound(g.cta.shape), `Terminal no squircle leak: ${JSON.stringify(g)}`);
        }
      }
      const themeShotPath = join(tmp, `theme-${id}.png`);
      writeFileSync(themeShotPath, stripPngToCoreChunks(Buffer.from(await page.screenshot({ animations: "disabled" }))));
      showcaseThemes.push({ id, badge, label, imgPath: themeShotPath });
    }

    assert.deepEqual(errors, [], `mobile errors: ${errors.join(" | ")}`);
    await mCtx.close();

    // =========================================================================
    // 1b. 90-Case Live-Motion Regression Probe: 15 themes × ATLAS & DailyBot × 360/393/430px
    //     Verifies >= 44px hit targets, gap >= 0, exact elementFromPoint button match,
    //     zero detached bottom tools, and zero horizontal overflow EVEN during entrance motion.
    // =========================================================================
    const probeCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "no-preference",
    });
    const probePage = await probeCtx.newPage();
    assert.equal(designs.length, 15, "all 15 themes registered");
    let probedCases = 0;
    for (const { id: themeId } of designs) {
      await probePage.setViewportSize({ width: 393, height: 852 });
      await probePage.goto(`${newUrl}/?theme=${themeId}`, { waitUntil: "load" });
      await probePage.waitForFunction(() => document.body.dataset.ready === "1");
      await probePage.waitForSelector("#card:visible");
      await probePage.evaluate(() => document.fonts.ready);
      await sleep(120);
      await assertActiveLedContrast(probePage, themeId, themeId === "stack" ? 14 : 4.5);
      // Wait for entrance motion on .opt to finish before comparing static single <-> multi horizontal alignment
      await probePage.waitForFunction(() => {
        const card = document.getElementById("card");
        return !card || card.getAnimations({ subtree: true }).every((a) => a.playState !== "running");
      });
      const arrowLeft393 = await probePage.evaluate(() => {
        const ar = document.querySelector<HTMLElement>("#card .direction-set .opt.is-selected .opt-ar")!;
        return Math.round(ar.getBoundingClientRect().left * 10) / 10;
      });
      await probePage.locator('[data-testid="opts-multi-toggle"]').click();
      await sleep(70);
      const opt0 = probePage.locator('[data-testid="opt-check-0"]');
      if ((await opt0.getAttribute("aria-checked")) !== "true") {
        await opt0.click();
      }
      await probePage.waitForFunction(() => {
        const card = document.getElementById("card");
        return !card || card.getAnimations({ subtree: true }).every((a) => a.playState !== "running");
      });
      const chk393 = await probePage.evaluate(() => {
        const chk = document.querySelector<HTMLElement>("#card .direction-set[data-select='multi'] .opt.multi.is-checked > .opt-check")!;
        const badge = document.querySelector<HTMLElement>('[data-testid="opts-multi-badge"]')!;
        const scroll = document.querySelector<HTMLElement>("#card .card-scroll")!;
        return {
          left: Math.round(chk.getBoundingClientRect().left * 10) / 10,
          badgeRight: Math.round(badge.getBoundingClientRect().right * 10) / 10,
          scrollRight: Math.round(scroll.getBoundingClientRect().right * 10) / 10,
        };
      });
      assert(Math.abs(chk393.left - arrowLeft393) <= 2, `${themeId}/393px: checkbox left=${chk393.left} vs arrow left=${arrowLeft393}`);
      assert(chk393.badgeRight <= chk393.scrollRight - 1, `${themeId}/393px: badge overflow (${JSON.stringify(chk393)})`);
      await probePage.locator('[data-testid="opts-multi-toggle"]').click();
      await sleep(70);
      for (const cardTarget of ["orca:Forge:1", "orca:DailyBot:2"] as const) {
        while ((await probePage.getAttribute("#card", "data-card-id")) !== cardTarget) {
          await probePage.locator('[data-testid="card-in-next-btn"]').click();
          await sleep(80);
        }
        for (const w of [360, 393, 430] as const) {
          await probePage.setViewportSize({ width: w, height: 852 });
          await sleep(60);
          const tag = `${themeId}/${cardTarget === "orca:Forge:1" ? "ATLAS" : "DailyBot"}/${w}px`;
          const ov = await probePage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
          assert(ov, `${tag}: horizontal overflow`);
          await assertUtilityHitTargets(probePage, tag);
          probedCases++;
        }
      }
    }
    assert.equal(probedCases, 90, "all 90 theme/card/width cases verified");
    await probeCtx.close();

    // =========================================================================
    // 2. Desktop 1440×900 @2x — p10-desktop-1440.png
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
    await dPage.goto(`${newUrl}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await dPage.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await dPage.evaluate(() => document.fonts.ready);
    await assertUnbrokenTokens(dPage, '[data-testid="card-decide"]', ["ATLAS", "4コマ全5話+3図解", "「全編漫画×図解版」", "docs-wiki"], "ATLAS 1440px");
    const p10Path = await saveShot(dPage, "p10-desktop-1440.png");
    assert.deepEqual(dErrors, [], `desktop errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    // =========================================================================
    // 3. Bare 23a0c3a Baseline Shots + 5 Side-by-Side / Showcase Composites (c01..c05)
    // =========================================================================
    const bMobileCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const bPage = await bMobileCtx.newPage();
    await bPage.goto(`${base23Url}/?scheme=cobalt&mode=light`, { waitUntil: "load" });
    await bPage.waitForFunction(() => document.body.dataset.ready === "1");
    await bPage.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await bPage.evaluate(() => document.fonts.ready);
    await sleep(160);
    const baseAtlasPath = join(tmp, "base-atlas.png");
    writeFileSync(baseAtlasPath, stripPngToCoreChunks(Buffer.from(await bPage.screenshot({ animations: "disabled" }))));

    while ((await bPage.getAttribute("#card", "data-card-id")) !== "orca:DailyBot:2") {
      await bPage.locator('[data-testid="card-in-next-btn"]').click();
      await sleep(120);
    }
    const baseDailyPath = join(tmp, "base-daily.png");
    writeFileSync(baseDailyPath, stripPngToCoreChunks(Buffer.from(await bPage.screenshot({ animations: "disabled" }))));
    await bMobileCtx.close();

    const bDeskCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const bDeskPage = await bDeskCtx.newPage();
    await bDeskPage.goto(`${base23Url}/?scheme=cobalt&mode=light`, { waitUntil: "load" });
    await bDeskPage.waitForFunction(() => document.body.dataset.ready === "1");
    await bDeskPage.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await bDeskPage.evaluate(() => document.fonts.ready);
    await sleep(160);
    const baseDesktopPath = join(tmp, "base-desktop.png");
    writeFileSync(baseDesktopPath, stripPngToCoreChunks(Buffer.from(await bDeskPage.screenshot({ animations: "disabled" }))));
    await bDeskCtx.close();

    // Composites c01..c05
    await buildComposite(
      browser,
      "c01-atlas-mobile.png",
      "ATLAS 長文＋添付4枚＋リンク2件（393×852 · Cobalt Light）",
      [
        { badge: "BEFORE", label: "運用版 23a0c3a", imgPath: baseAtlasPath },
        { badge: "AFTER", label: "独立統合版（931d024 + B案）", imgPath: p01Path },
      ],
      900,
      960,
    );
    await buildComposite(
      browser,
      "c02-daily-mobile.png",
      "DailyBot 時刻入り設問 12/16 06:22（393×852 · Cobalt Light）",
      [
        { badge: "BEFORE", label: "運用版 23a0c3a", imgPath: baseDailyPath },
        { badge: "AFTER", label: "独立統合版（931d024 + B案）", imgPath: p04Path },
      ],
      900,
      960,
    );
    await buildComposite(
      browser,
      "c03-desktop.png",
      "PC 1440×900 比較（ATLAS · Cobalt Light）",
      [
        { badge: "BEFORE", label: "運用版 23a0c3a", imgPath: baseDesktopPath },
        { badge: "AFTER", label: "独立統合版（常設一覧＋B案仕上げ）", imgPath: p10Path },
      ],
      1280,
      540,
    );
    await buildComposite(
      browser,
      "c04-chat-light-dark.png",
      "B 案：エージェント会話 ＆ 回答履歴（Light / Dark · 393×852）",
      [
        { badge: "LIGHT", label: "会話（Cobalt Light · 外枠 >= 3.2:1）", imgPath: p11Path },
        { badge: "DARK", label: "会話（Cobalt Dark · 自由送信＋返信）", imgPath: p08Path },
        { badge: "HISTORY", label: "相手ごとの回答履歴", imgPath: p09Path },
      ],
      1280,
      920,
    );
    await buildComposite(
      browser,
      "c05-themes-showcase.png",
      "全15テーマ統合動作確認（Standard + Mist / Night / Dawn / On Air / Stack / 8-Bit / Terminal）",
      showcaseThemes.map(({ badge, label, imgPath }) => ({ badge, label, imgPath })),
      1600,
      1180,
      4,
    );

    const expected = [
      "p01-atlas-mobile-cobalt.png",
      "p02-atlas-mobile-dark.png",
      "p03-atlas-selected-opt2.png",
      "p04-daily-mobile-cobalt.png",
      "p05-daily-mobile-dark.png",
      "p06-original-sheet-synced.png",
      "p07-viewer-compare.png",
      "p08-agent-dialog-messages.png",
      "p09-agent-dialog-history.png",
      "p10-desktop-1440.png",
      "p11-agent-dialog-light.png",
      "p12-atlas-multi-dark.png",
      "c01-atlas-mobile.png",
      "c02-daily-mobile.png",
      "c03-desktop.png",
      "c04-chat-light-dark.png",
      "c05-themes-showcase.png",
    ];
    for (const f of expected) {
      const p = join(SHOTS, f);
      assert(existsSync(p), `missing shot ${f}`);
      verifyCoreChunksOnly(p);
    }
    console.log(`Integrated UI Redesign E2E passed! Captured ${expected.length} @2x PNGs (IHDR/IDAT/IEND only) in ${SHOTS}`);
  } finally {
    await browser?.close();
    newApp.inbox?.dispose();
    newServer.stop(true);
    baseServer?.stop(true);
    rmSync(tmp, { recursive: true, force: true });
    rmSync(base23Dir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
