// Per-question 「コメントで答える」 + immediate-comment question context (E2E, real browser + real server
// + fake Orca CLI). Synthetic data only: Planner #10x (3 questions) and Storyteller #155 (1 question).
//   1. Q1 answered by comment -> Q2 / Q3 options -> ONE combined Orca message with Q1's words + choices.
//   2. Back to Q1: edit the saved comment; then replace it with a regular option (a swipe that starts
//      on the comment row picks the option and never opens the drawer).
//   3. Dock 「コメント」 on Q2/3 carries `対象: 2/3 問目「…」` (server-resolved prompt) + questionContext.
//   4. Stale-target guard while typing a per-question comment: Send blocked, words intact, Copy works,
//      picks / step reset on the new ask. A 409-refused combined answer hands the words back.
// Captures 7 @2x shots into .jade/seq-comment-shots/ (untracked).
// Runs standalone (`bun tests/e2e/sequence-comment.e2e.ts`) and inside `bun run test:e2e`.

import "../isolate-data-dir";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "seq-comment-shots");
const TITLE = "Harbor Notes v2 リリース計画";
const Q = [
  { prompt: "公開日はいつにしますか？", options: [{ label: "12月20日に公開" }, { label: "1月10日に延期" }], recommended: 0 },
  { prompt: "告知はどこで出しますか？", options: [{ label: "ブログとニュースレター" }, { label: "ブログのみ" }, { label: "告知しない" }], recommended: 0 },
  { prompt: "旧バージョンの配布はどうしますか？", options: [{ label: "3か月残す" }, { label: "すぐ止める" }], recommended: 0 },
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function shot(page: Page, name: string): Promise<void> {
  const path = join(SHOTS, name);
  await sleep(120);
  await page.screenshot({ path, animations: "disabled" });
  const view = new DataView(await Bun.file(path).arrayBuffer());
  expect(view.getUint32(16, false) === (await page.evaluate(() => innerWidth)) * 2, `${name} is captured at @2x width`);
}

async function setSkin(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => {
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "smoke", mode: m });
  }, mode);
  await sleep(150);
}

async function touch(cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Array<{ x: number; y: number }>): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
}

async function swipeFrom(cdp: CDPSession, x: number, y: number, dx: number): Promise<void> {
  await touch(cdp, "touchStart", [{ x, y }]);
  for (let i = 1; i <= 14; i++) {
    await sleep(22);
    await touch(cdp, "touchMove", [{ x: x + (dx * i) / 14, y }]);
  }
  await sleep(22);
  await touch(cdp, "touchEnd", []);
}

/** One `orca orchestration send` as the bot receives it (the body file is read before the adapter deletes it). */
interface Sent {
  bot: string;
  item: number;
  subject: string;
  body: string;
}

const seqStep = (page: Page) => page.textContent("[data-testid=seq-step]");
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
const click = (page: Page, sel: string) => page.locator(sel).evaluate((el) => (el as HTMLElement).click());

