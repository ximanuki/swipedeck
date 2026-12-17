// #442 — an answered card must never flash back into the deck (E2E, real browser + real server + fake Orca CLI).
// The race the owner saw on the phone: a queue refresh (SSE / focus / pull) starts while an answer is still
// on its way. The server builds that list before the answer is recorded, so it still lists the card, and the
// slow network hands it to the page AFTER the answer's own response. The page used to apply it as-is: the
// answered card came back for a moment, until the next refresh removed it again.
// Here Playwright holds that queue response and releases it only after POST /api/decide has answered.
// Also checked: a list read that started after the send was confirmed is trusted again (a new ask on the
// same item comes back), and a definitive send failure still puts the card back.
// Synthetic data only (bot "Tidewell", items 71-73). Runs standalone (`bun tests/e2e/answered-card-resurface.e2e.ts`)
// and from `bun run test:e2e`. SWIPEDECK_CAPTURE_DIR=<dir> also saves a video and a frame sequence there.

import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner, RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const card = (n: number) => `orca:Tidewell:${n}`;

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

/** Every card id the deck painted, frame by frame (null = no card on screen), with its time. */
const shownLog = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shown: Array<{ id: string | null; t: number }> }).__shown.slice());
const clearShown = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __shown: Array<{ id: string | null; t: number }> };
    w.__shown.length = 0;
  });

async function waitViewed(page: Page, id: string | null, timeout = 10_000): Promise<void> {
  await page.waitForFunction(
    (cid) => {
      const el = document.querySelector("[data-testid=deck-card]") as HTMLElement | null;
      const shown = el && !el.hidden && el.offsetParent !== null ? el.getAttribute("data-card-id") : null;
      return shown === cid;
    },
    id,
    { timeout },
  );
}

