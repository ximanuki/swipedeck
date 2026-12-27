// Real touch sequences on the live deck. Only the Orca runner is a fixture.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { UNDO_WINDOW_MS } from "../../src/client/undo";
import { centerOf, chromePath, CONFIRM, type Rig, seenBy, withRig } from "./double-press.e2e";

const phone = { width: 390, height: 844 };
const small = { width: 360, height: 800 };
const themes = ["carbon", "light", "dark", "eight", "terminal"] as const;
const only = new RegExp(process.env.SWIPEDECK_ONLY || ".");
type Theme = typeof themes[number];
type Point = { x: number; y: number };
type Live = Rig & { posts: number[] };
// Each cold case must be the first context of a fresh browser. Keep its Playwright driver
// local to that process too, so browser shutdown cannot interfere with the next locale.
const locales = ["ja-JP", "en-US"];
const locale = locales.find(value => process.argv.includes("--locale=" + value));
if (!locale) {
  for (const value of locales) {
    const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2), "--locale=" + value],
      { stdout: "inherit", stderr: "inherit" });
    const code = await child.exited;
    if (code !== 0) process.exit(code);
  }
  process.exit(0);
}
const tmp = mkdtempSync(join(tmpdir(), "mobile-touch-"));
const bar = "#undoToast:not([hidden])[data-mode=live]";
const card = (n: number) => `[data-testid=deck-card][data-card-id$=":${n}"]`;
const tap = (page: Page, p: Point) => page.touchscreen.tap(p.x, p.y);
const waitFor = (page: Page, selector: string) => page.locator(selector).waitFor({ timeout: 3000 });

async function live(browser: Browser, locale: string, name: string, run: (rig: Live) => Promise<unknown>,
  size = phone, theme: Theme = "carbon") {
  if (name !== "cold Undo" && !only.test([locale, size.width, theme, name].join(" "))) return;
  const query = theme === "light" || theme === "dark" ? "?scheme=ink&mode=" + theme : "?theme=" + theme;
  await withRig(browser, tmp, true, false, async (rig) => {
    const { page, sends, errors } = rig;
    const posts: number[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && ["/api/decide", "/api/comment"].includes(new URL(req.url()).pathname))
        posts.push(req.postDataJSON().itemNumber);
    });
    await waitFor(page, card(51));
    assert.equal(await page.evaluate(() => document.documentElement.lang), locale.slice(0, 2));
    const result = await run({ ...rig, posts });
    assert.deepEqual(errors, []);
    assert.equal(posts.length, sends.length);
    console.log("PASS", locale, size.width, theme, name, JSON.stringify({ result, posts, sends: sends.length }));
  }, size, locale, query);
}

// Resolve CSS colors (including color-mix), retaining fractional alpha when compositing layers.
function measure() {
  const toast = document.getElementById("undoToast")!;
  const buttons = ["undoBtn", "sendNowBtn"].map((id) => {
    const b = document.getElementById(id)!;
    const { x, y, width, height } = b.getBoundingClientRect();
    let hit = 0;
    while (hit + 0.5 < height && b.contains(document.elementFromPoint(x + width / 2, y + hit + 0.5))) hit++;
    const style = getComputedStyle(b);
    return { id, width, height, hit, radius: style.borderRadius, highlight: style.getPropertyValue("-webkit-tap-highlight-color") };
  });

  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const color = (css: string) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return { rgb: [r!, g!, b!], alpha: a! / 255 };
  };
  const over = (fg: number[], bg: number[], a: number) => fg.map((c, i) => c * a + bg[i]! * (1 - a));
  const luminance = (rgb: number[]) => rgb.reduce((sum, x, i) => {
    const c = x / 255;
    return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  }, 0);
  const ratios = [];
  for (const el of document.querySelectorAll<HTMLElement>("#app *")) {
    if (!el.textContent?.trim() || el.childElementCount || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) continue;
    const style = getComputedStyle(el);
    if (style.fontSize === "0px") continue;
    let bg = [255, 255, 255], opacity = 1;
    const layers = [];
    for (let p: HTMLElement | null = el; p; p = p.parentElement) layers.unshift(getComputedStyle(p));
    for (const layer of layers) {
      const c = color(layer.backgroundColor);
      opacity *= Number(layer.opacity);
      bg = over(c.rgb, bg, c.alpha * opacity);
    }
    const ink = color(style.color);
    const a = luminance(over(ink.rgb, bg, opacity * ink.alpha));
    const b = luminance(bg);
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    ratios.push({ toast: toast.contains(el), id: el.id || el.className || el.tagName, ratio });
  }
  ratios.sort((a, b) => a.ratio - b.ratio);
  const root = document.documentElement;
  return { buttons, radius: getComputedStyle(toast).borderRadius, overflow: root.scrollWidth - innerWidth,
    theme: root.dataset.design || root.dataset.mode, pageMin: ratios.find(r => !r.toast), toastMin: ratios.find(r => r.toast) };
}

