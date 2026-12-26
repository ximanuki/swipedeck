// #542: the last row of the settings sheet says which version this is, and the Android app shows no
// notification switch it cannot use.
//   V1  the version text for each host: app with a version method, v0.6.0, v0.5.0 or earlier, browser
//   V2  360×800, 412×915, 1440×900: scrolled to the end, the whole row is in view, uncovered and last
//   V3  the row can be selected for a bug report and does not look or act like a button
//   V4  Android app: no switch and no "cannot be used" text; the button opens the app's settings once;
//       no batch row (the app's notifications ignore it), and the rows around it close up
//   V5  browser: the switch, its hint, its row and the batch row are still there
//   V6  standard light / dark, 8-Bit, Terminal × ja / en: no overflow, no tap highlight, 0px retro corners
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { ASSET_VERSION } from "../../src/client/build-meta";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "sd-settings-version-e2e-"));
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 400,
  inboxToken: randomUUID(),
  inboxStorePath: null,
  historyStorePath: null,
  chatReadStatePath: null,
  lexiconPath: null,
  railPrefsPath: null,
  questionGatePath: null,
  questionGateEnabled: true,
  notifySettingsPath: join(tmp, "notify-settings.json"),
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});
for (const agent of ["Forge", "Atlas", "Nova", "Iris"]) {
  app.inbox!.create({
    agent,
    title: `${agent} の確認`,
    question: "進めてよいですか？",
    options: [{ label: "進める", effect: "このまま進めます" }, { label: "保留", effect: "あとで確認します" }],
  });
}
const origin = server.url.origin;
const errors: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });

type Host = "v0.6.1" | "v0.6.0" | "legacy" | "browser";
const SIZES = [{ width: 360, height: 800 }, { width: 412, height: 915 }, { width: 1440, height: 900 }];
const WEBVIEW = "Mozilla/5.0 (Linux; Android 15; A142; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36";

async function open(host: Host, viewport: { width: number; height: number }, look = "theme=standard&mode=dark", lang: "ja" | "en" = "ja"): Promise<{ ctx: BrowserContext; page: Page }> {
  const phone = viewport.width < 900;
  const ctx = await browser.newContext({
    locale: lang === "ja" ? "ja-JP" : "en-US",
    reducedMotion: "reduce",
    viewport,
    isMobile: phone,
    hasTouch: phone,
    ...(host === "browser" ? {} : { userAgent: WEBVIEW }),
  });
  await ctx.addInitScript((h) => {
    const w = window as unknown as Record<string, unknown>;
    w.__opened = 0;
    if (h === "browser") return;
    delete w.PushManager;
    w.SwipedeckAndroid = {
      isVoiceAvailable: () => false,
      startVoice() {},
      stopVoice() {},
      setThemeMode() {},
      openSettings() { w.__opened = (w.__opened as number) + 1; },
      ...(h === "v0.6.1" ? { getAppVersion: () => "0.6.1" } : {}),
    };
    if (h !== "legacy") w.SwipedeckMedia = { saveMedia() {}, shareMedia() {} };
  }, host);
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/?${look}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").click();
  await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
  // The question-gate row and the agent list arrive after opening; both make the sheet longer.
  await page.waitForFunction(() => !document.getElementById("settingsQuestionGate")!.hidden && document.querySelectorAll("#railPrefsList > *").length >= 4);
  return { ctx, page };
}

const versionText = (page: Page) => page.locator("#settingsVersion").innerText();

/** Scrolls the sheet to its end and measures the version row. */
async function measureEnd(page: Page) {
  return page.evaluate(async () => {
    const sheet = document.getElementById("settingsSheet")!;
    const body = sheet.querySelector<HTMLElement>(".st-body")!;
    body.scrollTop = body.scrollHeight;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const row = document.getElementById("settingsVersion")!;
    const range = document.createRange();
    range.selectNodeContents(row);
    const text = range.getBoundingClientRect();
    const box = body.getBoundingClientRect();
    // The row's own pieces (one span per version) may fill the row but not reach out of it.
    const rowEnd = row.getBoundingClientRect().bottom + 0.5;
    const lower = [...body.querySelectorAll<HTMLElement>("*")]
      .filter((el) => el.checkVisibility() && el.getBoundingClientRect().bottom > (row.contains(el) ? rowEnd : text.top))
      .map((el) => el.id || el.className);
    const y = (text.top + text.bottom) / 2;
    const covered = [text.left + 2, (text.left + text.right) / 2, text.right - 2]
      .map((x) => document.elementFromPoint(x, y))
      .filter((el) => !row.contains(el))
      .map((el) => el?.id || el?.className || "none");
    const cs = getComputedStyle(row);
    return {
      lastInBody: body.lastElementChild === row,
      lower,
      covered,
      inView: text.top >= box.top && text.bottom <= Math.min(box.bottom, innerHeight) && text.left >= 0 && text.right <= innerWidth,
      lines: Math.round(text.height / parseFloat(cs.lineHeight)),
      overflowX: Math.max(body.scrollWidth - body.clientWidth, document.documentElement.scrollWidth - innerWidth),
      userSelect: cs.userSelect,
      highlight: cs.getPropertyValue("-webkit-tap-highlight-color"),
      radius: cs.borderRadius,
      plain: row.tagName === "P" && !row.closest("button, a, [role=button]") && cs.cursor !== "pointer",
    };
  });
}