export async function runAnsweredCardResurfaceE2E(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-resurface-"));
  const captureDir = process.env.SWIPEDECK_CAPTURE_DIR?.trim() || "";
  const sends: number[] = [];
  const waiting = new Set([71]);
  const asks = new Map<number, string>([[71, "evt-71-a"], [72, "evt-72-a"], [73, "evt-73-a"]]);
  const failSend = new Set<number>();
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = (n: number) => ({
    number: n,
    owner: { name: "Tidewell" },
    title: `潮見表の更新 ${n}`,
    status: waiting.has(n) ? "needs_you" : "in_progress",
    question: { eventId: asks.get(n), text: `潮見表を今週の版に差し替えますか？（${n}）`, decisions: [] },
  });
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Tidewell", paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      const n = Number(args[args.indexOf("--item") + 1]);
      sends.push(n);
      if (failSend.has(n)) return { code: 1, stdout: "", stderr: "orca: refused" };
      waiting.delete(n); // the bot picks the answer up and moves the item out of needs-you
      return ok({});
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      const items = [...waiting].sort((a, b) => a - b).map(item);
      return ok({ items, counts: { needs_you: items.length } });
    }
    if (args[2] === "show") return ok({ item: item(Number(args[3])), events: [] });
    return ok({});
  };
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner,
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 60_000, // no background SSE refresh: this test decides exactly which queue reads happen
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
  let context: BrowserContext | null = null;
  let recorded: Page | null = null;
  const videoTmp = captureDir ? join(tmp, "video") : "";
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      ...(captureDir ? { recordVideo: { dir: videoTmp, size: { width: 390, height: 844 } } } : {}),
    });
    await context.addInitScript(() => {
      // Frame-accurate record of which card is painted (a one-frame flash is what the owner saw).
      const w = window as unknown as { __shown: Array<{ id: string | null; t: number }> };
      w.__shown = [];
      let last: string | null | undefined;
      const tick = () => {
        const el = document.querySelector("[data-testid=deck-card]") as HTMLElement | null;
        const id = el && !el.hidden && el.offsetParent !== null ? el.getAttribute("data-card-id") : null;
        if (id !== last) {
          last = id;
          w.__shown.push({ id, t: Math.round(performance.now()) });
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const page = await context.newPage();
    recorded = page;
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await waitViewed(page, card(71));
    await sleep(700); // ask settle window after a card change

    let frame = 0;
    const shot = async (label: string) => {
      if (!captureDir) return;
      frame++;
      await page.screenshot({ path: join(captureDir, `${String(frame).padStart(2, "0")}-${label}.png`) });
    };
    await shot("before-answer");

    // ---- 1. The race: a stale list (built before the answer was recorded) lands after the answer ----------
    let staleBody: string | null = null;
    let staleStatus = 200;
    let staleHeaders: Record<string, string> = {};
    let releaseStale: (() => void) | null = null;
    let holdNextQueue = false;
    let staleReadsHeld = 0;
    await page.route("**/api/queue*", async (route: Route) => {
      if (!holdNextQueue) {
        await route.continue();
        return;
      }
      holdNextQueue = false;
      staleReadsHeld++;
      // The server answers right away (the answer is not recorded yet, so #71 is still listed)...
      const res = await route.fetch();
      staleBody = await res.text();
      staleStatus = res.status();
      staleHeaders = res.headers();
      // ...but the phone's slow link hands it to the page only after the answer's own response.
      await new Promise<void>((resolve) => (releaseStale = resolve));
      await route.fulfill({ status: staleStatus, headers: staleHeaders, body: staleBody });
    });
    await page.route("**/api/decide", async (route: Route) => {
      // A refresh starts while the answer is on its way (SSE nudge, focus return, pull-to-refresh).
      holdNextQueue = true;
      await page.evaluate(() => (document.getElementById("refreshQueue") as HTMLButtonElement).click());
      const t0 = Date.now();
      while (staleBody === null && Date.now() - t0 < 10_000) await sleep(10);
      const res = await route.fetch(); // now the server records the answer (sent=true)
      await route.fulfill({ response: res });
      await sleep(150);
      releaseStale?.();
    });

    await clearShown(page);
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await shot("answered-undo-window");
    await sleep(420); // toast touch guard
    await page.locator("[data-testid=send-now-btn]").click();
    const until = Date.now() + 2500;
    while (Date.now() < until) {
      await shot("after-send");
      await sleep(120);
    }
    expect(staleReadsHeld === 1, `race: exactly one queue read was held back (${staleReadsHeld})`);
    expect(staleBody !== null && (staleBody as string).includes(card(71)), "race: the held list really still carried #71");
    expect(sends.filter((n) => n === 71).length === 1, `race: exactly 1 Orca send for #71 (${sends})`);
    const log = await shownLog(page);
    const leftAt = log.findIndex((e) => e.id !== card(71));
    expect(leftAt >= 0, `race: #71 left the deck (${JSON.stringify(log)})`);
    const back = log.slice(leftAt).filter((e) => e.id === card(71));
    expect(back.length === 0, `race: answered #71 never comes back on screen (painted again at ${JSON.stringify(back)}; log ${JSON.stringify(log)})`);
    console.log("  ✓ race: a list built before the answer and delivered after it never brings #71 back");

    // ---- 2. A read that starts after the send was confirmed is trusted again -----------------------
    await page.unroute("**/api/decide");
    await page.unroute("**/api/queue*");
    asks.set(71, "evt-71-b"); // the bot asks a follow-up on the same item
    waiting.add(71);
    await clearShown(page);
    await page.evaluate(() => (document.getElementById("refreshQueue") as HTMLButtonElement).click());
    await waitViewed(page, card(71));
    await shot("follow-up-ask-returns");
    console.log("  ✓ follow-up: a fresh read after the send shows #71's new ask again");

    // ---- 3. A definitive failure still puts the card back (no over-hiding) -----------------------
    await sleep(700);
    failSend.add(71);
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(420);
    await page.locator("[data-testid=send-now-btn]").click();
    await waitViewed(page, card(71));
    console.log("  ✓ failure: a definitive send failure restores #71 as before");

    expect(pageErrors.length === 0, `no page errors (${pageErrors.join(" / ")})`);
  } finally {
    if (captureDir && context) {
      // Saved even when an assertion failed: the recording of the bug is the point.
      const video = recorded?.video();
      await context.close();
      const src = video ? await video.path() : "";
      if (src && existsSync(src)) renameSync(src, join(captureDir, "answered-card-resurface.webm"));
    }
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log("Answered card resurface E2E passed");
}

if (import.meta.main) {
  const dir = process.env.SWIPEDECK_CAPTURE_DIR?.trim();
  if (dir) {
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(dir)) if (/\.(png|webm)$/.test(f)) rmSync(join(dir, f));
  }
  runAnsweredCardResurfaceE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
