// Scotoma audit fixes (E2E, real browser + real server + fake Orca CLI). Synthetic fixtures only.
//   M1  same card, new ask mid-press: swipe / tap / confirm never land on the new question
//   M3  resume: the queue is refreshed BEFORE overdue undo-window actions are reconciled
//   M4  stale bundle: idle reload once per server version; deferred while a drawer holds a draft
//   M7  undo toast floats above the dock (elementFromPoint at 360 / 390 / 412 px) + 350 ms touch guard
//   R5  undo triggers an immediate queue refresh
// Captures @2x shots into .jade/scotoma-fix-shots/.
// Runs standalone (`bun tests/e2e/scotoma-fixes.e2e.ts`) and at the end of v2-features.e2e.ts.

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "scotoma-fix-shots");
const C42 = "orca:Lighthouse:42";
const C43 = "orca:Lighthouse:43";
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

/** Mutable fake Orca: one bot, items #42 / #43 with three reversible replies each. */
function fakeOrca() {
  const s = { ev42: "evt-42a", ev43: "evt-43a", wait43: true, sends: [] as string[][] };
  const C44_ITEM = { number: 44, owner: { name: "Lighthouse" }, title: "Pier 点検日程の調整", status: "needs_you", question: { eventId: "evt-44a", text: "点検日程の案です。", decisions: [] as unknown[] } };
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const decisions = [
    {
      question: "灯台の点灯当番表はどれで確定しますか？",
      replies: [
        { label: "A 週替わりで回す", recommended: true },
        { label: "B 固定の二人制", recommended: false },
        { label: "C 来週まで保留", recommended: false },
      ],
    },
  ];
  C44_ITEM.question.decisions = decisions;
  const item = (n: number): Record<string, unknown> =>
    n === 44
      ? C44_ITEM
      : n === 42
      ? { number: 42, owner: { name: "Lighthouse" }, title: "Beacon 当番表の確定", status: "needs_you", question: { eventId: s.ev42, text: "当番表の案です。", decisions } }
      : { number: 43, owner: { name: "Lighthouse" }, title: "Harbor 掲示の文面確認", status: s.wait43 ? "needs_you" : "in_progress", question: { eventId: s.ev43, text: "掲示の文面です。", decisions } };
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Lighthouse", paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      s.sends.push(args);
      return ok({});
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      const items = [item(42), ...(s.wait43 ? [item(43)] : []), item(44)];
      return ok({ items, counts: { needs_you: items.length } });
    }
    if (args[2] === "show") return ok({ item: item(Number(args[3])), events: [] });
    return ok({});
  };
  return { s, runner };
}

function serve(runner: Runner, tmp: string, assetVersion?: string) {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    runner,
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 400,
    ...(assetVersion ? { assetVersion } : {}),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  }).server;
}

async function mobileContext(browser: Browser, width = 390, height = 844): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width, height },
    screen: { width, height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
  });
}

const viewed = (page: Page) => page.getAttribute("[data-testid=deck-card]", "data-card-id");
const renderKey = (page: Page) => page.getAttribute("[data-testid=deck-card]", "data-render-key");
const toastVisible = (page: Page) => page.locator("#undoToast").isVisible();
const clearMsg = (page: Page) => page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).textContent = ""));
const msg = (page: Page) => page.evaluate(() => document.getElementById("arenaMsg")?.textContent ?? "");

async function waitAsk(page: Page, eventId: string): Promise<void> {
  await page.waitForFunction((ev) => (document.querySelector("[data-testid=deck-card]")?.getAttribute("data-render-key") ?? "").includes(`|${ev}|`), eventId, { timeout: 10_000 });
}

