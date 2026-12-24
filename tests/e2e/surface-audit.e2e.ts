// #542: counts every breach of four rules in the settings sheet and the fullscreen viewer, in all of their
// states: closed and with everything opened; each kind of file, comparing two, and writing a comment.
//   RING    the keyboard's focus ring is seen all the way round, corners included (compared by pixels:
//           the same place with and without the focus)
//   TAB     Tab never stops on what cannot be seen or pressed (1px, transparent); a field laid unseen over
//           its visible label counts as that label, whose ring is then looked at
//   CORNER  8-Bit and Terminal have no rounded corner on anything that is painted
//   TAP     on a touch device every control answers a 44×44 px press, and no two of them share a place
// 360, 375, 412, 768 and 1024 px and a phone on its side by touch, 1440 px by mouse, on Standard light / dark, 8-Bit and Terminal;
// at 375 px on every theme.
// SWIPEDECK_ONLY=<regex> picks cases; SWIPEDECK_REPORT=1 lists them without failing (used on old builds).

import "../isolate-data-dir";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";
import { decode, differs } from "./pixels";
import { goTo, openViewerAt, startViewerServer } from "./viewer-fixture";

const PUBLIC = process.env.SWIPEDECK_PUBLIC || join(resolve(import.meta.dir, "../.."), "public");
const REPORT = process.env.SWIPEDECK_REPORT === "1";
const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c): c is string => !!c && existsSync(c));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME to your Chrome/Chromium executable.");

type Rule = "RING" | "TAB" | "CORNER" | "TAP";
interface Breach { rule: Rule; what: string; detail: string }

