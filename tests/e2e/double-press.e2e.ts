// One press, one action (#542): the undo bar's buttons vanish when pressed and the next card slides in
// under the finger, so the second half of a double press must never decide a card nobody has read.
//   P1  after 「今すぐ送る」 / 「取り消す」 a press at the same spot (or of the same key) is ignored within
//       0.55 s of release (0.28 s for touch Undo), and within 0.4 s of the press ignored before it
//   P2  a press elsewhere works at once, and ends the guard
//   P3  the same on a phone six times slower
//   P4  a swipe, the button next to it and a new answer right after the press still work
//   P5  the same after every button that answers a card or puts it off: the next card's own button is ignored
//       within 0.55 s; a primary touch can use an enabled bar action 0.35 s after release
//   P6  次へ onto a question the owner has answered already works at any pace; so do the buttons that only
//       move about, and choosing an option right before deciding
// Real Chrome + real server + fake Orca CLI. Synthetic fixtures only.
// SWIPEDECK_REPORT=1 lists every case without failing; SWIPEDECK_PROBE=1 prints what each double press does.
// SWIPEDECK_ONLY=<regex> runs only the cases whose name matches.

import "../isolate-data-dir";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const PROBE = process.env.SWIPEDECK_PROBE === "1";
const REPORT = process.env.SWIPEDECK_REPORT === "1";
const ONLY = new RegExp(process.env.SWIPEDECK_ONLY || ".");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const GAPS = [100, 300, 500, 700, 900, 1200] as const;
/** The rule in src/client/double-press.ts, written out here so that a change there shows. */
const DOUBLE_PRESS_MS = 550;
const SERIES_MS = 400;
type Input = "mouse" | "touch" | "Enter" | "Space";
const INPUTS: Input[] = ["mouse", "touch", "Enter", "Space"];

export function chromePath(): string {
  const found = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ].find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const reply = (label: string, recommended = false) => ({ label, recommended });
const REPLIES = [reply("A 週替わりで回す", true), reply("B 固定の二人制"), reply("C 来週まで保留")];

/** One bot with five waiting cards; `sequence` makes the first one a three-question card. */
function fakeOrca(sequence = false) {
  const sends: string[][] = [];
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = (n: number) => ({
    number: n,
    owner: { name: "Lighthouse" },
    title: `Beacon 当番表の確定 ${n}`,
    status: "needs_you",
    question: {
      eventId: `evt-${n}`,
      text: "当番表の案です。",
      decisions:
        sequence && n === 51
          ? ["点灯の順番はどれにしますか？", "交代の時刻はどれにしますか？", "予備の担当はどれにしますか？"].map((question) => ({ question, replies: REPLIES }))
          : [{ question: `当番表 ${n} はどれで確定しますか？`, replies: REPLIES }],
    },
  });
  const items = [51, 52, 53, 54, 55].map(item);
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Lighthouse", paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      // The message goes by a file that is gone after the call: kept here as one more argument.
      const file = args[args.indexOf("--body-file") + 1];
      sends.push(args.includes("--body-file") ? [...args, readFileSync(file!, "utf8")] : args);
      return ok({});
    }
    if (args[2] === "list") return ok(args.includes("in-progress") ? { items: [], counts: {} } : { items, counts: { needs_you: items.length } });
    if (args[2] === "show") return ok({ item: items.find((i) => i.number === Number(args[3])), events: [] });
    return ok({});
  };
  return { sends, runner };
}

export interface Rig {
  page: Page;
  cdp: CDPSession;
  sends: string[][];
  errors: string[];
}

const PHONE = { width: 412, height: 915 };

/** What reached the page, seen before the page's own listeners can stop it. */
interface Seen {
  /** When each press went down, and the undo bar's button (or the bar itself) it was on. */
  presses: { at: number; on: string }[];
  clicks: number[];
  clickTargets: string[];
  /** When each finger or mouse button came up: 「後で」 works then, and its card is gone before a click. */
  ups: number[];
  /** When the undo bar opened for a new answer, and since when it takes presses. */
  decided: number[];
  barReady: number;
}
type SeenWindow = Window & { seen: Seen };