/** Runs the jobs a few at a time: quick, without starving the page of CPU. */
async function pool(jobs: Array<() => Promise<void>>, width = process.env.SWIPEDECK_E2E_SERIAL === "1" ? 1 : 4): Promise<void> {
  const queue = [...jobs];
  await Promise.all(Array.from({ length: width }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await job();
  }));
}

const JA: Record<Host, string> = {
  "v0.6.1": `SwipeDuck Androidアプリ v0.6.1 · Web版 ${ASSET_VERSION}`,
  "v0.6.0": `SwipeDuck Androidアプリ v0.6.0 · Web版 ${ASSET_VERSION}`,
  legacy: `SwipeDuck Androidアプリ v0.5.0 以前 · Web版 ${ASSET_VERSION}`,
  browser: `SwipeDuck Web版 ${ASSET_VERSION}`,
};

try {
  // V1 + V2
  await pool((Object.keys(JA) as Host[]).flatMap((host) => SIZES.map((size) => async () => {
    const tag = `${host} ${size.width}x${size.height}`;
    const { ctx, page } = await open(host, size);
    assert.equal(await versionText(page), JA[host], tag);
    const end = await measureEnd(page);
    assert(end.lastInBody, `${tag}: the version row closes the sheet`);
    assert.deepEqual(end.lower, [], `${tag}: nothing reaches below the version`);
    assert.deepEqual(end.covered, [], `${tag}: nothing covers the version`);
    assert(end.inView, `${tag}: the whole row is in view`);
    assert.equal(end.lines, 1, `${tag}: one line`);
    assert.equal(end.overflowX, 0, tag);
    if (host === "browser") assert.doesNotMatch(await versionText(page), /Android/);
    await ctx.close();
  })));
  console.log("PASS V1/V2 version text and last-row geometry: 4 hosts x 3 sizes");

  // V3 + V5
  {
    const { ctx, page } = await open("browser", SIZES[2]!);
    await measureEnd(page);
    const box = (await page.locator("#settingsVersion").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 3 });
    assert.equal(await page.evaluate(() => getSelection()!.toString().trim()), JA.browser, "a triple click selects the version");
    assert(await page.locator("#settingsBackdrop").isVisible(), "clicking the version does nothing else");
    assert(await page.locator("#settingsNotify").isVisible(), "the browser keeps its switch");
    assert(await page.locator("#phonePushHint").isVisible(), "and its hint");
    assert(await page.locator("#notifyBatchRow").isVisible(), "and the batch row");
    await page.locator('[data-batch-threshold="3"]').click();
    await page.waitForFunction(() => !document.getElementById("notifyBatchWaitRow")!.hidden);
    await page.locator('[data-batch-threshold="1"]').click();
    assert(await page.locator("#notifyOpenApp").isHidden(), "and has no app button");
    await ctx.close();
    console.log("PASS V3/V5 selectable plain text; browser switch unchanged");
  }

  // V4
  await pool((["v0.6.1", "v0.6.0", "legacy"] as Host[]).map((host) => async () => {
    const { ctx, page } = await open(host, SIZES[1]!);
    await page.waitForFunction(() => document.getElementById("settingsNotify")!.dataset.pushState === "android");
    assert(await page.locator("#settingsNotify").isHidden(), `${host}: no switch`);
    assert(await page.locator("#phonePushHint").isHidden(), `${host}: no explanation`);
    assert.doesNotMatch(await page.locator("#settingsSheet").innerText(), /使えません|新着通知/, host);
    const button = page.locator("#notifyOpenApp");
    assert.equal(await button.innerText(), "アプリの通知設定を開く");
    // One even gap above and below the button, and no divider left under the last row.
    const gaps = await page.evaluate(() => {
      const b = document.getElementById("notifyOpenApp")!.getBoundingClientRect();
      const list = document.querySelector("#pref-display > .st-list")!.getBoundingClientRect();
      const panel = document.getElementById("notifyPrefsPanel")!.getBoundingClientRect();
      const rows = [...document.querySelectorAll<HTMLElement>("#pref-display > .st-list > .st-item")].filter((el) => el.offsetParent);
      return { above: b.top - list.bottom, below: panel.top - b.bottom, tail: list.bottom - rows.at(-1)!.getBoundingClientRect().bottom };
    });
    assert(gaps.above >= 4 && gaps.above <= 16 && gaps.below >= 4 && gaps.below <= 16, `${host}: gaps ${JSON.stringify(gaps)}`);
    assert(Math.abs(gaps.tail) < 1, `${host}: no leftover space in the list ${JSON.stringify(gaps)}`);
    // The batch row is gone; the preview and mute rows, which the app does follow, meet at one divider.
    const rows = await page.evaluate(() => {
      const list = document.querySelector("#notifyPrefsPanel .ns-list")!;
      const shown = [...list.children].filter((el) => (el as HTMLElement).offsetParent);
      const [first, second] = shown.map((el) => el.getBoundingClientRect());
      return {
        ids: shown.map((el) => el.id),
        gap: second!.top - first!.bottom,
        // A divider is drawn above each row except the list's first (`.st-item + .st-item::before`).
        dividers: shown.map((el) => {
          const line = getComputedStyle(el, "::before");
          return line.content === "none" ? null : `${line.height} at ${line.top}`;
        }),
        tail: list.getBoundingClientRect().bottom - second!.bottom,
      };
    });
    assert.deepEqual(rows.ids, ["notifyPreviewToggle", "notifyMuteRow"], host);
    assert(Math.abs(rows.gap) < 1 && rows.tail >= 0 && rows.tail <= 2, `${host}: ${JSON.stringify(rows)}`);
    assert.deepEqual(rows.dividers, [null, "1px at 0px"], `${host}: one divider between them, none above the first`);
    await button.tap();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => (window as unknown as { __opened: number }).__opened), 1, `${host}: opened once`);
    await ctx.close();
  }));
  console.log("PASS V4 Android app: no dead switch, one button that opens the app's settings once");

  // V6
  const looks = ["theme=standard&mode=light", "theme=standard&mode=dark", "theme=eight", "theme=terminal"];
  await pool(looks.flatMap((look) => (["ja", "en"] as const).flatMap((lang) => (["v0.6.1", "legacy", "browser"] as Host[]).map((host) => async () => {
    const tag = `${look} ${lang} ${host}`;
    const { ctx, page } = await open(host, SIZES[0]!, look, lang);
    const text = await versionText(page);
    if (lang === "ja") assert.equal(text, JA[host], tag);
    else assert.doesNotMatch(text, /[ぁ-んァ-ヶ一-龠]/, `${tag}: English only`);
    const end = await measureEnd(page);
    assert.equal(end.overflowX, 0, `${tag}: no sideways overflow`);
    assert(end.inView && !end.covered.length && !end.lower.length, `${tag}: ${JSON.stringify(end)}`);
    assert.match(end.highlight, /rgba\(0, 0, 0, 0\)|transparent/, tag);
    assert.equal(end.userSelect, "text", tag);
    assert(end.plain, `${tag}: not a control`);
    if (/eight|terminal/.test(look)) {
      assert.equal(end.radius, "0px", tag);
      assert.equal(await page.locator("#notifyOpenApp").evaluate((el) => getComputedStyle(el).borderRadius), "0px", tag);
    }
    if (host !== "browser") {
      assert.doesNotMatch(await page.locator("#settingsSheet").innerText(), /使えません|does not work|Arrival notifications/, tag);
      assert(await page.locator("#notifyBatchRow").isHidden(), `${tag}: no batch row`);
      assert.match(await page.locator("#notifyOpenApp").evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color")), /rgba\(0, 0, 0, 0\)|transparent/, tag);
    }
    await ctx.close();
  }))));
  console.log("PASS V6 4 looks x ja/en x 3 hosts at 360 px");

  assert.deepEqual(errors, [], "page errors: " + errors.join("\n"));
  console.log("PASS settings-version");
} finally {
  await browser.close();
  await server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
