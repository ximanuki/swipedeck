// 違和感 button end to end: real browser + real server, a temp incident file, synthetic cards only.
//   I1  without an incident file there is no button, note or label anywhere in the page.
//   I2  one tap with nothing typed logs quote: null; the sheet, the card and the queue stay as they are.
//   I3  typed words are logged exactly and stay in the box; the same words are not logged twice.
//   I4  a failed write says so, and the button can be pressed again.
//   I5  no sideways overflow at 390 and 412 px in every theme (each design, and the standard one in each color light and dark), ja and en; 44px to press.
//   I6  わからん and the comment send work as before.
// Captures into .jade/preview/ (untracked).

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { surfaces } from "../../src/client/surfaces";
import { PRESET_SCHEME_IDS, THEME_MODES } from "../../src/shared/themes";

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "preview");
const TOKEN = "incident-e2e-inbox-token-".padEnd(48, "i");
const BTN = '[data-testid="incident-btn"]';
const NOTE = '[data-testid="incident-note"]';

function chromePath(): string {
  const found = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ].find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. Pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}
function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipeduck-incident-e2e-")));
mkdirSync(SHOTS, { recursive: true });
const file = join(tmp, "pool", "incidents.jsonl");
const start = (incidentsPath: string | null) => startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", inboxToken: TOKEN, liveEnabled: true, questionGateEnabled: true,
  runner: async () => { throw new Error("the Orca CLI must not run in this test"); },
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }), allowedHosts: buildAllowedHosts(""),
  lexiconPath: null, historyStorePath: null, inboxStorePath: null, incidentsPath,
  botAvatars: new BotAvatars({ botsDir: join(tmp, "none"), assetsDir: join(tmp, "none") }), log: () => {},
});
const on = start(file);
const off = start(null);
/** Every look on offer: a design has a fixed mode; the standard one takes a color scheme and a mode. */
const LOOKS: { design: string | null; scheme: string; mode: string }[] = [
  ...surfaces.map(({ id, mode }) => ({ design: id, scheme: "ink", mode })),
  ...PRESET_SCHEME_IDS.flatMap((scheme) => THEME_MODES.map((mode) => ({ design: null, scheme, mode }))),
];
const lines = () => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>) : []);