async function layout({ page }: Live, theme: Theme) {
  await tap(page, await centerOf(page, CONFIRM));
  await waitFor(page, bar);
  const entrance = await page.locator(bar).evaluate(el => ({
    transform: getComputedStyle(el).transform,
    frames: el.getAnimations().flatMap(a => (a.effect as KeyframeEffect).getKeyframes().map(f => f.transform ?? "none")),
    actions: [...el.querySelectorAll<HTMLButtonElement>(".ut-actions button")].map(b => {
      const r = b.getBoundingClientRect();
      return { id: b.id, disabled: b.disabled, hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.id };
    }),
  }));
  await waitFor(page, card(52));
  await page.evaluate(() => document.fonts.ready);
  await Bun.sleep(700);
  const m = await page.evaluate(measure);
  const info = JSON.stringify({ ...m, entrance });
  assert.equal(m.theme, theme, info);
  assert.equal(m.overflow, 0, info);
  assert.equal(entrance.transform, "none", info);
  assert(entrance.frames.length && entrance.frames.every(f => f === "none"), info);
  assert(entrance.actions.every(a => a.hit === a.id), info);
  for (const b of m.buttons) {
    assert(b.width >= 44 && b.height >= 44 && b.hit >= 44, info);
    assert.equal(b.highlight, "rgba(0, 0, 0, 0)", info);
    if (theme === "eight" || theme === "terminal") assert(b.radius === "0px" && m.radius === "0px", info);
  }
  const dark = theme === "carbon" || theme === "dark";
  assert(m.pageMin && m.pageMin.ratio >= (dark ? 7 : 4.5), info);
  assert(m.toastMin && m.toastMin.ratio >= (dark ? 10.5 : 4.5), info);
  return { ...m, entrance };
}

async function confirm({ page }: Live, n = 51) {
  await tap(page, await centerOf(page, CONFIRM));
  await waitFor(page, bar);
  await waitFor(page, card(n + 1));
  assert.match(await page.locator("#undoLabel b").innerText(), new RegExp("#" + n + "$"));
}

async function restored(page: Page) {
  await waitFor(page, card(51));
  assert(await page.locator("#undoToast").isHidden());
  assert.equal(await page.locator("#undoToast").getAttribute("data-pending-id"), null);
}

async function beginSwipe({ cdp }: Live) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 90, y: 400 }] });
  for (let x = 120; x <= 300; x += 30)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: 400 }] });
}

async function undo(rig: Live, swipe = false) {
  const { page, cdp, posts } = rig;
  if (swipe) {
    await beginSwipe(rig);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await waitFor(page, bar);
    assert(await page.locator("#undoBtn").isEnabled());
    assert(await page.locator("#pendingMore").isDisabled());
  } else await confirm(rig);
  const points = { undoBtn: await centerOf(page, "#undoBtn"), sendNowBtn: await centerOf(page, "#sendNowBtn") };
  const first = await seenBy(page);
  const elapsed = await page.evaluate(() => performance.now()) - first.ups[0]!;
  await Bun.sleep(Math.max(0, 430 - elapsed));
  await tap(page, points.undoBtn);
  await restored(page);
  const seen = await seenBy(page);
  assert.equal(seen.presses[1]?.on, "undoBtn");
  const opened = seen.decided[0]!, down = seen.presses[1]!.at;
  assert(down >= opened && down - seen.ups[0]! >= 350);
  assert.deepEqual(posts, []);
  return { points, afterOpen: down - opened, afterRelease: down - seen.ups[0]! };
}

