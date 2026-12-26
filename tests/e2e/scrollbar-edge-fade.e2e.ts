// E2E verification for unified scrollbar suppression (desktop + mobile) and dynamic horizontal
// edge-fade cues on wide tables and code blocks across chat, cards, original/reader, and history.
// Runs against ephemeral 127.0.0.1:0 servers with zero real Orca access.

import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium, type Browser, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { PRESET_SCHEME_IDS } from "../../src/shared/themes";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = resolve(process.env.SWIPEDECK_SCROLLBAR_SHOTS_DIR || join(ROOT, ".jade/scrollbar-edge-fade-shots"));
const SAVE_SHOTS = process.env.SWIPEDECK_SHOTS !== "0";

const chrome = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "scrollbar-edge-fade-")));
process.env.SWIPEDECK_DATA_DIR = tmp;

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

function saveShot(file: string, raw: Buffer): void {
  if (!SAVE_SHOTS) return;
  const out = join(SHOTS, file);
  const clean = stripPngToCoreChunks(raw);
  writeFileSync(out, clean);
  const buf = readFileSync(out);
  const types: string[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    types.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  assert.equal([...new Set(types)].sort().join(","), "IDAT,IEND,IHDR", `${file}: unexpected PNG chunks`);
  console.log("shot", file, buf.length, "bytes");
}

const CHAT_MD_REPLY = [
  "### スクロール端フェードと表・コード枠の動作確認",
  "",
  "| 環境 | 新着カード通知 | チャット新着通知 | タップ遷移の挙動 | 検証ステータス | 備考・確認対象端末 |",
  "| --- | --- | --- | --- | :---: | --- |",
  "| Android アプリ | ステータスバー通知 | バイブレーション連動 | 該当スレッドへ直行 | 完了 | Pixel 9a / 412px で確認済み |",
  "| iPhone ホーム画面 | Web Push バナー | バッジ件数を即時更新 | 該当カードへ直行 | 完了 | iOS Safari PWA で確認済み |",
  "| PC ブラウザ | デスクトップ通知 | タブタイトル点滅通知 | チャット枠を自動で開く | 確認中 | 1440px Chrome / Firefox で確認 |",
  "",
  "```shell",
  "bun run build && bun run typecheck && bun test tests/unit/scroll-edge-fade.test.ts --bail --timeout 15000 && SWIPEDECK_SHOTS=0 bun tests/e2e/scrollbar-edge-fade.e2e.ts --reporter=verbose",
  "echo 'horizontal scroll edge fade verified across wide shell command output without breaking frame border or language header'",
  "```",
  "",
  "| 項目 | 値 |",
  "| --- | :---: |",
  "| 状態 | OK |",
  "| 差分 | 0px |",
  "",
  "```ts",
  "const ok = true;",
  "```",
  "",
  "<details>",
  "<summary>折りたたみ内の横長テーブルとコード枠</summary>",
  "",
  "| ステージ | コマンド | 出力アーティファクト | 期待結果 | 所要目安 | 確認メモ |",
  "| --- | --- | --- | --- | :---: | --- |",
  "| ビルド | `bun run build` | `public/styles.css` + `public/dist/app.js` | SHA-256 2回一致 | 0.7s | 依存ゼロ |",
  "| 型検査 | `bun run typecheck` | なし | 0 errors | 1.2s | strict 維持 |",
  "",
  "```shell",
  "git diff --stat origin/main...HEAD && bun run build && shasum -a 256 public/styles.css public/dist/app.js public/index.html public/sw.js public/skin-init.js",
  "```",
  "",
  "</details>",
].join("\n");

const WIDE_ORIG_MD = [
  "## スクロールバー非表示と端ぼかしの確認カード",
  "",
  "選択肢: 進める / 保留にする",
  "",
  "### 比較テーブル（横長）",
  "",
  "| 画面 | スクロールバー | 右端フェード | 左端フェード | 外枠・罫線 | 対象端末幅 |",
  "| --- | --- | --- | --- | --- | --- |",
  "| チャット本文 | 非表示統一 | 続きがある間 ON | 戻せる間 ON | 欠けなし | 360 / 393 / 412 / 1440px |",
  "| 原文・履歴詳細 | 非表示統一 | 続きがある間 ON | 戻せる間 ON | 欠けなし | 360 / 393 / 412 / 1440px |",
  "| カードコード枠 | 非表示統一 | 続きがある間 ON | 戻せる間 ON | 欠けなし | 360 / 393 / 412 / 1440px |",
  "",
  "### 短いテーブル",
  "",
  "| 種別 | 結果 |",
  "| --- | :---: |",
  "| 枠線 | 正常 |",
  "",
  "```shell",
  "curl -sS http://127.0.0.1:3000/api/state | jq '.cards | length' && echo 'wide-original-code-block-for-horizontal-scroll-edge-fade-verification-across-all-viewports'",
  "```",
  "",
  "```ts",
  "const shortLine = 1;",
  "```",
].join("\n");

const CARD_WITH_CODE_TEXT = [
  "決めること: 端ぼかしとスクロールバー非表示の反映方針を確定しますか？",
  "選択肢: この方針で進める（推奨） / 追加で微調整する",
  "補足: 横長コード枠と短いコード枠の両方をカード上で確認します。",
  "",
  "```diff",
  "@@ -1,3 +1,4 @@",
  "-const legacyFade = 'linear-gradient(to left, transparent, #000 2.4em)'; // old fade dropped all the way to 0 opacity leaving a hollow dark edge",
  "+const calibratedTableFade = 'linear-gradient(to left, rgb(0 0 0 / var(--edge-fade-end)) 0, rgb(0 0 0 / var(--edge-fade-mid)) calc(var(--edge-fade-w) * 0.44), #000 var(--edge-fade-w))';",
  "+export const EDGE_FADE_TOLERANCE_PX = 2; // subpixel tolerance keeps short blocks fade-free while wide blocks track scrollLeft dynamically",
  "```",
  "",
  "```ts",
  "export const fit = true;",
  "```",
  "",
  "### 原文の横長テーブル",
  "",
  "| モジュール | 役割 | スクロール同期 | 備考・確認項目 | 検証対象 |",
  "| --- | --- | --- | --- | --- |",
  "| `scroll-edge-fade.ts` | 状態判定・同期 | ResizeObserver + scroll | 2px 許容・メモリリークなし | 単体 + E2E |",
  "| `72-scrollbars-edge-fade.css` | 非表示 + 端フェード | CSS mask + 水平罫線補償 | 全 26 テーマ AA コントラスト | 視覚監査 |",
  "",
  "### 短い表",
  "",
  "| 項目 | 状態 |",
  "| --- | :---: |",
  "| 依存 | 0 |",
].join("\n");

const MULTILINE_TABLE_REPLY = [
  "### 複数行折り返し日本語テーブル（水平罫線ピクセル行整合回帰）",
  "",
  "| モジュール名 | 主な責務と折り返し時の挙動確認（複数行セル） | スクロール同期・補償方式 | 対象テーマ・条件 | 状態 | 備考メモ |",
  "| --- | --- | --- | --- | :---: | --- |",
  "| `scroll-edge-fade.ts` | 横スクロール可能な表とコード枠の端フェード状態を動的に計算し、水平罫線の補償レイヤーをフレーム背景へ描画します。 | `ResizeObserver` と `scroll` で同期し、`-0.5px` 中心線オフセットを独立丸めします。 | Standard / Daily / OnAir / Terminal、倍率 1.0 / 1.15 | 完了 | 誤差 0 device px |",
  "| `72-scrollbars-edge-fade.css` | 全画面のスクロールバーを非表示に統一しつつ、内側スクローラのみへ端マスクを適用します。 | Porter-Duff アルファ補償係数で端フェード帯の罫線コントラストを一定に保ちます。 | 360 / 393 / 412 / 1440px、@2x | 完了 | 二重描画ゼロ |",
  "| `markdown.ts` + `card-view.ts` | 原文シート・リーダー・履歴詳細・チャット本文・カードコード枠の DOM を構築し離脱時に掃除します。 | `WeakRef` レジストリとコンテナ単位の掃除で非表示 `0×0` 要素も確実に解放します。 | 閉じた `<details>` および `display: none` シート | 完了 | 確定的 disconnect |",
].join("\n");

const agent = "Assistant";
const chatA = { id: "chat-scroll", title: "スクロール設計の整理", home: true };
const chatB = { id: "chat-release", title: "リリース前チェック", home: false };
const chatC = { id: "chat-ops", title: "運用メモ", home: false };
const entries: RawAgentReadEntry[] = [];

let answeredHistoryItem = false;
const itemHistory = {
  number: 201,
  status: "needs_you",
  title: "履歴詳細の横長テーブル確認",
  owner: { name: agent },
  chat: chatA,
  question: { eventId: "ev-201", text: WIDE_ORIG_MD },
};
const itemCode = {
  number: 202,
  status: "needs_you",
  title: "カード内コード枠と原文の確認",
  owner: { name: agent },
  chat: chatA,
  question: { eventId: "ev-202", text: CARD_WITH_CODE_TEXT },
};
const itemHistoryEvents = [
  {
    id: "ev-201",
    kind: "comment",
    at: Date.now() - 120_000,
    actor: { kind: "bot", botId: "assistant" },
    data: {
      ask: {
        context: WIDE_ORIG_MD,
        questions: [
          {
            prompt: "履歴詳細の横長テーブル確認を進めますか？",
            options: [
              { label: "進める", detail: "起きること: 履歴へ保存して確認する" },
              { label: "保留にする", detail: "起きること: 一旦保留する" },
            ],
            recommended: 0,
          },
        ],
      },
    },
  },
];
const itemCodeEvents = [
  {
    id: "ev-202",
    kind: "comment",
    at: Date.now() - 60_000,
    actor: { kind: "bot", botId: "assistant" },
    data: {
      ask: {
        context: CARD_WITH_CODE_TEXT,
        questions: [
          {
            prompt: "端ぼかしとスクロールバー非表示の反映方針を確定しますか？",
            options: [
              { label: "この方針で進める", detail: "起きること: 全画面へ統一適用する" },
              { label: "追加で微調整する", detail: "起きること: 再度プレビューを確認する" },
            ],
            recommended: 0,
          },
        ],
      },
    },
  },
];

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "orca",
  liveEnabled: true,
  demoMode: false,
  demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"),
  publicUrl: null,
  inboxStorePath: null,
  lexiconPath: null,
  historyStorePath: join(tmp, "history.json"),
  chatAttachmentsDir: join(tmp, "uploads"),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: [{ id: "assistant", name: agent, paused: false, chats: { count: 3 } }] });
      case "bot chats":
        return ok({ bot: agent, chats: [chatA, chatB, chatC] });
      case "bot item": {
        if (args[2] === "list") {
          const items = answeredHistoryItem ? [itemCode] : [itemHistory, itemCode];
          return ok({ items, counts: { needs_you: items.length } });
        }
        const num = Number(args.find((a) => /^\d+$/.test(a)));
        if (num === 201) return ok({ item: itemHistory, events: itemHistoryEvents });
        return ok({ item: itemCode, events: itemCodeEvents });
      }
      case "orchestration send":
        answeredHistoryItem = true;
        return { code: 0, stdout: "sent", stderr: "" };
      case "agent read":
        return ok({ orcaSessionId: chatA.id, state: "done", kind: "chat", entries });
      case "agent send": {
        const text = args.find((a) => a.startsWith("--text="))!.slice(7);
        const reply = text.includes("MULTILINE_RULE_CHECK") ? MULTILINE_TABLE_REPLY : CHAT_MD_REPLY;
        entries.push({ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: reply });
        return ok({ status: "accepted", receipt: { requestId: crypto.randomUUID() } });
      }
      default:
        throw new Error("Unexpected mock Orca call: " + args.join(" "));
    }
  },
});

