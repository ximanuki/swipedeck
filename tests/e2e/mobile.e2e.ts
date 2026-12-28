// Mobile viewport E2E: 412×915, hasTouch, isMobile, system Chrome/Chromium via playwright-core.
// Captures .png + .elements.json into .swipedeck/screenshots/ (uses SWIPEDECK_ELEMENTS_ADAPTER if set, or built-in capture).
// LIVE mode is exercised against tests/fixtures/fake-orca.ts only — never the real Orca CLI.

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CLARIFY_REASON_IDS } from "../../src/shared/clarify-reasons";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { bunRunner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { encodePng } from "../../scripts/build";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import { ASSET_VERSION } from "../../src/client/build-meta";

const ROOT = resolve(import.meta.dir, "../..");
const ADAPTER = process.env.SWIPEDECK_ELEMENTS_ADAPTER;
const captureDir = process.env.SWIPEDECK_SHOTS_DIR;
const SHOTS = captureDir ? join(captureDir, "mobile") : join(ROOT, ".swipedeck", "screenshots");
const auxiliary = captureDir ? SHOTS : join(ROOT, "tmp");
const CLARIFY_SHOTS = join(auxiliary, "clarify-shots");
const ROUND19C = join(auxiliary, "round19c-shots");
const R21 = join(auxiliary, "r21-shots");
const SKINS = [
  { scheme: "ink", mode: "light", theme: "#ECEBE8" },
  { scheme: "smoke", mode: "light", theme: "#D6D6D6" },
  { scheme: "sage", mode: "dark", theme: "#1A2320" },
  { scheme: "cobalt", mode: "dark", theme: "#1A202B" },
  { scheme: "sand", mode: "dark", theme: "#221F1B" },
  { scheme: "plum", mode: "dark", theme: "#201C28" },
] as const;
const UNDO_MS = 8000;
// Stand-in for the owner lexicon under the isolated home.
const HOME_LEXICON = join(homedir(), ".agents", "owner-lexicon", "LEXICON.md");
const VIEW = { width: 412, height: 915 };
const DSF = 2.625;

function detectChrome(): string {
  const winLocal = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : undefined;
  const winChromium = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Chromium", "Application", "chrome.exe") : undefined;
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    winLocal,
    winChromium,
    Bun.which("google-chrome"),
    Bun.which("google-chrome-stable"),
    Bun.which("chromium"),
    Bun.which("chromium-browser"),
    Bun.which("chrome"),
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
}

async function builtinCaptureWithElements(page: Page, imagePath: string): Promise<CaptureResult> {
  await page.screenshot({ path: imagePath });
  const elementsPath = imagePath.replace(/\.png$/i, ".elements.json");
  const doc = await page.evaluate(() => {
    const scale = window.devicePixelRatio || 1;
    const width = Math.round(window.innerWidth * scale);
    const height = Math.round(window.innerHeight * scale);
    const activeModal =
      document.querySelector<HTMLElement>(".sheet-backdrop:not([hidden]), #fs:not([hidden])") ?? document.body;
    const els: Array<{ frame: [number, number, number, number]; role: string; id?: string; label?: string; identifier?: string }> = [];
    const selector = "button, a[href], input, textarea";
    const nodes = activeModal.querySelectorAll<HTMLElement>(selector);
    for (const el of nodes) {
      if (el.hidden || el.closest("[hidden]")) continue;
      if (el.parentElement?.closest(selector)) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0 || cs.pointerEvents === "none") continue;
      const b = el.getBoundingClientRect();
      let left = Math.max(0, b.left);
      let top = Math.max(0, b.top);
      let right = Math.min(window.innerWidth, b.right);
      let bottom = Math.min(window.innerHeight, b.bottom);
      let cur = el.parentElement;
      while (cur && cur !== document.documentElement) {
        const pcs = getComputedStyle(cur);
        if (/(hidden|auto|scroll|clip)/.test(`${pcs.overflowX} ${pcs.overflowY}`)) {
          const pr = cur.getBoundingClientRect();
          left = Math.max(left, pr.left);
          top = Math.max(top, pr.top);
          right = Math.min(right, pr.right);
          bottom = Math.min(bottom, pr.bottom);
        }
        cur = cur.parentElement;
      }
      const w = right - left;
      const h = bottom - top;
      if (w < 2 || h < 2) continue;
      const role = el.getAttribute("role") || el.tagName.toLowerCase();
      const testid = el.getAttribute("data-testid") || undefined;
      els.push({
        frame: [left * scale, top * scale, w * scale, h * scale],
        role,
        ...(el.id ? { id: el.id } : {}),
        ...(el.getAttribute("aria-label") ? { label: el.getAttribute("aria-label")! } : {}),
        ...(testid ? { identifier: testid } : {}),
      });
    }
    return { width, height, scale, elements: els };
  });
  writeFileSync(elementsPath, JSON.stringify(doc, null, 2) + "\n");
  return { imagePath, elementsPath, document: doc };
}

interface UiElement {
  frame: [number, number, number, number];
  role: string;
  id?: string;
  label?: string;
  identifier?: string;
}
interface CaptureResult {
  imagePath: string;
  elementsPath: string;
  document: { width: number; height: number; scale: number; elements: UiElement[] };
}
type CaptureFn = (page: Page, imagePath: string, options?: Record<string, unknown>) => Promise<CaptureResult>;

// ---------------------------------------------------------------------------
// Mini test harness
// ---------------------------------------------------------------------------
const results: Array<{ name: string; ok: boolean; error?: string; ms: number }> = [];
const report: Record<string, unknown> = {};

