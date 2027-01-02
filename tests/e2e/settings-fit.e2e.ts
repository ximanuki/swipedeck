// #542: the settings sheet and the fullscreen viewer, measured at 412×915 and 1440×900.
//   F1  Tab: the focus ring of every settings row is whole (inside the list that clips it)
//   F2  8-Bit / Terminal: square corners on every control and list of the sheet
//   F3  44×44 px to press for Standard の配色, ライト / ダーク and the viewer's thumbnails, at the
//       drawn size of before, and no neighbour loses a part of its own drawing
//   F4  the version line breaks after the "·" only: "Web版 <number>" stays together at 300 px
//   F5  the same gap above and below 「アプリの通知設定を開く」
//   F6  a failed save / share reads at 4.5:1 or better on every theme and colour set, and the success
//       notice keeps its look
//   F7  the 用語辞書 row counts the saved glossary only, never the words of the card on screen
//   I1–I8 (#817) buttons with a glyph and no words: 44×44 px, one glyph and the right name through a change of
//       language and the way back to settings, copying (worked, pressed again, failed), the viewer's rotation,
//       square lines on 8-Bit / Terminal, no movement and no leftover hover, and what took over from the removed ones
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

async function withPage(viewport: { width: number; height: number }, look: string, app: boolean, run: (page: Page) => Promise<void>, origin = base): Promise<void> {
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
    await page.goto(`${origin}/?${look}`, { waitUntil: "load" });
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
  "#settingsThemes", "[data-studio=visual]", "[data-studio=type]", "[data-studio=layout]",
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
      ["Standard の配色", "#colorTools > summary", 0, 40],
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

// ---- F7 ---------------------------------------------------------------------------------------
add("F7 用語辞書の件数", async () => {
  // Its own server: the word added here must not reach the glossary the other cases share.
  const own = startServer({ host: "127.0.0.1", port: 0, demoMode: true, publicDir: join(ROOT, "public"), allowedHosts: buildAllowedHosts("127.0.0.1,localhost"), log: () => {} }).server;
  try {
    await withPage(PHONE, DARK, false, async (page) => {
      const row = () => page.textContent("#settingsLexCount");
      const closeSettings = async () => {
        await tapEl(page, "#settingsClose");
        await page.waitForFunction(() => document.getElementById("settingsBackdrop")!.hidden);
      };
      const openGlossary = async () => {
        await tapEl(page, "#settingsOpenLexicon");
        await page.waitForSelector("#lexBackdrop", { state: "visible" });
      };
      const closeGlossary = async () => {
        await tapEl(page, "#lexClose");
        await page.waitForSelector("#lexBackdrop", { state: "hidden" });
      };
      const saved = () => page.evaluate(async () => (await (await fetch("/api/lexicon")).json()).entries.length as number);
      /** The card on screen and how many words it explains. */
      const card = () => page.evaluate(() => [document.getElementById("card")!.dataset.cardId!, document.querySelectorAll("#card [data-testid=card-terms] .term").length] as const);
      const nextCard = async () => {
        const [id] = await card();
        await tapEl(page, "[data-testid=card-in-next-btn]");
        await page.waitForFunction((was) => document.getElementById("card")!.dataset.cardId !== was, id);
        await sleep(90);
      };
      /** Opens the settings on each of the next cards and reads the row. */
      const acrossCards = async (words: string) => {
        const terms = new Set<number>();
        for (let i = 0; i < 6; i++) {
          const [id, n] = await card();
          terms.add(n);
          await openSettings(page);
          assert.equal(await row(), words, `${id} (${n} terms on the card)`);
          await closeSettings();
          await nextCard();
        }
        assert(terms.has(0) && terms.has(3), `cards with and without words: ${[...terms]}`);
      };

      assert.equal(await saved(), 0);
      assert.equal((await card())[1], 3);
      await openSettings(page);
      assert.equal(await row(), "0語");
      await language(page, "en");
      assert.equal(await row(), "0 terms");
      await language(page, "ja");
      await openGlossary();
      assert.deepEqual([await page.locator("#lexBody .lex-row").count(), await page.locator("#lexBody .lex-empty").count()], [0, 2]);
      await closeGlossary();
      await closeSettings();
      await acrossCards("0語");

      await openSettings(page);
      await openGlossary();
      await page.fill("#lexWord", "Zzqxword");
      await tapEl(page, "#lexAdd");
      await page.waitForFunction(() => document.querySelectorAll("#lexBody .lex-row").length === 1);
      await closeGlossary();
      assert.equal(await row(), "1語");
      await language(page, "en");
      assert.equal(await row(), "1 terms");
      await language(page, "ja");
      assert.equal(await saved(), 1);
      await closeSettings();
      await acrossCards("1語");
    }, `http://127.0.0.1:${own.port}`);
  } finally {
    void own.stop(true);
  }
});

// ---- I: glyphs without words (#817) -----------------------------------------------------------
const CLOSERS = { drawerClose: ["閉じる", "閉じる", "Close", "Close"], clarifyClose: ["閉じる", "閉じる", "Close", "Close"],
  origClose: ["原文を閉じる", "閉じる", "Close original", "Close"], historyClose: ["回答履歴を閉じる", "閉じる", "Close answer history", "Close"],
  lexClose: ["辞書を閉じる", "閉じる", "Close lexicon", "Close"] } as const;
/** Name, title, glyph count, leftover words and drawn path of every button that shows only a glyph. */
const glyphs = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".icon-only")].map((e) => ({
  id: e.id || e.dataset.testid!, aria: e.getAttribute("aria-label"), title: e.title, svgs: e.querySelectorAll("svg").length, words: e.textContent!.trim(),
  d: [...e.querySelectorAll("svg *")].map((p) => p.getAttribute("d")).join(),
})));
const language = async (page: Page, lang: "ja" | "en") => {
  await page.evaluate((l) => document.querySelector<HTMLElement>(`[data-lang-opt="${l}"]`)!.click(), lang);
  await page.waitForFunction((l) => document.documentElement.lang.startsWith(l), lang);
};
const opener = { drawerClose: "[data-testid=dock-comment-btn]", clarifyClose: "[data-testid=open-clarify-btn]", lexClose: "#openLexicon" } as const;
const tapEl = (page: Page, selector: string) => page.locator(selector).first().evaluate((e) => (e as HTMLElement).click());

