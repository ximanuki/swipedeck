// #542: a save or a share from the fullscreen viewer always says how it ended, once, on whatever screen
// is open by then, and a browser save never leaves half a file behind.
//   O1  save × (Android app, browser) × (done, failed) × (viewer closed, another card, another file,
//       same file opened again): one notice, one save, the button stays busy when the file is reopened
//   O2  the app's failure codes, cancelling, the share's own words, the "update the app" notice
//   O3  a response shorter or longer than announced: the picked file is never opened, nothing says "saved"
//   O4  the experience demo still saves; a response without a length still saves
//   O5  a failed write: no close() without abort(), only the new empty file is removed
//   O6  a long file name keeps one line and its extension; a failure looks like one
//   O7  the notice is not hidden behind a dialog that was opened meanwhile
//   O8  no result for minutes: the button stays busy and asks for nothing more, also when the file is
//       opened again; it comes back after ten minutes
//   O9  every notice fits in two lines at 360 and 412 px, in Japanese and English
//   O10 a file in the chat that only downloads, and the link in a text preview: the app v0.5.0 says to
//       update and starts nothing; newer apps and browsers download as before
//   O11 a browser share: the viewer closed before the share sheet opens gives one failure notice and no
//       sheet; left open it says "shared" once; closing the sheet itself stays silent
//   O12 the server answers with another card's name for the same content: a browser without a picker saves,
//       and shares, under the name on screen, and says that name
//   O13 a result that comes while the page is hidden is put up once it is shown, for its whole time, one
//       after another; "the share sheet is open" is not kept
// Every context runs against its own page; nothing here waits on a real picker.
// SWIPEDECK_REPORT=1 lists every case instead of stopping at the first one (used on the old build).

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const REPORT = process.env.SWIPEDECK_REPORT === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SAVE = "[data-testid=fs-download-btn]";
const SHARE = "[data-testid=fs-share-btn]";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c): c is string => !!c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

/** "android-old" is the app v0.5.0 or earlier: no way to save or share. */
type Host = "android" | "android-old" | "browser";
interface Harness {
  notices: Array<{ text: string; tone: string; visible: boolean }>;
  calls: Array<{ kind: string; requestId: string }>;
  picks: number;
  opened: number;
  closed: number;
  aborted: number;
  removed: number;
  withAbort: boolean;
  writeFails: boolean;
  file: { size: number; lastModified: number };
}
declare global {
  interface Window {
    __m: Harness;
  }
}

const tmp = mkdtempSync(join(tmpdir(), "swipedeck-outcome-"));
const { server } = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  publicDir: join(ROOT, "public"),
  allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  log: () => {},
});
const base = `http://127.0.0.1:${server.port}`;