// ---- what runs in the page --------------------------------------------------------------------
function install(): void {
  const CONTROLS = "button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=switch],[role=slider],[tabindex]:not([tabindex='-1'])";
  const nameOf = (e: Element): string => {
    const text = (e.getAttribute("aria-label") || (e as HTMLElement).innerText || "").trim().replace(/\s+/g, " ").slice(0, 16);
    return `${e.id ? `#${e.id}` : `.${(e.getAttribute("class") || e.tagName).split(" ")[0]}`}「${text}」`;
  };
  const shown = (e: Element) => e.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) && e.getClientRects().length > 0;
  const seen = (e: Element | null): boolean => {
    const r = e?.getBoundingClientRect();
    return !!e && !!r && shown(e) && getComputedStyle(e).pointerEvents !== "none" && r.width > 1 && r.height > 1;
  };
  const controls = (root: Element) => [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter(seen);
  const frames = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

  /** The place that answers a press: the control itself and what its ::before / ::after add around it. */
  const area = (e: HTMLElement) => {
    const r = (e.closest("label") ?? e).getBoundingClientRect();
    const box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    const cs = getComputedStyle(e);
    for (const pseudo of ["::before", "::after"]) {
      const p = getComputedStyle(e, pseudo);
      if (p.content === "none" || p.position !== "absolute" || p.pointerEvents === "none") continue;
      const [w, h, left, top] = [p.width, p.height, p.left, p.top].map(parseFloat) as [number, number, number, number];
      if (![w, h, left, top].every(Number.isFinite)) continue;
      const m = new DOMMatrix(p.transform === "none" ? "" : p.transform);
      const x = r.left + parseFloat(cs.borderLeftWidth) + left + m.e, y = r.top + parseFloat(cs.borderTopWidth) + top + m.f;
      box.l = Math.min(box.l, x);
      box.t = Math.min(box.t, y);
      box.r = Math.max(box.r, x + w);
      box.b = Math.max(box.b, y + h);
    }
    return box;
  };

  /** What is left of that place inside the boxes that cut it off (a scrolling row, for one). */
  const visible = (e: HTMLElement) => {
    const box = area(e);
    for (let p = e.parentElement; p; p = p.parentElement) {
      const c = getComputedStyle(p);
      if (c.overflowX === "visible" && c.overflowY === "visible") continue;
      const r = p.getBoundingClientRect();
      box.l = Math.max(box.l, r.left);
      box.t = Math.max(box.t, r.top);
      box.r = Math.min(box.r, r.right);
      box.b = Math.min(box.b, r.bottom);
    }
    return box;
  };
  /** The bar or list that `e` moves with: a bar that stays while a list scrolls under it is not its neighbour. */
  const mover = (e: Element): Element | null => {
    for (let p: Element | null = e; p; p = p.parentElement) {
      const c = getComputedStyle(p);
      if (c.position === "sticky" || c.position === "fixed" || /auto|scroll/.test(`${c.overflowX}${c.overflowY}`)) return p;
    }
    return null;
  };

  const audit = {
    /** Marks the controls that take the keyboard, and returns their names. Those seen before are left out. */
    focusables(root: string, done: string[]): string[] {
      const names: string[] = [];
      document.querySelectorAll("[data-audit-n]").forEach((e) => e.removeAttribute("data-audit-n"));
      for (const e of document.querySelector(root)!.querySelectorAll<HTMLElement>(CONTROLS)) {
        if (!seen(e) && !seen(e.closest("label"))) continue;
        if (e.tabIndex < 0 || (e as HTMLButtonElement).disabled) continue;
        const name = nameOf(e);
        if (done.includes(name)) continue;
        e.dataset.auditN = String(names.length);
        names.push(name);
      }
      return names;
    },
    /** Where Tab stops with nothing to be seen there. */
    async lost(root: string): Promise<string[]> {
      const out: string[] = [];
      for (const e of document.querySelector(root)!.querySelectorAll<HTMLElement>("*")) {
        if (!(e.tabIndex >= 0) || seen(e) || seen(e.closest("label"))) continue;
        e.focus({ preventScroll: true });
        if (document.activeElement !== e) continue;
        const r = e.getBoundingClientRect(), c = getComputedStyle(e);
        out.push(`${nameOf(e)} ${Math.round(r.width)}×${Math.round(r.height)}・不透明度 ${c.opacity}・pointer-events ${c.pointerEvents}`);
        await audit.blur();
      }
      return out;
    },
    async focus(n: number) {
      const e = document.querySelector<HTMLElement>(`[data-audit-n="${n}"]`)!;
      e.focus({ focusVisible: true } as FocusOptions);
      await frames();
      // A text box may leave the ring to the frame around it.
      let ring: Element = e;
      for (let p: Element | null = e; p && ring === e; p = p.parentElement) if (getComputedStyle(p).outlineStyle !== "none") ring = p;
      const r = ring.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, radius: getComputedStyle(e).borderRadius };
    },
    async blur() {
      (document.activeElement as HTMLElement | null)?.blur();
      await frames();
    },
    corners(root: string): string[] {
      const out = new Map<string, number>();
      const top = document.querySelector(root)!;
      for (const e of [top, ...top.querySelectorAll("*")]) {
        if (!shown(e) || (e.closest("svg") && e.tagName !== "svg")) continue;
        for (const pseudo of [null, "::before", "::after"]) {
          const c = getComputedStyle(e, pseudo);
          if (pseudo && (c.content === "none" || c.display === "none")) continue;
          if ([c.borderTopLeftRadius, c.borderTopRightRadius, c.borderBottomLeftRadius, c.borderBottomRightRadius].every((r) => parseFloat(r) === 0)) continue;
          const r = e.getBoundingClientRect();
          const painted = !/^rgba\(.*, 0\)$/.test(c.backgroundColor) || c.backgroundImage !== "none" || c.boxShadow !== "none" ||
            (parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none") || c.overflow !== "visible" || ["IMG", "VIDEO", "CANVAS", "svg"].includes(e.tagName);
          if (!painted || (!pseudo && (r.width < 2 || r.height < 2))) continue;
          const key = `${e.id ? `#${e.id}` : `.${(e.getAttribute("class") || e.tagName).split(" ")[0]}`}${pseudo ?? ""} ${c.borderTopLeftRadius}`;
          out.set(key, (out.get(key) ?? 0) + 1);
        }
      }
      return [...out].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));
    },
    async taps(root: string): Promise<string[]> {
      const out: string[] = [];
      const all = controls(document.querySelector(root)!);
      for (const e of all) {
        e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const r = (e.closest("label") ?? e).getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const mine = (x: number, y: number) => {
          const hit = document.elementFromPoint(x, y);
          return !!hit && (e.contains(hit) || !!hit.closest("label")?.contains(e));
        };
        const reach = (dx: number, dy: number) => {
          let d = 0;
          while (d < 400 && mine(cx + dx * (d + 0.5), cy + dy * (d + 0.5))) d += 0.5;
          return d;
        };
        const w = reach(-1, 0) + reach(1, 0), h = reach(0, -1) + reach(0, 1);
        if (w < 43.5 || h < 43.5) out.push(`${nameOf(e)} ${w}×${h}（見た目 ${Math.round(r.width)}×${Math.round(r.height)}）`);
        // Two controls that claim the same place: the one on top takes a press meant for the other.
        const a = visible(e);
        for (const other of all) {
          if (other === e || e.contains(other) || other.contains(e) || all.indexOf(other) < all.indexOf(e)) continue;
          const b = visible(other);
          const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l), oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
          if (ox > 0.6 && oy > 0.6 && (mover(e) === mover(other) || !document.querySelector(root)!.matches("#settingsSheet,#drawer"))) out.push(`${nameOf(e)} と ${nameOf(other)} が ${ox.toFixed(1)}×${oy.toFixed(1)} 重なる`);
        }
      }
      return out;
    },
  };
  (window as unknown as Record<string, unknown>).__audit = audit;
}
declare global {
  interface Window {
    __audit: {
      focusables(root: string, done: string[]): string[];
      lost(root: string): Promise<string[]>;
      focus(n: number): Promise<{ x: number; y: number; w: number; h: number; vw: number; vh: number; radius: string }>;
      blur(): Promise<void>;
      corners(root: string): string[];
      taps(root: string): Promise<string[]>;
    };
  }
}