for (const width of [390, 412, 1440]) add(`I1 ${width} 閉じる：押せる広さと名前`, () => withPage({ width, height: width < 900 ? 844 : 900 }, DARK, false, async (page) => {
  const bad: string[] = [];
  const open: Record<string, () => Promise<void>> = {
    drawerClose: () => tapEl(page, opener.drawerClose), clarifyClose: () => tapEl(page, opener.clarifyClose), lexClose: () => tapEl(page, opener.lexClose),
    historyClose: () => tapEl(page, width < 900 ? "#mobileHistory" : "#openHistory, #qzHistory, #mobileHistory"),
    origClose: () => page.evaluate(() => { const b = document.getElementById("origBackdrop")!; b.hidden = false; }),
  };
  for (const id of Object.keys(CLOSERS) as Array<keyof typeof CLOSERS>) {
    await open[id]!();
    await page.waitForSelector(`#${id}`, { state: "visible" });
    await page.locator(`#${id}`).evaluate((e) => Promise.all(e.closest("section, div[role=dialog], .drawer, .dr-sheet, .sheet")?.getAnimations().map((a) => a.finished) ?? []));
    await sleep(60);
    const size = id === "clarifyClose" ? 52 : 44;
    const hit = await hitSize(page, `#${id}`);
    if (hit.drawnW !== size || hit.drawnH !== size || hit.w < size - 1 || hit.h < size - 1) bad.push(`${id}: ${JSON.stringify(hit)}`);
    bad.push(...(await stolen(page, `#${id}`)));
    // 2px ring for the keyboard, here as everywhere.
    await page.focus(`#${id}`);
    await page.keyboard.press("Shift");
    const ring = await page.locator(`#${id}`).evaluate((e) => getComputedStyle(e).outlineStyle);
    if (ring === "none") bad.push(`${id}: no focus ring`);
    if (id === "origClose") await page.evaluate(() => { document.getElementById("origBackdrop")!.hidden = true; });
    else await tapEl(page, `#${id}`);
    await page.waitForSelector(`#${id}`, { state: "hidden" });
  }
  assert.deepEqual(bad, []);
}));

