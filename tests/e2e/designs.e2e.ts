// Exercise all themes against the real synthetic-only server.
import "../isolate-data-dir";
import { chromium, type Page } from "playwright-core";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { startServer } from "../../src/server/index";
import { designs } from "../../src/client/surfaces";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless: true });
const { app, server } = startServer({ host: "127.0.0.1", port: 0, demoMode: true, liveEnabled: false,
  inboxStorePath: null, historyStorePath: null, lexiconPath: null, log: () => {} });
const url = `http://127.0.0.1:${server.port}/?design=mist`;
const errors: string[] = [];
const cardId = (page: Page) => page.locator("#card").getAttribute("data-card-id");

async function switchTo(page: Page, id: string) {
  await page.locator("#showDesign").click();
  await page.locator(`[data-design-choice="${id}"]`).click();
  await page.waitForFunction((target) => document.documentElement.dataset.design === target, id);
  await page.evaluate(() => document.fonts.ready);
}

async function run() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ja-JP" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForSelector("body[data-ready] #card");
  await page.evaluate(() => document.fonts.ready);
  const first = await cardId(page);
  assert.equal(first, "sandbox:release-93-v2");
  assert.equal(await page.locator(".card .opt-ar").first().isVisible(), true);
  assert.equal(await page.locator(".card .opt.is-selected .opt-why").isVisible(), true);
  // Regression: releasing left must continue from the finger at full
  // opacity, even as the undo toast reserves room for the next card.
  await page.waitForFunction(() => !document.getElementById("card")!.getAnimations().length);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ id: 1, x, y: 344, radiusX: 2, radiusY: 2 }],
  });
  await touch("touchStart", 300);
  for (let x = 284; x >= 140; x -= 16) await touch("touchMove", x);
  const released = await page.locator("#card").evaluate(el => ({
    height: (el as HTMLElement).offsetHeight, id: el.dataset.cardId,
    x: new DOMMatrixReadOnly(getComputedStyle(el).transform).m41,
  }));
  assert.ok(released.x < -50);
  const frames = page.evaluate(async (id) => {
    const samples = [];
    const card = document.getElementById("card")!;
    const deadline = performance.now() + 1500;
    do {
      if (card.dataset.exiting && card.dataset.cardId === id) {
        const css = getComputedStyle(card);
        samples.push({
          x: new DOMMatrixReadOnly(css.transform).m41, opacity: Number(css.opacity),
          height: card.offsetHeight, cards: document.querySelectorAll("#card").length,
          inert: document.getElementById("cardUnder")!.inert,
          duplicate: document.querySelectorAll("#cardUnder [id],#cardUnder [data-testid]").length,
          staged: document.querySelector("#cardUnder .l1-decide")?.textContent,
          reveal: Number(getComputedStyle(document.getElementById("cardUnder")!).opacity),
        });
      }
      await new Promise(requestAnimationFrame);
    } while (card.dataset.cardId === id && performance.now() < deadline);
    return samples;
  }, released.id);
  await touch("touchEnd");
  const samples = await frames;
  assert.ok(samples.length >= 2, "left exit is animated");
  let lastX = released.x;
  for (const item of samples) {
    assert.ok(item.x <= lastX + 1, "no jump back toward the centre");
    assert.equal(item.opacity, 1, "no blank frame");
    assert.equal(item.height, released.height, "undo bar does not shrink the outgoing card");
    assert.equal(item.cards, 1, "one copy of the active card");
    assert.equal(item.inert, true, "revealed choice cannot be activated early");
    assert.equal(item.duplicate, 0, "no conflicting ids while the card is passive");
    assert.ok(item.staged && item.reveal > 0, "the next question is staged before the first frame");
    lastX = item.x;
  }
  assert.ok(lastX < released.x - 30);
  assert.equal(await cardId(page), "sandbox:release-93");
  await page.locator("#undoBtn").click();
  await page.waitForFunction((id) => document.getElementById("card")?.dataset.cardId === id, first);
  assert.equal(app.sandboxLog.length, 0);
  assert.equal(await page.locator("#cardUnder > *").count(), 0, "no hidden render tree after handoff");
  console.log("  ✓ Left swipe remains visible and continuous until handoff");
  await page.getByTestId("opt-up").tap();
  await page.locator("#openNoteDock").tap();
  await page.getByTestId("comment-input").fill("下書きを保持");
  await page.locator("#drawerClose").tap();
  for (const { id } of designs) {
    if (id === "standard") continue;
    await switchTo(page, id);
    const refresh = await page.locator("#refreshQueue").boundingBox();
    const settings = await page.locator("#openSettings").boundingBox();
    assert.ok(refresh && settings && refresh.width >= 38 && refresh.x + refresh.width <= settings.x + 1,
      id + " has a visible header refresh target left of settings");
    assert.equal(await cardId(page), first);
    assert.equal(await page.getByTestId("opt-up").getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#undoToast").isVisible(), false);
    // The angled paper entrance can extend a few pixels beyond its final row.
    // Measure the settled controls, independently of the selected motion preset.
    await page.locator("#card .opt-item").evaluateAll(async rows => {
      const motion = rows.flatMap(row => row.getAnimations()).filter(a => a.effect?.getTiming().iterations !== Infinity);
      await Promise.allSettled(motion.map(a => a.finished));
    });
    const bounds = await page.evaluate(() => {
      const r = document.querySelector(".card-confirm-bar")!.getBoundingClientRect();
      const dock = document.querySelector("#dock")!.getBoundingClientRect();
      return { fits: r.bottom <= dock.top + 1, horizontal: document.documentElement.scrollWidth - window.innerWidth,
        arrows: [...document.querySelectorAll("#card .opt[data-dir]")].map(x => {
          const arrow = x.querySelector(".opt-ar svg");
          return arrow?.getClientRects().length ? arrow.textContent : null;
        }),
        rows: [...document.querySelectorAll("#card .opt[data-dir]")].every((el, i, list) =>
          !i || el.getBoundingClientRect().top >= list[i-1]!.getBoundingClientRect().bottom - 1),
      };
    });
    assert.deepEqual(bounds, { fits: true, horizontal: 0, arrows: ["→", "←", "↑", "↓"], rows: true }, id);
    await page.locator("#openNoteDock").click();
    assert.equal(await page.getByTestId("comment-input").inputValue(), "下書きを保持");
    await page.locator("#drawerClose").click();
    console.log(`  ✓ ${id} — draft, selection, fit, one row per direction`);
  }
  await switchTo(page, "mist");
  await page.locator("#openSettings").tap();
  await page.locator("#settingsOpenHistory").tap();
  await page.locator("#historyClose").tap();
  assert.ok(await page.locator("#settingsSheet").isVisible(), "Back to Settings");
  await page.locator("#settingsClose").tap();
  await page.getByTestId("evidence-toggle").tap();
  assert.match((await page.locator("#detailTitle").textContent()) ?? "", /用語/);
  assert.ok(await page.getByTestId("card-terms").isVisible());
  await page.locator("#detailClose").tap();
  await page.locator("#openQueue").tap();
  await page.locator("#queueSearch").fill("Ｄｅｓｉｇｎｂｏｔ");
  await page.keyboard.press("ArrowRight");
  assert.equal(await cardId(page), first);
  assert.equal(await page.locator("#queueItems .nav-row").count(), 2);
  await page.locator("#queueItems .nav-row").first().click();
  assert.equal(await cardId(page), "sandbox:design-103-v2");
  await page.getByTestId("card-snooze-btn").tap();
  await page.locator("#openQueue").tap();
  await page.locator('[data-scope="later"]').click();
  assert.equal(await page.locator("#queueItems .nav-row").count(), 1);
  await page.locator("#queueItems .nav-row").click();
  assert.equal(await cardId(page), "sandbox:design-103-v2");
  assert.equal(await page.locator("#headerSnoozePill").isVisible(), false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector("#queueRail #queueSearch");
  await page.locator("#toggleReader").click();
  await page.waitForSelector("#reader:not([hidden])");
  const header = await page.locator("#readerTitle").textContent();
  assert.ok(header?.includes("DesignBot"), "source matches card");
  await page.keyboard.press("j");
  const next = await cardId(page);
  assert.notEqual(next, "sandbox:design-103-v2");
  await page.keyboard.press("k");
  assert.equal(await cardId(page), "sandbox:design-103-v2");
  await page.keyboard.press("i");
  assert.equal(await page.locator("#reader").isVisible(), false);
  await page.keyboard.press("Meta+k");
  assert.ok(await page.locator("#queueSearch").evaluate(el => el === document.activeElement));
  await page.locator("#queueSearch").fill("今すぐ");
  await page.locator("#queueSearch").press("Enter");
  assert.equal(await cardId(page), first);
  await page.getByTestId("card-confirm-btn").click();
  await page.waitForSelector("#undoToast");
  await page.waitForFunction(() => document.querySelector("#card")?.getAttribute("data-card-id") === "sandbox:release-93");
  await page.getByTestId("opt-left").click();
  await page.getByTestId("card-confirm-btn").click();
  await page.waitForSelector("#pendingMore:not([hidden])");
  await page.locator("#pendingMore").click();
  await page.waitForSelector("#pendingDialog[open]");
  assert.equal(await page.locator("#pendingItems .pending-row").count(), 2);
  await page.locator("#pendingItems button").first().click();
  assert.equal(await cardId(page), first);
  await page.locator("#pendingItems button").click();
  await page.waitForSelector("#pendingDialog", { state: "hidden" });
  assert.equal(await page.locator("#qCount").textContent(), "8");
  assert.equal(app.sandboxLog.length, 0, "nothing was dispatched");
  assert.deepEqual(errors, []);
  console.log("  ✓ Details, keyboard search, resize, single restore and out-of-order undo without delivery");
  await page.close();
}
async function refreshFeedback() {
  const page = await browser.newPage({ viewport: {width: 393, height: 852}, isMobile:true, hasTouch:true, serviceWorkers:"block" });
  page.setDefaultTimeout(6500);
  const refresh = page.getByTestId("refresh-queue-btn");
  const indicator = refresh.locator("svg");
  const idle = () => page.waitForFunction(() => !document.getElementById("refreshQueue")!.hasAttribute("aria-busy"));
  for (const theme of ["standard","mist"]) {
    await page.goto(url.replace("=mist","="+theme));
    await page.waitForSelector("body[data-ready] #card");
    await idle();
    const request = page.waitForResponse(r=>new URL(r.url()).pathname==="/api/queue");
    await refresh.tap();
    await request; await idle();
    assert.ok(await refresh.isEnabled(), "network and visual completion are independent");
    await page.waitForFunction(()=>{
      const svg=document.querySelector("#refreshQueue svg")!;
      return Math.abs(new DOMMatrix(getComputedStyle(svg).transform).b)>.08;
    });
    await page.waitForFunction(()=>!document.querySelector("#refreshQueue svg")!.getAnimations().length);
    assert.equal(await indicator.evaluate(el=>getComputedStyle(el).transform), "none");
  }
  // Long fetches keep turning, and a second tap cannot schedule a duplicate.
  let resume!:()=>void;
  const gate = new Promise<void>(resolve=>{resume=resolve;});
  let count=0;
  await page.route("**/api/queue*",async route=>{count++;await gate;await route.continue();});
  await refresh.tap();
  await page.waitForSelector('#refreshQueue[disabled][aria-busy="true"]');
  await page.waitForTimeout(1000);
  await refresh.evaluate(el=>(el as HTMLButtonElement).click());
  assert.equal(count,1);
  assert.ok(await indicator.evaluate(el=>el.getAnimations().some(a=>a.playState==="running")));
  resume();await idle();
  await page.waitForFunction(()=>!document.querySelector("#refreshQueue svg")!.getAnimations().length);
  await page.emulateMedia({reducedMotion:"reduce"});
  await refresh.tap();await idle();
  assert.equal(await indicator.evaluate(el=>el.getAnimations().length),0);
  assert.equal(await cardId(page),"sandbox:release-93-v2");
  await page.close();
  console.log("  ✓ Manual refresh finishes its turn on fast replies, persists on slow replies and respects reduced motion");
}
try { await run(); await refreshFeedback(); } finally { await browser.close(); server.stop(true); }
