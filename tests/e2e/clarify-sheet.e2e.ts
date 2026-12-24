// The 分からん sheet (#570): any number of reasons at once, and how to show it.
//   S1  the layout, the only part that depends on it: what is in reach on each screen, low screens, and
//       a panel opens right under the line of its button
//   S2  nothing picked at first; several reasons, on and off; the line that says what the bot is told
//   S3  how to show it: opens with its reason, starts at おまかせ, arrow keys, remembered while open
//   S4  the quick phrases stay on one sideways row, with the add form outside it; the note grows to 3 lines
//   S5  the words of a refused (409) request all come back
//   S6  sent: the bot gets only the picked steps, in the language of the screen; the words reach the lexicon
//   S7  On Air keeps its own words; 8-Bit / Terminal have square corners; largest text is never cut
//   S8  dictation: a 44px microphone, a status line only while it matters, nothing at all without support
//   S9  taken back before it is sent; names for a screen reader; no motion when the owner asked for none
// Real Chrome + real server + fake Orca CLI. Synthetic fixtures only.

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { CLARIFY_GROUPS, CLARIFY_REASON_IDS, CLARIFY_ROWS, clarifyRow } from "../../src/shared/clarify-reasons";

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
}

const reason = (id: string) => `[data-testid=clarify-reason-${id}]`;
const style = (id: string) => `[data-testid=clarify-visual-${id}]`;
const ALL = CLARIFY_ROWS.length;
const ja = (id: (typeof CLARIFY_REASON_IDS)[number]) => clarifyRow(id).ja;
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
  const items = [93, 94].map((number) => ({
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
    if (args[2] === "show") return ok({ item: items.find((i) => i.number === Number(args[3])), events: [] });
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
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  try {
    await run({
      sends,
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
      minHeight: Math.min(...reasons.map((r) => r.getBoundingClientRect().height)),
      sheetTop: box("#clarifySheet").top,
      sendBottom: box("#clarifySend").bottom,
      sendHeight: box("#clarifySend").height,
      previewHeight: document.querySelector("#clarifyPreview")!.getClientRects().length ? box("#clarifyPreview").height : 0,
      cut: shown.filter((e) => !e.closest(".cl-chips-frame, .cl-sr, #clarifyVoiceStatus, .target-pill") && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.className),
      small: shown.filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && parseFloat(getComputedStyle(e).fontSize) < 11).map((e) => e.id || e.className),
      sideways: document.documentElement.scrollWidth - innerWidth,
    };
  });

const steps: Record<string, (rig: Rig) => Promise<void>> = {
  S1: async ({ open }) => {
    const check = async (w: number, h: number, all: boolean, opts: Parameters<typeof open>[2] = {}) => {
      const page = await open(w, h, opts);
      const at = await layout(page);
      const where = `${w}x${h} ${JSON.stringify(at)}`;
      expect(at.sheetTop >= 0 && at.sendBottom <= h && at.sendHeight >= 44, `send button on screen ${where}`);
      if (all) expect(at.visible === ALL, `every reason without scrolling ${where}`);
      expect(at.minHeight >= 44, `press height ${where}`);
      expect(!at.cut.length && !at.small.length && at.sideways <= 0, `nothing cut or tiny ${where}`);
      for (const [id, panel] of [["visual", "#visualPick"], ["term", "#termPick"]] as const) {
        await page.click(reason(id));
        const gap = await page.evaluate(([button, box]) => {
          const b = document.querySelector(button!)!.getBoundingClientRect();
          const p = document.querySelector(box!)!.getBoundingClientRect();
          const between = [...document.querySelectorAll("[data-reason]")].filter((r) => r.getBoundingClientRect().top >= b.bottom - 1 && r.getBoundingClientRect().top < p.top).length;
          return { below: p.top - b.bottom, between, wide: p.width > document.getElementById("clarifyReasons")!.clientWidth - 2 };
        }, [reason(id), panel]);
        expect(gap.below >= 0 && gap.between === 0 && gap.wide, `${panel} right under its line ${w}x${h} ${JSON.stringify(gap)}`);
        if (all && id === "visual") expect((await layout(page)).visible === ALL || h < 900, `still every reason with it open ${w}x${h}`);
        await page.click(reason(id));
      }
      await page.context().close();
    };
    await Promise.all([check(412, 915, true), check(390, 844, true), check(320, 568, false), check(915, 412, false)]);
    await Promise.all([check(412, 915, true, { design: "onair" }), check(412, 915, false, { prefs: { fontScale: "xl" } }), check(390, 844, false, { context: { locale: "en-US" } })]);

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
    await page.click(reason("dense"));
    expect(await page.isEnabled(SEND), "term with another reason needs no word");
    await page.click(reason("remix"));
    expect((await checked(page)).join() === "term,dense,remix" && (await page.innerText("#clarifyCount")) === "3件選択中", "three at once");
    expect((await preview(page)) === `Bot への指示：${(["term", "dense", "remix"] as const).map((id) => ja(id).hint).join("、")}`, `told ${await preview(page)}`);
    await page.click(reason("dense"));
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
    expect((await page.locator("#clarifyCount").isHidden()) && (await page.locator("#visualPick").isHidden()) && (await page.locator("#termPick").isHidden()), "nothing left open");
    await page.click(reason("dense"));

    // Opening again starts clean.
    await page.click("#clarifyClose");
    await openSheet(page);
    expect((await checked(page)).length === 0, "a new sheet starts with nothing picked");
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
    const tall = await page.$$eval("[data-visual]", (cs) => cs.map((c) => parseFloat(getComputedStyle(c, "::after").height)));
    expect(tall.every((h) => h >= 44), `44px to press ${tall}`);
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
    expect(first.tops === 1 && first.n === 6 && first.more && first.fade === "end", `one row, five phrases and 追加 ${JSON.stringify(first)}`);
    await page.click("[data-testid=clarify-chip-add]");
    expect(await page.$eval("[data-testid=clarify-chip-form]", (f) => !f.closest("#clarifyQuickChips")), "the form is outside the sideways row");
    await page.fill("[data-testid=clarify-chip-input]", "他社の例も添えて");
    await page.click("[data-testid=clarify-chip-save]");
    await page.click("[data-testid=clarify-custom-chip-0]");
    await page.click("[data-testid=clarify-quick-chip-0]");
    const note = await page.inputValue("#clarifyNote");
    expect(note.startsWith("他社の例も添えて / "), `phrases join the note: ${note}`);
    const noteHeight = () => page.$eval("#clarifyNote", (n) => n.getBoundingClientRect().height);
    await page.fill("#clarifyNote", "");
    const one = await noteHeight();
    await page.fill("#clarifyNote", "1\n2\n3\n4\n5\n6");
    const max = await noteHeight();
    expect(one >= 44 && one <= 46 && max > 85 && max <= 95, `one line to three: ${one} -> ${max}`);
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
    expect((body.match(/^\d+\. /gm) ?? []).join("") === "1. 2. 3. " && body.includes("短い動画: 動き") && !body.includes("一次情報") && body.includes("お願い: まずチャットで考えを返し、次のとおり直して"), `only the picked steps\n${body}`);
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
    expect((await en.innerText(`${reason("dense")} b`)) === ja("dense").title, "reasons follow the language");
    expect((await en.getAttribute("#clarifyNote", "placeholder")) === ja("remix").noteExample, "and so does the example");
    await en.click(reason("remix"));
    await en.evaluate(() => document.querySelector<HTMLElement>('[data-lang-opt="en"]')!.click());
    expect((await en.innerText(`${reason("dense")} b`)) === clarifyRow("dense").en.title, "and back");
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
    expect(titles.join() === CLARIFY_ROWS.map((row) => row.ja.show.title).join(), titles.join());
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
      const round = await page.$$eval("#clarifySheet :is(.reason, .reason-dot, .chip, .visual-pick, .cl-preview, .voice-btn, textarea)", (es) => es.filter((e) => getComputedStyle(e).borderRadius !== "0px").map((e) => e.className || e.id));
      expect(!round.length, `${design} square ${round}`);
      await page.context().close();
    }
    for (const locale of ["ja-JP", "en-US"]) {
      const page = await open(390, 844, { prefs: { fontScale: "xl" }, context: { locale } });
      for (const id of ["visual", "consequence"]) await page.click(reason(id));
      const at = await layout(page);
      expect(!at.cut.length && at.sideways <= 0 && at.sendBottom <= 844, `largest text ${locale} ${JSON.stringify(at)}`);
      await page.context().close();
    }
  },

  S8: async ({ open }) => {
    const page = await open(412, 915, {
      init: () => {
        class Fake {
          onerror?: (e: { error: string }) => void;
          onend?: () => void;
          start() {}
          stop() {}
          abort() {}
        }
        (window as any).SpeechRecognition = class extends Fake {
          constructor() {
            super();
            (window as any).rec = this;
          }
        };
      },
    });
    const mic = await page.locator("#clarifyVoiceBtn").boundingBox();
    expect(mic!.width >= 44 && mic!.height >= 44 && (await page.getAttribute("#clarifyVoiceBtn", "aria-label")) === "音声入力を開始", `microphone ${JSON.stringify(mic)}`);
    const status = () => page.$eval("#clarifyVoiceStatus", (s) => s.getBoundingClientRect().height > 4);
    expect(!(await status()), "no status line at rest");
    await page.click("#clarifyVoiceBtn");
    expect((await status()) && (await page.getAttribute("#clarifyVoiceBtn", "aria-pressed")) === "true", "shown while listening");
    await page.evaluate(() => (window as any).rec.onerror({ error: "no-speech" }));
    expect((await status()) && (await page.innerText("#clarifyVoiceStatus")).includes("聞き取れません"), "shown on an error");
    await page.context().close();
    const none = await open(412, 915, { init: () => ["SpeechRecognition", "webkitSpeechRecognition"].forEach((k) => ((window as any)[k] = undefined)) });
    expect((await none.locator("#clarifyVoiceBtn").isHidden()) && (await none.locator("#clarifyVoiceStatus").isHidden()), "no button without support");
    await none.context().close();
  },

  S9: async ({ open, sends }) => {
    const page = await open(412, 915);
    // One name per button, even when the title takes two lines; the panel is named after its question.
    for (const id of CLARIFY_REASON_IDS) {
      const name = id === "term" ? `${ja(id).title} (辞書連動)` : ja(id).title;
      const found = page.getByRole("checkbox", { name, exact: true });
      expect((await found.count()) === 1 && (await found.getAttribute("data-reason")) === id, `named ${name}`);
    }
    for (const { ja: group } of CLARIFY_GROUPS) expect((await page.getByRole("group", { name: group.title, exact: true }).count()) === 1, `group ${group.title}`);
    await page.click(reason("visual"));
    expect((await page.getByRole("radiogroup", { name: "画面・図で見たい — どう見たい？" }).count()) === 1, "the ways to show it have a name");
    expect((await page.getAttribute("#clarifyPreview", "role")) === "status", "what the bot is told is read out");

    // Taken back: the card returns, nothing was sent, and the sheet starts clean.
    const card = await page.innerText("#card .card-title");
    await page.click(reason("discuss"));
    await page.click(SEND);
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.click("#undoBtn");
    await page.waitForSelector("#undoToast", { state: "hidden" });
    expect((await page.innerText("#card .card-title")) === card && !sends.length, "the same card is back and nothing was sent");
    await openSheet(page);
    expect((await checked(page)).length === 0 && (await page.isDisabled(SEND)), "clean after taking it back");
    await page.context().close();

    // Motion: a short opening by default, none when the phone or the owner turned it off.
    for (const [reducedMotion, user, want] of [["no-preference", "", "clarify-open"], ["no-preference", "off", "none"], ["reduce", "", "none"]] as const) {
      const p = await open(412, 915, { context: { reducedMotion } });
      if (user) await p.evaluate((v) => (document.body.dataset.userMotion = v), user);
      await p.click(reason("visual"));
      const name = await p.$eval("#visualPick", (e) => getComputedStyle(e).animationName);
      expect(name === want, `motion ${reducedMotion}/${user || "default"}: ${name}`);
      await p.context().close();
    }
  },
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
