// An unread reply must not keep the browser busy (#568).
//   U1  8-Bit, Terminal: fewer than 10 style recalculations a second while the dot blinks (was 60)
//   U2  8-Bit, Terminal: the ring sits 1px around the dot and runs through the same four frames
//   U3  reduced motion: no blinking, and no ring
// Real Chrome + real server; the unread reply is synthetic.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, type BrowserContextOptions, type Page } from "playwright-core";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { ChatUnreadSummary } from "../../src/shared/chat-unread";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c) => c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");

const CHANNEL = "c".repeat(32);
const at = Date.now() - 60_000;
const unread: ChatUnreadSummary = {
  ok: true, totalUnread: 1, latest: { agent: "StudioBot", channelKey: CHANNEL, at },
  byAgent: { StudioBot: { unreadCount: 1, unreadChannels: [CHANNEL], latestChannelKey: CHANNEL, latestAt: at } },
  byChannel: { [CHANNEL]: { unreadCount: 1, latestAt: at } },
};

const { server, app } = startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false, inboxToken: randomUUID(),
  inboxStorePath: null, notifySettingsPath: null, historyStorePath: null, lexiconPath: null, demoShareEnabled: false,
  publicUrl: null, allowedHosts: buildAllowedHosts(""), mediaPolicy: buildMediaPolicy({ roots: [] }), log: () => {},
});
const browser = await chromium.launch({ executablePath, headless: true });
const failures: string[] = [];
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(err as Error).message.split("\n").slice(0, 14).join(" ")}`);
  }
}
async function open(design: string, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, locale: "ja-JP", serviceWorkers: "block", ...options });
  const page = await context.newPage();
  await page.route("**/api/agent/unread*", (r) => r.fulfill({ json: unread }));
  await page.goto(`${server.url.origin}/?theme=${design}`, { waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.locator('.dock-chat[data-unread="true"] [data-testid="dock-chat-unread-dot"]').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.design), design);
  return page;
}
/** The ring, on the dot or on the wrap around it: its box against the dot's, and what it shows at `time`. */
const ring = (page: Page, time: number | null) => page.evaluate((t) => {
  const dot = document.querySelector<HTMLElement>('[data-testid="dock-chat-unread-dot"]')!;
  const animations = document.getAnimations().filter((a) => /^unread-dot/.test((a as CSSAnimation).animationName ?? ""));
  if (t !== null) for (const a of animations) { a.pause(); a.currentTime = t; }
  const dotStyle = getComputedStyle(dot);
  const onDot = getComputedStyle(dot, "::after").content !== "none";
  const cs = getComputedStyle(onDot ? dot : dot.closest(".dock-chat-ico-wrap")!, "::after");
  const px = (v: string) => parseFloat(v);
  return {
    inset: [px(cs.top) - (onDot ? 0 : px(dotStyle.top)), px(cs.right) - (onDot ? 0 : px(dotStyle.right))],
    grown: [px(cs.width) - dot.offsetWidth, px(cs.height) - dot.offsetHeight],
    scale: cs.transform === "none" ? 1 : Number(cs.transform.slice(7).split(",")[0]),
    seen: Math.round(Number(cs.opacity) * (onDot ? Number(dotStyle.opacity) : 1) * 1000) / 1000,
    animations: animations.length,
  };
}, time);

try {
  await Promise.all(["eight", "terminal"].map(async (design) => {
    const page = await open(design);
    await check(`U1 ${design} stays quiet while a reply is unread`, async () => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const count = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "RecalcStyleCount")!.value;
      await page.waitForTimeout(1500);
      const rates: number[] = [];
      for (let i = 0; i < 2; i++) {
        const from = await count();
        const since = performance.now();
        await page.waitForTimeout(2200);
        rates.push(((await count()) - from) / ((performance.now() - since) / 1000));
      }
      const said = rates.map((r) => r.toFixed(1)).join(" / ") + " style recalculations a second";
      console.log(`     ${design}: ${said}`);
      assert.ok(Math.min(...rates) < 10, said);
    });
    await check(`U2 ${design} shows the ring around the dot`, async () => {
      const frames: Awaited<ReturnType<typeof ring>>[] = [];
      for (const t of [10, 285, 560, 835]) frames.push(await ring(page, t));
      const full = frames[0]!.seen;
      assert.deepEqual([frames[0]!.inset, frames[0]!.grown], [[-1, -1], [2, 2]]);
      assert.deepEqual(frames.map((f) => f.scale), [1.35, 1.4, 1.45, 1.225]);
      assert.ok(full > 0.3, `the first frame shows ${full}`);
      assert.deepEqual(frames.map((f) => f.seen), [full, Math.round(full * 350) / 1000, 0, 0.35]);
    });
    await page.context().close();
    await check(`U3 ${design} holds still under reduced motion`, async () => {
      const still = await open(design, { reducedMotion: "reduce" });
      const r = await ring(still, null);
      assert.deepEqual([r.animations, r.seen], [0, 0]);
      await still.context().close();
    });
  }));
} finally {
  await browser.close();
  app.inbox?.dispose();
  void server.stop(true);
}
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nunread dot cost: all passed");