async function followUndo(rig: Live, gap: number) {
  const { page, posts } = rig;
  await confirm(rig);
  await Bun.sleep(450);
  const at = await centerOf(page, "#undoBtn");
  await tap(page, at);
  const elapsed = await page.evaluate(() => performance.now()) - (await seenBy(page)).ups[1]!;
  await Bun.sleep(Math.max(0, gap - elapsed));
  const target = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.dataset.testid, at);
  assert.equal(target, "card-confirm-btn");
  await tap(page, at);
  await Bun.sleep(400);
  const seen = await seenBy(page);
  const actual = seen.presses[2]!.at - seen.ups[1]!;
  assert(Math.abs(actual - gap) < 30 && (actual <= 280) === (gap <= 250), JSON.stringify(seen));
  if (gap <= 250) await restored(page);
  else {
    await waitFor(page, bar);
    await waitFor(page, card(52));
    assert.equal(seen.decided.length, 2);
  }
  assert.deepEqual(posts, []);
  return { actual, blocked: gap <= 250 };
}

async function send(rig: Live) {
  const { page, posts } = rig;
  await confirm(rig);
  const at = await centerOf(page, "#sendNowBtn");
  const elapsed = await page.evaluate(() => performance.now()) - (await seenBy(page)).ups[0]!;
  await Bun.sleep(Math.max(0, 800 - elapsed));
  const response = page.waitForResponse(r => r.url().endsWith("/api/decide"), { timeout: 3000 });
  await tap(page, at);
  assert.equal((await response).status(), 200);
  assert.deepEqual(posts, [51]);
  const seen = await seenBy(page);
  return { afterRelease: seen.presses[1]!.at - seen.ups[0]! };
}