add("I2 日英を往復しても図形は1つ、名前は正しい", () => withPage(PHONE, DARK, false, async (page) => {
  const before = await glyphs(page);
  await language(page, "en");
  const en = await glyphs(page);
  await language(page, "ja");
  assert.deepEqual(await glyphs(page), before);
  for (const list of [before, en]) for (const b of list) assert(b.svgs === 1 && !b.words && b.title, JSON.stringify(b));
  for (const [id, [aria, title, ariaEn, titleEn]] of Object.entries(CLOSERS)) {
    assert.deepEqual([before, en].map((l) => l.find((b) => b.id === id)!).flatMap((b) => [b.aria, b.title]), [aria, title, ariaEn, titleEn]);
  }
  assert.deepEqual(en.map((b) => b.d), before.map((b) => b.d));
  const copy = (list: typeof en) => list.filter((b) => b.id.startsWith("mcp-copy") || b.id.startsWith("qr")).map((b) => `${b.aria} / ${b.title}`);
  assert.deepEqual(copy(before), ["接続 URL（オリジンのみ）をコピー / コピー", "体験デモ URL（同じ Wi-Fi 専用）をコピー / コピー", "Claude Code 実行許可フック（swipeduck hook claude）をコピー / コピー",
    "HTTP MCP エンドポイントをコピー / コピー", "ローカル Mac（stdio MCP）をコピー / コピー", "リモート HTTP MCP（JSON）をコピー / コピー"]);
  assert.deepEqual(copy(en), ["Copy Connection URL (origin only) / Copy", "Copy Guest demo URL (same Wi-Fi only) / Copy", "Copy Claude Code approval hook (swipeduck hook claude) / Copy",
    "Copy HTTP MCP endpoint / Copy", "Copy Local Mac (stdio MCP) / Copy", "Copy Remote HTTP MCP (JSON) / Copy"]);
}));

for (const [size, viewport] of [["390", { width: 390, height: 844 }], ["1440", DESK]] as const) add(`I3 ${size} 設定との往復`, () => withPage(viewport, DARK, false, async (page) => {
  const close = "#lexClose";
  const plain = (await glyphs(page)).find((b) => b.id === "lexClose");
  for (const lang of ["ja", "en"] as const) {
    await language(page, lang);
    const words = lang === "ja" ? "設定に戻る" : "Back to settings";
    for (let i = 0; i < 2; i++) {
      await openSettings(page);
      await tapEl(page, "#settingsSheet .st-item-btn:has(#settingsLexCount)");
      await page.waitForSelector(close, { state: "visible" });
      const now = await page.locator(close).evaluate((e) => ({ text: (e as HTMLElement).innerText, aria: e.getAttribute("aria-label"), title: e.getAttribute("title"), d: e.querySelector("path")!.getAttribute("d"), svgs: e.querySelectorAll("svg").length, h: e.getBoundingClientRect().height, lines: e.scrollWidth <= e.clientWidth }));
      assert.deepEqual({ ...now, title: now.title || null, h: now.h >= 44 }, { text: words, aria: words, title: null, d: "M19.5 12H4.8M10.8 6l-6 6 6 6", svgs: 1, h: true, lines: true });
      await page.click(close);
      await page.waitForSelector(close, { state: "hidden" });
      // Settings is still open underneath; pressed by its own button, so no key can arrive while the sheet is leaving.
      await tapEl(page, "#settingsClose");
      await page.waitForFunction(() => document.getElementById("settingsBackdrop")!.hidden);
    }
    if (lang === "en") await language(page, "ja");
    await tapEl(page, "#openLexicon");
    await page.waitForSelector(close, { state: "visible" });
    assert.deepEqual((await glyphs(page)).find((b) => b.id === "lexClose"), plain);
    await page.click(close);
    await page.waitForSelector(close, { state: "hidden" });
  }
}));

