// Incident-report button end to end: real browser + real server, a temp incident file, synthetic cards only.
//   I1  without an incident file there is no button, badge, note or label anywhere in the page.
//   I2  one tap with nothing typed logs quote: null; the sheet, the card and the queue stay as they are.
//   I3  typed words are logged exactly and stay in the box; the same words are not logged twice.
//   I4  a failed write says so, and the button can be pressed again.
//   I7  a badge is optional: it is logged with its own words, then let go; a second tap or another card lets it go too.
//   I8  a failed write keeps the badge, and a slow one does not clear a badge chosen meanwhile.
//   I5  no sideways overflow at 390 and 412 px in every theme (each design, and the standard one in each color light and dark), ja and en; 44px to press;
//       the chosen badge stands out from the others, and every mark is seen at rest and chosen.
//   I9  each button has one line icon of ours, drawn, silent for a screen reader, and there is no emoji.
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
const BADGES = '[data-testid="incident-badges"]';
const badgeOf = (severity: string) => `[data-testid="incident-badge-${severity}"]`;
const KEYS = ["id", "ts", "bot", "item", "quote", "artifact", "trace_ref", "recovery", "cause_type", "cluster_hint", "stage", "severity", "severity_confirmed", "negative_flips", "wiki_record"];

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

async function seed(port: number, title = "一覧に担当者名を出す"): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/inbox/asks`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      agent: "DemoAgent", title, decide: "一覧の 1 行目に担当者名を出してよいか", question: "一覧の 1 行目に担当者名を出してよいですか?",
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
/** Every badge and whether it is chosen. */
const pressed = (page: Page) => page.locator(`${BADGES} button`).evaluateAll((els) => els.filter((el) => el.getAttribute("aria-pressed") !== "false").map((el) => (el as HTMLElement).dataset.severity).join());
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, name), animations: "disabled" });
const overflow = (page: Page) => page.evaluate(() => {
  const drawer = document.getElementById("drawer")!;
  const row = drawer.querySelector(".dr-voice")!;
  const band = drawer.querySelector(".incident-band")!;
  const edge = drawer.getBoundingClientRect().right;
  return {
    page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    sheet: [drawer.scrollWidth, drawer.clientWidth],
    row: [row.scrollWidth, row.clientWidth],
    band: [band.scrollWidth, band.clientWidth],
    outside: [...row.children, ...band.querySelectorAll("button")].filter((el) => el.getBoundingClientRect().right > edge + 0.5).length,
  };
});

/** Lowest contrasts in the row: a chosen badge's ring against a badge at rest, its words and its mark against its own fill, and every mark at rest. */
const looks = (page: Page) => page.locator(".incident-band button").evaluateAll((els) => {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const paint = (...colors: string[]) => {
    for (const c of ["#fff", getComputedStyle(document.getElementById("drawer")!).backgroundColor, ...colors]) {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
    }
    const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const out = { ring: Infinity, words: Infinity, mark: Infinity, restMark: Infinity };
  for (const el of els as HTMLElement[]) {
    const s = getComputedStyle(el);
    const mark = getComputedStyle(el.querySelector("svg")!);
    el.style.setProperty("transition", "none", "important");
    const rest = paint(s.backgroundColor);
    out.restMark = Math.min(out.restMark, ratio(paint(s.backgroundColor, mark.stroke), rest));
    if (!el.dataset.severity) continue;
    el.setAttribute("aria-pressed", "true");
    const fill = paint(s.backgroundColor);
    out.ring = Math.min(out.ring, ratio(paint(s.borderTopColor), rest));
    out.words = Math.min(out.words, ratio(paint(s.backgroundColor, s.color), fill));
    out.mark = Math.min(out.mark, ratio(paint(s.backgroundColor, mark.stroke), fill));
    el.setAttribute("aria-pressed", "false");
  }
  return out;
});

try {
  await Promise.all([seed(on.server.port!), seed(off.server.port!)]);
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });

  // I1
  const plain = await open(off.server.port!);
  await setMode(plain, "light");
  await openSheet(plain);
  expect((await plain.locator(`${BTN}, ${NOTE}, ${BADGES}, .incident-band, .incident-badge`).count()) === 0, "I1: no button or badge without a file");
  for (const word of ["インシデント報告", "Report incident", "致命的", "仕組みの穴", "モヤッと"]) expect(!(await plain.content()).includes(word), `I1: ${word} is nowhere in the page`);
  await shot(plain, "03-mobile-390-light-disabled.png");
  await plain.context().close();
  console.log("  ✓ I1 without an incident file nothing is in the page");

  // I2
  const page = await open(on.server.port!);
  await setMode(page, "light");
  await openSheet(page);
  const btn = page.locator(BTN);
  await btn.waitFor();
  expect((await btn.textContent()) === "インシデント報告" && (await btn.getAttribute("aria-label")) === "インシデント報告を記録（ボットは起こしません）" && (await page.locator(BADGES).getAttribute("aria-label")) === "インシデント報告の重み（任意）", "I2: the fixed wording");
  const badges = await page.locator(`${BADGES} button`).evaluateAll((els) => els.map((el) => [el.textContent, el.getAttribute("aria-label"), el.getAttribute("aria-pressed")]));
  expect(JSON.stringify(badges) === JSON.stringify([
    ["致命的", "致命的（1発アウト）", "false"],
    ["仕組みの穴", "仕組みの穴（再発しうる手順や監査の穴）", "false"],
    ["モヤッと", "モヤッと（好みや言い回しの引っかかり）", "false"],
  ]), `I2: the fixed badges, none chosen (${JSON.stringify(badges)})`);
  await shot(page, "01-mobile-390-light-enabled.png");
  // I9
  const marks = await page.locator(".incident-band button").evaluateAll((els) => els.map((el) => {
    const svg = el.querySelector("svg")!;
    const box = svg.getBoundingClientRect();
    const style = getComputedStyle(svg);
    return {
      count: el.querySelectorAll("svg").length, first: el.firstElementChild === svg, viewBox: svg.getAttribute("viewBox"), hidden: svg.getAttribute("aria-hidden"), focusable: svg.getAttribute("focusable"),
      size: [box.width, box.height].join("x"), line: [style.strokeWidth, style.strokeLinecap, style.strokeLinejoin, style.fill].join(" "),
      drawn: [...svg.children].every((part) => (part as SVGGeometryElement).getTotalLength() > 0), shape: svg.innerHTML,
    };
  }));
  for (const { shape, ...mark } of marks) expect(JSON.stringify(mark) === JSON.stringify({ count: 1, first: true, viewBox: "0 0 24 24", hidden: "true", focusable: "false", size: "15x15", line: "1.9px round round none", drawn: true }), `I9: one drawn line icon before the words (${JSON.stringify(mark)})`);
  expect(marks.length === 4 && new Set(marks.map((m) => m.shape)).size === 4, "I9: four different marks");
  // Digits and © have an emoji form too: only what is drawn as one by default counts.
  expect(!/\p{Emoji_Presentation}|\uFE0F/u.test((await page.locator("#drawer").textContent())!), "I9: no emoji in the comment sheet");
  console.log("  ✓ I9 four line icons of ours, no emoji");
  await setMode(page, "dark");
  const sent: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") sent.push(new URL(r.url()).pathname); });
  const before = await page.locator("#drawer").boundingBox();
  await btn.tap();
  await page.locator(NOTE, { hasText: "インシデント報告を記録しました（ボット非起床）" }).waitFor({ timeout: 5_000 });
  const after = await page.locator("#drawer").boundingBox();
  expect(before!.height === after!.height, "I2: the result does not move the sheet");
  expect(lines().length === 1 && lines()[0]!.quote === null, "I2: a blank tap is one line with quote null");
  expect(lines()[0]!.severity === null && lines()[0]!.severity_confirmed === false, "I2: no badge is severity null, unconfirmed");
  expect(Object.keys(lines()[0]!).join() === KEYS.join(), "I2: exactly the 15 keys");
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
  await page.locator(NOTE, { hasText: "インシデント報告を記録しました" }).waitFor({ timeout: 5_000 });
  expect(lines()[1]?.quote === words, "I3: the words are logged exactly");
  expect((await page.locator("#commentInput").inputValue()) === words, "I3: the draft stays");
  console.log("  ✓ I3 typed words are logged exactly and stay in the box");

  // I4
  await page.route("**/api/incidents", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false,"code":"incidents_write_failed","error":"x"}' }));
  // A second press at the same spot within 0.55 s is ignored on purpose (double-press.ts).
  await Bun.sleep(1_000);
  await page.locator("#commentInput").fill("もう一度");
  await btn.tap();
  await page.locator(NOTE, { hasText: "インシデント報告を記録できませんでした" }).waitFor({ timeout: 5_000 });
  await page.unroute("**/api/incidents");
  await Bun.sleep(1_000);
  await btn.tap();
  await page.locator(NOTE, { hasText: "インシデント報告を記録しました" }).waitFor({ timeout: 5_000 });
  expect(lines()[2]?.quote === "もう一度", "I4: the second try is logged");
  console.log("  ✓ I4 a failure says so and can be tried again");

  // I7
  const badge = (severity: string) => page.locator(badgeOf(severity));
  for (const [severity, label] of [["structural", "仕組みの穴"], ["minor", "モヤッと"], ["critical", "致命的"]] as const) {
    await Bun.sleep(1_000);
    await badge(severity).tap();
    expect((await pressed(page)) === severity, `I7: only ${severity} is chosen (${await pressed(page)})`);
    expect((await page.locator(NOTE).textContent()) === "", "I7: choosing clears the earlier result");
    const height = (await page.locator("#drawer").boundingBox())!.height;
    await btn.tap();
    await page.locator(NOTE).getByText(`インシデント報告を記録しました（${label}・ボット非起床）`, { exact: true }).waitFor({ timeout: 5_000 });
    expect((await page.locator("#drawer").boundingBox())!.height === height, "I7: the longer result does not move the sheet");
    expect((await pressed(page)) === "", "I7: the badge is let go once logged");
    expect(lines().at(-1)!.severity === severity && lines().at(-1)!.severity_confirmed === true, `I7: ${severity} is logged as confirmed`);
  }
  expect(Object.keys(lines().at(-1)!).join() === KEYS.join() && lines().length === 6, "I7: three more lines of 15 keys");
  await shot(page, "02-mobile-390-dark-logged.png");
  console.log(`  sample, no badge: ${JSON.stringify(lines()[0])}`);
  console.log(`  sample, badge:    ${JSON.stringify(lines().at(-1))}`);
  await Bun.sleep(1_000);
  await badge("structural").tap();
  await badge("minor").tap();
  expect((await pressed(page)) === "minor", "I7: a second badge replaces the first");
  await badge("minor").tap();
  expect((await pressed(page)) === "", "I7: the same badge again is none");
  await btn.tap();
  await page.locator(NOTE).getByText("インシデント報告を記録しました（ボット非起床）", { exact: true }).waitFor({ timeout: 5_000 });
  expect(lines().length === 7 && lines()[6]!.severity === null && lines()[6]!.severity_confirmed === false, "I7: a badge taken back is not logged");
  console.log("  ✓ I7 a badge is logged with its own words and let go");

  // I8
  await page.route("**/api/incidents", (r) => r.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false,"code":"incidents_write_failed","error":"x"}' }));
  await Bun.sleep(1_000);
  await badge("critical").tap();
  await btn.tap();
  await page.locator(NOTE, { hasText: "インシデント報告を記録できませんでした" }).waitFor({ timeout: 5_000 });
  expect((await pressed(page)) === "critical", "I8: a failure keeps the badge");
  await page.unroute("**/api/incidents");
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await page.route("**/api/incidents", async (r) => { await held; await r.continue(); });
  await Bun.sleep(1_000);
  await btn.tap();
  await badge("structural").tap();
  const answered = page.waitForResponse("**/api/incidents");
  release();
  await answered;
  await Bun.sleep(200);
  expect(lines().length === 8 && lines()[7]!.severity === "critical", "I8: the slow request carries the badge it was sent with");
  expect((await pressed(page)) === "structural", "I8: a badge chosen meanwhile stays");
  await page.unroute("**/api/incidents");
  console.log("  ✓ I8 a failure keeps the badge, a slow request leaves a newer one alone");

  // I6 (on the same page: the draft is still there)
  await page.locator('[data-testid="comment-close-btn"]').tap();
  await page.locator('[data-testid="open-clarify-btn"]:visible').tap();
  await page.locator('[data-testid="clarify-sheet"]').waitFor();
  expect((await page.locator(`#clarifySheet ${BTN}`).count()) === 0, "I6: わからん has no such button");
  await page.locator('[data-testid="clarify-close-btn"]').tap();
  await openSheet(page);
  expect((await page.locator("#commentInput").inputValue()) === "もう一度", "I6: the draft survives closing");
  expect(await page.locator('[data-testid="comment-send-btn"]').isEnabled(), "I6: the comment can still be sent");
  console.log("  ✓ I6 わからん and the comment work as before");

  // I7 again: another card. The badge chosen on the first one must not go with it.
  await seed(on.server.port!, "通知の時間帯");
  await page.waitForFunction(() => document.querySelector(".led")?.textContent?.includes("2"), undefined, { timeout: 15_000 });
  await badge("critical").tap();
  expect((await pressed(page)) === "critical", "I7: chosen on the first card");
  const first = await page.locator("#drawerTarget").textContent();
  await page.locator('[data-testid="comment-close-btn"]').tap();
  await page.locator("#drawer").waitFor({ state: "hidden" });
  await page.locator('[data-testid="card-in-next-btn"]').tap();
  await openSheet(page);
  expect((await page.locator("#drawerTarget").textContent()) !== first, "I7: the sheet is about the other card");
  expect((await pressed(page)) === "", "I7: another card starts without a badge");
  await btn.tap();
  await page.locator(NOTE).getByText("インシデント報告を記録しました（ボット非起床）", { exact: true }).waitFor({ timeout: 5_000 });
  expect(lines().length === 9 && lines()[8]!.severity === null && lines()[8]!.trace_ref !== lines()[0]!.trace_ref, "I7: the other card is logged without it");
  await page.context().close();
  console.log("  ✓ I7 another card starts without a badge");

  // I5: designs run side by side, each in a page of its own.
  const measured: Record<string, unknown> = {};
  const faintest = { ring: Infinity, words: Infinity, mark: Infinity, restMark: Infinity };
  // Worst case over every look × width × language: overflow in px (must be 0), shortest button, most text rows in one button (must be 1).
  const worst = { overflow: 0, press: Infinity, height: Infinity, rows: 0, checks: 0 };
  await Promise.all([390, 412].flatMap((width) => ["ja-JP", "en-US"].map(async (locale) => {
    const p = await open(on.server.port!, { ...phone, viewport: { width, height: width === 390 ? 844 : 915 }, locale });
    await openSheet(p);
    // The longest result there is.
    await p.locator(badgeOf("structural")).tap();
    await p.locator(BTN).tap();
    await p.locator(NOTE).getByText(locale === "ja-JP" ? "インシデント報告を記録しました（仕組みの穴・ボット非起床）" : "Incident report logged (Structural · bot not woken)", { exact: true }).waitFor({ timeout: 5_000 });
    if (locale === "en-US") {
      const texts = await p.locator(".incident-band button").evaluateAll((els) => els.map((el) => `${el.textContent}|${el.getAttribute("aria-label")}`).join("\n"));
      expect((await p.locator(BADGES).getAttribute("aria-label")) === "Incident severity (optional)", "I5: the English severity group label");
      expect(texts === "Critical|Critical (one-strike severe issue)\nStructural|Structural (repeatable process or audit gap)\nMinor|Minor (style, tempo, or preference issue)\nReport incident|Log incident report without waking bot", `I5: the English wording (${texts})`);
    }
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
      expect(o.page[0]! <= o.page[1]! && o.sheet[0]! <= o.sheet[1]! && o.row[0]! <= o.row[1]! && o.band[0]! <= o.band[1]! && o.outside === 0, `I5: ${where} overflows: ${JSON.stringify(o)}`);
      const size = await p.locator(".incident-band button").evaluateAll((els) => els.map((el) => Math.min(el.getBoundingClientRect().width, Math.max(el.getBoundingClientRect().height, parseFloat(getComputedStyle(el, "::after").height) || 0))));
      expect(size.length === 4 && Math.min(...size) >= 44, `I5: ${where} is ${size}px to press`);
      // Each button keeps its words on one line and uncut (its 44px press area is checked above, through ::after).
      const fit = await p.locator(".incident-band button").evaluateAll((els) => els.map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const style = getComputedStyle(el);
        return { cut: Math.max(0, el.scrollWidth - el.clientWidth), height: el.getBoundingClientRect().height, rows: Math.round(range.getBoundingClientRect().height / (parseFloat(style.fontSize) * 1.5)) || 1 };
      }));
      expect(fit.every((f) => f.cut === 0 && f.rows === 1), `I5: ${where} a button is cut or wrapped: ${JSON.stringify(fit)}`);
      worst.overflow = Math.max(worst.overflow, o.page[0]! - o.page[1]!, o.sheet[0]! - o.sheet[1]!, o.row[0]! - o.row[1]!, o.band[0]! - o.band[1]!, o.outside, ...fit.map((f) => f.cut));
      worst.press = Math.min(worst.press, ...size);
      worst.height = Math.min(worst.height, ...fit.map((f) => f.height));
      worst.rows = Math.max(worst.rows, ...fit.map((f) => f.rows));
      worst.checks++;
      const seen = await looks(p);
      expect(seen.ring >= 3 && seen.words >= 4.5 && seen.mark >= 3 && seen.restMark >= 3, `I5: ${where} a badge is hard to see: ${JSON.stringify(seen)}`);
      for (const key of Object.keys(faintest) as (keyof typeof faintest)[]) faintest[key] = Math.min(faintest[key], seen[key]);
      if (look.scheme === "smoke") measured[where] = o;
    }
    await p.context().close();
  })));
  console.log(`  ✓ I5 no overflow in ${LOOKS.length} looks × 2 widths × 2 languages`);
  console.log(JSON.stringify(measured));
  console.log(`  I5 measured: ${worst.checks} looks-checks (${LOOKS.length} looks × 4), worst overflow ${worst.overflow}px, shortest visible button ${worst.height}px, smallest press area ${worst.press}px, most rows in one button ${worst.rows}`);
  console.log(`  lowest contrast of a chosen badge: ring ${faintest.ring.toFixed(2)}, words ${faintest.words.toFixed(2)}, icon ${faintest.mark.toFixed(2)}; icon at rest ${faintest.restMark.toFixed(2)}`);

  const desk = await open(on.server.port!, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ja-JP" });
  await setMode(desk, "light");
  await openSheet(desk);
  await desk.locator(badgeOf("structural")).click();
  // The pointer goes away, so that no hover is in the picture.
  await desk.mouse.move(0, 0);
  await Bun.sleep(300);
  await shot(desk, "04-desktop-light-enabled.png");
  await desk.context().close();
  console.log("incident-friction e2e: all passed");
} finally {
  await browser?.close();
  on.server.stop(true);
  off.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
