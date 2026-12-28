// Item #395 E2E Verification & @2x Screenshot Capture (ephemeral 127.0.0.1:0, isolated demo mode, 0 real Orca calls):
//   - Pillar 1: True Fullscreen API toggle (top HUD button, video bar button, `f` key, `fullscreenchange` sync,
//     staged Escape keeping viewer open until 2nd Esc, `fs.close()` auto-exit) + graceful fallback on unsupported/rejected API (0 errors)
//   - Pillar 2: Unrestricted wide desktop video (exceeds legacy 720px / calc(100dvh-280px) limits), full viewport
//     expansion when HUD hidden, and 90° landscape rotation for videos with swapped axes & working controls
//   - Pillar 3: Smooth top/bottom HUD hide/show toggle (canvas single-tap, HUD button, `h` key, tap-to-restore),
//     measurable image & video rendering area growth when HUD hides, and 100% non-regression of double-tap 2x zoom,
//     pinch zoom, left/right swipe, downward flick close, compare slider, and PDF viewer
//   - All 15 themes (16 variants Light/Dark, incl. 8-Bit & Terminal 0px sharp corners) audited at 360/393/1440px:
//     WCAG 2.1 AA >= 4.5:1 contrast, 0px horizontal overflow, >= 44x44px fullscreen targets
//   - Captures 5 @2x PNGs (IHDR,IDAT,IEND only, Signal-Red <= 0.50%, 0 PII) into .jade/media-fullscreen-shots/

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = process.env.SWIPEDECK_MF_SHOTS_DIR
  ? resolve(process.env.SWIPEDECK_MF_SHOTS_DIR)
  : join(ROOT, ".jade", "media-fullscreen-shots");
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

async function saveShot(page: Page, name: string): Promise<{ path: string; width: number; height: number; signalRedPct: number }> {
  await sleep(180);
  const out = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  const clean = stripPngToCoreChunks(Buffer.from(raw));
  writeFileSync(out, clean);
  const meta = verifyShotPng(out);
  const dims = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  assert.equal(meta.width, dims.w * 2, `${name}: expected @2x width ${dims.w * 2}, got ${meta.width}`);
  assert.equal(meta.height, dims.h * 2, `${name}: expected @2x height ${dims.h * 2}, got ${meta.height}`);
  // Guard 0 local path / private host leakage in DOM text
  const text = await page.evaluate(() => document.body.innerText);
  for (const pattern of [/\/Users\/[A-Za-z0-9._-]+/, /\/home\/[A-Za-z0-9._-]+/, /\.ts\.net\b/i]) {
    assert(!pattern.test(text), `${name}: unexpected private token matching ${pattern} in DOM`);
  }
  return { path: out, ...meta };
}

async function navigateToMediaCard(page: Page): Promise<void> {
  // Advance from release-93-v2 -> release-93 -> design-103-v2 (6-media card with images, SVGs, video, audio)
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  for (let i = 0; i < 6; i++) {
    const id = await page.getAttribute("#card", "data-card-id");
    if (id === "sandbox:design-103-v2") return;
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(90);
  }
  assert.equal(await page.getAttribute("#card", "data-card-id"), "sandbox:design-103-v2", "reached design-103-v2 media card");
}

async function openViewerAt(page: Page, mediaIndex: number): Promise<void> {
  await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]");
    if (strip) strip.scrollLeft = 0;
  });
  await sleep(80);
  await page.click("[data-testid=card-media-open-0]");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
  if (mediaIndex !== 0) {
    await page.click(`[data-testid=fs-thumb-${mediaIndex}]`);
    await sleep(220);
  } else {
    await sleep(180);
  }
}

async function tapTouch(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 0, radiusX: 4, radiusY: 4, force: 1 }],
  });
  await sleep(35);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function flickTouch(cdp: CDPSession, x0: number, y0: number, dx: number, dy: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 0, radiusX: 4, radiusY: 4, force: 1 }],
  });
  for (let s = 1; s <= 10; s++) {
    await sleep(14);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: Math.round(x0 + (dx * s) / 10),
          y: Math.round(y0 + (dy * s) / 10),
          id: 0,
          radiusX: 4,
          radiusY: 4,
          force: 1,
        },
      ],
    });
  }
  await sleep(14);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function pinchTouch(cdp: CDPSession, cx: number, cy: number, startHalf: number, endHalf: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: Math.round(cx - startHalf), y: Math.round(cy), id: 1, radiusX: 4, radiusY: 4, force: 1 },
      { x: Math.round(cx + startHalf), y: Math.round(cy), id: 2, radiusX: 4, radiusY: 4, force: 1 },
    ],
  });
  for (let s = 1; s <= 8; s++) {
    await sleep(16);
    const half = startHalf + ((endHalf - startHalf) * s) / 8;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: Math.round(cx - half), y: Math.round(cy), id: 1, radiusX: 4, radiusY: 4, force: 1 },
        { x: Math.round(cx + half), y: Math.round(cy), id: 2, radiusX: 4, radiusY: 4, force: 1 },
      ],
    });
  }
  await sleep(16);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

interface ViewerAudit {
  theme: string;
  viewport: string;
  pageOverflow: number;
  minContrast: number;
  hudBtnMinSize: number;
  videoFsMinSize: number;
  maxRightOverflow: number;
  sharpRadiiOk: boolean;
  details: Record<string, number | string | boolean>;
}

