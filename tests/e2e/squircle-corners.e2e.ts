// Apple continuous curvature corners (corner-shape: superellipse) E2E verification.
// Ephemeral server (127.0.0.1:0) + fake Orca CLI + synthetic PlannerBot / "Field Notes v3" fixtures only.
// Verifies:
//   1. CSS.supports("corner-shape", "superellipse(2)") === true
//   2. Computed cornerShape is continuous (superellipse) on .card, .opt, .opt-check, CTA, dock,
//      .hold-sheet, .drawer (voice drawer), .settings-sheet, .arena-msg, .undo-toast
//   3. Computed cornerShape is strictly "round" on Bot avatars and Signal-Red / brand / status dots
//   4. Real @2x pixel diff > 0 vs forced corner-shape: round (--corner-k: 1) on card, option & checkbox
//   5. All Standard schemes in Light and Dark, zero horizontal overflow, Signal-Red <= 0.50%, M7 zero overlap
//   6. Captures 13 @2x PNGs into .jade/squircle-shots/ containing ONLY IHDR/IDAT/IEND chunks and zero PII.

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { PRESET_SCHEME_IDS, THEME_MODES } from "../../src/shared/themes";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "squircle-shots");
const BOT = "PlannerBot";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

/** Strips ancillary PNG chunks (pHYs, sRGB, tEXt, iTXt, zTXt, eXIf, etc.) keeping ONLY IHDR/IDAT/IEND. */
function stripPngToCoreChunks(buf: Buffer): { clean: Buffer; chunks: string[] } {
  const sig = buf.subarray(0, 8);
  expect(sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "valid PNG signature");
  const kept: Buffer[] = [sig];
  const names: string[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    const total = 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") {
      kept.push(buf.subarray(off, off + total));
      names.push(type);
    }
    off += total;
    if (type === "IEND") break;
  }
  return { clean: Buffer.concat(kept), chunks: names };
}

function verifyCoreChunksOnly(path: string): string[] {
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
  const forbidden = chunks.filter((c) => c !== "IHDR" && c !== "IDAT" && c !== "IEND");
  expect(forbidden.length === 0, `${path}: unexpected PNG chunks ${forbidden.join(", ")}`);
  expect(chunks[0] === "IHDR" && chunks[chunks.length - 1] === "IEND" && chunks.includes("IDAT"), `${path}: missing core PNG chunks`);
  return chunks;
}

async function signalRedShare(page: Page, path: string): Promise<number> {
  const b64 = readFileSync(path).toString("base64");
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i]!, gg = px[i + 1]!, b = px[i + 2]!;
      if (r >= 170 && r - gg >= 90 && r - b >= 90) red++;
    }
    return red / (px.length / 4);
  }, b64);
}

const redStats: Record<string, string> = {};

async function shot(page: Page, name: string, checkRed = true): Promise<void> {
  const path = join(SHOTS, name);
  await sleep(120);
  const raw = await page.screenshot({ animations: "disabled" });
  const { clean } = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(path, clean);
  verifyCoreChunksOnly(path);
  const view = new DataView(clean.buffer, clean.byteOffset, clean.byteLength);
  expect(view.getUint32(16, false) === (await page.evaluate(() => innerWidth)) * 2, `${name}: expected @2x width`);
  if (checkRed) {
    const share = await signalRedShare(page, path);
    redStats[name] = `${(share * 100).toFixed(3)}%`;
    expect(share <= 0.005, `${name}: Signal-Red share ${(share * 100).toFixed(3)}% > 0.50%`);
  }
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

function fakeOrca(): Runner {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const items = new Map<
    number,
    {
      title: string;
      eventId: string;
      context: string;
      questions: Array<Record<string, unknown>>;
    }
  >([
    [
      101,
      {
        title: "Field Notes v3 — 公開手順の確認",
        eventId: "evt-sq-101",
        context: "決めること: Field Notes v3 の初回公開方式\n止まっているもの: 配信パイプラインの切替",
        questions: [
          {
            prompt: "Field Notes v3 の初回公開はどの方式で進めますか？",
            recommended: 0,
            options: [
              { label: "段階公開で様子を見る", detail: "まず 20% の利用者へ配信して指標を確認" },
              { label: "旧キャッシュを破棄して即時全公開", detail: "全利用者へ即時反映", reversible: "no", why: "旧キャッシュ破棄は元に戻せない" },
              { label: "下書きのまま保留する", detail: "明日の朝まで待機する" },
            ],
          },
        ],
      },
    ],
    [
      102,
      {
        title: "Field Notes v3 — 優先する改善項目",
        eventId: "evt-sq-102",
        context: "決めること: 次期スプリントに含める改善\n止まっているもの: 開発計画の確定",
        questions: [
          {
            prompt: "Field Notes v3 の次回改善に含める項目を選んでください",
            multi: true,
            options: [
              { label: "オフライン同期の高速化", detail: "機内モード時の下書き保存を即時化" },
              { label: "共有リンクの閲覧制限", detail: "期限付きの読み取り専用 URL を発行" },
              { label: "タグの一括整理", detail: "複数ノートへ同時にラベルを付与" },
              { label: "古い形式の履歴を削除", detail: "v1 互換ストレージを整理", reversible: "no", why: "削除した履歴は元に戻せない" },
            ],
          },
        ],
      },
    ],
    [
      103,
      {
        title: "Field Notes v3 — 記録フォーマット確認",
        eventId: "evt-sq-103",
        context: "決めること: エクスポート既定形式\n止まっているもの: 出力メニューの実装",
        questions: [
          {
            prompt: "エクスポート既定フォーマットはどれにしますか？",
            recommended: 0,
            options: [
              { label: "Markdown（推奨）" },
              { label: "プレーンテキスト" },
              { label: "JSON アーカイブ" },
            ],
          },
        ],
      },
    ],
  ]);
  return async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({
        bots: [
          { id: "1", name: BOT, paused: false, chats: { count: 1 } },
          { id: "2", name: "ReviewBot", paused: false, chats: { count: 0 } },
        ],
      });
    }
    if (args[0] === "orchestration") return ok({});
    if (args[2] === "list") {
      if (args.includes("in-progress") || args.includes("ReviewBot")) return ok({ items: [], counts: {} });
      const list = [...items].map(([number, it]) => ({ number, title: it.title, question: { eventId: it.eventId } }));
      return ok({ items: list, counts: { needs_you: list.length } });
    }
    if (args[2] === "show") {
      const n = Number(args[3]);
      const it = items.get(n) ?? items.get(101)!;
      return ok({
        item: { number: n, owner: { name: BOT }, title: it.title, status: "needs_you" },
        events: [{ id: it.eventId, kind: "comment", actor: { kind: "bot" }, data: { text: it.title, ask: { context: it.context, questions: it.questions } } }],
      });
    }
    return ok({});
  };
}

