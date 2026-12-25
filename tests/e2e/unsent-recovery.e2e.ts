// Unsent crash recovery E2E (real Chromium + real SwipeDeck server + CDP Page.crash).
// Verifies ungraceful tab kills (pagehide NEVER fires) across:
//   1. Crash inside 8 s undo window (with free-text note) -> 0 auto-resends, header pill + banner +
//      dialog ("typed text not saved"), open card -> manual re-answer sends once & clears pill.
//   2. Crash mid-sending when server already delivered -> /api/outcome=sent confirms & auto-removes,
//      0 duplicate sends, "already sent" ok banner.
//   3. Crash after Undo -> 0 auto-resends, no pill/dialog.
//   4. Crash then deadline passes (absent from queue without expired_* rejection) & resolved
//      elsewhere -> 0 auto-resends, non-assertive expired copy ("deadline passed; could not confirm").
//   5. /api/outcome 502 -> non-assertive unreachable copy + "Try again" re-check succeeds.
//   6. 412x915 mobile header single-row fit & swipe non-interference, prefers-reduced-motion: reduce
//      (opacity === 1), and localStorage exception resilience.
// Synthetic data only (bot "Harborlight", items 81-87).

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright-core";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner, RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cardId = (n: number) => `orca:Harborlight:${n}`;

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

async function waitReady(page: Page): Promise<void> {
  await page.waitForFunction(() => document.body.dataset.ready === "1", undefined, { timeout: 15_000 });
}

async function waitCard(page: Page, id: string): Promise<void> {
  await page.waitForFunction(
    (cid) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === cid,
    id,
    { timeout: 10_000 },
  );
  await sleep(650); // ask settle window
}

const OVERALL_TIMEOUT_MS = 120_000;

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function crashTab(context: BrowserContext, page: Page): Promise<void> {
  const cdp = await context.newCDPSession(page);
  let didCrash = false;
  const crashed = new Promise<void>((resolve) => {
    page.once("crash", () => {
      didCrash = true;
      resolve();
    });
  });
  // Page.crash terminates the renderer before it can send a CDP reply; never await cdp.send alone.
  void cdp.send("Page.crash").catch(() => {});
  await withTimeout(crashed, 5_000, "Page.crash event");
  expect(didCrash, "renderer crash event fired");
  await Promise.race([cdp.detach().catch(() => {}), sleep(500)]);
  await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  await Promise.race([page.close({ runBeforeUnload: false }).catch(() => {}), sleep(2_000)]);
}

async function attachBannerRecorder(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as { __msgs: string[]; __pagehideFired: boolean };
    w.__msgs = [];
    w.__pagehideFired = false;
    window.addEventListener("pagehide", () => {
      w.__pagehideFired = true;
    });
    document.addEventListener("DOMContentLoaded", () => {
      const el = document.getElementById("arenaMsg");
      if (!el) return;
      new MutationObserver(() => {
        const text = el.textContent?.trim() ?? "";
        if (text) w.__msgs.push(`${el.dataset.tone ?? ""}|${text}`);
      }).observe(el, { childList: true, characterData: true, subtree: true });
    });
  });
}

async function readBanners(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __msgs: string[] }).__msgs.slice());
}