for (const [size, viewport] of [["390", { width: 390, height: 844 }], ["1440", DESK]] as const) add(`I4 ${size} コピー`, () => withPage(viewport, DARK, false, async (page) => {
  await page.evaluate(() => {
    const w = window as unknown as { copied: string[]; refuse: boolean };
    w.copied = [];
    w.refuse = false;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => { if (w.refuse) throw new Error("refused"); w.copied.push(s); } } });
    document.execCommand = () => false;
  });
  await openSettings(page);
  await page.evaluate(() => { for (const id of ["settingsMcpGuide", "settingsQrGuide"]) (document.getElementById(id) as HTMLDetailsElement).open = true; });
  await sleep(200);
  const CHECK = "M5 12.5l4.6 4.6L19 7.4";
  const bad: string[] = [];
  for (const id of ["mcp-copy-claude-hook", "mcp-copy-endpoint", "mcp-copy-doctor", "mcp-copy-json", "qr-copy-url"]) {
    const btn = `[data-testid=${id}]`;
    const hit = await hitSize(page, btn);
    if (hit.w < 43.5 || hit.h < 43.5) bad.push(`${id}: ${hit.w}×${hit.h}`);
    const look = () => page.locator(btn).evaluate((e) => ({ d: e.querySelector("path")!.getAttribute("d"), svgs: e.querySelectorAll("svg").length, aria: e.getAttribute("aria-label"), words: e.textContent!.trim() }));
    const before = await look();
    await page.evaluate(() => { (window as any).copied = []; document.getElementById("copyToast")?.remove(); });
    // Pressed three times in a row: still one check, and the glyph of before once it is over.
    for (let i = 0; i < 3; i++) { await tapEl(page, btn); await sleep(60); }
    assert.deepEqual(await look(), { ...before, d: CHECK });
    assert.equal(await page.textContent("#copyToast"), "コピーしました");
    const copied = await page.evaluate(() => (window as any).copied as string[]);
    if (copied.length !== 3 || !copied[0]) bad.push(`${id}: copied ${JSON.stringify(copied)}`);
    await page.waitForFunction(([b, d]) => document.querySelector(`${b} path`)!.getAttribute("d") === d, [btn, before.d] as const, { timeout: 3000 });
    assert.deepEqual(await look(), before);
    await page.evaluate(() => { (window as any).refuse = true; });
    await tapEl(page, btn);
    await page.waitForFunction(() => document.getElementById("copyToast")?.textContent === "コピーできませんでした");
    assert.deepEqual(await look(), before);
    await page.evaluate(() => { (window as any).refuse = false; });
  }
  await language(page, "en");
  await tapEl(page, "[data-testid=mcp-copy-endpoint]");
  await page.waitForFunction(() => document.getElementById("copyToast")?.textContent === "Copied");
  await page.evaluate(() => { (window as any).refuse = true; });
  await tapEl(page, "[data-testid=mcp-copy-endpoint]");
  await page.waitForFunction(() => document.getElementById("copyToast")?.textContent === "Could not copy");
  assert.deepEqual(bad, []);
}));

const openPictures = async (page: Page) => {
  for (let i = 0; i < 6 && (await page.getAttribute("#card", "data-card-id")) !== "sandbox:design-103-v2"; i++) {
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(90);
  }
  await tapEl(page, "[data-testid=card-media-open-0]");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
  await sleep(200);
};
add("I5 縦横切替", () => withPage({ width: 390, height: 844 }, DARK, false, async (page) => {
  await openPictures(page);
  const look = () => page.evaluate(() => {
    const b = document.getElementById("fsRotate")!;
    const r = b.getBoundingClientRect();
    return [b.getAttribute("aria-label"), b.getAttribute("aria-pressed"), b.title, b.querySelectorAll("svg").length, b.textContent!.trim(), document.getElementById("fs")!.dataset.rotated, Math.min(r.width, r.height) >= 44];
  });
  const upright = ["縦横切替（いま 正立）", "false", "縦横切替", 1, "", "false", true];
  const turned = ["縦横切替（いま 90° 回転）", "true", "縦横切替", 1, "", "true", true];
  assert.deepEqual(await look(), upright);
  await tapEl(page, "#fsRotate");
  assert.deepEqual(await look(), turned);
  await language(page, "en");
  assert.deepEqual((await look()).slice(0, 3), ["Rotate (currently 90°)", "true", "Rotate"]);
  await tapEl(page, "#fsRotate");
  assert.deepEqual((await look()).slice(0, 3), ["Rotate (currently upright)", "false", "Rotate"]);
  await language(page, "ja");
  await tapEl(page, "#fsRotate");
  assert.deepEqual(await look(), turned);
  await tapEl(page, "#fsClose");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
  await openPictures(page);
  assert.deepEqual(await look(), upright);
}));

