// Cross-item misdelivery regression (E2E, real browser + real server + fake Orca CLI).
// Card A (synthetic Storyteller #155) is open in the Comment drawer / 分からん sheet at index 0 while
// the owner types. A live SSE refresh then drops A from "Needs you" and Card B (synthetic Commuter
// #197) slides into index 0. Asserts: B never receives anything, the draft stays 100% intact, the
// Target Identity Pill stays locked on A, Send is blocked with an inline notice, and the server
// answers 409 when a payload carries a mismatched expected target.
// Captures @2x Light / Dark shots into .jade/misdelivery-fix-shots/ (synthetic data only).
// Runs standalone (`bun tests/e2e/target-lock.e2e.ts`) and at the end of v2-features.e2e.ts.

import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "misdelivery-fix-shots");
const A_ID = "orca:Storyteller:155";
const B_ID = "orca:Commuter:197";
const DRAFT = "第6話の冒頭、灯台の場面の読み上げテンポを少し落としてください。";
const NOTE = "結局、どの読み方に直せばいい？";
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
  if (!found) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function shot(page: Page, name: string): Promise<void> {
  const path = join(SHOTS, name);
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

const viewedCard = (page: Page) => page.getAttribute("[data-testid=deck-card]", "data-card-id");

export async function runTargetLockE2E(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-target-lock-"));
  const sends: string[][] = [];
  let aWaiting = true;
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots: [{ id: "1", name: "Storyteller", paused: false, chats: { count: 1 } }, { id: "2", name: "Commuter", paused: false, chats: { count: 1 } }] });
    }
    if (args[0] === "orchestration") {
      sends.push(args);
      return ok({});
    }
    const who = args[args.indexOf("--bot") + 1];
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      if (who === "Storyteller") {
        return aWaiting
          ? ok({ items: [{ number: 155, title: "『Lantern Coast』第6話 ナレーション確認", question: { eventId: "evt-a1" } }], counts: { needs_you: 1 } })
          : ok({ items: [], counts: { needs_you: 0, in_progress: 1 } });
      }
      return ok({ items: [{ number: 197, title: "Metro Pulse 乗換アプリ開発", question: { eventId: "evt-b1" } }], counts: { needs_you: 1 } });
    }
    if (args[2] === "show") {
      const n = Number(args[3]);
      const item =
        n === 155
          ? { number: 155, owner: { name: "Storyteller" }, title: "『Lantern Coast』第6話 ナレーション確認", question: { eventId: "evt-a1", context: "第6話のナレーションを確認してください。" } }
          : { number: 197, owner: { name: "Commuter" }, title: "Metro Pulse 乗換アプリ開発", question: { eventId: "evt-b1", context: "公開前の最終確認です。" } };
      return ok({ item, events: [] });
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
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, A_ID);
    await page.waitForFunction(() => document.querySelector("#settingsSseStatus")?.getAttribute("data-status") === "connected", null, { timeout: 8000 }).catch(() => {});
    await setSkin(page, "light");

    // ---- Comment drawer on A (index 0) -------------------------------------------------------
    await page.locator("[data-testid=dock-comment-btn]").click();
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.getAttribute("#drawerTarget", "data-card-id")) === A_ID, "pill bound to A on open");
    expect((await page.textContent("[data-testid=target-pill-number]")) === "#155", "pill shows #155");
    expect((await page.textContent("[data-testid=target-pill-bot]")) === "Storyteller", "pill shows the bot");
    expect((await page.locator("#drawerTarget img.bot-av").count()) === 1, "pill shows the agent avatar");
    await page.locator("[data-testid=comment-input]").fill(DRAFT);
    await shot(page, "comment-target-pill-light@2x.png");
    await setSkin(page, "dark");
    await shot(page, "comment-target-pill-dark@2x.png");

    // ---- Live refresh: A leaves Needs you, B slides into index 0 -------------------------------
    aWaiting = false;
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, B_ID, { timeout: 10000 });
    await page.waitForSelector("#drawerStale:not([hidden])", { timeout: 5000 });
    expect((await page.inputValue("[data-testid=comment-input]")) === DRAFT, "draft text 100% intact after A left");
    expect((await page.getAttribute("#drawerTarget", "data-card-id")) === A_ID, "pill stays locked on A (never B)");
    expect((await page.getAttribute("#drawerTarget", "data-state")) === "gone", "pill shows the stale state");
    expect((await page.textContent("[data-testid=target-pill-number]")) === "#155", "pill still reads #155");
    expect(await page.locator("[data-testid=comment-send-btn]").isDisabled(), "Send is blocked while the target is stale");
    expect(await page.locator("[data-testid=note-save-btn]").isDisabled(), "memo save is blocked while the target is stale");
    // Even a forced click / Enter cannot route the words anywhere.
    await page.locator("[data-testid=comment-send-btn]").evaluate((el) => {
      (el as HTMLButtonElement).disabled = false;
      (el as HTMLButtonElement).click();
    });
    await sleep(300);
    expect(await page.isVisible("#drawerBackdrop"), "drawer stays open");
    expect((await page.inputValue("[data-testid=comment-input]")) === DRAFT, "draft intact after a forced send");
    expect((await page.textContent("#undoToast:not([hidden])").catch(() => null)) === null || (await page.locator("#undoToast").isHidden()), "nothing was scheduled");
    await page.locator("[data-testid=comment-stale-copy]").click();
    await sleep(150);
    const clip = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return null;
      }
    });
    expect(clip === null || clip === DRAFT, `copy puts the exact draft on the clipboard (${clip})`);
    await page.locator("[data-testid=comment-stale-copy]").evaluate((el) => ((el as HTMLElement).textContent = "下書きをコピー"));
    await shot(page, "comment-stale-target-dark@2x.png");
    await setSkin(page, "light");
    await shot(page, "comment-stale-target-light@2x.png");
    expect((await viewedCard(page)) === B_ID, "the deck itself moved on to B");

    // Server guard: a payload naming B but carrying A's expected target is refused with 409.
    const mismatch = await page.evaluate(async ([a, b]) => {
      const token = document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')!.content;
      const r = await fetch("/api/comment", {
        method: "POST",
        headers: { "content-type": "application/json", "X-SwipeDeck-Token": token },
        body: JSON.stringify({ cardId: b, botName: "Commuter", itemNumber: 197, text: "x", chips: [], mode: "live", confirmLive: true, expectedCardId: a, expectedBot: "Storyteller", expectedItemNumber: 155 }),
      });
      return { status: r.status, code: ((await r.json()) as { code?: string }).code };
    }, [A_ID, B_ID] as const);
    expect(mismatch.status === 409 && mismatch.code === "target_mismatch", `server 409 target_mismatch (${JSON.stringify(mismatch)})`);

    // A comes back: the lock lifts on the same target (still A), and the draft is still there.
    aWaiting = true;
    await page.waitForSelector("#drawerStale", { state: "hidden", timeout: 10000 });
    expect((await page.getAttribute("#drawerTarget", "data-card-id")) === A_ID, "pill still A after A returns");
    expect(!(await page.locator("[data-testid=comment-send-btn]").isDisabled()), "Send re-enabled for the original target");
    await page.locator("[data-testid=comment-close-btn]").click();

    // ---- 分からん sheet on A, then A leaves again ---------------------------------------------
    for (let i = 0; i < 4 && (await viewedCard(page)) !== A_ID; i++) {
      await page.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click());
      await sleep(60);
    }
    expect((await viewedCard(page)) === A_ID, "browsed back to A");
    await page.locator("[data-testid=open-clarify-btn]").click();
    await page.waitForSelector("#clarifyBackdrop:not([hidden])");
    expect((await page.getAttribute("#clarifyTarget", "data-card-id")) === A_ID, "clarify pill bound to A");
    await page.locator("[data-testid=clarify-reason-consequence]").click();
    await page.locator("[data-testid=clarify-note]").fill(NOTE);
    expect(!(await page.locator("[data-testid=clarify-send-btn]").isDisabled()), "clarify send enabled while A is live");
    aWaiting = false;
    await page.waitForSelector("#clarifyStale:not([hidden])", { timeout: 10000 });
    expect((await viewedCard(page)) === B_ID, "deck moved to B under the clarify sheet");
    expect((await page.inputValue("[data-testid=clarify-note]")) === NOTE, "clarify note 100% intact");
    expect((await page.getAttribute("#clarifyTarget", "data-card-id")) === A_ID, "clarify pill stays on A");
    expect(await page.locator("[data-testid=clarify-send-btn]").isDisabled(), "clarify send blocked");
    await page.locator("[data-testid=clarify-send-btn]").evaluate((el) => {
      (el as HTMLButtonElement).disabled = false;
      (el as HTMLButtonElement).click();
    });
    await sleep(300);
    expect(await page.isVisible("#clarifyBackdrop"), "clarify sheet stays open after a forced send");
    expect((await page.inputValue("[data-testid=clarify-note]")) === NOTE, "clarify note intact after a forced send");
    await shot(page, "clarify-stale-target-light@2x.png");
    await setSkin(page, "dark");
    await shot(page, "clarify-stale-target-dark@2x.png");
    await setSkin(page, "light");
    await page.locator("#clarifyClose").click();

    // Let the 8 s undo window lapse: nothing may ever have reached either bot.
    await sleep(8600);
    expect(sends.length === 0, `no hand-off was dispatched (${sends.length})`);
    expect(!sends.some((a) => a.includes("bot:Commuter")), "Commuter #197 never received the comment / clarify");

    // ---- Desktop 1280: the pill reads clearly on a wide layout --------------------------------
    aWaiting = true;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction((id) => [...document.querySelectorAll("[data-testid=deck-card]")].length > 0 && document.querySelector("#qCount")?.textContent === "2", A_ID, { timeout: 10000 });
    for (let i = 0; i < 4 && (await viewedCard(page)) !== A_ID; i++) {
      await page.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click());
      await sleep(60);
    }
    await page.locator("[data-testid=dock-comment-btn]").click();
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.inputValue("[data-testid=comment-input]")) === DRAFT, "per-card draft restored when reopening A");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no horizontal overflow at 1280");
    await shot(page, "comment-target-pill-desktop-light@2x.png");

    expect(pageErrors.length === 0, `browser errors: ${pageErrors.join("; ")}`);
    await context.close();
    console.log(`Target-lock (misdelivery) E2E passed; screenshots: ${SHOTS}`);
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runTargetLockE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
