// The 分からん sheet (#570): any number of reasons at once, and how to show it.
//   S1  the layout, the only part that depends on it: three tiles to a line (two with large text), what is
//       in reach on each screen, low screens, and one panel under the first line that points at its tiles
//   S2  nothing picked at first; several reasons, on and off; the line that says what the bot is told
//   S3  how to show it: opens with its reason, starts at おまかせ, arrow keys, remembered while open
//   S4  the quick phrases stay on one sideways row and go into the note in full; the note grows to 4 lines
//   S5  the words of a refused (409) request all come back
//   S6  sent: the bot gets only the picked steps, in the language of the screen; the words reach the lexicon
//   S7  On Air keeps its own words; 8-Bit / Terminal have square corners; largest text is never cut
//   S8  no dictation controls, including on browsers that support speech
//   S10, S11 discuss alone: the button, receipt and card request, in every theme and language
//   S12 the bar that waits to send shows the whole reason, on every width, without growing
//   S9  taken back before it is sent; names for a screen reader; no motion when the owner asked for none
//   S13 first heading, rotation, language changes and phone widths
//   S15 every theme (each design, and the standard one in each color light and dark) x 320x568 / 390x844 / 1280x800 x ja and en:
//       nothing wider than the screen, every tile 44px or more, one kind of picture, no phone highlight, corners as the theme has them
//   S16 "why" together with "visual": both stay picked, only the second opens the panel, and the bot gets both steps
//   S14 taken back with a note: the note comes back on that card, the reasons come back, and it never reaches the next card
//   S17 direct uploads, paste/drop, Markdown refusal, quick replies, undo and file delivery
//   S18 layout, contrast and input affordances in both languages, including the expanded picker
//   S20 sibling symmetry: shared entry, touch tracks and attachment layout
//   S21 (#817) closed in any way, everything written comes back on that card only; emptied, nothing does; nothing is stored
//   S22 a clarify, a comment or a decision that arrived clears every question of the card, each file once
//   S23 taken back: the words and the picture return, and an older draft survives a comment or a decision taken back
//   S24 the card is gone, missing once, missing twice, in a list with an error, or asks something new
//   S25 a newer round arrives while the old one is being sent: refused (also behind another sheet) and taken back
//   S27 a memo emptied and saved is off the card, off the button and out of the decision that is sent
//   S26 nobody knows whether it arrived: nothing comes back, the picture is released, other cards keep theirs
// Real Chrome + real server + fake Orca CLI. Synthetic fixtures only.

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLARIFY_HEADINGS } from "../../src/client/clarify-heading";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { CLARIFY_GROUPS, CLARIFY_REASON_IDS, CLARIFY_ROWS, clarifyRow } from "../../src/shared/clarify-reasons";
import { BUILT_IN_QUICK_REPLIES } from "../../src/shared/quick-replies";
import { surfaces } from "../../src/client/surfaces";
import { PRESET_SCHEME_IDS, THEME_MODES } from "../../src/shared/themes";

function chromePath(): string {
  const found = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ].find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

interface Rig {
  open: (width: number, height: number, opts?: { design?: string; prefs?: Record<string, string>; context?: BrowserContextOptions; init?: () => void }) => Promise<Page>;
  /** The messages Orca was asked to send: arguments and the body file. */
  sends: Array<{ args: string[]; body: string }>;
  /** false: the first card leaves the queue, so a pending answer is refused with 409. */
  setWaiting: (on: boolean) => void;
  lexicon: () => string;
  /** The cards Orca lists; change them to ask something new. */
  items: Item[];
}

interface Item {
  number: number;
  owner: { name: string };
  title: string;
  status: string;
  question: { eventId: string; text: string; decisions: Array<{ question: string; replies: Array<{ label: string; recommended: boolean }> }> };
}

const reason = (id: string) => `[data-testid=clarify-reason-${id}]`;
const style = (id: string) => `[data-testid=clarify-visual-${id}]`;
const ALL = CLARIFY_ROWS.length;
const ja = (id: (typeof CLARIFY_REASON_IDS)[number]) => clarifyRow(id).ja;
/** The two lines of a tile's name. */
const tile = (page: Page, id: string) => page.$$eval(`${reason(id)} b > span`, (ls) => ls.map((l) => l.textContent).join("|"));
const SEND = "[data-testid=clarify-send-btn]";
const checked = (page: Page) => page.$$eval("[data-testid^=clarify-reason-][aria-checked=true]", (bs) => bs.map((b) => (b as HTMLElement).dataset.reason!));
const preview = async (page: Page) => (await page.locator("#clarifyPreview").innerText()).replace(/\s+/g, " ").trim();
async function openSheet(page: Page): Promise<void> {
  await page.click("[data-testid=open-clarify-btn]");
  await page.waitForSelector("#clarifySheet", { state: "visible" });
}

async function withRig(browser: Browser, run: (rig: Rig) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-clarify-"));
  const lexiconPath = join(tmp, "LEXICON.md");
  const sends: Rig["sends"] = [];
  const errors: string[] = [];
  let waiting = true;
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const items: Item[] = [93, 94].map((number) => ({
    number,
    owner: { name: "Lighthouse" },
    title: `Beacon CLI の公開 ${number}`,
    status: "needs_you",
    question: {
      eventId: `evt-${number}`,
      text: "決めること: Beacon CLI を今 npm に出すか、OIDC の設定を待つか。",
      decisions: [{ question: "Beacon CLI を今 npm に出しますか？", replies: [{ label: "A 今日 npm に出す", recommended: true }, { label: "B OIDC の設定を待つ", recommended: false }] }],
    },
  }));
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Lighthouse", paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      const file = args[args.indexOf("--body-file") + 1]!;
      sends.push({ args, body: existsSync(file) ? readFileSync(file, "utf8") : "" });
      return ok({});
    }
    const queue = waiting ? items : items.slice(1);
    if (args[2] === "list") return ok(args.includes("in-progress") ? { items: [], counts: {} } : { items: queue, counts: { needs_you: queue.length } });
    if (args[2] === "show") {
      const item = items.find((i) => i.number === Number(args[3]));
      return ok({ item: item && !queue.includes(item) ? { ...item, status: "in_progress" } : item, events: [] });
    }
    return ok({});
  };
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner,
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 400,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath,
    historyStorePath: null,
    chatAttachmentsDir: join(tmp, "attachments"),
    quickRepliesPath: join(tmp, "quick-replies.json"),
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  try {
    await run({
      sends,
      items,
      setWaiting: (on) => (waiting = on),
      lexicon: () => (existsSync(lexiconPath) ? readFileSync(lexiconPath, "utf8") : ""),
      open: async (width, height, { design, prefs, context, init } = {}) => {
        const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 900, hasTouch: width < 900, locale: "ja-JP", serviceWorkers: "block", reducedMotion: "reduce", ...context });
        const page = await ctx.newPage();
        page.on("pageerror", (e) => errors.push(e.message));
        if (init) await page.addInitScript(init);
        if (design) await page.addInitScript((d) => localStorage.setItem("swipedeck.design", d), design);
        await page.goto(`http://127.0.0.1:${server.port}`, { waitUntil: "load" });
        await page.waitForFunction(() => document.body.dataset.ready === "1");
        if (prefs) await page.evaluate((p) => (window as any).swipedeckPrefs.set(p, { animate: false }), prefs);
        await openSheet(page);
        return page;
      },
    });
    expect(!errors.length, `page errors: ${errors.join(" / ")}`);
  } finally {
    void server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** What is on screen right now. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const body = box("#clarifyBody");
    const reasons = [...document.querySelectorAll<HTMLElement>("[data-testid^=clarify-reason-]")];
    const shown = [...document.querySelectorAll<HTMLElement>("#clarifySheet *")].filter((e) => e.getClientRects().length && !e.closest("svg"));
    return {
      visible: reasons.filter((r) => r.getBoundingClientRect().top >= body.top - 1 && r.getBoundingClientRect().bottom <= body.bottom + 1).length,
      columns: reasons.filter((r) => r.getBoundingClientRect().top === reasons[0]!.getBoundingClientRect().top).length,
      widest: Math.max(...reasons.map((r) => r.getBoundingClientRect().width)),
      /** 52px on the reason sheet, 44px on shared controls, including the invisible press tracks. */
      tight: [...document.querySelectorAll<HTMLElement>("#clarifySheet :is(button, input, textarea)")].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility === "visible" && Math.max(e.getBoundingClientRect().height, parseFloat(getComputedStyle(e, "::after").height) || 0) < (e.closest(".prompts, .dr-entry") ? 44 : 52)).map((e) => e.id || e.className),
      threeLines: reasons.filter((r) => { const b = r.querySelector("b")!; return b.getBoundingClientRect().height > parseFloat(getComputedStyle(b).lineHeight) * 2 + 1; }).map((r) => r.dataset.reason),
      sheetTop: box("#clarifySheet").top,
      sendBottom: box("#clarifySend").bottom,
      sendHeight: box("#clarifySend").height,
      previewHeight: document.querySelector("#clarifyPreview")!.getClientRects().length ? box("#clarifyPreview").height : 0,
      cut: shown.filter((e) => !e.closest(".prompt-row-frame, .dr-grip, .cl-sr, .target-pill") && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.className),
      small: shown.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).map((e) => e.id || e.className),
      sideways: document.documentElement.scrollWidth - innerWidth,
    };
  });

/** One card each: picks "discuss", then checks the button and what is said once it is sent. */
async function talk({ open, sends }: Rig, cases: Array<{ locale: string; design?: string; send: string; two: string; sent: RegExp }>): Promise<void> {
  for (const { locale, design, send, two, sent } of cases) {
    const page = await open(412, 915, { design, context: { locale } });
    await page.click(reason("discuss"));
    expect((await preview(page)).includes(locale === "ja-JP" ? "カード" : "card"), await preview(page));
    if (process.env.SWIPEDECK_SHOTS_DIR) {
      await page.screenshot({ path: join(process.env.SWIPEDECK_SHOTS_DIR, `discuss-${locale}-${design ?? "default"}.png`) });
    }
    expect((await page.innerText(SEND)) === send && (await page.getAttribute(SEND, "aria-label")) === send, `talk ${await page.innerText(SEND)}`);
    await page.click(reason("why"));
    expect((await page.innerText(SEND)) === two, `with another reason ${await page.innerText(SEND)}`);
    await page.click(reason("why"));
    await page.click(SEND);
    await page.click("#sendNowBtn");
    await page.waitForFunction((text) => new RegExp(text).test(document.body.innerText), sent.source, { timeout: 8000 });
    const body = sends.at(-1)!.body;
    expect(body.includes('"reasons":["discuss"]') && /--status in-progress.*--status needs-you.*--ask .*--option .*--option /s.test(body), body);
    expect(body.includes(locale === "ja-JP" ? "返事を待たずに" : "without waiting for a reply"), body);
    await page.context().close();
  }
}

