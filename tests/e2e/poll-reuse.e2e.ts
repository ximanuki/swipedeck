// Which list requests may be answered from the server's own poll (`reuse=1`, #568).
//   P1  a poll's news alone: the refetch says so, however often the poll speaks
//   P2  a poll's news and any other news within the same short wait, in either order: a new read
//   P3  a refresh by hand while a poll's list is on its way: one more, new read after it
//   P4  the first load, a refresh by hand, coming back, a settings change and a reconnect: always a new read
//   P5  a poll's news while the page rests hidden: nothing then, and a new read on return, also when a
//       poll's list was still on its way as the page was hidden
// Real Chrome + real server with a synthetic inbox. The server's live events are sent from here.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { LiveEvent } from "../../src/server/events";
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

const tmp = mkdtempSync(join(tmpdir(), "sd-poll-reuse-"));
const POLL: LiveEvent = { type: "queue_changed", source: "orca", reason: "poll" };
/** Longer than the page waits for more news (350 ms) before it asks. */
const SETTLE = 900;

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

async function open() {
  const { app, server } = startServer({
    host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false,
    inboxToken: randomUUID(), inboxStorePath: null, notifySettingsPath: null, historyStorePath: null, lexiconPath: null,
    demoShareEnabled: false, publicUrl: null, allowedHosts: buildAllowedHosts(""), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }), log: () => {},
  });
  app.inbox!.create({
    agent: "Forge", title: "進めてよいか", session: "reuse", question: "進めてよいですか？", stopped: "確認を待っています。",
    options: [{ label: "進める", effect: "そのまま続けます。" }, { label: "止める", effect: "ここで止めます。" }],
  });
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block" });
  // Like the page inside the Android app: hidden, it can show nothing, so it rests.
  await context.addInitScript(() => {
    const w = window as unknown as { __hidden: boolean; Notification?: unknown };
    w.__hidden = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (w.__hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => w.__hidden });
    const proto = Navigator.prototype as unknown as Record<string, unknown>;
    delete proto.setAppBadge;
    delete proto.clearAppBadge;
    delete w.Notification;
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  /** Each list request: "poll" when it may be answered from the poll, else "new". */
  const reads: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/api/queue") reads.push(url.searchParams.get("reuse") === "1" ? "poll" : "new");
  });
  /** While set, list requests wait on their way out. */
  let gate: Promise<void> | null = null;
  await page.route("**/api/queue*", async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(server.url.origin, { waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset.ready === "1");
  await page.waitForTimeout(SETTLE);
  return {
    page, reads,
    news: (...events: LiveEvent[]) => { for (const e of events) app.events.publish(e); },
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = () => { gate = null; r(); }));
      return release;
    },
    dropStreams: () => app.events.closeAll(),
    /** The requests from now until the page is quiet again. */
    during: async (act: () => unknown): Promise<string[]> => {
      reads.length = 0;
      await act();
      await page.waitForTimeout(SETTLE);
      return [...reads];
    },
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
const untilAsked = async (reads: string[], n: number) => {
  const until = Date.now() + 5000;
  while (reads.length < n && Date.now() < until) await Bun.sleep(15);
  assert.equal(reads.length, n, `requests: ${reads.join(" ")}`);
};
const byHand = (page: Page) => page.evaluate(() => document.getElementById("refreshQueue")!.click());

const P1 = async () => {
  const t = await open();
  await check("P1 a poll's news alone is answered from the poll", async () => {
    assert.deepEqual(await t.during(() => t.news(POLL)), ["poll"]);
    assert.deepEqual(await t.during(() => t.news(POLL, POLL)), ["poll"]);
  });
  await t.close();
};

const P2 = async () => {
  const t = await open();
  const others: LiveEvent[] = [
    { type: "queue_changed", source: "inbox", reason: "created" },
    { type: "queue_changed", source: "question-gate", reason: "updated" } as unknown as LiveEvent,
    { type: "queue_changed", source: "orca", reason: "decide" },
    { type: "ask_created", source: "inbox" } as unknown as LiveEvent,
    { type: "ask_resolved", source: "inbox" } as unknown as LiveEvent,
    { type: "ask_renotify", source: "inbox" } as unknown as LiveEvent,
  ];
  for (const other of others) {
    await check(`P2 ${other.type} ${(other as { source?: string }).source} together with a poll's news asks anew`, async () => {
      assert.deepEqual(await t.during(() => t.news(other)), ["new"], "alone");
      assert.deepEqual(await t.during(() => t.news(other, POLL)), ["new"], "the poll last");
      assert.deepEqual(await t.during(() => t.news(POLL, other, POLL)), ["new"], "the poll first and last");
      assert.deepEqual(await t.during(() => t.news(POLL)), ["poll"], "and the next poll alone counts by itself");
    });
  }
  await t.close();
};

