// #542: the fullscreen viewer on a phone.
//   V1  a save or share in progress keeps moving on its button (after 0.4 s and after 3.4 s), at full
//       strength, same size and place, and says so to a screen reader; the result ends it at once.
//       With motion reduced, by the system or in the app's own settings, a still mark says the same
//   V2  the file name has the row under the buttons: a usual name is whole, a long one loses its middle
//       and keeps its extension; the photo, the PDF, the players, the note and the comment sheet stay
//       clear of it; hidden with the bars; one row again from 600 px, where a long name is cut the same way
//   V4  comparing two: a short name is whole and the long one alone is cut; two long ones have half the row
//       each; the first letter and the extension of both are always whole
//   V5  the notice of a save says the name the file got: whole, or cut in its middle with two letters or more
//       of its head, "…" and the extension in view; in two lines at most, on every width, language and look,
//       in the app and in a browser. A share gives the file that same name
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
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const { base, stop } = startViewerServer(PUBLIC);
/** Only pictures, so that any two of them can be compared. */
const PAIR_FILES = {
  long: FILES.long, short: "photo.jpg", longEn: FILES.longEn, short2: "絵.png", middle: "before-after.png",
  spoken: "2. 点検のあとに撮り直した写真で、順番と向きをそろえて並べ直したもの（確認済み）", // no extension, though there is a dot
};
const pairs = startViewerServer(PUBLIC, PAIR_FILES);
/** Names of every shape a notice may have to show, and what is added to them. */
const NOTICE_FILES = {
  short: "現場の写真.png", long: FILES.long, longEn: FILES.longEn,
  digits: "2026年度第4四半期_現場点検の報告写真と是正箇所の一覧_確認済み.png",
  noExt: "点検のあとに撮り直した写真で順番と向きをそろえて並べ直したもの（確認済み）",
  number: "北側の外壁と足場の点検写真を一つにまとめた記録 2026.12.24",
  version: "配置図 v1.2",
};
const notices = startViewerServer(PUBLIC, NOTICE_FILES);
const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });

interface Setup { width?: number; height?: number; look?: string; lang?: "ja" | "en"; reduced?: boolean; at?: string; host?: "app" | "browser" }
/** The viewer as the Android app shows it: the bridge only records what is asked. `browser`: one without a
    screen for choosing where to save, whose share sheet only records the file. */