export async function runUnsentRecoveryE2E(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-unsent-e2e-"));
  const sends: number[] = [];
  const waiting = new Set([81, 82, 83, 84, 85, 86, 87]);
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = (n: number) => ({
    number: n,
    owner: { name: "Harborlight" },
    title: `Release check ${n}`,
    status: waiting.has(n) ? "needs_you" : "in_progress",
    question: {
      eventId: `evt-${n}`,
      text: `Confirm deployment step ${n}?`,
      decisions: [
        {
          question: `Choose option for step ${n}`,
          replies: [
            { label: "Proceed", recommended: true },
            { label: "Hold" },
            { label: "Review" },
            { label: "Defer" },
          ],
        },
      ],
    },
  });

  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots: [{ id: "1", name: "Harborlight", paused: false, chats: { count: 1 } }] });
    }
    if (args[0] === "orchestration") {
      const n = Number(args[args.indexOf("--item") + 1]);
      sends.push(n);
      waiting.delete(n);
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
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    await attachBannerRecorder(context);

    // =========================================================================
    // 1. Crash during 8 s undo window (with free-text note) -> 0 auto-resends,
    //    header pill + dialog + free-text notice -> Open card -> manual send 1x
    // =========================================================================
    const page1 = await context.newPage();
    const errors1: string[] = [];
    page1.on("pageerror", (e) => errors1.push(e.message));
    await page1.goto(base, { waitUntil: "load" });
    await waitReady(page1);
    await waitCard(page1, cardId(81));

    // Attach a free-text note before deciding
    await page1.locator("[data-testid=dock-comment-btn]").click();
    await page1.waitForSelector("#drawerBackdrop:not([hidden])", { timeout: 5000 });
    await page1.locator("#commentInput").fill("Private note that must not persist");
    await page1.locator("#noteSave").click();
    await page1.waitForSelector("#drawerBackdrop[hidden]", { state: "attached", timeout: 5000 });
    await sleep(300);

    // Decide card 81 (enters 8 s undo window; do NOT click send now)
    await page1.keyboard.press("ArrowRight");
    await page1.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });

    // Verify localStorage saved metadata only (NO free text!)
    const stored1 = await page1.evaluate(() => localStorage.getItem("swipedeck.unsent.v1") ?? "");
    expect(stored1.includes("orca:Harborlight:81"), "journal saved card 81 in localStorage");
    expect(!stored1.includes("Private note"), "journal NEVER saves free text");
    expect(JSON.parse(stored1)[0].hadFreeText === true, "journal flags hadFreeText=true");

    // Kill the renderer process via CDP Page.crash (pagehide does NOT fire)
    await crashTab(context, page1);
    await sleep(300);
    expect(sends.length === 0, `crash during undo sent 0 times (got ${sends.length})`);

    // Revisit in a fresh tab
    const page2 = await context.newPage();
    const errors2: string[] = [];
    page2.on("pageerror", (e) => errors2.push(e.message));
    await page2.goto(base, { waitUntil: "load" });
    await waitReady(page2);

    // Header pill appears & fits cleanly on 1 row at 412x915
    await page2.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await sleep(300);
    expect(sends.length === 0, `revisit triggered 0 automatic resends (got ${sends.length})`);

    const headerGeom = await page2.evaluate(() => {
      const hdr = document.querySelector("header.top")!.getBoundingClientRect();
      const pill = document.querySelector("[data-testid=header-recovery-pill]")!.getBoundingClientRect();
      const right = document.querySelector(".top-right")!.getBoundingClientRect();
      const wordmark = document.getElementById("headerWordmark")!;
      return {
        hdrHeight: hdr.height,
        pillTop: pill.top,
        pillBottom: pill.bottom,
        pillRight: pill.right,
        rightLeft: right.left,
        wordmarkDisplay: getComputedStyle(wordmark).display,
      };
    });
    expect(headerGeom.wordmarkDisplay === "none", `412px hides wordmark when recovery pill is shown (${headerGeom.wordmarkDisplay})`);
    expect(headerGeom.pillRight <= headerGeom.rightLeft + 2, `pill does not collide with top-right (${headerGeom.pillRight} <= ${headerGeom.rightLeft})`);
    expect(headerGeom.hdrHeight <= 52, `header stays single row (${headerGeom.hdrHeight}px)`);

    // First-visit banner appeared with [確認する]
    const b2 = await readBanners(page2);
    expect(b2.some((m) => m.includes("確認できなかった回答")), `recovery banner shown (${b2.join(" / ")})`);

    // Open recovery dialog via pill
    await page2.locator("[data-testid=header-recovery-pill]").click();
    await page2.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const row1Status = await page2.locator("[data-testid=recovery-row-status]").first().textContent();
    expect(row1Status?.includes("未送信の可能性があります"), `pending row says likely unsent (${row1Status})`);
    const freeTextNote = await page2.locator("[data-testid=recovery-free-text-note]").first().textContent();
    expect(freeTextNote?.includes("戻せません"), `free-text notice shown (${freeTextNote})`);

    // Verify action button meets >= 44px touch height
    const openBtnHeight = await page2.locator("[data-testid=recovery-open-card]").first().evaluate((el) => el.getBoundingClientRect().height);
    expect(openBtnHeight >= 44, `recovery action button >= 44px (${openBtnHeight}px)`);

    // Click "カードを開く" -> focuses card 81 -> manually re-answer & send now
    await page2.locator("[data-testid=recovery-open-card]").first().click();
    await page2.waitForFunction(() => !(document.getElementById("recoveryDialog") as HTMLDialogElement).open, undefined, { timeout: 5000 });
    await waitCard(page2, cardId(81));
    await page2.keyboard.press("ArrowRight");
    await page2.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(420);
    await page2.locator("[data-testid=send-now-btn]").click();

    await page2.waitForFunction(
      () => document.querySelector("[data-testid=header-recovery-pill]")?.hasAttribute("hidden") === true,
      undefined,
      { timeout: 10_000 },
    );
    expect(sends.filter((n) => n === 81).length === 1, `card 81 sent exactly once (${sends.join(",")})`);
    expect(errors1.length === 0 && errors2.length === 0, `no pageerrors (${errors1.concat(errors2).join("; ")})`);
    console.log("  [1/6] crash in 8s undo + free-text notice + manual resend OK");

    // =========================================================================
    // 2. Crash mid-sending when server already delivered -> /api/outcome=sent,
    //    0 duplicate sends, ok banner shown, pill hidden
    // =========================================================================
    await waitCard(page2, cardId(82));
    let serverHandled82!: () => void;
    const handled82 = new Promise<void>((r) => {
      serverHandled82 = r;
    });
    let releaseRoute82!: () => void;
    const holdRoute82 = new Promise<void>((r) => {
      releaseRoute82 = r;
    });
    await page2.route("**/api/decide", async (route: Route) => {
      const res = await route.fetch();
      await res.body();
      serverHandled82();
      // Hold the response so the renderer is still in `sending` when we crash it.
      await Promise.race([holdRoute82, sleep(5000)]);
      await route.abort("failed").catch(() => {});
    });
    await page2.keyboard.press("ArrowRight");
    await page2.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(420);
    await page2.locator("[data-testid=send-now-btn]").click();
    await handled82;
    await sleep(50);
    // Confirm journal persisted phase === "sending" right before crash
    const phase82 = await page2.evaluate(() => JSON.parse(localStorage.getItem("swipedeck.unsent.v1") ?? "[]")[0]?.phase);
    expect(phase82 === "sending", `card 82 persisted phase=sending before crash (${phase82})`);

    await crashTab(context, page2);
    releaseRoute82();

    const page3 = await context.newPage();
    await page3.goto(base, { waitUntil: "load" });
    await waitReady(page3);
    await page3.waitForFunction(
      () => (window as unknown as { __msgs: string[] }).__msgs.some((m) => m.includes("Harborlight #82") && m.includes("送信済みでした")),
      undefined,
      { timeout: 10_000 },
    );
    expect(sends.filter((n) => n === 82).length === 1, `card 82 sent only once (0 duplicates)`);
    expect(await page3.locator("[data-testid=header-recovery-pill]").isHidden(), "pill hidden after sent confirmation");
    console.log("  [2/6] crash mid-sending + already delivered -> confirmed sent, 0 duplicates OK");

    // =========================================================================
    // 3. Crash immediately after Undo -> 0 auto-resends, no pill
    // =========================================================================
    await waitCard(page3, cardId(83));
    await page3.keyboard.press("ArrowRight");
    await page3.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(420);
    await page3.locator("[data-testid=undo-btn]").click();
    await page3.waitForSelector("#undoToast[hidden]", { state: "attached", timeout: 5000 });

    await crashTab(context, page3);

    const page4 = await context.newPage();
    await page4.goto(base, { waitUntil: "load" });
    await waitReady(page4);
    await sleep(500);
    expect(sends.filter((n) => n === 83).length === 0, "undone card 83 never sent");
    expect(await page4.locator("[data-testid=header-recovery-pill]").isHidden(), "no pill after crash post-undo");
    console.log("  [3/6] crash after undo -> 0 resends, no pill OK");

    // =========================================================================
    // 4. Crash then expired (absent from queue, expiresAt <= now, NO expired_*
    //    rejection) & resolved elsewhere -> non-assertive copy, 0 auto-resends
    // =========================================================================
    // Decide 84 and 85 inside undo window, inject expiresAt in the past on 84's record,
    // remove both from server waiting set, then crash.
    await waitCard(page4, cardId(83));
    // Remove 83 so 84 and 85 come to front cleanly
    waiting.delete(83);
    await page4.locator("[data-testid=refresh-queue-btn]").click();
    await waitCard(page4, cardId(84));
    await page4.keyboard.press("ArrowRight");
    await page4.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await waitCard(page4, cardId(85));
    await page4.keyboard.press("ArrowRight");
    await sleep(150);

    await page4.evaluate(() => {
      const list = JSON.parse(localStorage.getItem("swipedeck.unsent.v1") ?? "[]");
      for (const r of list) {
        if (r.cardId === "orca:Harborlight:84") r.expiresAt = Date.now() - 5000;
      }
      localStorage.setItem("swipedeck.unsent.v1", JSON.stringify(list));
    });
    waiting.delete(84);
    waiting.delete(85);
    await crashTab(context, page4);

    const page5 = await context.newPage();
    await page5.goto(base, { waitUntil: "load" });
    await waitReady(page5);
    await page5.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    expect(sends.filter((n) => n === 84 || n === 85).length === 0, "expired & resolved cards triggered 0 resends");

    await page5.locator("[data-testid=header-recovery-pill]").click();
    await page5.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const statuses4 = await page5.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid=recovery-row]")).map((el) => ({
        status: el.dataset.status,
        text: el.querySelector("[data-testid=recovery-row-status]")?.textContent ?? "",
      })),
    );
    const expRow = statuses4.find((r) => r.status === "expired_unconfirmed");
    expect(expRow && expRow.text.includes("期限が過ぎています。届いたかは確認できません"), `expired without rejection is non-assertive (${JSON.stringify(statuses4)})`);
    expect(!expRow!.text.includes("送られていません"), "must NOT assert unsent when only expiresAt<=now");
    const goneRow = statuses4.find((r) => r.status === "not_in_queue");
    expect(goneRow && goneRow.text.includes("待機列にありません"), `resolved elsewhere shows non-assertive not_in_queue (${JSON.stringify(statuses4)})`);

    // Dismiss all
    await page5.locator("[data-testid=recovery-dismiss-all]").click();
    await page5.waitForFunction(() => !(document.getElementById("recoveryDialog") as HTMLDialogElement).open, undefined, { timeout: 5000 });
    expect(await page5.locator("[data-testid=header-recovery-pill]").isHidden(), "pill hidden after dismiss all");
    console.log("  [4/6] expired (non-assertive) & resolved elsewhere after crash OK");

    // =========================================================================
    // 5. /api/outcome 502 -> non-assertive unreachable + "もう一度確認" works
    // =========================================================================
    await waitCard(page5, cardId(86));
    await page5.keyboard.press("ArrowRight");
    await page5.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await crashTab(context, page5);

    const page6 = await context.newPage();
    let failOutcome = true;
    await page6.route("**/api/outcome*", async (route: Route) => {
      if (failOutcome) {
        await route.fulfill({ status: 502, contentType: "text/plain", body: "Bad Gateway" });
        return;
      }
      await route.continue();
    });
    await page6.goto(base, { waitUntil: "load" });
    await waitReady(page6);
    await page6.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await page6.locator("[data-testid=header-recovery-pill]").click();
    await page6.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const unreachableText = await page6.locator("[data-testid=recovery-row-status]").first().textContent();
    expect(unreachableText?.includes("サーバーに届かず確認できていません"), `502 shows unreachable (${unreachableText})`);

    // Now unblock /api/outcome and click "もう一度確認"
    failOutcome = false;
    await page6.locator("[data-testid=recovery-retry]").first().click();
    await page6.waitForFunction(
      () => document.querySelector("[data-testid=recovery-row]")?.getAttribute("data-status") === "likely_unsent",
      undefined,
      { timeout: 8000 },
    );
    expect(await page6.locator("[data-testid=recovery-open-card]").isVisible(), "Open card appears after retry succeeds");
    console.log("  [5/6] /api/outcome 502 non-assertive + retry check OK");

    // =========================================================================
    // 6. reduced-motion (opacity===1), 412x915 swipe non-interference,
    //    and localStorage exception resilience
    // =========================================================================
    await page6.locator("[data-testid=recovery-close]").click();
    await page6.emulateMedia({ reducedMotion: "reduce" });
    await page6.locator("[data-testid=header-recovery-pill]").click();
    await page6.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const reducedCheck = await page6.evaluate(() => {
      const dlg = document.getElementById("recoveryDialog")!;
      const cs = getComputedStyle(dlg);
      return { opacity: cs.opacity, animationName: cs.animationName };
    });
    expect(reducedCheck.opacity === "1", `reduced-motion dialog opacity stays 1 (got ${reducedCheck.opacity})`);
    expect(reducedCheck.animationName === "none", `reduced-motion disables dialog animation (${reducedCheck.animationName})`);
    await page6.locator("[data-testid=recovery-close]").click();

    // Verify all 4 swipe directions still work on 412x915 while #headerRecoveryPill is visible
    for (const [label, dx, dy] of [
      ["right", 150, 0],
      ["left", -150, 0],
      ["up", 0, -160],
      ["down", 0, 160],
    ] as const) {
      await waitCard(page6, cardId(86));
      const cardBox = await page6.locator("[data-testid=deck-card]").boundingBox();
      expect(cardBox !== null, `card bounding box present (${label})`);
      const cx = cardBox!.x + cardBox!.width / 2;
      const cy = cardBox!.y + cardBox!.height / 2;
      await page6.mouse.move(cx, cy);
      await page6.mouse.down();
      await page6.mouse.move(cx + dx, cy + dy, { steps: 10 });
      await page6.mouse.up();
      await page6.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
      await sleep(420);
      await page6.locator("[data-testid=undo-btn]").click();
      await page6.waitForSelector("#undoToast[hidden]", { state: "attached", timeout: 5000 });
    }
    await page6.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    await page6.close();

    // localStorage exception resilience in an isolated context
    const brokenCtx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    await brokenCtx.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          return {
            getItem() {
              throw new DOMException("blocked", "SecurityError");
            },
            setItem() {
              throw new DOMException("quota", "QuotaExceededError");
            },
            removeItem() {
              throw new DOMException("blocked", "SecurityError");
            },
            clear() {},
            key() {
              return null;
            },
            length: 0,
          };
        },
      });
    });
    const brokenPage = await brokenCtx.newPage();
    const brokenErrors: string[] = [];
    brokenPage.on("pageerror", (e) => brokenErrors.push(e.message));
    await brokenPage.goto(base, { waitUntil: "load" });
    await waitReady(brokenPage);
    await waitCard(brokenPage, cardId(86));
    await brokenPage.keyboard.press("ArrowRight");
    await brokenPage.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(200);
    expect(brokenErrors.length === 0, `localStorage exception caused 0 uncaught pageerrors (${brokenErrors.join("; ")})`);
    await brokenCtx.close();
    await context.close();
    console.log("  [6/6] reduced-motion + 412x915 swipe non-interference + localStorage exception resilience OK");
    console.log("unsent-recovery E2E passed");
  } finally {
    await Promise.race([browser?.close().catch(() => {}) ?? Promise.resolve(), sleep(5_000)]);
    await Promise.race([Promise.resolve(server.stop(true)), sleep(5_000)]).catch(() => {});
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const hardTimeout = setTimeout(() => {
    console.error(`unsent-recovery E2E timed out after ${OVERALL_TIMEOUT_MS}ms`);
    process.exit(1);
  }, OVERALL_TIMEOUT_MS);
  runUnsentRecoveryE2E()
    .then(() => {
      clearTimeout(hardTimeout);
    })
    .catch((e) => {
      clearTimeout(hardTimeout);
      console.error(e);
      process.exit(1);
    });
}