const demoSrv = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "orca",
  liveEnabled: false,
  demoMode: true,
  demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"),
  publicUrl: null,
  inboxStorePath: null,
  lexiconPath: null,
  historyStorePath: null,
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
});

async function waitFrames(page: Page, count = 3): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const step = (k: number) => (k <= 0 ? resolve() : requestAnimationFrame(() => step(k - 1)));
        step(n);
      }),
    count,
  );
}

interface DecodedPng {
  width: number;
  height: number;
  bpp: number;
  pixels: Uint8Array;
}

function decodePng(buf: Buffer): DecodedPng {
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idats: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const bpp = colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const pixels = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]!;
      const a = x >= bpp ? pixels[outStart + x - bpp]! : 0;
      const b = y > 0 ? pixels[outStart - stride + x]! : 0;
      const c = y > 0 && x >= bpp ? pixels[outStart - stride + x - bpp]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        recon = (val + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      pixels[outStart + x] = recon;
    }
  }
  return { width, height, bpp, pixels };
}

function sampleRuleDeviceRows(img: DecodedPng, xStart: number, xEnd: number, centerPy: number, halfWin: number): number[] {
  const y0 = Math.max(0, centerPy - halfWin);
  const y1 = Math.min(img.height - 1, centerPy + halfWin);
  const medians: Array<{ py: number; val: number }> = [];
  for (let py = y0; py <= y1; py++) {
    const vals: number[] = [];
    for (let px = xStart; px <= xEnd; px++) {
      const idx = (py * img.width + px) * img.bpp;
      vals.push(0.2126 * img.pixels[idx]! + 0.7152 * img.pixels[idx + 1]! + 0.0722 * img.pixels[idx + 2]!);
    }
    vals.sort((a, b) => a - b);
    medians.push({ py, val: vals[Math.floor(vals.length / 2)]! });
  }
  const topBg = (medians[0]!.val + medians[1]!.val) / 2;
  const botBg = (medians[medians.length - 2]!.val + medians[medians.length - 1]!.val) / 2;
  const deltas = medians.map((m) => ({
    py: m.py,
    delta: Math.min(Math.abs(m.val - topBg), Math.abs(m.val - botBg)),
  }));
  const maxDelta = Math.max(...deltas.map((d) => d.delta));
  const thresh = Math.max(2.0, maxDelta * 0.25);
  return deltas.filter((d) => d.delta >= thresh).map((d) => d.py);
}

/**
 * Pixel-row regression guard for P1-1: samples real PNG rows of every horizontal table divider
 * at the unmasked center vs the 42px edge-fade zone(s) and fails immediately if any +1 CSS px
 * offset or 4 device px double-drawing occurs.
 */