// ---- pixels -----------------------------------------------------------------------------------
/** Which sides and corners of the ring are missing. */
async function ringGaps(page: Page, n: number): Promise<{ gaps: string[]; radius: string }> {
  const PAD = 9;
  const r = await page.evaluate((i) => window.__audit.focus(i), n);
  const x = Math.max(0, Math.floor(r.x - PAD)), y = Math.max(0, Math.floor(r.y - PAD));
  const clip = { x, y, width: Math.min(r.vw, Math.ceil(r.x + r.w + PAD)) - x, height: Math.min(r.vh, Math.ceil(r.y + r.h + PAD)) - y };
  if (clip.width < 4 || clip.height < 4) return { gaps: ["画面の外"], radius: r.radius };
  const on = decode(await page.screenshot({ clip }));
  await page.evaluate(() => window.__audit.blur());
  const off = decode(await page.screenshot({ clip }));
  const changed = (px: number, py: number): boolean => {
    const [cx, cy] = [Math.round(px), Math.round(py)];
    if (cx < 0 || cy < 0 || cx >= on.w || cy >= on.h) return false;
    return differs(on, off, cx, cy);
  };
  const L = r.x - x, T = r.y - y, R = L + r.w - 1, B = T + r.h - 1;
  const side = (from: number, to: number, hit: (p: number, d: number) => boolean): number => {
    const a = Math.round(from + (to - from) * 0.25), b = Math.round(from + (to - from) * 0.75);
    let seen = 0;
    for (let p = a; p <= b; p++) for (let d = -6; d <= 5; d++) if (hit(p, d)) { seen++; break; }
    return seen / Math.max(1, b - a + 1);
  };
  const gaps: string[] = [];
  if (side(L, R, (p, d) => changed(p, T + d)) < 0.9) gaps.push("上");
  if (side(L, R, (p, d) => changed(p, B - d)) < 0.9) gaps.push("下");
  if (side(T, B, (p, d) => changed(L + d, p)) < 0.9) gaps.push("左");
  if (side(T, B, (p, d) => changed(R - d, p)) < 0.9) gaps.push("右");
  // A rounded ring crosses the diagonal of its corner no further in than a full pill does.
  const reach = 0.16 * Math.min(r.w, r.h) + 3;
  const corner = (cx: number, cy: number, dx: number, dy: number): boolean => {
    for (let d = -6; d <= reach; d += 0.5) if (changed(cx + dx * d, cy + dy * d) || changed(cx + dx * (d + 1), cy + dy * d)) return true;
    return false;
  };
  for (const [name, cx, cy, dx, dy] of [["左上", L, T, 1, 1], ["右上", R, T, -1, 1], ["左下", L, B, 1, -1], ["右下", R, B, -1, -1]] as const)
    if (!corner(cx, cy, dx, dy)) gaps.push(name);
  return { gaps, radius: r.radius };
}

