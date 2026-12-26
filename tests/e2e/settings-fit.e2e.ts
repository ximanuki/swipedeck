// #542: the settings sheet and the fullscreen viewer, measured at 412×915 and 1440×900.
//   F1  Tab: the focus ring of every settings row is whole (inside the list that clips it)
//   F2  8-Bit / Terminal: square corners on every control and list of the sheet
//   F3  44×44 px to press for 調整, Standard の配色, ライト / ダーク and the viewer's thumbnails, at the
//       drawn size of before, and no neighbour loses a part of its own drawing
//   F4  the version line breaks after the "·" only: "Web版 <number>" stays together at 300 px
//   F5  the same gap above and below 「アプリの通知設定を開く」
//   F6  a failed save / share reads at 4.5:1 or better on every theme and colour set, and the success
//       notice keeps its look
// SWIPEDECK_REPORT=1 lists every case without failing (used on the old build).

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { variationsFor } from "../../src/client/variants";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const REPORT = process.env.SWIPEDECK_REPORT === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c): c is string => !!c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "swipedeck-fit-"));
const { server } = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  publicDir: join(ROOT, "public"),
  allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  log: () => {},
});
const base = `http://127.0.0.1:${server.port}`;
const PHONE = { width: 412, height: 915 };
const DESK = { width: 1440, height: 900 };
const DARK = "scheme=ink&mode=dark";
const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });

async function withPage(viewport: { width: number; height: number }, look: string, app: boolean, run: (page: Page) => Promise<void>): Promise<void> {
  const ctx = await browser.newContext({ viewport, locale: "ja-JP", reducedMotion: "reduce", serviceWorkers: "block", hasTouch: viewport.width < 900 });
  try {
    if (app) {
      await ctx.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        delete w.PushManager;
        w.SwipedeckAndroid = { isVoiceAvailable: () => false, startVoice() {}, stopVoice() {}, setThemeMode() {}, openSettings() {}, getAppVersion: () => "0.6.1" };
        const calls: string[] = [];
        w.__calls = calls;
        w.SwipedeckMedia = { saveMedia: (id: string) => void calls.push(id), shareMedia: (id: string) => void calls.push(id) };
      });
    }
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`${base}/?${look}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await run(page);
  } finally {
    await ctx.close();
  }
}

async function openSettings(page: Page): Promise<void> {
  await page.locator("#openSettings").click();
  await page.waitForFunction(() => !document.getElementById("settingsBackdrop")!.hidden);
  await sleep(250);
}

/** The size that answers a press at the element's middle, walked out from its centre in half pixels. */
const hitSize = (page: Page, selector: string, index = 0) =>
  page.evaluate(async ([sel, i]) => {
    const el = document.querySelectorAll<HTMLElement>(sel as string)[i as number]!;
    el.scrollIntoView({ block: "center", inline: "center" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const mine = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && (hit === el || el.contains(hit));
    };
    const reach = (dx: number, dy: number) => {
      let d = 0;
      while (d < 400 && mine(cx + dx * (d + 0.5), cy + dy * (d + 0.5))) d += 0.5;
      return d;
    };
    return { w: reach(-1, 0) + reach(1, 0), h: reach(0, -1) + reach(0, 1), drawnW: r.width, drawnH: r.height };
  }, [selector, index] as const);

/** Controls whose drawn box is partly answered by something else (sampled inside the box). */
const stolen = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      // Only what is wholly on screen: a row scrolled under the sheet header is not answered by anyone.
      const clips = [new DOMRect(0, 0, innerWidth, innerHeight)];
      for (let up = el.parentElement; up; up = up.parentElement) if (getComputedStyle(up).overflow !== "visible") clips.push(up.getBoundingClientRect());
      if (clips.some((c) => r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5)) continue;
      for (const [fx, fy] of [[0.5, 0.06], [0.5, 0.94], [0.06, 0.5], [0.94, 0.5]]) {
        const hit = document.elementFromPoint(r.left + r.width * fx!, r.top + r.height * fy!);
        if (hit && !el.contains(hit) && !hit.contains(el)) out.push(`${el.id || el.className} at ${fx},${fy} -> ${hit.id || hit.getAttribute("class") || hit.tagName}`);
      }
    }
    return out;
  }, selector);

const cases: Array<[string, () => Promise<void>]> = [];
const add = (name: string, run: () => Promise<void>) => cases.push([name, run]);

// ---- F1 ---------------------------------------------------------------------------------------
const RING_ROWS = [
  "#settingsThemes", "#editTheme", "[data-studio=visual]", "[data-studio=type]", "[data-studio=layout]",
  "#settingsSound", "#editSound", "#settingsLite", "#settingsQuestionGate", "#settingsNotify", "#notifyPreviewToggle",
];
for (const [size, viewport] of [["412", PHONE], ["1440", DESK]] as const)
  for (const look of [DARK, "scheme=ink&mode=light", "theme=daily", "theme=eight", "theme=terminal"])
    add(`F1 ${size} ${look}`, () => withPage(viewport, look, false, async (page) => {
      await openSettings(page);
      await page.keyboard.press("Tab");
      const bad = await page.evaluate(async (selectors) => {
        const out: string[] = [];
        const library = [...document.querySelectorAll<HTMLElement>("#pref-library .st-item-btn")];
        const rows = [...selectors.map((s) => document.querySelector<HTMLElement>(`#settingsSheet ${s}`)), ...library].filter((el): el is HTMLElement => !!el && el.checkVisibility());
        for (const el of rows) {
          el.focus();
          el.scrollIntoView({ block: "center" });
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const cs = getComputedStyle(el);
          const name = el.id || el.dataset.studio || el.className;
          if (!el.matches(":focus-visible") || cs.outlineStyle === "none") { out.push(`${name}: no ring`); continue; }
          const grow = parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth);
          const r = el.getBoundingClientRect();
          for (let up = el.parentElement; up && up.id !== "settingsSheet"; up = up.parentElement) {
            const u = getComputedStyle(up);
            if (u.overflowX === "visible" && u.overflowY === "visible") continue;
            const c = up.getBoundingClientRect();
            const over = Math.max(c.left - (r.left - grow), r.right + grow - c.right, c.top - (r.top - grow), r.bottom + grow - c.bottom);
            if (over > 0.5) out.push(`${name}: ${over.toFixed(1)}px cut by ${up.id || up.className}`);
            // In a corner of a rounded list the ring has to turn at least as early as the list does.
            const round = parseFloat(u.borderTopLeftRadius);
            const touches = Math.abs(r.left - c.left) < 1 && (Math.abs(r.top - c.top) < 1 || Math.abs(r.bottom - c.bottom) < 1);
            if (touches && parseFloat(cs.borderTopLeftRadius) + 0.5 < round) out.push(`${name}: corner ${cs.borderTopLeftRadius} in a ${round}px list`);
          }
        }
        if (rows.length < 12) out.push(`only ${rows.length} rows`);
        return out;
      }, RING_ROWS);
      assert.deepEqual(bad, []);
    }));