async function seed(port: number): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/inbox/asks`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      agent: "DemoAgent", title: "一覧に担当者名を出す", decide: "一覧の 1 行目に担当者名を出してよいか", question: "一覧の 1 行目に担当者名を出してよいですか?",
      options: [{ label: "出す", detail: "誰の作業かすぐ分かる" }, { label: "今のまま", detail: "1 行目は日付だけ" }], recommended: 0,
    }),
  });
  expect(res.status === 201, "the sample card is accepted");
}

let browser: Browser | null = null;
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "ja-JP", hasTouch: true, isMobile: true } satisfies BrowserContextOptions;
async function open(port: number, over: BrowserContextOptions = phone): Promise<Page> {
  const context = await browser!.newContext({ ...over, serviceWorkers: "block" });
  const page = await context.newPage();
  const health = page.waitForResponse((r) => r.url().endsWith("/api/health"));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  await health;
  await page.locator('[data-testid="card-title"]:visible').first().waitFor({ timeout: 10_000 });
  return page;
}
async function setMode(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => (window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } }).swipedeckPrefs?.set({ scheme: "smoke", mode: m }), mode);
  await Bun.sleep(300);
}
async function openSheet(page: Page): Promise<void> {
  await page.locator('[data-testid="dock-comment-btn"]').click();
  await page.locator('[data-testid="comment-drawer"]').waitFor();
  await Bun.sleep(350);
}
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, name), animations: "disabled" });
const overflow = (page: Page) => page.evaluate(() => {
  const drawer = document.getElementById("drawer")!;
  const row = drawer.querySelector(".dr-voice")!;
  const edge = drawer.getBoundingClientRect().right;
  return {
    page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    sheet: [drawer.scrollWidth, drawer.clientWidth],
    row: [row.scrollWidth, row.clientWidth],
    outside: [...row.children].filter((el) => el.getBoundingClientRect().right > edge + 0.5).length,
  };
});

try {
  await Promise.all([seed(on.server.port!), seed(off.server.port!)]);
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });

  // I1
  const plain = await open(off.server.port!);
  await setMode(plain, "light");
  await openSheet(plain);
  expect((await plain.locator(`${BTN}, ${NOTE}`).count()) === 0, "I1: no button without a file");
  expect(!(await plain.content()).includes("違和感"), "I1: the word is nowhere in the page");
  await shot(plain, "03-mobile-390-light-disabled.png");
  await plain.context().close();
  console.log("  ✓ I1 without an incident file nothing is in the page");

  // I2
  const page = await open(on.server.port!);
  await setMode(page, "light");
  await openSheet(page);
  const btn = page.locator(BTN);
  await btn.waitFor();
  expect((await btn.textContent()) === "違和感" && (await btn.getAttribute("aria-label")) === "違和感を溜め池に記録（ボットは起こしません）", "I2: the fixed wording");
  await shot(page, "01-mobile-390-light-enabled.png");
  await setMode(page, "dark");
  const sent: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") sent.push(new URL(r.url()).pathname); });
  const before = await page.locator("#drawer").boundingBox();
  await btn.tap();
  await page.locator(NOTE, { hasText: "溜め池に記録しました（ボット非起床）" }).waitFor({ timeout: 5_000 });
  const after = await page.locator("#drawer").boundingBox();
  expect(before!.height === after!.height, "I2: the result does not move the sheet");
  await shot(page, "02-mobile-390-dark-logged.png");
  expect(lines().length === 1 && lines()[0]!.quote === null, "I2: a blank tap is one line with quote null");
  expect(sent.join() === "/api/incidents", `I2: nothing else is sent (${sent.join()})`);
  expect(on.app.inbox!.pendingCount === 1, "I2: the card still waits");
  // force: the button is marked as done, and a finger does not wait for that to change.
  await btn.tap({ force: true });
  await Bun.sleep(700);
  await btn.tap({ force: true });
  await Bun.sleep(200);
  expect(lines().length === 1, "I2: the same tap is not logged twice");
  console.log("  ✓ I2 one tap logs one line and leaves the card alone");

  // I3
  const words = " なんか違う\n色が \"重い\" ";
  await page.locator("#commentInput").fill(words);
  expect((await page.locator(NOTE).textContent()) === "", "I3: typing clears the earlier result");
  await btn.tap();
  await page.locator(NOTE, { hasText: "溜め池に記録しました" }).waitFor({ timeout: 5_000 });
  expect(lines()[1]?.quote === words, "I3: the words are logged exactly");
  expect((await page.locator("#commentInput").inputValue()) === words, "I3: the draft stays");
  console.log("  ✓ I3 typed words are logged exactly and stay in the box");

  // I4
  await page.route("**/api/incidents", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false,"code":"incidents_write_failed","error":"x"}' }));
  // A second press at the same spot within 0.55 s is ignored on purpose (double-press.ts).
  await Bun.sleep(1_000);
  await page.locator("#commentInput").fill("もう一度");
  await btn.tap();
  await page.locator(NOTE, { hasText: "記録できませんでした" }).waitFor({ timeout: 5_000 });
  await page.unroute("**/api/incidents");
  await Bun.sleep(1_000);
  await btn.tap();
  await page.locator(NOTE, { hasText: "溜め池に記録しました" }).waitFor({ timeout: 5_000 });
  expect(lines()[2]?.quote === "もう一度", "I4: the second try is logged");
  console.log("  ✓ I4 a failure says so and can be tried again");

  // I6 (on the same page: the draft is still there)
  await page.locator('[data-testid="comment-close-btn"]').tap();
  await page.locator('[data-testid="open-clarify-btn"]:visible').tap();
  await page.locator('[data-testid="clarify-sheet"]').waitFor();
  expect((await page.locator(`#clarifySheet ${BTN}`).count()) === 0, "I6: わからん has no such button");
  await page.locator('[data-testid="clarify-close-btn"]').tap();
  await openSheet(page);
  expect((await page.locator("#commentInput").inputValue()) === "もう一度", "I6: the draft survives closing");
  expect(await page.locator('[data-testid="comment-send-btn"]').isEnabled(), "I6: the comment can still be sent");
  await page.context().close();
  console.log("  ✓ I6 わからん and the comment work as before");

  // I5: designs run side by side, each in a page of its own.
  const measured: Record<string, unknown> = {};
  await Promise.all([390, 412].flatMap((width) => ["ja-JP", "en-US"].map(async (locale) => {
    const p = await open(on.server.port!, { ...phone, viewport: { width, height: width === 390 ? 844 : 915 }, locale });
    await openSheet(p);
    await p.locator(BTN).tap();
    await p.locator(NOTE, { hasText: locale === "ja-JP" ? "溜め池に記録しました（ボット非起床）" : "Logged to pool (bot not woken)" }).waitFor({ timeout: 5_000 });
    for (const look of LOOKS) {
      const shown = await p.evaluate((l) => {
        const root = document.documentElement;
        if (l.design) root.dataset.design = l.design;
        else delete root.dataset.design;
        (window as Window & { swipedeckPrefs?: { set: (v: { scheme: string; mode: string }) => void } }).swipedeckPrefs?.set({ scheme: l.scheme, mode: l.mode });
        return { design: root.dataset.design ?? null, scheme: root.dataset.scheme, mode: root.dataset.mode };
      }, look);
      await p.evaluate(() => document.fonts.ready);
      await Bun.sleep(80);
      const o = await overflow(p);
      const where = `${width} ${locale} ${look.design ?? `standard/${look.scheme}`} ${look.mode}`;
      expect(shown.design === look.design && shown.mode === look.mode && (look.design || shown.scheme === look.scheme), `I5: ${where} is on screen (${JSON.stringify(shown)})`);
      expect(o.page[0]! <= o.page[1]! && o.sheet[0]! <= o.sheet[1]! && o.row[0]! <= o.row[1]! && o.outside === 0, `I5: ${where} overflows: ${JSON.stringify(o)}`);
      const h = await p.locator(BTN).evaluate((el) => Math.max(el.getBoundingClientRect().height, parseFloat(getComputedStyle(el, "::after").height) || 0));
      expect(h >= 44, `I5: ${where} is ${h}px to press`);
      if (look.scheme === "smoke") measured[where] = o;
    }
    await p.context().close();
  })));
  console.log(`  ✓ I5 no overflow in ${LOOKS.length} looks × 2 widths × 2 languages`);
  console.log(JSON.stringify(measured));

  const desk = await open(on.server.port!, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ja-JP" });
  await setMode(desk, "light");
  await openSheet(desk);
  await desk.locator(BTN).waitFor();
  await shot(desk, "04-desktop-light-enabled.png");
  await desk.context().close();
  console.log("incident-friction e2e: all passed");
} finally {
  await browser?.close();
  on.server.stop(true);
  off.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