/** Every dock button's center must hit that button (never the toast). */
async function dockUncovered(page: Page, label: string): Promise<void> {
  const r = await page.evaluate(() => {
    const out: Array<{ id: string; hit: boolean; covered: string }> = [];
    for (const b of Array.from(document.querySelectorAll<HTMLElement>(".dock .dock-btn"))) {
      const box = b.getBoundingClientRect();
      const el = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      out.push({ id: b.id || b.className, hit: !!el && b.contains(el), covered: el ? `${el.tagName}#${el.id}.${el.className}` : "none" });
    }
    const toast = document.getElementById("undoToast")!.getBoundingClientRect();
    const dock = document.querySelector(".dock-grid")!.getBoundingClientRect();
    const confirm = document.querySelector<HTMLElement>("[data-testid=card-confirm-btn]");
    let confirmHit = true;
    if (confirm) {
      const c = confirm.getBoundingClientRect();
      const el = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      confirmHit = !!el && confirm.contains(el);
    }
    return { out, toastBottom: toast.bottom, dockTop: dock.top, confirmHit };
  });
  expect(r.out.length === 4, `${label}: 4 dock buttons`);
  for (const b of r.out) expect(b.hit, `${label}: dock button ${b.id} center is uncovered (hit ${b.covered})`);
  const comment = r.out.find((b) => b.id === "openNoteDock");
  expect(comment?.hit, `${label}: コメント button hit by elementFromPoint`);
  expect(r.toastBottom <= r.dockTop, `${label}: toast (bottom ${r.toastBottom}) sits above the dock (top ${r.dockTop})`);
  expect(r.confirmHit, `${label}: the card's confirm pill stays uncovered while the toast is open`);
}