async function assertTableRulePixelAlignment(
  page: Page,
  frameSelector: string,
  index: number,
  dpr: number,
  side: "end" | "start" | "both",
  label: string,
): Promise<number> {
  const ok = await page.evaluate(
    ({ frameSelector, index, side }) => {
      const frame = document.querySelectorAll<HTMLElement>(frameSelector)[index];
      if (!frame) return false;
      const scroller = frame.querySelector<HTMLElement>(".md-scroll");
      if (!scroller) return false;
      if (side === "end") scroller.scrollLeft = 0;
      else if (side === "start") scroller.scrollLeft = scroller.scrollWidth;
      else scroller.scrollLeft = Math.round((scroller.scrollWidth - scroller.clientWidth) / 2);
      scroller.dispatchEvent(new Event("scroll"));
      frame.scrollIntoView({ block: "center" });
      return true;
    },
    { frameSelector, index, side },
  );
  assert(ok, `${label}: table frame missing (${frameSelector}[${index}])`);
  await waitFrames(page, 4);

  const geom = await page.evaluate(
    ({ frameSelector, index }) => {
      const frame = document.querySelectorAll<HTMLElement>(frameSelector)[index]!;
      const fr = frame.getBoundingClientRect();
      const rows = Array.from(frame.querySelectorAll<HTMLElement>("tbody > tr")).map((tr) => tr.getBoundingClientRect().top);
      return {
        overflow: frame.dataset.overflow ?? "",
        left: fr.left + frame.clientLeft,
        right: fr.right - frame.clientLeft,
        rows,
        vpH: window.innerHeight,
      };
    },
    { frameSelector, index },
  );
  assert.equal(geom.overflow, side, `${label}: expected data-overflow="${side}", got "${geom.overflow}"`);

  const img = decodePng(await page.screenshot({ animations: "disabled" }));
  const midX0 = Math.round((geom.left + 64) * dpr);
  const midX1 = Math.round((geom.left + 96) * dpr);
  const rightX0 = Math.round((geom.right - 22) * dpr);
  const rightX1 = Math.round((geom.right - 6) * dpr);
  const leftX0 = Math.round((geom.left + 6) * dpr);
  const leftX1 = Math.round((geom.left + 22) * dpr);
  const halfWin = Math.max(4, Math.ceil(3 * dpr));
  const expectedThickness = Math.round(dpr);

  let verified = 0;
  for (let i = 0; i < geom.rows.length; i++) {
    const cssY = Math.round(geom.rows[i]! - 0.5);
    if (cssY < 10 || cssY > geom.vpH - 10) continue;
    const centerPy = Math.round(cssY * dpr);
    const midPys = sampleRuleDeviceRows(img, midX0, midX1, centerPy, halfWin);
    if (midPys.length === 0) continue;
    if (Number.isInteger(dpr)) {
      assert.equal(midPys.length, expectedThickness, `${label} row[${i}]: mid rule thickness=${midPys.length}, expected ${expectedThickness}`);
    }
    if (side === "end" || side === "both") {
      const rightPys = sampleRuleDeviceRows(img, rightX0, rightX1, centerPy, halfWin);
      assert.deepEqual(
        rightPys,
        midPys,
        `${label} row[${i}]: right edge-fade rule drifted/doubled (mid=${JSON.stringify(midPys)} vs right=${JSON.stringify(rightPys)})`,
      );
    }
    if (side === "start" || side === "both") {
      const leftPys = sampleRuleDeviceRows(img, leftX0, leftX1, centerPy, halfWin);
      assert.deepEqual(
        leftPys,
        midPys,
        `${label} row[${i}]: left edge-fade rule drifted/doubled (mid=${JSON.stringify(midPys)} vs left=${JSON.stringify(leftPys)})`,
      );
    }
    verified++;
  }
  assert(verified >= 2, `${label}: expected >= 2 verified table rules, got ${verified}`);
  return verified;
}

/** Verifies dynamic edge-fade transitions on a frame + inner scroller pair. */
async function verifyFrameStates(
  page: Page,
  frameSelector: string,
  scrollerRelSelector: string,
  label: string,
  expectWide: boolean,
  index = 0,
): Promise<void> {
  const res = await page.evaluate(
    async ({ frameSelector, scrollerRelSelector, expectWide, index }) => {
      const frame = document.querySelectorAll<HTMLElement>(frameSelector)[index];
      if (!frame) return { missing: true };
      const scroller = frame.querySelector<HTMLElement>(scrollerRelSelector);
      if (!scroller) return { missingScroller: true };
      const raf = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

      scroller.scrollLeft = 0;
      scroller.dispatchEvent(new Event("scroll"));
      await raf();

      const scrollbarWidth = getComputedStyle(scroller).scrollbarWidth;
      const initial = frame.dataset.overflow ?? "";
      const initialMask = getComputedStyle(scroller).maskImage || getComputedStyle(scroller).webkitMaskImage || "none";
      const maxScroll = scroller.scrollWidth - scroller.clientWidth;

      if (!expectWide) {
        return {
          missing: false,
          scrollbarWidth,
          maxScroll,
          initial,
          initialMask,
          frameBorderTop: parseFloat(getComputedStyle(frame).borderTopWidth),
          frameBorderRight: parseFloat(getComputedStyle(frame).borderRightWidth),
        };
      }

      const midTarget = Math.max(10, Math.round(maxScroll / 2));
      scroller.scrollLeft = midTarget;
      scroller.dispatchEvent(new Event("scroll"));
      await raf();
      const mid = frame.dataset.overflow ?? "";
      const midMask = getComputedStyle(scroller).maskImage || getComputedStyle(scroller).webkitMaskImage || "none";
      const midLeft = scroller.scrollLeft;

      scroller.scrollLeft = scroller.scrollWidth;
      scroller.dispatchEvent(new Event("scroll"));
      await raf();
      const end = frame.dataset.overflow ?? "";
      const endMask = getComputedStyle(scroller).maskImage || getComputedStyle(scroller).webkitMaskImage || "none";
      const endLeft = scroller.scrollLeft;

      scroller.scrollLeft = 0;
      scroller.dispatchEvent(new Event("scroll"));
      await raf();
      const backToStart = frame.dataset.overflow ?? "";

      const langEl = frame.querySelector<HTMLElement>(".orig-md-code-lang, .code-summary");
      const langMask = langEl
        ? getComputedStyle(langEl).maskImage || getComputedStyle(langEl).webkitMaskImage || "none"
        : null;
      const isTable = frame.classList.contains("md-table-frame");
      const headBand = isTable
        ? {
            dataHead: frame.dataset.head ?? "",
            bgImage: getComputedStyle(frame).backgroundImage,
            thBgTransparent: Array.from(frame.querySelectorAll("th")).every(
              (th) => getComputedStyle(th).backgroundColor === "rgba(0, 0, 0, 0)",
            ),
          }
        : null;

      return {
        missing: false,
        scrollbarWidth,
        maxScroll,
        initial,
        initialMask,
        mid,
        midMask,
        midLeft,
        end,
        endMask,
        endLeft,
        backToStart,
        langMask,
        headBand,
        frameBorderTop: parseFloat(getComputedStyle(frame).borderTopWidth),
        frameBorderRight: parseFloat(getComputedStyle(frame).borderRightWidth),
        frameMask: getComputedStyle(frame).maskImage || getComputedStyle(frame).webkitMaskImage || "none",
      };
    },
    { frameSelector, scrollerRelSelector, expectWide, index },
  );

  assert(!("missing" in res && res.missing), `${label}: frame not found (${frameSelector})`);
  assert(!("missingScroller" in res && res.missingScroller), `${label}: scroller not found`);
  assert.equal(res.scrollbarWidth, "none", `${label}: expected scrollbar-width: none, got ${res.scrollbarWidth}`);

  if (!expectWide) {
    assert.equal(res.initial, "none", `${label}: short frame should have data-overflow="none", got ${res.initial}`);
    assert.equal(res.initialMask, "none", `${label}: short frame should have no mask-image, got ${res.initialMask}`);
    return;
  }

  assert((res.maxScroll ?? 0) > 20, `${label}: expected wide overflow (>20px), got ${res.maxScroll}`);
  assert.equal(res.initial, "end", `${label}: initial state should be "end", got ${res.initial}`);
  assert(/linear-gradient/.test(res.initialMask ?? ""), `${label}: initial mask should be active`);
  assert.equal(res.mid, "both", `${label}: mid state should be "both", got ${res.mid} (midLeft=${res.midLeft})`);
  assert(/linear-gradient/.test(res.midMask ?? ""), `${label}: mid mask should be active`);
  assert.equal(res.end, "start", `${label}: right-end state should be "start", got ${res.end} (endLeft=${res.endLeft})`);
  assert(/linear-gradient/.test(res.endMask ?? ""), `${label}: end mask should be active`);
  assert.equal(res.backToStart, "end", `${label}: returning to 0 should restore "end", got ${res.backToStart}`);
  assert.equal(res.frameMask, "none", `${label}: outer frame must never be masked`);
  assert((res.frameBorderTop ?? 0) >= 1 && (res.frameBorderRight ?? 0) >= 1, `${label}: outer frame border must stay intact`);
  if (res.langMask !== null) {
    assert.equal(res.langMask, "none", `${label}: language/summary bar must never be masked`);
  }
  if (res.headBand) {
    assert.equal(res.headBand.dataHead, "band", `${label}: table frame must keep data-head="band"`);
    assert(/linear-gradient/.test(res.headBand.bgImage), `${label}: table frame must draw unmasked header/rule gradient`);
    assert(res.headBand.thBgTransparent, `${label}: th background must be transparent so frame header tint spans edge-to-edge`);
  }
}