interface Look { id: string; query: string; square: boolean; touch: boolean }
/** Applies the four rules to one state of a surface. `seen`: controls whose ring was already looked at. */
async function audit(page: Page, root: string, state: string, look: Look, seen: string[], out: Breach[]): Promise<number> {
  const names = await page.evaluate(([r, s]) => window.__audit.focusables(r as string, s as string[]), [root, seen] as const);
  for (const [n, name] of names.entries()) {
    const { gaps, radius } = await ringGaps(page, n);
    if (gaps.length) out.push({ rule: "RING", what: `${state} ${name}`, detail: gaps.join("・") });
    if (look.square && /[1-9]/.test(radius)) out.push({ rule: "CORNER", what: `${state} ${name}`, detail: `フォーカス中 ${radius}` });
  }
  seen.push(...names);
  for (const c of await page.evaluate((r) => window.__audit.lost(r), root)) out.push({ rule: "TAB", what: `${state} ${c}`, detail: "" });
  if (look.square) for (const c of await page.evaluate((r) => window.__audit.corners(r), root)) out.push({ rule: "CORNER", what: `${state} ${c}`, detail: "" });
  if (look.touch) for (const c of await page.evaluate((r) => window.__audit.taps(r), root)) out.push({ rule: "TAP", what: `${state} ${c}`, detail: "" });
  return names.length;
}

// ---- the two surfaces -------------------------------------------------------------------------
async function settings(page: Page, look: Look, out: Breach[]): Promise<number> {
  const root = "#settingsSheet";
  const seen: string[] = [];
  await page.locator("#openSettings").evaluate((b) => (b as HTMLElement).click());
  await page.waitForFunction(() => !document.getElementById("settingsBackdrop")!.hidden && document.querySelectorAll("#railPrefsList .rp-row").length > 1);
  await page.waitForTimeout(350);
  let count = await audit(page, root, "閉", look, seen, out);

  // Everything that opens inside the sheet, and the rows that only some devices see.
  await page.evaluate((square) => {
    const press = (sel: string) => document.querySelector<HTMLElement>(sel)?.click();
    if (!square) press("[data-scheme-opt=custom]"); // it belongs to Standard, and would leave 8-Bit
    press("#notifyBatchSeg [data-batch-threshold='3']");
    press("#railPrefsList .rp-row:nth-child(2) .rp-edit-trigger");
    document.querySelectorAll<HTMLDetailsElement>("#settingsSheet details").forEach((d) => (d.open = true));
  }, look.square);
  const hex = page.locator("[data-adv-hex=border]");
  if (await hex.isVisible()) {
    await hex.fill("#336699");
    await hex.press("Enter");
  }
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    for (const id of ["phonePushForget", "pushTest", "notifyOpenApp", "statusRetry", "settingsTestCard", "qrLiveLocalWarn", "notifyBatchWaitRow"]) {
      const e = document.getElementById(id)!;
      e.hidden = false;
      Object.defineProperty(e, "hidden", { get: () => false, set: () => {} }); // the page keeps hiding it again
      if ("disabled" in e) e.disabled = false;
    }
  });
  // A summary changes shape when it opens: look at it again.
  count += await audit(page, root, "開", look, seen.filter((name) => !/summary|QR|MCP|配色|詳細/.test(name)), out);

  await page.evaluate(() => {
    document.getElementById("qrTabDemo")!.click();
    document.getElementById("qrDemoActive")!.hidden = false;
    document.getElementById("qrDemoIdle")!.hidden = false;
  });
  await page.waitForTimeout(100);
  count += await audit(page, "#settingsQrGuide", "体験デモ", look, seen, out);
  return count;
}