async function auditViewerInCurrentTheme(page: Page, theme: string, viewport: string, expectSharp: boolean): Promise<ViewerAudit> {
  return page.evaluate(
    ({ themeName, vp, sharp }) => {
      const parseColor = (raw: string): [number, number, number, number] => {
        const m = raw.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
        if (!m) return [0, 0, 0, 1];
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      };
      const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
        const a = fg[3];
        return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
      };
      const resolveBg = (el: Element): [number, number, number] => {
        const stack: [number, number, number, number][] = [];
        let cur: Element | null = el;
        while (cur) {
          const c = parseColor(getComputedStyle(cur).backgroundColor);
          if (c[3] > 0) stack.push(c);
          cur = cur.parentElement;
        }
        let rgb: [number, number, number] = [5, 5, 7];
        for (let i = stack.length - 1; i >= 0; i--) rgb = composite(stack[i]!, rgb);
        return rgb;
      };
      const lum = ([r, g, b]: [number, number, number]): number => {
        const f = (v: number) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.7152 * 0 + 0.0722 * f(b);
      };
      const contrast = (el: HTMLElement): number => {
        const bg = resolveBg(el);
        const fg = composite(parseColor(getComputedStyle(el).color), bg);
        const la = lum(fg);
        const lb = lum(bg);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      };

      const selectors = [
        '[data-testid="fs-hud-toggle-btn"]',
        '[data-testid="fs-native-fullscreen-btn"]',
        '[data-testid="fs-close-btn"]',
        '[data-testid="fs-video-play"]',
        '[data-testid="fs-video-speed"]',
        '[data-testid="fs-video-mute"]',
        '[data-testid="fs-video-fullscreen"]',
        '[data-testid="fs-video-time"]',
        '[data-testid="fs-rotate-btn"]',
      ];
      let minContrast = 99;
      let maxRightOverflow = 0;
      const details: Record<string, number | string | boolean> = {};
      for (const sel of selectors) {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el || el.hidden) continue;
        const c = contrast(el);
        if (c < minContrast) minContrast = c;
        const r = el.getBoundingClientRect();
        const over = Math.max(0, Math.ceil(r.right - innerWidth), Math.ceil(-r.left));
        if (over > maxRightOverflow) maxRightOverflow = over;
        details[sel] = Math.round(c * 100) / 100;
      }

      const hudBtns = ['[data-testid="fs-hud-toggle-btn"]', '[data-testid="fs-native-fullscreen-btn"]', '[data-testid="fs-close-btn"]'].map(
        (s) => document.querySelector<HTMLElement>(s)!.getBoundingClientRect(),
      );
      const hudBtnMinSize = Math.min(...hudBtns.flatMap((r) => [Math.round(r.width), Math.round(r.height)]));
      const vFsRect = document.querySelector<HTMLElement>('[data-testid="fs-video-fullscreen"]')!.getBoundingClientRect();
      const videoFsMinSize = Math.min(Math.round(vFsRect.width), Math.round(vFsRect.height));

      let sharpRadiiOk = true;
      if (sharp) {
        const sharpTargets = [
          '[data-testid="fs-hud-toggle-btn"]',
          '[data-testid="fs-native-fullscreen-btn"]',
          '[data-testid="fs-close-btn"]',
          ".mv-controls",
          '[data-testid="fs-video-fullscreen"]',
          ".fs-video",
        ];
        for (const s of sharpTargets) {
          const el = document.querySelector<HTMLElement>(s);
          if (!el) continue;
          const br = getComputedStyle(el).borderRadius;
          if (br !== "0px") {
            sharpRadiiOk = false;
            details[`radius:${s}`] = br;
          }
        }
      }

      const pageOverflow = Math.max(0, document.documentElement.scrollWidth - innerWidth);
      return {
        theme: themeName,
        viewport: vp,
        pageOverflow,
        minContrast: Math.round(minContrast * 100) / 100,
        hudBtnMinSize,
        videoFsMinSize,
        maxRightOverflow,
        sharpRadiiOk,
        details,
      };
    },
    { themeName: theme, vp: viewport, sharp: expectSharp },
  );
}