async function multiple(rig: Live, sendNow: boolean) {
  const { page, posts } = rig;
  await confirm(rig);
  await Bun.sleep(650);
  await confirm(rig, 52);
  await waitFor(page, "#pendingMore:enabled");
  const at = await centerOf(page, sendNow ? "#sendNowBtn" : "#undoBtn");
  await tap(page, at);
  await Bun.sleep(150);
  if (!sendNow) await waitFor(page, card(52));
  assert.match(await page.locator("#undoLabel b").innerText(), /#51$/);
  await tap(page, at);
  await Bun.sleep(350);
  if (sendNow) {
    assert.deepEqual(posts, [52]);
    assert.match(await page.locator("#undoLabel b").innerText(), /#51$/);
    await tap(page, await centerOf(page, "#undoBtn"));
  }
  await restored(page);
  await Bun.sleep(UNDO_WINDOW_MS);
  assert.deepEqual(posts, sendNow ? [52] : []);
  const seen = await seenBy(page);
  assert(seen.presses[3]!.at - seen.ups[2]! < 280, JSON.stringify(seen));
  return { checkedPastDeadlines: true, gap: seen.presses[3]!.at - seen.ups[2]! };
}

async function stillPending({ page, posts }: Live) {
  await waitFor(page, card(52));
  await waitFor(page, bar);
  assert.match(await page.locator("#undoLabel b").innerText(), /#51$/);
  assert.deepEqual(posts, []);
}

async function farConfirm(page: Page, at: Point) {
  // On narrow decks the left edge of Confirm may still be within 48 px of Undo.
  return page.locator(CONFIRM).evaluate((el, target) => {
    const box = el.getBoundingClientRect();
    const x = target.x < box.x + box.width / 2 ? box.right - 16 : box.left + 16;
    return { x, y: box.y + box.height / 2 };
  }, at);
}

async function triple(rig: Live, at: Point, action: string, times: [number, number], far = false) {
  const { page } = rig;
  const first = far ? await farConfirm(page, at) : at;
  const distance = Math.hypot(first.x - at.x, first.y - at.y);
  if (far) assert(distance > 48);
  await tap(page, first);
  const start = (await seenBy(page)).presses[0]!.at;
  for (const time of times) {
    const elapsed = await page.evaluate(() => performance.now()) - start;
    await Bun.sleep(Math.max(0, time - elapsed));
    await tap(page, at);
  }
  await Bun.sleep(450);
  const seen = await seenBy(page);
  const actual = seen.presses.slice(1).map((p, i) => p.at - seen.presses[i]!.at);
  assert.deepEqual(seen.presses.map(p => p.on), ["", action, action]);
  assert(seen.presses.slice(1).every((p, i) => Math.abs(p.at - start - times[i]!) < 25), JSON.stringify(seen));
  const second = seen.presses[1]!.at;
  assert(second >= seen.decided[0]! && second - seen.ups[0]! < 350 && second < seen.barReady, JSON.stringify(seen));
  const third = seen.presses[2]!.at;
  const afterRelease = third - seen.ups[0]!;
  assert(afterRelease >= 350 && third >= seen.barReady, JSON.stringify(seen));
  assert.equal(seen.decided.length, 1);
  await stillPending(rig);
  return { actual, distance, afterRelease, targets: seen.presses.map(p => p.on) };
}

// Give the guard a fresh page clock, independent of the time Chrome took to load the deck.
async function earlyAction({ page, posts }: Live, at: Point, action: string) {
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start + 25);
  await tap(page, at);
  await page.clock.runFor(360);
  assert(await page.locator("#" + action).isEnabled());
  const response = action === "sendNowBtn" ? page.waitForResponse(r => r.url().endsWith("/api/decide"), { timeout: 3000 }) : null;
  await tap(page, at);
  await page.clock.resume();
  const seen = await seenBy(page);
  const down = seen.presses[1]!.at;
  const afterRelease = down - seen.clicks[0]!;
  assert.equal(seen.presses[1]!.on, action);
  assert(down < 400 && down >= seen.decided[0]! && afterRelease >= 350, JSON.stringify(seen));
  if (action === "undoBtn") {
    await restored(page);
    assert.deepEqual(posts, []);
  } else {
    assert.equal((await response!).status(), 200);
    assert.deepEqual(posts, [51]);
  }
  return { down, afterRelease };
}

// Dispatch without waiting for Chrome to acknowledge each event. Awaiting the first touchEnd
// here would put the second finger down only after the page was responsive again.
async function queued(rig: Live, at: Point, action: string, before: boolean, gaps: number[], far = false) {
  const { page, cdp } = rig;
  const first = far ? await farConfirm(page, at) : at;
  const distance = Math.hypot(first.x - at.x, first.y - at.y);
  if (far) assert(distance > 48, JSON.stringify({ first, at, distance }));
  const freeze = gaps[0]! >= 350 ? 700 : 550;
  const inside = await page.locator(CONFIRM).evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at);
  assert(inside, "the future action must overlap Confirm " + JSON.stringify(at));
  const blocked = page.waitForEvent("console", { predicate: m => m.text() === "freezing", timeout: 3000 });
  const stall = page.evaluate(({ before, freeze }) => {
    const spin = () => {
      const end = performance.now() + freeze;
      console.log("freezing");
      while (performance.now() < end) { /* block the main thread, not the CDP client */ }
    };
    if (before) spin();
    else window.addEventListener("click", spin, { capture: true, once: true });
  }, { before, freeze });
  if (before) await blocked;
  else await stall;
  const touches = [];
  for (const delay of [0, ...gaps]) {
    if (delay) await Bun.sleep(delay);
    touches.push(cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [delay ? at : first] }));
    await Bun.sleep(12);
    touches.push(cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }));
  }
  await Promise.all([stall, blocked, ...touches]);
  await Bun.sleep(450);
  const seen = await seenBy(page);
  const opened = seen.decided[0]!;
  assert.equal(seen.presses.length, gaps.length + 1, JSON.stringify(seen));
  const actual = seen.presses.slice(1).map((p, i) => p.at - seen.ups[i]!);
  assert(actual.every((x, i) => Math.abs(x - gaps[i]!) < 25), JSON.stringify(seen));
  assert(seen.presses.every(p => p.at < opened), JSON.stringify(seen));
  assert.equal(seen.decided.length, 1, JSON.stringify(seen));
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, at), action);
  if (far) {
    assert.equal(seen.clickTargets[0], "card-confirm-btn");
    assert.equal(before ? seen.clickTargets[1] : seen.presses[1]!.on, action);
  }
  await stillPending(rig);
  return { actual, distance, beforeOpen: opened - seen.presses.at(-1)!.at, targets: seen.presses.map(p => p.on), clicks: seen.clickTargets };
}