for (const look of ["theme=eight", "theme=terminal", DARK, "theme=dawn", "theme=daily"]) add(`I6 線と角 ${look}`, () => withPage({ width: 390, height: 844 }, look, false, async (page) => {
  const square = /eight|terminal/.test(look);
  const seen = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".icon-only")].map((e) => {
    const s = getComputedStyle(e), face = getComputedStyle(e, "::before"), line = getComputedStyle(e.querySelector("svg *")!);
    return { id: e.id || e.dataset.testid, hasFace: e.classList.contains("icon-face"), radius: [s.borderRadius, face.borderRadius], corner: face.getPropertyValue("corner-shape"), cap: line.strokeLinecap, join: line.strokeLinejoin, tap: s.getPropertyValue("-webkit-tap-highlight-color"), moves: s.transitionDuration };
  }));
  for (const b of seen) {
    const say = JSON.stringify(b);
    assert.equal(b.tap, "rgba(0, 0, 0, 0)", say);
    // This page asks for less motion.
    assert.equal(b.moves, "0s", say);
    if (square) assert(b.radius[0] === "0px" && (!b.hasFace || b.radius[1] === "0px") && b.cap === "square" && b.join === "miter", say);
    else assert(b.cap === "round" && (!b.hasFace || b.corner.includes("superellipse")), say);
  }
  // Nothing moves while it is held, and nothing of a hover is left after a tap.
  await tapEl(page, opener.drawerClose);
  await page.waitForSelector("#drawerClose", { state: "visible" });
  await sleep(200);
  const fill = () => page.locator("#drawerClose").evaluate((e) => [getComputedStyle(e, "::before").backgroundColor, getComputedStyle(e).scale]);
  const before = await fill();
  await page.evaluate(() => document.getElementById("drawerClose")!.addEventListener("click", (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
  await page.locator("#drawerClose").tap();
  assert.deepEqual(await fill(), before);
}));

for (const [size, viewport] of [["390", { width: 390, height: 844 }], ["1440", DESK]] as const) add(`I7 ${size} 残った入口`, () => withPage(viewport, DARK, false, async (page) => {
  assert.equal(await page.locator("#navRefresh, #editTheme, #noteClear, .theme-edit").count(), 0);
  // The theme editor opens from Colors and gives the focus back to it.
  await openSettings(page);
  await tapEl(page, "#settingsSheet [data-studio=visual]");
  await page.waitForFunction(() => document.querySelector("#themeEditor, [data-testid=theme-editor]")?.checkVisibility());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#themeEditor, [data-testid=theme-editor]")?.checkVisibility());
  await page.waitForFunction(() => (document.activeElement as HTMLElement)?.dataset.studio === "visual");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("settingsBackdrop")!.hidden);
  const read = page.waitForResponse((r) => r.url().includes("/api/queue"));
  await tapEl(page, "#refreshQueue");
  await read;
}));

add("I8 音声の拡大", () => withPage({ width: 390, height: 844 }, DARK, false, async (page) => {
  let found = false;
  for (let i = 0; i < 12 && !found; i++) {
    found = (await page.locator("#card .cm-tile-open-audio").count()) > 0;
    if (!found) { await page.click("[data-testid=card-in-next-btn]"); await sleep(90); }
  }
  assert(found, "a card with sound");
  const open = page.locator("#card .cm-tile-open-audio").first();
  const name = await page.locator("#card .cm-audio-name").first().textContent();
  assert.deepEqual(await open.evaluate((e) => [e.getAttribute("aria-label"), (e as HTMLElement).title, e.textContent!.trim(), e.querySelectorAll("svg").length]), [`${name} を全画面プレーヤーで開く`, "拡大", "", 1]);
  const hit = await hitSize(page, "#card .cm-tile-open-audio");
  assert(hit.w >= 43.5 && hit.h >= 43.5, JSON.stringify(hit));
  await open.tap();
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
}));

const failed: string[] = [];
try {
  const only = process.env.SWIPEDECK_ONLY;
  cases.splice(0, cases.length, ...cases.filter(([name]) => !only || only.split(",").some((o) => name.startsWith(o))));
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