function watchPresses(): void {
  const w = window as unknown as SeenWindow;
  w.seen = { presses: [], clicks: [], clickTargets: [], ups: [], decided: [], barReady: Infinity };
  for (const type of ["pointerdown", "keydown"])
    window.addEventListener(type, (e) => {
      if (!e.isTrusted || (e as KeyboardEvent).repeat) return;
      const target = e.target as Element;
      w.seen.presses.push({ at: e.timeStamp, on: target.closest?.("#undoToast") ? target.closest("button")?.id || "undoToast" : "" });
    }, true);
  window.addEventListener("pointerup", (e) => { if (e.isTrusted) w.seen.ups.push(e.timeStamp); }, true);
  window.addEventListener("click", (e) => {
    if (!e.isTrusted) return;
    w.seen.clicks.push(e.timeStamp);
    const button = (e.target as Element).closest("button");
    w.seen.clickTargets.push(button?.id || button?.dataset.testid || "");
  }, true);
  document.addEventListener("DOMContentLoaded", () => {
    const bar = document.getElementById("undoToast")!;
    let open = !bar.hidden;
    new MutationObserver((changes) => {
      if (!bar.hidden && !open) w.seen.decided.push(performance.now());
      open = !bar.hidden;
      if (changes.some((c) => c.attributeName === "data-guard")) w.seen.barReady = bar.dataset.guard ? Infinity : performance.now();
    }).observe(bar, { attributes: true, attributeFilter: ["hidden", "data-guard"] });
  });
}
const forgetPresses = (page: Page) =>
  page.evaluate(() => Object.assign((window as unknown as SeenWindow).seen, { presses: [], clicks: [], clickTargets: [], ups: [], decided: [] }));
export const seenBy = (page: Page): Promise<Seen> => page.evaluate(() => (window as unknown as SeenWindow).seen);

export async function withRig<T>(browser: Browser, tmp: string, touch: boolean, sequence: boolean,
  run: (rig: Rig) => Promise<T>, viewport = PHONE, locale = "ja-JP", query = ""): Promise<T> {
  const orca = fakeOrca(sequence);
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner: orca.runner,
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 400,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const context = await browser.newContext({
    viewport,
    ...(touch ? { isMobile: true, hasTouch: true } : {}),
    locale,
    serviceWorkers: "block",
  });
  try {
    const page = await context.newPage();
    await page.addInitScript(watchPresses);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.port}/${query}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("[data-testid=card-confirm-btn]");
    return await run({ page, cdp: await context.newCDPSession(page), sends: orca.sends, errors });
  } finally {
    await context.close();
    void server.stop(true);
  }
}