// Removing hidden is only a DOM change. Signal the first completed frame to the driver
// without waiting for a second frame, a fixed grace period or the application's guard.
async function watchFirstFrame(page: Page, stall?: "MO" | "rAF") {
  await page.evaluate(phase => {
    const toast = document.getElementById("undoToast")!;
    const freeze = () => {
      const start = performance.mark("stall-start").startTime;
      while (performance.now() < start + 750) { /* the CDP driver keeps sending touches */ }
      performance.mark("stall-end");
    };
    const observer = new MutationObserver(() => {
      if (toast.hidden || !toast.getBoundingClientRect().width) return;
      observer.disconnect();
      if (phase === "MO") freeze();
      requestAnimationFrame(() => {
        if (phase === "rAF") freeze();
        setTimeout(() => console.log("bar painted", performance.now()), 0);
      });
    });
    observer.observe(toast, { attributes: true, attributeFilter: ["hidden"] });
  }, stall);
  const painted = page.waitForEvent("console", { predicate: m => m.text().startsWith("bar painted "), timeout: 3000 })
    .then(m => Number(m.text().split(" ").at(-1)));
  return { painted };
}

async function immediateSwipe(rig: Live, at: Point, action: string) {
  const { page, cdp, posts } = rig;
  const { painted } = await watchFirstFrame(page);
  await beginSwipe(rig);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const frame = await painted;
  const sent = action === "sendNowBtn" ? page.waitForResponse(r => r.url().endsWith("/api/decide"), { timeout: 3000 }) : null;
  await tap(page, at);
  const seen = await seenBy(page);
  const afterOpen = seen.presses[1]!.at - seen.decided[0]!;
  assert.equal(seen.presses[1]!.on, action);
  const afterFrame = seen.presses[1]!.at - frame;
  assert(afterFrame >= 0 && afterOpen < 350, JSON.stringify(seen));
  assert.equal(seen.presses.length, 2);
  assert.equal(seen.clickTargets.at(-1), action);
  if (sent) {
    assert.equal((await sent).status(), 200);
    assert.deepEqual(posts, [51]);
  } else {
    await restored(page);
    assert.deepEqual(posts, []);
  }
  return { afterOpen, afterFrame };
}

