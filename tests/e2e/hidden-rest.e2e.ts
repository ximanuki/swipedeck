// A hidden page that has no way to show an arrival leaves its lists alone (#568).
//   R1  like the Android app (no notifications, no icon badge): nothing is fetched while hidden, coming
//       back reads the question list once and stays silent, and the next arrival sounds again
//   R2  notifications allowed: a hidden page still fetches and still notifies
//   R3  a browser with an icon badge: the number still follows while hidden
//   R4  coming back and answering at once, while the list is still on its way: the answered-elsewhere
//       card takes no answer, the next card gets none either, and each card moves once
// Real Chrome + real server with a synthetic inbox.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c) => c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");

const tmp = mkdtempSync(join(tmpdir(), "sd-hidden-rest-"));
const LISTS = ["/api/queue", "/api/agent/unread", "/api/summary"];
type Look = "app" | "notify" | "badge";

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

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });

async function open(look: Look, titles: string[]) {
  const { app, server } = startServer({
    host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false, ssePollMs: 200,
    inboxToken: randomUUID(), inboxStorePath: null, notifySettingsPath: null, historyStorePath: null, lexiconPath: null,
    demoShareEnabled: false, publicUrl: null, allowedHosts: buildAllowedHosts(""), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }), log: () => {},
  });
  const ask = (title: string): string => app.inbox!.create({
    agent: "Forge", title, session: "rest", question: title, stopped: "確認を待っています。",
    options: [{ label: "進める", effect: "そのまま続けます。" }, { label: "止める", effect: "ここで止めます。" }],
  }).ask.id;
  const ids = titles.map(ask);
  const origin = server.url.origin;
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: "ja-JP" });
  if (look === "notify") await context.grantPermissions(["notifications"], { origin });
  await context.addInitScript((kind) => {
    const w = window as unknown as { __hidden: boolean; __sounds: number; __badges: number[]; __moves: string[]; Notification?: unknown };
    w.__hidden = false;
    w.__sounds = 0;
    w.__badges = [];
    w.__moves = [];
    localStorage.setItem("swipedeck.notify", "1");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (w.__hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => w.__hidden });
    document.addEventListener("swipedeck:arrival-sound", () => { w.__sounds += 1; });
    const proto = Navigator.prototype as unknown as Record<string, unknown>;
    delete proto.setAppBadge;
    delete proto.clearAppBadge;
    if (kind === "badge") {
      proto.setAppBadge = async (n: number) => void w.__badges.push(n);
      proto.clearAppBadge = async () => void w.__badges.push(0);
    }
    if (kind === "app") delete w.Notification;
    // Every change of the card on screen, in order.
    addEventListener("DOMContentLoaded", () => {
      const card = document.getElementById("card")!;
      new MutationObserver(() => {
        const id = card.hidden ? "" : card.dataset.cardId ?? "";
        if (id && w.__moves.at(-1) !== id) w.__moves.push(id);
      }).observe(card, { attributes: true, attributeFilter: ["data-card-id", "hidden"] });
    });
  }, look);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const reads: string[] = [];
  const answers: Array<Record<string, unknown>> = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (LISTS.includes(path)) reads.push(path);
    if (path === "/api/decide") answers.push(r.postDataJSON());
  });
  await page.goto(origin, { waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  if (look === "notify") await page.evaluate(() => navigator.serviceWorker.ready.then(() => 1));
  await page.waitForTimeout(900); // the first reads settle
  return {
    page, app, ask, ids, reads, answers,
    close: async () => {
      await context.close();
      app.inbox?.dispose();
      void server.stop(true);
    },
  };
}

const setHidden = (page: Page, hidden: boolean) => page.evaluate((v) => {
  (window as unknown as { __hidden: boolean }).__hidden = v;
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);
const sounds = (page: Page) => page.evaluate(() => (window as unknown as { __sounds: number }).__sounds);
const count = (page: Page) => page.locator("#qCount").textContent();
const waitCount = (page: Page, n: number) =>
  page.waitForFunction((want) => document.getElementById("qCount")?.textContent === want, String(n));

const R1 = async () => {
  const t = await open("app", ["一つ目", "二つ目"]);
  await check("R1 nothing is fetched while hidden, one read on return, silent, then sounds again", async () => {
    await setHidden(t.page, true);
    await t.page.waitForTimeout(500);
    t.reads.length = 0;
    t.ask("裏に居る間の質問");
    await t.page.waitForTimeout(700);
    t.app.inbox!.cancel(t.ids[1]!);
    t.ask("裏に居る間の質問 2");
    await t.page.waitForTimeout(1300);
    assert.deepEqual(t.reads, [], "hidden reads");
    await setHidden(t.page, false);
    await waitCount(t.page, 3);
    await t.page.waitForTimeout(900);
    assert.equal(t.reads.filter((p) => p === "/api/queue").length, 1, `reads on return: ${t.reads.join(" ")}`);
    assert.equal(await sounds(t.page), 0, "what came while hidden made no sound before, and makes none now");
    t.ask("表に居る間の質問");
    await waitCount(t.page, 4);
    await t.page.waitForFunction(() => (window as unknown as { __sounds: number }).__sounds === 1);
  });
  await t.close();
};

const R2 = async () => {
  const t = await open("notify", ["一つ目"]);
  await check("R2 with notifications allowed, a hidden page still fetches and notifies", async () => {
    await setHidden(t.page, true);
    t.reads.length = 0;
    t.ask("知らせる質問");
    await waitCount(t.page, 2);
    assert.ok(t.reads.includes("/api/queue"));
    const until = Date.now() + 8000;
    let shown = 0;
    while (!shown && Date.now() < until) {
      shown = await t.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length);
      if (!shown) await t.page.waitForTimeout(100);
    }
    assert.equal(shown, 1);
  });
  await t.close();
};

const R3 = async () => {
  const t = await open("badge", ["一つ目"]);
  await check("R3 the number on the icon still follows while hidden", async () => {
    await setHidden(t.page, true);
    t.ask("数に入る質問");
    await t.page.waitForFunction(() => (window as unknown as { __badges: number[] }).__badges.at(-1) === 2);
    t.app.inbox!.cancel(t.ids[0]!);
    await t.page.waitForFunction(() => (window as unknown as { __badges: number[] }).__badges.at(-1) === 1);
  });
  await t.close();
};

/** One quick swipe to the right on the card in view. */
async function swipe(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const at = await page.evaluate(() => {
    const r = document.querySelector("#card .card-head")!.getBoundingClientRect();
    return { x: r.left + 60, y: r.top + r.height / 2 };
  });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x + 40 * i, y: at.y }] });
    await page.waitForTimeout(12);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