async function run(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    demoMode: true, lexiconPath: null,
    publicDir: join(ROOT, "public"),
    allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  let browser: Browser | null = null;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const netErrors: string[] = [];
  const shotsSummary: Record<string, { path: string; width: number; height: number; signalRedPct: number }> = {};

  try {
    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
      args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"],
    });

    const attachMonitors = (page: Page, label: string) => {
      page.on("pageerror", (e) => pageErrors.push(`${label}: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(`${label}: ${m.text()}`);
      });
      page.on("response", (r) => {
        if (r.status() >= 400) netErrors.push(`${label} ${r.status()}: ${r.url()}`);
      });
    };

    // =========================================================================
    // 1. Desktop Wide (1440x900 @2x): Unrestricted Video, HUD Hide/Show, True Fullscreen API + Fallback
    // =========================================================================
    const dCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const dPage = await dCtx.newPage();
    attachMonitors(dPage, "desktop");
    await dPage.goto(`${baseUrl}/?scheme=smoke&mode=light`, { waitUntil: "networkidle" });
    await navigateToMediaCard(dPage);
    await openViewerAt(dPage, 4); // Video 5/6
    await sleep(300);

    // Wait for video metadata so intrinsic aspect is loaded
    await dPage.waitForFunction(() => {
      const v = document.querySelector<HTMLVideoElement>("#fsFrame video");
      return !!v && v.readyState >= 1;
    });
    await sleep(220);

    // Check unrestricted wide desktop video sizing (must smash legacy 720px width & calc(100dvh - 280px) limits)
    const wideHudVisible = await dPage.evaluate(() => {
      const shell = document.querySelector<HTMLElement>(".fs-video-shell")!.getBoundingClientRect();
      const video = document.querySelector<HTMLVideoElement>("#fsFrame video")!.getBoundingClientRect();
      const ctrl = document.querySelector<HTMLElement>(".mv-controls")!.getBoundingClientRect();
      const hudTop = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const hudBot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      const fsBtn = document.querySelector<HTMLElement>('[data-testid="fs-native-fullscreen-btn"]')!.getBoundingClientRect();
      const hudBtn = document.querySelector<HTMLElement>('[data-testid="fs-hud-toggle-btn"]')!.getBoundingClientRect();
      const vFsBtn = document.querySelector<HTMLElement>('[data-testid="fs-video-fullscreen"]')!.getBoundingClientRect();
      const rotBtn = document.querySelector<HTMLElement>('[data-testid="fs-rotate-btn"]')!;
      return {
        shellW: Math.round(shell.width),
        videoW: Math.round(video.width),
        videoH: Math.round(video.height),
        ctrlBot: Math.round(ctrl.bottom),
        hudTopBot: Math.round(hudTop.bottom),
        hudBotTop: Math.round(hudBot.top),
        fsBtnW: Math.round(fsBtn.width),
        fsBtnH: Math.round(fsBtn.height),
        hudBtnW: Math.round(hudBtn.width),
        hudBtnH: Math.round(hudBtn.height),
        vFsBtnW: Math.round(vFsBtn.width),
        vFsBtnH: Math.round(vFsBtn.height),
        rotVisible: !rotBtn.hidden,
      };
    });
    assert(wideHudVisible.shellW > 1300, `Desktop video shell must break 720px cap (got ${wideHudVisible.shellW}px)`);
    assert(wideHudVisible.videoW > 1000, `Desktop video width must exceed 720px cap (got ${wideHudVisible.videoW}px)`);
    assert(wideHudVisible.videoH > 580, `Desktop video height should maximize between HUDs (got ${wideHudVisible.videoH}px)`);
    assert(wideHudVisible.ctrlBot <= wideHudVisible.hudBotTop + 2, `Video controls must not collide with #fsHudBot (${JSON.stringify(wideHudVisible)})`);
    assert(wideHudVisible.fsBtnW >= 44 && wideHudVisible.fsBtnH >= 44, "HUD Fullscreen button >= 44x44px");
    assert(wideHudVisible.hudBtnW >= 44 && wideHudVisible.hudBtnH >= 44, "HUD Toggle button >= 44x44px");
    assert(wideHudVisible.vFsBtnW >= 44 && wideHudVisible.vFsBtnH >= 44, "Video bar Fullscreen button >= 44x44px");
    assert(wideHudVisible.rotVisible, "Rotate button must be visible on video");

    // Capture mf01-video-desktop-wide-light.png (1440x900 @2x)
    shotsSummary.mf01 = await saveShot(dPage, "mf01-video-desktop-wide-light.png");
    console.log(`  ✓ Captured mf01-video-desktop-wide-light.png (video=${wideHudVisible.videoW}×${wideHudVisible.videoH}px, signalRed=${shotsSummary.mf01.signalRedPct}%)`);

    // Single click on video canvas toggles HUD hidden -> video expands to ~100vw x 100dvh!
    const vBox = (await dPage.locator("#fsFrame video").boundingBox())!;
    await dPage.mouse.click(vBox.x + vBox.width / 2, vBox.y + vBox.height / 2);
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.hud === "hidden");
    await sleep(240);

    const wideHudHidden = await dPage.evaluate(() => {
      const video = document.querySelector<HTMLVideoElement>("#fsFrame video")!.getBoundingClientRect();
      const topStyle = getComputedStyle(document.getElementById("fsHudTop")!);
      const botStyle = getComputedStyle(document.getElementById("fsHudBot")!);
      const ctrlStyle = getComputedStyle(document.querySelector<HTMLElement>(".mv-controls")!);
      return {
        videoW: Math.round(video.width),
        videoH: Math.round(video.height),
        topOpacity: Number(topStyle.opacity),
        botOpacity: Number(botStyle.opacity),
        ctrlOpacity: Number(ctrlStyle.opacity),
        topPE: topStyle.pointerEvents,
        botPE: botStyle.pointerEvents,
      };
    });
    assert(wideHudHidden.videoW >= 1430 && wideHudHidden.videoH >= 890, `HUD-hidden video must expand to ~100vw×100dvh (got ${wideHudHidden.videoW}×${wideHudHidden.videoH})`);
    assert(wideHudHidden.videoH > wideHudVisible.videoH + 120, `HUD-hidden video height (${wideHudHidden.videoH}) must measurably exceed HUD-visible height (${wideHudVisible.videoH})`);
    assert(wideHudHidden.topOpacity === 0 && wideHudHidden.botOpacity === 0 && wideHudHidden.ctrlOpacity === 0, "HUD & video controls hidden cleanly");
    assert(wideHudHidden.topPE === "none" && wideHudHidden.botPE === "none", "Hidden HUD has pointer-events: none");

    // Capture mf02-video-desktop-hud-hidden.png (1440x900 @2x)
    shotsSummary.mf02 = await saveShot(dPage, "mf02-video-desktop-hud-hidden.png");
    console.log(`  ✓ Captured mf02-video-desktop-hud-hidden.png (video=${wideHudHidden.videoW}×${wideHudHidden.videoH}px, signalRed=${shotsSummary.mf02.signalRedPct}%)`);

    // Click video canvas again -> HUD returns immediately
    await dPage.mouse.click(720, 450);
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.hud === "visible");
    await sleep(160);

    // Keyboard `h` toggles HUD
    await dPage.keyboard.press("h");
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.hud === "hidden");
    await dPage.keyboard.press("h");
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.hud === "visible");

    // Test Native Fullscreen API wiring (requestFullscreen / fullscreenchange / `f` key / staged Esc / close auto-exit)
    await dPage.evaluate(() => {
      const root = document.getElementById("fs")!;
      const state = { req: 0, exit: 0, el: null as Element | null };
      (window as unknown as Record<string, unknown>).__fsSpy = state;
      Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => state.el });
      Object.defineProperty(document, "fullscreenEnabled", { configurable: true, get: () => true });
      root.requestFullscreen = async () => {
        state.req++;
        state.el = root;
        document.dispatchEvent(new Event("fullscreenchange"));
      };
      document.exitFullscreen = async () => {
        state.exit++;
        state.el = null;
        document.dispatchEvent(new Event("fullscreenchange"));
      };
    });

    // `f` key enters true fullscreen
    await dPage.keyboard.press("f");
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.fullscreen === "native");
    const fsBtnPressed = await dPage.getAttribute('[data-testid="fs-native-fullscreen-btn"]', "aria-pressed");
    const vFsBtnPressed = await dPage.getAttribute('[data-testid="fs-video-fullscreen"]', "aria-pressed");
    assert.equal(fsBtnPressed, "true", "HUD fullscreen aria-pressed=true");
    assert.equal(vFsBtnPressed, "true", "Video bar fullscreen aria-pressed=true");

    // Staged Esc: 1st Esc exits native fullscreen, viewer stays open!
    await dPage.keyboard.press("Escape");
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.fullscreen === "off");
    assert(await dPage.locator("[data-testid=fullscreen-modal]").isVisible(), "1st Esc exited native fullscreen without closing viewer");

    // Video bar button re-enters fullscreen -> close() auto-exits fullscreen
    await dPage.click('[data-testid="fs-video-fullscreen"]');
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.fullscreen === "native");
    await dPage.click('[data-testid="fs-close-btn"]');
    await dPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
    const spyAfterClose = await dPage.evaluate(() => (window as unknown as { __fsSpy: { req: number; exit: number; el: Element | null } }).__fsSpy);
    assert.equal(spyAfterClose.req, 2, "2 requestFullscreen calls");
    assert.equal(spyAfterClose.exit, 2, "fs.close() cleanly called exitFullscreen()");
    assert.equal(spyAfterClose.el, null, "fullscreenElement cleared after close()");

    // Test graceful fallback when requestFullscreen rejects (zero console/page errors!)
    await openViewerAt(dPage, 0); // Image 1/6
    await dPage.evaluate(() => {
      const root = document.getElementById("fs")!;
      root.requestFullscreen = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
    });
    await dPage.click('[data-testid="fs-native-fullscreen-btn"]');
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.fullscreen === "fallback");
    assert.equal(await dPage.getAttribute("#fs", "data-hud"), "hidden", "Fallback activates immersive HUD-hidden mode");
    // Staged Esc exits fallback cleanly
    await dPage.keyboard.press("Escape");
    await dPage.waitForFunction(() => document.getElementById("fs")?.dataset.fullscreen === "off");
    assert.equal(await dPage.getAttribute("#fs", "data-hud"), "visible", "Esc exits fallback and restores HUD");
    assert(await dPage.locator("[data-testid=fullscreen-modal]").isVisible(), "Viewer stays open after exiting fallback");
    await sleep(220);
    // 2nd Esc closes viewer
    await dPage.keyboard.press("Escape");
    await dPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
    console.log("  ✓ Verified Desktop Fullscreen API (f key, video btn, staged Esc, close() auto-exit) + graceful fallback");
    await dCtx.close();

    // =========================================================================
    // 2. Mobile 393x852 @2x: Video 90° Rotation + Controls + Image HUD Visible/Hidden + Gestures + PDF
    // =========================================================================
    const mCtx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const mPage = await mCtx.newPage();
    attachMonitors(mPage, "mobile");
    const cdp = await mCtx.newCDPSession(mPage);

    // 2A. Image HUD visible (Light) -> mf04
    await mPage.goto(`${baseUrl}/?scheme=smoke&mode=light`, { waitUntil: "networkidle" });
    await navigateToMediaCard(mPage);
    await openViewerAt(mPage, 0); // Portrait image 1/6
    await sleep(240);

    const imgVisibleRect = await mPage.evaluate(() => {
      const img = document.querySelector<HTMLImageElement>("#fsFrame img")!.getBoundingClientRect();
      const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return {
        imgW: Math.round(img.width),
        imgH: Math.round(img.height),
        imgTop: Math.round(img.top),
        imgBot: Math.round(img.bottom),
        topBot: Math.round(top.bottom),
        botTop: Math.round(bot.top),
      };
    });
    assert(imgVisibleRect.imgTop >= imgVisibleRect.topBot - 2, `HUD-visible image sits below #fsHudTop (${JSON.stringify(imgVisibleRect)})`);
    assert(imgVisibleRect.imgBot <= imgVisibleRect.botTop + 2, `HUD-visible image sits above #fsHudBot (${JSON.stringify(imgVisibleRect)})`);
    shotsSummary.mf04 = await saveShot(mPage, "mf04-image-mobile-hud-visible-light.png");
    console.log(`  ✓ Captured mf04-image-mobile-hud-visible-light.png (img=${imgVisibleRect.imgW}×${imgVisibleRect.imgH}px, signalRed=${shotsSummary.mf04.signalRedPct}%)`);

    // 2B. Dark mode: Video default upright -> manual 90° Rotation (mf03) + Full Controls Verification + Image HUD Hidden (mf05) + Gestures
    await mPage.goto(`${baseUrl}/?scheme=ink&mode=dark`, { waitUntil: "networkidle" });
    await navigateToMediaCard(mPage);
    await openViewerAt(mPage, 4); // Landscape 16:9 video on portrait 393x852 -> stays upright (0°) by default (Item #658)
    await mPage.waitForFunction(() => {
      const v = document.querySelector<HTMLVideoElement>("#fsFrame video");
      return !!v && v.readyState >= 1;
    });
    await sleep(300);

    assert.equal(await mPage.getAttribute("#fs", "data-rotated"), "false", "Landscape video opens upright (0°) on portrait mobile by default");
    assert.equal(
      await mPage.evaluate(() => {
        const f = document.getElementById("fsFrame")!;
        return f.classList.contains("rot") || getComputedStyle(f).transform !== "none";
      }),
      false,
      "Landscape video has no .rot class or 90° transform on initial open",
    );

    // Explicit manual 縦横切替 rotates video to 90°
    await mPage.click('[data-testid="fs-rotate-btn"]');
    await sleep(300);
    assert.equal(await mPage.getAttribute("#fs", "data-rotated"), "true", "Manual 縦横切替 rotates landscape video to 90° on portrait mobile");
    const rotVid = await mPage.evaluate(() => {
      const frame = document.getElementById("fsFrame")!.getBoundingClientRect();
      const video = document.querySelector<HTMLVideoElement>("#fsFrame video")!.getBoundingClientRect();
      const ctrl = document.querySelector<HTMLElement>(".mv-controls")!.getBoundingClientRect();
      const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
      const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
      return {
        frameL: Math.round(frame.left),
        frameR: Math.round(frame.right),
        frameT: Math.round(frame.top),
        frameB: Math.round(frame.bottom),
        frameW: Math.round(frame.width),
        frameH: Math.round(frame.height),
        videoW: Math.round(video.width),
        videoH: Math.round(video.height),
        ctrlL: Math.round(ctrl.left),
        ctrlR: Math.round(ctrl.right),
        ctrlT: Math.round(ctrl.top),
        ctrlB: Math.round(ctrl.bottom),
        topBot: Math.round(top.bottom),
        botTop: Math.round(bot.top),
      };
    });
    assert(rotVid.frameL >= 0 && rotVid.frameR <= 393, `Rotated video frame within horizontal viewport (${JSON.stringify(rotVid)})`);
    assert(rotVid.frameT >= rotVid.topBot - 2 && rotVid.frameB <= rotVid.botTop + 2, `Rotated video frame strictly inside HUDs (${JSON.stringify(rotVid)})`);
    assert(rotVid.frameH > rotVid.frameW, `Rotated video uses swapped long-axis height (${rotVid.frameH} > ${rotVid.frameW})`);
    assert(rotVid.ctrlL >= 0 && rotVid.ctrlR <= 393 && rotVid.ctrlT >= rotVid.topBot - 2 && rotVid.ctrlB <= rotVid.botTop + 2, `Rotated video controls strictly within safe bounds (${JSON.stringify(rotVid)})`);

    // Verify all rotated video controls operate cleanly: play, seek, mute, fullscreen, rotate-off/on
    await mPage.click('[data-testid="fs-video-play"]');
    await sleep(220);
    const playingRotated = await mPage.evaluate(() => {
      const v = document.querySelector<HTMLVideoElement>("#fsFrame video")!;
      return !v.paused;
    });
    assert(playingRotated, "Play button works while video is rotated 90°");

    // Seek while rotated
    await mPage.evaluate(() => {
      const seek = document.querySelector<HTMLInputElement>('[data-testid="fs-video-seek"]')!;
      seek.value = "500";
      seek.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await sleep(100);
    const seekedTime = await mPage.evaluate(() => document.querySelector<HTMLVideoElement>("#fsFrame video")!.currentTime);
    assert(seekedTime > 0, `Seek bar updates currentTime while rotated 90° (got ${seekedTime})`);

    // Mute while rotated
    await mPage.click('[data-testid="fs-video-mute"]');
    assert.equal(await mPage.getAttribute('[data-testid="fs-video-mute"]', "aria-pressed"), "true", "Mute button toggles while rotated 90°");

    // Capture mf03-video-mobile-rotated-dark.png (393x852 @2x)
    shotsSummary.mf03 = await saveShot(mPage, "mf03-video-mobile-rotated-dark.png");
    console.log(`  ✓ Captured mf03-video-mobile-rotated-dark.png (rotFrame=${rotVid.frameW}×${rotVid.frameH}px, signalRed=${shotsSummary.mf03.signalRedPct}%)`);

    // Pause before switching & verify rotate toggle off/on works
    await mPage.click('[data-testid="fs-video-play"]');
    await mPage.click('[data-testid="fs-rotate-btn"]');
    await sleep(300);
    assert.equal(await mPage.getAttribute("#fs", "data-rotated"), "false", "Video un-rotated to upright");
    await mPage.click('[data-testid="fs-rotate-btn"]');
    await sleep(300);
    assert.equal(await mPage.getAttribute("#fs", "data-rotated"), "true", "Video re-rotated to 90°");

    // Switch via filmstrip to Landscape Image 4/6 (index 3) -> resets to 0° upright even though video was rotated 90°
    await mPage.click('[data-testid="fs-thumb-3"]');
    await sleep(240);
    assert.equal(await mPage.getAttribute("#fs", "data-rotated"), "false", "Switching to landscape image resets orientation to upright (0°)");
    assert.equal(
      await mPage.evaluate(() => document.getElementById("fsFrame")!.classList.contains("rot")),
      false,
      "Landscape image has no .rot class after slide switch",
    );

    // Switch to Image 1/6 (portrait) in Dark mode -> single tap hides HUD -> mf05
    await mPage.click('[data-testid="fs-thumb-0"]');
    await sleep(240);
    const darkImgBefore = await mPage.evaluate(() => {
      const r = document.querySelector<HTMLImageElement>("#fsFrame img")!.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    await tapTouch(cdp, 196, 420);
    await sleep(380); // allow 260ms double-tap guard + transition
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", "Single tap on image canvas hides HUD");
    assert(await mPage.locator("[data-testid=fullscreen-modal]").isVisible(), "Single tap does NOT close viewer");
    const darkImgAfter = await mPage.evaluate(() => {
      const r = document.querySelector<HTMLImageElement>("#fsFrame img")!.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    assert(
      darkImgAfter.h > darkImgBefore.h + 100,
      `HUD-hidden image height (${darkImgAfter.h}) must measurably expand over HUD-visible (${darkImgBefore.h})`,
    );

    // Capture mf05-image-mobile-hud-hidden-dark.png (393x852 @2x)
    shotsSummary.mf05 = await saveShot(mPage, "mf05-image-mobile-hud-hidden-dark.png");
    console.log(`  ✓ Captured mf05-image-mobile-hud-hidden-dark.png (img=${darkImgAfter.w}×${darkImgAfter.h}px vs ${darkImgBefore.w}×${darkImgBefore.h}px, signalRed=${shotsSummary.mf05.signalRedPct}%)`);

    // Tap again restores HUD
    await tapTouch(cdp, 196, 420);
    await sleep(360);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "Second tap restores HUD");

    // Non-regression: double-tap 2x zoom & single tap while zoomed does NOT toggle HUD
    await tapTouch(cdp, 196, 420);
    await sleep(80);
    await tapTouch(cdp, 196, 420);
    await sleep(300);
    assert.equal(await mPage.getAttribute("#fs", "data-scale"), "2.00", "Double-tap zooms to 2.00");
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "Double-tap never triggers HUD hide");
    await tapTouch(cdp, 196, 420);
    await sleep(340);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "Single tap while zoomed does not hide HUD");
    await tapTouch(cdp, 196, 420);
    await sleep(80);
    await tapTouch(cdp, 196, 420);
    await sleep(300);
    assert.equal(await mPage.getAttribute("#fs", "data-scale"), "1.00", "Second double-tap resets to 1.00");

    // Non-regression: pinch zoom
    await pinchTouch(cdp, 196, 420, 60, 160);
    await sleep(160);
    const pinchScale = Number(await mPage.getAttribute("#fs", "data-scale"));
    assert(pinchScale > 1.08, `Pinch zoom works (got ${pinchScale})`);
    await mPage.click('[data-testid="fs-zoom-reset-btn"]');
    await sleep(100);

    // Non-regression: left swipe navigates 1/6 -> 2/6 even while HUD is hidden
    await tapTouch(cdp, 196, 420);
    await sleep(340);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", "HUD hidden before swipe test");
    await flickTouch(cdp, 300, 420, -190, 4);
    await sleep(260);
    assert.equal(await mPage.textContent('[data-testid="fs-counter"]'), "2 / 6", "Horizontal swipe navigates while HUD hidden");

    // Non-regression + P1-1: Compare Mode slider drag AND touch HUD restore (margin tap + compare surface pure tap + fallback exit)
    await tapTouch(cdp, 196, 420);
    await sleep(340);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "HUD restored before compare test");
    await mPage.click('[data-testid="fs-compare-btn"]');
    await mPage.waitForSelector('[data-testid="fs-compare-shell"]', { state: "visible" });
    const slider = (await mPage.locator('[data-testid="fs-compare-shell"] [role="slider"]').boundingBox())!;
    await mPage.mouse.move(slider.x + slider.width / 2, slider.y + slider.height / 2);
    await mPage.mouse.down();
    await mPage.mouse.move(slider.x + slider.width / 2 + 70, slider.y + slider.height / 2, { steps: 6 });
    await mPage.mouse.up();
    await sleep(120);
    const cmpVal = Number(await mPage.getAttribute('[data-testid="fs-compare-shell"] [role="slider"]', "aria-valuenow"));
    assert(cmpVal > 55, `Compare slider drag works (aria-valuenow=${cmpVal})`);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "Compare slider drag never hides HUD");

    // P1-1a: Hide HUD via #fsHudToggle in Compare Mode -> margin touch tap restores HUD cleanly
    await mPage.click('[data-testid="fs-hud-toggle-btn"]');
    await sleep(180);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", "P1-1: HUD hides in Compare Mode");
    await tapTouch(cdp, 18, 40);
    await sleep(180);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "P1-1: margin touch tap restores HUD in Compare Mode");

    // P1-1b: Fullscreen API unavailable fallback in Compare Mode -> slider drag still works AND pure compare-surface tap restores HUD & exits fallback
    await mPage.evaluate(() => {
      Object.defineProperty(document, "fullscreenEnabled", { configurable: true, get: () => false });
    });
    await mPage.click('[data-testid="fs-native-fullscreen-btn"]');
    await sleep(180);
    assert.equal(await mPage.getAttribute("#fs", "data-fullscreen"), "fallback", "P1-1: Compare Mode enters immersive fallback");
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", "P1-1: immersive fallback hides HUD in Compare Mode");

    // Dragging slider while HUD hidden works without restoring HUD
    const sliderBox = (await mPage.locator('[data-testid="fs-compare-slider"]').boundingBox())!;
    await mPage.mouse.move(sliderBox.x + sliderBox.width * 0.25, sliderBox.y + sliderBox.height * 0.5);
    await mPage.mouse.down();
    await mPage.mouse.move(sliderBox.x + sliderBox.width * 0.75, sliderBox.y + sliderBox.height * 0.5, { steps: 8 });
    await mPage.mouse.up();
    await sleep(120);
    const draggedHiddenPct = Number(await mPage.getAttribute('[data-testid="fs-compare-slider"]', "data-pct"));
    assert(draggedHiddenPct >= 65, `P1-1: slider drag works while HUD hidden (pct=${draggedHiddenPct})`);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", "P1-1: slider drag keeps HUD hidden");

    // Pure simple tap on the compare image surface (away from handle) restores HUD and exits fallback without moving slider!
    const tapX = Math.round(sliderBox.x + sliderBox.width * 0.2);
    const tapY = Math.round(sliderBox.y + sliderBox.height * 0.35);
    await tapTouch(cdp, tapX, tapY);
    await sleep(180);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "P1-1: pure compare surface tap restores HUD");
    assert.equal(await mPage.getAttribute("#fs", "data-fullscreen"), "off", "P1-1: pure compare surface tap exits immersive fallback");
    const pctAfterPureTap = Number(await mPage.getAttribute('[data-testid="fs-compare-slider"]', "data-pct"));
    assert.equal(pctAfterPureTap, draggedHiddenPct, "P1-1: pure restore tap did not jump compare split position");

    // P1-R2-1a: Compare Mode ghost-click guard — real touch taps on coordinates of invisible
    // #fsHudToggle, #fsClose, #fsCompare, and #fsComment must restore HUD without misfiring any button!
    const cmpBtnCoords = await mPage.evaluate(() => {
      const centerOf = (sel: string) => {
        const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      };
      return {
        hudToggle: centerOf('[data-testid="fs-hud-toggle-btn"]'),
        close: centerOf('[data-testid="fs-close-btn"]'),
        compare: centerOf('[data-testid="fs-compare-btn"]'),
        comment: centerOf('[data-testid="fs-comment-btn"]'),
      };
    });
    for (const [label, pt] of Object.entries(cmpBtnCoords)) {
      await mPage.click('[data-testid="fs-hud-toggle-btn"]');
      await sleep(160);
      assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", `P1-R2-1: HUD hidden before Compare ${label} tap`);
      await tapTouch(cdp, pt.x, pt.y);
      await sleep(220);
      assert(await mPage.locator("[data-testid=fullscreen-modal]").isVisible(), `P1-R2-1: Compare tap at invisible ${label} must NOT close viewer`);
      assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", `P1-R2-1: Compare tap at invisible ${label} must restore HUD (no ghost re-hide)`);
      assert.equal(await mPage.getAttribute("#fs", "data-media-kind"), "compare", `P1-R2-1: Compare tap at invisible ${label} must NOT exit Compare Mode`);
      assert(await mPage.locator("[data-testid=comment-drawer]").isHidden(), `P1-R2-1: Compare tap at invisible ${label} must NOT open comment drawer`);
    }

    await mPage.click('[data-testid="fs-compare-btn"]'); // exit compare

    // P1-R2-1b: Video Mode ghost-click guard — real touch taps on invisible #fsClose and video control
    // buttons while HUD is hidden must restore HUD without closing viewer or toggling playback/mute;
    // then an intentional immediate 2nd touch tap on #fsClose must close on the 1st try!
    await mPage.click('[data-testid="fs-thumb-4"]'); // Video 5/6
    await sleep(240);
    assert.equal(await mPage.getAttribute("#fs", "data-rotated"), "false", "Video opens upright (0°) after filmstrip jump");
    const vidBtnCoords = await mPage.evaluate(() => {
      const centerOf = (sel: string) => {
        const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      };
      return {
        close: centerOf('[data-testid="fs-close-btn"]'),
        play: centerOf('[data-testid="fs-video-play"]'),
        mute: centerOf('[data-testid="fs-video-mute"]'),
      };
    });
    const muteBefore = await mPage.getAttribute('[data-testid="fs-video-mute"]', "aria-pressed");
    for (const [label, pt] of Object.entries(vidBtnCoords)) {
      await mPage.click('[data-testid="fs-hud-toggle-btn"]');
      await sleep(160);
      assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", `P1-R2-1: HUD hidden before Video ${label} tap`);
      await tapTouch(cdp, pt.x, pt.y);
      await sleep(220);
      assert(await mPage.locator("[data-testid=fullscreen-modal]").isVisible(), `P1-R2-1: Video tap at invisible ${label} must NOT close viewer`);
      assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", `P1-R2-1: Video tap at invisible ${label} must restore HUD`);
      assert.equal(await mPage.getAttribute('[data-testid="fs-video-mute"]', "aria-pressed"), muteBefore, `P1-R2-1: Video tap at invisible ${label} must NOT toggle mute`);
      const pausedNow = await mPage.evaluate(() => document.querySelector<HTMLVideoElement>("#fsFrame video")!.paused);
      assert(pausedNow, `P1-R2-1: Video tap at invisible ${label} must NOT trigger play`);
    }

    // Immediate intentional 2nd touch tap on now-visible #fsClose (within < 100ms of HUD restore!) closes cleanly on 1st try!
    await mPage.click('[data-testid="fs-hud-toggle-btn"]');
    await sleep(160);
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "hidden", "P1-R2-1: HUD hidden before fast 2-tap close test");
    await tapTouch(cdp, vidBtnCoords.close.x, vidBtnCoords.close.y);
    await sleep(60); // intentionally well under 400ms ghost-click timeout!
    assert(await mPage.locator("[data-testid=fullscreen-modal]").isVisible(), "P1-R2-1: 1st tap only restored HUD");
    assert.equal(await mPage.getAttribute("#fs", "data-hud"), "visible", "P1-R2-1: HUD restored before intentional 2nd tap");
    await tapTouch(cdp, vidBtnCoords.close.x, vidBtnCoords.close.y);
    await mPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });

    // Reopen image to verify downward flick close while HUD hidden still works cleanly
    await openViewerAt(mPage, 0);
    await tapTouch(cdp, 196, 420);
    await sleep(340);
    await flickTouch(cdp, 196, 200, 0, 220);
    await mPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
    assert.equal(await mPage.getAttribute("#card", "data-card-id"), "sandbox:design-103-v2", "Card untouched after downward flick close");
    assert(await mPage.locator("[data-testid=undo-toast]").isHidden(), "Viewer gestures never decide card");

    // Non-regression + P2-1: PDF viewer in Agent Chat demo (strict non-skippable assertion)
    await mPage.click('[data-testid="dock-chat-btn"]');
    await mPage.waitForSelector("#agentDialog[open]", { timeout: 3000 });
    const pdfBtn = mPage.locator('#agentDialog [data-testid="chat-att-pdf"]').first();
    await pdfBtn.waitFor({ state: "visible", timeout: 4000 });
    assert((await mPage.locator('#agentDialog [data-testid="chat-att-pdf"]').count()) >= 1, "P2-1: demo Agent Chat must render [data-testid=chat-att-pdf]");
    await pdfBtn.click();
    await mPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible", timeout: 4000 });
    assert.equal(await mPage.getAttribute("#fs", "data-media-kind"), "pdf", "P2-1: opened PDF media viewer");
    assert(await mPage.locator('[data-testid="fs-native-fullscreen-btn"]').isVisible(), "P2-1: PDF viewer exposes fullscreen toggle button");
    assert(await mPage.locator('[data-testid="fs-hud-toggle-btn"]').isVisible(), "P2-1: PDF viewer exposes HUD toggle button");
    await mPage.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("1 / 2"), { timeout: 4000 });
    await mPage.click('[data-testid="fs-pdf-next"]');
    await mPage.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("2 / 2"), { timeout: 4000 });
    await mPage.click('[data-testid="fs-pdf-prev"]');
    await mPage.waitForFunction(() => (document.getElementById("fsPdfPage")?.textContent ?? "").includes("1 / 2"), { timeout: 4000 });
    await mPage.click('[data-testid="fs-close-btn"]');
    await mPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
    await mPage.click("#agentClose");
    console.log("  ✓ Verified Mobile 90° rotated video, image HUD toggle, zoom/pinch/swipe/compare/PDF non-regression");
    await mCtx.close();

    // Item #658 regression matrix: portrait phones (412×780 and 390×844) open landscape video & image upright (0°),
    // stay upright across slide switches, manually toggle 0° ↔ 90° ↔ 0°, and reset to 0° after close & reopen.
    for (const vp of [
      { name: "412x780", width: 412, height: 780 },
      { name: "390x844", width: 390, height: 844 },
    ]) {
      const rCtx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
        locale: "ja-JP",
        serviceWorkers: "block",
      });
      const rPage = await rCtx.newPage();
      attachMonitors(rPage, `no-auto-rotate-${vp.name}`);
      await rPage.goto(`${baseUrl}/?scheme=smoke&mode=light`, { waitUntil: "networkidle" });
      await navigateToMediaCard(rPage);

      // 1. Landscape video (index 4) opens upright (0°)
      await openViewerAt(rPage, 4);
      await rPage.waitForFunction(() => {
        const v = document.querySelector<HTMLVideoElement>("#fsFrame video");
        return !!v && v.readyState >= 1;
      });
      await sleep(200);
      assert.equal(await rPage.getAttribute("#fs", "data-rotated"), "false", `${vp.name}: landscape video opens upright (0°)`);
      assert.equal(
        await rPage.evaluate(() => getComputedStyle(document.getElementById("fsFrame")!).transform),
        "none",
        `${vp.name}: landscape video frame transform is none`,
      );

      // 2. Switch to landscape image (index 3) via prev -> stays upright (0°)
      await rPage.click('[data-testid="fs-prev-btn"]');
      await sleep(200);
      assert.equal(await rPage.textContent('[data-testid="fs-counter"]'), "4 / 6", `${vp.name}: switched to landscape image 4/6`);
      assert.equal(await rPage.getAttribute("#fs", "data-rotated"), "false", `${vp.name}: landscape image stays upright (0°)`);

      // 3. Manual 縦横切替 toggles 0° -> 90° -> 0°
      await rPage.click('[data-testid="fs-rotate-btn"]');
      await sleep(280);
      assert.equal(await rPage.getAttribute("#fs", "data-rotated"), "true", `${vp.name}: manual rotate switches to 90°`);
      const closeBox = (await rPage.locator('[data-testid="fs-close-btn"]').boundingBox())!;
      assert(closeBox.width >= 44 && closeBox.height >= 44, `${vp.name}: close button >= 44x44px while rotated`);
      await rPage.click('[data-testid="fs-rotate-btn"]');
      await sleep(280);
      assert.equal(await rPage.getAttribute("#fs", "data-rotated"), "false", `${vp.name}: second tap returns to 0°`);

      // 4. Rotate to 90°, close viewer, reopen -> resets to 0° upright
      await rPage.click('[data-testid="fs-rotate-btn"]');
      await sleep(220);
      assert.equal(await rPage.getAttribute("#fs", "data-rotated"), "true", `${vp.name}: rotated before close`);
      await rPage.click('[data-testid="fs-close-btn"]');
      await rPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
      await openViewerAt(rPage, 4);
      await sleep(200);
      assert.equal(await rPage.getAttribute("#fs", "data-rotated"), "false", `${vp.name}: reopen resets to 0° upright`);
      await rPage.click('[data-testid="fs-close-btn"]');
      await rPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
      await rCtx.close();
    }
    console.log("  ✓ Verified Item #658 upright default & manual rotate lifecycle on 412×780 and 390×844");

    // Item #658 R2: Landscape phones (844×390, 780×412, 915×412) across JA/EN & Carbon Dark / Standard Light —
    // both (a) opening in landscape then manual 90° rotate and (b) portrait -> 90° rotate -> resize to landscape
    // must keep all 5 video controls (play, seek, speed, mute, fullscreen) 100% inside .mv-controls & viewport,
    // >= 44×44px for buttons, hittable via elementFromPoint, and functionally interactive (mute + speed).
    const r2Cases = [
      { name: "844x390-ja-carbon", w: 844, h: 390, locale: "ja-JP", query: "?theme=carbon", mode: "direct" as const },
      { name: "780x412-en-light", w: 780, h: 412, locale: "en-US", query: "?scheme=ink&mode=light", mode: "direct" as const },
      { name: "915x412-ja-light", w: 915, h: 412, locale: "ja-JP", query: "?scheme=smoke&mode=light", mode: "resize" as const },
      { name: "844x390-en-carbon-resize", w: 844, h: 390, locale: "en-US", query: "?theme=carbon", mode: "resize" as const },
    ];
    for (const tc of r2Cases) {
      const startW = tc.mode === "resize" ? tc.h : tc.w;
      const startH = tc.mode === "resize" ? tc.w : tc.h;
      const lCtx = await browser.newContext({
        viewport: { width: startW, height: startH },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
        locale: tc.locale,
        serviceWorkers: "block",
      });
      const lPage = await lCtx.newPage();
      attachMonitors(lPage, `r2-${tc.name}`);
      await lPage.goto(`${baseUrl}/${tc.query}`, { waitUntil: "networkidle" });
      await navigateToMediaCard(lPage);
      await openViewerAt(lPage, 4);
      await lPage.waitForFunction(() => {
        const v = document.querySelector<HTMLVideoElement>("#fsFrame video");
        return !!v && v.readyState >= 1;
      });
      await sleep(180);
      assert.equal(await lPage.getAttribute("#fs", "data-rotated"), "false", `${tc.name}: opens upright (0°)`);

      await lPage.click('[data-testid="fs-rotate-btn"]');
      await sleep(300);
      assert.equal(await lPage.getAttribute("#fs", "data-rotated"), "true", `${tc.name}: rotated to 90°`);

      if (tc.mode === "resize") {
        await lPage.setViewportSize({ width: tc.w, height: tc.h });
        await sleep(300);
      }

      const check = await lPage.evaluate(
        ({ vw, vh }) => {
          const frame = document.getElementById("fsFrame")!;
          const controls = document.querySelector<HTMLElement>(".mv-controls")!;
          const cRect = controls.getBoundingClientRect();
          const top = document.getElementById("fsHudTop")!.getBoundingClientRect();
          const bot = document.getElementById("fsHudBot")!.getBoundingClientRect();
          const video = document.querySelector<HTMLVideoElement>("#fsFrame video")!.getBoundingClientRect();
          const ids = ["fs-video-play", "fs-video-seek", "fs-video-speed", "fs-video-mute", "fs-video-fullscreen"];
          const items = ids.map((id) => {
            const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const hit = document.elementFromPoint(cx, cy);
            const hittable = !!hit && (hit === el || el.contains(hit));
            const insideControls =
              r.left >= cRect.left - 1 &&
              r.right <= cRect.right + 1 &&
              r.top >= cRect.top - 1 &&
              r.bottom <= cRect.bottom + 1;
            const insideViewport =
              r.left >= -1 &&
              r.right <= vw + 1 &&
              r.top >= top.bottom - 2 &&
              r.bottom <= bot.top + 2 &&
              r.bottom <= vh + 1;
            return {
              id,
              w: Math.round(r.width),
              h: Math.round(r.height),
              insideControls,
              insideViewport,
              hittable,
            };
          });
          const controlsNoVideoOverlap = cRect.right <= video.left + 2 || cRect.left >= video.right - 2;
          return {
            rotCompact: frame.dataset.rotCompact ?? null,
            controlsNoVideoOverlap,
            items,
          };
        },
        { vw: tc.w, vh: tc.h },
      );

      assert.equal(check.rotCompact, "true", `${tc.name}: data-rot-compact must be "true"`);
      assert(check.controlsNoVideoOverlap, `${tc.name}: .mv-controls must not overlap video (${JSON.stringify(check)})`);
      for (const item of check.items) {
        assert(item.insideControls, `${tc.name} ${item.id} clipped outside .mv-controls (${JSON.stringify(item)})`);
        assert(item.insideViewport, `${tc.name} ${item.id} clipped outside viewport/HUD (${JSON.stringify(item)})`);
        assert(item.hittable, `${tc.name} ${item.id} not hittable via elementFromPoint (${JSON.stringify(item)})`);
        if (item.id !== "fs-video-seek") {
          assert(item.w >= 44 && item.h >= 44, `${tc.name} ${item.id} touch target < 44x44px (${JSON.stringify(item)})`);
        }
      }

      // Real interactive taps: mute toggle and speed toggle
      assert.equal(await lPage.getAttribute('[data-testid="fs-video-mute"]', "aria-pressed"), "false");
      await lPage.click('[data-testid="fs-video-mute"]');
      assert.equal(await lPage.getAttribute('[data-testid="fs-video-mute"]', "aria-pressed"), "true", `${tc.name}: mute toggled`);
      assert.equal(await lPage.textContent('[data-testid="fs-video-speed"]'), "1×");
      await lPage.click('[data-testid="fs-video-speed"]');
      assert.equal(await lPage.textContent('[data-testid="fs-video-speed"]'), "1.5×", `${tc.name}: speed toggled to 1.5×`);

      // Close resets #fsRotate ARIA state (L3 P3-1)
      await lPage.click('[data-testid="fs-close-btn"]');
      await lPage.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden", timeout: 3000 });
      assert.equal(await lPage.getAttribute('[data-testid="fs-rotate-btn"]', "aria-pressed"), "false", `${tc.name}: #fsRotate aria-pressed reset on close`);
      await lCtx.close();
    }
    console.log("  ✓ Verified Item #658 R2 landscape rotated video controls (844×390, 780×412, 915×412; JA/EN; Carbon/Light; direct & resize)");

    // =========================================================================
    // 3. All 15 Themes (16 Variants Light/Dark, incl. 8-Bit & Terminal 0px corners)
    //    WCAG 2.1 AA >= 4.5:1 & 0px overflow at 360px, 393px, 1440px
    // =========================================================================
    const variants: Array<{ id: string; url: string; sharp: boolean }> = [
      { id: "standard-light", url: `${baseUrl}/?scheme=smoke&mode=light`, sharp: false },
      { id: "standard-dark", url: `${baseUrl}/?scheme=ink&mode=dark`, sharp: false },
      ...surfaces.map((s) => ({
        id: `${s.id}-${s.mode}`,
        url: `${baseUrl}/?design=${s.id}`,
        sharp: s.id === "eight" || s.id === "terminal",
      })),
    ];
    assert.equal(variants.length, 16, "Exactly 16 theme variants (15 themes)");

    const auditCtx = await browser.newContext({ viewport: { width: 393, height: 852 }, locale: "ja-JP", serviceWorkers: "block" });
    const auditPage = await auditCtx.newPage();
    attachMonitors(auditPage, "audit");

    let auditedCount = 0;
    let lowestContrast = 99;
    for (const v of variants) {
      await auditPage.setViewportSize({ width: 393, height: 852 });
      await auditPage.goto(v.url, { waitUntil: "networkidle" });
      await navigateToMediaCard(auditPage);
      await openViewerAt(auditPage, 4); // Video 5/6
      await sleep(140);
      assert.equal(await auditPage.getAttribute("#fs", "data-rotated"), "false", `${v.id}: video opens upright on 393x852`);

      for (const vp of [
        { name: "360x780", width: 360, height: 780 },
        { name: "393x852", width: 393, height: 852 },
        { name: "1440x900", width: 1440, height: 900 },
      ]) {
        await auditPage.setViewportSize({ width: vp.width, height: vp.height });
        await sleep(80);
        assert.equal(await auditPage.getAttribute("#fs", "data-rotated"), "false", `${v.id} @ ${vp.name}: stays upright after resize`);
        const res = await auditViewerInCurrentTheme(auditPage, v.id, vp.name, v.sharp);
        auditedCount++;
        if (res.minContrast < lowestContrast) lowestContrast = res.minContrast;
        assert.equal(res.pageOverflow, 0, `${v.id} @ ${vp.name}: page horizontal overflow ${res.pageOverflow}px`);
        assert.equal(res.maxRightOverflow, 0, `${v.id} @ ${vp.name}: control overflow ${res.maxRightOverflow}px (${JSON.stringify(res.details)})`);
        assert(res.minContrast >= 4.5, `${v.id} @ ${vp.name}: WCAG AA contrast < 4.5 (${res.minContrast}, ${JSON.stringify(res.details)})`);
        assert(res.hudBtnMinSize >= 44, `${v.id} @ ${vp.name}: HUD buttons < 44px (${res.hudBtnMinSize})`);
        assert(res.videoFsMinSize >= 44, `${v.id} @ ${vp.name}: video fullscreen btn < 44px (${res.videoFsMinSize})`);
        assert(res.sharpRadiiOk, `${v.id} @ ${vp.name}: 8-Bit/Terminal must use 0px border-radius (${JSON.stringify(res.details)})`);
      }
    }
    await auditCtx.close();
    console.log(`  ✓ Audited all 16 theme variants × 3 viewports (${auditedCount} checks, lowest WCAG contrast=${lowestContrast}:1 >= 4.5:1, 0px overflow, 8-Bit/Terminal 0px corners)`);

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(" | ")}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(" | ")}`);
    assert.equal(netErrors.length, 0, `Network errors: ${netErrors.join(" | ")}`);

    console.log("PASS media-fullscreen.e2e.ts", JSON.stringify(shotsSummary, null, 2));
  } finally {
    await browser?.close().catch(() => {});
    server.stop(true);
  }
}

run().catch((err) => {
  console.error("FAIL media-fullscreen.e2e.ts:", err);
  process.exit(1);
});