// Send real touches while the renderer is stuck in release capture, layout or the first frame.
async function stalled(rig: Live, at: Point, action: string,
  scenario: "swipe" | "elsewhere" | "confirm series" | "swipe series", gap: number, phase?: "MO" | "rAF") {
  const { page, cdp } = rig;
  const swipe = scenario === "swipe" || scenario === "swipe series";
  const series = scenario === "confirm series" || scenario === "swipe series";
  const first = swipe ? null : await farConfirm(page, at);
  const distance = first && Math.hypot(first.x - at.x, first.y - at.y);
  if (distance !== null) assert(distance > 48);
  const frame = phase && await watchFirstFrame(page, phase);
  if (!phase) await page.evaluate(type => window.addEventListener(type, () => {
    const end = performance.now() + 750;
    while (performance.now() < end) { /* stall only the page */ }
  }, { capture: true, once: true }), swipe ? "pointerup" : "click");
  const touches = [];
  if (first) {
    touches.push(cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] }));
    await Bun.sleep(12);
  } else await beginSwipe(rig);
  touches.push(cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }));
  const start = performance.now();
  const taps = [{ time: gap, point: at }];
  if (scenario === "elsewhere") taps.unshift(phase
    ? { time: 115, point: { x: 177, y: 219 } }
    : { time: 200, point: { x: 195, y: 120 } });
  if (series) taps.push({ time: gap + 300, point: at });
  for (const { time, point } of taps) {
    await Bun.sleep(Math.max(0, start + time - performance.now()));
    touches.push(cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] }));
    await Bun.sleep(12);
    touches.push(cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }));
  }
  await Promise.all(touches);
  await Bun.sleep(450);
  const seen = await seenBy(page);
  const info = JSON.stringify(seen);
  assert.equal(seen.decided.length, 1, info);
  const opened = seen.decided[0]!;
  const later = seen.presses.slice(1);
  const targets = later.map(p => p.on);
  const actual = later.map(p => p.at - seen.ups[0]!);
  assert.deepEqual(targets, scenario === "elsewhere" ? ["", action] : series ? [action, action] : [action], info);
  assert(actual.every((ms, i) => Math.abs(ms - taps[i]!.time) < 25), info);
  const relativeToOpen = later.map(p => p.at - opened);
  if (frame) {
    const painted = await frame.painted;
    const { start, end } = await page.evaluate(() => ({
      start: performance.getEntriesByName("stall-start")[0]!.startTime,
      end: performance.getEntriesByName("stall-end")[0]!.startTime,
    }));
    assert(start >= opened && end >= start + 750 && painted >= end, info);
    assert(later.every(p => p.at >= start && p.at < end), info);
    assert(seen.ups.at(-1)! < end, info);
    await stillPending(rig);
    return { actual, relativeToOpen, targets, stall: end - start, beforePaint: painted - later.at(-1)!.at };
  }
  assert(relativeToOpen[0]! < 0, info);
  if (series) {
    assert(relativeToOpen[1]! >= 0 && relativeToOpen[1]! <= 300, info);
    assert(Math.abs(later[1]!.at - later[0]!.at - 300) < 25, info);
  } else assert(relativeToOpen.at(-1)! < 0, info);
  await stillPending(rig);
  return { actual, relativeToOpen, distance, targets };
}

async function straddle(rig: Live, action: string, target: Point, overlap: boolean) {
  const { page, cdp } = rig;
  await page.locator("#openNoteDock").tap();
  await waitFor(page, "#drawerBackdrop:not([hidden])");
  await page.locator("#commentInput").fill("See attachment");
  await page.locator("#commentAttachInput").setInputFiles({
    name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("attachment"),
  });
  await waitFor(page, "#commentSend:enabled");
  const send = page.locator("#commentSend");
  await send.tap({ trial: true });
  // In landscape the upper edge of Comment Send overlaps both future actions.
  const box = (await send.boundingBox())!;
  const at = overlap ? { x: action === "undoBtn" ? 520 : 596, y: box.y + 4 } : target;
  const first = overlap ? at : await centerOf(page, "#commentSend");
  const { painted } = await watchFirstFrame(page);
  const check = page.waitForRequest(r => r.method() === "HEAD" && r.url().includes("/api/comment/attachment/"), { timeout: 3000 });
  await page.route("**/api/comment/attachment/*", async route => {
    if (route.request().method() === "HEAD") await Bun.sleep(650);
    await route.continue();
  });
  await tap(page, first);
  await check;
  await Bun.sleep(550);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  const frame = await painted;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const seen = await seenBy(page);
  const info = JSON.stringify(seen);
  assert.equal(seen.decided.length, 1, info);
  const opened = seen.decided[0]!;
  const down = seen.presses.at(-1)!.at, up = seen.ups.at(-1)!;
  assert.deepEqual(seen.clickTargets.slice(-2), ["commentSend", action], info);
  assert(down < opened && up >= frame && seen.clicks.at(-1)! >= frame, info);
  assert(opened - seen.clicks.at(-2)! >= 600, info);
  await stillPending(rig);
  return { at, overlap, downToOpen: opened - down, upAfterFrame: up - frame, clicks: seen.clickTargets.slice(-2) };
}