const R4 = async () => {
  const t = await open("app", ["先に答えられた質問", "次の質問", "その次の質問"]);
  await check("R4 an answer given while the list is on its way never lands on an old or a wrong card", async () => {
    const shown = await t.page.locator("#card").getAttribute("data-card-id");
    const [first, second] = [t.ids.find((id) => shown === `inbox:${id}`)!, t.ids.filter((id) => shown !== `inbox:${id}`)];
    assert.ok(first, `card on screen: ${shown}`);
    await setHidden(t.page, true);
    t.app.inbox!.cancel(first);
    await t.page.waitForTimeout(900);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await t.page.route("**/api/queue*", async (route) => {
      await held;
      await route.continue();
    });
    await t.page.evaluate(() => { (window as unknown as { __moves: string[] }).__moves.length = 0; });
    await setHidden(t.page, false);
    await swipe(t.page);
    await t.page.waitForTimeout(80); // the card is flying out when the list lands
    release();
    await waitCount(t.page, 2);
    await t.page.waitForTimeout(1200);
    const moves = await t.page.evaluate(() => (window as unknown as { __moves: string[] }).__moves);
    const after = await t.page.locator("#card").getAttribute("data-card-id");
    assert.ok(second.some((id) => after === `inbox:${id}`), `next card: ${after}`);
    assert.deepEqual(moves.filter((id) => id !== shown), [after], `cards shown: ${moves.join(" ")}`);
    // Sent now, the old answer is refused by the server; nothing reaches the cards still waiting.
    await t.page.evaluate(() => document.getElementById("sendNowBtn")!.click());
    await t.page.waitForTimeout(900);
    assert.ok(t.answers.every((a) => a.cardId === shown), JSON.stringify(t.answers));
    for (const id of second) assert.equal(t.app.inbox!.get(id)!.status, "pending");
    assert.equal(await count(t.page), "2");
    assert.equal(await t.page.locator("#card").getAttribute("data-card-id"), after, "the card in view stayed");
  });
  await t.close();
};

try {
  await Promise.all([R1(), R2(), R3(), R4()]);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nhidden rest: all passed");