export async function runSequenceCommentE2E(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-seq-comment-"));
  const sent: Sent[] = [];
  /** Planner items waiting in Needs you, with their current ask event id. */
  const planner = new Map<number, string>([[102, "evt-p102"]]);
  let storytellerWaiting = true;
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const askEvent = (eventId: string) => ({
    id: eventId,
    kind: "comment",
    actor: { kind: "bot" },
    data: { text: "v2 の公開段取りを 3 つ決めてください。", ask: { context: "決めること: Harbor Notes v2 の公開段取り\n止まっているもの: リリースノートの確定", questions: Q } },
  });
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots: [{ id: "1", name: "Planner", paused: false, chats: { count: 1 } }, { id: "2", name: "Storyteller", paused: false, chats: { count: 1 } }] });
    }
    if (args[0] === "orchestration") {
      const file = args[args.indexOf("--body-file") + 1]!;
      sent.push({
        bot: String(args[args.indexOf("--to") + 1]).replace(/^bot:/, ""),
        item: Number(args[args.indexOf("--item") + 1]),
        subject: String(args[args.indexOf("--subject") + 1]),
        body: readFileSync(file, "utf8"),
      });
      return ok({});
    }
    const who = args[args.indexOf("--bot") + 1];
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      if (who === "Planner") {
        const items = [...planner].map(([number, eventId]) => ({ number, title: TITLE, question: { eventId } }));
        return ok({ items, counts: { needs_you: items.length } });
      }
      return storytellerWaiting
        ? ok({ items: [{ number: 155, title: "『Lantern Coast』第6話 ナレーション確認", question: { eventId: "evt-s155" } }], counts: { needs_you: 1 } })
        : ok({ items: [], counts: { needs_you: 0 } });
    }
    if (args[2] === "show") {
      const n = Number(args[3]);
      if (n === 155) {
        return ok({
          item: { number: 155, owner: { name: "Storyteller" }, title: "『Lantern Coast』第6話 ナレーション確認", status: "needs_you" },
          events: [{ id: "evt-s155", kind: "comment", actor: { kind: "bot" }, data: { text: "読み上げテンポを確認してください。", ask: { questions: [{ prompt: "このテンポで確定しますか？", options: [{ label: "確定" }, { label: "もう少し遅く" }] }] } } }],
        });
      }
      const eventId = planner.get(n) ?? `evt-p${n}`;
      return ok({ item: { number: n, owner: { name: "Planner" }, title: TITLE, status: "needs_you" }, events: [askEvent(eventId)] });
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
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const base = `http://127.0.0.1:${server.port}`;
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      screen: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const refreshServer = () => page.evaluate(async () => void (await fetch("/api/queue?mode=live", { cache: "no-store" })).json());
    const viewPlanner = async (n: number) => {
      await refreshServer();
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      for (let k = 0; k < 40; k++) {
        if ((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === `orca:Planner:${n}`) return;
        await click(page, "#refreshQueue").catch(() => {});
        await sleep(250);
        if ((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === `orca:Planner:${n}`) return;
        await page.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click()).catch(() => {});
        await sleep(150);
      }
      throw new Error(`Planner #${n} never came into view`);
    };
    const sendNowAndWait = async (count: number) => {
      await page.waitForSelector("#undoToast:not([hidden])");
      await click(page, "#sendNowBtn");
      for (let k = 0; k < 60 && sent.length < count; k++) await sleep(100);
      expect(sent.length === count, `expected ${count} Orca sends, got ${sent.length}`);
    };

    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await viewPlanner(102);
    await setSkin(page, "light");

    // ---- Option list: the comment row on a multi-question card only ---------------------------
    expect((await seqStep(page))?.includes("1 / 3"), "Planner #102 starts on question 1/3");
    expect((await page.locator("[data-testid=opt-comment]").count()) === 1, "multi-question card shows one 「コメントで答える」 row");
    expect((await page.textContent("[data-testid=opt-comment]"))?.includes("コメントで答える"), "row label");
    expect((await page.getAttribute("[data-testid=opt-comment]", "data-answered")) === "false", "row starts unanswered");
    const rowIsLast = await page.evaluate(() => {
      const items = [...document.querySelectorAll("[data-testid=layer2] > li")];
      return items[items.length - 1]?.querySelector("[data-testid=opt-comment]") !== null;
    });
    expect(rowIsLast, "comment row is the last row of the option list");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal overflow at 390");
    await shot(page, "seq-comment-option-light@2x.png");
    await setSkin(page, "dark");
    await shot(page, "seq-comment-option-dark@2x.png");
    await setSkin(page, "light");

    // Single-question card (Storyteller #155): no extra row, dock 「コメント」 unchanged (no step badge).
    await page.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click());
    await page.waitForFunction(() => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === "orca:Storyteller:155");
    expect((await page.locator("[data-testid=opt-comment]").count()) === 0, "single-question card has no comment row");
    await click(page, "[data-testid=dock-comment-btn]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.locator("[data-testid=target-pill-step]").count()) === 0, "single-question pill has no step badge");
    expect((await page.textContent("[data-testid=comment-send-btn]")) === "コメントで返信して次へ", "single-question drawer keeps the comment CTA");
    await click(page, "[data-testid=comment-close-btn]");
    await page.locator("[data-testid=deck-card] [data-act=prev-card]").evaluate((el) => (el as HTMLButtonElement).click());
    await page.waitForFunction(() => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === "orca:Planner:102");

    // ---- 1. Q1 by comment -> Q2 / Q3 options -> one combined delivery ---------------------------
    const C1 = "12月の第3週なら大丈夫。ただし年末の問い合わせ対応を先に決めてから公開したい。";
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.getAttribute("#drawer", "data-mode")) === "answer", "drawer opens in per-question answer mode");
    expect((await page.textContent("[data-testid=target-pill-step]")) === "1/3 問目", "pill shows 1/3 問目");
    expect((await page.textContent("[data-testid=target-pill-prompt]")) === Q[0]!.prompt, "pill shows the Q1 prompt");
    expect((await page.textContent("[data-testid=target-pill-number]")) === "#102", "pill shows #102");
    expect((await page.textContent("[data-testid=comment-send-btn]")) === "この問いに確定して次へ", "CTA: この問いに確定して次へ");
    expect(await page.locator("[data-testid=note-save-btn]").isHidden(), "memo save is hidden in answer mode");
    expect(await page.locator("[data-testid=comment-send-btn]").isDisabled(), "empty answer cannot be saved");
    await page.fill("[data-testid=comment-input]", "   \n  ");
    expect(await page.locator("[data-testid=comment-send-btn]").isDisabled(), "whitespace-only answer cannot be saved");
    expect((await page.locator("[data-testid=quick-chip-0]").count()) === 1, "quick chips stay available");
    await page.fill("[data-testid=comment-input]", C1);
    await shot(page, "seq-comment-drawer-light@2x.png");
    await setSkin(page, "dark");
    await shot(page, "seq-comment-drawer-dark@2x.png");
    await setSkin(page, "light");
    await click(page, "[data-testid=comment-send-btn]");
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    expect((await seqStep(page))?.includes("2 / 3"), "advanced to question 2/3");
    expect((await page.getAttribute("[data-testid=seq-done-0]", "data-via")) === "comment", "Q1 marked as answered by comment");
    expect((await page.textContent("[data-testid=seq-done-0]"))?.includes("コメント入力済み"), "Q1 status reads コメント入力済み");
    expect(sent.length === 0, "nothing is sent before the last question");
    await shot(page, "seq-comment-step2-light@2x.png");
    await setSkin(page, "dark");
    await shot(page, "seq-comment-step2-dark@2x.png");
    await setSkin(page, "light");
    await blur(page);
    await page.keyboard.press("ArrowLeft"); // Q2 -> ブログのみ
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    expect((await page.locator("[data-testid=opt-comment]").count()) === 1, "Q3 offers the comment row too");
    await blur(page);
    await page.keyboard.press("ArrowRight"); // Q3 -> 3か月残す
    await sendNowAndWait(1);
    const m1 = sent[0]!;
    expect(m1.bot === "Planner" && m1.item === 102, "delivered to Planner #102 only");
    expect(m1.body.includes(`1. ${Q[0]!.prompt} → [コメント] ${C1}`), `Q1 line carries the comment:\n${m1.body}`);
    expect(m1.body.includes(`2. ${Q[1]!.prompt} → ブログのみ`), "Q2 line carries the option");
    expect(m1.body.includes(`3. ${Q[2]!.prompt} → 3か月残す`), "Q3 line carries the option");
    const trailer1 = JSON.parse(m1.body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));
    expect(trailer1.ask === "evt-p102" && trailer1.via === "sequence", "trailer: ask + via");
    expect(JSON.stringify(trailer1.answers[0]) === JSON.stringify({ q: 0, option: null, label: C1, via: "comment" }), `trailer Q1 is a comment: ${JSON.stringify(trailer1.answers[0])}`);
    expect(trailer1.answers[1].option === 1 && trailer1.answers[1].via === undefined, "trailer Q2 is option 1");

    // ---- 2. Edit the saved comment, then replace it with a regular option ----------------------
    planner.set(103, "evt-p103");
    await viewPlanner(103);
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await page.fill("[data-testid=comment-input]", "下書きの答え");
    await click(page, "[data-testid=comment-send-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    await click(page, "[data-testid=card-back-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("1 / 3"));
    expect((await page.getAttribute("[data-testid=opt-comment]", "data-answered")) === "true", "back on Q1: row shows answered");
    expect((await page.getAttribute("[data-testid=opt-comment]", "aria-selected")) === "true", "back on Q1: comment row is the selection");
    expect((await page.textContent("[data-testid=opt-comment-preview]")) === "下書きの答え", "row previews the saved comment");
    expect((await page.textContent("[data-testid=opt-comment]"))?.includes("編集"), "row shows the edit cue");
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.inputValue("[data-testid=comment-input]")) === "下書きの答え", "drawer pre-fills the saved comment");
    expect((await page.textContent("[data-testid=comment-send-btn]")) === "この問いに確定して次へ", "editing Q1 with Q2/Q3 open keeps Save & Next");
    await page.fill("[data-testid=comment-input]", "編集後の答え：12月27日にずらしたい");
    await click(page, "[data-testid=comment-send-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    expect((await page.textContent("[data-testid=seq-done-0]"))?.includes("編集後の答え"), "Q1 status shows the edited comment");
    // Replace: back to Q1 and swipe right starting ON the comment row -> option 1, no drawer.
    await click(page, "[data-testid=card-back-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("1 / 3"));
    const row = await page.locator("[data-testid=opt-comment]").boundingBox();
    expect(row, "comment row has a box");
    await swipeFrom(cdp, row.x + row.width / 3, row.y + row.height / 2, 260);
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"), null, { timeout: 4000 });
    expect(await page.locator("#drawerBackdrop").isHidden(), "a swipe on the comment row never opens the drawer");
    expect((await page.getAttribute("[data-testid=seq-done-0]", "data-via")) === null, "Q1 is now an option answer");
    expect((await page.textContent("[data-testid=seq-done-0]")) === "1. 12月20日に公開", "Q1 replaced by the right-edge option");
    await blur(page);
    await page.keyboard.press("ArrowRight"); // Q2 -> ブログとニュースレター
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.textContent("[data-testid=comment-send-btn]")) === "全問まとめて送信", "final open question: 全問まとめて送信");
    expect((await page.textContent("[data-testid=target-pill-step]")) === "3/3 問目", "pill shows 3/3 問目");
    await page.fill("[data-testid=comment-input]", "旧版は半年残したい");
    await click(page, "[data-testid=comment-send-btn]");
    await sendNowAndWait(2);
    const m2 = sent[1]!;
    expect(m2.item === 103, "second delivery to #103");
    expect(m2.body.includes(`1. ${Q[0]!.prompt} → 12月20日に公開`) && !m2.body.includes("下書きの答え") && !m2.body.includes("編集後の答え"), `Q1 comment fully replaced:\n${m2.body}`);
    expect(m2.body.includes(`3. ${Q[2]!.prompt} → [コメント] 旧版は半年残したい`), "Q3 answered by comment");

    // ---- 4a. Stale guard while typing a per-question comment -----------------------------------
    planner.set(105, "evt-p105");
    await viewPlanner(105);
    const DRAFT = "告知はまだ出さないで。年明けにまとめて出したい。";
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await page.fill("[data-testid=comment-input]", DRAFT);
    planner.set(105, "evt-p105-new"); // the bot replaced the ask on the same item
    await refreshServer();
    await page.waitForSelector("[data-testid=comment-stale]:not([hidden])", { timeout: 8000 });
    expect(await page.locator("[data-testid=comment-send-btn]").isDisabled(), "Send is blocked on a stale target");
    expect((await page.inputValue("[data-testid=comment-input]")) === DRAFT, "typed words stay intact");
    expect((await page.textContent("[data-testid=target-pill-step]")) === "1/3 問目", "pill stays locked on the question");
    await click(page, "[data-testid=comment-stale-copy]");
    await sleep(150);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip === DRAFT, `Copy puts the draft on the clipboard (${clip})`);
    const before = sent.length;
    await page.locator("[data-testid=comment-send-btn]").evaluate((el) => {
      (el as HTMLButtonElement).disabled = false;
      (el as HTMLButtonElement).click();
    });
    await sleep(300);
    expect(!(await page.locator("#drawerBackdrop").isHidden()), "forced Send keeps the drawer open");
    expect((await page.inputValue("[data-testid=comment-input]")) === DRAFT, "forced Send keeps the words");
    await click(page, "[data-testid=comment-close-btn]");
    await sleep(200);
    expect((await seqStep(page))?.includes("1 / 3"), "new ask on the same card starts at question 1");
    expect((await page.getAttribute("[data-testid=opt-comment]", "data-answered")) === "false", "picks were reset for the new ask");
    expect(sent.length === before, "nothing was sent for the stale ask");

    // ---- 4b. A 409-refused combined answer hands the comment back ------------------------------
    planner.set(106, "evt-p106");
    await viewPlanner(106);
    const LOST = "この言葉は 409 でも失われない";
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await page.fill("[data-testid=comment-input]", LOST);
    await click(page, "[data-testid=comment-send-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    await blur(page);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    await blur(page);
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])");
    planner.delete(106); // #106 leaves Needs you inside the undo window
    await refreshServer();
    const sentBefore409 = sent.length;
    await click(page, "#sendNowBtn");
    await page.waitForSelector("#drawerBackdrop:not([hidden])", { timeout: 6000 });
    expect((await page.getAttribute("#drawerTarget", "data-card-id")) === "orca:Planner:106", "refused words surface on #106");
    expect((await page.inputValue("[data-testid=comment-input]")).includes(LOST), "the comment answer is restored after 409");
    expect(!(await page.locator("[data-testid=comment-stale]").isHidden()), "stale notice + Copy shown");
    expect(await page.locator("[data-testid=comment-send-btn]").isDisabled(), "Send stays blocked");
    expect(sent.length === sentBefore409, "the refused answer reached no bot");
    await click(page, "[data-testid=comment-close-btn]");
    expect(pageErrors.length === 0, `browser errors: ${pageErrors.join("; ")}`);
    await context.close();

    // ---- 3. Desktop: immediate dock 「コメント」 on Q2/3 carries the question context -------------
    planner.set(104, "evt-p104");
    const desk = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: "ja-JP", serviceWorkers: "block" });
    const dp = await desk.newPage();
    const deskErrors: string[] = [];
    dp.on("pageerror", (e) => deskErrors.push(e.message));
    await dp.goto(base, { waitUntil: "load" });
    await dp.waitForFunction(() => document.body.dataset.ready === "1");
    for (let k = 0; k < 20 && (await dp.getAttribute("[data-testid=deck-card]", "data-card-id")) !== "orca:Planner:104"; k++) {
      await dp.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click());
      await sleep(150);
    }
    expect((await dp.getAttribute("[data-testid=deck-card]", "data-card-id")) === "orca:Planner:104", "desktop shows #104");
    await setSkin(dp, "light");
    await blur(dp);
    await dp.keyboard.press("ArrowRight"); // Q1 -> 12月20日に公開
    await dp.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    await click(dp, "[data-testid=dock-comment-btn]");
    await dp.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await dp.getAttribute("#drawer", "data-mode")) === "comment", "dock opens the regular comment drawer");
    expect((await dp.textContent("[data-testid=target-pill-step]")) === "2/3 問目", "pill shows 2/3 問目");
    expect((await dp.textContent("[data-testid=target-pill-prompt]")) === Q[1]!.prompt, "pill shows the Q2 prompt");
    const IMM = "告知文の下書きを先に見せてください。";
    await dp.fill("[data-testid=comment-input]", IMM);
    expect(await dp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal overflow at 1280");
    await shot(dp, "seq-immediate-comment-desktop-light@2x.png");
    await click(dp, "[data-testid=comment-send-btn]");
    await dp.waitForSelector("#undoToast:not([hidden])");
    await click(dp, "#sendNowBtn");
    for (let k = 0; k < 60 && sent.length < 3; k++) await sleep(100);
    const m3 = sent[2];
    expect(m3 && m3.item === 104, "immediate comment delivered to #104");
    expect(m3.body.includes(`対象: 2/3 問目「${Q[1]!.prompt}」`), `comment carries the question header:\n${m3.body}`);
    expect(m3.body.indexOf("対象: 2/3 問目") < m3.body.indexOf(IMM), "header comes before the comment text");
    const trailer3 = JSON.parse(m3.body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));
    expect(trailer3.kind === "comment" && trailer3.questionContext.index === 1 && trailer3.questionContext.total === 3 && trailer3.questionContext.prompt === Q[1]!.prompt, "trailer carries questionContext");
    expect(deskErrors.length === 0, `browser errors (desktop): ${deskErrors.join("; ")}`);
    await desk.close();
    console.log(`Sequence comment E2E passed (${sent.length} Orca sends); screenshots: ${SHOTS}`);
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runSequenceCommentE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
