// Quick replies end to end: real browser + real server, a temp file for the saved ones, synthetic cards only.
//   Q1  the closed sheet: one sideways row of short labels, the button beside it, nothing selected, no incident row.
//   Q2  one tap selects; the summary shows what is selected and clears it; the button opens and closes the list.
//   Q3  sending: the bot gets every selected instruction in full, together with the typed words.
//   Q4  a built-in one can be hidden; 「隠した既定を戻す」 is there only while one is.
//   Q5  a long one of the owner's is added, edited and deleted; the counter, the blank heading, the doubled one, a failed save.
//   Q6  two browsers show a change within a moment, without a reload, and words being typed are left alone.
//   Q7  phrases an earlier version kept in the browser move to the server once.
//   Q8  わからん shows the same list, and a tap writes the whole instruction into the note.
//   Q9  the demo: everything works in the browser alone, nothing is written on the server, no error.
//   Q10 every theme (each design, and the standard one in each color light and dark) x 320 / 390 / 412 / 1280 / 1440 x ja and en:
//       nothing overflows sideways, everything has 44px to press, words and marks can be seen.
//   Q11 no motion when the owner asked for none.
//   Q12 taken back (取り消す) after sending a comment: the words and the selected instructions come back on that card, on a phone
//       and on a PC; an edit is what gets sent; a memo kept with メモとして添える survives; nothing reaches the next card.
//   Q13 dock and attachment hit areas, and the comment field after picking a phrase and a PNG.
// Captures into SWIPEDECK_SHOTS_DIR, or .jade/preview/ (untracked).

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { surfaces } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { BUILT_IN_QUICK_REPLIES, defaultQuickReplies, type QuickReplies } from "../../src/shared/quick-replies";
import { PRESET_SCHEME_IDS, THEME_MODES } from "../../src/shared/themes";

const SHOTS = process.env.SWIPEDECK_SHOTS_DIR ? resolve(process.env.SWIPEDECK_SHOTS_DIR) : join(resolve(import.meta.dir, "../.."), ".jade", "preview");
const TOKEN = "quick-replies-e2e-token-".padEnd(48, "q");
const id = (name: string) => `[data-testid="${name}"]`;
const [ROW, TOGGLE, PANEL, SUMMARY, EDITOR, ITEM, RESTORE, MSG] = ["prompt-row", "prompt-toggle", "prompt-panel", "prompt-summary", "prompt-editor", "prompt-item", "prompt-restore", "prompt-msg"].map(id) as [string, string, string, string, string, string, string, string];
const JA = BUILT_IN_QUICK_REPLIES.map((b) => b.ja);
const EN = BUILT_IN_QUICK_REPLIES.map((b) => b.en);
const LONG = {
  id: "meta-lens",
  label: "メタ視点で再点検",
  prompt: "いったん作業の手を止めて、次の順に考え直して。\n1. この依頼の本当の目的は何か。言われた作業だけをこなす形になっていないか\n2. いまの案が外れるとしたら、どの前提が崩れたときか\n3. 半年後に読み返したとき、残す価値があるのはどの部分か\n最後に、続ける・減らす・やめるのどれがよいかを、理由を添えて一つだけ選んで。",
};
const SECOND = { id: "for-newcomer", label: "はじめての人向けに", prompt: "はじめて読む人にも伝わるように、専門用語を減らして言い換えて。省いた前提があれば最初に補って。" };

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

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipeduck-quick-replies-e2e-")));
mkdirSync(SHOTS, { recursive: true });
const start = (name: string, over: { demoMode?: boolean } = {}) => {
  const file = join(tmp, name, "quick-replies.json");
  const live = startServer({
    host: "127.0.0.1", port: 0, providers: "inbox", inboxToken: TOKEN, liveEnabled: true, questionGateEnabled: true,
    runner: async () => { throw new Error("the Orca CLI must not run in this test"); },
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }), allowedHosts: buildAllowedHosts(""),
    lexiconPath: null, historyStorePath: null, inboxStorePath: null, quickRepliesPath: file,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "none"), assetsDir: join(tmp, "none") }), log: () => {}, ...over,
  });
  return {
    file, live, port: live.server.port!, stop: () => live.server.stop(true),
    saved: () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as QuickReplies) : null),
    put: (q: Partial<QuickReplies>) => void live.app.quickReplies.set({ ...defaultQuickReplies(), ...q }),
  };
};
type Server = ReturnType<typeof start>;
const main = start("main");
const sync = start("sync");
const legacy = start("legacy");
const demo = start("demo", { demoMode: true });
/** The measuring pages and the captures: the owner's own, long and short, and one built-in hidden so that every button is there. */
const looksServer = start("looks");
const shotsServer = start("shots");
const undoServer = start("undo");
const undoMemoServer = start("undo-memo");

/** Every look on offer: a design has a fixed mode; the standard one takes a color scheme and a mode. */
const LOOKS: { design: string | null; scheme: string; mode: string }[] = [
  ...surfaces.map(({ id: design, mode }) => ({ design, scheme: "ink", mode })),
  ...PRESET_SCHEME_IDS.flatMap((scheme) => THEME_MODES.map((mode) => ({ design: null, scheme, mode }))),
];