// ---- F2 ---------------------------------------------------------------------------------------
for (const [size, viewport] of [["412", PHONE], ["1440", DESK]] as const)
  for (const look of ["theme=eight", "theme=terminal"])
    for (const app of [false, true])
      add(`F2 ${size} ${look}${app ? " app" : ""}`, () => withPage(viewport, look, app, async (page) => {
        await openSettings(page);
        const round = await page.evaluate(() => {
          document.querySelectorAll<HTMLDetailsElement>("#settingsSheet details").forEach((d) => (d.open = true));
          const out = new Set<string>();
          for (const el of document.querySelectorAll<HTMLElement>("#settingsSheet :is(button, summary, .st-list, .theme-line, .prefs-quick, .st-status-list, .st-switch, .st-switch-knob, .st-inline-seg, .st-seg, .ns-seg, .mcp-guide, .mcp-guide *, #settingsTestCard, #settingsTestCard *, .qr-stage, .qr-tabs)")) {
            if (!el.checkVisibility() || el instanceof SVGElement) continue;
            const r = getComputedStyle(el).borderRadius;
            if (!/^0(px)?( 0(px)?)*$/.test(r)) out.add(`${el.id || el.className || el.tagName}=${r}`);
          }
          return [...out];
        });
        assert.deepEqual(round, []);
      }));