async function step(name: string, fn: () => Promise<void>): Promise<void> {
  const t0 = performance.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Math.round(performance.now() - t0) });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: (e as Error).message, ms: Math.round(performance.now() - t0) });
    console.log(`  ✗ ${name}\n      ${(e as Error).message}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => Promise<T>, pred: (v: T) => boolean, msg: string, timeout = 5000): Promise<T> {
  const t0 = Date.now();
  let last: T = await fn();
  while (!pred(last)) {
    if (Date.now() - t0 > timeout) throw new Error(`timeout: ${msg} (last=${JSON.stringify(last)})`);
    await sleep(40);
    last = await fn();
  }
  return last;
}

// ---------------------------------------------------------------------------
// Touch input via CDP (real touch -> pointer events in Chrome)
// ---------------------------------------------------------------------------
type TP = { x: number; y: number; id?: number };

async function touch(cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: TP[]): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: p.id ?? i, radiusX: 4, radiusY: 4, force: 1 })),
  });
}

async function tapAt(cdp: CDPSession, x: number, y: number): Promise<void> {
  await touch(cdp, "touchStart", [{ x, y }]);
  await sleep(40);
  await touch(cdp, "touchEnd", []);
}

/** Drags one finger from (x,y) by (dx,dy). With hold=true the finger stays down; call the returned release. */
async function drag(cdp: CDPSession, x: number, y: number, dx: number, dy: number, opts: { steps?: number; stepMs?: number; hold?: boolean } = {}) {
  const steps = opts.steps ?? 14;
  const stepMs = opts.stepMs ?? 22;
  await touch(cdp, "touchStart", [{ x, y }]);
  for (let i = 1; i <= steps; i++) {
    await sleep(stepMs);
    await touch(cdp, "touchMove", [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }]);
  }
  const release = async () => {
    await sleep(stepMs);
    await touch(cdp, "touchEnd", []);
  };
  if (!opts.hold) await release();
  return release;
}

async function pinch(cdp: CDPSession, cx: number, cy: number, from: number, to: number, steps = 12): Promise<void> {
  const pts = (d: number): TP[] => [
    { x: cx - d / 2, y: cy, id: 0 },
    { x: cx + d / 2, y: cy, id: 1 },
  ];
  await touch(cdp, "touchStart", [pts(from)[0]!]);
  await sleep(20);
  await touch(cdp, "touchStart", pts(from));
  for (let i = 1; i <= steps; i++) {
    await sleep(22);
    await touch(cdp, "touchMove", pts(from + ((to - from) * i) / steps));
  }
  await sleep(20);
  await touch(cdp, "touchEnd", [pts(to)[0]!]);
  await sleep(20);
  await touch(cdp, "touchEnd", []);
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------
type Rect = { x: number; y: number; width: number; height: number };

/** A point on the card that starts a swipe: never on or next to a link, media strip, button or hold-confirm control. */
async function swipePoint(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const card = document.getElementById("card")!;
    const r = card.getBoundingClientRect();
    const x = r.left + r.width / 2;
    // Constrained screens scroll .card-scroll natively; the swipe then starts on the card head.
    if (card.dataset.overflow === "true") {
      const h = card.querySelector(".card-head")!.getBoundingClientRect();
      return { x: h.left + h.width / 3, y: h.top + h.height / 2 };
    }
    const cy = r.top + r.height / 2;
    for (let k = 0; k < 40; k++) {
      const y = cy + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 14;
      if (y <= r.top + 8 || y >= r.bottom - 8) continue;
      // Touch adjustment snaps a touch to a nearby link or button, so the points 14px above and below must be clear too.
      const clear = [y - 14, y, y + 14].every((yy) => {
        const e = document.elementFromPoint(x, yy);
        return !!e && !!e.closest("#card") && !e.closest("a[href], .card-links, .card-media-strip, button, [data-hold-confirm]");
      });
      if (clear) return { x, y };
    }
    return { x, y: cy };
  });
}

async function rect(page: Page, sel: string): Promise<Rect> {
  const r = await page.$eval(sel, (el) => {
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });
  return r;
}
const area = (r: Rect) => r.width * r.height;
const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

async function visible(page: Page, sel: string): Promise<boolean> {
  return page.$eval(sel, (el) => !(el as HTMLElement).hidden && getComputedStyle(el).display !== "none").catch(() => false);
}
async function cardId(page: Page): Promise<string | null> {
  return page.$eval("#card", (el) => ((el as HTMLElement).hidden ? null : (el as HTMLElement).dataset.cardId ?? null));
}
async function waitIdle(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.querySelector(".stamp") && !document.querySelector(".shred") && !document.querySelector(".particle"), undefined, { timeout: 4000 });
  await sleep(120);
}
async function flushPending(page: Page): Promise<void> {
  if (await visible(page, "#undoToast")) {
    await page.click("#sendNowBtn");
    await waitFor(() => visible(page, "#undoToast"), (v) => !v, "toast to clear after 今すぐ送信");
  }
}
/**
 * Every visible bot picture has loaded (complete && naturalWidth > 0), no <img> on the page is
 * broken, the card header carries a 28-32 px picture and the rail stays compact.
 */
async function avatarsOk(page: Page, where: string): Promise<{ shown: number; kinds: Record<string, string> }> {
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>("img")].every((i) => !i.getClientRects().length || i.complete), undefined, { timeout: 5000 });
  const r = await page.evaluate(() => {
    const vis = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const all = [...document.querySelectorAll<HTMLImageElement>("img")].filter(vis);
    const av = all.filter((i) => i.classList.contains("bot-av"));
    const card = [...document.querySelectorAll<HTMLElement>("#card:not([hidden]) :is([data-testid=card-bot-avatar],.agent-symbol)")].find(vis);
    const rail = document.getElementById("ledbar")!;
    const chips = [...rail.querySelectorAll<HTMLElement>(".led")].map((c) => c.getBoundingClientRect().height);
    const kinds: Record<string, string> = {};
    for (const i of av) kinds[i.dataset.bot ?? "?"] = i.dataset.kind ?? "";
    return {
      shown: av.length,
      broken: all.filter((i) => !(i.complete && i.naturalWidth > 0)).map((i) => i.dataset.bot ?? i.src.slice(-40)),
      railAv: rail.querySelectorAll("img.bot-av").length,
      railH: rail.getBoundingClientRect().height,
      chipMin: Math.min(...chips),
      card: card && vis(card) ? card.getBoundingClientRect().width : null,
      cardShown: !!document.querySelector("#card:not([hidden])") && vis(document.getElementById("card")!),
      kinds,
    };
  });
  assert(r.broken.length === 0, `${where}: broken images ${JSON.stringify(r.broken)}`);
  assert(r.railAv >= 5 && r.railH <= 46 && r.chipMin >= 30, `${where}: bot rail with faces ${JSON.stringify(r)}`);
  if (r.cardShown) assert(r.card !== null && Math.round(r.card) >= 28 && Math.round(r.card) <= 34, `${where}: card header face ${JSON.stringify(r)}`);
  return { shown: r.shown, kinds: r.kinds };
}

/**
 * Compact Orca bot rail: ALL + bots sit cleanly in view, face sizes match 20-24 px, and soft edge fade
 * activates when scrollable.
 */
async function railFadeOk(page: Page, where: string): Promise<Record<string, unknown>> {
  const read = () =>
    page.evaluate(() => {
      const rail = document.getElementById("ledbar")!;
      const rr = rail.getBoundingClientRect();
      const chips = [...rail.querySelectorAll<HTMLElement>(".led")].map((c) => c.getBoundingClientRect());
      return {
        over: rail.scrollWidth - rail.clientWidth,
        left: rail.scrollLeft,
        fadeL: rail.classList.contains("fade-l"),
        fadeR: rail.classList.contains("fade-r"),
        mask: getComputedStyle(rail).webkitMaskImage || getComputedStyle(rail).maskImage,
        full: chips.filter((c) => c.left >= rr.left - 0.5 && c.right <= rr.right + 0.5).length,
        peek: chips.filter((c) => c.left < rr.right - 4 && c.right > rr.right + 0.5).length,
        ink: document.documentElement.dataset.scheme === "ink",
        faces: [...rail.querySelectorAll<HTMLElement>(".led:not(.led-all) .bot-av")].map((i) => Math.round(i.getBoundingClientRect().width)),
        cluster: (() => {
          const st = [...rail.querySelectorAll<HTMLElement>(".bot-av-stack")].map((i) => i.getBoundingClientRect());
          return st.length > 1 && st[0]!.width > 0 ? (st[0]!.right - st[1]!.left) / st[0]!.width : 0;
        })(),
      };
    });
  await page.evaluate(() => document.getElementById("ledbar")!.scrollTo({ left: 0, behavior: "instant" as ScrollBehavior }));
  await sleep(80);
  const start = await read();
  assert(start.faces.every((w) => (start.ink && w === 0) || (w >= 19 && w <= 24)), `${where}: rail faces 19-24 px ${JSON.stringify(start)}`);
  assert(start.ink ? start.cluster === 0 : start.cluster >= 0.2 && start.cluster <= 0.4, `${where}: ALL faces overlap cleanly ${JSON.stringify(start)}`);
  assert(start.full >= 3, `${where}: ALL + bots in view ${JSON.stringify(start)}`);
  if (start.over > 2) {
    assert(start.fadeR && !start.fadeL && /gradient/.test(start.mask), `${where}: overflowing rail gets the right fade ${JSON.stringify(start)}`);
    await page.evaluate(() => {
      const r = document.getElementById("ledbar")!;
      r.scrollTo({ left: r.scrollWidth, behavior: "instant" as ScrollBehavior });
    });
    await sleep(80);
    const end = await read();
    assert(!end.fadeR && end.fadeL, `${where}: at the end the right fade goes and the left one shows ${JSON.stringify(end)}`);
    await page.evaluate(() => document.getElementById("ledbar")!.scrollTo({ left: 0, behavior: "instant" as ScrollBehavior }));
    await sleep(80);
    return { start, end };
  }
  assert(!start.fadeR && !start.fadeL, `${where}: a rail that fits has no fade ${JSON.stringify(start)}`);
  return { start };
}

async function health(page: Page): Promise<{ sandboxDispatches: number; media: number; selfTest: { ok: boolean } }> {
  return page.evaluate(async () => (await fetch("/api/health")).json());
}

// ---------------------------------------------------------------------------
// Layout analysis on elements.json (optional external adapter or built-in capture)
// ---------------------------------------------------------------------------
function analyze(doc: CaptureResult["document"]) {
  const els = doc.elements;
  const contains = (a: UiElement, b: UiElement) => {
    const [ax, ay, aw, ah] = a.frame;
    const [bx, by, bw, bh] = b.frame;
    return bx >= ax - 0.5 && by >= ay - 0.5 && bx + bw <= ax + aw + 0.5 && by + bh <= ay + ah + 0.5;
  };
  const overlaps: string[] = [];
  for (let i = 0; i < els.length; i++) {
    for (let j = i + 1; j < els.length; j++) {
      const a = els[i]!;
      const b = els[j]!;
      if (contains(a, b) || contains(b, a)) continue;
      const [ax, ay, aw, ah] = a.frame;
      const [bx, by, bw, bh] = b.frame;
      const w = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
      const h = Math.min(ay + ah, by + bh) - Math.max(ay, by);
      // 1 CSS px of slack (scaled) for anti-aliased borders.
      const slack = doc.scale;
      if (w > slack && h > slack) overlaps.push(`${a.id ?? a.role} × ${b.id ?? b.role} (${w.toFixed(1)}×${h.toFixed(1)})`);
    }
  }
  return { elements: els.length, overlaps };
}

// ---------------------------------------------------------------------------
async function main(): Promise<number> {
  const CHROME = detectChrome();
  const captureWithElements: CaptureFn = ADAPTER
    ? ((await import(ADAPTER)) as { captureWithElements: CaptureFn }).captureWithElements
    : builtinCaptureWithElements;
  // Only clean the suite's built-in paths. An explicit directory can be shared
  // by multiple suites or contain captures the caller wants to keep.
  if (!captureDir) {
    rmSync(SHOTS, { recursive: true, force: true });
    rmSync(CLARIFY_SHOTS, { recursive: true, force: true });
  }
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(CLARIFY_SHOTS, { recursive: true });
  const homeLexiconBefore = existsSync(HOME_LEXICON) ? statSync(HOME_LEXICON).mtimeMs : null;

  // Fake Orca + a landscape PNG for LIVE media.
  const tmp = realpathSync(mkdtempSync(join(homedir(), "swipedeck-e2e-")));
  const orcaLog = join(tmp, "orca.log");
  const mediaPath = join(tmp, "cut09-compare.png");
  const oldMediaPath = join(tmp, "cut08-history.png");
  const W = 320;
  const H = 180;
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const left = x < W / 2;
      px[i] = left ? 43 : 215;
      px[i + 1] = left ? 76 : 25;
      px[i + 2] = left ? 126 : 33;
      px[i + 3] = 255;
    }
  writeFileSync(mediaPath, encodePng(W, H, px));
  writeFileSync(oldMediaPath, encodePng(W, H, px.map((v, i) => (i % 4 === 3 ? 255 : 255 - v))));
  writeFileSync(orcaLog, "");
  const lexPath = join(tmp, "owner-lexicon", "LEXICON.md");
  const runFakeOrca = bunRunner(join(ROOT, "tests/fixtures/fake-orca.ts"));
  const orcaCalls = () =>
    readFileSync(orcaLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { argv: string[]; body?: string; mode?: number });

  const serverOpts = {
    host: "127.0.0.1",
    port: 0,
    runner: (args: string[]) => runFakeOrca([tmp, ...args]),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    liveEnabled: true,
    // A temp LEXICON.md & isolated BotAvatars: tests never touch ~/.agents/owner-lexicon or ~/.orca/bots.
    lexiconPath: lexPath,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    // The inbox stays in memory with a throwaway token: e2e never touches ~/.swipedeck.
    inboxStorePath: null,
    inboxToken: "e2e-inbox-token-".padEnd(43, "x"),
  };
  // Two ephemeral servers: the optional offline preview (SWIPEDECK_DEMO=1: sample deck, nothing sent)
  // and the default strictly-LIVE server against the fake Orca CLI.
  const { app, server } = startServer({ ...serverOpts, demoMode: true });
  const { app: liveApp, server: liveServer } = startServer({ ...serverOpts, demoMode: false });
  const base = `http://127.0.0.1:${server.port}`;
  const liveBase = `http://127.0.0.1:${liveServer.port}`;
  console.log(`demo server ${base} self-test=${app.selfTest.ok}; live server ${liveBase} self-test=${liveApp.selfTest.ok}`);

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--disable-gpu"] });
    const ctxOpts = { viewport: VIEW, screen: VIEW, deviceScaleFactor: DSF, isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block" as const };
    const ctx: BrowserContext = await browser.newContext(ctxOpts);
    const page = await ctx.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (m) => {
      // Resource-status lines come from the intentional 403/404 boundary checks below.
      if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) pageErrors.push(m.text());
    });
    const cdp = await ctx.newCDPSession(page);
    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");

    const shots: Record<string, ReturnType<typeof analyze> & { png: string; json: string; pngBytes: number }> = {};
    async function shot(name: string): Promise<CaptureResult> {
      await sleep(60);
      const res = await captureWithElements(page, join(SHOTS, `${name}.png`));
      const a = analyze(res.document);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      shots[name] = { ...a, png: res.imagePath, json: res.elementsPath, pngBytes: statSync(res.imagePath).size };
      (shots[name] as Record<string, unknown>).horizontalOverflowPx = overflow;
      return res;
    }

    // Expected labels come from the deck itself, so rewording a sample ask never breaks the test.
    const deck = buildSandboxDeck();
    const byId = (key: string) => {
      const c = deck.find((d) => d.id === `sandbox:${key}`);
      assert(c, `deck has ${key}`);
      return c;
    };
    const label = (key: string, d: "right" | "left" | "up" | "down") => byId(key).choices[d]?.label ?? null;

    let compactCard: Rect = { x: 0, y: 0, width: 0, height: 0 };

    await step("R6 direct LIVE boot (no SANDBOX chrome) + text card (layers 1-2) + Bot LED bar (no fullscreen button)", async () => {
      assert((await page.getAttribute("#app", "data-mode")) === "live", "boots straight into LIVE");
      assert((await page.evaluate(() => document.body.dataset.mode)) === "live", "body says LIVE");
      for (const sel of ["[data-testid=mode-badge]", "[data-testid=runmode-sandbox]", "[data-testid=runmode-live]", "[data-testid=live-confirm]", "[data-testid=qz-sandbox-btn]", "#modeBadge", "#liveBackdrop"]) {
        assert((await page.$$(sel)).length === 0, `no ${sel}`);
      }
      assert(!(await page.textContent("body"))!.includes("SANDBOX"), "no SANDBOX copy anywhere on the page");
      assert(await visible(page, "[data-testid=refresh-queue-btn]"), "refresh icon in the header");
      const leds = await page.$$eval("[data-testid^='bot-led-']", (els) => els.map((e) => [e.getAttribute("data-testid"), (e as HTMLElement).dataset.led]));
      assert(leds.length >= 5, `LED bar shows bots (${leds.length})`);
      assert(leds.some(([, l]) => l === "needs-you") && leds.some(([, l]) => l === "in-progress"), `LED states rendered ${JSON.stringify(leds)}`);
      assert((await cardId(page)) === "sandbox:release-93-v2", "first card is ReleaseBot #93 (written per docs/ASKING.md)");
      // Card buttons are gesture-routed data-tap or dedicated in-card data-hold-confirm.
      const btns = await page.$$eval("#card button", (bs) => bs.map((b) => (b as HTMLElement).dataset.tap !== undefined || (b as HTMLElement).dataset.holdConfirm !== undefined));
      assert(btns.length > 0 && btns.every(Boolean), `card buttons are data-tap or hold-confirm only (${JSON.stringify(btns)})`);
      assert((await page.$$("text=全画面ボタン")).length === 0, "no fullscreen button");
      const arenaR = await rect(page, "#arena");
      compactCard = await rect(page, "#card");
      const ratio = area(compactCard) / area(arenaR);
      report.textCardToArena = +ratio.toFixed(3);
      assert(ratio >= 0.75, `text card uses most of the arena (got ${(ratio * 100).toFixed(1)}%)`);
      const fit = await page.$eval("#card", (c) => c.scrollHeight - c.clientHeight);
      assert(fit <= 1, `text card does not overflow (${fit}px)`);
      assert((await page.textContent("[data-testid=card-decide]"))!.includes("バージョン 0.2.0 を今すぐ公開しますか？"), "layer 1: 決めること");
      assert((await page.textContent("[data-testid=card-stopped]"))!.includes("npm のログイン待ち"), "layer 1: 止まっているもの");
      assert((await page.textContent("[data-testid=card-reassurance]"))!.includes("テストは 9 件中 8 件が合格"), "layer 1: 安心材料");
      assert((await page.$$("[data-testid=card-terms] .term")).length === 3, "layer 1: 3 terms");
      assert(await visible(page, "[data-testid=risk-banner]"), "notice strip on an irreversible card");
      assert(await page.$eval("#card", (c) => c.classList.contains("risk-hard")), "risk-hard tone");
      const l2 = await page.$$eval("[data-testid=layer2] > li", (lis) => lis.map((l) => l.textContent ?? ""));
      assert(l2.length === 4, `layer 2 lists 4 swipe options (${l2.length})`);
      const arrows = await page.$$eval("[data-testid=layer2] > li .opt-ar", (els) => els.map((e) => e.textContent?.trim() ?? ""));
      assert(arrows.join("") === "→←↑↓", `rows read → ← ↑ ↓ (${arrows.join(" ")})`);
      assert((await page.$$("[data-testid=opt-more-0]")).length === 0, "4 options: no tap-only row");
      assert(l2[0]!.includes("あなた") && l2[0]!.includes("戻せない") && l2[0]!.includes("同じバージョン番号は再利用できません"), `layer 2 row 1: あなた / 戻せない + 理由 (${l2[0]})`);
      const res = await shot("01-compact-ledbar-demo");
      assert(shots["01-compact-ledbar-demo"]!.overlaps.length === 0, `overlaps: ${shots["01-compact-ledbar-demo"]!.overlaps.join(", ")}`);
      assert(res.document.elements.some((e) => e.identifier === "open-settings-btn"), "elements.json has open-settings-btn");
    });

    await step("R3 demo ask, 4 options: recommended right, then left / up / down (4th option); pull-spotlight shows label + detail", async () => {
      for (const d of ["right", "left", "up", "down"] as const) {
        const t = await page.textContent(`[data-testid=dt-${d}]`);
        assert(t!.includes(label("release-93-v2", d)!), `dt-${d} shows ${label("release-93-v2", d)} (got ${t})`);
      }
      const c = center(await rect(page, "#card"));
      const release = await drag(cdp, c.x, c.y, 0, -95, { hold: true });
      await sleep(120);
      assert((await page.textContent("[data-testid=spotlight-label]")) === label("release-93-v2", "up"), "up label");
      const detail = await page.textContent("[data-testid=spotlight-detail]");
      assert(detail!.includes("9/9"), `up detail is the option's detail (${detail})`);
      assert((await page.textContent("#spState")) === "離すと決定", "locked state at 95px (>= 80px)");
      await shot("03-multi-pull-spotlight");
      // Drag back to the centre before lifting: nothing commits.
      await touch(cdp, "touchMove", [{ x: c.x, y: c.y }]);
      await release();
      await sleep(450);
      assert((await cardId(page)) === "sandbox:release-93-v2", "pulling back cancels");
    });

    await step("L3 原文・リンク opens by tap (no decision), shows the full original + every option; closes", async () => {
      const before = (await health(page)).sandboxDispatches;
      await page.click("[data-act=original]:visible");
      await waitFor(() => visible(page, "#origBackdrop"), Boolean, "original sheet opens");
      const text = await page.textContent("[data-testid=orig-text]");
      assert(text!.includes("（以下、原文）") && text!.length > 400, `full original text (${text!.length} chars)`);
      const body = await page.textContent("[data-testid=orig-body]");
      assert(body!.includes("ログイン不要の自動公開にする") && body!.includes("同じバージョン番号は再利用できません"), "every option in full");
      assert(await page.$eval("[data-testid=orig-body]", (b) => getComputedStyle(b).overflowY === "auto"), "sheet scrolls (the card never does)");
      await shot("09-original-sheet");
      await page.click("[data-testid=orig-close-btn]");
      await waitFor(() => visible(page, "#origBackdrop"), (v) => !v, "sheet closes");
      assert((await cardId(page)) === "sandbox:release-93-v2", "same card");
      assert(!(await visible(page, "#undoToast")) && (await health(page)).sandboxDispatches === before, "opening the original sent nothing");
      // A swipe that starts on a card button still swipes (no misfire into the button).
      const b = center(await rect(page, "[data-act=original]:visible"));
      const release = await drag(cdp, b.x, b.y, 0, -95, { hold: true });
      await sleep(100);
      assert(await visible(page, "[data-testid=pull-spotlight]"), "drag from a button shows the pull-spotlight");
      assert(!(await visible(page, "#origBackdrop")), "and does not open the sheet");
      await touch(cdp, "touchMove", [{ x: b.x, y: b.y }]);
      await release();
      await sleep(400);
      assert((await cardId(page)) === "sandbox:release-93-v2", "pulled back: no decision");
    });

    await step("M1 4th option by down swipe: commits option 4 (no あとで tray), Undo restores and never POSTs", async () => {
      const four = byId("release-93-v2").choices.down;
      assert(!!four && four.kind === "reply" && four.replyIndex === 3, "deck's 4th option sits on down");
      assert(byId("release-93-v2").questions[0]!.more.length === 0, "no tap-only rows on a 4-option card");
      const before = (await health(page)).sandboxDispatches;
      const c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 0, 170);
      await waitFor(() => cardId(page), (v) => v === "sandbox:release-93", "down decides and advances");
      assert((await page.textContent("#undoLabel"))!.includes(four!.label), `toast names the 4th option (${await page.textContent("#undoLabel")})`);
      await page.click("[data-testid=undo-btn]");
      await waitFor(() => cardId(page), (v) => v === "sandbox:release-93-v2", "undo restores");
      await sleep(200);
      assert((await health(page)).sandboxDispatches === before, "undone down swipe was never POSTed");
      await waitIdle(page);
    });

    await step("N1 メモ: write a memo from lower dock コメント unified drawer, it shows on the card and rides on the next decision", async () => {
      await page.click("[data-testid=dock-comment-btn]");
      await waitFor(() => visible(page, "#drawerBackdrop"), Boolean, "unified comment/memo drawer opens");
      await page.fill("[data-testid=comment-input]", "公開したら README の版番号も直しておいて");
      await page.click("[data-testid=note-save-btn]");
      await waitFor(() => visible(page, "#drawerBackdrop"), (v) => !v, "drawer closes after memo save");
      assert((await cardId(page)) === "sandbox:release-93-v2", "saving memo keeps the card");
      assert((await page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note")) === "true", "dock comment button shows drafted note indicator");
      assert((await page.textContent("[data-testid=card-note]"))!.includes("README の版番号"), "note chip on the card");
      assert((await page.$eval("#card", (c) => c.scrollHeight - c.clientHeight)) <= 1, "card still fits with the note");
    });

    await step("R2 continuous left exit, Undo inside the 8 s window restores and never POSTs", async () => {
      const before = (await health(page)).sandboxDispatches;
      const c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, -170, 0);
      assert((await page.locator(".shred, .shred-strip, .sheet-trail").count()) === 0, "no cloned or empty card overlays");
      await waitFor(() => cardId(page), (v) => v === "sandbox:release-93", "advances to card 2");
      assert(await visible(page, "[data-testid=undo-toast]"), "undo toast visible");
      assert((await page.textContent("#undoLabel"))!.includes("#93"), "toast names the item");
      await page.click("[data-testid=undo-btn]");
      await waitFor(() => cardId(page), (v) => v === "sandbox:release-93-v2", "undo restores card 1");
      await sleep(UNDO_MS + 300);
      assert((await health(page)).sandboxDispatches === before, "undone decision was never POSTed");
      assert(!(await visible(page, "#undoToast")), "toast hidden after undo");
      await waitIdle(page);
    });

    await step("H1 irreversible (戻せない＋理由): swipe opens 押さえて確定, a short press sends nothing, a 650ms hold sends", async () => {
      const before = (await health(page)).sandboxDispatches;
      const c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => visible(page, "#holdBackdrop"), Boolean, "hold sheet instead of an instant send");
      assert((await cardId(page)) === "sandbox:release-93-v2", "card stays");
      assert(!(await visible(page, "#undoToast")), "nothing queued by the swipe");
      const list = await page.textContent("[data-testid=hold-list]");
      assert(list!.includes("今 0.2.0 を出す") && list!.includes("戻せない: 同じバージョン番号は再利用できません"), `hold sheet names the choice and why (${list})`);
      assert((await page.textContent("[data-testid=hold-note]"))!.includes("README"), "hold sheet shows the ひとこと");
      await shot("10-hold-to-confirm");
      const hb = center(await rect(page, "[data-testid=hold-btn]"));
      await touch(cdp, "touchStart", [hb]);
      await sleep(220);
      await touch(cdp, "touchEnd", []);
      await sleep(200);
      assert(await visible(page, "#holdBackdrop"), "short press keeps the sheet");
      assert(!(await visible(page, "#undoToast")), "short press queued nothing");
      await touch(cdp, "touchStart", [hb]);
      await sleep(800);
      await touch(cdp, "touchEnd", []);
      await waitFor(() => cardId(page), (v) => v === "sandbox:release-93", "hold sends and advances");
      assert(!(await visible(page, "#holdBackdrop")), "sheet closed");
      await flushPending(page);
      await waitFor(async () => (await health(page)).sandboxDispatches, (n) => n === before + 1, "delivered once");
      const body = app.sandboxLog.at(-1)!.body ?? "";
      report.holdMessage = body;
      assert(body.includes("→ 今 0.2.0 を出す") && body.includes("右スワイプ・押さえて確定＋ひとこと"), `message says 押さえて確定 (${body})`);
      assert(body.includes("ひとこと: 公開したら README の版番号も直しておいて") && /"note":"公開したら README/.test(body), "note rides on the decision");
      await waitIdle(page);
    });

    await step("R3 3-option card: down is a rubber-band wall (thud, nothing sent); right then decides", async () => {
      assert(byId("release-93").choices.down === null, "release-93 has 3 options -> down is empty");
      assert((await page.textContent("[data-testid=dt-down]"))!.includes("—"), "down pill shows wall");
      const before = (await health(page)).sandboxDispatches;
      let c = center(await rect(page, "#card"));
      const release = await drag(cdp, c.x, c.y, 0, 240, { hold: true });
      await sleep(80);
      assert(Math.abs(Number(await page.getAttribute("#card", "data-drag-y"))) <= 28, "down clamps like a wall");
      assert(await visible(page, "[data-testid=wall-bump]"), "選択肢なし bump on down");
      assert(!(await visible(page, "[data-testid=pull-spotlight]")), "no spotlight on the down wall");
      await release();
      await sleep(500);
      assert((await cardId(page)) === "sandbox:release-93", "down wall never commits");
      assert(!(await visible(page, "#undoToast")) && (await health(page)).sandboxDispatches === before, "down wall queues and sends nothing");
      c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => cardId(page), (v) => v === "sandbox:design-103-v2", "right decides and advances to card 3");
      await flushPending(page);
      await waitIdle(page);
    });

    await step("R3 2-option card: up is a wall (rubber-band, no commit)", async () => {
      assert((await page.textContent("[data-testid=dt-up]"))!.includes("—"), "up pill shows wall");
      assert((await page.textContent("[data-testid=dt-right]"))!.includes(label("design-103-v2", "right")!), "recommended on the right");
      const c = center(await rect(page, "#card"));
      const top = (await rect(page, "#card")).y;
      const release = await drag(cdp, c.x, c.y, 0, -260, { hold: true });
      await sleep(80);
      const dy = Number(await page.getAttribute("#card", "data-drag-y"));
      const shift = top - (await rect(page, "#card")).y;
      report.wallClampPx = +shift.toFixed(1);
      assert(Math.abs(dy) <= 28 && shift <= 28.5, `rubber-band clamp <= 28px (dataset ${dy}, rect shift ${shift.toFixed(1)})`);
      assert(await visible(page, "[data-testid=wall-bump]"), "選択肢なし bump indicator");
      assert(!(await visible(page, "[data-testid=pull-spotlight]")), "no spotlight on a wall");
      await shot("08-wall-bounce-null-edge");
      await release();
      await sleep(500);
      assert((await cardId(page)) === "sandbox:design-103-v2", "wall never commits");
      assert(!(await visible(page, "#undoToast")), "wall bounce queues nothing");
    });

    await step("R1 synthetic UI specimen (portrait) opens upright edge-to-edge; horizontal flick navigates media (no decision), down flick closes", async () => {
      const m = await rect(page, "[data-testid=card-media]");
      await tapAt(cdp, center(m).x, center(m).y);
      await waitFor(() => visible(page, "#fs"), Boolean, "fullscreen opens on tap");
      await sleep(320);
      const bg = await page.$eval("#fs", (el) => getComputedStyle(el).backgroundColor);
      assert(bg === "rgb(5, 5, 7)", `fullscreen bg #050507 (got ${bg})`);
      assert((await page.getAttribute("#fs", "data-rotated")) === "false", "portrait stays upright");
      assert((await page.textContent("[data-testid=fs-counter]")) === "1 / 6", "starts at 1 / 6");
      const frame = await rect(page, "[data-testid=fs-media-frame]");
      assert(Math.round(frame.width) === VIEW.width && Math.round(frame.height) === VIEW.height, `upright frame fills screen (${frame.width}×${frame.height})`);
      await page.waitForFunction(() => {
        const i = document.querySelector("#fsFrame img") as HTMLImageElement | null;
        return !!i && i.complete && i.naturalWidth > 0;
      });
      await shot("06-fullscreen-portrait-upright");
      const before = (await health(page)).sandboxDispatches;
      // Horizontal flick left navigates 1 / 6 -> 2 / 6 without deciding the card
      await drag(cdp, 280, 440, -170, 6);
      await waitFor(() => page.textContent("[data-testid=fs-counter]"), (t) => t === "2 / 6", "flick left advances media to 2 / 6");
      assert(await visible(page, "#fs"), "viewer stays open after media flick");
      assert(!(await visible(page, "#undoToast")), "media flick never schedules a decision");
      assert((await cardId(page)) === "sandbox:design-103-v2", "underlying card unchanged");
      // Downward flick closes viewer cleanly without deciding
      await drag(cdp, 200, 320, 0, 210);
      await waitFor(() => visible(page, "#fs"), (v) => !v, "downward flick closes viewer");
      assert((await cardId(page)) === "sandbox:design-103-v2", "same card after closing viewer");
      assert(!(await visible(page, "#undoToast")), "closing viewer queued nothing");
      assert((await health(page)).sandboxDispatches === before, "viewer gestures never POSTed");
      await waitIdle(page);
    });

    await step("R4 comment from fullscreen HUD submits and advances", async () => {
      const before = (await health(page)).sandboxDispatches;
      const m = await rect(page, "[data-testid=card-media]");
      await tapAt(cdp, center(m).x, center(m).y);
      await waitFor(() => visible(page, "#fs"), Boolean, "fullscreen open");
      await page.click("[data-testid=fs-comment-btn]");
      await waitFor(() => visible(page, "#drawerBackdrop"), Boolean, "drawer opens from fullscreen");
      await page.click("[data-testid=quick-chip-0]");
      await page.fill("[data-testid=comment-input]", "そろえる。見出しと同じ字間で");
      await page.click("[data-testid=comment-send-btn]");
      await waitFor(() => cardId(page), (v) => v === "sandbox:design-103", "advances after comment");
      assert(!(await visible(page, "#fs")), "fullscreen closed after comment");
      assert(!(await visible(page, "#drawerBackdrop")), "drawer closed after comment");
      await flushPending(page);
      await waitFor(async () => (await health(page)).sandboxDispatches, (n) => n === before + 1, "comment delivered");
      await waitIdle(page);
    });

    await step("S1 sequence (2 questions): step 1/2, back, step 2/2, one message with both answers", async () => {
      const seq = byId("design-103");
      assert((await page.textContent("[data-testid=seq-step]")) === "問い 1 / 2", "step 1 / 2");
      assert((await page.textContent("[data-testid=dt-right]"))!.includes(label("design-103", "right")!), "right = recommended of question 1");
      assert((await page.textContent("[data-testid=seq-prompt]")) === seq.questions[0]!.prompt, "prompt of question 1");
      let c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => page.textContent("[data-testid=seq-step]"), (t) => t === "問い 2 / 2", "advances to step 2");
      assert((await cardId(page)) === "sandbox:design-103", "same card");
      assert(!(await visible(page, "#undoToast")), "step 1 sends nothing");
      assert((await page.textContent("[data-testid=seq-done-0]"))!.includes(seq.questions[0]!.choices.right!.label), "answer 1 shown as done");
      assert((await page.textContent("[data-testid=dt-right]"))!.includes(seq.questions[1]!.choices.right!.label), "pills switch to question 2");
      await page.click("[data-testid=card-back-btn]");
      await waitFor(() => page.textContent("[data-testid=seq-step]"), (t) => t === "問い 1 / 2", "back to step 1");
      c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, -170, 0);
      await waitFor(() => page.textContent("[data-testid=seq-step]"), (t) => t === "問い 2 / 2", "step 2 again (answer 1 changed to left)");
      await waitIdle(page);
      await shot("11-sequence-step2");
      assert((await page.$eval("#card", (el) => el.scrollHeight - el.clientHeight)) <= 1, "sequence card fits");
      c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => cardId(page), (v) => v === "sandbox:ops-14", "last step decides and advances");
      // Answer 1 is not the recommended one, answer 2 is: together they are not "推奨で決裁".
      assert((await page.textContent("#undoLabel small")) === "決裁 2 問まとめて", `toast: 決裁 2 問まとめて (${await page.textContent("#undoLabel")})`);
      await flushPending(page);
      await waitFor(() => Promise.resolve(app.sandboxLog.at(-1)?.cardId), (id) => id === "sandbox:design-103", "delivered");
      const body = app.sandboxLog.at(-1)!.body ?? "";
      report.sequenceMessage = body;
      const lines = body.trim().split("\n");
      assert(lines[0] === `${seq.questions[0]!.prompt} → ${seq.questions[0]!.choices.left!.label}`, `line 1 (${lines[0]})`);
      assert(lines[1] === `${seq.questions[1]!.prompt} → ${seq.questions[1]!.choices.right!.label}`, `line 2 (${lines[1]})`);
      const m = JSON.parse(lines.at(-1)!.replace(/^swipedeck: /, ""));
      assert(m.via === "sequence" && m.answers.length === 2 && m.answers[0].q === 0 && m.answers[1].q === 1, `machine line ${lines.at(-1)}`);
      await waitIdle(page);
    });

    await step("R4 comment drawer from compact view: chips, text, voice", async () => {
      await page.click("[data-testid=dock-comment-btn]");
      await waitFor(() => visible(page, "#drawerBackdrop"), Boolean, "drawer opens");
      assert(await page.$eval("[data-testid=comment-send-btn]", (b) => (b as HTMLButtonElement).disabled), "send disabled when empty");
      await page.click("[data-testid=quick-chip-1]");
      assert((await page.getAttribute("[data-testid=quick-chip-1]", "aria-pressed")) === "true", "chip toggles");
      await page.fill("[data-testid=comment-input]", "ReleaseBot 側で。ただし窓口は 1 つに");
      await page.click("[data-testid=voice-btn]");
      await sleep(900);
      const status = await page.textContent("[data-testid=voice-status]");
      report.voiceStatusHeadless = status;
      assert(!!status && status.length > 0, "voice status shown (SpeechRecognition started or failed gracefully)");
      if ((await page.getAttribute("[data-testid=voice-btn]", "aria-pressed")) === "true") await page.click("[data-testid=voice-btn]");
      await sleep(150);
      await page.click("#drawerTitle");
      await shot("04-comment-voice-drawer");
      assert(shots["04-comment-voice-drawer"]!.overlaps.length === 0, `overlaps: ${shots["04-comment-voice-drawer"]!.overlaps.join(", ")}`);
      await page.click("[data-testid=comment-close-btn]");
      await waitFor(() => visible(page, "#drawerBackdrop"), (v) => !v, "drawer closes");
      assert((await cardId(page)) === "sandbox:ops-14", "closing the drawer keeps the card");
    });

    await step("R3 remaining cards + confirm card (up wall), sequence and multi-select -> QUEUE ZERO", async () => {
      let c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => cardId(page), (v) => v === "sandbox:editorial-100", "advances to the confirm card");
      await flushPending(page);
      await waitIdle(page);
      c = center(await rect(page, "#card"));
      await drag(cdp, c.x, c.y, 0, -240);
      await sleep(450);
      assert((await cardId(page)) === "sandbox:editorial-100", "up wall does not commit");
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => cardId(page), (v) => v === "sandbox:editorial-100-seq", "advances to the last card");
      await flushPending(page);
      await waitIdle(page);
      for (let i = 1; i <= 4; i++) {
        assert((await page.textContent("[data-testid=seq-step]")) === `問い ${i} / 4`, `step ${i} / 4`);
        c = center(await rect(page, "#card"));
        await drag(cdp, c.x, c.y, -170, 0);
        if (i < 4) await waitFor(() => page.textContent("[data-testid=seq-step]"), (t) => t === `問い ${i + 1} / 4`, `step ${i + 1}`);
        await sleep(120);
      }
      // The multi-select demo card (#120): check one option and confirm with the pill.
      await waitFor(() => cardId(page), (v) => v === "sandbox:multi-select-120", "advances to the multi-select card");
      await flushPending(page);
      await waitIdle(page);
      await page.locator("[data-testid=opt-check-0]").evaluate((el) => (el as HTMLElement).click());
      await page.locator("[data-testid=card-confirm-btn]").evaluate((el) => (el as HTMLElement).click());
      await waitFor(() => visible(page, "[data-testid=queue-zero]"), Boolean, "QUEUE ZERO");
      await flushPending(page);
      await waitIdle(page);
      await sleep(400);
      assert((await page.textContent("#qzDone")) === "8", `8 processed (got ${await page.textContent("#qzDone")})`);
      const qz = await page.$eval("[data-testid=queue-zero]", (q) => ({ dts: [...q.querySelectorAll(".qz-stats dt")].map((d) => d.textContent), text: q.textContent ?? "" }));
      assert(JSON.stringify(qz.dts) === JSON.stringify(["処理済み", "最大コンボ"]) && !qz.text.includes("あとで"), `2-stat Queue Zero, no あとで (${JSON.stringify(qz.dts)})`);
      // Idle bots (no cards, no background work) show neither a dot nor an orbit; in-progress bots orbit.
      const idleRail = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("#ledbar .led[data-led]:not([data-testid=bot-led-all])")].map((el) => {
          const dot = el.querySelector(".dot");
          const rings = el.querySelectorAll<SVGSVGElement>("svg[data-rail-motion]");
          const ring = rings[0];
          return {
            id: el.dataset.testid ?? el.className, led: el.dataset.led, dot: dot ? getComputedStyle(dot).display : "absent",
            arcs: rings.length, motion: el.dataset.motion, rendered: ring?.dataset.railMotion,
            solid: !!ring?.querySelector(".orbit-arc-rot"), satellites: !!ring?.querySelector(".orbit-sat-rot"),
          };
        }),
      );
      const idles = idleRail.filter((r) => r.led === "idle");
      const working = idleRail.filter((r) => r.led === "in-progress");
      assert(idles.length > 0 && idles.every((r) => r.dot === "none" && r.arcs === 0), `idle: clean ${JSON.stringify(idleRail)}`);
      assert(working.length > 0 && working.every((r) => r.dot === "none" && r.arcs === 1 && r.rendered === r.motion
        && (r.solid || r.satellites) && r.solid === (r.motion === "self" || r.motion === "both")
        && r.satellites === (r.motion === "worker" || r.motion === "both")),
        `in-progress: one matching motion indicator ${JSON.stringify(idleRail)}`);
      await shot("05-queue-zero");
      assert(shots["05-queue-zero"]!.overlaps.length === 0, `overlaps: ${shots["05-queue-zero"]!.overlaps.join(", ")}`);
    });

    let liveMedia: Rect = { x: 0, y: 0, width: 0, height: 0 };

    await step("R5 LIVE against fake Orca: direct boot (no confirm sheet), opaque media id, recommended reply on the right", async () => {
      await page.goto(liveBase, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      assert((await page.getAttribute("#app", "data-mode")) === "live", "LIVE mode");
      assert((await page.$$("[data-testid=live-confirm]")).length === 0, "no LIVE confirm sheet");
      await waitFor(() => cardId(page), (v) => v === "orca:BuildBot:501", "fake Orca card loaded");
      const src = await page.$eval("[data-testid=card-media] img", (i) => (i as HTMLImageElement).getAttribute("src"));
      assert(/^\/api\/media\/[0-9a-f]{32}$/.test(src ?? ""), `opaque media id (${src})`);
      await page.waitForFunction(() => {
        const i = document.querySelector("[data-testid=card-media] img") as HTMLImageElement | null;
        return !!i && i.complete && i.naturalWidth > 0;
      });
      assert((await health(page)).media === 1, "only the current turn's safe image was registered (~/.ssh, /etc and history behind the owner reply never)");
      const mediaNames = await page.$$eval("#card [data-testid=card-media] img, #card .card-media-strip img", (els) => els.map((e) => (e as HTMLImageElement).alt || e.getAttribute("src")));
      assert(mediaNames.length === 1, `one media on the card (${JSON.stringify(mediaNames)})`);
      assert(!(await page.textContent("#card"))!.includes("cut08-history"), "historical attachment is not on the card");
      const right = await page.textContent("[data-testid=dt-right]");
      assert(right!.includes("案A（引き）"), `recommended reply on the right (${right})`);
      // Rail: BuildBot has a card left (needs-you) -> amber dot. ReleaseBot has 0 cards but background
      // work (in-progress) -> no dot, a 27×27 orbiting arc instead.
      const rail = await page.evaluate(() => {
        const chip = (name: string) => {
          const el = document.querySelector(`[data-testid=bot-led-${name}]`);
          const dot = el?.querySelector(".dot");
          const arc = el?.querySelector("svg.orbit-arc");
          const r = arc?.getBoundingClientRect();
          return {
            led: el?.getAttribute("data-led") ?? null,
            dotDisplay: dot ? getComputedStyle(dot).display : null,
            dotColor: dot ? getComputedStyle(dot).backgroundColor : null,
            arc: arc ? { w: Math.round(r!.width), h: Math.round(r!.height), hidden: arc.getAttribute("aria-hidden"), rot: !!arc.querySelector("g.orbit-arc-rot circle") } : null,
          };
        };
        return { build: chip("BuildBot"), release: chip("ReleaseBot"), dark: document.documentElement.dataset.mode };
      });
      assert(rail.build.led === "needs-you" && rail.release.led === "in-progress", `data-led kept ${JSON.stringify(rail)}`);
      const amber = rail.dark === "dark" ? "rgb(242, 140, 40)" : "rgb(224, 109, 16)";
      assert(rail.build.dotDisplay !== "none" && rail.build.dotColor === amber && rail.build.arc === null, `needs-you: amber dot, no arc ${JSON.stringify(rail.build)}`);
      assert(rail.release.dotDisplay === "none" && rail.release.arc?.w === 27 && rail.release.arc?.h === 27 && rail.release.arc.hidden === "true" && rail.release.arc.rot, `in-progress: no dot, 27×27 arc ${JSON.stringify(rail.release)}`);
      // Dark mode resolves the needs-you dot to --needs-you-orange #F28C28; the working arc stays visible.
      const railDark = await page.evaluate(() => {
        const before = document.documentElement.dataset.mode as "light" | "dark";
        window.swipedeckPrefs!.set({ mode: "dark" }, { animate: false });
        const buildDot = document.querySelector("[data-testid=bot-led-BuildBot] .dot") as HTMLElement;
        const arc = document.querySelector("[data-testid=bot-led-ReleaseBot] svg.orbit-arc") as SVGElement | null;
        const r = arc?.getBoundingClientRect();
        const out = {
          mode: document.documentElement.dataset.mode,
          token: getComputedStyle(document.documentElement).getPropertyValue("--needs-you-orange").trim(),
          dotBg: getComputedStyle(buildDot).backgroundColor,
          arcVisible: !!arc && getComputedStyle(arc).display !== "none" && getComputedStyle(arc).visibility !== "hidden" && !!r && r.width === 27 && r.height === 27,
        };
        window.swipedeckPrefs!.set({ mode: before }, { animate: false });
        return out;
      });
      report.botRailDark = railDark;
      assert(railDark.mode === "dark" && railDark.token === "#F28C28" && railDark.dotBg === "rgb(242, 140, 40)" && railDark.arcVisible, `Dark: BuildBot dot #F28C28 + ReleaseBot orbiting arc visible (${JSON.stringify(railDark)})`);
      liveMedia = await rect(page, "[data-testid=card-media]");
      await waitIdle(page);
      await shot("07-live-mode-orca-card");
    });

    await step("L1 tappable URLs: inline link + .card-links pills open a new tab (noopener) and never swipe or send", async () => {
      await ctx.route("https://example.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>example</title><p>ok</p>" }));
      const pills = await page.$$eval("[data-testid=card-links] a.card-link-pill", (as) =>
        as.map((a) => ({ href: (a as HTMLAnchorElement).href, target: a.getAttribute("target"), rel: a.getAttribute("rel"), text: a.textContent })),
      );
      assert(pills.length === 2, `2 pills (ask text URL + card.links) ${JSON.stringify(pills)}`);
      assert(pills.some((p) => p.href === "https://example.com/cut09/compare") && pills.some((p) => p.href === "https://example.com/cut09"), `pill hrefs ${JSON.stringify(pills)}`);
      assert(pills.every((p) => p.target === "_blank" && p.rel === "noopener noreferrer"), "pills open a new tab with noopener noreferrer");
      // The strip sits right below layer 1 inside .card-scroll and never widens the page.
      const strip = await page.evaluate(() => {
        const s = document.querySelector("[data-testid=card-links]")!;
        const prev = s.previousElementSibling;
        const card = document.getElementById("card")!.getBoundingClientRect();
        const r = s.getBoundingClientRect();
        const pill = getComputedStyle(s.querySelector(".card-link-pill")!);
        return { inScroll: !!s.closest(".card-scroll"), insideL1: !!s.closest("[data-testid=layer1] .context-bar"), left: r.left - card.left, right: card.right - r.right, x: document.documentElement.scrollWidth - window.innerWidth, color: pill.color, bg: pill.backgroundColor };
      });
      assert(strip.inScroll && strip.insideL1 && strip.left >= -0.5 && strip.right >= -0.5 && strip.x <= 0, `strip placement ${JSON.stringify(strip)}`);
      // Original sheet: the bot's text shows the URL as a real new-tab link.
      await page.click("[data-testid=card-original-btn]");
      await page.waitForSelector("#origBackdrop", { state: "visible" });
      const inline = await page.$eval("[data-testid=orig-text] a.inline-link", (a) => ({ href: (a as HTMLAnchorElement).href, target: a.getAttribute("target"), rel: a.getAttribute("rel"), text: a.textContent }));
      assert(inline.href === "https://example.com/cut09/compare" && inline.target === "_blank" && inline.rel === "noopener noreferrer" && inline.text === "https://example.com/cut09/compare", `inline link ${JSON.stringify(inline)}`);
      assert((await page.textContent("[data-testid=orig-text]"))!.includes("にあります。"), "Japanese text after the URL stays text");
      const origText = (await page.textContent("[data-testid=orig-text]"))!;
      assert(origText.includes("Cut 09 の 2 案を比べました。") && !origText.includes("STALE 説明"), `原文 is the active ask context, not the stale description (${origText})`);
      const pages = orcaCalls().filter((c) => c.argv[2] === "show");
      assert(pages.some((c) => c.argv.includes("--after") && c.argv[c.argv.indexOf("--after") + 1] === "fake-page-2"), "item show followed nextCursor with --after");
      await page.click("[data-testid=orig-close-btn]").catch(async () => page.keyboard.press("Escape"));
      await page.waitForSelector("#origBackdrop", { state: "hidden" });
      // One tap on a pill: a new tab opens; the card stays, nothing pending, nothing sent.
      const sendsBefore = orcaCalls().filter((c) => c.argv[0] === "orchestration").length;
      const pillEl = await page.$("[data-testid=card-links] a.card-link-pill");
      await pillEl!.scrollIntoViewIfNeeded();
      const pr = await pillEl!.boundingBox();
      const [popup] = await Promise.all([ctx.waitForEvent("page", { timeout: 5000 }), tapAt(cdp, pr!.x + pr!.width / 2, pr!.y + pr!.height / 2)]);
      await popup.waitForLoadState("domcontentloaded");
      assert(popup.url().startsWith("https://example.com/cut09"), `new tab url ${popup.url()}`);
      assert((await popup.evaluate(() => window.opener)) === null, "noopener: the new tab has no opener");
      await popup.close();
      // A drag that starts on the pill strip scrolls it; it never swipes the card.
      await drag(cdp, pr!.x + pr!.width / 2, pr!.y + pr!.height / 2, 170, 0);
      await sleep(400);
      assert((await cardId(page)) === "orca:BuildBot:501", "same card after link tap and drag");
      assert(!(await visible(page, "#undoToast")), "no pending decision");
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === sendsBefore, "link taps sent nothing");
      await ctx.unroute("https://example.com/**");
      await waitIdle(page);
    });

    await step("K1 Tab+Enter on a focused link or button runs that control, never the media viewer", async () => {
      await ctx.route("https://example.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>example</title><p>ok</p>" }));
      const sendsBefore = orcaCalls().filter((c) => c.argv[0] === "orchestration").length;
      // a[href]: focus the first pill, Tab to the next one, Enter opens that link in a new tab.
      await page.focus("[data-testid=card-links] a.card-link-pill");
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        return { tag: a?.tagName ?? "", href: a?.getAttribute("href") ?? null };
      });
      assert(focused.tag === "A" && !!focused.href, `Tab moved focus to a link ${JSON.stringify(focused)}`);
      const [popup] = await Promise.all([ctx.waitForEvent("page", { timeout: 5000 }), page.keyboard.press("Enter")]);
      await popup.close();
      await sleep(300);
      assert(!(await visible(page, "#fs")), "Enter on a focused link did not open the viewer");
      // button: Enter activates the button itself (here: refresh), not the viewer.
      await page.focus("[data-testid=refresh-queue-btn]");
      await page.evaluate(() => (document.body.dataset.ready = "0"));
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(300);
      assert(!(await visible(page, "#fs")), "Enter on a focused button did not open the viewer");
      assert((await cardId(page)) === "orca:BuildBot:501", "same card after keyboard activation");
      assert(!(await visible(page, "#undoToast")), "no pending decision");
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === sendsBefore, "keyboard activation sent nothing");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await ctx.unroute("https://example.com/**");
      await waitIdle(page);
    });

    await step("Q1 header refresh icon: one tap re-fetches GET /api/queue, spins while busy, cards stay interactive", async () => {
      const queueGets: string[] = [];
      const onReq = (r: { url: () => string; method: () => string }) => {
        if (r.method() === "GET" && new URL(r.url()).pathname === "/api/queue") queueGets.push(r.url());
      };
      page.on("request", onReq);
      const showsBefore = orcaCalls().filter((c) => c.argv[2] === "show").length;
      await page.evaluate(() => (document.body.dataset.ready = "0"));
      await page.tap("[data-testid=refresh-queue-btn]");
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      page.off("request", onReq);
      assert(queueGets.length === 1, `exactly one fresh GET /api/queue (${queueGets.length})`);
      assert(new URL(queueGets[0]!).searchParams.get("mode") === "live", "refresh asks for LIVE");
      assert(orcaCalls().filter((c) => c.argv[2] === "show").length > showsBefore, "Orca was asked again");
      const btn = await page.$eval("[data-testid=refresh-queue-btn]", (b) => ({ disabled: (b as HTMLButtonElement).disabled, busy: b.getAttribute("aria-busy"), spin: b.classList.contains("is-spinning") }));
      assert(!btn.disabled && btn.busy === null && !btn.spin, `refresh button settled ${JSON.stringify(btn)}`);
      assert((await cardId(page)) === "orca:BuildBot:501", "same card after refresh");
      await page.waitForFunction(() => {
        const i = document.querySelector("[data-testid=card-media] img") as HTMLImageElement | null;
        return !!i && i.complete && i.naturalWidth > 0;
      });
      liveMedia = await rect(page, "[data-testid=card-media]");
      await waitIdle(page);
    });

    await step("R1 16:9 one-tap true fullscreen opens upright (0°), manual 縦横切替 rotates 90° (>= 2.2× media area), reopen resets to 0°", async () => {
      const card = await rect(page, "#card");
      await tapAt(cdp, center(liveMedia).x, center(liveMedia).y);
      await waitFor(() => visible(page, "#fs"), Boolean, "fullscreen opens on tap");
      await sleep(320);
      const fsR = await rect(page, "#fs");
      assert(Math.round(fsR.width) === VIEW.width && Math.round(fsR.height) === VIEW.height, `edge-to-edge (${fsR.width}×${fsR.height})`);
      assert((await page.getAttribute("#fs", "data-rotated")) === "false", "16:9 opens upright (0°) without auto-rotation");
      assert(!(await page.$eval("#fsFrame", (el) => el.classList.contains("rot"))), "16:9 has no .rot class on initial open");
      assert((await page.$$("#fs [data-testid=fs-rotate-btn]")).length === 1, "縦横切替 pill");
      // Explicit user tap rotates 90° and fills >= 2.2x compact media area
      await page.click("[data-testid=fs-rotate-btn]");
      await sleep(300);
      assert((await page.getAttribute("#fs", "data-rotated")) === "true", "manual 縦横切替 rotates to 90°");
      const frame = await rect(page, "[data-testid=fs-media-frame]");
      const content = Math.min(frame.width, (frame.height * 9) / 16) * Math.min(frame.height, (frame.width * 16) / 9);
      report.fullscreenFrame = { w: +frame.width.toFixed(1), h: +frame.height.toFixed(1) };
      report.compactCard = { w: +card.width.toFixed(1), h: +card.height.toFixed(1) };
      report.compactMedia = { w: +liveMedia.width.toFixed(1), h: +liveMedia.height.toFixed(1) };
      report.areaRatioFrameVsCompactCard = +(area(frame) / area(card)).toFixed(2);
      report.areaRatioVisibleContentVsCompactMedia = +(content / area(liveMedia)).toFixed(2);
      assert(content / area(liveMedia) >= 2.2, `visible content vs compact media ${report.areaRatioVisibleContentVsCompactMedia}`);
      await shot("02-fullscreen-rotated-16x9");
      assert(shots["02-fullscreen-rotated-16x9"]!.overlaps.length === 0, `overlaps: ${shots["02-fullscreen-rotated-16x9"]!.overlaps.join(", ")}`);
      await page.click("[data-testid=fs-rotate-btn]");
      assert((await page.getAttribute("#fs", "data-rotated")) === "false", "toggle back to upright");
      await page.click("[data-testid=fs-rotate-btn]");
      assert((await page.getAttribute("#fs", "data-rotated")) === "true", "toggle back to rotated");
      // Item #395: single tap toggles HUD visibility instead of immediately closing; swipe-down / close button closes.
      await tapAt(cdp, 206, 457);
      await waitFor(() => page.getAttribute("#fs", "data-hud"), (v) => v === "hidden", "single tap hides HUD");
      assert(await visible(page, "#fs"), "viewer stays open when HUD hides");
      await tapAt(cdp, 206, 457);
      await waitFor(() => page.getAttribute("#fs", "data-hud"), (v) => v === "visible", "re-tap restores HUD");
      await page.click("[data-testid=fs-close-btn]");
      await waitFor(() => visible(page, "#fs"), (v) => !v, "close button closes fullscreen");
      assert((await cardId(page)) === "orca:BuildBot:501", "same card after closing");
      // Reopening after closing while rotated must reset to upright (0°)
      await tapAt(cdp, center(liveMedia).x, center(liveMedia).y);
      await waitFor(() => visible(page, "#fs"), Boolean, "fullscreen reopens on tap");
      await sleep(220);
      assert((await page.getAttribute("#fs", "data-rotated")) === "false", "reopen resets orientation to upright (0°)");
      await page.click("[data-testid=fs-close-btn]");
      await waitFor(() => visible(page, "#fs"), (v) => !v, "close button closes reopened fullscreen");
    });

    await step("R2 pinch-zoom suppresses swipe and pans; double-tap resets", async () => {
      await tapAt(cdp, center(liveMedia).x, center(liveMedia).y);
      await waitFor(() => visible(page, "#fs"), Boolean, "fullscreen open");
      await pinch(cdp, 206, 457, 90, 270);
      const scale = Number(await page.getAttribute("#fs", "data-scale"));
      report.pinchScale = scale;
      assert(scale > 1.08 && scale <= 3.5, `zoomed (scale ${scale})`);
      assert(await visible(page, "[data-testid=fs-zoom-reset-btn]"), "🔍 等倍戻す visible while zoomed");
      const zoomBefore = await page.$eval("#fsZoom", (el) => (el as HTMLElement).style.transform);
      await drag(cdp, 200, 460, 180, 0);
      await sleep(350);
      assert(await visible(page, "#fs"), "still fullscreen after 1-finger drag");
      assert((await cardId(page)) === "orca:BuildBot:501", "no decision while zoomed");
      assert(!(await visible(page, "#undoToast")), "no pending send while zoomed");
      const zoomAfter = await page.$eval("#fsZoom", (el) => (el as HTMLElement).style.transform);
      assert(zoomAfter !== zoomBefore, "1-finger drag panned the zoom layer");
      await tapAt(cdp, 206, 457);
      await sleep(90);
      await tapAt(cdp, 206, 457);
      await waitFor(async () => Number(await page.getAttribute("#fs", "data-scale")), (s) => s === 1, "double-tap resets to 1.0x");
      assert(!(await visible(page, "[data-testid=fs-zoom-reset-btn]")), "reset pill hidden at 1.0x");
      await sleep(350);
      // Item #395: single tap toggles HUD; downward swipe closes viewer without deciding card.
      await tapAt(cdp, 206, 457);
      await waitFor(() => page.getAttribute("#fs", "data-hud"), (v) => v === "hidden", "tap toggles HUD");
      await drag(cdp, 206, 300, 0, 220);
      await waitFor(() => visible(page, "#fs"), (v) => !v, "downward flick closes viewer");
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === 0, "fullscreen inspection sent nothing");
    });

    await step("R4 + R5 LIVE: Undo within the 8 s window never invokes `orca orchestration send`; 今すぐ送信 sends once", async () => {
      const sendsBefore = orcaCalls().filter((c) => c.argv[0] === "orchestration").length;
      assert(sendsBefore === 0, "no sends yet");
      // swipePoint skips the .card-links pills, media and buttons (they never start a swipe).
      let c = await swipePoint(page);
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => visible(page, "#undoToast"), Boolean, "toast");
      assert((await page.getAttribute("#undoToast", "data-mode")) === "live", "pending LIVE send");
      await page.click("[data-testid=undo-btn]");
      await waitFor(() => cardId(page), (v) => v === "orca:BuildBot:501", "card restored");
      await sleep(UNDO_MS + 400);
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === 0, "Undo: orchestration send never invoked");
      // The restored card may re-fit (density), so pick the swipe point again.
      c = await swipePoint(page);
      await drag(cdp, c.x, c.y, 170, 0);
      await waitFor(() => visible(page, "#undoToast"), Boolean, "toast again");
      await page.click("[data-testid=send-now-btn]");
      const sends = await waitFor(async () => orcaCalls().filter((c) => c.argv[0] === "orchestration"), (s) => s.length === 1, "exactly one send");
      const s = sends[0]!;
      report.liveSendArgv = s.argv.map((a) => (a.startsWith("/") ? "<tmp body file>" : a));
      assert(s.argv.join(" ").includes("--to bot:BuildBot --item 501 --type handoff"), "send argv");
      assert(s.body!.includes("案A（引き）"), "body names the chosen reply");
      assert(/^swipedeck: \{.*"item":501/m.test(s.body!), "body ends with the machine line");
      assert(s.mode === 0o600, `body file mode 600 (got ${s.mode?.toString(8)})`);
      await sleep(400);
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === 1, "still exactly one send");
      await waitIdle(page);
    });

    await step("G1 二重表示ガード: fake Orca still lists the answered ask; 再取得 and a reload do not show it again", async () => {
      await waitFor(() => visible(page, "[data-testid=queue-zero]"), Boolean, "QUEUE ZERO after the only LIVE card");
      await page.click("[data-testid=qz-refresh-btn]");
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(300);
      const lists = orcaCalls().filter((c) => c.argv[2] === "show" && c.argv[3] === "501").length;
      assert(lists >= 2, `fake Orca was asked again (${lists} item show calls)`);
      assert((await cardId(page)) === null, "the answered card is not shown again");
      assert((await page.textContent("#qzSub"))!.includes("Bot の受け取り待ち"), "QUEUE ZERO says 1 is waiting for the bot");
      await page.reload();
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      assert((await page.getAttribute("#app", "data-mode")) === "live", "a reload boots straight into LIVE");
      await sleep(300);
      assert((await cardId(page)) === null, "still hidden after a full reload");
    });


    await step("R5 API boundaries from the browser: CSRF, Origin, media ids", async () => {
      const res = await page.evaluate(async () => {
        const body = JSON.stringify({ cardId: "x", botName: "BuildBot", itemNumber: 1, direction: "right", mode: "live", confirmLive: true });
        const noToken = await fetch("/api/decide", { method: "POST", headers: { "Content-Type": "application/json" }, body });
        const badToken = await fetch("/api/decide", { method: "POST", headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": "spoofed" }, body });
        const media = await fetch("/api/media/" + encodeURIComponent("../../../etc/passwd"));
        return { noToken: noToken.status, badToken: badToken.status, media: media.status };
      });
      assert(res.noToken === 403 && res.badToken === 403, `CSRF enforced ${JSON.stringify(res)}`);
      assert(res.media === 404, "path-like media id refused");
      const evil = await fetch(`${liveBase}/api/queue`, { headers: { Host: "evil.example" } });
      assert(evil.status === 403, `rebinding Host refused (${evil.status})`);
      // Without SWIPEDECK_DEMO=1 the sample deck can never be requested by accident.
      const sb = await page.evaluate(async () => {
        const r = await fetch("/api/queue?mode=sandbox");
        return { status: r.status, code: ((await r.json()) as { code: string }).code };
      });
      assert(sb.status === 400 && sb.code === "demo_disabled", `sandbox refused on the LIVE server ${JSON.stringify(sb)}`);
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === 1, "nothing more was sent");
    });

    await step("R4 voice unsupported fallback (no SpeechRecognition)", async () => {
      const p2 = await ctx.newPage();
      await p2.addInitScript(() => {
        // @ts-expect-error test override
        delete window.webkitSpeechRecognition;
        // @ts-expect-error test override
        delete window.SpeechRecognition;
      });
      await p2.goto(base);
      await p2.waitForFunction(() => document.body.dataset.ready === "1");
      await p2.click("[data-testid=dock-comment-btn]");
      assert(await p2.$eval("[data-testid=voice-btn]", (b) => b.classList.contains("unsupported")), "unsupported style");
      await p2.click("[data-testid=voice-btn]");
      assert((await p2.textContent("[data-testid=voice-status]"))!.includes("非対応"), "fallback message");
      await p2.close();
    });

    await step("C1 分からん at 390×844: the causes, word pick, demo memory lexicon, auto-glossed next card, card 分かった, lexicon sheet", async () => {
      const vp = { width: 390, height: 844 };
      const c3 = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
      const p3 = await c3.newPage();
      p3.on("pageerror", (e) => pageErrors.push(`C1: ${e.message}`));
      await p3.goto(base);
      await p3.waitForFunction(() => document.body.dataset.ready === "1");
      const first = deck[0]!;
      assert((await cardId(p3)) === first.id, `first card is ${first.id}`);
      const second = deck[1]!;
      // The 2-tier thumb dock: utility strip (辞書) + primary dock (分からん / コメント / confirm CTA) inside the screen.
      const dock = await p3.evaluate(() =>
        ["dock-chat-btn", "open-lexicon-btn", "open-clarify-btn", "dock-comment-btn", "card-confirm-btn"].map((id) => {
          const b = document.querySelector(`[data-testid=${id}]`)!.getBoundingClientRect();
          return { id, left: b.left, right: b.right, top: b.top, bottom: b.bottom, h: b.height };
        }),
      );
      for (const d of dock) {
        const minH = d.id === "card-confirm-btn" ? 36 : 34;
        assert(d.left >= 0 && d.right <= vp.width && d.bottom <= vp.height && d.h >= minH, `${d.id} reachable ${JSON.stringify(d)}`);
      }
      // 1 tap opens the cause sheet.
      await p3.tap("[data-testid=open-clarify-btn]");
      await p3.waitForSelector("#clarifyBackdrop", { state: "visible" });
      const reasons = await p3.$$eval("[data-testid^=clarify-reason-]", (bs) => bs.map((b) => b.getAttribute("data-testid")));
      assert(JSON.stringify(reasons) === JSON.stringify(CLARIFY_REASON_IDS.map((id) => `clarify-reason-${id}`)), `every cause, in order ${reasons}`);
      assert(await p3.$eval("[data-testid=clarify-send-btn]", (b) => (b as HTMLButtonElement).disabled), "send waits for a cause");
      await p3.tap("[data-testid=clarify-reason-consequence]");
      assert(!(await p3.$eval("[data-testid=clarify-send-btn]", (b) => (b as HTMLButtonElement).disabled)), "1 tap on a cause is enough to send");
      assert(!(await visible(p3, "[data-testid=term-pick]")), "word pick only for 言葉が難しい");
      await sleep(250);
      await p3.screenshot({ path: join(CLARIFY_SHOTS, "390-01-clarify-causes.png") });
      // 言葉が難しい alone: chips from the card, multi-select, plus a typed word.
      await p3.tap("[data-testid=clarify-reason-consequence]");
      await p3.tap("[data-testid=clarify-reason-term]");
      await p3.waitForSelector("[data-testid=term-pick]", { state: "visible" });
      assert(await p3.$eval("[data-testid=clarify-send-btn]", (b) => (b as HTMLButtonElement).disabled), "term needs a word or a note");
      const chips = await p3.$$eval("[data-testid^=term-chip-]", (bs) => bs.map((b) => b.textContent));
      assert(chips.includes("npm") && chips.includes("login"), `chips from the card ${chips}`);
      assert(!chips.includes(first.botName), "the bot's name is not offered");
      await p3.tap(`[data-testid^=term-chip-][data-word="npm"]`);
      await p3.tap(`[data-testid^=term-chip-][data-word="login"]`);
      await p3.fill("[data-testid=term-input]", "Sample CLI");
      await p3.tap("[data-testid=term-add-btn]");
      const pressed = await p3.$$eval("[data-testid^=term-chip-][aria-pressed=true]", (bs) => bs.map((b) => b.textContent));
      assert(JSON.stringify(pressed.sort()) === JSON.stringify(["Sample CLI", "login", "npm"]), `picked ${pressed}`);
      await p3.fill("[data-testid=clarify-note]", "結局、私は何をすればいい？");
      const sheetFit = await p3.evaluate(() => ({ x: document.documentElement.scrollWidth - window.innerWidth, top: document.getElementById("clarifySheet")!.getBoundingClientRect().top }));
      assert(sheetFit.x <= 0 && sheetFit.top >= 0, `clarify sheet fits ${JSON.stringify(sheetFit)}`);
      await p3.$eval("#clarifyBody", (b) => (b.scrollTop = b.scrollHeight));
      await sleep(200);
      await p3.screenshot({ path: join(CLARIFY_SHOTS, "390-02-term-pick.png") });
      const sentBefore = orcaCalls().filter((c) => c.argv[0] === "orchestration").length;
      await p3.tap("[data-testid=clarify-send-btn]");
      await p3.waitForSelector("#undoToast", { state: "visible" });
      assert((await cardId(p3)) === second.id, "the deck moved on to the next card");
      await p3.tap("#sendNowBtn");
      // The next card (same ReleaseBot thread) now glosses the words the owner did not know.
      await p3.waitForSelector("[data-testid=lex-term-0]", { state: "visible", timeout: 5000 });
      const lexTerms = await p3.$$eval("[data-testid^=lex-term-]", (ds) => ds.map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent]));
      assert(lexTerms.some(([w, n]) => w === "npm" && n!.includes("言い直し待ち")), `npm glossed as 言い直し待ち ${JSON.stringify(lexTerms)}`);
      assert(lexTerms.some(([w]) => w === "login"), "login glossed");
      const lx = await p3.evaluate(async () => (await (await fetch("/api/lexicon")).json()) as { mode: string; persistent: boolean; entries: Array<{ word: string; known: boolean }> });
      assert(lx.mode === "live" && !lx.persistent && ["npm", "login", "Sample CLI"].every((w) => lx.entries.some((e) => e.word === w && !e.known)), `demo memory lexicon ${JSON.stringify(lx)}`);
      assert(!existsSync(lexPath), "the demo preview wrote no LEXICON.md");
      assert(orcaCalls().filter((c) => c.argv[0] === "orchestration").length === sentBefore, "the demo preview sent nothing to Orca");
      const fit = await p3.evaluate(() => {
        const card = document.getElementById("card")!;
        const r = card.getBoundingClientRect();
        let outside = 0;
        card.querySelectorAll("*").forEach((e) => {
          if (e.closest(".card-media-strip") && !e.classList.contains("card-media-strip")) return;
          const b = e.getBoundingClientRect();
          if (b.width && b.height && (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.bottom > r.bottom + 0.5)) outside++;
        });
        return { x: document.documentElement.scrollWidth - window.innerWidth, y: card.scrollHeight - card.clientHeight, outside };
      });
      assert(fit.x <= 0 && fit.y <= 1 && fit.outside === 0, `glossed card fits ${JSON.stringify(fit)}`);
      await waitIdle(p3);
      await sleep(300);
      await p3.screenshot({ path: join(CLARIFY_SHOTS, "390-04-card-lexicon-terms.png") });
      // 1 tap 分かった on the card moves npm to もう知っている言葉 and drops its gloss.
      const npmIdx = lexTerms.findIndex(([w]) => w === "npm");
      await p3.tap(`[data-testid=term-known-${npmIdx}]`);
      await waitFor(() => p3.$$eval("[data-testid^=lex-term-] dt", (d) => d.map((x) => x.textContent)), (w) => !w.includes("npm"), "npm no longer glossed");
      assert((await cardId(p3)) === second.id, "分かった does not decide the card");
      // Lexicon sheet: lists, edit a note, add a word, 分かった ⇄ 知らないに戻す.
      await p3.tap("[data-testid=open-lexicon-btn]");
      await p3.waitForSelector("#lexBackdrop", { state: "visible" });
      const where = (await p3.textContent("[data-testid=lex-where]"))!;
      assert(where.includes("ファイルには書きません") && !where.includes("SANDBOX"), `says the demo writes no file (${where})`);
      const unknownWords = () => p3.$$eval("[data-testid=lex-unknown] .lex-word", (w) => w.map((x) => x.textContent));
      const knownWords = () => p3.$$eval("[data-testid=lex-known] .lex-word", (w) => w.map((x) => x.textContent));
      assert((await knownWords()).includes("npm"), "npm is in もう知っている言葉");
      const li = (await unknownWords()).indexOf("login");
      await p3.tap(`[data-testid=lex-edit-u${li}]`);
      await p3.fill("[data-testid=lex-note-input]", "サインイン（本人確認して入ること）");
      // Japanese IME composition Enter (isComposing: true) must NOT prematurely submit the edit input.
      await p3.evaluate(() => {
        const inp = document.querySelector<HTMLInputElement>("[data-testid=lex-note-input]")!;
        inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
      });
      await sleep(100);
      assert((await p3.locator("[data-testid=lex-note-input]").count()) === 1, "IME composing Enter keeps inline note edit open");
      // Real Enter (isComposing: false) saves the inline note edit.
      await p3.locator("[data-testid=lex-note-input]").press("Enter");
      await waitFor(() => p3.textContent(`[data-testid=lex-unknown-${li}] .lex-note`), (t) => t === "サインイン（本人確認して入ること）", "note saved via Enter");
      await p3.fill("[data-testid=lex-word-input]", "OIDC");
      await p3.fill("[data-testid=lex-note-new]", "ログインを預ける仕組みの規格");
      // IME composition Enter on add inputs must NOT prematurely add the word.
      await p3.evaluate(() => {
        const inp = document.getElementById("lexNoteIn")!;
        inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
      });
      await sleep(100);
      assert(!(await unknownWords()).includes("OIDC"), "IME composing Enter does not prematurely add OIDC");
      // Real Enter on #lexNoteIn submits the add form and clears both fields.
      await p3.locator("[data-testid=lex-note-new]").press("Enter");
      await waitFor(unknownWords, (w) => w.includes("OIDC"), "OIDC added via Enter");
      assert((await p3.inputValue("[data-testid=lex-word-input]")) === "" && (await p3.inputValue("[data-testid=lex-note-new]")) === "", "add inputs cleared after Enter submit");
      const lexFit = await p3.evaluate(() => {
        const s = document.getElementById("lexSheet")!.getBoundingClientRect();
        return { x: document.documentElement.scrollWidth - window.innerWidth, top: s.top, right: s.right };
      });
      assert(lexFit.x <= 0 && lexFit.top >= 0 && lexFit.right <= vp.width, `lexicon sheet fits ${JSON.stringify(lexFit)}`);
      await sleep(250);
      await p3.screenshot({ path: join(CLARIFY_SHOTS, "390-03-lexicon-sheet.png") });
      const ui = (await unknownWords()).indexOf("Sample CLI");
      await p3.tap(`[data-testid=lex-known-u${ui}]`);
      await waitFor(knownWords, (w) => w.includes("Sample CLI"), "Sample CLI moved to 分かった");
      const ki = (await knownWords()).indexOf("npm");
      await p3.tap(`[data-testid=lex-unknown-k${ki}]`);
      await waitFor(unknownWords, (w) => w.includes("npm"), "npm moved back to 知らない");
      // Delete arms first, removes on the second tap.
      const oi = (await unknownWords()).indexOf("OIDC");
      await p3.tap(`[data-testid=lex-remove-u${oi}]`);
      assert((await unknownWords()).includes("OIDC"), "1st tap only arms the delete");
      await p3.tap(`[data-testid=lex-remove-u${oi}]`);
      await waitFor(unknownWords, (w) => !w.includes("OIDC"), "OIDC removed");
      await p3.tap("[data-testid=lex-close-btn]");
      await p3.waitForSelector("#lexBackdrop", { state: "hidden" });
      // npm is 知らない again, so the card glosses it again.
      await waitFor(() => p3.$$eval("[data-testid^=lex-term-] dt", (d) => d.map((x) => x.textContent)), (w) => w.includes("npm"), "npm glossed again");
      assert(!existsSync(lexPath), "still no LEXICON.md after demo edits");
      // LIVE lexicon writes (default server) go to the temp SWIPEDECK path only (confirmLive required).
      const p3live = await c3.newPage();
      await p3live.goto(liveBase);
      await p3live.waitForFunction(() => document.body.dataset.ready === "1");
      const live = await p3live.evaluate(async () => {
        const html = await (await fetch("/", { cache: "no-store" })).text();
        const token = /name="swipedeck-token" content="([^"]+)"/.exec(html)![1]!;
        const call = (body: unknown) => fetch("/api/lexicon", { method: "POST", headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token }, body: JSON.stringify(body) });
        const noConfirm = (await call({ mode: "live", op: "add", word: "e2e-word" })).status;
        const r = await call({ mode: "live", confirmLive: true, op: "add", word: "e2e-word", note: "e2e で足した言葉" });
        return { noConfirm, status: r.status, persistent: ((await r.json()) as { persistent: boolean }).persistent };
      });
      assert(live.noConfirm === 400 && live.status === 200 && live.persistent, `LIVE lexicon API ${JSON.stringify(live)}`);
      const md = readFileSync(lexPath, "utf8");
      assert(md.includes("- **e2e-word** — e2e で足した言葉 〔登録"), "LIVE wrote the temp LEXICON.md");
      assert((statSync(lexPath).mode & 0o777) === 0o600, "LEXICON.md is 0600");
      report.clarify = { chips, lexTerms, lexicon: lx.entries.map((e) => e.word), liveFile: lexPath };
      await c3.close();
    });

    await step("U8 Undo window is 8 s: still undoable at 3 s with あと N 秒 + draining bar, auto-sends at 8 s, 今すぐ送る sends at once", async () => {
      const vp = { width: 390, height: 844 };
      const c8 = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
      const p8 = await c8.newPage();
      p8.on("pageerror", (e) => pageErrors.push(`U8: ${e.message}`));
      await p8.goto(base);
      await p8.waitForFunction(() => document.body.dataset.ready === "1");
      const first = await cardId(p8);
      const before = (await health(p8)).sandboxDispatches;
      // (a) at ~3 s: still pending, the toast counts down, the bar drains; 取り消す restores and nothing is sent.
      let t0 = Date.now();
      await p8.keyboard.press("ArrowLeft"); // a reversible answer on every SANDBOX card
      await p8.waitForSelector("#undoToast", { state: "visible" });
      await sleep(3200 - (Date.now() - t0));
      const at3 = await p8.evaluate(() => ({
        secs: document.getElementById("undoSecs")!.textContent,
        bar: new DOMMatrix(getComputedStyle(document.getElementById("undoBar")!).transform).a,
        hidden: document.getElementById("undoToast")!.hidden,
      }));
      assert(!at3.hidden && /^あと [45] 秒$/.test(at3.secs ?? "") && at3.bar > 0.45 && at3.bar < 0.7, `at 3 s the toast still counts down ${JSON.stringify(at3)}`);
      assert((await health(p8)).sandboxDispatches === before, "nothing sent at 3 s");
      await p8.click("[data-testid=undo-btn]");
      await waitFor(() => cardId(p8), (v) => v === first, "取り消す restores the card");
      // (b) no touch: delivered once the 8 s window ends, not before.
      t0 = Date.now();
      await p8.keyboard.press("ArrowLeft"); // a reversible answer on every SANDBOX card
      await p8.waitForSelector("#undoToast", { state: "visible" });
      await sleep(UNDO_MS - 900);
      assert((await health(p8)).sandboxDispatches === before && (await visible(p8, "#undoToast")), "still pending just before 8 s");
      await waitFor(async () => (await health(p8)).sandboxDispatches, (n) => n === before + 1, "auto-sent after 8 s", 4000);
      const autoMs = Date.now() - t0;
      assert(autoMs >= UNDO_MS - 100 && autoMs <= UNDO_MS + 2500, `auto-send at ~8 s (${autoMs} ms)`);
      await p8.waitForSelector("#undoToast", { state: "hidden" });
      // (c) 今すぐ送る: sent at once.
      await waitIdle(p8);
      await p8.keyboard.press("ArrowLeft"); // a reversible answer on every SANDBOX card
      await p8.waitForSelector("#undoToast", { state: "visible" });
      t0 = Date.now();
      await p8.click("[data-testid=send-now-btn]");
      await waitFor(async () => (await health(p8)).sandboxDispatches, (n) => n === before + 2, "今すぐ送る delivers", 1500);
      const nowMs = Date.now() - t0;
      assert(nowMs < 1500, `今すぐ送る is immediate (${nowMs} ms)`);
      await p8.waitForSelector("#undoToast", { state: "hidden" });
      report.undo8 = { at3, autoMs, nowMs };
      await c8.close();
    });

    await step("K1 color schemes (6 presets × Light/Dark) + bot avatars + legacy swipedeck.skin migration", async () => {
      const vp = { width: 390, height: 844 };
      const c4 = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
      const p4 = await c4.newPage();
      p4.on("pageerror", (e) => pageErrors.push(`K1: ${e.message}`));
      const styleOf = () => p4.getAttribute("html", "data-scheme");
      const modeOf = () => p4.getAttribute("html", "data-mode");
      const ready = () => p4.waitForFunction(() => document.body.dataset.ready === "1");
      await p4.goto(base);
      await ready();
      await c4.clearCookies();
      await p4.evaluate(() => localStorage.clear());
      await p4.goto(base);
      await ready();
      assert((await styleOf()) === "ink" && (await modeOf()) === "dark", "default preset is ink/dark");
      assert((await p4.getAttribute("html", "data-style")) === null, "no legacy data-style attribute");
      const head = await p4.evaluate(() => ({
        topH: Math.round(document.querySelector(".top")!.getBoundingClientRect().height),
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      }));
      assert(head.topH === 44 && head.overflowX <= 0, `44px header fits ${JSON.stringify(head)}`);
      for (const s of SKINS) {
        await p4.click("[data-testid=open-settings-btn]");
        await p4.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
        await p4.click(`[data-testid=scheme-opt-${s.scheme}]`);
        await p4.click(`[data-testid=mode-opt-${s.mode}]`);
        await p4.click("[data-testid=settings-close-btn]");
        await p4.waitForSelector("[data-testid=settings-sheet]", { state: "hidden" });
        assert((await styleOf()) === s.scheme && (await modeOf()) === s.mode, `switched to ${s.scheme}/${s.mode}`);
        assert((await p4.getAttribute('meta[name="theme-color"]', "content")) === s.theme, `${s.scheme} theme-color`);
        await avatarsOk(p4, `${s.scheme} text card`);
        await railFadeOk(p4, `${s.scheme} text card`);
      }
      // Reload restores persisted swipedeck.v2.prefs
      await p4.reload();
      await ready();
      assert((await styleOf()) === "plum" && (await modeOf()) === "dark", "reload restores saved swipedeck.v2.prefs");
      // Legacy swipedeck.skin migration
      for (const [legacy, expStyle, expMode] of [
        ["darkroom", "sand", "dark"],
        ["ringisho", "smoke", "light"],
        ["instrument", "smoke", "dark"],
      ] as const) {
        await p4.evaluate((k) => {
          localStorage.clear();
          localStorage.setItem("swipedeck.skin", k);
        }, legacy);
        await p4.goto(base);
        await ready();
        assert((await styleOf()) === expStyle && (await modeOf()) === expMode, `legacy ${legacy} -> ${expStyle}/${expMode}`);
      }
      await c4.close();
    });

    for (const vp of [{ width: 390, height: 844 }, { width: 412, height: 915 }]) for (const s of SKINS.slice(0, 3)) {
      const label = `${s.scheme}/${s.mode}`;
      await step(`V${vp.width} ${label}: every demo card at ${vp.width}×${vp.height}: no horizontal overflow, nothing clipped out of the card`, async () => {
        const c2 = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
        const p2 = await c2.newPage();
        p2.on("pageerror", (e) => pageErrors.push(`${vp.width} ${label}: ${e.message}`));
        const netErrors: string[] = [];
        p2.on("console", (m) => {
          if (m.type() === "error") netErrors.push(`console: ${m.text()}`);
        });
        p2.on("requestfailed", (r) => netErrors.push(`failed: ${r.url()}`));
        p2.on("response", (r) => {
          if (r.status() >= 400) netErrors.push(`${r.status()}: ${r.url()}`);
        });
        await p2.goto(`${base}/?scheme=${s.scheme}&mode=${s.mode}`);
        assert((await p2.getAttribute("html", "data-scheme")) === s.scheme && (await p2.getAttribute("html", "data-mode")) === s.mode, `${label} applied`);
        await p2.waitForFunction(() => document.body.dataset.ready === "1");
        const seen: Record<string, unknown> = {};
        for (let i = 0; i < deck.length; i++) {
          await p2.waitForFunction(() => !document.querySelector(".stamp"), undefined, { timeout: 4000 });
          await sleep(220);
          const m = await p2.evaluate(() => {
            const card = document.getElementById("card")!;
            const r = card.getBoundingClientRect();
            const out: string[] = [];
            card.querySelectorAll("*").forEach((e) => {
              if (e.closest(".card-media-strip") && !e.classList.contains("card-media-strip")) return;
              const b = e.getBoundingClientRect();
              if (!b.width || !b.height || getComputedStyle(e).display === "none") return;
              const sc = e.parentElement?.closest<HTMLElement>(".card-scroll");
              const scrolls = sc && getComputedStyle(sc).overflowY === "auto" && sc.scrollHeight > sc.clientHeight;
              const bottom = scrolls ? sc.getBoundingClientRect().top - sc.scrollTop + sc.scrollHeight : r.bottom;
              if (b.left < r.left - 0.5 || b.right > r.right + 0.5 || b.bottom > bottom + 1) out.push((e as HTMLElement).className || e.tagName);
            });
            return {
              id: card.dataset.cardId!,
              density: Number(card.dataset.density),
              overflowX: document.documentElement.scrollWidth - window.innerWidth,
              overflowY: card.scrollHeight - card.clientHeight,
              outside: out.slice(0, 5),
            };
          });
          (m as Record<string, unknown>).avatars = (await avatarsOk(p2, `${vp.width} ${label} ${m.id}`)).shown;
          seen[m.id] = m;
          assert(m.overflowX <= 0, `${label} ${m.id}: horizontal overflow ${m.overflowX}px`);
          assert(m.overflowY <= 1, `${label} ${m.id}: card content overflows ${m.overflowY}px`);
          assert(m.outside.length === 0, `${label} ${m.id}: elements outside the card ${m.outside.join(",")}`);
          // Browse (do not answer) so a wall, undo timer, or hold cannot skip coverage.
          await p2.locator("[data-testid=card-in-next-btn]").click();
          await p2.waitForFunction((id) => document.getElementById("card")?.dataset.cardId !== id, m.id);
        }
        assert(netErrors.length === 0, `${vp.width} ${label}: console/network errors ${netErrors.slice(0, 5).join(" | ")}`);
        report[`mobile${vp.width}-${s.scheme}`] = seen;
        await c2.close();
      });
    }

    for (const vp of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await step(`B${vp.width} arena banner: memo ok, 502 comment restores the card with a non-occluded error, mocked LIVE sent:true ok (6 styles × Light/Dark)`, async () => {
        const cb = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
        const pb = await cb.newPage();
        pb.on("pageerror", (e) => pageErrors.push(`B${vp.width}: ${e.message}`));
        let commentCalls = 0;
        // Odd calls fail like an Orca send error; even calls answer like a LIVE send that went through.
        await pb.route("**/api/comment", (r) => {
          commentCalls++;
          return commentCalls % 2 === 1
            ? r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, code: "orca_failed", error: "orca send failed: mocked" }) })
            : r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, sent: true, sandbox: false, deferred: false, message: "bot:BuildBot #101 へコメントを送信しました" }) });
        });
        const banner = () =>
          pb.evaluate(() => {
            const el = document.getElementById("arenaMsg")!;
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const hit = document.elementFromPoint(cx, cy);
            const cs = getComputedStyle(el);
            // rgb()/rgba() in 0–255, or color(srgb r g b / a) in 0–1 (what a color-mix() computes to).
            const rgb = (c: string) => {
              const n = (c.match(/[\d.]+/g) ?? []).map(Number);
              return c.startsWith("color(srgb") ? [...n.slice(0, 3).map((v) => v * 255), ...n.slice(3, 4)] : n.slice(0, 4);
            };
            const lum = (c: number[]) => {
              const f = (v: number) => {
                const x = v / 255;
                return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
              };
              return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
            };
            const fg = lum(rgb(cs.color));
            const bgc = rgb(cs.backgroundColor);
            const bg = lum(bgc);
            return {
              hidden: el.hidden === true,
              tone: el.dataset.tone ?? "",
              role: el.getAttribute("role"),
              text: el.textContent ?? "",
              hitsBanner: !!hit && (hit === el || el.contains(hit)),
              hitClass: hit ? (hit as HTMLElement).className || hit.tagName : null,
              contrast: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
              bgAlpha: bgc.length === 4 ? bgc[3]! : 1,
              inside: r.left >= 0 && r.right <= window.innerWidth + 0.5 && r.top >= 0 && r.bottom <= window.innerHeight,
              overflowX: document.documentElement.scrollWidth - window.innerWidth,
            };
          });
        const seen: Record<string, unknown> = {};
        for (const style of ["smoke", "sage", "cobalt", "sand", "plum", "ink"]) for (const mode of ["light", "dark"]) {
          const tag = `${vp.width} ${style}/${mode}`;
          await pb.goto(`${base}/?scheme=${style}&mode=${mode}`);
          await pb.waitForFunction(() => document.body.dataset.ready === "1");
          assert((await pb.getAttribute("html", "data-scheme")) === style && (await pb.getAttribute("html", "data-mode")) === mode, `${tag} applied`);
          const first = await cardId(pb);
          assert(first, `${tag}: a card is shown`);

          // メモとして添える -> ok feedback
          await pb.click("[data-testid=dock-comment-btn]");
          await waitFor(() => visible(pb, "#drawerBackdrop"), Boolean, `${tag}: drawer opens`);
          await pb.fill("[data-testid=comment-input]", "バナーの確認メモ");
          await pb.click("[data-testid=note-save-btn]");
          const memo = await waitFor(banner, (b) => !b.hidden && b.tone === "ok", `${tag}: memo ok banner`);
          assert(memo.text.includes("メモを保存しました") && memo.role === "status", `${tag}: memo banner ${JSON.stringify(memo)}`);

          // 502 comment -> card restored, error banner above the card, tap to dismiss
          await pb.click("[data-testid=dock-comment-btn]");
          await waitFor(() => visible(pb, "#drawerBackdrop"), Boolean, `${tag}: drawer reopens`);
          await pb.fill("[data-testid=comment-input]", "失敗させるコメント");
          await pb.click("[data-testid=comment-send-btn]");
          await waitFor(() => visible(pb, "#undoToast"), Boolean, `${tag}: pending toast`);
          await pb.click("#sendNowBtn");
          const err = await waitFor(banner, (b) => !b.hidden && b.tone === "error", `${tag}: error banner`);
          await waitFor(() => cardId(pb), (id) => id === first, `${tag}: card restored after 502`);
          await pb.waitForFunction(() => !document.querySelector(".stamp"), undefined, { timeout: 4000 });
          const errNow = await banner();
          assert(err.role === "alert" && err.text.includes("送信に失敗しました") && err.text.includes("orca send failed: mocked") && err.text.includes("カードを戻しました"), `${tag}: error text ${JSON.stringify(err)}`);
          assert(errNow.hitsBanner, `${tag}: error banner occluded by ${errNow.hitClass}`);
          assert(errNow.contrast >= 4.5 && errNow.bgAlpha === 1, `${tag}: error banner contrast ${errNow.contrast.toFixed(2)} alpha ${errNow.bgAlpha}`);
          assert(errNow.inside && errNow.overflowX <= 0, `${tag}: banner inside viewport, overflowX ${errNow.overflowX}`);
          await pb.screenshot({ path: join(SHOTS, `B${vp.width}-${style}-${mode}-error-banner.png`) });
          const a11y = await pb.$eval("#arenaMsg", (el) => ({ tab: (el as HTMLElement).tabIndex, label: el.getAttribute("aria-label") ?? "" }));
          assert(a11y.tab === 0 && a11y.label.includes("エラー") && a11y.label.includes("閉じる"), `${tag}: error banner is focusable with an accurate label ${JSON.stringify(a11y)}`);
          if (style === "smoke" || style === "cobalt") {
            // Keyboard: Enter / Space / Escape dismiss without deciding the card underneath.
            await pb.focus("#arenaMsg");
            await pb.keyboard.press(mode === "light" ? "Enter" : "Escape");
            await waitFor(banner, (b) => b.hidden, `${tag}: error banner dismissed by keyboard`);
            assert((await cardId(pb)) === first && !(await visible(pb, "#undoToast")), `${tag}: keyboard dismiss decided nothing`);
          } else {
            await pb.click("#arenaMsg");
            await waitFor(banner, (b) => b.hidden, `${tag}: error banner dismissed by tap`);
          }
          assert((await pb.$eval("#arenaMsg", (el) => el.hasAttribute("tabindex"))) === false, `${tag}: hidden banner leaves the tab order`);

          // mocked LIVE sent:true -> ok confirmation
          await pb.click("[data-testid=dock-comment-btn]");
          await waitFor(() => visible(pb, "#drawerBackdrop"), Boolean, `${tag}: drawer opens for retry`);
          await pb.fill("[data-testid=comment-input]", "通るコメント");
          await pb.click("[data-testid=comment-send-btn]");
          await waitFor(() => visible(pb, "#undoToast"), Boolean, `${tag}: pending toast (retry)`);
          await pb.click("#sendNowBtn");
          const ok = await waitFor(banner, (b) => !b.hidden && b.tone === "ok", `${tag}: sent ok banner`);
          assert(ok.text.includes("へコメントを送信しました") && ok.contrast >= 4.5 && ok.inside && ok.overflowX <= 0, `${tag}: ok banner ${JSON.stringify(ok)}`);
          seen[`${style}/${mode}`] = { errContrast: Number(errNow.contrast.toFixed(2)), okContrast: Number(ok.contrast.toFixed(2)) };
        }
        report[`banner${vp.width}`] = seen;
        await cb.close();
      });
    }

    for (const vp of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await step(`L${vp.width} .card-links strip at ${vp.width}×${vp.height}: inside the card, horizontally scrollable, monochrome, zero page overflow`, async () => {
        const cl = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
        const pl = await cl.newPage();
        pl.on("pageerror", (e) => pageErrors.push(`L${vp.width}: ${e.message}`));
        // A fresh LIVE server card would be hidden by the twin-display guard, so the queue is mocked
        // with the fake Orca card shape plus many links to force horizontal scrolling.
        await pl.route("**/api/queue*", async (r) => {
          const real = (await (await r.fetch()).json()) as { cards: Array<Record<string, unknown>> };
          const card = {
            id: "orca:BuildBot:777", source: "live", botName: "BuildBot", itemNumber: 777, title: "リンクの多いカード", gist: "", body: "",
            doneMeans: "", mode: "fixed", question: "どれで進めますか？", media: [], status: "needs_you", kind: "confirm",
            choices: { right: { label: "進める", kind: "go" }, left: { label: "止める", kind: "reject" }, up: null, down: { label: "あとで", kind: "defer" } },
            links: Array.from({ length: 8 }, (_, i) => ({ kind: "url", title: `参考資料 ${i + 1} — かなり長いタイトルのページ`, url: `https://example.com/doc/${i + 1}` })),
            layers: { plain: true, decide: "参考は https://example.com/spec と [設計書](https://example.com/design) を見て決めてください。", terms: [], original: "" },
            questions: [], risk: { irreversible: false, suspected: false },
          };
          await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...real, cards: [card], errors: [] }) });
        });
        await pl.goto(liveBase);
        await pl.waitForFunction(() => document.body.dataset.ready === "1");
        assert((await cardId(pl)) === "orca:BuildBot:777", "mocked LIVE card shown");
        await sleep(250);
        const m = await pl.evaluate(() => {
          const card = document.getElementById("card")!.getBoundingClientRect();
          const strip = document.querySelector<HTMLElement>("[data-testid=card-links]")!;
          const r = strip.getBoundingClientRect();
          const pills = [...strip.querySelectorAll<HTMLAnchorElement>("a.card-link-pill")];
          const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
          const reddish = (c: string) => {
            const [r0, g0, b0] = rgb(c);
            return r0! - Math.max(g0!, b0!) > 40;
          };
          const inline = [...document.querySelectorAll<HTMLAnchorElement>("#card [data-testid=card-decide] a.inline-link")].map((a) => a.href);
          return {
            pills: pills.length,
            scrollable: strip.scrollWidth > strip.clientWidth,
            inside: r.left >= card.left - 0.5 && r.right <= card.right + 0.5,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
            red: pills.some((p) => reddish(getComputedStyle(p).color) || reddish(getComputedStyle(p).backgroundColor) || reddish(getComputedStyle(p).borderColor)),
            allBlank: pills.every((p) => p.target === "_blank" && p.rel === "noopener noreferrer"),
            inline,
          };
        });
        assert(m.pills === 10 && m.allBlank, `10 deduplicated pills open new tabs ${JSON.stringify(m)}`);
        assert(m.inline.join(" ") === "https://example.com/spec https://example.com/design", `inline links in 決めること ${JSON.stringify(m.inline)}`);
        assert(m.scrollable && m.inside && m.overflowX <= 0, `strip scrolls inside the card with zero page overflow ${JSON.stringify(m)}`);
        assert(!m.red, "pills are monochrome (no extra red)");
        await pl.screenshot({ path: join(SHOTS, `L${vp.width}-card-links.png`) });
        await cl.close();
      });
    }

    await step("T19c 原文 real touch at 390×844: clean tap stays open (ghost click), 12 px roll, 450 ms press, body touch-scroll, scrim / 閉じる close, 95 px drag never opens", async () => {
      const vp = { width: 390, height: 844 };
      const c19 = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
      const p19 = await c19.newPage();
      p19.on("pageerror", (e) => pageErrors.push(`T19c: ${e.message}`));
      const cdp19 = await c19.newCDPSession(p19);
      await p19.goto(base);
      await p19.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(300);
      const startId = await cardId(p19);
      const pill = center(await rect(p19, "[data-act=original]:visible"));
      const origOpen = () => visible(p19, "#origBackdrop");
      const closeVia = async (how: "btn" | "scrim") => {
        await sleep(300); // past the 250 ms open guard
        if (how === "btn") {
          const c = center(await rect(p19, "[data-testid=orig-close-btn]"));
          await tapAt(cdp19, c.x, c.y);
        } else {
          await tapAt(cdp19, 195, 36); // scrim above the sheet
        }
        await waitFor(origOpen, (v) => !v, `sheet closes via ${how}`);
        await sleep(200);
      };
      const hitSize = await p19.$eval("[data-act=original]", (b) => {
        const r = b.getBoundingClientRect();
        // Check the visible pill's actual 44px tap track, including its pseudo-element.
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const hits = [-21.5, 0, 21.5].map(dy => b.contains(document.elementFromPoint(cx, cy + dy)));
        return { hits, width: r.width, ta: getComputedStyle(b).touchAction };
      });
      assert(hitSize.width >= 44 && hitSize.hits.every(Boolean) && hitSize.ta === "manipulation",
        `原文 has a centered 44px hit area ${JSON.stringify(hitSize)}`);

      // 1. Clean tap, then 450 ms: the delayed synthetic click must not close the sheet.
      await tapAt(cdp19, pill.x, pill.y);
      await sleep(450);
      assert(await origOpen(), "clean tap opens 原文 and it STAYS open after 450 ms");
      const underPill = await p19.evaluate(([x, y]) => (document.elementFromPoint(x!, y!) as HTMLElement | null)?.id ?? "", [pill.x, pill.y]);
      report.origPillUnderSheet = underPill;
      // Ghost click straight onto the scrim (no pointerdown on it, < 250 ms after open) is ignored.
      await closeVia("btn");
      await tapAt(cdp19, pill.x, pill.y);
      await p19.evaluate(() => document.getElementById("origBackdrop")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await sleep(80);
      assert(await origOpen(), "an immediate ghost click on the scrim does not close the sheet");
      await closeVia("btn");

      // 2. 12 px thumb-roll (past the 8 px tap rule): still opens, the card stays.
      await touch(cdp19, "touchStart", [{ x: pill.x, y: pill.y }]);
      for (let i = 1; i <= 4; i++) {
        await sleep(25);
        await touch(cdp19, "touchMove", [{ x: pill.x + i * 3, y: pill.y + i }]);
      }
      await sleep(25);
      await touch(cdp19, "touchEnd", []);
      await sleep(450);
      assert(await origOpen(), "12 px thumb-roll tap opens 原文");
      assert((await cardId(p19)) === startId, "card not dismissed by the roll");
      await closeVia("scrim");

      // 3. 450 ms slow press (past the 350 ms tap rule): opens.
      await touch(cdp19, "touchStart", [{ x: pill.x, y: pill.y }]);
      await sleep(450);
      await touch(cdp19, "touchEnd", []);
      await sleep(450);
      assert(await origOpen(), "450 ms press opens 原文");
      assert((await cardId(p19)) === startId, "card unchanged after slow press");

      // 4. Real touch drag inside the body scrolls the long original.
      const layout = await p19.$eval("[data-testid=orig-body]", (b) => ({ sh: b.scrollHeight, ch: b.clientHeight, flex: getComputedStyle(b).flexGrow, ta: getComputedStyle(b).touchAction, st: b.scrollTop }));
      assert(layout.sh > layout.ch + 40 && layout.flex === "1" && layout.ta === "pan-y" && layout.st === 0, `orig body overflows and is the scroll region ${JSON.stringify(layout)}`);
      const grip = await p19.$eval("#origSheet", (s) => s.firstElementChild?.className ?? "");
      assert(grip === "dr-grip", `#origSheet starts with the grip (${grip})`);
      const bodyR = await rect(p19, "[data-testid=orig-body]");
      const bx = bodyR.x + bodyR.width / 2;
      await drag(cdp19, bx, bodyR.y + bodyR.height - 30, 0, -Math.min(260, bodyR.height - 60), { steps: 12, stepMs: 18 });
      await sleep(500);
      const scrolled = await p19.$eval("[data-testid=orig-body]", (b) => b.scrollTop);
      assert(scrolled > 0, `touch drag scrolls the original (scrollTop ${scrolled})`);
      assert(await origOpen(), "scrolling keeps the sheet open");
      await p19.$eval("[data-testid=orig-body]", (b) => (b.scrollTop = 0));
      mkdirSync(ROUND19C, { recursive: true });
      await p19.screenshot({ path: join(ROUND19C, "01-orig-sheet-390x844.png") });

      // 5. Scrim tap (after the guard) closes; reopen, 閉じる closes; a 95 px drag from the pill never opens.
      await closeVia("scrim");
      await tapAt(cdp19, pill.x, pill.y);
      await sleep(350);
      assert(await origOpen(), "reopen by tap");
      await closeVia("btn");
      const release = await drag(cdp19, pill.x, pill.y, 0, -95, { hold: true });
      await sleep(100);
      assert(await visible(p19, "[data-testid=pull-spotlight]"), "95 px drag from 原文 pulls the spotlight");
      assert(!(await origOpen()), "95 px drag does not open 原文");
      await touch(cdp19, "touchMove", [{ x: pill.x, y: pill.y }]);
      await release();
      await sleep(450);
      assert(!(await origOpen()) && (await cardId(p19)) === startId, "pulled back: no sheet, no decision");
      const head = await rect(p19, ".card-head");
      await p19.screenshot({ path: join(ROUND19C, "02-card-header-pill-390x844.png"), clip: { x: 0, y: Math.max(0, head.y - 60), width: vp.width, height: head.height + 90 } });
      await c19.close();
    });

    await step("P19 4-color customizer at 412×915: verbatim hex edits, details open without overflow, Home cards carry no chat pill", async () => {
      const c9 = await browser!.newContext({ ...ctxOpts, viewport: VIEW, screen: VIEW });
      const p9 = await c9.newPage();
      p9.on("pageerror", (e) => pageErrors.push(`P19: ${e.message}`));
      const ready = () => p9.waitForFunction(() => document.body.dataset.ready === "1");
      await p9.goto(base);
      await ready();
      await p9.evaluate(() => localStorage.clear());
      await p9.goto(base);
      await ready();
      assert((await p9.locator("[data-testid=card-chat-pill]").count()) === 0, "demo Home cards show no side-chat pill");
      await p9.click("[data-testid=open-settings-btn]");
      await p9.waitForSelector("[data-testid=settings-sheet]", { state: "visible" });
      await p9.click("[data-testid=scheme-opt-custom]");
      await p9.waitForSelector("[data-testid=custom-scheme-panel]", { state: "visible" });
      for (const [k, v] of [["canvas", "000000"], ["card", "#121216"], ["text", "F5F5F7"], ["accent", "ff8a00"]] as const) {
        await p9.fill(`[data-testid=custom-${k}-hex]`, v);
        await p9.locator(`[data-testid=custom-${k}-hex]`).blur();
      }
      await sleep(200);
      const painted = await p9.evaluate(() => ({
        bg: getComputedStyle(document.body).backgroundColor,
        cta: getComputedStyle(document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]")!).backgroundColor,
        hex: (document.querySelector("[data-testid=custom-accent-hex]") as HTMLInputElement).value,
      }));
      assert(painted.bg === "rgb(0, 0, 0)" && painted.cta === "rgb(255, 138, 0)" && painted.hex === "#FF8A00", `verbatim ${JSON.stringify(painted)}`);
      await p9.click("[data-testid=custom-adv-details] > summary");
      await sleep(150);
      const lay = await p9.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>("[data-testid=settings-sheet]")!;
        const pr = document.getElementById("customSchemePanel")!.getBoundingClientRect();
        const clipped = [...document.querySelectorAll<HTMLElement>("#customSchemePanel input, #customSchemePanel button, #customSchemePanel select")]
          .filter((e) => e.getClientRects().length > 0)
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.left < pr.left - 0.5 || r.right > pr.right + 0.5;
          }).length;
        return { doc: document.documentElement.scrollWidth - window.innerWidth, sheet: sheet.scrollWidth - sheet.clientWidth, clipped };
      });
      assert(lay.doc <= 0 && lay.sheet <= 0 && lay.clipped === 0, `412 details layout ${JSON.stringify(lay)}`);
      await p9.screenshot({ path: join(SHOTS, "p19-custom-4color-412.png") });
      await c9.close();
    });

    await step("T21 あとで tray retired at 390×844: 4-option card reads → ← ↑ ↓, down drag spotlights option 4, down commits swipe-down (+Undo), 3-option down is a wall, 2-stat Queue Zero", async () => {
      const vp = { width: 390, height: 844 };
      const c21 = await browser!.newContext({ ...ctxOpts, viewport: vp, screen: vp });
      const p21 = await c21.newPage();
      p21.on("pageerror", (e) => pageErrors.push(`T21: ${e.message}`));
      // Only ReleaseBot #93 v2 (4 options) and ReleaseBot #93 (3 options), so the run ends on Queue Zero.
      await p21.route("**/api/queue*", async (route) => {
        const res = await route.fetch();
        const q = (await res.json()) as { cards: Array<{ id: string }> };
        q.cards = q.cards.filter((c) => c.id === "sandbox:release-93-v2" || c.id === "sandbox:release-93");
        await route.fulfill({ response: res, json: q });
      });
      const cdp21 = await c21.newCDPSession(p21);
      await p21.goto(base);
      await p21.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(400);
      assert((await cardId(p21)) === "sandbox:release-93-v2", "starts on the 4-option card");
      const four = byId("release-93-v2").choices.down!;
      const arrows = await p21.$$eval("[data-testid=layer2] > li .opt-ar", (els) => els.map((e) => e.textContent?.trim() ?? ""));
      assert(arrows.join("") === "→←↑↓", `4 rows read → ← ↑ ↓ (${arrows.join(" ")})`);
      assert((await p21.textContent("[data-testid=dt-down]"))!.includes(four.label), "down pill names option 4");
      assert(await p21.$eval("#dtDown", (d) => getComputedStyle(d).display !== "none" && getComputedStyle(d).visibility !== "hidden"), "down pill is visible like up");
      assert((await p21.$eval("#card", (c) => c.scrollHeight - c.clientHeight)) <= 1, "4-option card fits at 390×844");
      mkdirSync(R21, { recursive: true });
      await p21.screenshot({ path: join(R21, "01-four-options.png") });

      // Mid-drag down: the spotlight shows option 4's label + detail; pulling back commits nothing.
      let c = center(await rect(p21, "#card"));
      let release = await drag(cdp21, c.x, c.y, 0, 110, { hold: true });
      await sleep(140);
      assert(await visible(p21, "[data-testid=pull-spotlight]"), "down drag shows the pull-spotlight");
      assert((await p21.textContent("[data-testid=spotlight-label]")) === four.label, `spotlight label is option 4 (${await p21.textContent("[data-testid=spotlight-label]")})`);
      const det = (await p21.textContent("[data-testid=spotlight-detail]")) ?? "";
      assert(!!four.detail && det.length > 0 && four.detail.includes(det.slice(0, 8)), `spotlight detail is option 4's (${det.slice(0, 40)})`);
      assert((await p21.textContent("#spArrow")) === "↓" && (await p21.textContent("#spState")) === "離すと決定", "↓ locked: release decides");
      assert(!(await p21.$eval("#gDown", (g) => getComputedStyle(g).display === "none")), "down glow active");
      await p21.screenshot({ path: join(R21, "02-down-drag-spotlight.png") });
      await touch(cdp21, "touchMove", [{ x: c.x, y: c.y }]);
      await release();
      await sleep(450);
      assert((await cardId(p21)) === "sandbox:release-93-v2", "pulled back: no decision");

      // Down commits option 4; Undo restores without POSTing; a second down swipe really sends swipe-down.
      const before = (await health(p21)).sandboxDispatches;
      await drag(cdp21, c.x, c.y, 0, 170);
      await waitFor(() => cardId(p21), (v) => v === "sandbox:release-93", "down decides option 4 and advances");
      assert((await p21.textContent("#undoLabel"))!.includes(four.label), "toast names option 4");
      await p21.click("[data-testid=undo-btn]");
      await waitFor(() => cardId(p21), (v) => v === "sandbox:release-93-v2", "undo restores");
      await sleep(200);
      assert((await health(p21)).sandboxDispatches === before, "undone down swipe never POSTed");
      await waitIdle(p21);
      c = center(await rect(p21, "#card"));
      await drag(cdp21, c.x, c.y, 0, 170);
      await waitFor(() => cardId(p21), (v) => v === "sandbox:release-93", "down decides again");
      await flushPending(p21);
      await waitFor(async () => (await health(p21)).sandboxDispatches, (n) => n === before + 1, "delivered once");
      const sent = app.sandboxLog.at(-1)!;
      report.downSwipeMessage = sent.body;
      assert(sent.cardId === "sandbox:release-93-v2" && (sent.body ?? "").includes(`→ ${four.label}`) && (sent.body ?? "").includes("下スワイプ") && (sent.body ?? "").includes('"via":"swipe-down"'), `swipe-down message (${(sent.body ?? "").slice(0, 120)})`);
      await waitIdle(p21);

      // 3 options: down is a wall (no spotlight, nothing queued).
      assert((await p21.textContent("[data-testid=dt-down]"))!.includes("—"), "down pill shows the wall on 3 options");
      c = center(await rect(p21, "#card"));
      release = await drag(cdp21, c.x, c.y, 0, 240, { hold: true });
      await sleep(80);
      assert(await visible(p21, "[data-testid=wall-bump]") && !(await visible(p21, "[data-testid=pull-spotlight]")), "down wall bump, no spotlight");
      await release();
      await sleep(500);
      assert((await cardId(p21)) === "sandbox:release-93" && !(await visible(p21, "#undoToast")), "down wall never commits");
      const kd = (await health(p21)).sandboxDispatches;
      await p21.keyboard.press("ArrowDown");
      await sleep(400);
      assert((await cardId(p21)) === "sandbox:release-93" && (await health(p21)).sandboxDispatches === kd && !(await visible(p21, "#undoToast")), "ArrowDown on a wall commits nothing");
      await drag(cdp21, c.x, c.y, 170, 0);
      await waitFor(() => visible(p21, "[data-testid=queue-zero]"), Boolean, "Queue Zero after the last card");
      await flushPending(p21);
      await waitIdle(p21);
      await sleep(300);
      const qz = await p21.$eval("[data-testid=queue-zero]", (q) => ({
        dts: [...q.querySelectorAll(".qz-stats dt")].map((d) => d.textContent),
        dds: [...q.querySelectorAll(".qz-stats dd")].map((d) => d.textContent),
        widths: [...q.querySelectorAll(".qz-stats > div")].map((d) => Math.round(d.getBoundingClientRect().width)),
        text: q.textContent ?? "",
        qzIds: [...document.querySelectorAll("[id^=qz]")].map((e) => e.id).sort(),
      }));
      report.queueZero21 = qz;
      assert(JSON.stringify(qz.dts) === JSON.stringify(["処理済み", "最大コンボ"]) && JSON.stringify(qz.dds) === JSON.stringify(["2", "2"]), `2 stats: 2 processed, max combo 2 (${JSON.stringify(qz)})`);
      assert(qz.widths.length === 2 && qz.widths[0] === qz.widths[1], `balanced 2-stat grid (${qz.widths.join(" / ")})`);
      assert(!qz.text.includes("あとで") && JSON.stringify(qz.qzIds) === JSON.stringify(["qzBots", "qzCombo", "qzDone", "qzHistory", "qzRefresh", "qzSub"]), `no あとで UI anywhere in Queue Zero (${qz.qzIds.join(", ")})`);
      await p21.screenshot({ path: join(R21, "03-queue-zero.png") });
      await c21.close();
    });

    await step("S20 SFX bank: first gesture lazily fetches all 8 /sfx/*.mp3?v=<asset hash> (audio/mpeg), each decodes in Chromium with a sharp onset and no clipping", async () => {
      const c20 = await browser!.newContext(ctxOpts);
      const p20 = await c20.newPage();
      p20.on("pageerror", (e) => pageErrors.push(`S20: ${e.message}`));
      const sfx = new Map<string, { status: number; type: string }>();
      p20.on("response", (r) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/sfx/")) sfx.set(`${u.pathname}${u.search}`, { status: r.status(), type: r.headers()["content-type"] ?? "" });
      });
      await p20.goto(base);
      await p20.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(300);
      assert(sfx.size === 0, `no SFX fetched before a gesture (${sfx.size})`);
      const cdp20 = await c20.newCDPSession(p20);
      await tapAt(cdp20, 20, VIEW.height - 20);
      await waitFor(async () => sfx.size, (n) => n === 8, "8 SFX fetched after the first gesture");
      const cues = ["tick", "slam", "reject", "thud", "undo", "clear", "hold-loop", "sheet"];
      for (const c of cues) {
        const r = sfx.get(`/sfx/${c}.mp3?v=${ASSET_VERSION}`);
        assert(r?.status === 200 && r.type === "audio/mpeg", `/sfx/${c}.mp3 → ${JSON.stringify(r)}`);
      }
      const decoded = await p20.evaluate(async ({ names, v }) => {
        const out: Record<string, { dur: number; peak: number; onsetMs: number }> = {};
        for (const n of names) {
          const ab = await (await fetch(`/sfx/${n}.mp3?v=${v}`)).arrayBuffer();
          const buf = await new OfflineAudioContext(1, 44100, 44100).decodeAudioData(ab);
          const d = buf.getChannelData(0);
          let peak = 0;
          for (const x of d) peak = Math.max(peak, Math.abs(x));
          const th = peak * Math.pow(10, -24 / 20);
          const onset = d.findIndex((x) => Math.abs(x) > th);
          out[n] = { dur: buf.duration, peak, onsetMs: (onset / buf.sampleRate) * 1000 };
        }
        return out;
      }, { names: cues, v: ASSET_VERSION });
      report.sfxDecoded = decoded;
      for (const c of cues) {
        const d = decoded[c]!;
        assert(d.dur > 0.03 && d.dur < 1.2 && d.peak > 0.05 && d.peak < 0.95, `${c} decodes: ${JSON.stringify(d)}`);
        if (c !== "hold-loop") assert(d.onsetMs < 5, `${c} onset ${d.onsetMs.toFixed(1)} ms`);
      }
      await c20.close();
    });

    await step("S21 Cross-card header anchor (#658 R3): Card 0 → Card 7 → Card 0 keeps Δx=0, Δy=0, constant height at 390×844 (?theme=carbon) and 412×915 (?scheme=ink&mode=light)", async () => {
      const anchors = ["header.top", "#showDesign", "#openSettings", "#refreshQueue", "#openQueue", "#ledbar"] as const;
      const cases = [
        { name: "390x844 Carbon", query: "?theme=carbon", width: 390, height: 844 },
        { name: "412x915 Ink Light", query: "?scheme=ink&mode=light", width: 412, height: 915 },
      ] as const;

      for (const tc of cases) {
        const c21h = await browser!.newContext({
          ...ctxOpts,
          viewport: { width: tc.width, height: tc.height },
          deviceScaleFactor: 2,
        });
        const p21h = await c21h.newPage();
        p21h.on("pageerror", (e) => pageErrors.push(`S21 ${tc.name}: ${e.message}`));
        await p21h.goto(`${base}/${tc.query}`);
        await p21h.waitForFunction(() => document.body.dataset.ready === "1");
        await p21h.evaluate(() => document.fonts.ready);
        await sleep(120);

        const snapRects = async () =>
          p21h.evaluate((sels) => {
            const out: Record<string, { x: number; y: number; h: number }> = {};
            for (const s of sels) {
              const el = document.querySelector<HTMLElement>(s);
              if (!el) throw new Error(`Missing anchor element ${s}`);
              const r = el.getBoundingClientRect();
              out[s] = { x: r.x, y: r.y, h: r.height };
            }
            return {
              cardId: document.getElementById("card")?.dataset.cardId ?? null,
              scrollX: window.scrollX,
              scrollY: window.scrollY,
              rects: out,
            };
          }, [...anchors]);

        const baseSnap = await snapRects();
        assert(baseSnap.cardId === "sandbox:release-93-v2", `${tc.name}: expected Card 0 sandbox:release-93-v2, got ${baseSnap.cardId}`);
        assert(baseSnap.scrollX === 0 && baseSnap.scrollY === 0, `${tc.name}: expected scroll(0,0) on Card 0`);

        const checkZeroShift = (label: string, cur: typeof baseSnap) => {
          for (const sel of anchors) {
            const a = baseSnap.rects[sel]!;
            const b = cur.rects[sel]!;
            const dx = Math.abs(b.x - a.x);
            const dy = Math.abs(b.y - a.y);
            const dh = Math.abs(b.h - a.h);
            assert(
              dx === 0 && dy === 0 && dh === 0,
              `${tc.name} ${label} (${cur.cardId}) ${sel} shifted: base=${JSON.stringify(a)} cur=${JSON.stringify(b)} (dx=${dx}, dy=${dy}, dh=${dh})`,
            );
          }
        };

        // Navigate Card 0 -> Card 1 -> ... -> Card 7 (sandbox:multi-select-120)
        for (let i = 1; i <= 7; i++) {
          const prevId = await cardId(p21h);
          await p21h.locator("#card [data-testid=card-in-next-btn]").click();
          await p21h.waitForFunction((id) => document.getElementById("card")?.dataset.cardId !== id, prevId);
          await sleep(60);
          const cur = await snapRects();
          checkZeroShift(`Card ${i}`, cur);
          if (i === 7) {
            assert(cur.cardId === "sandbox:multi-select-120", `${tc.name}: expected Card 7 sandbox:multi-select-120, got ${cur.cardId}`);
          }
        }

        // Navigate Card 7 -> Card 0 (wrap via next) and verify Card 0 matches identically
        const id7 = await cardId(p21h);
        await p21h.locator("#card [data-testid=card-in-next-btn]").click();
        await p21h.waitForFunction((id) => document.getElementById("card")?.dataset.cardId !== id, id7);
        await sleep(60);
        const backSnap = await snapRects();
        assert(backSnap.cardId === "sandbox:release-93-v2", `${tc.name}: expected return to Card 0 sandbox:release-93-v2, got ${backSnap.cardId}`);
        checkZeroShift("Card 0 return", backSnap);

        await c21h.close();
      }
    });

    await step("S22 Wide-short landscape header clearance (#658 R4): 915×412, 901×412, 960×412, 1024×412 keep #ledbar clear of History/#refreshQueue/#openSettings (5/5 hits, 0px overflow, Settings opens)", async () => {
      const viewports = [
        { width: 915, height: 412 },
        { width: 901, height: 412 },
        { width: 960, height: 412 },
        { width: 1024, height: 412 },
      ] as const;
      const variants = [
        { name: "Carbon JA", query: "?theme=carbon", lang: "ja" },
        { name: "Carbon EN", query: "?theme=carbon&lang=en", lang: "en" },
        { name: "Light JA", query: "?scheme=ink&mode=light", lang: "ja" },
        { name: "Light EN", query: "?scheme=ink&mode=light&lang=en", lang: "en" },
      ] as const;

      for (const variant of variants) {
        const c22 = await browser!.newContext({
          ...ctxOpts,
          viewport: { width: 915, height: 412 },
          screen: { width: 915, height: 412 },
          deviceScaleFactor: 2,
          locale: variant.lang === "en" ? "en-US" : "ja-JP",
        });
        const p22 = await c22.newPage();
        p22.on("pageerror", (e) => pageErrors.push(`S22 ${variant.name}: ${e.message}`));
        await p22.addInitScript((lang) => {
          localStorage.setItem("swipedeck.lang", lang);
        }, variant.lang);
        await p22.goto(`${base}/${variant.query}`, { waitUntil: "load" });
        await p22.waitForFunction(() => document.body.dataset.ready === "1");
        await p22.evaluate(() => document.fonts.ready);

        for (const vp of viewports) {
          await p22.setViewportSize(vp);
          await sleep(80);
          const check = await p22.evaluate(() => {
            const box = (sel: string) => {
              const el = document.querySelector<HTMLElement>(sel);
              if (!el) throw new Error(`Missing element ${sel}`);
              const cs = getComputedStyle(el);
              if (el.hidden || cs.display === "none" || cs.visibility === "hidden") {
                throw new Error(`Hidden element ${sel}`);
              }
              const b = el.getBoundingClientRect();
              return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom };
            };
            const hitPoints = (sel: string) => {
              const el = document.querySelector<HTMLElement>(sel)!;
              const b = el.getBoundingClientRect();
              const pts: Array<[number, number]> = [
                [b.left + b.width * 0.5, b.top + b.height * 0.5],
                [b.left + b.width * 0.25, b.top + b.height * 0.25],
                [b.left + b.width * 0.75, b.top + b.height * 0.25],
                [b.left + b.width * 0.25, b.top + b.height * 0.75],
                [b.left + b.width * 0.75, b.top + b.height * 0.75],
              ];
              let ok = 0;
              for (const [x, y] of pts) {
                const hit = document.elementFromPoint(x, y);
                if (hit && (hit === el || el.contains(hit))) ok++;
              }
              return ok;
            };
            const overlapArea = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => {
              const ox = Math.min(a.r, b.r) - Math.max(a.x, b.x);
              const oy = Math.min(a.b, b.b) - Math.max(a.y, b.y);
              return ox > 0.5 && oy > 0.5 ? ox * oy : 0;
            };
            const lb = box("#ledbar");
            const hist = box("#desktopHistory");
            const ref = box("#refreshQueue");
            const set = box("#openSettings");
            return {
              overflowX: document.documentElement.scrollWidth - window.innerWidth,
              lb,
              hist,
              ref,
              set,
              ovHist: overlapArea(lb, hist),
              ovRef: overlapArea(lb, ref),
              ovSet: overlapArea(lb, set),
              hitsHist: hitPoints("#desktopHistory"),
              hitsRef: hitPoints("#refreshQueue"),
              hitsSet: hitPoints("#openSettings"),
            };
          });

          const tag = `${variant.name} ${vp.width}×${vp.height}`;
          assert(check.overflowX <= 0, `${tag}: horizontal overflow ${check.overflowX}px`);
          assert(check.lb.w >= 100 && check.lb.h >= 28, `${tag}: #ledbar collapsed ${JSON.stringify(check.lb)}`);
          assert(
            check.ovHist === 0 && check.ovRef === 0 && check.ovSet === 0,
            `${tag}: #ledbar overlaps header buttons (H=${check.ovHist}, R=${check.ovRef}, S=${check.ovSet}; lb=${JSON.stringify(check.lb)} hist=${JSON.stringify(check.hist)} ref=${JSON.stringify(check.ref)} set=${JSON.stringify(check.set)})`,
          );
          assert(
            check.hitsHist === 5 && check.hitsRef === 5 && check.hitsSet === 5,
            `${tag}: expected 5/5 elementFromPoint hits (H=${check.hitsHist}, R=${check.hitsRef}, S=${check.hitsSet})`,
          );

          await p22.click("#openSettings");
          await waitFor(() => visible(p22, "#settingsBackdrop"), Boolean, `${tag}: clicking #openSettings opens Settings sheet`);
          const agentOpen = await p22.evaluate(() => {
            const dlg = document.getElementById("agentDialog") as HTMLDialogElement | null;
            return !!dlg && dlg.open;
          });
          assert(!agentOpen, `${tag}: clicking #openSettings must not open agentDialog`);
          await p22.keyboard.press("Escape");
          await waitFor(() => visible(p22, "#settingsBackdrop"), (v) => !v, `${tag}: Settings sheet closes`);
        }

        await c22.close();
      }
    });

    await step("R6 PWA assets: manifest, icons, service worker excludes /api", async () => {
      const m = (await (await fetch(`${base}/manifest.webmanifest`)).json()) as {
        icons: Array<{ src: string; sizes: string; type?: string }>;
        display: string;
        background_color: string;
        theme_color: string;
      };
      assert(m.display === "standalone", "standalone");
      assert(m.background_color === "#080809" && m.theme_color === "#080809", "manifest graphite theme colors");
      for (const icon of m.icons) {
        const r = await fetch(base + icon.src);
        if (icon.type === "image/svg+xml") {
          const text = await r.text();
          assert(r.status === 200 && r.headers.get("content-type") === "image/svg+xml" && text.includes("<svg"), `${icon.src} is a real SVG`);
          continue;
        }
        const buf = Buffer.from(await r.arrayBuffer());
        assert(r.status === 200 && buf.length > 500 && buf.toString("ascii", 1, 4) === "PNG", `${icon.src} is a real PNG`);
        const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
        assert(`${w}x${h}` === icon.sizes, `${icon.src} is ${icon.sizes}`);
      }
      const sw = await (await fetch(`${base}/sw.js`)).text();
      assert(sw.includes('url.pathname.startsWith("/api/")'), "sw.js skips /api/*");
      assert(pageErrors.length === 0, `page errors: ${pageErrors.join(" | ")}`);
      const homeAfter = existsSync(HOME_LEXICON) ? statSync(HOME_LEXICON).mtimeMs : null;
      assert(homeAfter === homeLexiconBefore, `the home LEXICON.md was not touched (${homeLexiconBefore} → ${homeAfter})`);
    });

    report.screens = shots;
    await ctx.close();
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  report.results = results;
  writeFileSync(join(SHOTS, "e2e-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`\n${results.length - failed.length} pass, ${failed.length} fail`);
  console.log(`area ratio: fullscreen frame / compact card = ${report.areaRatioFrameVsCompactCard}×, visible 16:9 content / compact media = ${report.areaRatioVisibleContentVsCompactMedia}×`);
  console.log(`screenshots: ${SHOTS}`);
  return failed.length ? 1 : 0;
}

process.exit(await main());