async function viewer(page: Page, look: Look, out: Breach[]): Promise<number> {
  const seen: string[] = [];
  let count = 0;
  await openViewerAt(page, "photo");
  await page.evaluate(() => { document.getElementById("fsZoomReset")!.hidden = false; });
  count += await audit(page, "#fs", "写真", look, seen, out);
  for (const [name, key] of [["SVG", "svg"], ["PDF", "pdf"], ["動画", "video"], ["音声", "audio"], ["開けないPDF", "badPdf"]] as const) {
    await goTo(page, key);
    count += await audit(page, "#fs", name, look, seen, out);
  }
  await goTo(page, "photo");
  await page.locator("#fsCompare").evaluate((b) => (b as HTMLElement).click());
  await page.waitForSelector("[data-testid=fs-compare-shell]");
  await page.waitForTimeout(150);
  count += await audit(page, "#fs", "比較", look, seen, out);
  await page.locator("#fsComment").evaluate((b) => (b as HTMLElement).click());
  await page.waitForSelector("#drawer", { state: "visible" });
  await page.waitForTimeout(350);
  await page.evaluate(() => { document.getElementById("noteClear")!.hidden = false; });
  count += await audit(page, "#drawer", "コメント", look, seen, out);
  return count;
}

// ---- the matrix -------------------------------------------------------------------------------
const SIZES: Array<[width: number, height: number, touch: boolean]> = [[360, 800, true], [375, 812, true], [412, 915, true], [768, 1024, true], [1024, 768, true], [800, 360, true], [1440, 900, false]];
const LOOKS = [
  { id: "ダーク", query: "scheme=ink&mode=dark", square: false },
  { id: "ライト", query: "scheme=ink&mode=light", square: false },
  { id: "8-Bit", query: "theme=eight", square: true },
  { id: "Terminal", query: "theme=terminal", square: true },
];
const OTHERS = surfaces.map((s) => s.id).filter((id) => id !== "eight" && id !== "terminal").map((id) => ({ id: String(id), query: `theme=${id}`, square: false }));

const demo = startServer({ host: "127.0.0.1", port: 0, demoMode: true, publicDir: PUBLIC, allowedHosts: buildAllowedHosts("127.0.0.1,localhost"), log: () => {} });
const live = startViewerServer(PUBLIC);
const cases = SIZES.flatMap(([width, height, touch]) =>
  [...LOOKS, ...(width === 375 ? OTHERS : [])].flatMap((l) =>
    ([["設定", settings, `http://127.0.0.1:${demo.server.port}`], ["ビューアー", viewer, live.base]] as const).map(([surface, run, base]) => ({
      name: `${surface} ${width} ${l.id}`, width, height, look: { ...l, touch }, run, base,
    }))));
const only = new RegExp(process.env.SWIPEDECK_ONLY || ".");
const chosen = cases.filter((c) => only.test(c.name));
const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
const totals: Record<Rule, number> = { RING: 0, TAB: 0, CORNER: 0, TAP: 0 };
const broken: string[] = [];
let looked = 0;
try {
  const queue = [...chosen];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { name, width, height, look, run, base } = next;
      const ctx = await browser.newContext({ viewport: { width, height }, locale: "ja-JP", reducedMotion: "reduce", serviceWorkers: "block", hasTouch: look.touch, isMobile: look.touch });
      const out: Breach[] = [];
      try {
        await ctx.addInitScript(install);
        const page = await ctx.newPage();
        page.setDefaultTimeout(15_000);
        await page.goto(`${base}/?${look.query}`, { waitUntil: "load" });
        await page.waitForFunction(() => document.body.dataset.ready === "1");
        const n = await run(page, look, out);
        looked += n;
        if (n < 15) out.push({ rule: "RING", what: "検査", detail: `見た物が ${n} 個しかない` });
        console.log(`  ${out.length ? "✗" : "✓"} ${name}: ${out.length} 件（枠を見た物 ${n}）`);
        for (const b of out) {
          totals[b.rule]++;
          console.log(`      ${b.rule} ${b.what} ${b.detail}`);
        }
        if (out.length) broken.push(name);
      } catch (e) {
        broken.push(name);
        console.log(`  ✗ ${name}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 300)}`);
      } finally {
        await ctx.close();
      }
    }
  }));
} finally {
  await browser.close();
  void demo.server.stop(true);
  live.stop();
}
console.log(`surface-audit: ${chosen.length - broken.length} / ${chosen.length} 通り合格、枠を見た物 ${looked}、枠 ${totals.RING}・見えない所に Tab ${totals.TAB}・角 ${totals.CORNER}・押せる範囲 ${totals.TAP} 件`);
process.exit(broken.length && !REPORT ? 1 : 0);