// ---- F3 ---------------------------------------------------------------------------------------
for (const [size, viewport] of [["412", PHONE], ["1440", DESK]] as const) {
  add(`F3 ${size} 設定`, () => withPage(viewport, DARK, false, async (page) => {
    await openSettings(page);
    const bad: string[] = [];
    const seen: string[] = [];
    for (const [name, selector, index, drawnH] of [
      ["調整", "#editTheme", 0, 38], ["Standard の配色", "#colorTools > summary", 0, 40],
      ["ライト", "#modeSeg button", 0, 31], ["ダーク", "#modeSeg button", 1, 31],
    ] as const) {
      const hit = await hitSize(page, selector, index);
      seen.push(`${name} ${hit.w}×${hit.h}（見た目 ${hit.drawnW.toFixed(0)}×${hit.drawnH.toFixed(0)}）`);
      if (hit.w < 43.5 || hit.h < 43.5) bad.push(`${name}: ${hit.w}×${hit.h}`);
      if (Math.abs(hit.drawnH - drawnH) > 1.5) bad.push(`${name}: drawn ${hit.drawnH}, was ${drawnH}`);
      bad.push(...(await stolen(page, "#settingsSheet button, #settingsSheet summary")));
    }
    console.log(`    ${size}: ${seen.join(" / ")}`);
    assert.deepEqual(bad, []);
  }));
  for (const [tag, box] of [[size, viewport], [`${size} 低い画面`, { width: viewport.width, height: 600 }]] as const)
    add(`F3 ${tag} サムネイル`, () => withPage(box, DARK, false, async (page) => {
      for (let i = 0; i < 6 && (await page.getAttribute("#card", "data-card-id")) !== "sandbox:design-103-v2"; i++) {
        await page.click("[data-testid=card-in-next-btn]");
        await sleep(90);
      }
      await page.locator("[data-testid=card-media-open-0]").evaluate((b) => (b as HTMLElement).click());
      await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
      await sleep(200);
      const n = await page.locator(".fs-thumb").count();
      const bad: string[] = [];
      let first = "";
      for (let i = 0; i < Math.min(n, 4); i++) {
        const hit = await hitSize(page, ".fs-thumb", i);
        first ||= `${hit.w}×${hit.h}（見た目 ${hit.drawnW}×${hit.drawnH}）`;
        if (hit.w < 43.5 || hit.h < 43.5) bad.push(`thumb ${i}: ${hit.w}×${hit.h}`);
        if (box.height > 620 && (hit.drawnW !== 48 || hit.drawnH !== 36)) bad.push(`thumb ${i}: drawn ${hit.drawnW}×${hit.drawnH}`);
      }
      bad.push(...(await stolen(page, "#fs button")));
      const strip = await page.locator(".fs-strip").evaluate((s) => ({ scrolls: s.scrollHeight - s.clientHeight, height: s.getBoundingClientRect().height }));
      if (strip.scrolls > 0) bad.push(`the strip scrolls ${strip.scrolls}px up and down`);
      console.log(`    ${tag}: サムネイル ${first}`);
      assert(n >= 3);
      assert.deepEqual(bad, []);
    }));
}

// ---- F4 / F5 ----------------------------------------------------------------------------------
for (const width of [300, 320, 360, 412, 1440])
  for (const app of [true, false])
    add(`F4 ${width} ${app ? "app" : "browser"}`, () => withPage({ width, height: 900 }, DARK, app, async (page) => {
      await openSettings(page);
      const lines = await page.evaluate(() => {
        const row = document.getElementById("settingsVersion")!;
        const tops: Array<[number, string]> = [];
        const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode())
          for (let i = 0; i < node.textContent!.length; i++) {
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rect = range.getBoundingClientRect();
            if (!rect.width) continue;
            const line = tops.find(([top]) => Math.abs(top - rect.top) < 4);
            if (line) line[1] += node.textContent![i];
            else tops.push([rect.top, node.textContent![i]!]);
          }
        return tops.map(([, text]) => text.trim());
      });
      assert(lines.length <= 2 && /Web版 [0-9a-f]+$/.test(lines.at(-1)!), JSON.stringify(lines));
      if (lines.length === 2) assert.match(lines[0]!, /·$/);
    }));
for (const [size, viewport] of [["412", PHONE], ["1440", DESK]] as const)
  add(`F5 ${size}`, () => withPage(viewport, DARK, true, async (page) => {
    await openSettings(page);
    const gap = await page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect();
      const b = box(document.getElementById("notifyOpenApp")!);
      return { above: b.top - box(document.querySelector("#pref-display > .st-list")!).bottom, below: box(document.querySelector("#notifyPrefsPanel .ns-list")!).top - b.bottom };
    });
    console.log(`    ${size}: 上 ${gap.above} / 下 ${gap.below}`);
    assert(gap.above > 0 && Math.abs(gap.above - gap.below) < 0.6, JSON.stringify(gap));
  }));