export async function runScotomaE2E(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-scotoma-"));
  const orca = fakeOrca();
  const s = orca.s;
  const server = serve(orca.runner, tmp);
  const base = `http://127.0.0.1:${server.port}`;
  const orca2 = fakeOrca();
  const server2 = serve(orca2.runner, tmp, "e2e-next-bundle");
  const base2 = `http://127.0.0.1:${server2.port}`;
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    const context = await mobileContext(browser);
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, C42);
    await page.waitForFunction(() => document.querySelector("#settingsSseStatus")?.getAttribute("data-status") === "connected", null, { timeout: 8000 }).catch(() => {});
    await setSkin(page, "light");
    expect((await renderKey(page))?.includes("|evt-42a|"), "renderKey carries the ask eventId");

    // ---- M1 (swipe): press on #42, the ask is replaced mid-press, the swipe snaps back ------------
    const box = (await page.locator("[data-testid=deck-card] .l1-decide, [data-testid=deck-card] h2").first().boundingBox())!;
    expect(box, "card title box");
    await clearMsg(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    s.ev42 = "evt-42b";
    await waitAsk(page, "evt-42b");
    for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + box.width / 2 + i * 32, box.y + box.height / 2);
    await page.mouse.up();
    await sleep(350);
    expect(!(await toastVisible(page)), "M1 swipe: nothing scheduled after the ask changed mid-press");
    expect((await viewed(page)) === C42, "M1 swipe: #42 stays in view");
    expect((await msg(page)).includes("問いが更新されました"), `M1 swipe: owner is told the question changed (${await msg(page)})`);
    console.log("  ✓ M1 swipe: same card, new eventId mid-press -> snap back + 問いが更新されました");

    // ---- M1 (tap): an option tap that began on the old ask is dropped -----------------------------
    await clearMsg(page);
    const opt = (await page.locator("[data-testid=opt-left]").boundingBox())!;
    await page.mouse.move(opt.x + opt.width / 2, opt.y + opt.height / 2);
    await page.mouse.down();
    s.ev42 = "evt-42c";
    await waitAsk(page, "evt-42c");
    await page.mouse.up();
    await sleep(200);
    expect((await page.getAttribute("[data-testid=opt-left]", "aria-selected")) === "false", "M1 tap: the option on the new ask was not selected");
    expect((await msg(page)).includes("問いが更新されました"), "M1 tap: owner is told the question changed");
    console.log("  ✓ M1 tap: option press begun on the old ask is ignored");

    // ---- M1 (keyboard): ArrowRight right after a same-card ask swap is blocked --------------------
    await clearMsg(page);
    s.ev42 = "evt-42k";
    await waitAsk(page, "evt-42k");
    await page.keyboard.press("ArrowRight"); // well inside the 600 ms settle window (<100 ms)
    await sleep(150);
    expect(!(await toastVisible(page)), "M1 keyboard: ArrowRight right after the ask swap schedules nothing");
    expect((await viewed(page)) === C42, "M1 keyboard: #42 stays in view");
    expect((await msg(page)).includes("問いが更新されました"), `M1 keyboard: ask-updated notice shown (${await msg(page)})`);
    await sleep(650);
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3000 });
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") !== id, C42, { timeout: 3000 });
    const pendingFor = await page.evaluate(() => document.getElementById("undoLabel")?.textContent ?? "");
    expect(pendingFor.includes("#42"), `M1 keyboard: ArrowRight after the settle window decides #42 normally (${pendingFor})`);
    await sleep(420); // toast touch guard
    await page.locator("[data-testid=undo-btn]").click();
    await page.waitForSelector("#undoToast", { state: "hidden", timeout: 3000 });
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, C42);
    console.log("  ✓ M1 keyboard: ArrowRight inside the settle window is blocked with the notice; after it, decides normally");

    // ---- M1 (confirm): 600 ms settle window after the ask swap ------------------------------------
    s.ev42 = "evt-42d";
    await waitAsk(page, "evt-42d");
    await page.locator("[data-testid=card-confirm-btn]").click();
    await sleep(120);
    expect(!(await toastVisible(page)), "M1 confirm: a press right after the ask swap is ignored (settle window)");
    await sleep(650);
    const sendsBefore = s.sends.length;
    await page.locator("[data-testid=card-confirm-btn]").click();
    const guardRight = await page.evaluate(() => document.getElementById("undoToast")?.dataset.guard ?? null);
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3000 });
    console.log("  ✓ M1 confirm: ignored inside the 600 ms settle window, accepted after it");

    // ---- M7: toast above the dock, touch guard, elementFromPoint at 390 / 412 / 360 ---------------
    expect(guardRight === "1", `M7: toast buttons start with the 350 ms touch guard (got ${guardRight})`);
    const pe = await page.evaluate(() => getComputedStyle(document.getElementById("undoBtn")!).pointerEvents);
    expect(pe === "none", `M7: guarded undo button ignores pointers (got ${pe})`);
    await sleep(420);
    expect((await page.evaluate(() => document.getElementById("undoToast")?.dataset.guard ?? null)) === null, "M7: guard lifts after 350 ms");
    expect((await viewed(page)) === C43, "next card (#43) in view while #42 waits in the undo window");
    await dockUncovered(page, "390px");
    await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await shot(page, "undo-toast-390-light@2x.png");
    await setSkin(page, "dark");
    await shot(page, "undo-toast-390-dark@2x.png");
    await setSkin(page, "light");
    for (const [w, h] of [
      [412, 915],
      [360, 780],
      [360, 740],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await sleep(250);
      expect(await toastVisible(page), `toast still open at ${w}px`);
      await dockUncovered(page, `${w}px`);
    }
    console.log("  ✓ M7: toast above the dock; 4 dock buttons + card confirm uncovered at 390x844 / 412x915 / 360x780 / 360x740; guard 350 ms");
    // Let #42's decision go out (8 s window) so the desktop pass starts clean.
    await page.waitForSelector("#undoToast", { state: "hidden", timeout: 12_000 });
    // The bar closes when the send starts; the fake Orca hears of it a moment later. Exactly one, for good.
    for (let i = 0; i < 100 && s.sends.length === sendsBefore; i++) await sleep(50);
    expect(s.sends.length === sendsBefore + 1, `the accepted confirm sent exactly one answer (got ${s.sends.length - sendsBefore})`);
    await sleep(1000);
    expect(s.sends.length === sendsBefore + 1, `and no second one a second later (got ${s.sends.length - sendsBefore})`);

    // ---- Desktop capture + R5 (undo refreshes the queue at once) ----------------------------------
    await page.setViewportSize({ width: 1280, height: 800 });
    await sleep(300);
    expect((await viewed(page)) === C43, "desktop: #43 in view");
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3000 });
    await sleep(450);
    // Card 2 (#44) stays on screen next to the toast: its confirm pill and the dock are unobstructed.
    expect((await viewed(page)) === "orca:Lighthouse:44", "desktop: the next card (#44) is active beside the toast");
    expect((await page.textContent("[data-testid=card-confirm-btn]"))?.includes("この選択で決定"), "desktop: confirm pill visible");
    await dockUncovered(page, "1280px");
    const clipped = await page.evaluate(() => {
      const c = document.querySelector("[data-testid=card-confirm-btn]")!.getBoundingClientRect();
      const t = document.getElementById("undoToast")!.getBoundingClientRect();
      return { overlap: c.bottom > t.top, offscreen: c.bottom > innerHeight || c.top < 0 };
    });
    expect(!clipped.overlap && !clipped.offscreen, `desktop: confirm pill unclipped (${JSON.stringify(clipped)})`);
    await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    await shot(page, "undo-toast-desktop-light@2x.png");
    await sleep(500); // let any queue read triggered by the decision itself settle
    const queueRead = page.waitForRequest((r) => r.url().includes("/api/queue"), { timeout: 1500 });
    await page.locator("[data-testid=undo-btn]").click();
    await queueRead;
    expect((await viewed(page)) === C43, "R5: undo restored #43");
    console.log("  ✓ R5: undo triggers an immediate queue refresh");

    // ---- M3 (resume): queue refresh BEFORE reconciling an overdue action --------------------------
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 3000 });
    const order: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.pathname === "/api/queue" || u.pathname === "/api/decide") order.push(`${r.method()} ${u.pathname}`);
    });
    s.wait43 = false; // the bot picked #43 up while the phone was locked
    const sendsM3 = s.sends.length;
    const decided = page.waitForResponse((r) => r.url().includes("/api/decide"), { timeout: 8000 });
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 9000; // the 8 s undo window ran out while hidden
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const res = await decided;
    expect(res.status() === 409, `M3: overdue action against a gone item -> 409 (got ${res.status()})`);
    const firstQueue = order.indexOf("GET /api/queue");
    const firstDecide = order.indexOf("POST /api/decide");
    expect(firstQueue >= 0 && firstQueue < firstDecide, `M3: refresh precedes reconcile (${order.join(", ")})`);
    expect(s.sends.length === sendsM3, "M3: nothing reached Orca");
    await page.evaluate(() => {
      Date.now = () => performance.timeOrigin + performance.now();
    });
    console.log("  ✓ M3: resume refreshes the queue before reconciling; stale overdue action refused, 0 sends");
    expect(pageErrors.length === 0, `no page errors (${pageErrors.join(" | ")})`);
    await context.close();

    // ---- M4 (idle): a stale bundle reloads exactly once per server version ------------------------
    const c1 = await mobileContext(browser);
    const p1 = await c1.newPage();
    const loads1 = { n: 0 };
    p1.on("load", () => loads1.n++);
    await p1.goto(base2, { waitUntil: "load" });
    await p1.waitForFunction(() => sessionStorage.getItem("swipedeck.assetReloadFor") === "e2e-next-bundle", null, { timeout: 8000 });
    await p1.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 8000 });
    await sleep(2500);
    expect(loads1.n === 2, `M4 idle: reloaded exactly once (loads=${loads1.n})`);
    await c1.close();
    console.log("  ✓ M4 idle: stale bundle reloads once; the sessionStorage marker stops a loop");

    // ---- M4 (busy): an open drawer with a draft defers the reload until it is cleared and closed ---
    const c2 = await mobileContext(browser);
    const p2 = await c2.newPage();
    const loads2 = { n: 0 };
    p2.on("load", () => loads2.n++);
    let releaseHealth: () => void = () => {};
    const healthGate = new Promise<void>((r) => (releaseHealth = r));
    await p2.route("**/api/health", async (route) => {
      await healthGate;
      await route.continue();
    });
    await p2.route("**/api/events", (route) => route.abort());
    await p2.goto(base2, { waitUntil: "load" });
    await p2.waitForFunction(() => document.body.dataset.ready === "1");
    await p2.locator("[data-testid=dock-comment-btn]").evaluate((el) => (el as HTMLButtonElement).click());
    await p2.waitForSelector("#drawerBackdrop:not([hidden])");
    await p2.locator("[data-testid=comment-input]").fill("当番表は来週から適用してください。");
    releaseHealth();
    await p2.waitForFunction(() => document.body.dataset.reloadPending === "1", null, { timeout: 5000 });
    await sleep(1000);
    expect(loads2.n === 1, "M4 busy: no reload while the drawer holds a draft");
    expect((await p2.inputValue("[data-testid=comment-input]")) === "当番表は来週から適用してください。", "M4 busy: draft intact");
    await p2.unroute("**/api/health");
    await p2.locator("[data-testid=comment-input]").fill("");
    await p2.keyboard.press("Escape");
    await p2.waitForFunction(() => sessionStorage.getItem("swipedeck.assetReloadFor") === "e2e-next-bundle", null, { timeout: 5000 });
    await p2.waitForEvent("load", { timeout: 5000 }).catch(() => {});
    expect((loads2.n as number) === 2, `M4 busy: reloaded once everything closed (loads=${loads2.n})`);
    await c2.close();
    console.log("  ✓ M4 busy: reload deferred while a draft is open, then runs once after close");
  } finally {
    await browser?.close();
    server.stop(true);
    server2.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`Scotoma fixes E2E passed; screenshots: ${SHOTS}`);
}

if (import.meta.main) {
  runScotomaE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