async function verify(browser: Browser, locale: string) {
  let targets!: Awaited<ReturnType<typeof undo>>["points"];
  await live(browser, locale, "cold Undo", async rig => {
    const cold = await undo(rig);
    targets = cold.points;
    return cold;
  });
  for (const action of ["undoBtn", "sendNowBtn"] as const) {
    const at = targets[action];
    const trials = action === "undoBtn" ? 10 : 1;
    for (let trial = 1; trial <= trials; trial++)
      await live(browser, locale, action + " immediate swipe " + trial, rig => immediateSwipe(rig, at, action));
    for (const phase of ["MO", "rAF"] as const) for (const scenario of ["swipe", "elsewhere"] as const)
      for (const gap of [250, 450])
        await live(browser, locale, `${action} pre-paint ${phase} ${scenario} ${gap}`,
          rig => stalled(rig, at, action, scenario, gap, phase));
    for (const size of [phone, { width: 740, height: 360 }])
      await live(browser, locale, action + " attachment straddle", rig => straddle(rig, action, at, size !== phone), size);
    for (const gap of [250, 450])
      await live(browser, locale, `${action} stalled swipe ${gap}`, rig => stalled(rig, at, action, "swipe", gap));
    await live(browser, locale, action + " stalled elsewhere", rig => stalled(rig, at, action, "elsewhere", 400));
    for (const scenario of ["confirm series", "swipe series"] as const)
      await live(browser, locale, action + " stalled " + scenario, rig => stalled(rig, at, action, scenario, 570));
    await live(browser, locale, action + " far triple", rig => triple(rig, at, action, [200, 380], true));
    await live(browser, locale, action + " early action", rig => earlyAction(rig, at, action));
    for (const gap of [200, 250])
      await live(browser, locale, `${action} triple ${gap}`, rig => triple(rig, at, action, [gap, 2 * gap]));
    for (const before of [true, false]) {
      const phase = before ? "before" : "during";
      for (const gap of [200, 360, 480, 600])
        await live(browser, locale, `${action} far ${phase} ${gap}`, rig => queued(rig, at, action, before, [gap], true));
      for (const taps of [[120], [250], [130, 160]]) {
        await live(browser, locale, `${action} freeze ${phase} ${taps}`,
          rig => queued(rig, at, action, before, taps));
      }
      for (const gap of [360, 420, 480, 540, 600])
        await live(browser, locale, `${action} pre-toast ${phase} ${gap}`, rig => queued(rig, at, action, before, [gap]));
    }
  }
  await live(browser, locale, "warm Undo", rig => undo(rig));
  await live(browser, locale, "late first click / Undo", async rig => {
    await rig.page.evaluate(() => window.addEventListener("click", () => {
      const end = performance.now() + 400;
      while (performance.now() < end) { /* the guard must already have expired when the toast opens */ }
    }, { capture: true, once: true }));
    const result = await undo(rig);
    assert(result.afterOpen < 350 && result.afterRelease >= 400);
    return result;
  });
  await live(browser, locale, "swipe Undo", rig => undo(rig, true));
  for (const gap of [80, 120, 150, 190, 250, 300, 350])
    await live(browser, locale, "after Undo " + gap, rig => followUndo(rig, gap));
  await live(browser, locale, "Send Now", send);
  await live(browser, locale, "two pending / Undo twice", rig => multiple(rig, false));
  await live(browser, locale, "two pending / Send twice", rig => multiple(rig, true));
  for (const size of [phone, small]) for (const theme of themes)
    await live(browser, locale, "layout", rig => layout(rig, theme), size, theme);
}

try {
  const browser = await chromium.launch({ executablePath: chromePath(), args: ["--disable-gpu"] });
  try { await verify(browser, locale); } finally { await browser.close(); }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