// ---- F6 ---------------------------------------------------------------------------------------
const LOOKS = [
  ...["smoke", "sage", "cobalt", "sand", "plum", "ink"].flatMap((s) => ["light", "dark"].map((m) => `scheme=${s}&mode=${m}`)),
  ...surfaces.flatMap((s) => [`theme=${s.id}`, ...variationsFor(s.id).map((v) => `theme=${s.id}&variant=${encodeURIComponent(v.name)}`)]),
];
let worst = { ratio: 99, look: "" };
let measured = 0;
const successLooks = new Set<string>();
const SHARDS = 5;
for (let shard = 0; shard < SHARDS; shard++)
  add(`F6 コントラスト ${shard + 1}/${SHARDS}`, () => withPage(PHONE, DARK, true, async (page) => {
    const bad: string[] = [];
    for (const look of LOOKS.filter((_, i) => i % SHARDS === shard)) {
      await page.goto(`${base}/?${look}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await sleep(120);
      for (let i = 0; i < 6 && (await page.getAttribute("#card", "data-card-id")) !== "sandbox:design-103-v2"; i++) {
        await page.locator("[data-testid=card-in-next-btn]").evaluate((b) => (b as HTMLElement).click());
        await sleep(60);
      }
      await page.locator("[data-testid=card-media-open-0]").evaluate((b) => (b as HTMLElement).click());
      await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
      const notice = async (status: string, detail: string) => {
        await page.locator("[data-testid=fs-download-btn]").evaluate((b) => (b as HTMLElement).click());
        return page.evaluate(async ([s, d]) => {
          const w = window as unknown as { __calls: string[]; __swipedeckMediaCallback: (id: string, status: string, detail: string) => void };
          await new Promise((r) => setTimeout(r, 20));
          w.__swipedeckMediaCallback(w.__calls.at(-1)!, s!, d!);
          await new Promise((r) => setTimeout(r, 30));
          const el = document.getElementById("copyToast")!;
          const cs = getComputedStyle(el);
          const ctx = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
          // Over black and over white: a see-through notice has to be readable on both.
          const paint = (under: string, ...over: string[]) => {
            for (const c of [under, ...over]) {
              ctx.fillStyle = c;
              ctx.fillRect(0, 0, 1, 1);
            }
            return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const lum = (c: number[]) => {
            const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const ratios = ["#000", "#fff"].map((under) => {
            const bg = lum(paint(under, cs.backgroundColor));
            const fg = lum(paint(under, cs.backgroundColor, cs.color));
            return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
          });
          return { ratio: Math.min(...ratios), tone: el.dataset.tone ?? "", mark: !!el.querySelector(".ct-mark"), look: `${cs.backgroundColor}|${cs.color}`, text: el.textContent };
        }, [status, detail] as const);
      };
      const ok = await notice("saved", "標本.png");
      const failure = await notice("error", "write-failed");
      measured += 1;
      successLooks.add(`${look} ${ok.look}`);
      if (failure.ratio < worst.ratio) worst = { ratio: failure.ratio, look };
      if (failure.ratio < 4.5) bad.push(`${look}: ${failure.ratio.toFixed(2)} (${failure.look})`);
      if (failure.tone !== "error" || !failure.mark) bad.push(`${look}: a failure without its mark`);
      if (failure.look === ok.look) bad.push(`${look}: a failure looks like a success`);
    }
    assert.deepEqual(bad, []);
  }));

const failed: string[] = [];
try {
  const queue = [...cases];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      try {
        await run();
        console.log(`  ✓ ${name}`);
      } catch (e) {
        failed.push(name);
        console.log(`  ✗ ${name}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, REPORT ? 1500 : 500)}`);
      }
    }
  }));
} finally {
  await browser.close();
  void server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`失敗の知らせ: ${measured} 通り、最小 ${worst.ratio.toFixed(2)}:1（${worst.look}）`);
if (REPORT) console.log([...successLooks].sort().join("\n"));
console.log(`settings-fit: ${cases.length - failed.length} / ${cases.length} passed`);
process.exit(failed.length && !REPORT ? 1 : 0);