export const CONFIRM = "[data-testid=card-confirm-btn]";
const SNOOZE = "[data-testid=card-snooze-btn]";
type Spot = { x: number; y: number };
export async function centerOf(page: Page, selector: string): Promise<Spot> {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${selector} is on screen`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** One real press at `at` (pointer) or on whatever holds the focus (keys); gives the time of the release. */
async function press(rig: Rig, input: Input, at: Spot, hold = 30): Promise<number> {
  let released = 0;
  if (input === "mouse") {
    await rig.page.mouse.move(at.x, at.y);
    await rig.page.mouse.down();
    await sleep(hold);
    released = performance.now();
    await rig.page.mouse.up();
  } else if (input === "touch") {
    await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await sleep(hold);
    released = performance.now();
    await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await rig.page.keyboard.down(input);
    await sleep(hold);
    released = performance.now();
    await rig.page.keyboard.up(input);
  }
  return released;
}

/** The same press twice; the gap is measured from the first release to the second press. */
async function twice(rig: Rig, input: Input, selector: string, gap: number): Promise<Spot> {
  const at = await centerOf(rig.page, selector);
  if (input === "Enter" || input === "Space") await rig.page.locator(selector).first().focus();
  const start = performance.now();
  await press(rig, input, at);
  await sleep(Math.max(0, gap - (performance.now() - start)));
  await press(rig, input, at);
  return at;
}

const cardId = (page: Page) => page.getAttribute("[data-testid=deck-card]", "data-card-id");
const step = (page: Page) => page.evaluate(() => document.querySelector("[data-testid=seq-step]")?.textContent?.trim() ?? "");
const pendingText = (page: Page) =>
  page.evaluate(() => (document.getElementById("undoToast")!.hidden ? "" : (document.getElementById("undoLabel")!.textContent ?? "").replace(/\s+/g, " ").trim()));

async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Decides the card in view with its confirm button, then lets the bar and the next card settle. */
async function decideFirst(rig: Rig): Promise<void> {
  const before = await cardId(rig.page);
  await rig.page.locator("[data-testid=card-confirm-btn]").click();
  await rig.page.locator("#undoToast:not([hidden])").waitFor();
  await until(async () => (await cardId(rig.page)) !== before, "the next card");
  await sleep(700);
}

/** Puts the first card off: the line that counts such cards comes up, and the next cards keep their places. */
async function snoozeFirst({ page }: Rig): Promise<void> {
  await page.locator(SNOOZE).click();
  await until(async () => (await cardNumber(page)) === 52, "the next card");
  await sleep(700);
}

/** The two ways the 分からん sheet sends: asking for the card again, and asking for advice on the new card. */
const CLARIFY_WAYS = [
  { name: "分からん（出し直し）", tile: "dense", button: "この内容で出し直しを頼む", says: "問いを出し直してください" },
  { name: "分からん（相談）", tile: "discuss", button: "この内容で相談する", says: "返事を待たずに必ず選択肢付きのカード" },
] as const;
type ClarifyWay = (typeof CLARIFY_WAYS)[number];

/** Opens the sheet, picks the way's tile and waits for the send button to say what it will do. */
const openClarifyReady = (way: ClarifyWay) => async ({ page }: Rig): Promise<void> => {
  await page.locator("#openClarify").click();
  await page.locator(`[data-testid=clarify-reason-${way.tile}]`).click();
  await page.locator("#clarifySend:not([disabled])").waitFor();
  const says = (await page.locator("#clarifySend").innerText()).trim();
  expect(says === way.button, `the send button says ${says}`);
  await sleep(500);
};

/** Whatever lies over the deck: a sheet, the comment drawer, the viewer or a dialog. */
const overlays = (page: Page): Promise<string[]> =>
  page.evaluate(() => [
    ...[...document.querySelectorAll<HTMLElement>("body > .sheet-backdrop:not([hidden]), #drawerBackdrop:not([hidden]), dialog[open]")].map((e) => e.id || e.tagName),
    ...(document.body.classList.contains("fs-open") ? ["fs"] : []),
  ]);

async function openCommentReady({ page }: Rig): Promise<void> {
  await page.locator("#openNoteDock").click();
  await page.locator("#drawerBackdrop:not([hidden])").waitFor();
  await page.locator("#commentInput").fill("試しのコメント");
  await sleep(500);
}

/** A three-question card with the first two answered, back at the first one. */
async function backToAnswered({ page }: Rig): Promise<void> {
  for (const wanted of [2, 3]) {
    await page.locator(CONFIRM).evaluate((b: HTMLElement) => b.click());
    await until(async () => (await stepNumber(page)) === wanted, `question ${wanted}`);
  }
  for (const wanted of [2, 1]) {
    await page.locator("[data-act=back]").click();
    await until(async () => (await stepNumber(page)) === wanted, `question ${wanted}`);
  }
}

interface Outcome {
  sends: number;
  card: string | null;
  pending: string;
  step: string;
  viewer: boolean;
}
async function outcome(rig: Rig): Promise<Outcome> {
  await sleep(1200);
  return {
    sends: rig.sends.length,
    card: await cardId(rig.page),
    pending: await pendingText(rig.page),
    step: await step(rig.page),
    viewer: await rig.page.evaluate(() => !document.getElementById("fs")?.hidden && document.body.classList.contains("fs-open")),
  };
}

interface RuleCase {
  selector: string;
  input: Input;
  /** How long the bar's button is held down. */
  hold?: number;
  /** Wait before each press after the one on the bar: the first from the moment the button worked, the
   *  others from the press before (down to down). */
  waits: number[];
  /** Another key for the press after the bar's. */
  second?: Input;
  /** The next press lands on the confirm button's far end instead of the same spot. */
  elsewhere?: boolean;
  /** Something else is pressed half-way: the owner moved on. */
  between?: "press" | "key";
  slow?: boolean;
}

/** After the press on the bar: the bar is closed and the card that stays in view is there. */
async function settledCard(rig: Rig, selector: string): Promise<string | null> {
  await rig.page.locator("#undoToast").waitFor({ state: "hidden" });
  if (selector === "#undoBtn") await until(async () => (await cardId(rig.page))?.endsWith("51") ?? false, "the card to come back");
  return cardId(rig.page);
}

/** Which presses the rule ignores: `at` is when the button worked, then when each press went down. */
function ignoredBy(at: number[], duration: number): boolean[] {
  let last = -Infinity;
  return at.slice(1).map((t) => {
    if (t - at[0]! > duration && t - last > SERIES_MS) return false;
    last = t;
    return true;
  });
}

/**
 * Presses a button of the bar, then again as told. A busy computer stretches the waits, so the verdict
 * comes from the `event.timeStamp` of the presses that arrived; a run whose waits came out on the other
 * side of the rule is taken again, so every case is really seen.
 */
async function runRule(rig: Rig, c: RuleCase): Promise<string | null> {
  const { page, cdp } = rig;
  const key = c.input === "Enter" || c.input === "Space";
  await decideFirst(rig);
  const at = await centerOf(page, c.selector);
  await forgetPresses(page);
  if (key) await page.locator(c.selector).focus();
  if (c.slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  let down = await press(rig, c.input, at, c.hold);
  // The keyboard's owner is taken to be on the next card's button already: the worst case.
  if (key) await page.locator(CONFIRM).focus();
  if (c.between) {
    await sleep(Math.max(0, c.waits[0]! / 2 - (performance.now() - down)));
    if (c.between === "key") await page.keyboard.press("F8");
    else await press(rig, c.input, { x: 206, y: 1 });
  }
  for (const wait of c.waits) {
    // The button moves down when the bar closes: its far end is taken from where it is now.
    const box = c.elsewhere ? await page.locator(CONFIRM).boundingBox() : null;
    await sleep(Math.max(0, wait - (performance.now() - down)));
    down = performance.now();
    await press(rig, c.second ?? c.input, box ? { x: box.x + 14, y: box.y + box.height / 2 } : at);
  }
  if (c.slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await sleep(700);
  const seen = await seenBy(page);
  const later = seen.presses.slice(1).map((p) => p.at);
  const times = [seen.clicks[0]!, ...(c.between ? later.slice(-1) : later)];
  expect(times.length === c.waits.length + 1, `every press arrived (${times.length} of ${c.waits.length + 1})`);
  const free = !!(c.second || c.elsewhere || c.between);
  const touchUndo = c.input === "touch" && c.selector === "#undoBtn";
  const judge = (t: number[]) => ignoredBy(t, touchUndo ? 280 : DOUBLE_PRESS_MS).map((ignored) => ignored && !free);
  const planned = judge(c.waits.reduce((all, w) => [...all, all.at(-1)! + w], [0]));
  const real = judge(times);
  const shown = times.slice(1).map((t, i) => `${Math.round(t - times[i]!)}ms`).join(", ");
  if (JSON.stringify(planned) !== JSON.stringify(real)) return null;
  let works = real.filter((ignored) => !ignored).length;
  if (touchUndo && c.waits.length > 1) {
    // A 300 ms down-to-down series can alternate between Confirm and Undo. Subtract the
    // actual hold on each successful press before applying the next control's interval.
    let pending = false, release = seen.ups[0]!, ignored = -Infinity;
    works = 0;
    for (const [i, down] of later.entries()) {
      const accepts = down - ignored > SERIES_MS && (pending ? down - release >= 350 : down - release > 280);
      if (!accepts) { ignored = down; continue; }
      pending = !pending;
      if (pending) works++;
      release = seen.ups[i + 1]!;
      ignored = -Infinity;
    }
    expect(!!(await pendingText(page)) === pending && await cardNumber(page) === (pending ? 52 : 51),
      `${shown}: expected pending=${pending}, releases=${seen.ups.join(", ")}`);
  }
  expect(seen.decided.length === works, `${shown}: ${works} press(es) should decide, ${seen.decided.length} did`);
  expect(rig.sends.length === (c.selector === "#sendNowBtn" ? 1 : 0), `${shown}: ${rig.sends.length} sent`);
  return `${shown} → ${works ? "効く" : "無視"}`;
}

interface AnswerCase {
  /** The button pressed twice at the same spot (or with the same key). */
  selector: string;
  input: Input;
  gap: number;
  /** Brings that button on screen. */
  prepare: (rig: Rig) => Promise<void>;
  /** What comes up in its place: the undo bar, or a button like itself (the next card's, the next question's). */
  next: "bar" | "itself";
  slow?: boolean;
}

const cardNumber = async (page: Page) => Number((await cardId(page))?.split(":").at(-1));
const stepNumber = async (page: Page) => Number(/\d+/.exec(await step(page))?.[0] ?? 0);

/**
 * Presses a button that answers a card or puts it off, then the same spot (or key) again. As in `runRule`,
 * the verdict comes from the times that arrived, and a run that came out on the other side is taken again.
 */
async function runAnswer(rig: Rig, c: AnswerCase): Promise<string | null> {
  const { page, cdp } = rig;
  const key = c.input === "Enter" || c.input === "Space";
  await c.prepare(rig);
  const at = await centerOf(page, c.selector);
  const card = await cardNumber(page);
  const question = await stepNumber(page);
  await forgetPresses(page);
  if (key) await page.locator(c.selector).focus();
  if (c.slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  const pressed = performance.now();
  const released = await press(rig, c.input, at);
  // Enter works a button on the way down.
  await sleep(Math.max(0, c.gap - 10 - (performance.now() - (c.input === "Enter" ? pressed : released))));
  // The keyboard's owner is taken to be on the button that matters already: the worst case.
  if (key) await page.locator(c.next === "bar" ? "#undoBtn" : c.selector).first().focus();
  await press(rig, c.input, at);
  if (c.slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await sleep(1000);
  const seen = await seenBy(page);
  expect(seen.presses.length === 2, `both presses arrived (${seen.presses.length})`);
  const { at: second, on } = seen.presses[1]!;
  const wait = second - (key ? seen.clicks : seen.ups)[0]!;
  const action = c.input === "touch" && (on === "undoBtn" || on === "sendNowBtn");
  const ignored = action ? wait < 350 || second < seen.decided[0]! :
    wait <= DOUBLE_PRESS_MS || (on !== "" && second - seen.barReady <= DOUBLE_PRESS_MS);
  const planned = action ? c.gap < 350 : c.gap <= DOUBLE_PRESS_MS || (c.next === "bar" && on !== "" && c.gap < 900);
  if (ignored !== planned) return null;
  const now = { card: await cardNumber(page), question: await stepNumber(page), sent: rig.sends.length, waiting: (await pendingText(page)) !== "" };
  const steps = question ? now.question - question : now.card - card;
  const shown = `${Math.round(wait)}ms${on && ` #${on}`}: ${JSON.stringify(now)}`;
  // An ignored press opens nothing either: under the sheet's and the drawer's buttons lies the dock.
  if (ignored) {
    const open = await overlays(page);
    expect(open.length === 0, `${shown}: ${open.join()} opened`);
  }
  if (c.next === "itself") {
    expect(steps === (ignored ? 1 : 2) && now.sent === 0, shown);
  } else if (!ignored && on === "undoBtn") {
    expect(steps === 0 && now.sent === 0 && !now.waiting, shown);
  } else if (!ignored && on === "sendNowBtn") {
    expect(steps === 1 && now.sent === 1 && !now.waiting, shown);
  } else {
    // Ignored, or nothing to press came up at that spot.
    expect(steps === 1 && now.sent === 0 && now.waiting, shown);
  }
  return `${Math.round(wait)}ms${on && ` #${on}`} → ${ignored ? "無視" : on || c.next === "itself" ? "効く" : "下に何も無い"}`;
}

/** Runs the jobs a few at a time: each one has its own server and its own browser context. */
async function inParallel(jobs: Array<() => Promise<void>>, width = 5): Promise<void> {
  const queue = [...jobs];
  await Promise.all(Array.from({ length: width }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await job();
  }));
}

async function probe(browser: Browser, tmp: string): Promise<void> {
  const rows: string[] = [];
  const jobs: Array<() => Promise<void>> = [];
  const cases: Array<[string, string, boolean, (rig: Rig) => Promise<void>]> = [
    ["今すぐ送る", "#sendNowBtn", false, decideFirst],
    ["取り消す", "#undoBtn", false, decideFirst],
    ["決定（帯なし）", CONFIRM, false, async () => {}],
    ["決定（帯あり）", CONFIRM, false, decideFirst],
    ["連続質問の次へ", CONFIRM, true, async () => {}],
    ["後で", SNOOZE, false, async () => {}],
    ...CLARIFY_WAYS.flatMap((way): Array<[string, string, boolean, (rig: Rig) => Promise<void>]> => [
      [`${way.name}（帯なし）`, "#clarifySend", false, openClarifyReady(way)],
      [`${way.name}（帯あり）`, "#clarifySend", false, async (rig) => { await decideFirst(rig); await openClarifyReady(way)(rig); }],
    ]),
    ["コメント送信", "#commentSend", false, openCommentReady],
  ];
  for (const [name, selector, sequence, prepare] of cases)
    for (const input of INPUTS)
      for (const gap of GAPS)
        jobs.push(async () => {
          try {
            await withRig(browser, tmp, input === "touch", sequence, async (rig) => {
              await prepare(rig);
              await twice(rig, input, selector, gap);
              const o = await outcome(rig);
              rows.push([name, input, gap, `送信${o.sends}`, `表示${o.card?.split(":").at(-1)}`, o.step || "-", `帯:${o.pending || "なし"}`].join(" | "));
            });
          } catch (e) {
            rows.push([name, input, gap, `測れず: ${String(e).split("\n")[0]}`].join(" | "));
          }
        });
  await inParallel(jobs);
  console.log(rows.sort().join("\n"));
}

async function verify(browser: Browser, tmp: string): Promise<void> {
  const failed: string[] = [];
  const jobs: Array<() => Promise<void>> = [];
  const add = (name: string, input: Input, sequence: boolean, run: (rig: Rig) => Promise<void>) =>
    ONLY.test(name) && jobs.push(async () => {
      try {
        await withRig(browser, tmp, input === "touch", sequence, async (rig) => {
          await run(rig);
          expect(rig.errors.length === 0, `page errors: ${rig.errors.join("; ")}`);
        });
        console.log(`  ✓ ${name}`);
      } catch (e) {
        failed.push(name);
        console.log(`  ✗ ${name}: ${String((e as Error).message).split("\n")[0]}`);
      }
    });

  const timed = (name: string, input: Input, sequence: boolean, run: (rig: Rig) => Promise<string | null>, viewport = PHONE) =>
    ONLY.test(name) && jobs.push(async () => {
      try {
        let result: string | null = null;
        for (let attempt = 0; result === null && attempt < 8; attempt++)
          result = await withRig(browser, tmp, input === "touch", sequence, run, viewport);
        expect(result !== null, "the computer was too busy to press at this pace");
        console.log(`  ✓ ${name}: ${result}`);
      } catch (e) {
        failed.push(name);
        console.log(`  ✗ ${name}: ${String((e as Error).message).split("\n")[0]}`);
      }
    });

  const rule = (name: string, c: RuleCase) => timed(name, c.input, false, (rig) => runRule(rig, c));
  const answer = (name: string, c: AnswerCase, sequence = false, viewport = PHONE) =>
    timed(`${name} ${c.input} ${c.gap}ms`, c.input, sequence, (rig) => runAnswer(rig, c), viewport);

  // ── The rule, judged by the times that really arrived ──────────────────────────────────────────
  for (const [button, selector] of [["今すぐ送る", "#sendNowBtn"], ["取り消す", "#undoBtn"]] as const) {
    for (const input of INPUTS) {
      const key = input === "Enter" || input === "Space";
      const same = key ? "同じキー" : "同じ場所";
      for (const gap of [100, 300, 500, 600, 720, 1000]) rule(`P1 ${button} ${input} ${same} ${gap}ms`, { selector, input, waits: [gap] });
      for (const taps of [3, 5])
        rule(`P1 ${button} ${input} 0.3秒間隔の${taps}連打 → 0.45秒あけて`, { selector, input, waits: [...Array.from({ length: taps - 1 }, () => 300), 450] });
      if (key) {
        rule(`P2 ${button} ${input} → 別のキー 150ms`, { selector, input, waits: [150], second: input === "Enter" ? "Space" : "Enter" });
        rule(`P2 ${button} ${input} → 別のキーをはさんで 300ms`, { selector, input, waits: [300], between: "key" });
      } else {
        rule(`P2 ${button} ${input} 別の場所 160ms`, { selector, input, waits: [160], elsewhere: true });
        rule(`P2 ${button} ${input} 別の場所をはさんで 300ms`, { selector, input, waits: [300], between: "press" });
        for (const gap of [200, 700]) rule(`P1 ${button} ${input} 0.8秒押して離す → ${gap}ms`, { selector, input, waits: [gap], hold: 800 });
        for (const gap of [300, 500, 600, 1000]) rule(`P3 CPU 1/6 ${button} ${input} ${gap}ms`, { selector, input, waits: [gap], slow: true });
      }
    }
    // A key held down repeats for as long as it is down: nothing after the first is a press.
    add(`P1 ${button} Enter 押しっぱなし 1.5秒`, "Enter", false, async (rig) => {
      await decideFirst(rig);
      await rig.page.locator(selector).focus();
      await rig.page.keyboard.down("Enter");
      const back = await settledCard(rig, selector);
      await rig.page.locator(CONFIRM).focus();
      for (let i = 0; i < 40; i++) {
        await rig.page.keyboard.down("Enter");
        await sleep(30);
      }
      await rig.page.keyboard.up("Enter");
      const o = await outcome(rig);
      expect(o.card === back && o.pending === "", JSON.stringify(o));
    });
  }
  // Pressed again on purpose, 取り消す takes back the answer before it; nothing is ever sent.
  add("P4 取り消す×2 は2件とも戻す", "mouse", false, async (rig) => {
    const first = await cardId(rig.page);
    await decideFirst(rig);
    await decideFirst(rig);
    await twice(rig, "mouse", "#undoBtn", 300);
    const o = await outcome(rig);
    expect(o.sends === 0 && o.card === first && o.pending === "", JSON.stringify(o));
  });
  // With an older answer still waiting, the second press must not send that one as well.
  add("P4 今すぐ送る×2 は1件だけ", "mouse", false, async (rig) => {
    await decideFirst(rig);
    await decideFirst(rig);
    await twice(rig, "mouse", "#sendNowBtn", 300);
    await sleep(300);
    expect(rig.sends.length === 1, `one message, got ${rig.sends.length}`);
    expect((await pendingText(rig.page)) !== "", "the older answer still waits");
  });
  // A new answer in between makes the next press on the bar a press of its own.
  add("P4 今すぐ送る → すぐ次を決めて → 今すぐ送る", "mouse", false, async (rig) => {
    await decideFirst(rig);
    const at = await centerOf(rig.page, "#sendNowBtn");
    await press(rig, "mouse", at);
    await rig.page.locator(CONFIRM).evaluate((b: HTMLElement) => b.click());
    // The bar itself ignores the first 350 ms of a new answer.
    await rig.page.locator("#undoToast:not([hidden]):not([data-guard])").waitFor();
    await press(rig, "mouse", at);
    await until(() => rig.sends.length === 2, "both answers to leave", 2000);
  });
  // Only the repeated tap is dropped: what the owner clearly means right after the press still works.
  for (const input of ["mouse", "touch"] as const) {
    add(`P4 取り消す → すぐ右へスワイプ ${input}`, input, false, async (rig) => {
      const first = await cardId(rig.page);
      await decideFirst(rig);
      const at = await centerOf(rig.page, "#undoBtn");
      await press(rig, input, at);
      await until(async () => (await cardId(rig.page)) === first, "the card is back");
      const from = { x: 120, y: 420 };
      const to = (i: number) => ({ x: from.x + i * 30, y: from.y });
      if (input === "mouse") {
        await rig.page.mouse.move(from.x, from.y);
        await rig.page.mouse.down();
        for (let i = 1; i <= 7; i++) await rig.page.mouse.move(to(i).x, to(i).y);
        await rig.page.mouse.up();
      } else {
        await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
        for (let i = 1; i <= 7; i++) await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to(i)] });
        await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      await until(async () => (await cardId(rig.page)) !== first, "the swipe decides", 2000);
    });
    add(`P4 取り消す → すぐコメント ${input}`, input, false, async (rig) => {
      await decideFirst(rig);
      await press(rig, input, await centerOf(rig.page, "#undoBtn"));
      await sleep(60);
      await press(rig, input, await centerOf(rig.page, "#openNoteDock"));
      await rig.page.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 2000 });
    });
    add(`P4 今すぐ送る → 端の外側に少しずれた2回目 ${input}`, input, false, async (rig) => {
      await decideFirst(rig);
      const next = await cardId(rig.page);
      const box = (await rig.page.locator("#sendNowBtn").boundingBox())!;
      await press(rig, input, { x: box.x + 4, y: box.y + 4 });
      await sleep(150);
      await press(rig, input, { x: box.x - 6, y: box.y - 6 });
      const o = await outcome(rig);
      expect(o.sends === 1 && o.card === next && o.pending === "", JSON.stringify(o));
    });
  }
  // ── Every button that answers a card or puts it off ────────────────────────────────────────────
  const ready = async () => {};
  for (const input of INPUTS) {
    for (const gap of [100, 300, 500, 700, 840, 1200]) answer("P5 決定 → 現れた帯", { selector: CONFIRM, input, gap, prepare: ready, next: "bar" });
    for (const gap of [300, 700, 1200])
      answer("P5 コメント → 現れた帯", { selector: "#commentSend", input, gap, prepare: openCommentReady, next: "bar" });
    for (const way of CLARIFY_WAYS)
      for (const gap of [100, 300, 700, 1200])
        answer(`P5 ${way.name} → 現れた帯`, { selector: "#clarifySend", input, gap, prepare: openClarifyReady(way), next: "bar" });
    for (const gap of [100, 300, 500, 700, 1000]) {
      answer("P5 決定 → 次のカードの決定", { selector: CONFIRM, input, gap, prepare: decideFirst, next: "itself" });
      answer("P5 後で → 次のカードの後で", { selector: SNOOZE, input, gap, prepare: snoozeFirst, next: "itself" });
    }
    for (const gap of [100, 300, 500, 700]) answer("P5 次へ → 次の問いの次へ", { selector: CONFIRM, input, gap, prepare: ready, next: "itself" }, true);
    // Two quick presses go two questions on; the third would send every answer, so it is ignored again.
    for (const gap of [100, 300, 500])
      add(`P6 次へ → 答えた問いの次へ ${input} ${gap}ms`, input, true, async (rig) => {
        await backToAnswered(rig);
        const at = await centerOf(rig.page, CONFIRM);
        for (const wanted of gap < 500 ? [2, 3, 3] : [2, 3]) {
          if (input === "Enter" || input === "Space") await rig.page.locator(CONFIRM).focus();
          const released = await press(rig, input, at);
          await sleep(Math.max(0, gap - (performance.now() - released)));
          expect((await stepNumber(rig.page)) === wanted, `question ${wanted}, got ${await step(rig.page)}`);
        }
        const o = await outcome(rig);
        expect(o.pending === "" && o.sends === 0, JSON.stringify(o));
      });
  }
  for (const gap of [300, 500, 700, 1200]) {
    answer("P5 決定 → 現れた帯 360幅", { selector: CONFIRM, input: "touch", gap, prepare: ready, next: "bar" }, false, { width: 360, height: 800 });
    answer("P5 決定 → 現れた帯 1440幅", { selector: CONFIRM, input: "mouse", gap, prepare: ready, next: "bar" }, false, { width: 1440, height: 900 });
    answer("P5 CPU 1/6 決定 → 現れた帯", { selector: CONFIRM, input: "touch", gap, prepare: ready, next: "bar", slow: true });
  }
  // The focus is left where the first press puts it, so a second key press lands where it really would.
  const once = (name: string, input: Input, selector: string, prepare: (rig: Rig) => Promise<void>, says = "") =>
    add(`P5 ${name} 2回押し → ふつうの時間に1通 ${input}`, input, false, async (rig) => {
      await prepare(rig);
      // At 450 ms a touch on the newly exposed Undo button is an intentional cancellation.
      await twice(rig, input, selector, input === "touch" && selector === CONFIRM ? 250 : 450);
      const start = performance.now();
      await until(async () => (await pendingText(rig.page)) !== "", "the undo bar", 2000);
      const open = await overlays(rig.page);
      expect(open.length === 0, `${open.join()} opened`);
      await until(() => rig.sends.length > 0, "the answer to leave", 12_000);
      const took = performance.now() - start;
      expect(took > 6500 && took < 9000, `left after ${Math.round(took)}ms`);
      await sleep(600);
      expect(rig.sends.length === 1, `one message, got ${rig.sends.length}`);
      expect(rig.sends[0]!.join("\n").includes(says), `the message says ${says}`);
      expect((await cardNumber(rig.page)) === 52, "the next card is untouched");
    });
  once("決定", "touch", CONFIRM, ready);
  answer("P5 決定 → 現れた帯", { selector: CONFIRM, input: "touch", gap: 450, prepare: ready, next: "bar" });
  once("コメント", "touch", "#commentSend", openCommentReady);
  for (const input of INPUTS)
    for (const way of CLARIFY_WAYS) once(way.name, input, "#clarifySend", openClarifyReady(way), way.says);
  // What the owner clearly means right after an answer still works.
  for (const input of ["mouse", "touch"] as const) {
    add(`P6 決定 → すぐコメント ${input}`, input, false, async (rig) => {
      await decideFirst(rig);
      await press(rig, input, await centerOf(rig.page, CONFIRM));
      await until(async () => (await cardNumber(rig.page)) === 53, "the next card");
      await press(rig, input, await centerOf(rig.page, "#openNoteDock"));
      await rig.page.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 2000 });
    });
    // 決定 is as wide as the screen: the far button of the bar is not the same spot.
    add(`P6 決定 → 離れた「今すぐ送る」を押せるようになってすぐ ${input}`, input, false, async (rig) => {
      await press(rig, input, await centerOf(rig.page, CONFIRM));
      await rig.page.locator("#undoToast:not([hidden]):not([data-guard])").waitFor();
      await press(rig, input, await centerOf(rig.page, "#sendNowBtn"));
      await until(() => rig.sends.length === 1, "the answer to leave", 1500);
    });
    add(`P6 選んですぐ決定 ${input}`, input, false, async (rig) => {
      await press(rig, input, await centerOf(rig.page, "[data-testid=layer2] .opt >> nth=1"));
      await sleep(80);
      await press(rig, input, await centerOf(rig.page, CONFIRM));
      await until(async () => /B 固定/.test(await pendingText(rig.page)), "the chosen answer", 2000);
    });
    add(`P6 次のカードへ4連打、前へ4連打 ${input}`, input, false, async (rig) => {
      for (const [side, end] of [["next", 55], ["prev", 51]] as const) {
        const at = await centerOf(rig.page, `[data-testid=card-in-${side}-btn]`);
        for (let i = 0; i < 4; i++) {
          await press(rig, input, at);
          await sleep(90);
        }
        await until(async () => (await cardNumber(rig.page)) === end, `card ${end}`, 1500);
      }
    });
    add(`P6 次へ → すぐ戻る2連打 ${input}`, input, true, async (rig) => {
      const at = await centerOf(rig.page, CONFIRM);
      await press(rig, input, at);
      await sleep(700);
      await press(rig, input, at);
      await until(async () => (await stepNumber(rig.page)) === 3, "question 3");
      for (const wanted of [2, 1]) {
        await press(rig, input, await centerOf(rig.page, "[data-act=back]"));
        await until(async () => (await stepNumber(rig.page)) === wanted, `question ${wanted}`, 1000);
      }
    });
  }
  await inParallel(jobs);
  console.log(`double-press: ${jobs.length - failed.length} / ${jobs.length} passed`);
  expect(failed.length === 0 || REPORT, `failed: ${failed.join(", ")}`);
}

if (import.meta.main) {
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-double-press-"));
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    await (PROBE ? probe : verify)(browser, tmp);
  } finally {
    await browser?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(0);
}