async function assertAllScrollbarsHidden(page: Page, selectors: string[], label: string): Promise<void> {
  const violations = await page.evaluate((sels) => {
    const bad: Array<{ selector: string; value: string }> = [];
    for (const sel of sels) {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(sel));
      for (const el of nodes) {
        const sw = getComputedStyle(el).scrollbarWidth;
        if (sw !== "none") bad.push({ selector: sel, value: sw });
      }
    }
    return bad;
  }, selectors);
  assert.deepEqual(violations, [], `${label}: visible scrollbar detected: ${JSON.stringify(violations)}`);
}

async function auditThemeQuality(page: Page, designId: string, mode: string): Promise<void> {
  const res = await page.evaluate(() => {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (css: string) => {
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
    };
    const lum = () => {
      const d = context.getImageData(0, 0, 1, 1).data;
      const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(d[0]! / 255) + 0.7152 * lin(d[1]! / 255) + 0.0722 * lin(d[2]! / 255);
    };
    const contrast = (el: Element, fg: string) => {
      paint("white");
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      for (const layer of chain.reverse()) paint(getComputedStyle(layer).backgroundColor);
      const bgL = lum();
      paint(fg);
      const fgL = lum();
      return (Math.max(bgL, fgL) + 0.05) / (Math.min(bgL, fgL) + 0.05);
    };

    const all = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
    const docOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
    const ratios = [
      "#agentDialog .is-md th",
      "#agentDialog .is-md td",
      "#agentDialog .is-md pre code",
      "#agentDialog .is-md .orig-md-code-lang",
    ].map((sel) => {
      const nodes = all(sel);
      return {
        sel,
        count: nodes.length,
        min: nodes.length ? Math.min(...nodes.map((el) => contrast(el, getComputedStyle(el).color))) : 0,
      };
    });

    const tapBad = [
      "#agentDialog .md-table-frame .md-scroll",
      "#agentDialog .orig-md-pre.md-scroll",
      "#agentDialog .md-summary",
    ].flatMap((sel) => {
      const el = document.querySelector(sel);
      if (!el) return [];
      const tap = getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color");
      return tap === "rgba(0, 0, 0, 0)" ? [] : [`${sel}=${tap}`];
    });

    const frames = all("#agentDialog .md-scroll-frame");
    const radii = [...new Set(frames.map((el) => getComputedStyle(el).borderRadius))];
    const curves = [...new Set(frames.map((el) => getComputedStyle(el).getPropertyValue("corner-shape")))];
    const scrollbars = all("#agentFeed, #agentDialog .md-scroll").map((el) => getComputedStyle(el).scrollbarWidth);

    return { docOverflow, ratios, tapBad, radii, curves, scrollbars };
  });

  const tag = `${designId}/${mode}`;
  assert.equal(res.docOverflow, 0, `${tag}: horizontal page overflow ${res.docOverflow}px`);
  assert.deepEqual(res.tapBad, [], `${tag}: tap highlight leaked: ${JSON.stringify(res.tapBad)}`);
  assert(res.scrollbars.every((s) => s === "none"), `${tag}: scrollbar-width not none: ${JSON.stringify(res.scrollbars)}`);
  for (const r of res.ratios) {
    assert(r.count > 0 && r.min >= 4.5, `${tag}: WCAG AA failed for ${r.sel}: ratio=${r.min.toFixed(2)}`);
  }
  if (designId === "eight" || designId === "terminal") {
    assert.deepEqual(res.radii, ["0px"], `${tag}: expected sharp 0px corners, got ${JSON.stringify(res.radii)}`);
  } else {
    assert(res.curves.every((c) => c.startsWith("superellipse")), `${tag}: expected superellipse corners, got ${JSON.stringify(res.curves)}`);
  }
}

const errors: string[] = [];
let browser: Browser | undefined;