const P3 = async () => {
  const t = await open();
  await check("P3 a refresh by hand never ends with a poll's list", async () => {
    const release = t.hold();
    t.reads.length = 0;
    t.news(POLL);
    await untilAsked(t.reads, 1);
    await byHand(t.page);
    release();
    await t.page.waitForTimeout(SETTLE);
    assert.deepEqual(t.reads, ["poll", "new"]);
  });
  await check("P3 joined to a new read, a refresh by hand still asks once", async () => {
    const release = t.hold();
    t.reads.length = 0;
    await byHand(t.page);
    await untilAsked(t.reads, 1);
    await byHand(t.page);
    await t.page.evaluate(() => { (document.getElementById("refreshQueue") as HTMLButtonElement).disabled = false; });
    await byHand(t.page);
    release();
    await t.page.waitForTimeout(SETTLE);
    assert.deepEqual(t.reads, ["new"]);
  });
  await check("P3 a poll's news during another read is read anew afterwards", async () => {
    const release = t.hold();
    t.reads.length = 0;
    await byHand(t.page);
    await untilAsked(t.reads, 1);
    t.news(POLL);
    await t.page.waitForTimeout(500);
    release();
    await t.page.waitForTimeout(SETTLE);
    assert.deepEqual(t.reads, ["new", "new"]);
  });
  await t.close();
};

const P4 = async () => {
  const t = await open();
  await check("P4 everything the owner or the connection asks for is a new read", async () => {
    assert.ok(t.reads.length >= 1 && t.reads.every((r) => r === "new"), `first load: ${t.reads.join(" ")}`);
    const asks: Array<[string, () => unknown]> = [
      ["by hand", () => byHand(t.page)],
      ["coming back", async () => { await setHidden(t.page, true); await setHidden(t.page, false); }],
      ["a settings change", () => t.page.evaluate(() => { window.dispatchEvent(new CustomEvent("swipedeck:queue-refresh")); })],
      ["back online", () => t.page.evaluate(() => { window.dispatchEvent(new Event("online")); })],
      // The change that waits for the same refresh must not make it the poll's.
      ["a poll's news, then a settings change", async () => {
        t.news(POLL);
        await t.page.waitForTimeout(100);
        await t.page.evaluate(() => { window.dispatchEvent(new CustomEvent("swipedeck:queue-refresh")); });
      }],
    ];
    for (const [name, act] of asks) {
      const got = await t.during(act);
      assert.ok(got.length >= 1 && got.every((r) => r === "new"), `${name}: ${got.join(" ")}`);
    }
    t.reads.length = 0;
    t.dropStreams();
    await untilAsked(t.reads, 1);
    assert.deepEqual(t.reads, ["new"], "a new connection");
  });
  await t.close();
};

const P5 = async () => {
  const t = await open();
  await check("P5 news that came while the page rested is read anew on return", async () => {
    await setHidden(t.page, true);
    assert.deepEqual(await t.during(() => t.news(POLL)), [], "hidden");
    assert.deepEqual(await t.during(() => setHidden(t.page, false)), ["new"], "on return");
    assert.deepEqual(await t.during(() => t.news(POLL)), ["poll"], "the next poll");
  });
  await check("P5 a poll's list still on its way when the page is hidden is not the last word on return", async () => {
    const release = t.hold();
    t.reads.length = 0;
    t.news(POLL);
    await untilAsked(t.reads, 1);
    await setHidden(t.page, true);
    t.news(POLL);
    await t.page.waitForTimeout(500);
    await setHidden(t.page, false);
    release();
    await t.page.waitForTimeout(SETTLE);
    assert.deepEqual(t.reads, ["poll", "new"]);
  });
  await t.close();
};

try {
  await Promise.all([P1(), P2(), P3(), P4(), P5()]);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\npoll reuse: all passed");
process.exit(0);