/** A page with the media card open. The app bridge / file picker are stand-ins that record what is asked. */
async function open(browser: Browser, host: Host, look = "scheme=ink&mode=dark", lang = "ja"): Promise<{ ctx: BrowserContext; page: Page; errors: string[] }> {
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    locale: "ja-JP",
    hasTouch: true,
    serviceWorkers: "block",
  });
  await ctx.addInitScript((code) => localStorage.setItem("swipedeck.lang", code), lang);
  await ctx.addInitScript((h) => {
    const m: Harness = {
      notices: [], calls: [], picks: 0, opened: 0, closed: 0, aborted: 0, removed: 0,
      withAbort: true, writeFails: false, file: { size: 4096, lastModified: 1 },
    };
    window.__m = m;
    const w = window as unknown as Record<string, unknown>;
    if (h === "android") {
      const record = (kind: string) => (requestId: string) => void m.calls.push({ kind, requestId });
      w.SwipedeckMedia = { saveMedia: record("save"), shareMedia: record("share") };
    } else if (h === "android-old") {
      w.SwipedeckAndroid = { isVoiceAvailable: () => false, openSettings() {} };
    } else {
      w.showSaveFilePicker = async () => {
        m.picks += 1;
        return {
          name: "保存先.png",
          getFile: async () => m.file,
          remove: async () => void (m.removed += 1),
          createWritable: async () => {
            m.opened += 1;
            return {
              write: async () => {
                if (m.writeFails) throw new Error("Disk full");
              },
              close: async () => void (m.closed += 1),
              ...(m.withAbort ? { abort: async () => void (m.aborted += 1) } : {}),
            };
          },
        };
      };
    }
    // Every time the notice appears (or changes its words while up) counts as one.
    let last = "";
    const look = () => {
      const el = document.getElementById("copyToast");
      const text = el && !el.hidden ? (el.textContent ?? "").trim() : "";
      if (text && text !== last) m.notices.push({ text, tone: el!.dataset.tone ?? "", visible: false });
      last = text;
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, characterData: true, attributeFilter: ["hidden"] });
  }, host);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?${look}`, { waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await toMediaCard(page);
  return { ctx, page, errors };
}

const MEDIA_CARD = "sandbox:design-103-v2";
async function toMediaCard(page: Page): Promise<void> {
  for (let i = 0; i < 6 && (await page.getAttribute("#card", "data-card-id")) !== MEDIA_CARD; i++) {
    await page.click("[data-testid=card-in-next-btn]");
    await sleep(90);
  }
  assert.equal(await page.getAttribute("#card", "data-card-id"), MEDIA_CARD);
}

async function openViewer(page: Page): Promise<void> {
  await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("[data-testid=card-media-strip]");
    if (strip) strip.scrollLeft = 0;
  });
  await page.click("[data-testid=card-media-open-0]");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "visible" });
  await sleep(120);
}
async function closeViewer(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
}

const AFTER = {
  "そのまま": async () => {},
  "閉じる": closeViewer,
  "別のカード": async (page: Page) => {
    await closeViewer(page);
    await page.click("[data-testid=card-in-next-btn]");
    await page.waitForFunction((id) => document.getElementById("card")!.dataset.cardId !== id, MEDIA_CARD);
  },
  "別の添付": async (page: Page) => {
    await page.click("[data-testid=fs-thumb-1]");
    await sleep(150);
  },
  "同じ添付を開き直す": async (page: Page) => {
    await closeViewer(page);
    await openViewer(page);
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

/** Whether the notice is really on top where it is drawn. */
const noticeOnTop = (page: Page) =>
  page.evaluate(() => {
    const el = document.getElementById("copyToast");
    if (!el || el.hidden) return false;
    const r = el.getBoundingClientRect();
    const past = el.style.pointerEvents;
    el.style.pointerEvents = "auto"; // the notice lets clicks through; ask who is painted on top
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    el.style.pointerEvents = past;
    return !!hit && (el === hit || el.contains(hit)) && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  });

/** Whether the notice is at most two lines, none of it cut off. */
const noticeFit = (page: Page) =>
  page.evaluate(() => {
    const el = document.getElementById("copyToast")!;
    const range = document.createRange();
    const text = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
    range.selectNodeContents(text);
    const rects = [...range.getClientRects()];
    const box = el.getBoundingClientRect();
    const lines = new Set(rects.map((r) => Math.round(r.top))).size;
    const inside = rects.every((r) => r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom)
      && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
    const onScreen = box.left >= 8 && box.right <= innerWidth - 8;
    return { text: el.textContent, lines, inside, onScreen, fits: lines <= 2 && inside && onScreen };
  });

type Reply = (page: Page, status: string, detail?: string) => Promise<void>;
const reply: Reply = (page, status, detail = "") =>
  page.evaluate(([s, d]) => {
    const w = window as unknown as { __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void };
    w.__swipedeckMediaCallback(window.__m.calls.at(-1)!.requestId, s!, d);
  }, [status, detail]);

/** Holds the browser's download until `release` says how it ends. */
async function holdDownload(page: Page): Promise<(how: "ok" | "fail") => void> {
  let release!: (how: "ok" | "fail") => void;
  const answer = new Promise<"ok" | "fail">((r) => (release = r));
  await page.route("**/*download=1*", async (route) => {
    if ((await answer) === "ok") await route.continue();
    else await route.fulfill({ status: 500, body: "no" });
  });
  return release;
}

const cases: Array<[string, (browser: Browser) => Promise<void>]> = [];
const add = (name: string, run: (browser: Browser) => Promise<void>) => cases.push([name, run]);

// ---- O1 ---------------------------------------------------------------------------------------
for (const host of ["android", "browser"] as const)
  for (const how of ["ok", "fail"] as const)
    for (const [where, go] of Object.entries(AFTER))
      add(`O1 ${host} ${how === "ok" ? "成功" : "失敗"} ${where}`, async (browser) => {
        const { ctx, page, errors } = await open(browser, host);
        try {
          const release = host === "browser" ? await holdDownload(page) : null;
          await openViewer(page);
          await page.click(SAVE);
          const started = () => page.evaluate(() => window.__m.calls.length + window.__m.picks);
          await page.waitForFunction(() => window.__m.calls.length + window.__m.picks === 1);
          await go(page);
          if (where === "同じ添付を開き直す" || where === "そのまま") {
            assert.equal(await page.getAttribute(SAVE, "aria-busy"), "true", "the button is still busy with this file");
            await page.locator(SAVE).evaluate((b) => (b as HTMLButtonElement).click());
            await sleep(80);
          }
          assert.equal(await started(), 1, "started once");
          assert.equal(await page.evaluate(() => window.__m.notices.length), 0, "silent until it ends");
          if (release) release(how);
          else await reply(page, how === "ok" ? "saved" : "error", how === "ok" ? "保存先.png" : "write-failed");
          await page.waitForFunction(() => window.__m.notices.length > 0, null, { timeout: 3000 });
          await sleep(60);
          assert(await noticeOnTop(page), "the notice is on top of the open screen");
          await sleep(500);
          const notices = await page.evaluate(() => window.__m.notices);
          assert.equal(notices.length, 1, `one notice, got ${JSON.stringify(notices)}`);
          assert.match(notices[0]!.text, how === "ok" ? /^保存しました（保存先\.png）$/ : /^保存できませんでした（.+）$/);
          assert.equal(notices[0]!.tone, how === "ok" ? "" : "error");
          assert.equal(await started(), 1, "still only one save");
          if (where === "同じ添付を開き直す") assert.notEqual(await page.getAttribute(SAVE, "aria-busy"), "true", "the button is free again");
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      });

// ---- O2 ---------------------------------------------------------------------------------------
const CODES: Array<["save" | "share", string, string, string | null]> = [
  ["save", "cancelled", "", null],
  ["share", "cancelled", "", null],
  ["save", "error", "restore-failed", "保存に失敗し、上書き先も元に戻せませんでした"],
  ["save", "error", "picker-busy", "開いている保存先の画面を先に終えてください"],
  ["save", "error", "destination-error", "保存できませんでした（保存先を使えません）"],
  // The app's codes about the place to save: a share says nothing of them.
  ...["destination-error", "picker-unavailable", "invalid-target-uri", "restore-failed", "picker-busy", "picker-interrupted"].map(
    (code) => ["share", "error", code, "共有できませんでした"] as ["share", string, string, string]),
  ["share", "error", "share-launch-failed", "共有できませんでした（もう一度お試しください）"],
  ["share", "error", "io-error", "共有できませんでした（通信エラー）"],
];
for (const [kind, status, code, text] of CODES)
  add(`O2 ${kind} ${status} ${code}`, async (browser) => {
    const { ctx, page } = await open(browser, "android");
    try {
      await openViewer(page);
      await page.click(kind === "save" ? SAVE : SHARE);
      await page.waitForFunction(() => window.__m.calls.length === 1);
      if (kind === "share") await closeViewer(page);
      await reply(page, status, code);
      await sleep(350);
      const notices = await page.evaluate(() => window.__m.notices.map((n) => [n.text, n.tone]));
      assert.deepEqual(notices, text ? [[text, "error"]] : []);
    } finally {
      await ctx.close();
    }
  });

// ---- O3 / O4 / O5 -----------------------------------------------------------------------------
const BODY = "x".repeat(2000);
const LENGTHS: Array<[string, Record<string, string>, boolean, number?]> = [
  ["O3 短い", { "x-swipedeck-length": "4000" }, false],
  ["O3 長い", { "x-swipedeck-length": "1000" }, false],
  ["O3 一部だけ（206）", { "content-range": "bytes 0-1999/4000" }, false, 206],
  ["O4 一致", { "x-swipedeck-length": "2000" }, true],
];
for (const [name, headers, saved, status = 200] of LENGTHS)
  add(name, async (browser) => {
    const { ctx, page } = await open(browser, "browser");
    try {
      await page.route("**/*download=1*", (route) => route.fulfill({ status, contentType: "image/png", headers, body: BODY }));
      await openViewer(page);
      await page.click(SAVE);
      await page.waitForFunction(() => window.__m.notices.length > 0);
      const m = await page.evaluate(() => window.__m);
      assert.equal(m.notices[0]!.text.startsWith("保存しました"), saved, m.notices[0]!.text);
      assert.equal(m.opened, saved ? 1 : 0, "a wrong length never opens the picked file");
      assert.equal(m.closed, saved ? 1 : 0);
      assert.equal(m.removed, 0, "a file that was there before stays");
    } finally {
      await ctx.close();
    }
  });
add("O4 体験デモの保存", async (browser) => {
  const { ctx, page } = await open(browser, "browser");
  try {
    await openViewer(page);
    const [response] = await Promise.all([page.waitForResponse(/download=1/), page.click(SAVE)]);
    await page.waitForFunction(() => window.__m.notices.length > 0);
    const m = await page.evaluate(() => window.__m);
    assert.deepEqual(m.notices.map((n) => n.text), ["保存しました（保存先.png）"], `length header: ${response.headers()["x-swipedeck-length"]}`);
    assert.equal(m.closed, 1);
  } finally {
    await ctx.close();
  }
});
for (const withAbort of [true, false])
  for (const fresh of [true, false])
    add(`O5 書き込み失敗 abort${withAbort ? "あり" : "なし"} ${fresh ? "新しい空ファイル" : "前からあるファイル"}`, async (browser) => {
      const { ctx, page } = await open(browser, "browser");
      try {
        await openViewer(page);
        await page.evaluate(([a, f]) => {
          Object.assign(window.__m, { withAbort: a, writeFails: true, file: f ? { size: 0, lastModified: Date.now() + 1000 } : { size: 4096, lastModified: 1 } });
        }, [withAbort, fresh] as const);
        await page.click(SAVE);
        await page.waitForFunction(() => window.__m.notices.length > 0);
        await sleep(100);
        const m = await page.evaluate(() => window.__m);
        assert.equal(m.notices[0]!.tone, "error");
        assert.equal(m.closed, 0, "close() would commit half a file");
        assert.equal(m.aborted, withAbort ? 1 : 0);
        assert.equal(m.removed, fresh ? 1 : 0);
      } finally {
        await ctx.close();
      }
    });

// ---- O6 / O7 ----------------------------------------------------------------------------------
add("O6 長い名前は1行で拡張子が残る", async (browser) => {
  const { ctx, page } = await open(browser, "android");
  try {
    await openViewer(page);
    await page.click(SAVE);
    await page.waitForFunction(() => window.__m.calls.length === 1);
    await reply(page, "saved", "とても長い名前の設計レビュー用の標本ファイルでどうやっても一行には収まらないもの_最終版.png");
    await page.waitForFunction(() => window.__m.notices.length > 0);
    await sleep(60);
    const box = await page.evaluate(() => {
      const el = document.getElementById("copyToast")!;
      const r = el.getBoundingClientRect();
      const tail = el.lastElementChild!.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        left: r.left, right: r.right, height: r.height, line: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4,
        pad: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), tailRight: tail.right, tail: el.lastElementChild!.textContent, width: innerWidth,
      };
    });
    assert(box.left >= 8 && box.right <= box.width - 8, JSON.stringify(box));
    assert(box.height <= box.line * 1.6 + box.pad, `one line ${JSON.stringify(box)}`);
    assert.match(box.tail!, /終版\.png）$/);
    assert(box.tailRight <= box.right, "the extension is inside the notice");
    assert(await noticeOnTop(page));
  } finally {
    await ctx.close();
  }
});
add("O7 開いたダイアログの上に出る", async (browser) => {
  const { ctx, page } = await open(browser, "android");
  try {
    await openViewer(page);
    await page.click(SAVE);
    await page.waitForFunction(() => window.__m.calls.length === 1);
    await closeViewer(page);
    await page.evaluate(() => {
      const d = document.createElement("dialog");
      d.style.cssText = "width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0";
      document.body.append(d);
      d.showModal();
    });
    await reply(page, "error", "write-failed");
    await page.waitForFunction(() => window.__m.notices.length > 0);
    assert(await noticeOnTop(page), "above the modal dialog");
    await page.evaluate(() => document.querySelector<HTMLDialogElement>("dialog[open]")!.close());
    await sleep(60);
    assert(await noticeOnTop(page), "and still there after it closes");
  } finally {
    await ctx.close();
  }
});

// ---- O8 ---------------------------------------------------------------------------------------
for (const [host, kind] of [["android", "save"], ["android", "share"], ["browser", "save"]] as const)
  add(`O8 ${host} ${kind} 結果が来ないあいだは処理中のまま`, async (browser) => {
    const { ctx, page, errors } = await open(browser, host);
    try {
      if (host === "browser") await holdDownload(page);
      const button = page.locator(kind === "save" ? SAVE : SHARE);
      const asked = () => page.evaluate(() => window.__m.calls.length + window.__m.picks);
      const tapAgain = async (when: string) => {
        assert.equal(await button.getAttribute("aria-busy"), "true", `busy ${when}`);
        // Both ways round the disabled button: a scripted click, and a real finger on the spot.
        await button.evaluate((b) => (b as HTMLButtonElement).click());
        const box = (await button.boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        assert.equal(await asked(), 1, `one request ${when}`);
      };
      await openViewer(page);
      await page.clock.install();
      await button.click();
      await page.waitForFunction(() => window.__m.calls.length + window.__m.picks === 1);
      await page.clock.fastForward(16_000);
      await tapAgain("after 16 s");
      await closeViewer(page);
      await page.clock.fastForward(60_000);
      await openViewer(page);
      await tapAgain("when opened again");
      await page.clock.fastForward(8 * 60_000);
      await tapAgain("after 9 min");
      await page.clock.fastForward(60_000);
      assert.equal(await button.getAttribute("aria-busy"), null, "free after 10 min");
      assert.equal(await page.evaluate(() => window.__m.notices.length), 0, "that is no result");
      if (host === "android") {
        await reply(page, kind === "save" ? "saved" : "shared", kind === "save" ? "保存先.png" : "");
        await page.waitForFunction(() => window.__m.notices.length === 1);
      }
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

// ---- O9 ---------------------------------------------------------------------------------------
/** Every kind of failure the page can tell apart, by a code of the app that gives it. */
const KINDS = ["io-error", "destination-error", "invalid-url", "no-space", "too-large", "http-404", "restore-failed", "picker-busy", "write-failed"];
for (const lang of ["ja", "en"] as const)
  for (const width of [360, 412])
    add(`O9 ${lang} ${width}幅 知らせは2行以内で切れない`, async (browser) => {
      const { ctx, page } = await open(browser, "android", undefined, lang);
      try {
        await page.setViewportSize({ width, height: 800 });
        assert.equal(await page.evaluate(() => document.documentElement.lang), lang);
        await openViewer(page);
        const wrong: string[] = [];
        for (const [button, done, codes] of [[SAVE, "saved", KINDS], [SHARE, "shared", KINDS]] as const)
          for (const code of [...codes, ...(done === "shared" ? [""] : [])]) {
            const calls = await page.evaluate(() => { document.getElementById("copyToast")!.hidden = true; return window.__m.calls.length; });
            await page.click(button);
            await page.waitForFunction((n) => window.__m.calls.length === n + 1, calls);
            await reply(page, code ? "error" : done, code);
            await page.waitForSelector("#copyToast", { state: "visible" });
            const seen = await noticeFit(page);
            if (!seen.fits) wrong.push(JSON.stringify(seen));
          }
        assert(!wrong.length, wrong.join(" ").slice(0, 200));
      } finally {
        await ctx.close();
      }
    });

// ---- O10 --------------------------------------------------------------------------------------
for (const host of ["android-old", "android", "browser"] as const)
  add(`O10 ${host} チャットの札とプレビューのダウンロード`, async (browser) => {
    const { ctx, page, errors } = await open(browser, host);
    try {
      let downloads = 0;
      page.on("download", () => downloads++);
      const press = async (what: string, run: () => Promise<void>) => {
        await page.evaluate(() => { document.getElementById("copyToast")!.hidden = true; });
        const [started, notices] = [downloads, await page.evaluate(() => window.__m.notices.length)];
        await run();
        await sleep(400);
        const said = await page.evaluate((n) => window.__m.notices.slice(n).map((x) => [x.text, x.tone]), notices);
        assert.deepEqual(said, host === "android-old" ? [["アプリを更新すると保存・共有できます", "error"]] : [], what);
        assert.equal(downloads - started, host === "android-old" ? 0 : 1, `downloads: ${what}`);
        if (host === "android-old") assert(await noticeOnTop(page), `the notice is above the open dialog: ${what}`);
      };
      await page.click("[data-testid=card-agent-chat]");
      await page.waitForSelector("#agentDialog[open]");
      const files = [["集計.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"], ["動き.mp4", "video/mp4"], ["印.svg", "image/svg+xml"]] as const;
      await page.setInputFiles("#agentAttachInput", files.map(([name, mimeType]) => ({ name, mimeType, buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>") })));
      await page.waitForFunction(() => document.querySelectorAll("#agentStaging .staged-item:not([data-uploading])").length === 3);
      await page.click("#agentSend");
      const chips = page.locator("#agentFeed [data-testid=chat-att-file]");
      await chips.nth(2).waitFor();
      for (const [i, [name]] of files.entries()) await press(name, () => chips.nth(i).click());
      await press("キーボード", async () => {
        await chips.first().focus();
        await page.keyboard.press("Enter");
      });
      await page.locator("#agentFeed [data-testid=chat-att-text]").first().click();
      await page.waitForSelector("#chatTextPreview", { state: "visible" });
      await press("テキストのプレビュー", () => page.click("#chatTextDownload"));
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });

// ---- O11 --------------------------------------------------------------------------------------
const SHARE_ENDS = {
  "受け取り中に閉じる": { sheets: 0, ja: ["共有できませんでした（画面が先に閉じました）", "error"], en: ["Share failed (the viewer closed first)", "error"] },
  "開いたまま共有": { sheets: 1, ja: ["共有しました", ""], en: ["Shared", ""] },
  "共有の画面を本人が閉じる": { sheets: 1, ja: null, en: null },
} as const;
for (const lang of ["ja", "en"] as const)
  for (const width of [360, 1440])
    for (const [how, end] of Object.entries(SHARE_ENDS))
      add(`O11 ${lang} ${width}幅 ブラウザの共有 ${how}`, async (browser) => {
        const { ctx, page, errors } = await open(browser, "browser", undefined, lang);
        try {
          await page.setViewportSize({ width, height: 800 });
          await page.evaluate((dismiss) => {
            Object.assign(navigator, {
              canShare: () => true,
              share: async () => {
                window.__m.calls.push({ kind: "sheet", requestId: "" });
                if (dismiss) throw new DOMException("dismissed", "AbortError");
              },
            });
          }, how === "共有の画面を本人が閉じる");
          const release = await holdDownload(page);
          await openViewer(page);
          await Promise.all([page.waitForRequest(/download=1/), page.click(SHARE)]);
          assert.equal(await page.evaluate(() => window.__m.notices.length), 0, "silent until it ends");
          if (how === "受け取り中に閉じる") await closeViewer(page);
          release("ok");
          if (end[lang]) {
            await page.waitForFunction(() => window.__m.notices.length > 0, null, { timeout: 3000 });
            await sleep(60);
            assert(await noticeOnTop(page), "the notice is on top of the open screen");
            const seen = await noticeFit(page);
            assert(seen.fits, JSON.stringify(seen));
          }
          await sleep(500);
          const m = await page.evaluate(() => window.__m);
          assert.deepEqual(m.notices.map((n) => [n.text, n.tone]), end[lang] ? [end[lang]] : []);
          assert.equal(m.calls.length, end.sheets, "share sheets opened");
          if (how === "受け取り中に閉じる") {
            await openViewer(page);
            assert.equal(await page.getAttribute(SHARE, "aria-busy"), null, "the file can be shared again");
          }
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      });

// ---- O12 --------------------------------------------------------------------------------------
add("O12 応答の名前が違っても、画面の名前で保存・共有する", async (browser) => {
  const { ctx, page, errors } = await open(browser, "browser");
  try {
    await page.evaluate(() => {
      delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
      Object.assign(navigator, {
        canShare: () => true,
        share: async (data: { files: File[] }) => void window.__m.calls.push({ kind: data.files[0]!.name, requestId: "" }),
      });
    });
    await page.route("**/*download=1*", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "content-disposition": "attachment; filename=\"other.png\"; filename*=UTF-8''%E5%88%A5%E3%81%AE%E3%82%AB%E3%83%BC%E3%83%89.png" } });
    });
    await openViewer(page);
    const name = `${await page.textContent("[data-testid=fs-title]")}.png`;
    assert.equal(name, "demo-screen-specimen.png（今の画面・UI 標本）.png"); // on screen without an extension at its end
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(SAVE)]);
    assert.equal(file.suggestedFilename(), name);
    await page.waitForFunction(() => window.__m.notices.length === 1);
    assert.equal(await page.evaluate(() => window.__m.notices[0]!.text), `ダウンロードフォルダへ保存しました（${name}）`);
    await page.click(SHARE);
    await page.waitForFunction(() => window.__m.notices.length === 2);
    assert.deepEqual(await page.evaluate(() => window.__m.calls.map((c) => c.kind)), [name]);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

// ---- O13 --------------------------------------------------------------------------------------
/** As when another app or another tab comes to the front, and back. */
const setShown = (page: Page, shown: boolean) =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, shown ? "visible" : "hidden");
const noticeTexts = (page: Page) => page.evaluate(() => window.__m.notices.map((n) => n.text));

for (const host of ["android", "browser"] as const)
  for (const how of ["ok", "fail"] as const)
    add(`O13 ${host} ${how === "ok" ? "成功" : "失敗"} 隠れている間`, async (browser) => {
      const { ctx, page, errors } = await open(browser, host);
      try {
        const release = host === "browser" ? await holdDownload(page) : null;
        await openViewer(page);
        await page.click(SAVE);
        await page.waitForFunction(() => window.__m.calls.length + window.__m.picks === 1);
        await setShown(page, false);
        if (release) release(how);
        else await reply(page, how === "ok" ? "saved" : "error", how === "ok" ? "保存先.png" : "write-failed");
        await sleep(how === "ok" ? 2600 : 3900); // longer than the notice would have stayed
        assert.deepEqual(await noticeTexts(page), [], "nothing is put up on a hidden page");
        await setShown(page, true);
        await sleep(how === "ok" ? 1700 : 3000);
        assert(await noticeOnTop(page), "still up, counted from when the page was shown");
        await sleep(1000);
        const texts = await noticeTexts(page);
        assert.equal(texts.length, 1, `one notice, got ${JSON.stringify(texts)}`);
        assert.match(texts[0]!, how === "ok" ? /^保存しました（保存先\.png）$/ : /^保存できませんでした（.+）$/);
        assert.equal(await page.isVisible("#copyToast"), false);
        assert.deepEqual(errors, []);
      } finally {
        await ctx.close();
      }
    });
add("O13 android 隠れている間の 2 つと共有の画面", async (browser) => {
  const { ctx, page, errors } = await open(browser, "android");
  try {
    await openViewer(page);
    // One request for each of three files: a file that is being saved takes no second request.
    for (const [i, button] of [SAVE, SHARE, SAVE].entries()) {
      if (i) {
        await page.click(`[data-testid=fs-thumb-${i}]`);
        await sleep(150);
      }
      await page.click(button);
      await page.waitForFunction((n) => window.__m.calls.length === n, i + 1);
    }
    await setShown(page, false);
    const answer = (i: number, status: string, detail: string) =>
      page.evaluate(([n, s, d]) => {
        const w = window as unknown as { __swipedeckMediaCallback: (id: string, status: string, detail?: string) => void };
        w.__swipedeckMediaCallback(window.__m.calls[n as number]!.requestId, s as string, d as string);
      }, [i, status, detail] as const);
    await answer(2, "saved", "二枚目.png");
    await answer(1, "shared", "一枚目.png");
    await answer(0, "error", "io-error");
    await sleep(200);
    assert.deepEqual(await noticeTexts(page), []);
    await setShown(page, true);
    await page.waitForFunction(() => window.__m.notices.length === 2, null, { timeout: 5000 });
    await sleep(4000);
    assert.deepEqual(await noticeTexts(page), ["保存しました（二枚目.png）", "保存できませんでした（通信エラー）"]);
    assert.equal(await page.isVisible("#copyToast"), false);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
  }
});

const only = new RegExp(process.env.SWIPEDECK_ONLY || ".");
const chosen = cases.filter(([name]) => only.test(name));
const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
const failed: string[] = [];
try {
  const queue = [...chosen];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [name, run] = next;
      try {
        await run(browser);
        console.log(`  ✓ ${name}`);
      } catch (e) {
        failed.push(name);
        console.log(`  ✗ ${name}: ${String((e as Error).message).split("\n").slice(0, 2).join(" / ").slice(0, 220)}`);
      }
    }
  }));
} finally {
  await browser.close();
  void server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`media-outcome: ${chosen.length - failed.length} / ${chosen.length} passed`);
process.exit(failed.length && !REPORT ? 1 : 0);