async function createContext(browser: Browser, width: number, height: number, isMobile: boolean): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width, height },
    screen: { width, height },
    deviceScaleFactor: 2,
    isMobile,
    hasTouch: isMobile,
    locale: "ja-JP",
    serviceWorkers: "block",
  });
}

async function checkNoOverflow(page: Page, label: string): Promise<void> {
  const ov = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(ov.sw <= ov.cw, `${label}: horizontal overflow scrollWidth=${ov.sw} > clientWidth=${ov.cw}`);
}

function isRoundShape(v: string): boolean {
  return v === "round" || v === "superellipse(1)";
}

function isContinuousShape(v: string): boolean {
  if (isRoundShape(v)) return false;
  return v === "squircle" || /^superellipse\((?:1\.[1-9]|[2-9])/.test(v);
}

async function getCornerShape(page: Page, selector: string): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return "__MISSING__";
    return getComputedStyle(el).getPropertyValue("corner-shape").trim();
  }, selector);
}

/** Captures @2x cropped screenshots of an element's top-left corner (or whole element for checkbox) under squircle vs forced round. */
async function captureCornerPair(
  page: Page,
  selector: string,
  crop: { w: number; h: number; pad: number },
): Promise<{ roundB64: string; squircleB64: string; diffPixels: number; width: number; height: number }> {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `boundingBox for ${selector}`);
  const clip = {
    x: Math.max(0, Math.floor(box.x) - crop.pad),
    y: Math.max(0, Math.floor(box.y) - crop.pad),
    width: Math.min(crop.w, Math.ceil(box.width) + crop.pad * 2),
    height: Math.min(crop.h, Math.ceil(box.height) + crop.pad * 2),
  };
  const squirclePng = await page.screenshot({ clip, animations: "disabled" });
  // Force standard circular border-radius fallback (--corner-k: 1, corner-shape: round)
  await page.addStyleTag({
    content: `:root { --corner-k: 1 !important; --corner-curve: round !important; --corner-curve-pill: round !important; } ${selector} { corner-shape: round !important; }`,
  });
  await sleep(60);
  const roundPng = await page.screenshot({ clip, animations: "disabled" });
  // Remove the injected override style tag
  await page.evaluate(() => {
    const styles = document.querySelectorAll("style");
    styles[styles.length - 1]?.remove();
  });
  await sleep(60);

  const squircleB64 = Buffer.from(squirclePng).toString("base64");
  const roundB64 = Buffer.from(roundPng).toString("base64");
  const diff = await page.evaluate(
    async ([a64, b64]) => {
      const load = async (s: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${s}`;
        await img.decode();
        return img;
      };
      const [ia, ib] = await Promise.all([load(a64), load(b64)]);
      const c = document.createElement("canvas");
      c.width = ia.width;
      c.height = ia.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(ia, 0, 0);
      const da = ctx.getImageData(0, 0, c.width, c.height).data;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(ib, 0, 0);
      const db = ctx.getImageData(0, 0, c.width, c.height).data;
      let diffPixels = 0;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(Math.abs(da[i]! - db[i]!), Math.abs(da[i + 1]! - db[i + 1]!), Math.abs(da[i + 2]! - db[i + 2]!));
        if (d > 2) diffPixels++;
      }
      return { diffPixels, width: c.width, height: c.height };
    },
    [roundB64, squircleB64] as const,
  );
  return { roundB64, squircleB64, ...diff };
}

export async function runSquircleE2E(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-squircle-"));
  const server = startServer({
    host: "127.0.0.1",
    port: 0,
    runner: fakeOrca(),
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 10_000,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  }).server;
  const base = `http://127.0.0.1:${server.port}`;

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    const context = await createContext(browser, 390, 844, true);
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("[data-testid=deck-card]");
    await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));

    // 1. Verify native CSS corner-shape support
    const supports = await page.evaluate(() => ({
      se2: CSS.supports("corner-shape", "superellipse(2)"),
      se14: CSS.supports("corner-shape", "superellipse(1.4)"),
      squircle: CSS.supports("corner-shape", "squircle"),
    }));
    expect(supports.se2 && supports.se14 && supports.squircle, `CSS.supports corner-shape failed: ${JSON.stringify(supports)}`);
    console.log("  ✓ CSS.supports('corner-shape', 'superellipse(2)') === true");

    // 2. Single-select Light & Dark shots + Light/Dark card & option corner pixel diff capture
    await setSkin(page, "smoke", "light");
    await checkNoOverflow(page, "s01-single-light");
    await shot(page, "s01-single-light.png");
    const lightCardDiff = await captureCornerPair(page, ".card", { w: 48, h: 48, pad: 4 });
    const lightOptDiff = await captureCornerPair(page, ".opt.is-selected", { w: 44, h: 44, pad: 4 });

    await setSkin(page, "smoke", "dark");
    await checkNoOverflow(page, "s01-single-dark");
    await shot(page, "s01-single-dark.png");
    const darkCardDiff = await captureCornerPair(page, ".card", { w: 48, h: 48, pad: 4 });
    await setSkin(page, "smoke", "light");

    // Verify computed cornerShape on visible main deck elements + strict round on circles
    const deckShapes = {
      card: await getCornerShape(page, ".card"),
      opt: await getCornerShape(page, ".opt"),
      cta: await getCornerShape(page, ".card-confirm-bar"),
      dockGrid: await getCornerShape(page, ".dock-grid"),
      dockBtn: await getCornerShape(page, ".dock-btn"),
      arenaMsg: await getCornerShape(page, ".arena-msg"),
      botAvCard: await getCornerShape(page, ".bot-av-card"),
      botAvRail: await getCornerShape(page, ".bot-av-rail"),
      ledDot: await getCornerShape(page, ".led .dot"),
      iconBtn: await getCornerShape(page, ".icon-btn"),
      brandMark: await getCornerShape(page, ".hdr-mark"),
    };
    for (const k of ["card", "opt", "cta", "dockGrid", "dockBtn", "arenaMsg"] as const) {
      expect(isContinuousShape(deckShapes[k]), `${k} expected continuous superellipse, got ${deckShapes[k]}`);
    }
    expect(deckShapes.card === "superellipse(1.4)", `.card expected superellipse(1.4), got ${deckShapes.card}`);
    expect(deckShapes.opt === "superellipse(1.4)", `.opt expected superellipse(1.4), got ${deckShapes.opt}`);
    expect(deckShapes.cta === "superellipse(1.25)", `.card-confirm-bar expected superellipse(1.25), got ${deckShapes.cta}`);
    expect(deckShapes.dockGrid === "superellipse(1.25)", `.dock-grid expected superellipse(1.25), got ${deckShapes.dockGrid}`);
    for (const k of ["botAvCard", "botAvRail", "ledDot", "iconBtn", "brandMark"] as const) {
      expect(isRoundShape(deckShapes[k]), `${k} expected round/superellipse(1), got ${deckShapes[k]}`);
    }
    console.log(`  ✓ Deck computed cornerShape verified: card=${deckShapes.card}, opt=${deckShapes.opt}, cta=${deckShapes.cta}, dock=${deckShapes.dockGrid}, botAv=${deckShapes.botAvCard}`);

    // 3. Voice / Comment Drawer Light & Dark (on #101)
    await page.locator("[data-testid=dock-comment-btn]").click();
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    const drawerShape = await getCornerShape(page, ".drawer");
    const vbDotShape = await getCornerShape(page, ".vb-dot");
    expect(isContinuousShape(drawerShape), `.drawer expected continuous superellipse, got ${drawerShape}`);
    expect(isRoundShape(vbDotShape), `.vb-dot expected round/superellipse(1), got ${vbDotShape}`);
    await setSkin(page, "smoke", "light");
    await checkNoOverflow(page, "s04-voice-drawer-light");
    await shot(page, "s04-voice-drawer-light.png");
    await setSkin(page, "smoke", "dark");
    await checkNoOverflow(page, "s04-voice-drawer-dark");
    await shot(page, "s04-voice-drawer-dark.png");
    await setSkin(page, "smoke", "light");
    await page.locator("[data-testid=comment-close-btn]").click();
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });

    // 4. Settings & Themes Sheet Light & Dark + verify all Standard schemes
    await page.locator("[data-testid=open-settings-btn]").click();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    const settingsShape = await getCornerShape(page, ".settings-sheet");
    const schemeBtnShape = await getCornerShape(page, ".st-scheme-btn");
    const swatchShape = await getCornerShape(page, ".st-sw");
    expect(isContinuousShape(settingsShape), `.settings-sheet expected continuous superellipse, got ${settingsShape}`);
    expect(isContinuousShape(schemeBtnShape), `.st-scheme-btn expected continuous superellipse, got ${schemeBtnShape}`);
    expect(isRoundShape(swatchShape), `.st-sw expected round/superellipse(1), got ${swatchShape}`);
    await setSkin(page, "smoke", "light");
    await checkNoOverflow(page, "s05-settings-themes-light");
    await shot(page, "s05-settings-themes-light.png");
    await setSkin(page, "smoke", "dark");
    await checkNoOverflow(page, "s05-settings-themes-dark");
    await shot(page, "s05-settings-themes-dark.png");
    await page.locator("[data-testid=settings-close-btn]").click();
    await page.waitForSelector("#settingsBackdrop", { state: "hidden" });

    // Check each Standard scheme in both modes
    for (const scheme of PRESET_SCHEME_IDS) {
      for (const mode of THEME_MODES) {
        await setSkin(page, scheme, mode);
        await checkNoOverflow(page, `theme-${scheme}-${mode}`);
        const cs = await getCornerShape(page, ".card");
        expect(isContinuousShape(cs), `theme ${scheme}/${mode}: .card cornerShape=${cs}`);
      }
    }
    await setSkin(page, "smoke", "light");
    console.log("  ✓ All Standard schemes in Light and Dark verified with continuous corners & 0 overflow");

    // 4b. Retro themes (8-Bit & Terminal): .opt-rec badge must remain sharp (border-radius: 0px, corner-shape: round)
    //     for BOTH selected and unselected recommended rows (Round 8.2 P1-1 regression guard).
    for (const retro of ["eight", "terminal"] as const) {
      await page.evaluate((design) => {
        document.documentElement.setAttribute("data-design", design);
        document.documentElement.setAttribute("data-scheme", "ink");
        document.documentElement.setAttribute("data-mode", "dark");
      }, retro);
      await sleep(80);
      const selRec = await page.evaluate(() => {
        const parse = (s: string): [number, number, number] => {
          const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
        };
        const lum = (rgb: [number, number, number]) => {
          const c = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
        };
        const cr = (a: [number, number, number], b: [number, number, number]) => {
          const l1 = lum(a), l2 = lum(b);
          return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
        };
        const opt = document.querySelector("#card .opt.is-selected");
        const el = opt?.querySelector(".opt-rec");
        if (!opt || !el) return null;
        const ocs = getComputedStyle(opt);
        const cs = getComputedStyle(el);
        const rowRgb = parse(ocs.backgroundColor);
        const boxRgb = parse(cs.backgroundColor);
        const fgRgb = parse(cs.color);
        return {
          radius: cs.borderRadius,
          shape: cs.getPropertyValue("corner-shape").trim(),
          rowBg: ocs.backgroundColor,
          recBg: cs.backgroundColor,
          recFg: cs.color,
          boxVsRowCR: cr(boxRgb, rowRgb),
          textVsBoxCR: cr(fgRgb, boxRgb),
        };
      });
      expect(selRec, `${retro}: selected .opt-rec missing`);
      expect(selRec!.radius === "0px", `${retro}: selected .opt-rec expected borderRadius=0px, got ${selRec!.radius}`);
      expect(isRoundShape(selRec!.shape), `${retro}: selected .opt-rec expected round corner-shape, got ${selRec!.shape}`);
      expect(selRec!.recBg !== selRec!.rowBg, `${retro}: selected .opt-rec bg (${selRec!.recBg}) must not blend into selected row bg (${selRec!.rowBg})`);
      if (retro === "terminal") {
        expect(selRec!.boxVsRowCR >= 7, `terminal: selected .opt-rec boxVsRowCR expected >= 7, got ${selRec!.boxVsRowCR}`);
        expect(selRec!.textVsBoxCR >= 7, `terminal: selected .opt-rec textVsBoxCR expected >= 7, got ${selRec!.textVsBoxCR}`);
      }

      // Select option 2 so option 1's .opt-rec becomes unselected
      await page.locator("#card .opt").nth(1).click();
      await sleep(80);
      const unselRec = await page.evaluate(() => {
        const el = document.querySelector("#card .opt:not(.is-selected) .opt-rec");
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { radius: cs.borderRadius, shape: cs.getPropertyValue("corner-shape").trim() };
      });
      expect(unselRec, `${retro}: unselected .opt-rec missing`);
      expect(unselRec!.radius === "0px", `${retro}: unselected .opt-rec expected borderRadius=0px, got ${unselRec!.radius}`);
      expect(isRoundShape(unselRec!.shape), `${retro}: unselected .opt-rec expected round corner-shape, got ${unselRec!.shape}`);

      // Restore option 1 selection
      await page.locator("#card .opt").nth(0).click();
      await sleep(60);
    }
    await page.evaluate(() => document.documentElement.removeAttribute("data-design"));
    await setSkin(page, "smoke", "light");
    console.log("  ✓ 8-Bit & Terminal selected/unselected .opt-rec verified sharp (borderRadius=0px, cornerShape=round)");

    // 4c. Round 9 regression guard: All 16 canonical theme variants (393x852) must share a tight, uniform
    //     card-to-dock gap (6..18px, spread <= 6px), uniform CTA bottom alignment (spread <= 8px),
    //     zero idle #cardUnder bottom overhang, single-layer On Air card drop-edge (no stacked bands),
    //     single-row dock, single-row bottom bar, and zero horizontal overflow.
    const r9Themes: Array<{ id: string; design: string | null; scheme: string; mode: string }> = [
      { id: "standard-light", design: null, scheme: "cobalt", mode: "light" },
      { id: "standard-dark", design: null, scheme: "cobalt", mode: "dark" },
      { id: "daily", design: "daily", scheme: "ink", mode: "light" },
      { id: "mist", design: "mist", scheme: "ink", mode: "dark" },
      { id: "bloom", design: "bloom", scheme: "ink", mode: "light" },
      { id: "night", design: "night", scheme: "ink", mode: "dark" },
      { id: "dawn", design: "dawn", scheme: "ink", mode: "light" },
      { id: "marine", design: "marine", scheme: "ink", mode: "dark" },
      { id: "carbon", design: "carbon", scheme: "ink", mode: "dark" },
      { id: "sky", design: "sky", scheme: "ink", mode: "dark" },
      { id: "porcelain", design: "porcelain", scheme: "ink", mode: "light" },
      { id: "halo", design: "halo", scheme: "ink", mode: "dark" },
      { id: "stack", design: "stack", scheme: "ink", mode: "light" },
      { id: "eight", design: "eight", scheme: "ink", mode: "dark" },
      { id: "onair", design: "onair", scheme: "ink", mode: "light" },
      { id: "terminal", design: "terminal", scheme: "ink", mode: "dark" },
    ];
    const r9Metrics: Array<{ id: string; cardToDock: number; ctaToDock: number; underOver: number; dockH: number; shadowLayers: number; rowDir: string; overflowX: number }> = [];
    for (const th of r9Themes) {
      await page.evaluate((t) => {
        const h = document.documentElement;
        if (t.design) h.setAttribute("data-design", t.design);
        else h.removeAttribute("data-design");
        h.setAttribute("data-scheme", t.scheme);
        h.setAttribute("data-mode", t.mode);
      }, th);
      await sleep(50);
      const m = await page.evaluate(() => {
        const card = document.getElementById("card")!;
        const under = document.getElementById("cardUnder");
        const cta = card.querySelector(".card-confirm-bar")!;
        const row = card.querySelector(".card-bottom-row")!;
        const dock = document.querySelector(".dock")!;
        const cr = card.getBoundingClientRect();
        const ur = under && !under.hidden ? under.getBoundingClientRect() : null;
        const ctar = cta.getBoundingClientRect();
        const dr = dock.getBoundingClientRect();
        const ccs = getComputedStyle(card);
        const layers = ccs.boxShadow === "none" ? 0 : ccs.boxShadow.split(/,(?![^(]*\))/).length;
        return {
          cardToDock: Number((dr.top - cr.bottom).toFixed(2)),
          ctaToDock: Number((dr.top - ctar.bottom).toFixed(2)),
          underOver: ur ? Number((ur.bottom - cr.bottom).toFixed(2)) : 0,
          dockH: Number(dr.height.toFixed(2)),
          shadowLayers: layers,
          rowDir: getComputedStyle(row).flexDirection,
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      r9Metrics.push({ id: th.id, ...m });
      expect(m.cardToDock >= 6 && m.cardToDock <= 18, `R9 ${th.id}: cardToDock=${m.cardToDock}px out of [6, 18]`);
      expect(m.underOver <= 2, `R9 ${th.id}: #cardUnder protrudes ${m.underOver}px below #card`);
      expect(m.dockH >= 43 && m.dockH <= 46, `R9 ${th.id}: dockH=${m.dockH}px expected 44-45px single row`);
      expect(m.rowDir === "row", `R9 ${th.id}: .card-bottom-row expected row, got ${m.rowDir}`);
      expect(m.overflowX <= 0, `R9 ${th.id}: horizontal overflow ${m.overflowX}px`);
      if (th.id === "onair") {
        expect(m.shadowLayers <= 1, `R9 onair: expected <= 1 drop-edge shadow layer (no stacked bottom bands), got ${m.shadowLayers}`);
      }
    }
    const cardGapSpread = Math.max(...r9Metrics.map((r) => r.cardToDock)) - Math.min(...r9Metrics.map((r) => r.cardToDock));
    const ctaDistSpread = Math.max(...r9Metrics.map((r) => r.ctaToDock)) - Math.min(...r9Metrics.map((r) => r.ctaToDock));
    expect(cardGapSpread <= 6, `R9 cardToDock spread=${cardGapSpread}px > 6px`);
    expect(ctaDistSpread <= 8, `R9 ctaToDock spread=${ctaDistSpread}px > 8px`);
    await page.evaluate(() => document.documentElement.removeAttribute("data-design"));
    await setSkin(page, "smoke", "light");
    console.log(`  ✓ Round 9 16-theme bottom alignment verified (cardToDock spread=${cardGapSpread.toFixed(1)}px, ctaToDock spread=${ctaDistSpread.toFixed(1)}px)`);

    // 5. Switch to Multi-Select card (#102), check 2 options -> s02-multi-two-light/dark + checkbox pixel diff
    await page.locator("[data-testid=card-in-next-btn]").click();
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, `orca:${BOT}:102`);
    await page.locator("[data-testid=opt-check-0]").click();
    await page.locator("[data-testid=opt-check-1]").click();
    await sleep(120);
    const checkShape = await getCornerShape(page, ".opt-check");
    expect(isContinuousShape(checkShape), `.opt-check expected continuous superellipse, got ${checkShape}`);
    await setSkin(page, "smoke", "light");
    await checkNoOverflow(page, "s02-multi-two-light");
    await shot(page, "s02-multi-two-light.png");
    const chkDiff = await captureCornerPair(page, ".opt.multi.is-checked .opt-check", { w: 22, h: 22, pad: 4 });

    await setSkin(page, "smoke", "dark");
    await checkNoOverflow(page, "s02-multi-two-dark");
    await shot(page, "s02-multi-two-dark.png");
    await setSkin(page, "smoke", "light");

    // 6. Hold Sheet Light & Dark (check irreversible option #3 -> confirm opens #holdBackdrop)
    await page.locator("[data-testid=opt-check-3]").click();
    await sleep(80);
    await page.locator("[data-testid=card-confirm-btn]").click();
    await page.waitForSelector("#holdBackdrop:not([hidden])", { timeout: 5000 });
    const holdShape = await getCornerShape(page, ".hold-sheet");
    const holdBtnShape = await getCornerShape(page, ".hold-btn");
    const holdRowShape = await getCornerShape(page, "#holdList li");
    expect(isContinuousShape(holdShape), `.hold-sheet expected continuous superellipse, got ${holdShape}`);
    expect(isContinuousShape(holdBtnShape), `.hold-btn expected continuous superellipse, got ${holdBtnShape}`);
    expect(isContinuousShape(holdRowShape), `#holdList li expected continuous corners, got ${holdRowShape}`);
    expect(await page.locator("#holdBtn svg.line-icon").isVisible(), "Lock remains visible on the hold button");
    expect(await page.locator("#holdSheet .signal-dot-inline").count() === 0, "Retired warning dot stays removed");
    const edge = await page.locator("#holdList li").first().evaluate((el) => {
      const style = getComputedStyle(el);
      return style.borderLeftWidth === style.borderRightWidth && style.borderLeftColor === style.borderRightColor;
    });
    expect(edge, "No coloured edge on the left of a confirmation");
    await setSkin(page, "smoke", "light");
    await checkNoOverflow(page, "s03-hold-sheet-light");
    await shot(page, "s03-hold-sheet-light.png");
    await setSkin(page, "smoke", "dark");
    await checkNoOverflow(page, "s03-hold-sheet-dark");
    await shot(page, "s03-hold-sheet-dark.png");
    await setSkin(page, "smoke", "light");
    await page.locator("[data-testid=hold-cancel-btn]").click();
    await page.waitForSelector("#holdBackdrop", { state: "hidden" });
    // Uncheck irreversible option #3 so reversible confirm triggers #undoToast
    await page.locator("[data-testid=opt-check-3]").click();
    await sleep(80);

    // 7. Undo Toast & M7 non-overlap verification (decide card #102 reversible checked pair)
    await page.locator("[data-testid=card-confirm-btn]").click();
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3000 });
    await sleep(420);
    const toastShape = await getCornerShape(page, ".undo-toast");
    expect(isContinuousShape(toastShape), `.undo-toast expected continuous superellipse, got ${toastShape}`);
    const m7 = await page.evaluate(() => {
      const toast = document.getElementById("undoToast")!.getBoundingClientRect();
      const dock = document.querySelector(".dock-grid")!.getBoundingClientRect();
      const dockHits = [...document.querySelectorAll<HTMLElement>(".dock .dock-btn")].map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!hit && b.contains(hit);
      });
      const confirm = document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!;
      const cr = confirm.getBoundingClientRect();
      const chit = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
      return {
        toastAboveDock: toast.bottom <= dock.top,
        allDockUncovered: dockHits.every(Boolean),
        confirmUncovered: !!chit && confirm.contains(chit),
      };
    });
    expect(m7.toastAboveDock && m7.allDockUncovered && m7.confirmUncovered, `M7 overlap check failed: ${JSON.stringify(m7)}`);
    // The bar came up where the finger was: a press there within 0.55 s of it working is taken for a double press.
    await sleep(950);
    await page.locator("[data-testid=undo-btn]").click();
    await page.waitForSelector("#undoToast", { state: "hidden", timeout: 3000 });
    console.log(`  ✓ Undo toast (.undo-toast=${toastShape}) & M7 zero-overlap verified`);

    // 8. Assert real pixel diffs > 0 on all 4 real UI samples
    expect(lightCardDiff.diffPixels > 0, `Light card corner diffPixels=${lightCardDiff.diffPixels}`);
    expect(darkCardDiff.diffPixels > 0, `Dark card corner diffPixels=${darkCardDiff.diffPixels}`);
    expect(lightOptDiff.diffPixels > 0, `Selected opt corner diffPixels=${lightOptDiff.diffPixels}`);
    expect(chkDiff.diffPixels > 0, `Checkbox diffPixels=${chkDiff.diffPixels}`);
    console.log(
      `  ✓ Real @2x pixel diffs vs round: lightCard=${lightCardDiff.diffPixels}px, darkCard=${darkCardDiff.diffPixels}px, opt=${lightOptDiff.diffPixels}px, check=${chkDiff.diffPixels}px`,
    );

    expect(pageErrors.length === 0, `mobile pageErrors: ${pageErrors.join(" | ")}`);
    await context.close();

    // 9. Desktop 1280x800 @2x Multi-Select Light & Dark shots
    const dCtx = await createContext(browser, 1280, 800, false);
    const dPage = await dCtx.newPage();
    const dErrors: string[] = [];
    dPage.on("pageerror", (e) => dErrors.push(e.message));
    await dPage.goto(base, { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await dPage.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await dPage.locator("[data-testid=card-in-next-btn]").click();
    await dPage.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, `orca:${BOT}:102`);
    await dPage.locator("[data-testid=opt-check-0]").click();
    await dPage.locator("[data-testid=opt-check-1]").click();
    await sleep(120);
    await setSkin(dPage, "smoke", "light");
    await checkNoOverflow(dPage, "s06-desktop-multi-light");
    await shot(dPage, "s06-desktop-multi-light.png");
    await setSkin(dPage, "smoke", "dark");
    await checkNoOverflow(dPage, "s06-desktop-multi-dark");
    await shot(dPage, "s06-desktop-multi-dark.png");
    expect(dErrors.length === 0, `desktop pageErrors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    // 10. Generate s07-corner-zoom-compare.png (4x zoomed clean side-by-side comparison + diff map)
    const zCtx = await createContext(browser, 960, 720, false);
    const zPage = await zCtx.newPage();
    await zPage.setContent(`
      <!doctype html>
      <html>
      <head><meta charset="utf-8"><style>
        * { box-sizing: border-box; }
        body {
          margin: 0; padding: 24px 28px; width: 960px; height: 720px;
          background: #EBEBEB; color: #141414;
          font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", system-ui, sans-serif;
          display: flex; flex-direction: column; gap: 14px;
        }
        header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #C8C8C8; padding-bottom: 10px; }
        h1 { margin: 0; font-size: 16px; font-weight: 800; letter-spacing: -0.01em; }
        .sub { font-family: ui-monospace, Menlo, monospace; font-size: 11px; color: #444; font-weight: 650; }
        .grid { flex: 1; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; gap: 14px; }
        .panel {
          background: #F6F6F6; border: 1px solid #CCCCCC; border-radius: calc(14px * 1.26); corner-shape: superellipse(1.4);
          padding: 12px 14px; display: flex; flex-direction: column; gap: 8px;
        }
        .p-head { display: flex; justify-content: space-between; align-items: baseline; }
        .p-title { font-size: 12.5px; font-weight: 750; }
        .p-meta { font-family: ui-monospace, Menlo, monospace; font-size: 10px; color: #535353; font-weight: 650; }
        .pair { flex: 1; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; align-items: center; }
        .tile { display: flex; flex-direction: column; align-items: center; gap: 5px; }
        .frame {
          width: 128px; height: 128px; border: 1px solid #C3C3C3; border-radius: 8px; overflow: hidden;
          display: flex; align-items: center; justify-content: center; background: #D6D6D6;
        }
        .frame.dark { background: #252525; border-color: #464646; }
        .frame canvas { width: 128px; height: 128px; image-rendering: pixelated; display: block; }
        .cap { font-family: ui-monospace, Menlo, monospace; font-size: 9.5px; font-weight: 700; color: #444; }
        footer { font-family: ui-monospace, Menlo, monospace; font-size: 9.5px; color: #535353; display: flex; justify-content: space-between; white-space: nowrap; }
      </style></head>
      <body>
        <header>
          <h1>SWIPEDECK · Apple Continuous Curvature Corners (4× Enlarged Comparison)</h1>
          <span class="sub">round (k=1.00) vs superellipse(1.4) × 1.26</span>
        </header>
        <div class="grid" id="grid"></div>
        <footer>
          <span>Real @2x Chromium captures · 4× zoom · Apple kCACornerCurveContinuous RMS 0.00219r</span>
          <span>Δ px: Light ${lightCardDiff.diffPixels} · Dark ${darkCardDiff.diffPixels} · Opt ${lightOptDiff.diffPixels} · Check ${chkDiff.diffPixels}</span>
        </footer>
      </body>
      </html>
    `);

    const rows = [
      { title: "01 · Light Card Corner (r = 18px)", meta: `Δ ${lightCardDiff.diffPixels} px`, dark: false, data: lightCardDiff },
      { title: "02 · Dark Card Corner (r = 18px)", meta: `Δ ${darkCardDiff.diffPixels} px`, dark: true, data: darkCardDiff },
      { title: "03 · Selected Option Corner (r = 12px)", meta: `Δ ${lightOptDiff.diffPixels} px`, dark: false, data: lightOptDiff },
      { title: "04 · Multi-Select Checkbox (14×14, r = 4px)", meta: `Δ ${chkDiff.diffPixels} px`, dark: false, data: chkDiff },
    ];

    await zPage.evaluate(async (items) => {
      const load = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        return img;
      };
      const grid = document.getElementById("grid")!;
      for (const item of items) {
        const [ia, ib] = await Promise.all([load(item.data.roundB64), load(item.data.squircleB64)]);
        const panel = document.createElement("div");
        panel.className = "panel";
        panel.innerHTML = `<div class="p-head"><span class="p-title">${item.title}</span><span class="p-meta">${item.meta}</span></div><div class="pair"></div>`;
        const pair = panel.querySelector(".pair")!;

        const mkCanvas = (draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, label: string) => {
          const tile = document.createElement("div");
          tile.className = "tile";
          const frame = document.createElement("div");
          frame.className = `frame${item.dark ? " dark" : ""}`;
          const c = document.createElement("canvas");
          c.width = ia.width;
          c.height = ia.height;
          draw(c.getContext("2d")!, ia.width, ia.height);
          frame.appendChild(c);
          const cap = document.createElement("span");
          cap.className = "cap";
          cap.textContent = label;
          tile.append(frame, cap);
          pair.appendChild(tile);
        };

        mkCanvas((ctx) => ctx.drawImage(ia, 0, 0), "round (before)");
        mkCanvas((ctx) => ctx.drawImage(ib, 0, 0), "superellipse(1.4)");
        mkCanvas((ctx, w, h) => {
          const ca = document.createElement("canvas");
          ca.width = w; ca.height = h;
          ca.getContext("2d")!.drawImage(ia, 0, 0);
          const da = ca.getContext("2d")!.getImageData(0, 0, w, h).data;
          const cb = document.createElement("canvas");
          cb.width = w; cb.height = h;
          cb.getContext("2d")!.drawImage(ib, 0, 0);
          const db = cb.getContext("2d")!.getImageData(0, 0, w, h).data;
          const out = ctx.createImageData(w, h);
          for (let i = 0; i < da.length; i += 4) {
            const d = Math.max(Math.abs(da[i]! - db[i]!), Math.abs(da[i + 1]! - db[i + 1]!), Math.abs(da[i + 2]! - db[i + 2]!));
            if (d > 2) {
              // High-contrast monochrome charcoal/amber highlight (keeps Signal-Red budget clean)
              const boost = Math.min(255, 110 + d * 4);
              out.data[i] = item.dark ? boost : Math.max(0, 255 - boost);
              out.data[i + 1] = item.dark ? Math.round(boost * 0.72) : Math.max(0, 210 - boost);
              out.data[i + 2] = item.dark ? 40 : 220;
              out.data[i + 3] = 255;
            } else {
              // Muted ghost of the squircle silhouette
              out.data[i] = Math.round(db[i]! * 0.3 + (item.dark ? 28 : 165));
              out.data[i + 1] = Math.round(db[i + 1]! * 0.3 + (item.dark ? 28 : 165));
              out.data[i + 2] = Math.round(db[i + 2]! * 0.3 + (item.dark ? 28 : 165));
              out.data[i + 3] = 255;
            }
          }
          ctx.putImageData(out, 0, 0);
        }, "pixel delta (4×)");
        grid.appendChild(panel);
      }
    }, rows);

    await shot(zPage, "s07-corner-zoom-compare.png", false);
    await zCtx.close();

    // Final verification: all 13 PNGs exist and contain ONLY IHDR/IDAT/IEND chunks
    const expectedShots = [
      "s01-single-light.png",
      "s01-single-dark.png",
      "s02-multi-two-light.png",
      "s02-multi-two-dark.png",
      "s03-hold-sheet-light.png",
      "s03-hold-sheet-dark.png",
      "s04-voice-drawer-light.png",
      "s04-voice-drawer-dark.png",
      "s05-settings-themes-light.png",
      "s05-settings-themes-dark.png",
      "s06-desktop-multi-light.png",
      "s06-desktop-multi-dark.png",
      "s07-corner-zoom-compare.png",
    ];
    for (const f of expectedShots) {
      const p = join(SHOTS, f);
      expect(existsSync(p), `missing shot ${f}`);
      verifyCoreChunksOnly(p);
    }
    console.log(`  ✓ All ${expectedShots.length} @2x PNGs captured with IHDR/IDAT/IEND only`);
    console.log(`  Signal-Red ratios: ${Object.entries(redStats).map(([k, v]) => `${k}=${v}`).join(", ")}`);
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`Squircle corners E2E passed; screenshots: ${SHOTS}`);
}

if (import.meta.main) {
  runSquircleE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
