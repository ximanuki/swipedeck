// One press, one action (#542): the undo bar's buttons vanish when pressed and the next card slides in
// under the finger, so the second half of a double press must never decide a card nobody has read.
//   P1  「今すぐ送る」 / 「取り消す」 pressed twice 0.1 / 0.3 / 0.5 s apart by mouse, touch, Enter, Space:
//       at most one message leaves, the next card stays undecided
//   P2  one second later the very same spot decides normally
//   P4  a swipe or the button next to it right after the press still works
//   P3  the other places where a pressed control gives way to another one (listed in the report)
// Real Chrome + real server + fake Orca CLI. Synthetic fixtures only.
// SWIPEDECK_REPORT=1 lists every case without failing; SWIPEDECK_PROBE=1 prints what each double press does.

import "../isolate-data-dir";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const PROBE = process.env.SWIPEDECK_PROBE === "1";
const REPORT = process.env.SWIPEDECK_REPORT === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const GAPS = [100, 300, 500] as const;
type Input = "mouse" | "touch" | "Enter" | "Space";
const INPUTS: Input[] = ["mouse", "touch", "Enter", "Space"];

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
      sends.push(args);
      return ok({});
    }
    if (args[2] === "list") return ok(args.includes("in-progress") ? { items: [], counts: {} } : { items, counts: { needs_you: items.length } });
    if (args[2] === "show") return ok({ item: items.find((i) => i.number === Number(args[3])), events: [] });
    return ok({});
  };
  return { sends, runner };
}

interface Rig {
  page: Page;
  cdp: CDPSession;
  sends: string[][];
  errors: string[];
}

async function withRig<T>(browser: Browser, tmp: string, touch: boolean, sequence: boolean, run: (rig: Rig) => Promise<T>): Promise<T> {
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
    viewport: { width: 412, height: 915 },
    ...(touch ? { isMobile: true, hasTouch: true } : {}),
    locale: "ja-JP",
    serviceWorkers: "block",
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.port}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForSelector("[data-testid=card-confirm-btn]");
    return await run({ page, cdp: await context.newCDPSession(page), sends: orca.sends, errors });
  } finally {
    await context.close();
    void server.stop(true);
  }
}

const CONFIRM = "[data-testid=card-confirm-btn]";
type Spot = { x: number; y: number };
async function centerOf(page: Page, selector: string): Promise<Spot> {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${selector} is on screen`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** One real press at `at` (pointer) or on whatever holds the focus (keys). */
async function press(rig: Rig, input: Input, at: Spot): Promise<void> {
  if (input === "mouse") {
    await rig.page.mouse.move(at.x, at.y);
    await rig.page.mouse.down();
    await sleep(30);
    await rig.page.mouse.up();
  } else if (input === "touch") {
    await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await sleep(30);
    await rig.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await rig.page.keyboard.down(input);
    await sleep(30);
    await rig.page.keyboard.up(input);
  }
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
    ["コメント送信", "#commentSend", false, async (rig) => {
      await rig.page.locator("#openNoteDock").click();
      await rig.page.locator("#drawerBackdrop:not([hidden])").waitFor();
      await rig.page.locator("#commentInput").fill("試しのコメント");
      await sleep(500);
    }],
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
    jobs.push(async () => {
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

  for (const input of INPUTS) {
    for (const gap of GAPS) {
      add(`P1 今すぐ送る ${input} ${gap}ms`, input, false, async (rig) => {
        await decideFirst(rig);
        const next = await cardId(rig.page);
        await twice(rig, input, "#sendNowBtn", gap);
        const o = await outcome(rig);
        expect(o.sends === 1, `exactly one message left, got ${o.sends}`);
        expect(o.card === next, `the next card stays (${o.card})`);
        expect(o.pending === "", `nothing else was decided (${o.pending})`);
      });
      add(`P1 取り消す ${input} ${gap}ms`, input, false, async (rig) => {
        const first = await cardId(rig.page);
        await decideFirst(rig);
        await twice(rig, input, "#undoBtn", gap);
        const o = await outcome(rig);
        expect(o.sends === 0, `nothing left, got ${o.sends}`);
        expect(o.card === first, `the card is back and undecided (${o.card})`);
        expect(o.pending === "", `nothing was decided again (${o.pending})`);
      });
    }
    add(`P2 今すぐ送る → 1秒後の決定 ${input}`, input, false, async (rig) => {
      await decideFirst(rig);
      const next = await cardId(rig.page);
      const key = input === "Enter" || input === "Space";
      if (key) await rig.page.locator("#sendNowBtn").focus();
      await press(rig, input, await centerOf(rig.page, "#sendNowBtn"));
      const pressed = performance.now();
      if (key) await rig.page.locator(CONFIRM).focus();
      const at = await centerOf(rig.page, CONFIRM);
      await sleep(Math.max(0, 1000 - (performance.now() - pressed)));
      await press(rig, input, at);
      await until(async () => (await cardId(rig.page)) !== next, "the second decision one second later", 2000);
      expect((await pendingText(rig.page)) !== "", "it waits in the undo bar as usual");
    });
  }
  // Pressed again on purpose, 取り消す takes back the answer before it; nothing is ever sent.
  add("P3 取り消す×2 は2件とも戻す", "mouse", false, async (rig) => {
    const first = await cardId(rig.page);
    await decideFirst(rig);
    await decideFirst(rig);
    await twice(rig, "mouse", "#undoBtn", 300);
    const o = await outcome(rig);
    expect(o.sends === 0 && o.card === first && o.pending === "", JSON.stringify(o));
  });
  // With an older answer still waiting, the second press must not send that one as well.
  add("P3 今すぐ送る×2 は1件だけ", "mouse", false, async (rig) => {
    await decideFirst(rig);
    await decideFirst(rig);
    await twice(rig, "mouse", "#sendNowBtn", 500);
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