const steps: Record<string, (rig: Rig) => Promise<void>> = {
  S1: async ({ open }) => {
    const check = async (w: number, h: number, columns: number, all: boolean, opts: Parameters<typeof open>[2] = {}) => {
      const page = await open(w, h, opts);
      await page.$eval("#clarifySheet", (sheet) => Promise.all(sheet.getAnimations().map((a) => a.finished)).then(() => {}));
      const at = await layout(page);
      const where = `${w}x${h} ${JSON.stringify(opts)} ${JSON.stringify(at)}`;
      const fits = (l: typeof at, when: string) =>
        expect(l.sheetTop >= 0 && l.sendBottom <= h && !l.cut.length && !l.small.length && !l.tight.length && !l.threeLines.length && l.sideways <= 0, `${when}: send on screen, nothing cut, tiny, tight or on three lines ${w}x${h} ${JSON.stringify(l)}`);
      fits(at, "opened");
      expect(at.columns === columns, `${columns} tiles to a line ${where}`);
      if (all) expect(at.visible === ALL, `every reason without scrolling ${where}`);
      expect(at.widest <= 220, `tiles are not stretched ${where}`);
      // Whichever is pressed first, one panel holds both, words on top, and points at each picked tile.
      const panel = () =>
        page.evaluate(() => {
          const box = document.getElementById("clarifyPanel")!;
          const p = box.getBoundingClientRect();
          const tiles = [...document.querySelectorAll<HTMLElement>("[data-reason]")].map((e) => ({ id: e.dataset.reason!, r: e.getBoundingClientRect() }));
          const line = tiles.filter((t) => t.r.top === tiles[0]!.r.top);
          return {
            under: p.top - line[0]!.r.bottom,
            next: tiles[line.length]!.r.top - p.bottom,
            wide: p.width - document.getElementById("clarifyReasons")!.clientWidth,
            shown: [...box.children].filter((s) => s.getClientRects().length).map((s) => s.id).join(),
            points: (["::before", "::after"] as const).map((side) => {
              const s = getComputedStyle(box, side);
              const tile = tiles[side === "::before" ? 0 : 1]!.r;
              return s.display === "none" ? null : Math.round(p.left + parseFloat(s.left) - tile.left - tile.width / 2);
            }),
          };
        });
      for (const [press, shown, points] of [["visual", "visualPick", [0, 1]], ["term", "termPick,visualPick", [1, 1]], ["visual", "termPick", [1, 0]], ["visual", "termPick,visualPick", [1, 1]]] as const) {
        await page.click(reason(press));
        const now = await panel();
        const say = `panel after ${press} ${w}x${h} ${JSON.stringify(opts)} ${JSON.stringify(now)}`;
        expect(now.under >= 0 && now.under < 16 && now.next >= 0 && now.next < 16 && Math.abs(now.wide) < 1 && now.shown === shown, say);
        expect(now.points.every((x, i) => (points[i] ? x !== null && Math.abs(x) <= 2 : x === null)), `points at its tiles: ${say}`);
        fits(await layout(page), `after ${press}`);
      }
      // Each tile can be brought into view, even on the lowest screen.
      for (const id of CLARIFY_REASON_IDS) {
        await page.locator(reason(id)).scrollIntoViewIfNeeded();
        const seen = await page.$eval(reason(id), (e) => {
          const r = e.getBoundingClientRect();
          return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[data-reason]") === e;
        });
        expect(seen, `${id} is in reach ${w}x${h}`);
      }
      await page.context().close();
    };
    await Promise.all([check(412, 915, 3, true), check(390, 844, 3, true), check(360, 640, 3, true), check(320, 568, 2, false)]);
    await Promise.all([check(915, 412, 3, false), check(800, 360, 3, false), check(1440, 900, 3, true), check(412, 915, 3, true, { design: "onair" })]);
    await Promise.all([check(412, 915, 2, false, { prefs: { fontScale: "xl" } }), check(360, 800, 2, false, { prefs: { fontScale: "lg" } }), check(390, 844, 3, true, { context: { locale: "en-US" } }), check(360, 800, 3, true, { design: "onair", context: { locale: "en-US" } })]);

    // A keyboard leaves 420px, then 260px: the note and the send button both stay.
    const page = await open(412, 915);
    await page.click(reason("verify"));
    await page.click("#clarifyNote");
    for (const h of [420, 260]) {
      await page.setViewportSize({ width: 412, height: h });
      await page.waitForFunction((room) => document.getElementById("clarifyBackdrop")!.dataset.room === room, h === 420 ? "tight" : "tiny");
      const fit = await page.evaluate(() => {
        const body = document.getElementById("clarifyBody")!.getBoundingClientRect();
        const note = document.getElementById("clarifyNote")!.getBoundingClientRect();
        return { top: note.top - body.top, bottom: body.bottom - note.bottom };
      });
      const at = await layout(page);
      expect(fit.top >= -1 && fit.bottom >= -1 && at.sendBottom <= h, `note and send at ${h}: ${JSON.stringify({ fit, at })}`);
      expect(h === 420 ? at.previewHeight > 0 && at.previewHeight < 34 : at.previewHeight === 0, `the bot line at ${h}: ${at.previewHeight}`);
    }
    await page.context().close();

    // iOS lays the keyboard over the page: the covered height moves the sheet up.
    const ios = await open(390, 844);
    await ios.evaluate(() => {
      Object.defineProperty(window.visualViewport!, "height", { get: () => 508, configurable: true });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    });
    await ios.waitForFunction(() => document.getElementById("clarifySend")!.getBoundingClientRect().bottom <= 508);
    const lifted = await layout(ios);
    expect(lifted.sheetTop >= 0 && lifted.sendBottom <= 508, `lifted above an overlaid keyboard ${JSON.stringify(lifted)}`);
    await ios.click("#clarifyClose");
    await ios.context().close();
  },

  S2: async ({ open }) => {
    const page = await open(412, 915);
    expect((await checked(page)).length === 0 && (await page.isDisabled(SEND)), "nothing picked, nothing to send");
    expect((await preview(page)) === "当てはまる理由を選んでください（いくつでも）", `guide ${await preview(page)}`);
    expect(await page.locator("#clarifyCount").isHidden(), "no count at 0");
    await page.click(reason("term"));
    expect((await page.isDisabled(SEND)) && (await preview(page)) === "知らない言葉を選ぶか、ひとことを書くと送れます", `term alone ${await preview(page)}`);
    await page.click(reason("why"));
    expect(await page.isEnabled(SEND), "term with another reason needs no word");
    await page.click(reason("remix"));
    expect((await checked(page)).join() === "term,why,remix" && (await page.innerText("#clarifyCount")) === "3 つ選択中", "three at once");
    expect((await preview(page)) === `Bot への指示：${(["term", "why", "remix"] as const).map((id) => ja(id).hint).join("、")}`, `told ${await preview(page)}`);
    await page.click(reason("why"));
    expect((await checked(page)).join() === "term,remix", "only the pressed one goes off");
    for (const id of CLARIFY_REASON_IDS) if (!(await checked(page)).includes(id)) await page.click(reason(id));
    expect((await preview(page)).endsWith(`ほか${ALL - 3}件`), `four or more are counted ${await preview(page)}`);
    const lines = await page.$eval("#clarifyPreview", (p) => p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight));
    expect(lines < 3.1, `the bot line stays within two lines (${lines})`);

    // The note's example follows the reason that asks for one.
    const example = () => page.getAttribute("#clarifyNote", "placeholder");
    expect((await example()) === ja("remix").noteExample, `example ${await example()}`);
    await page.click(reason("remix"));
    expect((await example()) === "ひとこと補足（例：他社比較も）", `example back ${await example()}`);
    await page.click(reason("remix"));

    // Keyboard: a press keeps the focus where it was, both ways; the color highlight of the phone is off.
    await page.focus(reason("reframe"));
    await page.keyboard.press("Space");
    expect(!(await checked(page)).includes("reframe"), "Space turns it off");
    await page.keyboard.press("Enter");
    expect((await checked(page)).includes("reframe"), "Enter turns it on");
    expect((await page.evaluate(() => (document.activeElement as HTMLElement).dataset.reason)) === "reframe", "focus stays");
    const flash = await page.$$eval("#clarifySheet button", (bs) => bs.map((b) => getComputedStyle(b).getPropertyValue("-webkit-tap-highlight-color")).filter((c) => c !== "rgba(0, 0, 0, 0)"));
    expect(!flash.length, `tap highlight ${flash}`);
    const roles = await page.evaluate(() => [document.getElementById("clarifyReasons")!, document.querySelector("[data-reason]")!].map((e) => e.getAttribute("role")).join());
    expect(roles === "group,checkbox", roles);

    // Everything off again: back to the start.
    for (const id of await checked(page)) await page.click(reason(id));
    expect((await page.isDisabled(SEND)) && (await preview(page)) === "当てはまる理由を選んでください（いくつでも）", `all off ${await preview(page)}`);
    expect((await page.locator("#clarifyCount").isHidden()) && (await page.locator("#clarifyPanel").isHidden()), "nothing left open");
    await page.click(reason("why"));

    // Opening again brings back what was picked; closed with everything off, it starts clean (#817).
    await page.click("#clarifyClose");
    await openSheet(page);
    expect((await checked(page)).join() === "why", "the pick is still there");
    await page.click(reason("why"));
    await page.click("#clarifyClose");
    await openSheet(page);
    expect((await checked(page)).length === 0, "taken off by hand, a new sheet starts with nothing picked");
    await page.context().close();
  },

  S3: async ({ open }) => {
    const page = await open(412, 915);
    expect(await page.locator("#visualPick").isHidden(), "closed until its reason is picked");
    await page.click(reason("visual"));
    const on = () => page.$$eval("[data-visual][aria-checked=true]", (cs) => cs.map((c) => (c as HTMLElement).dataset.visual).join());
    expect((await page.locator("#visualPick").isVisible()) && (await on()) === "auto" && (await page.isEnabled(SEND)), "opens at おまかせ, ready to send");
    await page.click(style("video"));
    expect((await on()) === "video" && (await preview(page)) === "Bot への指示：短い動画で見せる", await preview(page));
    await page.keyboard.press("ArrowRight");
    expect((await on()) === "prototype", "arrow keys move the choice");
    expect((await page.evaluate(() => (document.activeElement as HTMLElement).dataset.visual)) === "prototype", "and the focus");
    await page.keyboard.press("ArrowRight");
    expect((await on()) === "auto", "around the end");
    expect((await page.$$eval("[data-visual]", (cs) => cs.filter((c) => (c as HTMLElement).tabIndex === 0).length)) === 1, "one Tab stop");
    await page.click(style("compare"));
    await page.click(reason("visual"));
    expect(await page.locator("#visualPick").isHidden(), "closes with its reason");
    await page.click(reason("visual"));
    expect((await on()) === "compare", "remembered while the sheet is open");
    // The check and the thick edge show what is picked without the color, also in high contrast.
    for (const forcedColors of ["none", "active"] as const) {
      await page.emulateMedia({ forcedColors });
      const looks = await page.$$eval("[data-reason]", (bs) =>
        bs.map((b) => ({ on: b.getAttribute("aria-checked") === "true", edge: getComputedStyle(b).borderTopWidth, check: getComputedStyle(b.querySelector(".reason-dot")!).opacity, h: b.getBoundingClientRect().height })));
      expect(looks.every((l) => l.edge === (l.on ? "2px" : "1px") && l.check === (l.on ? "1" : "0")) && new Set(looks.map((l) => l.h)).size === 1, `picked at a glance ${forcedColors} ${JSON.stringify(looks)}`);
    }
    await page.context().close();
  },

  S4: async ({ open }) => {
    const page = await open(390, 844);
    const row = () =>
      page.evaluate(() => {
        const box = document.getElementById("clarifyQuickChips")!;
        return { tops: new Set([...box.querySelectorAll(".chip")].map((c) => Math.round(c.getBoundingClientRect().top))).size, n: box.querySelectorAll(".chip").length, more: box.scrollWidth > box.clientWidth, fade: document.getElementById("clarifyChipsFrame")!.dataset.overflow };
      });
    const first = await row();
    expect(first.tops === 1 && first.n === BUILT_IN_QUICK_REPLIES.length && first.n === 5 && first.more && first.fade === "end", `one row, five phrases ${JSON.stringify(first)}`);
    await page.fill("#clarifyNote", "他社の例も添えて");
    await page.click("[data-testid=clarify-quick-chip-0]");
    const note = await page.inputValue("#clarifyNote");
    expect(note === `他社の例も添えて / ${BUILT_IN_QUICK_REPLIES[0]!.ja.prompt}`, `phrases join the note: ${note}`);
    expect(await page.innerText("#clarifyPrompts .prompt-summary-text") === BUILT_IN_QUICK_REPLIES[0]!.ja.prompt, "selected phrase summary");
    await page.tap("#clarifyPrompts .prompt-toggle");
    await page.waitForSelector("#clarifyPrompts .prompt-pick[aria-pressed=true] .prompt-check");
    await page.tap("#clarifyPrompts .prompt-toggle");
    await page.tap("#clarifyPrompts .prompt-summary .prompt-icon-btn");
    expect(await page.inputValue("#clarifyNote") === "他社の例も添えて", "clear preserves typed note");
    await page.tap("[data-testid=clarify-quick-chip-0]");
    await page.fill("#clarifyNote", "手で編集");
    expect(await page.isHidden("#clarifyPrompts .prompt-summary"), "typing detaches the edited phrase");
    await page.fill("#clarifyNote", "a".repeat(4000));
    await page.tap("[data-testid=clarify-quick-chip-0]");
    expect(await page.inputValue("#clarifyNote") === "a".repeat(4000) && await page.isHidden("#clarifyPrompts .prompt-summary"), "limit rejects whole phrase");
    const noteHeight = () => page.$eval("#clarifyNote", (n) => n.getBoundingClientRect().height);
    await page.fill("#clarifyNote", "");
    const one = await noteHeight();
    await page.fill("#clarifyNote", "1\n2\n3\n4\n5\n6");
    const max = await noteHeight();
    expect(one === 44 && max === 116, `one line to four: ${one} -> ${max}`);
    await page.context().close();
  },

  S5: async ({ open, setWaiting, sends }) => {
    const page = await open(412, 915);
    for (const id of ["term", "visual", "remix"]) await page.click(reason(id));
    await page.click(style("prototype"));
    await page.click('[data-word="npm"]');
    await page.fill("#clarifyNote", "他社の例も");
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    const label = await page.innerText("#undoToast");
    expect(label.includes("言葉が難しい ほか2件"), `undo bar ${label}`);
    setWaiting(false);
    await page.click("#sendNowBtn");
    await page.waitForSelector("#clarifyBackdrop:not([hidden])", { timeout: 8000 });
    expect((await checked(page)).join() === "term,visual,remix", `reasons back ${await checked(page)}`);
    expect((await page.getAttribute(style("prototype"), "aria-checked")) === "true", "way to show it back");
    expect((await page.getAttribute('[data-word="npm"]', "aria-pressed")) === "true", "word back");
    expect((await page.inputValue("#clarifyNote")) === "他社の例も", "note back");
    expect((await page.isDisabled(SEND)) && !sends.length, "nothing was sent");
    await page.context().close();
  },

  S6: async ({ open, sends, lexicon }) => {
    const page = await open(412, 915);
    for (const id of ["discuss", "term", "visual"]) await page.click(reason(id));
    await page.click(style("video"));
    await page.click('[data-word="npm"]');
    await page.fill("#clarifyNote", "他社の例も");
    await page.keyboard.press("Control+Enter");
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.click("#sendNowBtn");
    for (let i = 0; i < 60 && !sends.length; i++) await page.waitForTimeout(100);
    const { args, body } = sends[0]!;
    if (process.env.SWIPEDECK_SHOW === "1") console.log(`${args.filter((a) => !a.startsWith("/")).join("\n")}\n${body}`);
    expect(args[args.indexOf("--subject") + 1]!.endsWith("言葉が難しい ほか2件"), `subject ${args}`);
    expect(body.includes("分からない理由: 言葉が難しい、画面・図で見たい（短い動画）、どう思う？ 相談したい"), body);
    expect((body.match(/^\d+\. /gm) ?? []).join("") === "1. 2. 3. " && body.includes("短い動画: 動き") && !body.includes("一次情報") && body.includes("返事を待たずに必ず選択肢付きのカード") && body.includes("--status needs-you"), `only the picked steps\n${body}`);
    expect(body.includes('"reasons":["term","visual","discuss"],"visualStyle":"video"'), body);
    for (let i = 0; i < 30 && !lexicon().includes("npm"); i++) await page.waitForTimeout(100);
    expect(/npm.*言い直し待ち/.test(lexicon()), `lexicon ${lexicon()}`);
    await page.context().close();

    const en = await open(390, 844, { context: { locale: "en-US" } });
    await en.click(reason("verify"));
    expect((await preview(en)) === `To the bot: ${clarifyRow("verify").en.hint}`, await preview(en));
    // Changing the language while the sheet is open also changes the reasons and the note's example.
    await en.click(reason("remix"));
    await en.evaluate(() => document.querySelector<HTMLElement>('[data-lang-opt="ja"]')!.click());
    expect((await tile(en, "why")) === ja("why").lines.join("|"), "reasons follow the language");
    expect((await en.getAttribute("#clarifyNote", "placeholder")) === ja("remix").noteExample, "and so does the example");
    await en.click(reason("remix"));
    await en.evaluate(() => document.querySelector<HTMLElement>('[data-lang-opt="en"]')!.click());
    expect((await tile(en, "why")) === clarifyRow("why").en.lines.join("|"), "and back");
    await en.click(SEND);
    await en.waitForSelector("#undoToast:not([hidden])");
    await en.click("#sendNowBtn");
    for (let i = 0; i < 60 && sends.length < 2; i++) await en.waitForTimeout(100);
    expect(sends[1]?.body.includes("Reasons: Are you sure? Check again") && sends[1].body.includes("1. Separate what you have verified"), `English ${sends[1]?.body}`);
    await en.context().close();
  },

  S7: async ({ open }) => {
    const air = await open(412, 915, { design: "onair" });
    expect((await air.evaluate(() => document.documentElement.dataset.design)) === "onair", "On Air is on");
    const titles = await air.$$eval("[data-testid^=clarify-reason-] b", (bs) => bs.map((b) => b.textContent));
    expect(titles.join() === CLARIFY_ROWS.map((row) => row.ja.show.lines.join("")).join(), titles.join());
    await air.click(reason("visual"));
    expect((await air.innerText(SEND)) === ja("visual").show.action, "one reason names its own action");
    await air.click(style("video"));
    expect((await air.innerText(SEND)) === "見せ方を頼んで次へ", "another way to show it");
    await air.click(reason("verify"));
    expect((await air.innerText(SEND)) === "この2つを頼んで次へ" && (await preview(air)).endsWith(`、${ja("verify").show.hint}`), await preview(air));
    await air.context().close();
    for (const design of ["eight", "terminal"]) {
      const page = await open(412, 915, { design });
      await page.click(reason("visual"));
      await page.click(reason("term"));
      // Everything but the pictures of the bot; the sheet itself has the shape of the settings sheet.
      const round = await page.$$eval("#clarifySheet *", (es) => es.filter((e) => e.getClientRects().length && !e.closest("svg, .bot-av") && getComputedStyle(e).borderRadius !== "0px").map((e) => e.id || e.className));
      expect(!round.length, `${design} square ${round}`);
      const [sheet, settings] = await page.evaluate(() => ["clarifySheet", "settingsSheet"].map((id) => { const s = getComputedStyle(document.getElementById(id)!); return `${s.borderRadius} ${s.getPropertyValue("corner-shape")}`; }));
      expect(sheet === settings, `${design}: corners of the sheet ${sheet}, of the settings ${settings}`);
      await page.context().close();
    }
    // The wider pixel and terminal faces must also fit beside Close.
    await Promise.all(["eight", "terminal"].flatMap((design) => ["ja-JP", "en-US"].map(async (locale) => {
      const page = await open(360, 800, { design, context: { locale } });
      for (const fontScale of ["md", "lg", "xl"]) {
        await page.evaluate((scale) => (window as any).swipedeckPrefs.set({ fontScale: scale }, { animate: false }), fontScale);
        await checkHeading(page, `${design} ${locale} ${fontScale}`);
      }
      await page.context().close();
    })));
    for (const locale of ["ja-JP", "en-US"]) {
      const page = await open(390, 844, { prefs: { fontScale: "xl" }, context: { locale } });
      for (const id of ["visual", "consequence"]) await page.click(reason(id));
      const at = await layout(page);
      expect(!at.cut.length && at.sideways <= 0 && at.sendBottom <= 844, `largest text ${locale} ${JSON.stringify(at)}`);
      await page.context().close();
    }
  },

  S8: async ({ open }) => {
    for (const init of [
      () => { (window as any).SpeechRecognition = class {}; },
      () => { (window as any).SpeechRecognition = (window as any).webkitSpeechRecognition = undefined; },
    ]) {
      const page = await open(412, 915, { init });
      for (const id of ["#clarifySheet", "#drawer"]) {
        expect(!await page.locator(id + " :is(.dr-voice, .voice-btn, .voice-status, [data-icon=mic], [data-i18n^='voice.'])").count(), id + " no dictation controls");
      }
      await page.context().close();
    }
  },

  S10: (rig) =>
    talk(rig, [
      { locale: "ja-JP", send: "この内容で相談する", two: "この内容で出し直しを頼む", sent: /Lighthouse #\d+ へ相談を送りました/ },
      { locale: "ja-JP", design: "onair", send: "この内容で相談する", two: "この2つを頼んで次へ", sent: /Lighthouse #\d+ へ相談を送りました/ },
    ]),
  S11: (rig) => talk(rig, [{ locale: "en-US", send: "Talk this over", two: "Ask again with this", sent: /Asked Lighthouse #\d+ to talk it over/ }]),

  S9: async ({ open, sends }) => {
    const page = await open(412, 915);
    // One name per button, though it takes two lines; the panel is named after its question.
    for (const id of CLARIFY_REASON_IDS) {
      const name = ja(id).lines.join("");
      const found = page.getByRole("checkbox", { name, exact: true });
      expect((await found.count()) === 1 && (await found.getAttribute("data-reason")) === id, `named ${name}`);
    }
    for (const { ja: group } of CLARIFY_GROUPS) expect((await page.getByRole("group", { name: group.title, exact: true }).count()) === 1, `group ${group.title}`);
    await page.click(reason("visual"));
    expect((await page.getByRole("radiogroup", { name: "どう見たい？" }).count()) === 1, "the ways to show it have a name");
    expect((await page.getAttribute("#clarifyPreview", "role")) === "status", "what the bot is told is read out");

    // Taken back: the card returns, nothing was sent, and the sheet restores the picks.
    const card = await page.innerText("#card .card-title");
    await page.click(reason("discuss"));
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.click("#undoBtn");
    await page.waitForSelector("#undoToast", { state: "hidden" });
    expect((await page.innerText("#card .card-title")) === card && !sends.length, "the same card is back and nothing was sent");
    await openSheet(page);
    expect((await checked(page)).join() === "visual,discuss" && (await page.isEnabled(SEND)), "all reasons back after undo");
    await page.context().close();

    // Motion: a short opening by default, none when the phone or the owner turned it off.
    for (const [reducedMotion, user, want] of [["no-preference", "", "clarify-open"], ["no-preference", "off", "none"], ["reduce", "", "none"]] as const) {
      const p = await open(412, 915, { context: { reducedMotion } });
      if (user) await p.evaluate((v) => (document.body.dataset.userMotion = v), user);
      await p.click(reason("visual"));
      const name = await p.$eval("#clarifyPanel", (e) => getComputedStyle(e).animationName);
      expect(name === want, `motion ${reducedMotion}/${user || "default"}: ${name}`);
      await p.context().close();
    }
  },
};

steps.S12 = async ({ open }) => {
  const bar = (page: Page) => page.evaluate(() => {
    const box = (s: string) => { const r = document.querySelector(s)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(); };
    const small = document.querySelector<HTMLElement>("#undoLabel small")!;
    const range = document.createRange();
    range.selectNodeContents(small);
    const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    return { text: small.textContent!, lines, room: Math.round(small.clientHeight / parseFloat(getComputedStyle(small).lineHeight)), wide: small.scrollWidth - small.clientWidth, geometry: [box("#undoToast"), box("#undoBtn"), box("#sendNowBtn")].join(" / ") };
  });
  const cases = [360, 375, 412, 768, 1440].flatMap((width) => ["ja-JP", "en-US"].map((locale) => ({ width, locale })));
  await Promise.all(cases.map(async ({ width, locale }) => {
    const page = await open(width, width < 768 ? 812 : 1000, { context: { locale } });
    // The longest title that can come first, and two more.
    for (const id of ["verify", "discuss", "remix"]) await page.click(reason(id));
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    const seen = await bar(page);
    const at = `${width} ${locale}: ${JSON.stringify(seen)}`;
    expect(seen.text.includes(locale === "ja-JP" ? "本当に大丈夫？ 調べ直して ほか2件" : clarifyRow("verify").en.title + " +2"), at);
    expect(seen.lines <= 2 && seen.lines === seen.room && seen.wide <= 1, `cut at ${at}`);
    // One short line: the same height, the same buttons in the same place.
    await page.evaluate(() => { document.querySelector("#undoLabel small")!.textContent = "OK"; });
    const short = await bar(page);
    expect(short.lines === 1 && short.geometry === seen.geometry, `the bar moves: ${at} / ${short.geometry}`);
    await page.context().close();
  }));
};

async function checkHeading(page: Page, label: string): Promise<string> {
  const seen = await page.evaluate(async () => {
    const sheet = document.getElementById("clarifySheet")!;
    await Promise.all(sheet.getAnimations().map(animation => animation.finished));
    await document.fonts.ready;
    const title = document.getElementById("clarifyTitle")!;
    const close = document.getElementById("clarifyClose")!.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(title);
    const rects = [...range.getClientRects()];
    return {
      text: title.textContent!, lines: new Set(rects.map(r => Math.round(r.top + r.height / 2))).size,
      overflow: Math.max(document.documentElement.scrollWidth - innerWidth, title.scrollWidth - title.clientWidth),
      fits: range.getBoundingClientRect().right <= close.left && close.right <= innerWidth && close.top >= 0 && close.bottom <= innerHeight,
    };
  });
  expect(seen.lines === 1 && seen.overflow === 0 && seen.fits, `${label}: ${JSON.stringify(seen)}`);
  return seen.text;
}

steps.S13 = async ({ open }) => {
  for (const width of [360, 390]) for (const lang of ["ja", "en"] as const) {
    const page = await open(width, 844, { context: { locale: lang === "ja" ? "ja-JP" : "en-US" } });
    const switchTo = (locale: string) => page.evaluate(l => document.querySelector<HTMLElement>(`[data-lang-opt="${l}"]`)!.click(), locale);
    const other = lang === "ja" ? "en" : "ja";
    const seen = new Set<string>();
    for (let i = 0; i < CLARIFY_HEADINGS.length; i++) {
      const text = await checkHeading(page, `${width} ${lang} open ${i + 1}`);
      const entry = CLARIFY_HEADINGS.find(pair => pair[lang] === text);
      expect(entry && !seen.has(text), `unknown or repeated heading ${text}`);
      seen.add(text);
      if (i < 2 && process.env.SWIPEDECK_SHOTS_DIR) {
        // On reduced motion there may be no animation to await before Chrome paints the new sheet.
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await page.screenshot({ path: join(process.env.SWIPEDECK_SHOTS_DIR, `heading-${width}-${lang}-${i + 1}.png`) });
      }
      if (!i) {
        expect(entry === CLARIFY_HEADINGS[0], text);
        await page.click(reason("discuss"));
        expect(await page.innerText("#clarifyTitle") === text, "a reason pick must not rotate the heading");
        await switchTo(other);
        expect(await checkHeading(page, "language switch") === entry[other], "translation keeps the same draw");
        await switchTo(lang);
      }
      await page.click("#clarifyClose");
      if (i === CLARIFY_HEADINGS.length - 1) await switchTo(other);
      await openSheet(page);
    }
    expect(await checkHeading(page, "switch between opens") === CLARIFY_HEADINGS[0][other], "next cycle follows the locale");
    console.log(`${width}px ${lang} one line, 0px overflow: ${[...seen].join(" / ")}`);
    await page.context().close();
  }
};

/** S14 is a step of its own: it sends for real (the bot gets the edited note) and then looks at the next card. */
steps.S14 = async ({ open, sends }) => {
  // Two cards wait: the phone takes the first, the PC the second (nothing is left after it, so only the phone looks at the next card).
  for (const [width, height] of [[412, 915], [1440, 900]] as const) {
    const page = await open(width, height);
    const before = sends.length;
    const card = await page.innerText("#card .card-title");
    await page.click(reason("discuss"));
    await page.fill("#clarifyNote", "他社の例も添えて");
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.click("#undoBtn");
    await page.waitForSelector("#undoToast", { state: "hidden" });
    expect((await page.innerText("#card .card-title")) === card && sends.length === before, "S14: the same card is back and nothing was sent");
    await openSheet(page);
    expect((await page.inputValue("#clarifyNote")) === "他社の例も添えて", `S14: the note is back (${width}px)`);
    expect((await checked(page)).join() === "discuss" && (await page.isEnabled(SEND)), "S14: the reason is restored");
    // Edited and taken back again: the latest words; sent for real: the bot reads only those.
    await page.fill("#clarifyNote", "他社の例を直して");
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.click("#undoBtn");
    await page.waitForSelector("#undoToast", { state: "hidden" });
    await openSheet(page);
    expect((await page.inputValue("#clarifyNote")) === "他社の例を直して", "S14: taken back twice, the latest words");
    expect((await checked(page)).join() === "discuss", "S14: second undo also restores the reason");
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.click("#sendNowBtn");
    for (let i = 0; i < 60 && sends.length === before; i++) await page.waitForTimeout(100);
    expect(sends[before]?.body.includes("他社の例を直して") && !sends[before]!.body.includes("他社の例も添えて"), `S14: the bot gets the edited note ${sends[before]?.body}`);
    await page.waitForSelector("#undoToast", { state: "hidden" });
    if (width < 900) {
      // Sent for good: the next card starts clean.
      await page.waitForFunction((was) => document.querySelector("#card .card-title")?.textContent !== was, card, { timeout: 15000 });
      await openSheet(page);
      expect((await page.inputValue("#clarifyNote")) === "", "S14: nothing leaks to the next card");
    }
    await page.context().close();
  }
};

/** Every look on offer: a design has a fixed mode; the standard one takes a color scheme and a mode. */
const LOOKS: { design: string | null; scheme: string; mode: string }[] = [
  ...surfaces.map(({ id: design, mode }) => ({ design, scheme: "ink", mode })),
  ...PRESET_SCHEME_IDS.flatMap((scheme) => THEME_MODES.map((mode) => ({ design: null, scheme, mode }))),
];

steps.S15 = async ({ open }) => {
  const sizes = [[320, 568], [390, 844], [1280, 800]] as const;
  const problems: string[] = [];
  const worst = { checks: 0, sideways: 0, tile: Infinity, at: "" };
  await Promise.all(sizes.flatMap(([w, h]) => ["ja-JP", "en-US"].map(async (locale) => {
    const page = await open(w, h, { context: { locale } });
    await page.addStyleTag({ content: "#clarifySheet, #clarifySheet * { transition: none !important; }" });
    for (const picks of [[], ["visual", "why"]]) {
      for (const id of picks) await page.click(reason(id));
      if (w >= 900) await page.mouse.move(0, 0);
      for (const look of LOOKS) {
        const on = await page.evaluate(async (l) => {
          const root = document.documentElement;
          if (l.design) root.dataset.design = l.design;
          else delete root.dataset.design;
          (window as any).swipedeckPrefs.set({ scheme: l.scheme, mode: l.mode }, { animate: false });
          await document.fonts.ready;
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          // Another design plays the sheet's own entrance again, which scales it: measured once it has landed.
          const sheet = document.getElementById("clarifySheet")!;
          await Promise.all(document.getAnimations().filter((a) => {
            const target = (a.effect as KeyframeEffect | null)?.target;
            return target && (target.contains(sheet) || sheet.contains(target)) && Number.isFinite(a.effect!.getComputedTiming().endTime as number);
          }).map((a) => a.finished.catch(() => {})));
          return { design: root.dataset.design ?? null, scheme: root.dataset.scheme, mode: root.dataset.mode };
        }, look);
        const where = `${w}x${h} ${locale} ${picks.join("+") || "none"} ${look.design ?? `standard/${look.scheme}`} ${look.mode}`;
        expect(on.design === look.design && on.mode === look.mode && (look.design || on.scheme === look.scheme), `${where} is on screen ${JSON.stringify(on)}`);
        const at = await page.evaluate(() => {
          const tiles = [...document.querySelectorAll<HTMLElement>("#clarifyReasons [data-reason]")];
          const wide = [document.documentElement, document.body, ...["clarifySheet", "clarifyBody", "clarifyReasons", "clarifyPanel"].map((id) => document.getElementById(id)!), ...tiles, ...tiles.map((t) => t.querySelector("b")!)];
          const frame = document.getElementById("clarifyBody")!.getBoundingClientRect();
          const boxes = tiles.map((t) => t.getBoundingClientRect());
          const look = getComputedStyle(tiles[2]!);
          return {
            order: tiles.map((t) => t.dataset.reason).join(),
            sideways: Math.max(...wide.map((e) => e.scrollWidth - e.clientWidth), ...boxes.map((b) => Math.ceil(Math.max(b.right - frame.right, frame.left - b.left)))),
            tile: Math.min(...boxes.flatMap((b) => [b.width, b.height])),
            // Two lines each: the name is never broken a second time.
            broken: tiles.filter((t) => [...t.querySelectorAll("b > span")].some((l) => l.getClientRects().length !== 1 || l.getBoundingClientRect().height > parseFloat(getComputedStyle(l).lineHeight) * 1.5)).map((t) => t.dataset.reason).join(),
            pictures: new Set(tiles.map((t) => { const v = t.querySelector(":scope > svg")!; const c = getComputedStyle(v); return [v.getAttribute("viewBox"), c.width, c.height, c.strokeWidth, c.strokeLinecap, c.fill].join(); })).size,
            flash: tiles.filter((t) => getComputedStyle(t).getPropertyValue("-webkit-tap-highlight-color") !== "rgba(0, 0, 0, 0)").length,
            radius: look.borderRadius, corner: look.getPropertyValue("corner-shape"),
          };
        });
        if (at.order !== CLARIFY_REASON_IDS.join()) problems.push(`${where}: order ${at.order}`);
        if (at.sideways > 0) problems.push(`${where}: ${at.sideways}px too wide`);
        if (at.tile < 44) problems.push(`${where}: a tile of ${at.tile}px`);
        if (at.broken || at.pictures !== 1 || at.flash) problems.push(`${where}: ${JSON.stringify(at)}`);
        const square = look.design === "eight" || look.design === "terminal";
        if (square ? at.radius !== "0px" : parseFloat(at.radius) <= 0 || !at.corner.includes("superellipse")) problems.push(`${where}: corners ${at.radius} ${at.corner}`);
        worst.checks++;
        worst.sideways = Math.max(worst.sideways, at.sideways);
        if (at.tile < worst.tile) [worst.tile, worst.at] = [at.tile, where];
      }
    }
    await page.context().close();
  })));
  expect(!problems.length, `${problems.length} problems\n${problems.slice(0, 40).join("\n")}`);
  expect(LOOKS.length === 26 && worst.checks === 26 * 3 * 2 * 2, `${worst.checks} conditions (${LOOKS.length} looks)`);
  console.log(`  S15 ${LOOKS.length} looks × 320x568 / 390x844 / 1280x800 × ja / en × none / visual+why = ${worst.checks} conditions; widest overflow ${worst.sideways}px, smallest tile side ${worst.tile}px (${worst.at})`);
};

steps.S16 = async ({ open, sends }) => {
  const page = await open(390, 844);
  expect((await tile(page, "why")) === "なんで|そうなったん？", await tile(page, "why"));
  await page.click(reason("why"));
  expect((await page.isEnabled(SEND)) && (await page.locator("#clarifyPanel").isHidden()), "why alone can be sent and opens nothing");
  await page.click(reason("visual"));
  expect((await checked(page)).join() === "visual,why" && (await page.locator("#visualPick").isVisible()) && (await page.locator("#termPick").isHidden()), "both picked, one panel");
  await page.click(style("illustration"));
  await page.click(SEND);
  await page.waitForSelector("#undoToast:not([hidden])");
  await page.click("#sendNowBtn");
  for (let i = 0; i < 60 && !sends.length; i++) await page.waitForTimeout(100);
  const body = sends[0]?.body ?? "";
  expect(body.includes("分からない理由: 画面・図で見たい（漫画・図解）、なんでそうなったん？") && body.includes(`\n2. ${ja("why").step}`) && body.includes('"reasons":["visual","why"],"visualStyle":"illustration"'), body);
  await page.context().close();
};

const imageFile = join(import.meta.dir, "../../public/icons/icon-192.png");
const readyImage = "#clarifyStaging .kind-image:not([data-uploading]) .staged-thumb";

steps.S17 = async ({ open, sends }) => {
  const page = await open(390, 844);
  const peer = await open(412, 915);
  await page.tap(reason("visual"));
  await page.tap(style("prototype"));
  await page.tap("#clarifyPrompts .prompt-toggle");
  await page.tap("[data-testid=clarify-prompt-add]");
  const prompt = "詳しい図希望".repeat(100);
  expect(prompt.length === 600, "custom reply at the limit");
  await page.fill("#clarify-promptLabelInput", "図を追加");
  await page.fill("#clarify-promptTextInput", prompt);
  await page.tap("[data-testid=clarify-prompt-save]");
  await peer.waitForSelector("[data-testid=clarify-custom-chip-0]");
  expect(await peer.innerText("#clarifyQuickChips button:first-child") === "図を追加", "SSE custom first");
  await page.tap("#clarifyPrompts .prompt-item:nth-child(2) .prompt-icon-btn");
  await peer.waitForFunction(() => document.querySelectorAll("#clarifyQuickChips button").length === 5);
  await page.tap("[data-testid=clarify-prompt-restore]");
  await peer.waitForFunction(() => document.querySelectorAll("#clarifyQuickChips button").length === 6);
  await peer.context().close();
  await page.tap("[data-testid=clarify-custom-chip-0]");
  await page.tap("[data-testid=clarify-quick-chip-0]");
  const note = prompt + " / " + BUILT_IN_QUICK_REPLIES[0]!.ja.prompt;
  expect(await page.inputValue("#clarifyNote") === note && (await checked(page)).join() === "visual", "600 characters + built-in, reason kept");
  const fileInput = "#clarifyAttachInput";
  for (const name of ["memo.md", "memo.MARKDOWN"]) {
    await page.setInputFiles(fileInput, { name, mimeType: "text/plain", buffer: Buffer.from("# memo") });
    expect(await page.isVisible("#clarifyAttachStatus") && await page.isHidden("#clarifyStaging"), name + " refused");
  }
  await page.setInputFiles(fileInput, imageFile);
  await page.waitForSelector(readyImage);
  await page.tap("#clarifyStaging .staged-remove");
  expect(await page.isHidden("#clarifyStaging"), "image removed");
  for (const action of ["paste", "drop"]) {
    await page.evaluate((kind) => {
      const data = new DataTransfer();
      data.items.add(new File(["read this"], kind + ".txt", { type: "text/plain" }));
      const event = kind === "paste" ? new ClipboardEvent("paste", { bubbles: true, clipboardData: data })
        : new DragEvent("drop", { bubbles: true, dataTransfer: data });
      document.getElementById("clarifyNote")!.dispatchEvent(event);
    }, action);
    await page.waitForSelector("#clarifyStaging .kind-text:not([data-uploading])");
    expect(await page.innerText("#clarifyStaging .staged-name") === action + ".txt", action);
    await page.tap("#clarifyStaging .staged-remove");
  }
  await page.setInputFiles(fileInput, imageFile);
  await page.waitForSelector(readyImage);
  await page.tap(SEND);
  await page.waitForSelector("#undoToast:not([hidden])");
  await page.click("#undoBtn");
  await page.waitForSelector("#undoToast", { state: "hidden" });
  await openSheet(page);
  await page.waitForSelector(readyImage);
  expect(!sends.length && await page.inputValue("#clarifyNote") === note && (await checked(page)).join() === "visual" &&
    await page.getAttribute(style("prototype"), "aria-checked") === "true", "complete draft restored before delivery");
  expect(await page.innerText("#clarifyPrompts .prompt-summary-text") === note, "undo restores summary and input together");
  await page.click(SEND);
  await page.waitForSelector("#undoToast:not([hidden])");
  await page.click("#sendNowBtn");
  await page.waitForSelector("#undoToast", { state: "hidden" });
  const message = sends[0]!;
  expect(sends.length === 1 && message.args.filter(a => a === "--file").length === 1 && message.body.includes("icon-192.png") &&
    message.body.includes(note) && !message.body.includes(message.args[message.args.indexOf("--file") + 1]!), "one file delivered, no local path");
  await page.context().close();
};

const measureComposer = (page: Page) => page.evaluate(() => {
  const sheet = document.getElementById("clarifySheet")!;
  const nodes = (selector: string) => [...sheet.querySelectorAll<HTMLElement>(selector)].filter(e =>
    e.getClientRects().length && getComputedStyle(e).visibility === "visible");
  const controls = nodes("button, input, textarea");
  const bounds = controls.map(e => {
    const b = e.getBoundingClientRect();
    const height = Math.max(b.height, parseFloat(getComputedStyle(e, "::after").height) || 0);
    const extra = (height - b.height) / 2;
    return { left: b.left, right: b.right, width: b.width, height, top: b.top - extra, bottom: b.bottom + extra };
  });
  // Scrollable rows and lists clip their children before hit testing.
  const boxes = controls.map((e, i) => {
    let { left, right, top, bottom } = bounds[i]!;
    for (let p = e.parentElement; p && p !== sheet; p = p.parentElement) {
      const s = getComputedStyle(p);
      const rect = p.getBoundingClientRect();
      if (s.overflowX !== "visible") { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
      if (s.overflowY !== "visible") { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
    }
    return { left, right, top, bottom };
  });
  let overlap = 0;
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    overlap = Math.max(overlap, Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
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
  const under = (el: Element | null): string[] => (el ? [...under(el === sheet ? null : el.parentElement), getComputedStyle(el).backgroundColor] : []);
  const contrast = (el: Element, color: string) => {
    const fill = under(el);
    const [a, b] = [light(fill), light([...fill, color])];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const labels = nodes(".reason b, .cl-way span, .chip, .prompt-toggle, .prompt-name, .prompt-full, .prompt-text-btn, .prompt-icon-btn, .dr-attach, .staged-name, .staged-size, .staged-badge, #clarifyNote, .dr-label, .cl-preview, .btn:enabled");
  const ratios = labels.map(e => ({ name: e.id || e.className, ratio: contrast(e, getComputedStyle(e).color) }));
  const ways = nodes(".cl-way span");
  const square = ["eight", "terminal"].includes(document.documentElement.dataset.design ?? "");
  const corners = nodes(".reason, .prompt-toggle, .chip, .prompt-panel, .dr-composer, .staged-item, .cl-way");
  const wide = [document.documentElement, sheet, ...nodes("#clarifyBody, .dr-composer, .prompt-panel, .cl-ways, .cl-way, .prompt-bar")];
  return {
    min: Math.min(...bounds.flatMap(b => [b.width, b.height])), overlap,
    overflow: Math.max(...wide.map(e => e.scrollWidth - e.clientWidth)),
    worst: ratios.sort((a, b) => a.ratio - b.ratio)[0]!,
    margin: Math.min(...ways.map(e => (e.parentElement!.getBoundingClientRect().width - e.getBoundingClientRect().width) / 2)),
    wrap: ways.some(e => e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) + 1),
    flash: controls.some(e => getComputedStyle(e).getPropertyValue("-webkit-tap-highlight-color") !== "rgba(0, 0, 0, 0)"),
    corners: corners.filter(e => {
      const s = getComputedStyle(e);
      return square ? s.borderRadius !== "0px" : !s.getPropertyValue("corner-shape").includes("superellipse");
    }).map(e => e.id || e.className),
    oldBrand: sheet.innerText.includes("SwipeDeck"),
  };
});

steps.S18 = async ({ open }) => {
  const sizes = [[320, 568], [390, 844], [412, 915], [844, 390], [1280, 800], [1440, 900]] as const;
  const looks = LOOKS.filter(l => l.design || l.scheme === "ink");
  const failures: string[] = [];
  let count = 0, min = Infinity, contrast = Infinity, margin = Infinity, overlap = 0, overflow = 0;
  for (const locale of ["ja-JP", "en-US"]) {
    const page = await open(390, 844, { context: { locale, hasTouch: true } });
    await page.tap(reason("visual"));
    expect(await page.$eval(reason("visual"), e => getComputedStyle(e).outlineStyle === "none"), "no focus ring after tap");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible") && getComputedStyle(document.activeElement).outlineStyle !== "none"), "keyboard focus visible");
    await page.setInputFiles("#clarifyAttachInput", [imageFile, join(import.meta.dir, "../../package.json")]);
    await page.waitForSelector(readyImage);
    await page.waitForSelector("#clarifyStaging .kind-text:not([data-uploading])");
    await page.click("#clarifyPrompts .prompt-toggle");
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      for (const look of looks) {
        await page.evaluate(async (l) => {
          const root = document.documentElement;
          if (l.design) root.dataset.design = l.design;
          else delete root.dataset.design;
          (window as any).swipedeckPrefs.set({ scheme: l.scheme, mode: l.mode }, { animate: false });
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          await document.fonts.ready;
          await Promise.all(document.getElementById("clarifySheet")!.getAnimations().map(a => a.finished.catch(() => {})));
        }, look);
        const at = await measureComposer(page);
        count++;
        min = Math.min(min, at.min);
        contrast = Math.min(contrast, at.worst.ratio);
        margin = Math.min(margin, at.margin);
        overlap = Math.max(overlap, at.overlap);
        overflow = Math.max(overflow, at.overflow);
        if (at.min < 44 || at.overlap || at.overflow || at.worst.ratio < 4.5 || at.margin < 4 || at.wrap || at.flash || at.corners.length || at.oldBrand) {
          failures.push([locale, width, look.design ?? look.mode, JSON.stringify(at)].join(" "));
        }
      }
    }
    await page.context().close();
  }
  console.log("S18", { count, min, contrast, margin, overlap, overflow });
  expect(count === 192 && !failures.length, failures.length + " issues\n" + failures.slice(0, 20).join("\n"));
};

if (process.env.SWIPEDECK_CAPTURE_DIR) steps.S19 = async ({ open }) => {
  const shot = async (page: Page, name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.SWIPEDECK_CAPTURE_DIR!, name + ".png"), animations: "disabled" });
  };
  const page = await open(390, 844, { design: "carbon" });
  await shot(page, "carbon-ja-390");
  await page.tap(reason("visual"));
  await page.setInputFiles("#clarifyAttachInput", imageFile);
  await page.waitForSelector(readyImage);
  await page.tap("#clarifyPrompts .prompt-toggle");
  await page.evaluate(() => document.getElementById("clarifyPanel")!.scrollIntoView({ block: "start" }));
  await shot(page, "carbon-ja-390-expanded");
  await page.context().close();
  const small = await open(320, 568, { design: "carbon" });
  await shot(small, "carbon-ja-320");
  await small.context().close();
  const en = await open(390, 844, { context: { locale: "en-US" }, prefs: { mode: "light", scheme: "ink" } });
  await en.evaluate(() => delete document.documentElement.dataset.design);
  await shot(en, "standard-light-en-390");
  await en.context().close();
};

/** Compare rendered parts across two independent sheets, including their real hit tracks. */
const sheetParts = (page: Page, selector: string) => page.locator(selector).evaluate(async sheet => {
  await document.fonts.ready;
  await Promise.all(sheet.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
  const get = (s: string) => sheet.querySelector<HTMLElement>(s)!;
  const rect = (s: string) => get(s).getBoundingClientRect();
  const part = (s: string) => {
    const e = get(s);
    const b = rect(s);
    const css = getComputedStyle(e);
    return {
      width: b.width, height: b.height, hit: Math.max(b.height, parseFloat(getComputedStyle(e, "::after").height) || 0),
      border: css.border, radius: css.borderRadius, shape: css.getPropertyValue("corner-shape"),
      background: css.backgroundColor, color: css.color, padding: css.padding, gap: css.gap, shadow: css.boxShadow,
      font: css.font, outline: css.outline, highlight: css.getPropertyValue("-webkit-tap-highlight-color"),
    };
  };
  const grip = rect(":scope > .dr-grip");
  const bounds = sheet.getBoundingClientRect();
  const capsule = rect(".dr-composer");
  const footer = rect(".dr-actions, .cl-preview");
  const structure = [
    ".dr-entry > .dr-staging + .dr-composer > label.dr-attach:first-child > input[type=file][multiple]",
    ".dr-composer > .dr-attach + textarea:last-child",
    ".prompt-bar .prompt-row .chip[aria-pressed]", ".prompt-panel .prompt-pick .prompt-check",
  ].every(s => !!get(s));
  return {
    structure, centered: grip.left + grip.right === bounds.left + bounds.right,
    inset: grip.top - bounds.top, grip: part(".dr-grip"), capsule: part(".dr-composer"),
    plus: part(".dr-attach"), field: part(".dr-composer textarea"), icon: part(".dr-attach .line-icon"),
    plusInset: rect(".dr-attach").left - capsule.left,
    chip: part(".prompt-row .chip"), toggle: part(".prompt-toggle"),
    remove: get(".staged-remove") ? part(".staged-remove") : null,
    clearance: footer.top - capsule.bottom,
    visible: [".dr-composer", ".staged-remove"].filter(s => get(s)).every(s => {
      const b = rect(s);
      return [b.top + 1, b.bottom - 1].every(y => get(s).contains(document.elementFromPoint(b.left + b.width / 2, y)));
    }),
  };
});

steps.S20 = async ({ open }) => {
  const cases = [
    [390, 844, "carbon", "ja-JP"], [390, 844, "", "en-US"], [844, 390, "", "ja-JP"],
    [390, 844, "eight", "ja-JP"], [390, 844, "terminal", "en-US"],
  ] as const;
  for (const [width, height, design, locale] of cases) {
    const name = [width, height, design || "light", locale].join("-");
    const page = await open(width, height, { design, context: { locale, deviceScaleFactor: 2 },
      prefs: design ? undefined : { mode: "light", scheme: "ink" } });
    if (!design) await page.evaluate(() => delete document.documentElement.dataset.design);
    const capture = async (sheet: string, state: string) => {
      const { clearance, visible, ...parts } = await sheetParts(page, sheet);
      const at = name + "-" + state + "-" + sheet.slice(1);
      if (process.env.SWIPEDECK_SHOTS_DIR) {
        if (!["terminal", "eight"].includes(design)) await page.screenshot({ path: join(process.env.SWIPEDECK_SHOTS_DIR, at + ".png"), animations: "disabled" });
        console.log(at, JSON.stringify({ clearance, visible, ...parts }));
      }
      expect(!/そのまま話す|音声入力|聞き取り|speak|dictate|listening in/i.test(await page.locator(sheet).innerText() + await page.getAttribute(sheet + " .dr-composer textarea", "placeholder")), at + " no dictation hints");
      expect(parts.structure && parts.centered && parts.grip.width === 36 && parts.grip.height === 4, at + " handle and structure");
      expect(parts.capsule.height === parts.field.height + 6 && (state === "summary" || parts.capsule.height === 50) && parts.plusInset === 3 && parts.plus.border.startsWith("0px") && parts.plus.shadow === "none", at + " integrated capsule");
      for (const b of [parts.plus, parts.field, parts.toggle, parts.chip, parts.remove]) {
        if (b) expect(b.width >= 44 && b.hit >= 44 && b.highlight === "rgba(0, 0, 0, 0)", at + " touch target " + JSON.stringify(b));
      }
      if (state === "attached") expect(parts.remove && parts.remove.width >= 44 && parts.remove.height >= 44 &&
        parts.remove.background === "rgba(0, 0, 0, 0)", at + " transparent remove");
      if (width === 390 || state === "attached") expect(visible && clearance >= 0, at + " controls clipped, clearance " + clearance);
      return parts;
    };
    const check = async (sheet: string) => {
      const initial = await capture(sheet, "initial");
      if (sheet === "#clarifySheet") await page.tap(reason("visual"));
      await page.setInputFiles(sheet + " .dr-attach-input", imageFile);
      await page.waitForSelector(sheet + " .kind-image:not([data-uploading]) .staged-thumb");
      const attached = await capture(sheet, "attached");
      if (design === "carbon") {
        const toggle = page.locator(sheet + " .prompt-toggle");
        await toggle.tap();
        const list = page.locator(sheet + " .prompt-list");
        await list.locator(".prompt-pick").first().waitFor();
        const visible = await list.evaluate(e => {
          const r = e.getBoundingClientRect();
          return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 12));
        });
        expect(visible, sheet + " unfolded list in reach");
        await capture(sheet, "picker");
        await list.locator(".prompt-pick").first().tap();
        await toggle.tap();
        await page.locator(sheet + " .prompt-summary").waitFor();
        await capture(sheet, "summary");
        await page.tap(sheet + " .prompt-summary .prompt-icon-btn");
      }
      const input = page.locator(sheet + " .dr-composer textarea");
      await input.fill("1\n2\n3\n4\n5");
      const grown = await sheetParts(page, sheet);
      expect(grown.field.height === 116 && grown.capsule.outline !== "none", name + " growth and focus");
      return { initial, attached, multiline: grown.capsule };
    };
    const clarify = await check("#clarifySheet");
    await page.tap("#clarifyClose");
    await page.tap("#openNoteDock");
    const comment = await check("#drawer");
    for (const state of ["initial", "attached", "multiline"] as const) {
      const differences = Object.keys(comment[state]).filter(k => JSON.stringify(Reflect.get(comment[state], k)) !== JSON.stringify(Reflect.get(clarify[state], k)));
      expect(!differences.length, name + " " + state + " differ: " + differences.join(", "));
    }
    console.log("S20 identical", name);
    await page.context().close();
  }
};

/** Counts what is made for a picture's preview, and what is released. */
const countUrls = () => {
  const urls = ((window as any).urls = { made: [] as string[], freed: [] as string[] });
  const [make, free] = [URL.createObjectURL.bind(URL), URL.revokeObjectURL.bind(URL)];
  URL.createObjectURL = (o: Blob) => { const url = make(o); urls.made.push(url); return url; };
  URL.revokeObjectURL = (url: string) => { urls.freed.push(url); free(url); };
};
const urls = (page: Page) => page.evaluate(() => ({ ...(window as any).urls }) as { made: string[]; freed: string[] });
const unsaved = (page: Page) => page.evaluate(() => (window as any).__swipedeckHasUnsavedInput() as boolean);
/** Everything on the sheet, and whether each picture is really drawn. */
const written = (page: Page) => page.evaluate(async () => {
  const on = (s: string) => [...document.querySelectorAll<HTMLElement>(`#clarifySheet ${s}`)];
  const thumbs = on(".staged-thumb") as HTMLImageElement[];
  await Promise.all(thumbs.map((i) => i.decode().catch(() => {})));
  return JSON.stringify({
    reasons: on("[data-reason][aria-checked=true]").map((b) => b.dataset.reason), words: on("[data-word][aria-pressed=true]").map((b) => b.dataset.word),
    style: on("[data-visual][aria-checked=true]").map((b) => b.dataset.visual), term: (document.getElementById("termInput") as HTMLInputElement).value,
    note: (document.getElementById("clarifyNote") as HTMLTextAreaElement).value, chips: on("#clarifyQuickChips [aria-pressed=true]").length,
    files: on(".staged-name, .staged-item").length, drawn: thumbs.map((i) => i.naturalWidth > 0),
  });
});
const EMPTY = JSON.stringify({ reasons: [], words: [], style: ["auto"], term: "", note: "", chips: 0, files: 0, drawn: [] });
const MARK = "合言葉ヤマネコ817";
async function writeAll(page: Page): Promise<string> {
  for (const id of ["term", "visual"]) await page.click(reason(id));
  for (const word of [`${MARK}甲`, `${MARK}乙`]) {
    await page.fill("#termInput", word);
    await page.click("#termAdd");
  }
  await page.click(`[data-word="${MARK}乙"]`);
  await page.click(style("prototype"));
  await page.fill("#clarifyNote", `${MARK} 他社の例も`);
  await page.click("[data-testid=clarify-quick-chip-0]");
  await page.setInputFiles("#clarifyAttachInput", imageFile);
  await page.waitForSelector(readyImage);
  await page.fill("#termInput", `${MARK}途中`);
  const now = await written(page);
  const seen = JSON.parse(now);
  expect(seen.reasons.length === 2 && seen.words.join() === `${MARK}甲` && seen.style[0] === "prototype" && seen.chips === 1 && seen.drawn.join() === "true" && seen.term, `all written ${now}`);
  return now;
}
async function shut(page: Page): Promise<void> {
  // A notice may lie over the top edge, as it did before: pressed from the keyboard, not by position.
  await page.focus("#clarifyClose");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#clarifyBackdrop", { state: "hidden" });
}
/** One more read of the list, on purpose. */
async function readList(page: Page, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    const read = page.waitForResponse((r) => r.url().includes("/api/queue"));
    await page.evaluate(() => (window as any).__swipedeckRefresh());
    await (await read).finished();
    await page.waitForTimeout(150);
  }
}
const title = (page: Page) => page.innerText("#card .card-title");
/** Sends what waits for its eight seconds. */
const sendNow = (page: Page) => page.$eval("#sendNowBtn", (b) => (b as HTMLElement).click());
const undo = async (page: Page) => {
  await page.click("#undoBtn");
  await page.waitForSelector("#undoToast", { state: "hidden" });
};
/** Each picture released once, and only when nothing holds it any more. */
async function releasedOnce(page: Page, count: number, when: string): Promise<void> {
  const { made, freed } = await urls(page);
  expect(made.length === count && freed.length === count && new Set(freed).size === count && made.every((u) => freed.includes(u)), `${when}: ${JSON.stringify({ made, freed })}`);
}

steps.S21 = async ({ open }) => {
  const page = await open(390, 844, { init: countUrls });
  expect(!(await unsaved(page)), "an untouched sheet is not unsaved input");
  await shut(page);
  await openSheet(page);
  expect((await written(page)) === EMPTY && !(await unsaved(page)), "opened and closed: empty");
  const controls = () => page.$$eval("#clarifySheet :is(button, input, textarea)", (es) => es.length);
  const text = () => page.$eval("#clarifySheet", (e) => (e as HTMLElement).innerText.split("\n").slice(1).join("|"));
  const before = [await controls(), await text()];
  const all = await writeAll(page);
  const grip = async () => {
    const box = (await page.locator("#clarifySheet > .dr-grip").boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const at = (y: number) => [{ x: box.x + box.width / 2, y }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(box.y + 2) });
    for (let d = 20; d <= 360; d += 20) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(box.y + 2 + d) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const ways: Record<string, () => Promise<unknown>> = {
    "×": () => page.click("#clarifyClose"),
    outside: async () => {
      await page.waitForTimeout(400);
      const { y } = (await page.locator("#clarifySheet").boundingBox())!;
      expect(y >= 2, `a strip beside the sheet to tap: ${y}px`);
      await page.mouse.click(195, y / 2);
    },
    Escape: () => page.keyboard.press("Escape"),
    "pulled down": grip,
  };
  for (const [name, close] of Object.entries(ways)) {
    await close();
    await page.waitForSelector("#clarifyBackdrop", { state: "hidden", timeout: 4000 }).catch(() => { throw new Error(`${name} does not close the sheet`); });
    expect(await unsaved(page), `${name}: counted as unsaved`);
    await openSheet(page);
    expect((await written(page)) === all, `${name}: everything is back ${await written(page)}`);
    expect(!(await page.locator(`[data-word="${MARK}乙"]`).count()), `${name}: a word taken off does not come back`);
  }
  expect(!(await urls(page)).freed.length, "the picture is the same one all along");
  await shut(page);

  // The next card knows nothing of it.
  const first = await title(page);
  await page.$eval("#card [data-act=next-card]", (b) => (b as HTMLElement).click());
  await page.waitForFunction((was) => document.querySelector("#card .card-title")?.textContent !== was, first);
  await openSheet(page);
  expect((await written(page)) === EMPTY, `another card starts empty ${await written(page)}`);
  await shut(page);
  await page.$eval("#card [data-act=prev-card]", (b) => (b as HTMLElement).click());
  await openSheet(page);
  expect((await written(page)) === all, "and the first card still has it");
  await shut(page);

  // Nowhere on the phone: not in storage, not in a cache, not in a database.
  const stored = await page.evaluate(async (mark) => {
    const found: string[] = [];
    for (const [name, store] of [["local", localStorage], ["session", sessionStorage]] as const) if (JSON.stringify({ ...store }).includes(mark)) found.push(name);
    for (const name of await caches.keys()) for (const req of await (await caches.open(name)).keys()) {
      const body = await (await (await caches.open(name)).match(req))!.text().catch(() => "");
      if (req.url.includes(encodeURIComponent(mark)) || body.includes(mark)) found.push(`cache ${req.url}`);
    }
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      for (const store of db.objectStoreNames) {
        const rows = await new Promise<unknown[]>((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        if (JSON.stringify(rows).includes(mark)) found.push(`db ${name}/${store}`);
      }
      db.close();
    }
    if (location.href.includes(encodeURIComponent(mark)) || document.cookie.includes(mark)) found.push("url or cookie");
    return found;
  }, MARK);
  expect(!stored.length, `the words are stored in ${stored}`);

  // Taken off by hand, all of it: empty, and not unsaved. No new control, no new words.
  await openSheet(page);
  await page.click(`[data-word="${MARK}甲"]`);
  await page.fill("#termInput", "");
  await page.click(style("auto"));
  for (const id of ["term", "visual"]) await page.click(reason(id));
  await page.click("[data-testid=clarify-quick-chip-0]");
  await page.fill("#clarifyNote", "");
  await page.click("#clarifyStaging .staged-remove");
  await shut(page);
  expect(!(await unsaved(page)), "all taken off: nothing unsaved");
  await openSheet(page);
  expect((await written(page)) === EMPTY, `all taken off: empty ${await written(page)}`);
  await releasedOnce(page, 1, "taken off by hand");
  const after = [await controls(), await text()];
  expect(JSON.stringify(before) === JSON.stringify(after), `nothing new on the sheet ${JSON.stringify([before, after])}`);
  await page.fill("#termInput", "  ").catch(() => {});
  await page.fill("#clarifyNote", " \n ");
  await shut(page);
  expect(!(await unsaved(page)), "spaces alone are nothing");

  // Read again, the page has forgotten it.
  await openSheet(page);
  await page.fill("#clarifyNote", MARK);
  await shut(page);
  page.on("dialog", (d) => void d.accept());
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await openSheet(page);
  expect((await written(page)) === EMPTY, "gone after a reload");
  await page.context().close();
};

const threeQuestions = (item: Item): void => {
  item.question.decisions = [1, 2, 3].map((n) => ({
    question: `問い${n}: Beacon CLI の公開について決めますか？`,
    replies: [{ label: `案${n}A 進める`, recommended: true }, { label: `案${n}B 待つ`, recommended: false }],
  }));
};
const atQuestion = (page: Page, n: number) => page.waitForFunction((want) => document.querySelector("[data-testid=seq-step]")?.textContent?.includes(`${want} / 3`), n);
/** Waits on question `n`, with a picture of its own. */
async function leaveDraft(page: Page, text: string): Promise<void> {
  await openSheet(page);
  expect((await written(page)) === EMPTY, `a question starts empty ${await written(page)}`);
  await page.fill("#clarifyNote", text);
  await page.setInputFiles("#clarifyAttachInput", imageFile);
  await page.waitForSelector(readyImage);
  await shut(page);
}

for (const [i, kind] of (["clarify", "comment", "decision"] as const).entries()) steps[`S22${"abc"[i]}`] = async ({ open, items, sends }) => {
  threeQuestions(items[0]!);
  const page = await open(390, 844, { init: countUrls });
  await shut(page);
  await atQuestion(page, 1);
  await leaveDraft(page, "問い1の書きかけ");
  await page.keyboard.press("ArrowRight");
  await atQuestion(page, 2);
  await leaveDraft(page, "問い2の書きかけ");
  // Back on the first: its own words, not those of the second.
  await page.$eval("[data-testid=card-back-btn]", (b) => (b as HTMLElement).click());
  await atQuestion(page, 1);
  await openSheet(page);
  expect((await page.inputValue("#clarifyNote")) === "問い1の書きかけ", "question 1 has its own words");
  await shut(page);
  await page.keyboard.press("ArrowRight");
  await atQuestion(page, 2);
  await page.keyboard.press("ArrowRight");
  await atQuestion(page, 3);
  const send = async () => {
    if (kind === "clarify") {
      await openSheet(page);
      await page.click(reason("why"));
      await page.click(SEND);
    } else if (kind === "comment") {
      await page.click("[data-testid=dock-comment-btn]");
      await page.fill("[data-testid=comment-input]", "コメントで返します");
      await page.click("[data-testid=comment-send-btn]");
    } else await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])");
  };
  await send();
  await readList(page, 2);
  expect(!(await urls(page)).freed.length, `${kind}: nothing released while it waits`);
  await undo(page);
  // Taken back: the older drafts of the other questions are all there.
  while (!(await page.innerText("[data-testid=seq-step]")).includes("1 / 3")) await page.$eval("[data-testid=card-back-btn]", (b) => (b as HTMLElement).click());
  await openSheet(page);
  expect((await page.inputValue("#clarifyNote")) === "問い1の書きかけ" && JSON.parse(await written(page)).drawn.join() === "true", `${kind}: taken back, question 1 still has its draft`);
  await shut(page);
  await page.keyboard.press("ArrowRight");
  await atQuestion(page, 2);
  await page.keyboard.press("ArrowRight");
  await atQuestion(page, 3);
  if (kind === "clarify") {
    await openSheet(page);
    expect((await checked(page)).join() === "why", "the clarify itself is back too");
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
  } else await send();
  await sendNow(page);
  await page.waitForFunction(() => (window as any).urls.freed.length > 0, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  expect(sends.length === 1, `${kind}: sent once`);
  await releasedOnce(page, 2, `${kind} arrived`);
  await page.waitForFunction(() => !(window as any).__swipedeckHasUnsavedInput(), null, { timeout: 5000 });
  await page.context().close();
};

steps.S23 = async ({ open }) => {
  const page = await open(390, 844, { init: countUrls });
  const all = await writeAll(page);
  await page.click(SEND);
  await page.waitForSelector("#undoToast:not([hidden])");
  await readList(page, 2);
  expect(!(await urls(page)).freed.length, "the picture is kept while it waits");
  await undo(page);
  await openSheet(page);
  expect((await written(page)) === all, `back as it was, picture included ${await written(page)}`);
  await page.fill("#clarifyNote", "取り消して直した");
  const edited = await written(page);
  await shut(page);
  await openSheet(page);
  expect((await written(page)) === edited, "the edit is what comes back");
  expect(!(await urls(page)).freed.length, "one owner all along");
  await page.context().close();
};

/** What the page is told about the list, from the real answer. */
type Edit = (queue: { cards: any[]; errors: string[] }) => void;
async function editList(page: Page): Promise<(edit: Edit | null) => void> {
  let edit: Edit | null = null;
  await page.route("**/api/queue*", async (route) => {
    const res = await route.fetch();
    const queue = await res.json();
    edit?.(queue);
    await route.fulfill({ response: res, json: queue });
  });
  return (next) => (edit = next);
}
const without = (number: number): Edit => (q) => { q.cards = q.cards.filter((c) => c.itemNumber !== number); };
const showCard = async (page: Page, number: number) => {
  for (let i = 0; i < 20 && !(await title(page)).includes(String(number)); i++) {
    await page.$eval("#card [data-act=next-card], #card [data-act=prev-card]", (b) => (b as HTMLElement).click()).catch(() => {});
    await page.waitForTimeout(150);
  }
  expect((await title(page)).includes(String(number)), `card ${number} is in front: ${await title(page)}`);
};

steps.S24 = async ({ open }) => {
  const page = await open(390, 844, { init: countUrls });
  const edit = await editList(page);
  const gone = without(93);
  await readList(page);

  // Gone while the sheet is open: still readable, not sendable, and closing keeps nothing.
  await writeAll(page);
  edit(gone);
  await readList(page);
  expect((await page.isDisabled(SEND)) && (await page.locator("#clarifyStale button").count()) > 0, "gone: cannot be sent, can be copied");
  await shut(page);
  await releasedOnce(page, 1, "closed after it was gone");
  edit(null);
  await readList(page, 2);
  await showCard(page, 93);
  await openSheet(page);
  expect((await written(page)) === EMPTY, `gone then back: empty ${await written(page)}`);

  // Closed first, then missing: once, or from a list with an error, it waits; twice, it goes.
  const all = await writeAll(page);
  await shut(page);
  edit(gone);
  await readList(page);
  expect(!(await unsaved(page)), "missing: does not hold the page back");
  edit(null);
  await readList(page, 2);
  expect(await unsaved(page), "back: counted again");
  edit((q) => { gone(q); q.errors.push("Lighthouse: unavailable"); });
  await readList(page, 3);
  edit(null);
  await readList(page);
  await showCard(page, 93);
  await openSheet(page);
  expect((await written(page)) === all, `missing once, or with an error: everything waited ${await written(page)}`);
  await shut(page);
  // Put off or filtered away, it is still on the deck.
  await page.click("[data-testid=card-snooze-btn]");
  await page.waitForFunction(() => !document.querySelector("#card .card-title")?.textContent?.includes("93"));
  expect(await unsaved(page), "put off: still counted");
  await readList(page, 2);
  expect((await urls(page)).freed.length === 1, "put off: not dropped");
  edit(gone);
  await readList(page, 3);
  await releasedOnce(page, 2, "missing twice");
  edit(null);
  await readList(page);
  expect(!(await unsaved(page)), "missing twice: gone for good");
  await page.context().close();

  // Something new is asked on the same card.
  const next = await open(390, 844, { init: countUrls });
  const ask = await editList(next);
  await writeAll(next);
  await shut(next);
  ask((q) => { for (const c of q.cards) if (c.itemNumber === 93) c.eventId = "evt-93-next"; });
  await readList(next);
  await releasedOnce(next, 1, "a newer round");
  await openSheet(next);
  expect((await written(next)) === EMPTY, "a newer round starts empty");
  await next.context().close();
};

steps.S25 = async ({ open, items, sends }) => {
  const page = await open(390, 844, { init: countUrls });
  // Refused: what was written, picture and all, is shown again.
  for (const behind of [false, true]) {
    const all = await writeAll(page);
    const before = (await urls(page)).freed.length;
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    items[0]!.question.eventId = `evt-93-${behind ? "c" : "b"}`;
    await readList(page, 2);
    expect((await urls(page)).freed.length === before, "the newer round does not touch what is being sent");
    if (behind) {
      // By keyboard: the notice of the one refused before lies over the button, and the eight seconds are running.
      await page.focus("[data-testid=open-clarify-btn]");
      await page.keyboard.press("Enter");
      await page.waitForSelector("#clarifySheet", { state: "visible" });
      expect(!(await page.$eval("#undoToast", (e) => (e as HTMLElement).hidden)), "the send still waits");
    }
    await sendNow(page);
    if (behind) {
      await page.waitForTimeout(1500);
      expect((await written(page)) === EMPTY, `the sheet of the other card stays as it is ${await page.innerText("#clarifyTarget")} ${await written(page)}`);
      // The notice about the refused one lies over the top edge: closed from the keyboard.
      await page.$eval("#clarifyClose", (b) => (b as HTMLElement).click());
    }
    await page.waitForFunction((n) => !document.getElementById("clarifyBackdrop")!.hidden && (document.getElementById("clarifyNote") as HTMLTextAreaElement).value.includes(n), MARK, { timeout: 10000 });
    expect((await written(page)) === all, `refused${behind ? " behind another sheet" : ""}: all back ${await written(page)}`);
    expect((await page.isDisabled(SEND)) && !sends.length, "and not sendable to the newer round");
    await shut(page);
    const { made, freed } = await urls(page);
    expect(made.length === before + 1 && freed.length === before + 1 && new Set(freed).size === freed.length, `closed: released once ${JSON.stringify({ made, freed })}`);
    await readList(page, 2);
    await showCard(page, 93);
    await openSheet(page);
    expect((await written(page)) === EMPTY, `the newer round starts empty ${await written(page)}`);
  }
  // Taken back, with the newer round read afterwards: nothing of the old one shows anywhere.
  await writeAll(page);
  await page.click(SEND);
  await page.waitForSelector("#undoToast:not([hidden])");
  items[0]!.question.eventId = "evt-93-d";
  await readList(page, 2);
  expect((await urls(page)).freed.length === 2, "kept until it is taken back");
  await undo(page);
  await readList(page, 2);
  await releasedOnce(page, 3, "taken back to an older round");
  await showCard(page, 93);
  await openSheet(page);
  expect((await written(page)) === EMPTY && !(await unsaved(page)), `taken back to an older round: empty ${await written(page)}`);
  await page.context().close();
};

steps.S26 = async ({ open }) => {
  const page = await open(390, 844, { init: countUrls });
  await page.route("**/api/clarify", (route) => route.fulfill({ status: 504, json: { ok: false, code: "send_unknown", error: "timed out" } }));
  await shut(page);
  await showCard(page, 94);
  await openSheet(page);
  await page.fill("#clarifyNote", "94 の書きかけ");
  await shut(page);
  await showCard(page, 93);
  await openSheet(page);
  await writeAll(page);
  await page.click(SEND);
  await page.waitForSelector("#undoToast:not([hidden])");
  await sendNow(page);
  await page.waitForFunction(() => (window as any).urls.freed.length > 0, null, { timeout: 10000 });
  await readList(page, 2);
  await releasedOnce(page, 1, "outcome unknown");
  expect(await page.isHidden("#clarifyBackdrop"), "nothing is offered for a second send");
  await showCard(page, 94);
  await openSheet(page);
  expect((await page.inputValue("#clarifyNote")) === "94 の書きかけ", "another card keeps its draft");
  await page.context().close();
};

steps.S27 = async ({ open, sends }) => {
  for (const [locale, emptied, cleared, saved] of [["ja-JP", "", "メモを外しました", "メモを保存しました"], ["en-US", " \n ", "Note removed", "Note saved"]] as const) {
    const page = await open(390, 844, { context: { locale } });
    await shut(page);
    const comment = async () => {
      await page.click("[data-testid=dock-comment-btn]");
      await page.waitForSelector("#drawer", { state: "visible" });
    };
    const said = (words: string) => page.waitForFunction((w) => document.getElementById("arenaMsg")?.textContent?.includes(w), words, { timeout: 5000 });
    const has = () => page.getAttribute("[data-testid=dock-comment-btn]", "data-has-note");
    const memo = `メモヤマネコ${locale}`;
    await comment();
    await page.fill("[data-testid=comment-input]", memo);
    await page.click("#noteSave");
    await said(saved);
    expect((await has()) === "true" && (await page.innerText("#card")).includes(memo), "the memo is on the card");
    // Emptied and closed: still there. Opened again, the button offers to take it off.
    await comment();
    await page.fill("[data-testid=comment-input]", "");
    await page.focus("#drawerClose");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    expect((await has()) === "true", "closing takes nothing off");
    await comment();
    await page.fill("[data-testid=comment-input]", emptied);
    await page.focus("#noteSave");
    await page.keyboard.press("Enter");
    await said(cleared);
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    expect((await has()) === "false" && !(await page.innerText("#card")).includes(memo), "off the card and off the button");
    const before = sends.length;
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])");
    await sendNow(page);
    for (let i = 0; i < 60 && sends.length === before; i++) await page.waitForTimeout(100);
    expect(sends.length === before + 1 && !JSON.stringify(sends[before]).includes("メモヤマネコ"), `the decision carries no memo ${sends[before]?.body}`);
    await page.context().close();
  }
};

export async function runClarifySheetE2E(): Promise<void> {
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  const only = process.env.SWIPEDECK_ONLY;
  const failed: string[] = [];
  try {
    for (const [name, step] of Object.entries(steps)) {
      if (only && !only.split(",").includes(name)) continue;
      try {
        await withRig(browser, step);
        console.log(`PASS ${name}`);
      } catch (e) {
        failed.push(name);
        console.error(`FAIL ${name}: ${(e as Error).message}`);
      }
    }
  } finally {
    await browser.close();
  }
  if (failed.length) throw new Error(`clarify-sheet: ${failed.join(", ")}`);
}

if (import.meta.main) {
  await runClarifySheetE2E();
  console.log("clarify-sheet e2e: all passed");
  process.exit(0);
}
