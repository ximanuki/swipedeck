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
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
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
  const eventOverrides = new Map<number, string>();
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = (n: number) => ({
    number: n,
    owner: { name: "Harborlight" },
    title: `Release check ${n}`,
    status: waiting.has(n) ? "needs_you" : "in_progress",
    question: {
      eventId: eventOverrides.get(n) ?? `evt-${n}`,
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
      const ledbar = document.querySelector(".ledbar")?.getBoundingClientRect() ?? null;
      const bannerAction = document.querySelector(".arena-msg-action")?.getBoundingClientRect() ?? null;
      const wordmark = document.getElementById("headerWordmark")!;
      return {
        hdrHeight: hdr.height,
        hdrTop: hdr.top,
        hdrBottom: hdr.bottom,
        pillTop: pill.top,
        pillBottom: pill.bottom,
        pillHeight: pill.height,
        pillRight: pill.right,
        rightLeft: right.left,
        ledbarTop: ledbar?.top ?? null,
        bannerActionHeight: bannerAction?.height ?? null,
        wordmarkDisplay: getComputedStyle(wordmark).display,
      };
    });
    expect(headerGeom.wordmarkDisplay === "none", `412px hides wordmark when recovery pill is shown (${headerGeom.wordmarkDisplay})`);
    expect(headerGeom.pillRight <= headerGeom.rightLeft + 2, `pill does not collide with top-right (${headerGeom.pillRight} <= ${headerGeom.rightLeft})`);
    expect(headerGeom.hdrHeight <= 52, `header stays single row (${headerGeom.hdrHeight}px)`);
    expect(headerGeom.pillHeight >= 44, `header recovery pill tap height >= 44px (${headerGeom.pillHeight}px)`);
    expect(headerGeom.pillTop >= headerGeom.hdrTop - 1 && headerGeom.pillBottom <= headerGeom.hdrBottom + 1, `pill fits inside header vertically (${headerGeom.pillTop}..${headerGeom.pillBottom} vs ${headerGeom.hdrTop}..${headerGeom.hdrBottom})`);
    expect(headerGeom.ledbarTop === null || headerGeom.pillBottom <= headerGeom.ledbarTop + 1, `pill does not overlap filter bar (${headerGeom.pillBottom} <= ${headerGeom.ledbarTop})`);
    expect(headerGeom.bannerActionHeight !== null && headerGeom.bannerActionHeight >= 44, `banner action button tap height >= 44px (${headerGeom.bannerActionHeight}px)`);

    // First-visit banner appeared with [確認する]
    const b2 = await readBanners(page2);
    expect(b2.some((m) => m.includes("確認できなかった回答")), `recovery banner shown (${b2.join(" / ")})`);

    // Open recovery dialog via pill
    await page2.locator("[data-testid=header-recovery-pill]").click();
    await page2.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const title1 = await page2.locator("#recoveryTitle").textContent();
    expect(title1 === "未確認の回答（1件）", `recovery dialog title shows count (${title1})`);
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
    console.log("  [1/10] crash in 8s undo + free-text notice + manual resend OK");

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
    console.log("  [2/10] crash mid-sending + already delivered -> confirmed sent, 0 duplicates OK");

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
    console.log("  [3/10] crash after undo -> 0 resends, no pill OK");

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
    console.log("  [4/10] expired (non-assertive) & resolved elsewhere after crash OK");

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
    console.log("  [5/10] /api/outcome 502 non-assertive + retry check OK");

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
    await sleep(420);
    await brokenPage.locator("[data-testid=undo-btn]").click();
    await brokenPage.waitForSelector("#undoToast[hidden]", { state: "attached", timeout: 5000 });
    expect(brokenErrors.length === 0, `localStorage exception caused 0 uncaught pageerrors (${brokenErrors.join("; ")})`);
    await brokenCtx.close();
    console.log("  [6/10] reduced-motion + 412x915 swipe non-interference + localStorage exception resilience OK");

    // =========================================================================
    // 7. Delayed /api/outcome race: dismissing OR confirming manual re-answer
    //    while reconciliation is in flight must NEVER resurrect pill or row
    // =========================================================================
    // (a) Dismiss during delayed reconcile (card 86 is already in localStorage from step 5)
    const page7a = await context.newPage();
    let delayOutcome7a = false;
    await page7a.route("**/api/outcome*", async (route: Route) => {
      if (delayOutcome7a) await sleep(1200);
      await route.continue();
    });
    await page7a.goto(base, { waitUntil: "load" });
    await waitReady(page7a);
    await page7a.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await page7a.locator("[data-testid=header-recovery-pill]").click();
    await page7a.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });

    // Trigger a refresh (which re-runs reconcile with delayed /api/outcome), then dismiss mid-flight.
    delayOutcome7a = true;
    await page7a.evaluate(() => {
      document.getElementById("refreshQueue")?.click();
    });
    await sleep(250);
    await page7a.locator("[data-testid=recovery-dismiss]").first().click();
    await page7a.waitForFunction(
      () => document.querySelector("[data-testid=header-recovery-pill]")?.hasAttribute("hidden") === true,
      undefined,
      { timeout: 5000 },
    );
    await sleep(1800);
    const afterDismiss7a = await page7a.evaluate(() => ({
      pillHidden: document.querySelector("[data-testid=header-recovery-pill]")?.hasAttribute("hidden") === true,
      stored: localStorage.getItem("swipedeck.unsent.v1"),
    }));
    expect(afterDismiss7a.pillHidden && !afterDismiss7a.stored, `dismissed row did not revive after slow outcome (${JSON.stringify(afterDismiss7a)})`);
    await page7a.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    await page7a.close();

    // (b) Manual re-answer confirmed during delayed reconcile
    const page7bSeed = await context.newPage();
    await page7bSeed.goto(base, { waitUntil: "load" });
    await waitReady(page7bSeed);
    await waitCard(page7bSeed, cardId(86));
    await page7bSeed.keyboard.press("ArrowRight");
    await page7bSeed.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await crashTab(context, page7bSeed);

    const page7b = await context.newPage();
    let outcomeCalls7b = 0;
    await page7b.route("**/api/outcome*", async (route: Route) => {
      outcomeCalls7b++;
      if (outcomeCalls7b >= 2) await sleep(1300);
      await route.continue();
    });
    await page7b.goto(base, { waitUntil: "load" });
    await waitReady(page7b);
    await page7b.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    // Trigger refresh so a slow reconcile is in flight, then manually re-answer & send card 86.
    await page7b.locator("[data-testid=refresh-queue-btn]").click();
    await sleep(200);
    await waitCard(page7b, cardId(86));
    await page7b.keyboard.press("ArrowRight");
    await page7b.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(420);
    await page7b.locator("[data-testid=send-now-btn]").click();
    await page7b.waitForFunction(
      () => document.querySelector("[data-testid=header-recovery-pill]")?.hasAttribute("hidden") === true,
      undefined,
      { timeout: 10_000 },
    );
    await sleep(1800);
    const afterManual7b = await page7b.evaluate(() => ({
      pillHidden: document.querySelector("[data-testid=header-recovery-pill]")?.hasAttribute("hidden") === true,
      stored: localStorage.getItem("swipedeck.unsent.v1"),
    }));
    expect(afterManual7b.pillHidden && !afterManual7b.stored, `manually confirmed card did not revive after slow outcome (${JSON.stringify(afterManual7b)})`);
    expect(sends.filter((n) => n === 86).length === 1, `card 86 sent exactly once (${sends.join(",")})`);
    await page7b.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    await page7b.close();
    console.log("  [7/10] delayed /api/outcome race (dismiss & manual confirmation) never revives OK");

    // =========================================================================
    // 8. Prior Orca question Q1 history on the same item must NEVER mark Q2
    //    (pending or sending) as already_resolved after crash
    // =========================================================================
    eventOverrides.set(87, "evt-87-q1");
    const page8a = await context.newPage();
    await page8a.goto(base, { waitUntil: "load" });
    await waitReady(page8a);
    await waitCard(page8a, cardId(87));
    // Answer Q1 on item 87 and send it so it lands in /api/history.
    await page8a.keyboard.press("ArrowRight");
    await page8a.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    await sleep(420);
    await page8a.locator("[data-testid=send-now-btn]").click();
    await sleep(500);
    expect(sends.filter((n) => n === 87).length === 1, "Q1 on item 87 sent once");

    // Within seconds (< 60s), item 87 asks a second question Q2.
    eventOverrides.set(87, "evt-87-q2");
    waiting.add(87);
    await page8a.locator("[data-testid=refresh-queue-btn]").click();
    await waitCard(page8a, cardId(87));
    await page8a.keyboard.press("ArrowRight");
    await page8a.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    // Q2 leaves the queue before revisit; crash while Q2 is still pending.
    waiting.delete(87);
    await crashTab(context, page8a);

    const page8b = await context.newPage();
    await page8b.goto(base, { waitUntil: "load" });
    await waitReady(page8b);
    await page8b.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await page8b.locator("[data-testid=header-recovery-pill]").click();
    await page8b.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const q2PendingRow = await page8b.evaluate(() => {
      const row = document.querySelector<HTMLElement>("[data-testid=recovery-row]")!;
      return { status: row.dataset.status, text: row.querySelector("[data-testid=recovery-row-status]")?.textContent ?? "" };
    });
    expect(q2PendingRow.status === "not_in_queue", `Q2 pending after Q1 history must be not_in_queue, not already_resolved (${JSON.stringify(q2PendingRow)})`);
    expect(!q2PendingRow.text.includes("すでに解決済み"), `Q2 pending copy must not claim already resolved (${q2PendingRow.text})`);

    // Now test the same Q1 -> Q2 scenario when Q2 had phase="sending" before crash.
    await page8b.evaluate(() => {
      const list = JSON.parse(localStorage.getItem("swipedeck.unsent.v1") ?? "[]");
      for (const r of list) r.phase = "sending";
      localStorage.setItem("swipedeck.unsent.v1", JSON.stringify(list));
    });
    await page8b.locator("[data-testid=recovery-close]").click();
    await page8b.reload({ waitUntil: "load" });
    await waitReady(page8b);
    await page8b.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await page8b.locator("[data-testid=header-recovery-pill]").click();
    await page8b.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    const q2SendingRow = await page8b.evaluate(() => {
      const row = document.querySelector<HTMLElement>("[data-testid=recovery-row]")!;
      return { status: row.dataset.status, text: row.querySelector("[data-testid=recovery-row-status]")?.textContent ?? "" };
    });
    expect(q2SendingRow.status === "unknown_delivery", `Q2 sending after Q1 history must be unknown_delivery, not already_resolved (${JSON.stringify(q2SendingRow)})`);
    expect(!q2SendingRow.text.includes("すでに解決済み"), `Q2 sending copy must not claim already resolved (${q2SendingRow.text})`);
    await page8b.locator("[data-testid=recovery-dismiss]").first().click();
    await page8b.close();
    console.log("  [8/10] Orca Q1 history never misclassifies Q2 (pending or sending) as already_resolved OK");

    // =========================================================================
    // 9. Banner action button wrapping & 44px touch height on narrow viewports
    //    (including 360px long Japanese bot name and 320px 64-char bot name)
    // =========================================================================
    const narrowCtx = await browser.newContext({
      viewport: { width: 320, height: 740 },
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    const narrowPage = await narrowCtx.newPage();
    await narrowPage.goto(base, { waitUntil: "load" });
    await waitReady(narrowPage);
    for (const [vw, label] of [
      [360, "非常に長い日本語ボット名称の運用担当者 に伝える"],
      [320, `${"A".repeat(64)} に伝える`],
    ] as const) {
      await narrowPage.setViewportSize({ width: vw, height: 740 });
      const metrics = await narrowPage.evaluate((btnLabel) => {
        const msg = document.getElementById("arenaMsg")!;
        msg.hidden = false;
        msg.dataset.tone = "error";
        const span = document.createElement("span");
        span.className = "msg-text";
        span.textContent = "期限が来たため、推奨「月曜の朝」で進みました。あなたの回答は届いていません。";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "arena-msg-action";
        btn.textContent = btnLabel;
        msg.replaceChildren(span, " ", btn);
        const mr = msg.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return {
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
          btnHeight: br.height,
          btnRightOverflow: br.right - mr.right,
          msgRightOverflow: mr.right - window.innerWidth,
        };
      }, label);
      expect(metrics.overflowX <= 0, `narrow banner ${vw}px horizontal overflow (${JSON.stringify(metrics)})`);
      expect(metrics.btnHeight >= 44, `narrow banner ${vw}px action button >= 44px (${JSON.stringify(metrics)})`);
      expect(metrics.btnRightOverflow <= 1 && metrics.msgRightOverflow <= 1, `narrow banner ${vw}px button stays inside banner (${JSON.stringify(metrics)})`);
    }

    // Verify unbroken 64-char bot name wraps cleanly inside #recoveryDialog at 320px and 412px.
    await narrowPage.evaluate((longBot) => {
      const now = Date.now();
      localStorage.setItem(
        "swipedeck.unsent.v1",
        JSON.stringify([
          {
            v: 1,
            requestId: "req-longbot01",
            tabId: "tab-crashed",
            cardId: `orca:${longBot}:90`,
            source: "orca",
            bot: longBot,
            itemNumber: 90,
            askEventId: "evt-90",
            title: "Verify wrapping on narrow screens",
            kind: "decide",
            summaryLabel: "Proceed",
            phase: "sending",
            createdAt: now - 10_000,
            deadline: now - 2_000,
            hadFreeText: false,
          },
        ]),
      );
    }, "LongUnbrokenBotName".repeat(4).slice(0, 64));
    await narrowPage.reload({ waitUntil: "load" });
    await waitReady(narrowPage);
    await narrowPage.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await narrowPage.locator("[data-testid=header-recovery-pill]").click();
    await narrowPage.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });
    for (const vw of [320, 412] as const) {
      await narrowPage.setViewportSize({ width: vw, height: 740 });
      await sleep(100);
      const wrapMetrics = await narrowPage.evaluate(() => {
        const row = document.querySelector<HTMLElement>("[data-testid=recovery-row]")!;
        const bot = row.querySelector<HTMLElement>(".rec-bot")!;
        const rr = row.getBoundingClientRect();
        const br = bot.getBoundingClientRect();
        return {
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
          botRightOverflow: br.right - rr.right,
          botHeight: br.height,
        };
      });
      expect(wrapMetrics.overflowX <= 0, `recovery dialog ${vw}px horizontal overflow (${JSON.stringify(wrapMetrics)})`);
      expect(wrapMetrics.botRightOverflow <= 1, `recovery dialog ${vw}px .rec-bot clips right edge (${JSON.stringify(wrapMetrics)})`);
      expect(wrapMetrics.botHeight >= 24, `recovery dialog ${vw}px 64-char .rec-bot wrapped onto multiple lines (${JSON.stringify(wrapMetrics)})`);
    }
    await narrowCtx.close();
    console.log("  [9/10] narrow viewport (360px/320px/412px) banner & 64-char .rec-bot wrapping OK");

    // =========================================================================
    // 10. Real-browser concurrency regression: single-row recheck returning
    //     unknown_delivery while batch reconciliation is in flight must NEVER
    //     be overwritten back to inflight when the older batch finishes
    // =========================================================================
    const page10 = await context.newPage();
    const errors10: string[] = [];
    page10.on("pageerror", (e) => errors10.push(e.message));
    let raceMode = false;
    let id1RaceCalls = 0;
    let releaseRow2Batch!: () => void;
    const holdRow2Batch = new Promise<void>((r) => {
      releaseRow2Batch = r;
    });
    let markRow2InBatch!: () => void;
    const row2InBatch = new Promise<void>((r) => {
      markRow2InBatch = r;
    });

    await page10.route("**/api/outcome*", async (route: Route) => {
      const url = new URL(route.request().url());
      const reqId = url.searchParams.get("requestId") ?? "";
      if (!raceMode) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, state: "inflight" }),
        });
        return;
      }
      if (reqId === "req-race-0001") {
        id1RaceCalls++;
        const state = id1RaceCalls === 1 ? "inflight" : "unknown_after_send";
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, state }),
        });
        return;
      }
      if (reqId === "req-race-0002") {
        markRow2InBatch();
        await holdRow2Batch;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, state: "inflight" }),
        });
        return;
      }
      await route.continue();
    });

    await page10.goto(base, { waitUntil: "load" });
    await waitReady(page10);
    await page10.evaluate(() => {
      const now = Date.now();
      localStorage.setItem(
        "swipedeck.unsent.v1",
        JSON.stringify([
          {
            v: 1,
            requestId: "req-race-0001",
            tabId: "tab-crashed",
            cardId: "orca:Harborlight:91",
            source: "orca",
            bot: "Harborlight",
            itemNumber: 91,
            askEventId: "evt-91",
            title: "Concurrent check row 1",
            kind: "decide",
            summaryLabel: "Proceed",
            phase: "sending",
            createdAt: now - 10_000,
            deadline: now - 2_000,
            hadFreeText: false,
          },
          {
            v: 1,
            requestId: "req-race-0002",
            tabId: "tab-crashed",
            cardId: "orca:Harborlight:92",
            source: "orca",
            bot: "Harborlight",
            itemNumber: 92,
            askEventId: "evt-92",
            title: "Concurrent check row 2",
            kind: "decide",
            summaryLabel: "Hold",
            phase: "sending",
            createdAt: now - 11_000,
            deadline: now - 3_000,
            hadFreeText: false,
          },
        ]),
      );
    });
    await page10.reload({ waitUntil: "load" });
    await waitReady(page10);
    await page10.waitForSelector("[data-testid=header-recovery-pill]:not([hidden])", { timeout: 8000 });
    await page10.locator("[data-testid=header-recovery-pill]").click();
    await page10.waitForSelector("#recoveryDialog[open]", { timeout: 5000 });

    const footRecheckLabel = await page10.locator("[data-testid=recovery-recheck-all]").textContent();
    expect(footRecheckLabel?.trim() === "すべて再確認", `JA footer batch recheck label is すべて再確認 (${footRecheckLabel})`);

    // Start a batch reconciliation via refresh; pause on row 2 after row 1 got stale inflight.
    raceMode = true;
    await page10.evaluate(() => {
      document.getElementById("refreshQueue")?.click();
    });
    await withTimeout(row2InBatch, 8_000, "batch reconcile reaches row 2");

    // Trigger single-row recheck on row 1; it resolves immediately with unknown_after_send.
    await page10.locator('[data-testid=recovery-row][data-request-id="req-race-0001"] [data-testid=recovery-check-inflight]').click();
    await page10.waitForFunction(
      () => document.querySelector('[data-testid=recovery-row][data-request-id="req-race-0001"]')?.getAttribute("data-status") === "unknown_delivery",
      undefined,
      { timeout: 8_000 },
    );

    // Let the older batch reconciliation complete with its stale inflight for row 1.
    releaseRow2Batch();
    await sleep(900);

    const row1After = await page10.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid=recovery-row][data-request-id="req-race-0001"]');
      return {
        status: el?.dataset.status ?? null,
        text: el?.querySelector("[data-testid=recovery-row-status]")?.textContent ?? "",
      };
    });
    expect(row1After.status === "unknown_delivery", `row 1 stayed unknown_delivery after older batch completed (${JSON.stringify(row1After)})`);
    expect(row1After.text.includes("届いたか確認できません。再送していません"), `row 1 kept unknown_delivery copy (${JSON.stringify(row1After)})`);
    expect(errors10.length === 0, `step 10 had 0 pageerrors (${errors10.join("; ")})`);
    await page10.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
    await page10.close();
    console.log("  [10/10] real-browser single-row recheck vs in-flight batch reconciliation race OK");
    await context.close();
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