try {
  if (SAVE_SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ executablePath: chrome, headless: true });

  // -------------------------------------------------------------------------
  // 1. Mobile (412x915 @2x) full interactive verification + screenshots
  // -------------------------------------------------------------------------
  const mob = await browser.newPage({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  mob.on("pageerror", (e) => errors.push("mob: " + e.message));

  await mob.goto(`${server.url.origin}/?theme=standard&mode=dark&scheme=ink`);
  await mob.locator("body[data-ready] #card").waitFor();
  await mob.evaluate(() => document.fonts.ready);

  // Answer item 201 so it is persisted in History with rich wide Markdown
  await mob.locator('.opts [data-act="select-opt"]').first().click();
  await mob.locator('[data-testid="card-confirm-btn"]').click();
  await mob.locator("#sendNowBtn").click();
  await mob.locator('#card .card-code-block[data-code-idx="0"]').waitFor({ timeout: 15_000 });
  await waitFrames(mob, 4);

  // Verify card code blocks (.card-code-block > .code-pre): wide (index 0) and short (index 1)
  await verifyFrameStates(mob, '.card-code-block[data-code-idx="0"]', ".code-pre", "mobile-dark card wide code", true);
  await mob.locator('.card-code-block[data-code-idx="1"] summary').click();
  await waitFrames(mob, 3);
  await verifyFrameStates(mob, '.card-code-block[data-code-idx="1"]', ".code-pre", "mobile-dark card short code", false);

  // Close second code block and take card screenshot (shows wide diff code block in initial end-fade state)
  await mob.locator('.card-code-block[data-code-idx="1"] summary').click();
  await waitFrames(mob, 2);
  await assertAllScrollbarsHidden(mob, [".card-scroll", ".code-pre", ".ledbar"], "mobile-dark card");
  saveShot("07-mobile-dark-card-code.png", await mob.screenshot({ animations: "disabled" }));

  // Verify toggle close -> open re-syncs wide card code block
  await mob.locator('.card-code-block[data-code-idx="0"] summary').click();
  await waitFrames(mob, 2);
  await mob.locator('.card-code-block[data-code-idx="0"] summary').click();
  await waitFrames(mob, 3);
  const cardCodeAfterToggle = await mob.locator('.card-code-block[data-code-idx="0"]').getAttribute("data-overflow");
  assert.equal(cardCodeAfterToggle, "end", "mobile card wide code re-syncs to end after toggle");

  // Original sheet (#origBody): wide table + short table
  await mob.locator('[data-testid="card-original-btn"]').click();
  await mob.locator("#origBackdrop:not([hidden]) #origBody .md-table-frame").first().waitFor();
  await waitFrames(mob, 4);
  await assertAllScrollbarsHidden(mob, ["#origBody", "#origBody .md-scroll"], "mobile-dark original");
  await verifyFrameStates(mob, "#origBody .md-table-frame", ".md-scroll", "mobile-dark original wide table", true, 0);
  await verifyFrameStates(mob, "#origBody .md-table-frame", ".md-scroll", "mobile-dark original short table", false, 1);
  // P1-1 pixel-row regression guard on #origBody at font-scale 1.0 and 1.15 (@2x)
  for (const fs of ["1", "1.15"]) {
    await mob.evaluate((s) => document.documentElement.style.setProperty("--font-scale", s), fs);
    await waitFrames(mob, 4);
    await assertTableRulePixelAlignment(mob, "#origBody .md-table-frame", 0, 2, "end", `origBody@2x(fs=${fs},end)`);
    await assertTableRulePixelAlignment(mob, "#origBody .md-table-frame", 0, 2, "start", `origBody@2x(fs=${fs},start)`);
  }
  await mob.evaluate(() => document.documentElement.style.removeProperty("--font-scale"));
  await mob.locator("#origClose").click();
  await mob.locator("#origBackdrop").waitFor({ state: "hidden" });

  // History list & detail (#historySheet / #historyDetailBody)
  await mob.locator("#openQueue").click();
  await mob.locator("#mobileHistory").click();
  await mob.locator("#historyBackdrop:not([hidden]) #historyList .hist-row-btn").first().waitFor();
  await waitFrames(mob, 3);
  await assertAllScrollbarsHidden(mob, ["#historySheet .cv-sheet-body"], "mobile-dark history list");
  await mob.locator("#historyList .hist-row-btn").first().click();
  await mob.locator("#historyDetailBody .md-table-frame").first().waitFor();
  await waitFrames(mob, 4);
  await assertAllScrollbarsHidden(mob, ["#historyDetailBody", "#historyDetailBody .md-scroll"], "mobile-dark history detail");
  await verifyFrameStates(mob, "#historyDetailBody .md-table-frame", ".md-scroll", "mobile-dark history wide table", true);
  await verifyFrameStates(mob, "#historyDetailBody .orig-md-codeblock", ".md-scroll", "mobile-dark history wide code", true);
  await mob.evaluate(() => {
    const body = document.getElementById("historyDetailBody")!;
    const table = body.querySelector<HTMLElement>(".md-table-frame")!;
    body.scrollTop += table.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
  });
  await waitFrames(mob, 2);
  saveShot("08-mobile-dark-history-detail.png", await mob.screenshot({ animations: "disabled" }));
  // P1-1 pixel-row regression guard directly on #historyDetailBody (end + start @2x)
  await assertTableRulePixelAlignment(mob, "#historyDetailBody .md-table-frame", 0, 2, "end", "historyDetail@2x(end)");
  await assertTableRulePixelAlignment(mob, "#historyDetailBody .md-table-frame", 0, 2, "start", "historyDetail@2x(start)");
  await mob.locator("#historyDetailClose").click();
  await mob.locator("#historyBackdrop").waitFor({ state: "hidden" });

  // Settings sheet (#settingsSheet)
  await mob.locator("#openSettings").click();
  await mob.locator("#settingsBackdrop:not([hidden]) #settingsSheet .st-body").waitFor();
  await waitFrames(mob, 3);
  await assertAllScrollbarsHidden(mob, ["#settingsSheet", "#settingsSheet .st-body", "#settingsSheet .mcp-code-pre"], "mobile-dark settings");
  saveShot("09-mobile-dark-settings.png", await mob.screenshot({ animations: "disabled" }));
  await mob.locator("#settingsClose").click();
  await mob.locator("#settingsBackdrop").waitFor({ state: "hidden" });

  // Chat sheet (#agentDialog): Dark & Light initial / mid / end + <details> fold + session switcher
  for (const mode of ["dark", "light"] as const) {
    if (mode === "light") {
      await mob.goto(`${server.url.origin}/?theme=standard&mode=light&scheme=ink`);
      await mob.locator("body[data-ready] #card").waitFor();
      await mob.evaluate(() => document.fonts.ready);
    }
    await mob.locator("#card .bot-chip").click();
    await mob.locator("#agentDraft:enabled").waitFor();
    if (!entries.length) {
      await mob.fill("#agentDraft", "横長の表とコード枠の端ぼかし、スクロールバー非表示の状態を見せてください。");
      await mob.locator("#agentSend").click();
    }
    await mob.locator("#agentFeed .thread-line[data-role=agent] .md-table-frame").first().waitFor();
    await waitFrames(mob, 4);

    await assertAllScrollbarsHidden(mob, ["#agentFeed", "#agentDialog .md-scroll"], `mobile-${mode} chat`);

    // Scroll agent reply to top so both wide table and SHELL code block are prominently framed
    await mob.evaluate(() => {
      const feed = document.getElementById("agentFeed")!;
      const reply = feed.querySelector<HTMLElement>('.thread-line[data-role="agent"]')!;
      feed.scrollTop += reply.getBoundingClientRect().top - feed.getBoundingClientRect().top - 10;
    });
    await waitFrames(mob, 3);

    // Verify dynamic states on wide table, wide SHELL code, short table, short code
    await verifyFrameStates(mob, '#agentFeed .thread-line[data-role="agent"] .md-table-frame', ".md-scroll", `mobile-${mode} chat wide table`, true);
    await verifyFrameStates(mob, '#agentFeed .thread-line[data-role="agent"] .orig-md-codeblock', ".md-scroll", `mobile-${mode} chat wide code`, true);

    const shortCheck = await mob.evaluate(() => {
      const frames = Array.from(document.querySelectorAll<HTMLElement>('#agentFeed .thread-line[data-role="agent"] > .thread-copy > .md-scroll-frame'));
      return frames.map((f) => ({
        isTable: f.classList.contains("md-table-frame"),
        overflow: f.dataset.overflow,
      }));
    });
    assert.deepEqual(
      shortCheck,
      [
        { isTable: true, overflow: "end" },
        { isTable: false, overflow: "end" },
        { isTable: true, overflow: "none" },
        { isTable: false, overflow: "none" },
      ],
      `mobile-${mode} top-level frames state mismatch`,
    );

    // Screenshot 1: initial (right edge fade ON)
    const idxOffset = mode === "dark" ? 1 : 4;
    saveShot(`0${idxOffset}-mobile-${mode}-chat-initial.png`, await mob.screenshot({ animations: "disabled" }));

    // Scroll both wide table and wide SHELL code to middle ("both" ON)
    await mob.evaluate(() => {
      const copy = document.querySelector<HTMLElement>('#agentFeed .thread-line[data-role="agent"] > .thread-copy')!;
      const wideTable = copy.querySelector<HTMLElement>(":scope > .md-table-frame .md-scroll")!;
      const wideCode = copy.querySelector<HTMLElement>(":scope > .orig-md-codeblock .md-scroll")!;
      wideTable.scrollLeft = Math.round((wideTable.scrollWidth - wideTable.clientWidth) / 2);
      wideTable.dispatchEvent(new Event("scroll"));
      wideCode.scrollLeft = Math.round((wideCode.scrollWidth - wideCode.clientWidth) / 2);
      wideCode.dispatchEvent(new Event("scroll"));
    });
    await waitFrames(mob, 3);
    saveShot(`0${idxOffset + 1}-mobile-${mode}-chat-mid.png`, await mob.screenshot({ animations: "disabled" }));

    // Scroll both to right end ("start" ON, right fade OFF)
    await mob.evaluate(() => {
      const copy = document.querySelector<HTMLElement>('#agentFeed .thread-line[data-role="agent"] > .thread-copy')!;
      const wideTable = copy.querySelector<HTMLElement>(":scope > .md-table-frame .md-scroll")!;
      const wideCode = copy.querySelector<HTMLElement>(":scope > .orig-md-codeblock .md-scroll")!;
      wideTable.scrollLeft = wideTable.scrollWidth;
      wideTable.dispatchEvent(new Event("scroll"));
      wideCode.scrollLeft = wideCode.scrollWidth;
      wideCode.dispatchEvent(new Event("scroll"));
    });
    await waitFrames(mob, 3);
    saveShot(`0${idxOffset + 2}-mobile-${mode}-chat-end.png`, await mob.screenshot({ animations: "disabled" }));

    // Verify <details> fold opens and syncs inner wide table + wide code block dynamically
    if (mode === "dark") {
      await mob.locator("#agentFeed .md-details > .md-summary").first().click();
      await waitFrames(mob, 4);
      await verifyFrameStates(mob, "#agentFeed .md-details .md-table-frame", ".md-scroll", "mobile-dark details wide table", true);
      await verifyFrameStates(mob, "#agentFeed .md-details .orig-md-codeblock", ".md-scroll", "mobile-dark details wide code", true);

      // Session switcher sheet scrollbar check
      const switcherBtn = mob.locator("#agentDestBtn");
      if (await switcherBtn.isVisible()) {
        await switcherBtn.click();
        await mob.locator("#agentSessionSheet[open] .cs-scroll").waitFor();
        await waitFrames(mob, 2);
        await assertAllScrollbarsHidden(mob, ["#agentSessionSheet .cs-scroll"], "mobile-dark session switcher");
        await mob.locator("#agentSessionSheetClose").click();
        await mob.locator("#agentSessionSheet").waitFor({ state: "hidden" });
      }
    }

    await mob.locator("#agentDialog .thread-close").click();
    await mob.locator("#agentDialog").waitFor({ state: "hidden" });
  }
  await mob.close();

  // -------------------------------------------------------------------------
  // 2. Desktop (1440x900 @2x) scrollbar suppression, wheel scrolling, edge fade, screenshots
  // -------------------------------------------------------------------------
  const desk = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  desk.on("pageerror", (e) => errors.push("desk: " + e.message));

  await desk.goto(`${server.url.origin}/?theme=standard&mode=dark&scheme=ink`);
  await desk.locator("body[data-ready] #card").waitFor();
  await desk.evaluate(() => document.fonts.ready);
  await waitFrames(desk, 4);

  // Desktop rail, card, reader, history, settings, guide, design menu scrollbar checks
  await assertAllScrollbarsHidden(desk, [".nav-items", ".card-scroll", ".code-pre", "#readerBody"], "desktop-dark main");
  await verifyFrameStates(desk, '.card-code-block[data-code-idx="0"]', ".code-pre", "desktop-dark card wide code", true);

  // Open chat on desktop dark -> verify wheel horizontal scroll still works with hidden scrollbars!
  await desk.locator("#card .bot-chip").click();
  await desk.locator("#agentFeed .thread-line[data-role=agent] .md-table-frame").first().waitFor();
  await waitFrames(desk, 4);
  await assertAllScrollbarsHidden(desk, ["#agentFeed", "#agentDialog .md-scroll"], "desktop-dark chat");
  await verifyFrameStates(desk, '#agentFeed .thread-line[data-role="agent"] .md-table-frame', ".md-scroll", "desktop-dark chat wide table", true);
  await verifyFrameStates(desk, '#agentFeed .thread-line[data-role="agent"] .orig-md-codeblock', ".md-scroll", "desktop-dark chat wide code", true);

  // Real wheel event test on wide code block to prove scrolling is never impaired by scrollbar-width: none
  const codeScroller = desk.locator('#agentFeed .thread-line[data-role="agent"] .orig-md-codeblock .md-scroll').first();
  await codeScroller.scrollIntoViewIfNeeded();
  const box = (await codeScroller.boundingBox())!;
  await desk.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await desk.mouse.wheel(180, 0);
  await waitFrames(desk, 4);
  const wheelAfter = await codeScroller.evaluate((el: HTMLElement) => ({
    left: el.scrollLeft,
    state: el.parentElement!.dataset.overflow,
  }));
  assert(wheelAfter.left > 0, `desktop wheel horizontal scroll failed: ${JSON.stringify(wheelAfter)}`);
  assert(wheelAfter.state === "both" || wheelAfter.state === "start", `desktop wheel state did not update: ${JSON.stringify(wheelAfter)}`);

  // Reset to 0 for initial desktop dark screenshot
  await desk.evaluate(() => {
    const feed = document.getElementById("agentFeed")!;
    const reply = feed.querySelector<HTMLElement>('.thread-line[data-role="agent"]')!;
    feed.scrollTop += reply.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
    const copy = reply.querySelector<HTMLElement>(":scope > .thread-copy")!;
    copy.querySelectorAll<HTMLElement>(".md-scroll").forEach((s) => {
      s.scrollLeft = 0;
      s.dispatchEvent(new Event("scroll"));
    });
  });
  await waitFrames(desk, 3);
  saveShot("10-desktop-dark-chat-initial.png", await desk.screenshot({ animations: "disabled" }));

  // Mid state screenshot on desktop dark
  await desk.evaluate(() => {
    const copy = document.querySelector<HTMLElement>('#agentFeed .thread-line[data-role="agent"] > .thread-copy')!;
    const wt = copy.querySelector<HTMLElement>(":scope > .md-table-frame .md-scroll")!;
    const wc = copy.querySelector<HTMLElement>(":scope > .orig-md-codeblock .md-scroll")!;
    wt.scrollLeft = Math.round((wt.scrollWidth - wt.clientWidth) / 2);
    wt.dispatchEvent(new Event("scroll"));
    wc.scrollLeft = Math.round((wc.scrollWidth - wc.clientWidth) / 2);
    wc.dispatchEvent(new Event("scroll"));
  });
  await waitFrames(desk, 3);
  saveShot("11-desktop-dark-chat-mid.png", await desk.screenshot({ animations: "disabled" }));

  await desk.locator("#agentDialog .thread-close").click();
  await desk.locator("#agentDialog").waitFor({ state: "hidden" });

  // Desktop History list screenshot
  await desk.locator("#desktopHistory").click();
  await desk.locator("#historyBackdrop:not([hidden]) #historyList .hist-row-btn").first().waitFor();
  await waitFrames(desk, 3);
  await assertAllScrollbarsHidden(desk, ["#historySheet .cv-sheet-body"], "desktop-dark history list");
  saveShot("14-desktop-dark-history-list.png", await desk.screenshot({ animations: "disabled" }));
  await desk.locator("#historyClose").click();
  await desk.locator("#historyBackdrop").waitFor({ state: "hidden" });

  // Desktop Light chat + settings screenshots
  await desk.goto(`${server.url.origin}/?theme=standard&mode=light&scheme=ink`);
  await desk.locator("body[data-ready] #card").waitFor();
  await desk.evaluate(() => document.fonts.ready);
  await desk.locator("#card .bot-chip").click();
  await desk.locator("#agentFeed .thread-line[data-role=agent] .md-table-frame").first().waitFor();
  await waitFrames(desk, 4);
  await desk.evaluate(() => {
    const feed = document.getElementById("agentFeed")!;
    const reply = feed.querySelector<HTMLElement>('.thread-line[data-role="agent"]')!;
    feed.scrollTop += reply.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
  });
  await waitFrames(desk, 2);
  saveShot("12-desktop-light-chat-initial.png", await desk.screenshot({ animations: "disabled" }));
  await desk.locator("#agentDialog .thread-close").click();
  await desk.locator("#agentDialog").waitFor({ state: "hidden" });

  // Desktop Light settings (checks left rail .st-sections + .st-body)
  await desk.locator("#openSettings").click();
  await desk.locator("#settingsBackdrop:not([hidden]) #settingsSheet .st-sections").waitFor();
  await waitFrames(desk, 3);
  await assertAllScrollbarsHidden(desk, ["#settingsSheet", "#settingsSheet .st-sections", "#settingsSheet .st-body"], "desktop-light settings");
  saveShot("13-desktop-light-settings.png", await desk.screenshot({ animations: "disabled" }));
  await desk.locator("#settingsClose").click();
  await desk.locator("#settingsBackdrop").waitFor({ state: "hidden" });
  await desk.close();

  // -------------------------------------------------------------------------
  // 3. All 26 Themes (12 Standard presets + 14 custom designs) AA contrast,
  //    0px overflow across 360 / 393 / 412 / 1440px, continuous/sharp corners
  // -------------------------------------------------------------------------
  const all26Themes: Array<{ id: string; scheme?: string; mode: string }> = [
    ...PRESET_SCHEME_IDS.flatMap((scheme) => [
      { id: "standard", scheme, mode: "dark" },
      { id: "standard", scheme, mode: "light" },
    ]),
    ...surfaces.map((s) => ({ id: s.id, mode: s.mode })),
  ];
  assert.equal(all26Themes.length, 26, "must cover all 26 themes");

  const auditPage = await browser.newPage({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  auditPage.on("pageerror", (e) => errors.push("audit: " + e.message));

  for (const theme of all26Themes) {
    const qs = theme.id === "standard"
      ? `theme=standard&mode=${theme.mode}&scheme=${theme.scheme}`
      : `theme=${theme.id}`;
    await auditPage.goto(`${server.url.origin}/?${qs}`);
    await auditPage.locator("body[data-ready] #card .bot-chip").click();
    await auditPage.locator("#agentFeed .thread-line[data-role=agent] .md-table-frame").first().waitFor();
    await auditPage.evaluate(() => document.fonts.ready);
    await waitFrames(auditPage, 3);
    await auditThemeQuality(auditPage, theme.scheme ? `${theme.id}-${theme.scheme}` : theme.id, theme.mode);
  }
  console.log(`verified all ${all26Themes.length} themes (AA contrast, 0px overflow, corners, scrollbars)`);

  // Check 360px / 393px / 412px / 1440px widths for strict 0px horizontal overflow
  for (const w of [360, 393, 412, 1440]) {
    await auditPage.setViewportSize({ width: w, height: w >= 900 ? 900 : 852 });
    await waitFrames(auditPage, 3);
    const overflow = await auditPage.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
    assert.equal(overflow, 0, `viewport ${w}px horizontal overflow=${overflow}px`);
  }
  console.log("verified 0px horizontal overflow across 360 / 393 / 412 / 1440px");
  await auditPage.close();

  // -------------------------------------------------------------------------
  // 4. Demo mode non-regression check
  // -------------------------------------------------------------------------
  const demoPage = await browser.newPage({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  demoPage.on("pageerror", (e) => errors.push("demo: " + e.message));
  await demoPage.goto(`${demoSrv.server.url.origin}/?theme=standard&mode=dark`);
  await demoPage.locator("body[data-ready] #card").waitFor();
  await waitFrames(demoPage, 3);
  await assertAllScrollbarsHidden(demoPage, [".card-scroll", ".ledbar"], "demo mode");
  const demoOverflow = await demoPage.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
  assert.equal(demoOverflow, 0, `demo mode overflow=${demoOverflow}px`);
  await demoPage.close();
  console.log("verified demo mode non-regression");

  // -------------------------------------------------------------------------
  // 5. P1-1 multi-line Japanese table pixel-row regression (#agentDialog,
  //    font-scale 1.0 & 1.15, @2x) + P2-1 hidden 0x0 ResizeObserver disconnect
  // -------------------------------------------------------------------------
  const regPage = await browser.newPage({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  regPage.on("pageerror", (e) => errors.push("reg: " + e.message));
  await regPage.addInitScript(() => {
    const OrigRO = window.ResizeObserver;
    const stats = { created: 0, disconnected: 0 };
    (window as unknown as { __roStats: typeof stats }).__roStats = stats;
    window.ResizeObserver = class TrackedRO extends OrigRO {
      private _done = false;
      constructor(cb: ResizeObserverCallback) {
        super(cb);
        stats.created++;
      }
      override disconnect() {
        if (!this._done) {
          this._done = true;
          stats.disconnected++;
        }
        return super.disconnect();
      }
    };
  });

  await regPage.goto(`${server.url.origin}/?theme=standard&mode=dark&scheme=ink`);
  await regPage.locator("body[data-ready] #card .bot-chip").click();
  await regPage.locator("#agentDraft:enabled").waitFor();
  await regPage.fill("#agentDraft", "MULTILINE_RULE_CHECK");
  await regPage.locator("#agentSend").click();
  await regPage.locator('#agentFeed .thread-line[data-role="agent"]').nth(1).locator(".md-table-frame").waitFor();
  await regPage.evaluate(() => document.fonts.ready);

  const multilineFrameIdx = await regPage.evaluate(() => {
    const all = Array.from(document.querySelectorAll<HTMLElement>("#agentDialog .is-md .md-table-frame"));
    return all.findIndex((f) => (f.textContent ?? "").includes("主な責務と折り返し時の挙動確認"));
  });
  assert(multilineFrameIdx >= 0, "multi-line Japanese regression table not found in #agentDialog");

  for (const fs of ["1", "1.15"]) {
    await regPage.evaluate((s) => document.documentElement.style.setProperty("--font-scale", s), fs);
    await waitFrames(regPage, 5);
    await assertTableRulePixelAlignment(
      regPage,
      "#agentDialog .is-md .md-table-frame",
      multilineFrameIdx,
      2,
      "end",
      `agentDialog-multiline@2x(fs=${fs},end)`,
    );
    await assertTableRulePixelAlignment(
      regPage,
      "#agentDialog .is-md .md-table-frame",
      multilineFrameIdx,
      2,
      "start",
      `agentDialog-multiline@2x(fs=${fs},start)`,
    );
  }
  await regPage.evaluate(() => document.documentElement.style.removeProperty("--font-scale"));
  await regPage.locator("#agentDialog .thread-close").click();
  await regPage.locator("#agentDialog").waitFor({ state: "hidden" });

  // Verify closing #origSheet immediately disconnects #origBody observers, and re-open + hidden 0x0 detach also disconnects deterministically
  await regPage.locator('[data-testid="card-original-btn"]').click();
  await regPage.locator("#origBackdrop:not([hidden]) #origBody .md-table-frame").first().waitFor();
  await waitFrames(regPage, 3);
  const openOrig = await regPage.evaluate(() => {
    const stats = (window as unknown as { __roStats: { created: number; disconnected: number } }).__roStats;
    const origBody = document.getElementById("origBody")!;
    return {
      frames: origBody.querySelectorAll(".md-scroll-frame").length,
      beforeDisconnected: stats.disconnected,
    };
  });
  await regPage.locator("#origClose").click();
  await regPage.locator("#origBackdrop").waitFor({ state: "hidden" });
  const closedOrig = await regPage.evaluate(async () => {
    const stats = (window as unknown as { __roStats: { created: number; disconnected: number } }).__roStats;
    await new Promise((r) => setTimeout(r, 30));
    const origBody = document.getElementById("origBody")!;
    return {
      remainingFrames: origBody.querySelectorAll(".md-scroll-frame").length,
      deltaDisconnected: stats.disconnected - 0,
    };
  });
  assert(openOrig.frames >= 2, `expected >= 2 frames in #origBody, got ${openOrig.frames}`);
  assert.equal(closedOrig.remainingFrames, 0, `closing #origSheet must release #origBody DOM: ${JSON.stringify(closedOrig)}`);
  assert(
    closedOrig.deltaDisconnected - openOrig.beforeDisconnected >= openOrig.frames,
    `closing #origSheet must immediately disconnect all observers: ${JSON.stringify({ openOrig, closedOrig })}`,
  );

  // Re-open #origSheet and verify raw hidden 0x0 detach (without hideSheet) still disconnects via MutationObserver
  await regPage.locator('[data-testid="card-original-btn"]').click();
  await regPage.locator("#origBackdrop:not([hidden]) #origBody .md-table-frame").first().waitFor();
  await waitFrames(regPage, 3);
  const hiddenDetach = await regPage.evaluate(async () => {
    const stats = (window as unknown as { __roStats: { created: number; disconnected: number } }).__roStats;
    const backdrop = document.getElementById("origBackdrop")!;
    const origBody = document.getElementById("origBody")!;
    backdrop.hidden = true;
    const frames = origBody.querySelectorAll(".md-scroll-frame").length;
    const before = stats.disconnected;
    origBody.replaceChildren();
    await new Promise((r) => setTimeout(r, 30));
    return { frames, deltaDisconnected: stats.disconnected - before };
  });
  assert(hiddenDetach.frames >= 2, `expected >= 2 hidden frames in #origBody, got ${hiddenDetach.frames}`);
  assert.equal(
    hiddenDetach.deltaDisconnected,
    hiddenDetach.frames,
    `hidden 0x0 detach must disconnect all observers: ${JSON.stringify(hiddenDetach)}`,
  );
  await regPage.close();
  console.log("verified P1-1 pixel-row alignment (history/orig/chat multiline @2x fs=1.0/1.15) & P2-1 hidden 0x0 disconnect");

  // -------------------------------------------------------------------------
  // 6. R2 P1-1: reducedMotion: "no-preference" arrival animation resync @2x
  //    (#origSheet 412x915 Dark & Light + #readerBody 1440x900 Light, end/both/start)
  // -------------------------------------------------------------------------
  const waitAnimsSettled = async (page: Page, rootSel: string) => {
    await page.evaluate(async (sel) => {
      const target = document.querySelector(sel);
      const anims = target ? target.getAnimations({ subtree: true }) : [];
      await Promise.allSettled(anims.map((a) => a.finished));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, rootSel);
    await waitFrames(page, 4);
  };
  for (const mode of ["dark", "light"] as const) {
    const motionMob = await browser.newPage({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      isMobile: true,
      hasTouch: true,
      serviceWorkers: "block",
      reducedMotion: "no-preference",
    });
    motionMob.on("pageerror", (e) => errors.push(`motion-mob-${mode}: ` + e.message));
    await motionMob.goto(`${server.url.origin}/?theme=standard&mode=${mode}&scheme=ink`);
    await motionMob.locator("body[data-ready] #card").waitFor();
    await motionMob.evaluate(() => document.fonts.ready);
    await motionMob.locator('[data-testid="card-original-btn"]').click();
    await motionMob.locator("#origBackdrop:not([hidden]) #origBody .md-table-frame").first().waitFor();
    await Bun.sleep(650);
    await waitAnimsSettled(motionMob, "#origBackdrop");
    for (const side of ["end", "both", "start"] as const) {
      await assertTableRulePixelAlignment(
        motionMob,
        "#origBody .md-table-frame",
        0,
        2,
        side,
        `motion-no-pref-origBody@2x(${mode},${side})`,
      );
    }
    await motionMob.close();
  }
  const motionDesk = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "no-preference",
  });
  motionDesk.on("pageerror", (e) => errors.push("motion-desk-light: " + e.message));
  await motionDesk.goto(`${server.url.origin}/?theme=standard&mode=light&scheme=ink`);
  await motionDesk.locator("body[data-ready] #card").waitFor();
  await motionDesk.evaluate(() => document.fonts.ready);
  await motionDesk.locator('[data-testid="card-original-btn"]').click();
  await motionDesk.locator("#reader:not([hidden]) #readerBody .md-table-frame").first().waitFor();
  await Bun.sleep(450);
  await waitAnimsSettled(motionDesk, "#reader");
  for (const side of ["end", "both", "start"] as const) {
    await assertTableRulePixelAlignment(
      motionDesk,
      "#readerBody .md-table-frame",
      0,
      2,
      side,
      `motion-no-pref-readerBody@2x(light,${side})`,
    );
  }
  await motionDesk.close();
  console.log("verified R2 P1-1 no-preference motion @2x pixel alignment (#origSheet dark/light & #readerBody light, end/both/start)");

  assert.deepEqual(errors, [], `page errors: ${errors.join("; ")}`);
  console.log("PASS scrollbar-edge-fade.e2e.ts");
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  demoSrv.app.inbox?.dispose();
  demoSrv.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
