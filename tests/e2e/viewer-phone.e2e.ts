// #542: the fullscreen viewer on a phone.
//   V1  a save or share in progress keeps moving on its button (after 0.4 s and after 3.4 s), at full
//       strength, same size and place, and says so to a screen reader; the result ends it at once.
//       With motion reduced, by the system or in the app's own settings, a still mark says the same
//   V2  the file name has the row under the buttons: a usual name is whole, a long one loses its middle
//       and keeps its extension; the photo, the PDF, the players, the note and the comment sheet stay
//       clear of it; hidden with the bars; one row again from 600 px
//   V3  the row of small pictures moves until the one reached by Tab or by a swipe is in, ring included
// SWIPEDECK_REPORT=1 lists every case without failing (used on old builds, with SWIPEDECK_PUBLIC).

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { decode, differs, type Pixels } from "./pixels";
import { FILES, goTo, indexOf, openViewerAt, startViewerServer, type FileKey } from "./viewer-fixture";

const PUBLIC = process.env.SWIPEDECK_PUBLIC || join(resolve(import.meta.dir, "../.."), "public");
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
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME to your Chrome/Chromium executable.");

const { base, stop } = startViewerServer(PUBLIC);
const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });

interface Setup { width?: number; height?: number; look?: string; lang?: "ja" | "en"; reduced?: boolean }
/** The viewer as the Android app shows it: the bridge only records what is asked. */
async function withViewer(setup: Setup, run: (page: Page) => Promise<void>): Promise<void> {
  const { width = 360, height = 800, look = "scheme=ink&mode=dark", lang = "ja", reduced = false } = setup;
  const ctx = await browser.newContext({
    viewport: { width, height }, locale: "ja-JP", hasTouch: true, isMobile: true, serviceWorkers: "block",
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  try {
    await ctx.addInitScript((code) => {
      localStorage.setItem("swipedeck.lang", code);
      const asked = (requestId: string) => void ((window as unknown as { __id: string }).__id = requestId);
      (window as unknown as Record<string, unknown>).SwipedeckMedia = { saveMedia: asked, shareMedia: asked };
    }, lang);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(`${base}/?${look}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await openViewerAt(page);
    await run(page);
  } finally {
    await ctx.close();
  }
}
const answer = (page: Page, status: string) =>
  page.evaluate((s) => {
    const w = window as unknown as { __id: string; __swipedeckMediaCallback: (id: string, status: string, detail: string) => void };
    w.__swipedeckMediaCallback(w.__id, s, "");
  }, status);

const cases: Array<[string, () => Promise<void>]> = [];
const add = (name: string, run: () => Promise<void>) => cases.push([name, run]);

// ---- V1 ---------------------------------------------------------------------------------------
const picture = async (page: Page, sel: string) => decode(await page.locator(sel).screenshot());
function changed(a: Pixels, b: Pixels, fromRow = 0): number {
  let n = 0;
  for (let y = fromRow; y < a.h; y++) for (let x = 0; x < a.w; x++) if (differs(a, b, x, y)) n++;
  return n;
}
/** Whether the button's picture changes within a little over one step of the slowest mark. A mark that turns
    changes 150 pixels or more; a busy machine may draw the edges of the still icon anew (about 30). */
async function moves(page: Page, sel: string): Promise<boolean> {
  const first = await picture(page, sel);
  await sleep(330);
  return changed(first, await picture(page, sel)) > 60;
}
const buttonLook = (page: Page, sel: string) =>
  page.locator(sel).evaluate((b) => {
    const r = b.getBoundingClientRect(), icon = b.querySelector("svg")!.getBoundingClientRect(), mark = getComputedStyle(b, "::after");
    return {
      box: [r.x, r.y, r.width, r.height, icon.x, icon.y, icon.width].map(Math.round).join(),
      opacity: Number(getComputedStyle(b).opacity) * Number(getComputedStyle(b.querySelector("svg")!).opacity),
      mark: mark.content !== "none" && mark.content !== "normal",
      radius: mark.borderTopLeftRadius,
      label: b.getAttribute("aria-label"),
    };
  });
const RETRO = ["theme=eight", "theme=terminal"];
const BUTTONS = [
  { sel: "#fsDownload", ja: ["ファイルを保存", "ファイルを保存（処理中）"], en: ["Save file", "Save file (in progress)"] },
  { sel: "#fsShare", ja: ["共有", "共有（処理中）"], en: ["Share", "Share (in progress)"] },
];
for (const { sel, ...words } of BUTTONS)
  for (const [look, lang] of [["scheme=ink&mode=dark", "ja"], ["scheme=ink&mode=light", "en"], ["theme=eight", "ja"], ["theme=terminal", "ja"]] as const)
    add(`V1 ${sel} ${look} ${lang}: 動き続けて、結果で止まる`, () => withViewer({ look, lang }, async (page) => {
      const before = await buttonLook(page, sel);
      assert.equal(before.label, words[lang][0]);
      assert.equal(await moves(page, sel), false, "押す前は止まっている");
      await page.tap(sel);
      const start = Date.now();
      await sleep(400);
      assert.equal(await moves(page, sel), true, "0.4 秒後に動いていない");
      const busy = await buttonLook(page, sel);
      assert.deepEqual([busy.box, busy.opacity, busy.mark, busy.label], [before.box, 1, true, words[lang][1]]);
      if (RETRO.includes(look)) assert.equal(busy.radius, "0px");
      await sleep(3400 - (Date.now() - start));
      assert.equal(await moves(page, sel), true, "3.4 秒後に動いていない");
      await answer(page, "failed");
      const after = await buttonLook(page, sel);
      assert.deepEqual([after.box, after.mark, after.label], [before.box, false, words[lang][0]]);
      await page.locator(sel).evaluate((b) => (b as HTMLElement).blur());
      assert.equal(await moves(page, sel), false, "結果のあとも動いている");
    }));
for (const { sel, ja } of BUTTONS)
  for (const how of ["端末の設定", "アプリの設定"])
    for (const look of ["scheme=ink&mode=dark", ...RETRO])
      add(`V1 ${sel} ${look} 動きを減らす（${how}）: 止まった印`, () => withViewer({ look, reduced: how === "端末の設定" }, async (page) => {
        if (how === "アプリの設定") await page.evaluate(() => { document.body.dataset.userMotion = "off"; });
        const idle = await picture(page, sel);
        await page.locator(sel).evaluate((b) => (b as HTMLElement).click());
        await page.locator(sel).evaluate((b) => (b as HTMLElement).blur());
        await sleep(400);
        const busy = await buttonLook(page, sel);
        assert.deepEqual([busy.opacity, busy.mark, busy.label], [1, true, ja[1]]);
        assert.ok(changed(idle, await picture(page, sel), 32) > 10, "アイコンの下に印が見えない");
        assert.equal(await moves(page, sel), false, "回っている");
        assert.equal(await page.locator(sel).evaluate((b) => b.getAnimations({ subtree: true }).length), 0);
      }));

// ---- V2 ---------------------------------------------------------------------------------------
/** The name as drawn, and everything else on the screen that must stay clear of it. */
const nameRow = (page: Page) =>
  page.evaluate(() => {
    const title = document.getElementById("fsTitle")!;
    const box = title.getBoundingClientRect();
    const parts = [...title.querySelectorAll<HTMLElement>("span")];
    const range = document.createRange();
    const drawn = (e: Element) => (range.selectNodeContents(e), range.getBoundingClientRect());
    const cut = parts.some((p) => p.scrollWidth > p.clientWidth + 1 && getComputedStyle(p).overflow === "hidden");
    const tail = parts.length ? drawn(parts.at(-1)!) : drawn(title);
    const buttons = [...document.querySelectorAll<HTMLElement>("#fsHudTop button")].filter((b) => b.offsetWidth).map((b) => b.getBoundingClientRect());
    const others = ["#fsPdfBar", "#fsNavRow", ".mv-controls", ".au-panel", ".fs-pdf-fallback", ".fs-pdf-page-img", ".cmp-slider", ".fs-video", "#copyToast:not([hidden])", ".fs-frame > img", ".fs-frame > svg"]
      .flatMap((sel) => [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => e.checkVisibility()).map((e) => {
        const r = e.getBoundingClientRect(), pad = parseFloat(getComputedStyle(e).paddingTop) || 0;
        return { sel, top: r.top + pad, bottom: r.bottom };
      }));
    return {
      text: title.textContent,
      cut,
      tailIn: tail.right <= box.right + 0.6 && tail.width > 0,
      inside: box.left >= 0 && box.right <= innerWidth,
      width: box.width,
      below: buttons.every((b) => b.bottom <= box.top + 0.6),
      buttonsRight: Math.max(...buttons.map((b) => b.right)),
      buttons44: buttons.every((b) => b.width === 44 && b.height === 44 && b.top === buttons[0]!.top),
      hit: others.filter((o) => o.top < box.bottom - 0.6 && o.bottom > box.top + 0.6).map((o) => o.sel),
      seen: others.length,
    };
  });
for (const width of [360, 375, 412])
  for (const lang of ["ja", "en"] as const)
    add(`V2 ${width}px ${lang}: 名前の行`, () => withViewer({ width, height: width === 412 ? 915 : 800, lang }, async (page) => {
      const see = async (key: FileKey, how = "") => {
        const row = await nameRow(page);
        const tag = `${FILES[key]} ${how}`;
        assert.equal(row.text, FILES[key], tag);
        assert.deepEqual([row.below, row.inside, row.tailIn, row.buttons44, row.hit], [true, true, true, true, []], `${tag} ${JSON.stringify(row)}`);
        assert.ok(row.width >= width - 24, `${tag}: 幅 ${row.width}`);
        assert.ok(row.buttonsRight >= width - 14, `${tag}: ボタンが右端にない ${row.buttonsRight}`);
        assert.ok(row.seen >= 2, `${tag}: 見る物が無い`);
        assert.equal(row.cut, key === "long" || key === "longEn", `${tag}: 省かれ方`);
      };
      for (const key of Object.keys(FILES) as FileKey[]) {
        await goTo(page, key);
        await see(key);
      }
      // The notice sits under the row.
      await goTo(page, "long");
      await page.tap("#fsDownload");
      await answer(page, "failed");
      await page.waitForSelector("#copyToast", { state: "visible" });
      await sleep(350);
      await see("long", "知らせ");
      // Turned by 90 degrees, and back.
      for (const key of ["photo", "video"] as const) {
        await goTo(page, key);
        for (const turn of [1, 2]) {
          await page.locator("#fsRotate").evaluate((b) => (b as HTMLElement).click());
          await sleep(420);
          await see(key, `回転 ${turn}`);
        }
      }
      // The comment sheet comes up over the bottom only.
      await page.tap("#fsComment");
      await page.waitForSelector("#drawer", { state: "visible" });
      await sleep(500);
      const [row, sheet] = [await page.locator("#fsTitle").boundingBox(), await page.locator("#drawer").boundingBox()];
      assert.ok(sheet!.y >= row!.y + row!.height, "コメントの画面が名前に重なる");
      await page.locator("#drawerClose").evaluate((b) => (b as HTMLElement).click());
      // The bars hidden: the name goes with them.
      await page.locator("#fsHudToggle").evaluate((b) => (b as HTMLElement).click());
      await sleep(350);
      assert.equal(await page.locator("#fsHudTop").evaluate((e) => getComputedStyle(e).opacity), "0");
    }));
add("V2 比べる 2 つの名前: どちらも拡張子が残る", () => withViewer({}, async (page) => {
  await goTo(page, "long");
  await page.locator("#fsCompare").evaluate((b) => (b as HTMLElement).click());
  await page.waitForSelector("[data-testid=fs-compare-shell]");
  await sleep(200);
  const row = await nameRow(page);
  assert.match(row.text!, / ↔ /);
  assert.deepEqual([row.below, row.tailIn, row.hit], [true, true, []], JSON.stringify(row));
}));
for (const [width, height] of [[800, 360], [600, 900], [1024, 768]] as const)
  add(`V2 ${width}x${height}: 1 段のまま`, () => withViewer({ width, height }, async (page) => {
    for (const key of ["photo", "long"] as const) {
      await goTo(page, key);
      const row = await page.evaluate(() => {
        const t = document.getElementById("fsTitle")!.getBoundingClientRect(), c = document.getElementById("fsClose")!.getBoundingClientRect();
        return { middle: Math.abs(t.top + t.height / 2 - c.top - c.height / 2), left: t.right <= c.left, one: t.height < 24, text: document.getElementById("fsTitle")!.textContent };
      });
      assert.ok(row.middle < 1 && row.left && row.one, JSON.stringify(row));
      assert.equal(row.text, FILES[key]);
    }
  }));

// ---- V3 ---------------------------------------------------------------------------------------
/** How far the thumbnail with its ring reaches past the row's edges. */
const outside = (page: Page, i: number) =>
  page.evaluate((n) => {
    const strip = document.getElementById("fsStrip")!.getBoundingClientRect(), t = document.querySelector(`[data-testid=fs-thumb-${n}]`)!.getBoundingClientRect();
    return Math.max(strip.left - (t.left - 4), t.right + 4 - strip.right, 0);
  }, i);
const COUNT = Object.keys(FILES).length;
for (const width of [360, 375, 412])
  add(`V3 ${width}px: Tab とスワイプで移った先が全部見える`, () => withViewer({ width }, async (page) => {
    await page.locator("[data-testid=fs-thumb-0]").evaluate((b) => (b as HTMLElement).focus({ focusVisible: true } as FocusOptions));
    for (let i = 0; i < COUNT; i++) {
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-testid")), `fs-thumb-${i}`);
      assert.ok((await outside(page, i)) <= 0.6, `Tab ${i + 1}: ${await outside(page, i)}px 出ている`);
      if (i < COUNT - 1) await page.keyboard.press("Tab");
    }
    for (let i = COUNT - 1; i >= 0; i--) {
      assert.ok((await outside(page, i)) <= 0.6, `Shift+Tab ${i + 1}: ${await outside(page, i)}px 出ている`);
      if (i) await page.keyboard.press("Shift+Tab");
    }
    // By swipes, up to the PDF (there a swipe turns its pages).
    await goTo(page, "photo2");
    const cdp = await page.context().newCDPSession(page);
    for (let i = indexOf("photo2"); i <= indexOf("longEn"); i++) {
      await page.waitForFunction((n) => document.getElementById("fs")!.dataset.index === String(n), i);
      await sleep(600);
      assert.ok((await outside(page, i)) <= 0.6, `スワイプ ${i + 1}: ${await outside(page, i)}px 出ている`);
      const y = 400;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: width - 60, y }] });
      for (let x = width - 90; x >= 60; x -= 30) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
        await sleep(12);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  }));

const only = new RegExp(process.env.SWIPEDECK_ONLY || ".");
const chosen = cases.filter(([name]) => only.test(name));
let failed = 0;
try {
  const queue = [...chosen];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      try {
        await run();
        console.log(`  ✓ ${name}`);
      } catch (e) {
        failed++;
        console.log(`  ✗ ${name}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 700)}`);
      }
    }
  }));
} finally {
  await browser.close();
  stop();
}
console.log(`viewer-phone: ${chosen.length - failed} / ${chosen.length} passed`);
process.exit(failed && !REPORT ? 1 : 0);