async function seed({ port }: Server): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/inbox/asks`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      agent: "DemoAgent", title: "一覧に担当者名を出す", decide: "一覧の 1 行目に担当者名を出してよいか", question: "一覧の 1 行目に担当者名を出してよいですか?",
      options: [{ label: "出す", detail: "誰の作業かすぐ分かる" }, { label: "今のまま", detail: "1 行目は日付だけ" }], recommended: 0,
    }),
  });
  expect(res.status === 201, "the sample card is accepted");
  return ((await res.json()) as { id: string }).id;
}

let browser: Browser | null = null;
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "ja-JP", hasTouch: true, isMobile: true } satisfies BrowserContextOptions;
const desktop = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ja-JP" } satisfies BrowserContextOptions;
const errors: string[] = [];
async function open({ port }: Server, over: BrowserContextOptions = phone, before?: () => void): Promise<Page> {
  const context = await browser!.newContext({ ...over, serviceWorkers: "block" });
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const first = page.waitForResponse((r) => r.url().endsWith("/api/quick-replies"));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  await first;
  await page.locator(`${id("card-title")}:visible`).first().waitFor({ timeout: 10_000 });
  return page;
}
async function setLook(page: Page, look: { design?: string | null; scheme: string; mode: string }) {
  return page.evaluate((l) => {
    const root = document.documentElement;
    if (l.design) root.dataset.design = l.design;
    else delete root.dataset.design;
    (window as Window & { swipedeckPrefs?: { set: (v: { scheme: string; mode: string }) => void } }).swipedeckPrefs?.set({ scheme: l.scheme, mode: l.mode });
    return { design: root.dataset.design ?? null, scheme: root.dataset.scheme, mode: root.dataset.mode };
  }, look);
}
async function openSheet(page: Page): Promise<void> {
  await page.locator(id("dock-comment-btn")).click();
  await page.locator(id("comment-drawer")).waitFor();
  await Bun.sleep(350);
}
/** Opens or folds the list and waits until it stands still. */
async function fold(page: Page, open: boolean): Promise<void> {
  await page.locator(TOGGLE).click();
  await page.waitForFunction((want) => {
    const panel = document.querySelector<HTMLElement>('[data-testid="prompt-panel"]')!;
    return panel.dataset.open === String(want) && panel.getAnimations().length === 0;
  }, open);
}
async function add(page: Page, item: { label?: string; prompt: string }): Promise<void> {
  await page.locator(id("prompt-add")).click();
  if (item.label) await page.locator(id("prompt-label-input")).fill(item.label);
  await page.locator(id("prompt-text-input")).fill(item.prompt);
  await page.locator(id("prompt-save")).click();
  await page.locator(EDITOR).waitFor({ state: "hidden" });
}
const texts = (page: Page, selector: string) => page.locator(selector).allTextContents();
const chips = (page: Page) => texts(page, `${ROW} .chip`);
const until = async (what: string, ok: () => boolean | Promise<boolean>) => {
  for (const end = Date.now() + 5_000; Date.now() < end; await Bun.sleep(40)) if (await ok()) return;
  throw new Error(`timed out: ${what}`);
};
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, name), animations: "disabled" });

/** What is on screen in the comment sheet: sideways overflow, the smallest thing to press, and the faintest words and marks. */
const measure = (page: Page) => page.evaluate(() => {
  const drawer = document.getElementById("drawer")!;
  const host = document.getElementById("drawerChips")!;
  const shown = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  const over = [document.documentElement, document.body, drawer, host, ...host.querySelectorAll(".prompt-bar, .prompt-summary, .prompt-panel, .prompt-list, .prompt-item, .prompt-foot, .prompt-editor")]
    .filter((el) => el === document.documentElement || shown(el)).map((el) => el.scrollWidth - el.clientWidth);
  const edge = drawer.getBoundingClientRect();
  // The row scrolls sideways on purpose; everything else has to end inside the sheet.
  const outside = [...host.querySelectorAll("button, input, textarea")].filter((el) => shown(el) && !el.closest(".prompt-row") && (el.getBoundingClientRect().right > edge.right + 0.5 || el.getBoundingClientRect().left < edge.left - 0.5)).length;

  const press: [string, number][] = [];
  for (const el of host.querySelectorAll("button, input, textarea")) {
    if (!shown(el)) continue;
    const box = el.getBoundingClientRect();
    const after = getComputedStyle(el, "::after");
    press.push([el.getAttribute("data-testid")!, Math.min(box.width, Math.max(box.height, after.content === "none" ? 0 : parseFloat(after.height) || 0))]);
  }

  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const light = (stack: string[]) => {
    for (const c of ["#fff", ...stack]) {
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
    }
    const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const under = (el: Element | null): string[] => (el ? [...under(el === drawer ? null : el.parentElement), getComputedStyle(el).backgroundColor] : []);
  const contrast = (el: Element, color: string) => {
    const fill = under(el);
    const [a, b] = [light(fill), light([...fill, color])];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const words: [string, number][] = [];
  const marks: [string, number][] = [];
  const name = (el: Element) => el.getAttribute("data-testid") ?? String(el.getAttribute("class"));
  for (const el of host.querySelectorAll(".chip, .prompt-toggle, .prompt-summary-text, .prompt-name, .prompt-full, .prompt-text-btn, .prompt-field-name, .prompt-count, .prompt-field, .btn:not(:disabled)")) {
    if (shown(el)) words.push([name(el), contrast(el, getComputedStyle(el).color)]);
  }
  for (const el of host.querySelectorAll("svg")) {
    if (shown(el) && getComputedStyle(el).opacity === "1") marks.push([name(el.closest("button")!), contrast(el.parentElement!, getComputedStyle(el).stroke)]);
  }
  for (const el of host.querySelectorAll('.prompt-pick[aria-pressed="false"] .prompt-check')) if (shown(el)) marks.push(["prompt-check", contrast(el.parentElement!, getComputedStyle(el).borderTopColor)]);
  const least = (list: [string, number][]) => list.reduce((a, b) => (b[1] < a[1] ? b : a), ["-", Infinity]);
  const rows = new Set([...host.querySelectorAll(".prompt-row .chip")].map((c) => Math.round(c.getBoundingClientRect().top))).size;
  const top = drawer.getBoundingClientRect().top;
  return { over: Math.max(...over), outside, press: least(press), words: least(words), marks: least(marks), rows, top, count: press.length };
});

/** Count consecutive integer CSS pixels that actually dispatch to the control, including its pseudo-elements. */
const hitTargets = (page: Page, selector: string, grid = false) => page.locator(selector).evaluateAll((buttons, grid) =>
  buttons.map(button => {
    const r = button.getBoundingClientRect();
    const x = Math.floor(r.left + r.width / 2), y = Math.floor(r.top + r.height / 2);
    const hit = (x: number, y: number) => button.contains(document.elementFromPoint(x, y));
    const span = (center: number, check: (n: number) => boolean) => {
      if (!check(center)) return 0;
      let start = center, end = center;
      while (check(start - 1)) start--;
      while (check(end + 1)) end++;
      return end - start + 1;
    };
    const height = span(y, row => hit(x, row));
    if (!grid) return { height };
    const width = span(x, col => hit(col, y));
    let hits = 0;
    for (let row = y - 22; row < y + 22; row++) {
      for (let col = x - 22; col < x + 22; col++) if (hit(col, row)) hits++;
    }
    return { height, width, hits };
  }), grid);

async function checkCommentTargets() {
  const failures: string[] = [];
  for (const locale of ["ja-JP", "en-US"]) for (const design of ["carbon", null]) {
    for (const [width, height] of [[320, 568], [390, 844], [412, 915], [844, 390], [1280, 800], [1440, 900]] as const) {
      const where = `${width}x${height} ${locale} ${design ?? "standard"}`;
      const page = await open(main, { ...(width < 900 ? phone : desktop), locale, viewport: { width, height }, reducedMotion: "reduce" });
      const mode = design ? "dark" : "light";
      const look = await setLook(page, { design, scheme: "ink", mode });
      expect(look.design === design && look.mode === mode, where);
      await page.evaluate(() => document.fonts.ready);
      const dock = (await hitTargets(page, "#dock .dock-btn")).map(b => b.height);
      if (dock.length !== 4 || Math.min(...dock) < 44) failures.push(`${where} dock ${dock}`);
      await openSheet(page);
      const first = page.locator("#drawerChips .chip").first();
      if (width < 900) await first.tap();
      else await first.click();
      await page.locator("#drawer .prompt-summary").waitFor();
      await page.setInputFiles("#commentAttachInput", join(import.meta.dir, "../../public/icons/icon-192.png"));
      await page.locator("#commentStaging .kind-image:not([data-uploading])").waitFor();
      const [remove] = await hitTargets(page, "#commentStaging .staged-remove", true);
      if (!remove || remove.height < 44 || (remove.width ?? 0) < 44 || remove.hits !== 44 * 44) {
        failures.push(`${where} remove ${JSON.stringify(remove)}`);
      }
      // Read in place, before any action that could scroll the input into view.
      const layout = await page.locator("#commentInput").evaluate(input => {
        const r = input.getBoundingClientRect();
        const center = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === input;
        const overlap = [...document.querySelectorAll("#noteSave, #commentSend")].reduce((area, btn) => {
          const b = btn.getBoundingClientRect();
          return area + Math.max(0, Math.min(r.right, b.right) - Math.max(r.left, b.left)) *
            Math.max(0, Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top));
        }, 0);
        return { center, overlap, overflow: document.documentElement.scrollWidth - innerWidth };
      });
      console.log("Q13", where, JSON.stringify({ dock, remove, ...layout }));
      if (layout.overflow || (width === 844 && (layout.overlap || !layout.center))) failures.push(`${where} input ${JSON.stringify(layout)}`);
      if (width === 844 && !design && locale === "ja-JP") await shot(page, "comment-844x390-light.png");
      await page.context().close();
    }
  }
  expect(!failures.length, failures.join("\n"));
}

try {
  await Promise.all([main, sync, legacy, looksServer, shotsServer].map(seed));
  // Each look comments on three cards, and each stays waiting on the server: ten is plenty.
  for (let i = 0; i < 10; i++) await seed(undoServer);
  await seed(undoMemoServer);
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });

  await checkCommentTargets();

  const journey = async () => {
    // Q1
    const page = await open(main);
    await openSheet(page);
    const bar = await page.locator(ROW).evaluate((row) => ({ more: row.scrollWidth > row.clientWidth, bar: getComputedStyle(row).scrollbarWidth, tops: new Set([...row.children].map((c) => Math.round(c.getBoundingClientRect().top))).size }));
    expect(JA.length === 5 && JSON.stringify(await chips(page)) === JSON.stringify(JA.map((b) => b.label)), `Q1: the five, in order (${await chips(page)})`);
    expect(bar.more && bar.bar === "none" && bar.tops === 1, `Q1: one row that scrolls sideways without a bar (${JSON.stringify(bar)})`);
    const toggle = page.locator(TOGGLE);
    expect((await toggle.textContent()) === "定型文" && (await toggle.getAttribute("aria-expanded")) === "false" && (await toggle.locator("svg").count()) === 1, "Q1: the button beside the row");
    expect(await page.locator(SUMMARY).isHidden() && await page.locator(PANEL).isHidden(), "Q1: no summary, and the list is folded");
    expect((await page.locator('[data-testid^="incident"], .incident-band').count()) === 0, "Q1: no incident row");
    expect(!/\p{Emoji_Presentation}|\uFE0F/u.test((await page.locator("#drawer").textContent())!), "Q1: no emoji in the sheet");
    // A finger moves the row, not the sheet: the last one can be reached and pressed.
    await page.locator(id("quick-chip-4")).scrollIntoViewIfNeeded();
    await page.locator(id("quick-chip-4")).tap();
    expect((await page.locator(id("quick-chip-4")).getAttribute("aria-pressed")) === "true", "Q1: the last one can be reached");
    await page.locator(id("quick-chip-4")).tap();
    console.log("  ✓ Q1 one sideways row of five, the button beside it");

    // Q2
    await page.locator(id("quick-chip-3")).tap();
    await page.locator(id("quick-chip-0")).tap();
    expect((await toggle.textContent()) === "定型文 (2)", "Q2: the button counts");
    expect((await page.locator(id("prompt-summary-text")).textContent()) === `${JA[0]!.prompt} / ${JA[3]!.prompt}`, "Q2: the summary, in the order on screen");
    expect((await page.locator(SUMMARY).evaluate((el) => el.getBoundingClientRect().height)) <= 44, "Q2: the summary is one line");
    await fold(page, true);
    expect((await toggle.getAttribute("aria-expanded")) === "true" && await page.locator(SUMMARY).isHidden(), "Q2: opened, the summary makes room");
    expect((await page.locator(ITEM).count()) === 5 && (await page.locator(`${PANEL} [aria-pressed="true"]`).count()) === 2, "Q2: the list knows what is selected");
    const pick = page.locator(id("prompt-pick-builtin:blindspots"));
    await pick.tap();
    expect((await page.locator(id("quick-chip-1")).getAttribute("aria-pressed")) === "true", "Q2: a tap in the list selects the chip too");
    const box = await page.locator(PANEL).evaluate((el) => ({ h: el.getBoundingClientRect().height, scroll: el.querySelector(".prompt-list")!.scrollHeight > el.querySelector(".prompt-list")!.clientHeight }));
    expect(box.h <= 360 && box.scroll, `Q2: the list has a limited height and scrolls inside (${JSON.stringify(box)})`);
    expect(await page.locator(id("comment-send-btn")).evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight), "Q2: the send button stays on screen");
    await fold(page, false);
    await page.locator(id("prompt-summary-clear")).tap();
    expect((await toggle.textContent()) === "定型文" && await page.locator(SUMMARY).isHidden() && (await page.locator('#drawer [aria-pressed="true"]').count()) === 0, "Q2: × clears them all");
    await fold(page, true);
    await page.keyboard.press("Escape");
    expect((await toggle.getAttribute("aria-expanded")) === "false" && await page.locator("#drawer").isVisible(), "Q2: Escape folds the list, not the sheet");
    console.log("  ✓ Q2 select, summary, clear, open and close");

    // Q4
    await fold(page, true);
    expect(await page.locator(RESTORE).isHidden(), "Q4: nothing to bring back yet");
    expect((await page.locator(id("prompt-remove-builtin:minimal-first")).getAttribute("aria-label")) === "この定型文を隠す" && (await page.locator(`${ITEM} [data-testid^="prompt-edit-"]`).count()) === 0, "Q4: a built-in one can only be hidden");
    await page.locator(id("prompt-remove-builtin:minimal-first")).tap();
    await until("Q4: hidden", async () => (await page.locator(ITEM).count()) === 4);
    expect(!(await chips(page)).includes(JA[3]!.label) && (await page.locator(RESTORE).textContent()) === "隠した既定を戻す", "Q4: gone from the row, and the way back is there");
    expect(main.saved()!.hiddenBuiltIns.join() === "builtin:minimal-first", "Q4: saved on the server");
    await page.locator(RESTORE).tap();
    await until("Q4: back", async () => (await page.locator(ITEM).count()) === 5);
    expect(await page.locator(RESTORE).isHidden() && main.saved()!.hiddenBuiltIns.length === 0 && (await chips(page))[3] === JA[3]!.label, "Q4: back in its place, and nothing left to bring back");
    console.log("  ✓ Q4 hide a built-in one and bring it back");

    // Q5
    await page.locator(id("prompt-add")).tap();
    expect(await page.locator(id("prompt-save")).isDisabled() && (await page.locator(id("prompt-count")).textContent()) === "0/600", "Q5: an empty form cannot be saved");
    expect(JSON.stringify(await texts(page, `${EDITOR} label`)) === JSON.stringify(["見出し（短く・任意）", "指示文（長文OK・最大600文字）"]), "Q5: the two fields");
    const max = "あ".repeat(299) + "\n" + "い".repeat(300);
    await page.locator(id("prompt-text-input")).fill(max);
    expect((await page.locator(id("prompt-count")).textContent()) === "600/600", "Q5: the counter");
    // A save that fails keeps the words, says so, and works the second time.
    await page.route("**/api/quick-replies", (r) => (r.request().method() === "PUT" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"ok":false,"error":"x"}' }) : r.continue()));
    await page.locator(id("prompt-save")).tap();
    await page.locator(MSG, { hasText: "保存できませんでした" }).waitFor();
    expect((await page.locator(id("prompt-text-input")).inputValue()) === max && main.saved()!.custom.length === 0, "Q5: a failed save keeps the words");
    await page.unroute("**/api/quick-replies");
    // A second press at the same spot within 0.55 s is ignored on purpose (double-press.ts).
    await Bun.sleep(700);
    await page.locator(id("prompt-save")).tap();
    await page.locator(EDITOR).waitFor({ state: "hidden" });
    expect(main.saved()!.custom[0]!.prompt === max && main.saved()!.custom[0]!.label === "あ".repeat(18), "Q5: 600 characters are kept, a blank heading is their first 18");
    const own = main.saved()!.custom[0]!.id;
    await page.locator(id(`prompt-edit-${own}`)).tap();
    expect((await page.locator(id("prompt-text-input")).inputValue()) === max, "Q5: editing starts from the saved words");
    await page.locator(id("prompt-label-input")).fill(LONG.label);
    await page.locator(id("prompt-text-input")).fill(LONG.prompt);
    await page.locator(id("prompt-save")).tap();
    await page.locator(EDITOR).waitFor({ state: "hidden" });
    expect(JSON.stringify(main.saved()!.custom) === JSON.stringify([{ ...LONG, id: own }]), "Q5: edited in place");
    expect((await chips(page))[0] === LONG.label && (await page.locator(`${ROW} .chip`).first().getAttribute("data-testid")) === "custom-chip-0", "Q5: the owner's own come first");
    expect((await page.locator(`${ITEM} .prompt-full`).first().evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))) === 2, "Q5: a long one is shown on two lines");
    await page.locator(id("prompt-add")).tap();
    await page.locator(id("prompt-text-input")).fill(` ${JA[1]!.prompt} `);
    await page.locator(id("prompt-save")).tap();
    await page.locator(MSG, { hasText: "同じ定型文がすでにあります" }).waitFor();
    await page.locator(id("prompt-cancel")).tap();
    expect(await page.locator(EDITOR).isHidden() && main.saved()!.custom.length === 1, "Q5: the same one twice is refused, and やめる leaves the form");
    await add(page, SECOND);
    const second = main.saved()!.custom[1]!.id;
    expect((await page.locator(id(`prompt-remove-${second}`)).getAttribute("aria-label")) === "この定型文を削除", "Q5: one's own is deleted, not hidden");
    await page.locator(id(`prompt-remove-${second}`)).tap();
    await until("Q5: deleted", async () => (await page.locator(ITEM).count()) === 6);
    expect(main.saved()!.custom.map((c) => c.id).join() === own, "Q5: only that one is gone");
    console.log("  ✓ Q5 add, edit and delete a long one; a failed save; the same one twice");

    // Q8 (the same page, the same list)
    await fold(page, false);
    await page.locator(id("comment-close-btn")).tap();
    await page.locator(`${id("open-clarify-btn")}:visible`).tap();
    await page.locator(id("clarify-sheet")).waitFor();
    expect(JSON.stringify(await texts(page, "#clarifyQuickChips .chip")) === JSON.stringify([LONG.label, ...JA.map((b) => b.label)]), "Q8: the same list in the same order");
    await page.locator(id("clarify-custom-chip-0")).tap();
    await page.locator(id("clarify-quick-chip-0")).tap();
    expect((await page.locator("#clarifyNote").inputValue()) === `${LONG.prompt} / ${JA[0]!.prompt}`, "Q8: a tap writes the whole instruction");
    const sheet = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, press: Math.min(...[...document.querySelectorAll("#clarifyQuickChips .chip")].map((c) => Math.min(c.getBoundingClientRect().width, Math.max(c.getBoundingClientRect().height, parseFloat(getComputedStyle(c, "::after").height) || 0)))) }));
    expect(sheet.over === 0 && sheet.press >= 44, `Q8: fits, 44px to press (${JSON.stringify(sheet)})`);
    await page.locator("#clarifyNote").fill("");
    await page.locator(id("clarify-close-btn")).tap();
    console.log("  ✓ Q8 わからん has the same list and takes the whole instruction");

    // Q3, last: the card leaves the deck.
    await openSheet(page);
    await page.locator(id("custom-chip-0")).tap();
    await page.locator(id("quick-chip-0")).tap();
    await page.locator("#commentInput").fill("色だけは今のままで");
    const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/comment"));
    await page.locator(id("comment-send-btn")).tap();
    await page.locator("#undoToast:not([hidden])").waitFor();
    await page.locator("#sendNowBtn").tap();
    const body = (await sent).postDataJSON() as { text: string; chips: string[] };
    expect(body.text === "色だけは今のままで" && JSON.stringify(body.chips) === JSON.stringify([LONG.prompt, JA[0]!.prompt]), `Q3: the page sends them in full (${JSON.stringify(body)})`);
    const asks = () => fetch(`http://127.0.0.1:${main.port}/api/inbox/asks/${mainAsk}`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.text());
    await until("Q3: the comment reaches the bot", async () => (await asks()).includes("色だけは今のままで"));
    const reply = await asks();
    for (const part of [LONG.prompt, JA[0]!.prompt]) expect(reply.includes(JSON.stringify(part).slice(1, -1)), `Q3: the bot reads the whole instruction (${reply})`);
    await page.context().close();
    console.log("  ✓ Q3 the bot gets every selected instruction in full with the typed words");
  };

  const twoBrowsers = async () => {
    const [pc, mobile] = await Promise.all([open(sync, desktop), open(sync)]);
    await Promise.all([openSheet(pc), openSheet(mobile)]);
    await Promise.all([fold(pc, true), fold(mobile, true)]);
    // The phone is in the middle of typing one of its own.
    await mobile.locator(id("prompt-add")).tap();
    await mobile.locator(id("prompt-text-input")).fill("書きかけ");
    const t0 = Date.now();
    await add(pc, LONG);
    await until("Q6: the phone shows it", async () => (await chips(mobile))[0] === LONG.label);
    const took = Date.now() - t0;
    expect((await mobile.locator(id("prompt-text-input")).inputValue()) === "書きかけ", "Q6: words being typed are left alone");
    await mobile.locator(id("prompt-save")).tap();
    await until("Q6: the PC shows the phone's", async () => (await chips(pc))[1] === "書きかけ");
    await pc.locator(id("prompt-remove-builtin:drop-or-subtract")).click();
    await until("Q6: hidden on both", async () => !(await chips(mobile)).includes(JA[0]!.label));
    expect(sync.saved()!.custom.length === 2 && sync.saved()!.hiddenBuiltIns.length === 1, "Q6: neither undid the other");
    await Promise.all([pc.context().close(), mobile.context().close()]);
    console.log(`  ✓ Q6 two browsers stay the same without a reload (${took} ms from the first key to the other screen)`);
  };

  const migration = async () => {
    // Written before the first page load only: a reload must not bring them back.
    const page = await open(legacy, phone, () => {
      if (localStorage.getItem("seeded")) return;
      localStorage.setItem("seeded", "1");
      localStorage.setItem("swipedeck.customChips", JSON.stringify(["スクショも添えて", "  スクショも添えて ", "盲点・抜け漏れ・過剰設計がないか点検して", "LGTM ship it"]));
    });
    await openSheet(page);
    await until("Q7: moved", async () => (await chips(page)).length === 7);
    expect(JSON.stringify(legacy.saved()!.custom.map((c) => c.prompt)) === JSON.stringify(["スクショも添えて", "LGTM ship it"]), "Q7: moved once each, without those already there");
    expect((await page.evaluate(() => localStorage.getItem("swipedeck.customChips"))) === null, "Q7: nothing is left behind");
    await page.reload();
    await page.locator(`${id("card-title")}:visible`).first().waitFor();
    await Bun.sleep(400);
    expect(legacy.saved()!.custom.length === 2, "Q7: a reload does not add them again");
    await page.context().close();
    console.log("  ✓ Q7 phrases kept in the browser move to the server once");
  };

  const demoOnly = async () => {
    const failed: string[] = [];
    const page = await open(demo);
    page.on("response", (r) => { if (r.url().includes("/api/quick-replies") && !r.ok()) failed.push(`${r.request().method()} ${r.status()}`); });
    await openSheet(page);
    await fold(page, true);
    await add(page, SECOND);
    await page.locator(id("prompt-remove-builtin:drop-or-subtract")).tap();
    await until("Q9: hidden", async () => (await page.locator(ITEM).count()) === 5);
    await page.reload();
    await page.locator(`${id("card-title")}:visible`).first().waitFor();
    await openSheet(page);
    expect((await chips(page))[0] === SECOND.label && !(await chips(page)).includes(JA[0]!.label), "Q9: still there after a reload");
    expect(demo.saved() === null && failed.length === 0, `Q9: nothing written, nothing refused (${failed})`);
    await page.context().close();
    console.log("  ✓ Q9 the demo keeps them in the browser alone");
  };

  const stillness = async () => {
    looksServer.put({ hiddenBuiltIns: ["builtin:minimal-first"], custom: [LONG, SECOND] });
    const page = await open(looksServer, { ...phone, reducedMotion: "reduce" });
    await openSheet(page);
    const moves = () => page.locator("#drawerChips").evaluate((host) => [host, ...host.querySelectorAll("*")].filter((el) => getComputedStyle(el).transitionDuration.split(",").some((d) => parseFloat(d) > 0) && el.matches(".prompts *")).map((el) => el.className.toString()));
    expect((await moves()).length === 0, `Q11: reduced motion (${await moves()})`);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect((await moves()).length > 0, "Q11: moves otherwise");
    await page.evaluate(() => { document.body.dataset.userMotion = "off"; });
    expect((await moves()).length === 0, `Q11: motion off in the settings (${await moves()})`);
    await page.context().close();
    console.log("  ✓ Q11 no motion when none is wanted");
  };

  const undoRestore = async () => {
    undoServer.put({ custom: [LONG] });
    const toastGone = (page: Page) => page.locator("#undoToast").waitFor({ state: "hidden" });
    const sendOnce = async (page: Page) => {
      await Bun.sleep(700); // a second press at the same spot within 0.55 s is ignored on purpose (double-press.ts)
      await page.locator(id("comment-send-btn")).click();
      await page.locator("#undoToast:not([hidden])").waitFor();
    };
    const takeBack = async (page: Page) => {
      await page.locator("#undoBtn").click();
      await toastGone(page);
      await openSheet(page);
    };
    const state = (page: Page) => page.evaluate(() => ({
      text: (document.getElementById("commentInput") as HTMLTextAreaElement).value,
      pressed: [...document.querySelectorAll('#drawerChips .chip[aria-pressed="true"]')].map((c) => c.getAttribute("data-testid")),
      toggle: document.querySelector('[data-testid="prompt-toggle"]')!.textContent,
      summary: document.querySelector('[data-testid="prompt-summary-text"]')?.textContent ?? "",
    }));
    const sendNow = async (page: Page) => {
      const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/comment"));
      await page.locator("#sendNowBtn").click();
      return (await sent).postDataJSON() as { text: string; chips: string[] };
    };
    const clean = async (page: Page, what: string) => {
      await openSheet(page);
      const now = await state(page);
      expect(now.text === "" && now.pressed.length === 0 && now.toggle === "定型文", `Q12: ${what}: the next card starts clean (${JSON.stringify(now)})`);
      await page.locator(id("comment-close-btn")).click();
    };

    for (const [name, ctx] of [["phone", phone], ["PC", desktop]] as const) {
      const page = await open(undoServer, ctx);
      await openSheet(page);
      const card = await page.locator(id("card-title")).first().textContent();

      // Words only.
      await page.locator("#commentInput").fill("本文だけを送る");
      await sendOnce(page);
      await takeBack(page);
      let now = await state(page);
      expect(now.text === "本文だけを送る" && now.pressed.length === 0 && now.toggle === "定型文", `Q12: ${name}: the words are back (${JSON.stringify(now)})`);
      expect((await page.locator(id("card-title")).first().textContent()) === card, `Q12: ${name}: the same card`);
      // Edited and sent again; taken back a second time it still comes back; then sent for real.
      await page.locator("#commentInput").fill("本文を直して送る");
      await sendOnce(page);
      await takeBack(page);
      expect((await state(page)).text === "本文を直して送る", `Q12: ${name}: taken back twice, the latest words`);
      await sendOnce(page);
      let body = await sendNow(page);
      expect(body.text === "本文を直して送る" && body.chips.length === 0, `Q12: ${name}: the edit is what is sent (${JSON.stringify(body)})`);
      await toastGone(page);
      await clean(page, `${name} words`);

      // Instructions only: pressed, the count and the one-line summary come back as they were.
      await openSheet(page);
      await page.locator(id("custom-chip-0")).click();
      await page.locator(id("quick-chip-0")).click();
      const before = await state(page);
      expect(before.toggle === "定型文 (2)" && before.summary.length > 0, `Q12: ${name}: two selected (${JSON.stringify(before)})`);
      await sendOnce(page);
      await takeBack(page);
      now = await state(page);
      expect(JSON.stringify(now) === JSON.stringify(before) && now.text === "", `Q12: ${name}: the selection is back as it was (${JSON.stringify(now)} vs ${JSON.stringify(before)})`);
      expect(now.pressed.join() === "custom-chip-0,quick-chip-0", `Q12: ${name}: both pressed (${JSON.stringify(now)})`);
      await sendOnce(page);
      body = await sendNow(page);
      expect(body.text === "" && JSON.stringify(body.chips) === JSON.stringify([LONG.prompt, JA[0]!.prompt]), `Q12: ${name}: the chips are sent in full (${JSON.stringify(body)})`);
      await toastGone(page);
      await clean(page, `${name} chips`);

      // Words with a long instruction; another is added and the words edited before the second send.
      await openSheet(page);
      await page.locator(id("custom-chip-0")).click();
      await page.locator("#commentInput").fill("長い指示と本文");
      await sendOnce(page);
      await takeBack(page);
      now = await state(page);
      expect(now.text === "長い指示と本文" && now.pressed.join() === "custom-chip-0" && now.toggle === "定型文 (1)", `Q12: ${name}: both are back (${JSON.stringify(now)})`);
      await page.locator(id("quick-chip-1")).click();
      await page.locator("#commentInput").fill("長い指示と本文を足す");
      await sendOnce(page);
      body = await sendNow(page);
      expect(body.text === "長い指示と本文を足す" && JSON.stringify(body.chips) === JSON.stringify([LONG.prompt, JA[1]!.prompt]), `Q12: ${name}: the update is sent (${JSON.stringify(body)})`);
      await toastGone(page);
      await clean(page, `${name} words and instruction`);


      // メモとして添える → decide → 取り消す: the memo stays, as before. A server of its own with one card: in a longer deck
      // the card in front can change when the list is read again after the undo, so "the card that returns" would be ambiguous.
      const memoPage = await open(undoMemoServer, ctx);
      await openSheet(memoPage);
      await memoPage.locator("#commentInput").fill("決定に添えるメモ");
      await memoPage.locator(id("note-save-btn")).click();
      await memoPage.locator(id("comment-drawer")).waitFor({ state: "hidden" });
      await memoPage.locator("[data-testid=card-confirm-btn]").click();
      await memoPage.locator("#undoToast:not([hidden])").waitFor();
      await memoPage.locator("#undoBtn").click();
      await toastGone(memoPage);
      await openSheet(memoPage);
      now = await state(memoPage);
      expect(now.text === "決定に添えるメモ" && now.pressed.length === 0, `Q12: ${name}: the memo is kept (${JSON.stringify(now)})`);
      await memoPage.context().close();
      await page.context().close();
      console.log(`  ✓ Q12 ${name}: words, instructions, both and the memo come back after 取り消す`);
    }
  };

  const mainAsk = ((await (await fetch(`http://127.0.0.1:${main.port}/api/inbox/asks?status=pending`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { asks: { id: string }[] }).asks[0]!.id;
  await Promise.all([journey(), twoBrowsers(), migration(), demoOnly(), stillness(), undoRestore()]);

  // Q10: every look side by side, each in a page of its own.
  const widths = [
    { width: 390, ctx: phone },
    { width: 412, ctx: { ...phone, viewport: { width: 412, height: 915 } } satisfies BrowserContextOptions },
    { width: 320, ctx: { ...phone, viewport: { width: 320, height: 568 } } satisfies BrowserContextOptions },
    { width: 1280, ctx: { ...desktop, viewport: { width: 1280, height: 800 } } satisfies BrowserContextOptions },
    { width: 1440, ctx: desktop },
  ];
  type Least = [string, number];
  const worst = { checks: 0, overflow: 0, press: ["-", Infinity] as Least, words: ["-", Infinity] as Least, marks: ["-", Infinity] as Least };
  const problems: string[] = [];
  await Promise.all(widths.flatMap(({ width, ctx }) => ["ja-JP", "en-US"].map(async (locale) => {
    const p = await open(looksServer, { ...ctx, locale });
    await openSheet(p);
    if (locale === "en-US") {
      expect((await chips(p)).slice(2).join("|") === EN.filter((_, i) => i !== 3).map((b) => b.label).join("|"), "Q10: the English labels");
      expect((await p.locator(TOGGLE).textContent()) === "Prompts", "Q10: the English button");
    }
    await p.locator(id("custom-chip-0")).click();
    await p.locator(id("quick-chip-0")).click();
    // What appears is measured where it stands: no transition is running while a look is read.
    await p.addStyleTag({ content: "#drawer, #drawer * { transition: none !important; }" });
    for (const state of ["closed", "list", "form"] as const) {
      if (state === "list") await fold(p, true);
      if (state === "form") {
        await p.locator(id("prompt-add")).click();
        await p.locator(id("prompt-text-input")).fill(LONG.prompt);
      }
      // The pointer goes away, so that no hover is measured.
      if (width >= 1280) await p.mouse.move(0, 0);
      for (const look of LOOKS) {
        const shown = await setLook(p, look);
        await p.evaluate(() => document.fonts.ready);
        await Bun.sleep(60);
        // Another design plays the sheet's own entrance again, which scales it: measured once it has landed.
        await p.evaluate(async () => {
          const drawer = document.getElementById("drawer")!;
          const running = document.getAnimations().filter((a) => {
            const on = (a.effect as KeyframeEffect | null)?.target;
            return on && (on.contains(drawer) || drawer.contains(on)) && Number.isFinite(a.effect!.getComputedTiming().endTime as number);
          });
          await Promise.all(running.map((a) => a.finished.catch(() => {})));
        });
        const where = `${width} ${locale} ${state} ${look.design ?? `standard/${look.scheme}`} ${look.mode}`;
        expect(shown.design === look.design && shown.mode === look.mode && (look.design || shown.scheme === look.scheme), `Q10: ${where} is on screen (${JSON.stringify(shown)})`);
        const m = await measure(p);
        expect(m.count >= 7, `Q10: ${where} has everything on screen (${m.count})`);
        if (m.over > 0 || m.outside > 0) problems.push(`${where}: overflow ${m.over}px, ${m.outside} outside`);
        if (m.press[1] < 44) problems.push(`${where}: ${m.press} to press`);
        if (m.words[1] < 4.5) problems.push(`${where}: words ${m.words}`);
        if (m.marks[1] < 3) problems.push(`${where}: mark ${m.marks}`);
        if (m.rows !== 1 || m.top < 0) problems.push(`${where}: ${m.rows} rows, sheet top ${m.top}`);
        worst.checks++;
        worst.overflow = Math.max(worst.overflow, m.over, m.outside);
        for (const key of ["press", "words", "marks"] as const) if (m[key][1]! < worst[key][1]) worst[key] = [`${where} ${m[key][0]}`, m[key][1] as number];
      }
    }
    await p.context().close();
  })));
  // The four captures, side by side on one server that holds what they show.
  shotsServer.put({ hiddenBuiltIns: ["builtin:minimal-first"], custom: [LONG, SECOND] });
  const still = async (page: Page) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await Bun.sleep(400);
  };
  const paper = { scheme: "smoke", mode: "light" };
  await Promise.all([
    (async () => {
      const p = await open(looksServer);
      await setLook(p, paper);
      await openSheet(p);
      await p.locator(id("custom-chip-0")).tap();
      await still(p);
      await shot(p, "01-mobile-390-light-bar.png");
      await p.context().close();
    })(),
    (async () => {
      const p = await open(shotsServer);
      await setLook(p, { scheme: "smoke", mode: "dark" });
      await openSheet(p);
      await p.locator(id("custom-chip-0")).tap();
      await fold(p, true);
      await still(p);
      await shot(p, "02-mobile-390-dark-selector.png");
      await p.context().close();
    })(),
    (async () => {
      const p = await open(shotsServer);
      await setLook(p, paper);
      await openSheet(p);
      await fold(p, true);
      await p.locator(id("prompt-add")).tap();
      await p.locator(id("prompt-label-input")).fill("反対の立場から検証");
      await p.locator(id("prompt-text-input")).fill("この案に強く反対する人になりきって、いちばん痛い指摘を三つ挙げて。\nそのうえで、それぞれに答えられるか、案を直すべきかを一つずつ判定して。答えられないものは隠さず「まだ分からない」と書いて。");
      await still(p);
      await p.locator(id("prompt-text-input")).evaluate((el) => { el.scrollTop = 0; });
      await shot(p, "03-mobile-390-light-editor.png");
      await p.context().close();
    })(),
    (async () => {
      const p = await open(shotsServer, desktop);
      await setLook(p, paper);
      await openSheet(p);
      await p.locator(id("custom-chip-0")).click();
      await fold(p, true);
      await p.mouse.move(0, 0);
      await still(p);
      await shot(p, "04-desktop-light-selector.png");
      await p.context().close();
    })(),
  ]);
  expect(problems.length === 0, `Q10: ${problems.length} problems\n${[...new Map(problems.map((p) => [p.replace(/^\d+ \S+ /, "").replace(/[\d.]+/g, ""), p])).values()].slice(0, 60).join("\n")}`);
  expect(worst.checks === 26 * widths.length * 2 * 3 && LOOKS.length === 26, `Q10: ${worst.checks} conditions (${LOOKS.length} looks)`);
  console.log(`  ✓ Q10 ${LOOKS.length} looks × ${widths.map((w) => w.width).join(" / ")} × ja / en × closed / list / form = ${worst.checks} conditions`);
  console.log(`  Q10 worst: overflow ${worst.overflow}px, press ${worst.press[1]}px (${worst.press[0]}), words ${worst.words[1].toFixed(2)} (${worst.words[0]}), marks ${worst.marks[1].toFixed(2)} (${worst.marks[0]})`);
  expect(errors.length === 0, `no script error in any page: ${errors.join("; ")}`);
  console.log("quick-replies-selector e2e: all passed");
} finally {
  await browser?.close();
  for (const s of [main, sync, legacy, demo, looksServer, shotsServer, undoServer, undoMemoServer]) s.stop();
  rmSync(tmp, { recursive: true, force: true });
}