async function withViewer(setup: Setup, run: (page: Page) => Promise<void>): Promise<void> {
  const { width = 360, height = 800, look = "scheme=ink&mode=dark", lang = "ja", reduced = false, at = base, host = "app" } = setup;
  const ctx = await browser.newContext({
    viewport: { width, height }, locale: "ja-JP", hasTouch: true, isMobile: true, serviceWorkers: "block",
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  try {
    await ctx.addInitScript(([code, app]) => {
      localStorage.setItem("swipedeck.lang", code!);
      const w = window as unknown as Record<string, unknown>;
      const asked = (requestId: string, _url = "", name = "") => void Object.assign(w, { __id: requestId, __name: name });
      if (app) w.SwipedeckMedia = { saveMedia: asked, shareMedia: asked };
      else {
        delete w.showSaveFilePicker;
        Object.assign(navigator, { canShare: () => true, share: async (data: { files: File[] }) => asked("", "", data.files[0]!.name) });
      }
    }, [lang, host === "app" ? "1" : ""]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(`${at}/?${look}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await openViewerAt(page);
    await run(page);
  } finally {
    await ctx.close();
  }
}
const answer = (page: Page, status: string, detail = "") =>
  page.evaluate(([s, d]) => {
    const w = window as unknown as { __id: string; __swipedeckMediaCallback: (id: string, status: string, detail: string) => void };
    w.__swipedeckMediaCallback(w.__id, s!, d!);
  }, [status, detail]);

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
/** Each name in the title (or `only` that one, in another box): which of its characters are drawn whole, by the
    boxes that cut them off and their "…". */
const namesDrawn = (page: Page, box = "fsTitle", only?: string) =>
  page.evaluate(([id, one]) => {
    const title = document.getElementById(id!)!;
    const texts: Text[] = [];
    for (const walk = document.createTreeWalker(title, NodeFilter.SHOW_TEXT); walk.nextNode();) texts.push(walk.currentNode as Text);
    const range = document.createRange();
    const widthOf = (e: Element) => (range.selectNodeContents(e), range.getBoundingClientRect().width);
    const pen = document.createElement("canvas").getContext("2d")!;
    pen.font = getComputedStyle(title).font;
    const dots = pen.measureText("…").width;
    const all = title.textContent!;
    const whole = texts.flatMap((node) => Array.from({ length: node.length }, (_, i) => {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      for (let box: Element | null = node.parentElement; box; box = box === title ? null : box.parentElement) {
        const css = getComputedStyle(box), b = box.getBoundingClientRect();
        if (css.overflowX === "visible") continue;
        // Only a box with the text itself in its lines draws the "…".
        const dotted = css.textOverflow === "ellipsis" && !/flex|grid/.test(css.display) && widthOf(box) > b.width + 0.1;
        const end = b.right - (dotted ? dots : 0);
        if (r.left < b.left - 0.3 || r.right > end + 0.3) return false;
      }
      return r.width > 0;
    }));
    const box = title.getBoundingClientRect();
    let at = one ? all.indexOf(one) : 0;
    const lines: number[] = [];
    for (const node of texts) {
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width && !lines.some((y) => Math.abs(y - r.top) < r.height / 2)) lines.push(r.top);
    }
    return {
      all,
      lines: lines.length,
      top: box.top,
      /** Whether everything around the name is whole. */
      around: whole.every((ok, i) => ok || (i >= at && i < at + (one?.length ?? all.length))),
      clear: [...document.querySelectorAll<HTMLElement>("#fsHudTop button")].filter((b) => b.offsetWidth).map((b) => b.getBoundingClientRect())
        .every((b) => b.left >= box.right || b.right <= box.left || b.top >= box.bottom || b.bottom <= box.top),
      onScreen: box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth,
      height: box.height,
      names: (one ? [one] : all.split(" ↔ ")).map((name) => {
        const seen = whole.slice(at, at + name.length);
        const left = at;
        at += name.length + 3;
        const [head, tail] = [seen.indexOf(false), seen.lastIndexOf(false)];
        const place = (i: number) => {
          let n = i;
          for (const node of texts) {
            if (n < node.length) {
              range.setStart(node, n);
              range.setEnd(node, n + 1);
              return range.getBoundingClientRect();
            }
            n -= node.length;
          }
          throw new Error("no such character");
        };
        return { name, whole: head < 0, head: head < 0 ? name.length : head, tail: tail < 0 ? name : name.slice(tail + 1), width: place(left + name.length - 1).right - place(left).left };
      }),
    };
  }, [box, only]);
type Drawn = Awaited<ReturnType<typeof namesDrawn>>["names"][number];
/** Whole, or cut in its middle only: the first letter and the end with the extension are there. */
function checkName(drawn: Drawn, whole: boolean, tag: string): void {
  const said = `${tag} ${JSON.stringify(drawn)}`;
  assert.equal(drawn.whole, whole, `${said}: 省かれ方`);
  assert.ok(drawn.head >= 1, `${said}: 頭の文字が欠ける`);
  assert.ok(drawn.tail.length >= 4 && drawn.tail.endsWith(/\.[a-z]+$/.exec(drawn.name)?.[0] ?? ""), `${said}: 終わりが欠ける`);
}
for (const [width, height] of [[600, 900], [768, 1024], [800, 360], [1024, 768]] as const)
  add(`V2 ${width}x${height}: 1 段のまま、長い名前は真ん中を省く`, () => withViewer({ width, height }, async (page) => {
    for (const key of ["photo", "long", "longEn"] as const) {
      await goTo(page, key);
      const row = await page.evaluate(() => {
        const t = document.getElementById("fsTitle")!.getBoundingClientRect(), c = document.getElementById("fsClose")!.getBoundingClientRect();
        return { middle: Math.abs(t.top + t.height / 2 - c.top - c.height / 2), left: t.right <= c.left, one: t.height < 24, text: document.getElementById("fsTitle")!.textContent };
      });
      assert.ok(row.middle < 1 && row.left && row.one, JSON.stringify(row));
      assert.equal(row.text, FILES[key]);
      const drawn = await namesDrawn(page);
      assert.deepEqual([drawn.clear, drawn.onScreen], [true, true], key);
      checkName(drawn.names[0]!, key === "photo" || width === 1024, key);
    }
  }));
add("V2 点のある、拡張子の無い長い名前も、真ん中を省く", async () => {
  for (const [width, height] of [[360, 800], [768, 1024]] as const)
    await withViewer({ width, height, at: pairs.base }, async (page) => {
      await page.locator(`[data-testid=fs-thumb-${Object.keys(PAIR_FILES).indexOf("spoken")}]`).evaluate((b) => (b as HTMLElement).click());
      await sleep(150);
      checkName((await namesDrawn(page)).names[0]!, false, `${width}`);
    });
});

// ---- V4 ---------------------------------------------------------------------------------------
type PairKey = keyof typeof PAIR_FILES;
const PAIRS: Array<[PairKey, PairKey]> = [["long", "short"], ["short", "long"], ["long", "longEn"], ["longEn", "long"], ["short", "short2"], ["middle", "long"], ["longEn", "middle"]];
for (const [width, height] of [[360, 800], [412, 915], [600, 900], [640, 360], [768, 1024], [800, 360], [1440, 900]] as const)
  for (const lang of ["ja", "en"] as const)
    add(`V4 ${width}x${height} ${lang}: 比べる 2 つの名前`, () => withViewer({ width, height, lang, at: pairs.base }, async (page) => {
      await page.locator("#fsCompare").evaluate((b) => (b as HTMLElement).click());
      await page.waitForSelector("[data-testid=fs-compare-shell]");
      for (const pair of PAIRS) {
        for (const [i, side] of (["before", "after"] as const).entries())
          await page.selectOption(`[data-testid=fs-compare-select-${side}]`, String(Object.keys(PAIR_FILES).indexOf(pair[i]!)));
        await sleep(60);
        const drawn = await namesDrawn(page);
        const tag = `${pair.join(" ↔ ")}`;
        assert.deepEqual(drawn.names.map((n) => n.name), pair.map((k) => PAIR_FILES[k]), tag);
        assert.deepEqual([drawn.clear, drawn.onScreen, drawn.height < 24], [true, true, true], tag);
        const long = (k: PairKey) => k === "long" || k === "longEn";
        for (const [i, k] of pair.entries()) if (!long(k) || width < 1000) checkName(drawn.names[i]!, !long(k), tag);
        // Two long names: half each, unless one of them is through before that.
        const [a, b] = drawn.names as [Drawn, Drawn];
        if (pair.every(long) && !a.whole && !b.whole) assert.ok(Math.abs(a.width - b.width) < 2, `${tag}: 半分ずつでない ${a.width} / ${b.width}`);
        for (const n of [a, b]) checkName(n, n.whole, tag);
      }
      const row = await nameRow(page);
      assert.deepEqual([row.below || width >= 600, row.hit], [true, []], JSON.stringify(row));
    }));

// ---- V5 ---------------------------------------------------------------------------------------
for (const host of ["browser", "app"] as const)
  for (const look of ["scheme=ink&mode=dark", ...RETRO])
    for (const lang of ["ja", "en"] as const)
      add(`V5 ${host} ${look} ${lang}: 知らせの中の名前`, () => withViewer({ look, lang, at: notices.base, host }, async (page) => {
        const wrong: string[] = [];
        // A notice stays until the next one: a busy machine may take longer to look at it than it is up.
        await page.evaluate(() => {
          const wait = window.setTimeout;
          window.setTimeout = ((fn: () => void, ms?: number) => (ms === 2200 ? 0 : wait(fn, ms))) as typeof wait;
        });
        for (const width of [360, 375, 412, 768, 1440]) {
          await page.setViewportSize({ width, height: 800 });
          for (const [i, [key, name]] of Object.entries(NOTICE_FILES).entries()) {
            const given = name.endsWith(".png") || name.endsWith(".jpeg") ? name : `${name}.png`;
            await page.locator(`[data-testid=fs-thumb-${i}]`).evaluate((b) => (b as HTMLElement).click());
            for (const kind of ["save", "share"] as const) {
              const tag = `${width} ${key} ${kind}`;
              const sel = kind === "save" ? "#fsDownload" : "#fsShare";
              await page.evaluate(() => { document.getElementById("copyToast")!.hidden = true; });
              await page.locator(sel).evaluate((b) => (b as HTMLElement).click());
              if (host === "app") await answer(page, kind === "save" ? "saved" : "shared", given);
              await page.waitForSelector("#copyToast", { state: "visible" });
              const words = (await page.textContent("#copyToast"))!;
              const told = kind === "save" ? /[（(](.+)[）)]$/.exec(words)![1]! : words;
              const drawn = await namesDrawn(page, "copyToast", told);
              const [seen] = drawn.names as [Drawn];
              try {
                if (kind === "save") assert.equal(told, given);
                if (kind === "share" || host === "app") assert.equal(await page.evaluate(() => (window as unknown as { __name: string }).__name), given);
                assert.deepEqual([drawn.onScreen, drawn.around, drawn.lines <= 2], [true, true, true], JSON.stringify(drawn));
                if (kind === "share" || key === "short" || key === "version") assert.ok(seen.whole && (kind === "save" || drawn.lines === 1), JSON.stringify(drawn));
                else {
                  checkName(seen, seen.whole, tag);
                  assert.ok(seen.head >= 2, `頭が ${seen.head} 文字`);
                }
                const title = await page.locator("#fsTitle").boundingBox();
                assert.ok(drawn.top >= title!.y + title!.height, "名前の行に重なる");
              } catch (e) {
                wrong.push(`${tag}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 160)}`);
              }
            }
          }
        }
        assert.deepEqual(wrong, [], `${wrong.length} 件: ${wrong.join(" ／ ")}`);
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
  pairs.stop();
  notices.stop();
}
console.log(`viewer-phone: ${chosen.length - failed} / ${chosen.length} passed`);
process.exit(failed && !REPORT ? 1 : 0);
