// E2E verification for #447 Bot rail pinning (Option C pin shelf + 420ms long-press menu + Settings pin button):
//   P1 420ms long-press opens menu (suppressing click & native contextmenu); slow tap < 420ms opens chat; >8px move cancels; right-click opens menu
//   P2 rail reorder stays frozen while the pin menu is open (#441 compatibility) and settles after close
//   P3 pin/unpin from long-press menu updates shelf, keeps pin order over newest messages, and persists across reload
//   P4 pin/unpin from Settings pin button persists across reload; failed PUT rolls back with visible error banner
//   P5 3+ pinned bots switch to compact icon-only shelf (>=44px tap targets, zero overlap/clipping with needs-you dot, count pill, and unread bubble)
//   P6 all 16 theme variants: 0px horizontal overflow, transparent tap highlight, 0px sharp corners on 8-Bit & Terminal
//   P7 390px @2x screenshots in .jade/pin-impl/ across standard-dark, standard-light, terminal, onair
//   P8 [P1-1] keyboard shortcuts (ArrowRight/Left, digits, '/', Cmd+K) do not leak to deck/navigator while pin menu is open
//   P9 [P1-2] long-press inside mobile #queueDialog (Top Layer) renders interactive foreground menu and cleans up on dialog close
//   P10 [P1-3] Android 400ms touch contextmenu does not bypass 420ms threshold or cause dual chat launch after 420ms long-press
//   P11 [R2 P1-1/P1-2] real touch scrim dismissal prevents ghost-click tap-through (main & #queueDialog) and __swipedeckAndroidCanClose tracks pin menu state
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { RAIL_SETTLE_MS } from "../../src/shared/rail-recent";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const chrome = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rail-pinning-")));
process.env.SWIPEDECK_DATA_DIR = tmp;
const shotsDir = resolve(process.env.SWIPEDECK_PIN_SHOTS_DIR || join(import.meta.dir, "../../.jade/pin-impl"));
const takeShots = process.env.SWIPEDECK_PIN_SHOTS === "1";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

const BOTS = ["Hoshi", "Kumo", "Nami", "Sora", "Tsuki"] as const;
type Bot = (typeof BOTS)[number];
const botId = (b: string) => b.toLowerCase() + "-bot";
const chatId = (b: string) => b.toLowerCase() + "-home";
const channelOf = (b: string) => digest("orca", botId(b), b, chatId(b));
const entries: Record<string, RawAgentReadEntry[]> = Object.fromEntries(BOTS.map((b) => [chatId(b), []]));

let seq = 0;
const row = (agent: string, role: "owner" | "agent", text: string, at: number) => ({
  id: `seed-${String(++seq).padStart(4, "0")}`,
  agent,
  channel: channelOf(agent),
  title: "Home",
  source: "orca",
  role,
  status: "received",
  text,
  at,
  ...(role === "owner" ? { transport: "agent" } : {}),
});

const t0 = Date.now() - 3 * 3600_000;
writeFileSync(
  join(tmp, "history.json.messages"),
  JSON.stringify({
    v: 1,
    rows: [
      row("Nami", "owner", "棚の札は替えましたか？", t0),
      row("Nami", "agent", "はい、三段目まで替えました。", t0 + 60_000),
      row("Sora", "owner", "雲の写真を三枚選んで。", t0 + 120_000),
      row("Sora", "agent", "朝・昼・夕の三枚にしました。", t0 + 180_000),
    ],
  }) + "\n",
);

const pendingItems = [
  {
    number: 77,
    status: "needs-you",
    title: "庭の水やり当番",
    owner: { name: "Hoshi" },
    chat: { id: chatId("Hoshi"), title: "Home", kind: "home" },
    question: { eventId: "rail-77", text: "今週の水やりは朝と夕方のどちらにしますか？" },
  },
];

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "orca",
  liveEnabled: true,
  demoMode: false,
  demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"),
  publicUrl: null,
  inboxStorePath: null,
  lexiconPath: null,
  historyStorePath: join(tmp, "history.json"),
  railPrefsPath: join(tmp, "rail-prefs.json"),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  ssePollMs: 400,
  chatUnreadSyncCooldownMs: 0,
  log: () => {},
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: BOTS.map((b) => ({ id: botId(b), name: b, paused: false, chats: { count: 1 } })) });
      case "bot chats": {
        const b = args[args.indexOf("--bot") + 1]!;
        return ok({ bot: b, chats: [{ id: chatId(b), title: "Home", home: true, lastActivityAt: Date.now() }] });
      }
      case "bot item": {
        if (args[2] === "list") {
          const only = args.includes("--bot") ? args[args.indexOf("--bot") + 1] : undefined;
          const items = args.includes("in-progress") ? [] : only ? pendingItems.filter((it) => it.owner.name === only) : pendingItems;
          return ok({ items, counts: { needs_you: items.length } });
        }
        return ok({ item: pendingItems[0], events: [] });
      }
      case "agent read":
        return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: entries[args[2]!] ?? [] });
      case "agent send": {
        const id = args[args.indexOf("--id") + 1]!;
        const text = (args.find((a) => a.startsWith("--text=")) ?? "").slice("--text=".length);
        (entries[id] ??= []).push({ kind: "message", role: "user", text });
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      }
      default:
        throw new Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

const results: string[] = [];
const pass = (id: string, detail = "") => {
  const line = `PASS ${id}${detail ? " " + detail : ""}`;
  results.push(line);
  console.log(line);
};

async function newContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    screen: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
}

function watch(page: Page, errors: string[]): void {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
}

async function load(page: Page, query = "?theme=standard&mode=dark"): Promise<void> {
  await page.goto(server.url.origin + "/" + query, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #ledbar button.led[data-bot]");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.querySelectorAll("#ledbar button.led[data-bot]").length === 5);
  await sleep(600);
}

const railOrder = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")].map((b) => b.dataset.bot!));

const shelfBots = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid="rail-pin-shelf"] button.led[data-bot]')].map((b) => b.dataset.bot!));

const chatOpen = (page: Page) =>
  page.evaluate(() => (document.getElementById("agentDialog") as HTMLDialogElement).open);

async function openedAgent(page: Page): Promise<string> {
  await page.waitForFunction(() => (document.getElementById("agentDialog") as HTMLDialogElement).open);
  await page.waitForFunction(() => !!document.getElementById("agentName")?.textContent?.trim());
  return (await page.locator("#agentName").textContent())!.trim();
}

async function closeChat(page: Page): Promise<void> {
  await page.locator("#agentClose").click();
  await page.waitForFunction(() => !(document.getElementById("agentDialog") as HTMLDialogElement).open);
}

async function centerOf(page: Page, sel: string) {
  return page.evaluate((s) => {
    const el = document.querySelector<HTMLElement>(s)!;
    el.scrollIntoView({ block: "nearest", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
}

const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });

async function longPress(page: Page, cdp: CDPSession, bot: string, holdMs = 580): Promise<void> {
  const p = await centerOf(page, `#ledbar button.led[data-bot="${bot}"]`);
  await touch(cdp, "touchStart", p.x, p.y);
  await sleep(holdMs);
  await touch(cdp, "touchEnd");
}

async function arriveUnread(page: Page, bot: Bot, text: string): Promise<void> {
  const sent = await page.evaluate(
    async ({ agent, channel, text: tx, requestId }) => {
      const token = document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "";
      const r = await fetch("/api/agent/message", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
        body: JSON.stringify({ agent, channel, text: tx, requestId, confirmSend: true }),
      });
      return r.ok;
    },
    { agent: bot, channel: channelOf(bot), text: text + "？", requestId: randomUUID() },
  );
  assert.equal(sent, true, "owner send for " + bot);
  entries[chatId(bot)]!.push({ kind: "message", role: "assistant", text });
  await app.chatUnread.syncPendingOrca({ force: true });
}

async function setPinsViaApi(pinned: string[]): Promise<void> {
  app.railPrefs.set({ v: 1, order: [], hidden: [], pinned });
}

async function shoot(page: Page, name: string, zoomTop = false): Promise<void> {
  if (!takeShots) return;
  mkdirSync(shotsDir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await sleep(180);
  writeFileSync(join(shotsDir, `${name}.png`), await page.screenshot({ animations: "disabled" }));
  if (zoomTop) {
    writeFileSync(
      join(shotsDir, `${name}-zoom.png`),
      await page.screenshot({ animations: "disabled", clip: { x: 0, y: 0, width: 390, height: 220 } }),
    );
  }
}

let browser: Browser | null = null;
try {
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--disable-gpu"] });

  // P1: 420ms long-press vs slow tap (<420ms) vs >8px move cancel vs right-click
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page);

    // Slow tap (300ms < 420ms) must open the chat, NOT the pin menu.
    const namiPos = await centerOf(page, '#ledbar button.led[data-bot="Nami"]');
    await touch(cdp, "touchStart", namiPos.x, namiPos.y);
    await sleep(300);
    await touch(cdp, "touchEnd");
    assert.equal(await openedAgent(page), "Nami", "300ms tap opens chat");
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "300ms tap does not open pin menu");
    await closeChat(page);

    // Holding >= 420ms while moving > 8px cancels long-press.
    const soraPos = await centerOf(page, '#ledbar button.led[data-bot="Sora"]');
    await touch(cdp, "touchStart", soraPos.x, soraPos.y);
    await sleep(120);
    await touch(cdp, "touchMove", soraPos.x + 22, soraPos.y);
    await sleep(480);
    await touch(cdp, "touchEnd");
    await sleep(80);
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, ">8px move cancels long-press");

    // 580ms stationary long-press opens the pin menu and suppresses click + native contextmenu.
    const ctxDefaultPrevented = await page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>('#ledbar button.led[data-bot="Nami"]')!;
      const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 0 });
      btn.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    assert.equal(ctxDefaultPrevented, true, "contextmenu is prevented on rail");
    await page.locator('[data-testid="rail-pin-scrim"]').dispatchEvent("pointerdown");
    await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));

    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    assert.equal(await chatOpen(page), false, "420ms long-press suppresses chat open");
    const touchStyles = await page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>('#ledbar button.led[data-bot="Kumo"]')!;
      const cs = getComputedStyle(btn);
      return {
        userSelect: cs.userSelect,
        tapHighlight: cs.getPropertyValue("-webkit-tap-highlight-color"),
      };
    });
    assert.equal(touchStyles.userSelect, "none", "user-select none on rail button");
    assert.equal(touchStyles.tapHighlight, "rgba(0, 0, 0, 0)", "tap highlight transparent");

    // Close via Escape and verify PC right-click also opens the menu.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
    await page.locator('#ledbar button.led[data-bot="Sora"]').click({ button: "right" });
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    assert.equal(await page.locator(".rail-pin-menu-head").textContent(), "Sora");
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, [], "no page errors in P1");
    pass("P1", "420ms long-press, <420ms tap opens chat, >8px move cancels, right-click opens menu");
    await ctx.close();
  }

  // P2: Menu open holds rail reorder (#441 compatibility) and settles after close
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page);

    const before = await railOrder(page);
    await page.evaluate(() => {
      for (const b of document.querySelectorAll<HTMLElement>("#ledbar button.led")) {
        (b as unknown as { __kept: boolean }).__kept = true;
      }
    });
    await longPress(page, cdp, "Nami", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');

    const refreshed = page.waitForResponse((r) => r.url().includes("/api/agent/unread"), { timeout: 8_000 });
    await arriveUnread(page, "Tsuki", "月の観察記録が届きました。");
    await refreshed;
    await sleep(400);

    const duringMenu = await page.evaluate(() => ({
      order: [...document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")].map((b) => b.dataset.bot!),
      kept: [...document.querySelectorAll<HTMLElement>("#ledbar button.led")].every(
        (b) => (b as unknown as { __kept?: boolean }).__kept === true,
      ),
    }));
    assert.deepEqual(duringMenu.order, before, "rail order stays frozen while menu is open");
    assert.equal(duringMenu.kept, true, "rail DOM is not rebuilt while menu is open");

    const closedAt = Date.now();
    await page.locator('[data-testid="rail-pin-scrim"]').dispatchEvent("pointerdown");
    await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
    await page.waitForFunction(
      () => document.querySelector<HTMLElement>("#ledbar button.led[data-bot]")?.dataset.bot === "Tsuki",
      null,
      { timeout: 8_000 },
    );
    const waited = Date.now() - closedAt;
    assert.ok(waited >= RAIL_SETTLE_MS - 120, `deferred reorder waited ${waited}ms after menu close`);
    assert.deepEqual(errors, [], "no page errors in P2");
    pass("P2", `menu froze reorder; settled ${waited}ms after closing`);
    await ctx.close();
  }

  // P3: Pin/unpin via long-press menu + persistence across reload + newest messages stay after shelf
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page);

    // Pin Kumo via long-press menu
    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-toggle"]');
    const save1 = page.waitForResponse((r) => r.url().includes("/api/rail-prefs") && r.request().method() === "PUT");
    await page.locator('[data-testid="rail-pin-toggle"]').tap();
    assert.equal((await save1).status(), 200);
    await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
    await page.waitForFunction(
      () => document.querySelector('[data-testid="rail-pin-shelf"] button.led[data-bot="Kumo"]') !== null,
      null,
      { timeout: 4_000 },
    );
    assert.equal(await chatOpen(page), false, "pinning does not open chat");

    // Pin Hoshi second -> shelf order must be [Kumo, Hoshi]
    await longPress(page, cdp, "Hoshi", 580);
    await page.waitForSelector('[data-testid="rail-pin-toggle"]');
    const save2 = page.waitForResponse((r) => r.url().includes("/api/rail-prefs") && r.request().method() === "PUT");
    await page.locator('[data-testid="rail-pin-toggle"]').tap();
    assert.equal((await save2).status(), 200);
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>('[data-testid="rail-pin-shelf"] button.led[data-bot]')]
          .map((b) => b.dataset.bot)
          .join(",") === "Kumo,Hoshi",
      null,
      { timeout: 4_000 },
    );

    // Reload -> pins persist from rail-prefs.json
    await load(page);
    assert.deepEqual(await shelfBots(page), ["Kumo", "Hoshi"], "pins persist after reload");
    assert.deepEqual((await railOrder(page)).slice(0, 2), ["Kumo", "Hoshi"], "pinned bots stay at start of rail");

    // Unpin Kumo via long-press menu -> persists across reload
    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-toggle"]');
    const save3 = page.waitForResponse((r) => r.url().includes("/api/rail-prefs") && r.request().method() === "PUT");
    await page.locator('[data-testid="rail-pin-toggle"]').tap();
    assert.equal((await save3).status(), 200);
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>('[data-testid="rail-pin-shelf"] button.led[data-bot]')]
          .map((b) => b.dataset.bot)
          .join(",") === "Hoshi",
      null,
      { timeout: 4_000 },
    );
    await load(page);
    assert.deepEqual(await shelfBots(page), ["Hoshi"], "unpin persists after reload");
    assert.deepEqual(errors, [], "no page errors in P3");
    pass("P3", "long-press pin/unpin updates shelf and persists across reload");
    await ctx.close();
  }

  // P4: Settings pin button persistence + rollback & visible error on failed PUT
  {
    await setPinsViaApi(["Hoshi"]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page);

    await page.locator("#openSettings").click();
    await page.waitForSelector('[data-testid="rail-pref-pin-Kumo"]');
    assert.equal(await page.locator('[data-testid="rail-pref-pin-Hoshi"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-testid="rail-pref-pin-Kumo"]').getAttribute("aria-pressed"), "false");

    const save = page.waitForResponse((r) => r.url().includes("/api/rail-prefs") && r.request().method() === "PUT");
    await page.locator('[data-testid="rail-pref-pin-Kumo"]').click();
    assert.equal((await save).status(), 200);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="rail-pref-pin-Kumo"]')?.getAttribute("aria-pressed") === "true",
    );
    assert.deepEqual(await shelfBots(page), ["Hoshi", "Kumo"], "settings pin updates rail shelf");

    // Reload verifies server persistence
    await load(page);
    assert.deepEqual(await shelfBots(page), ["Hoshi", "Kumo"], "settings pin persists across reload");

    // Simulate PUT /api/rail-prefs 500 failure from rail long-press -> rollback + arena error banner
    await page.route("**/api/rail-prefs", async (route) => {
      if (route.request().method() === "PUT") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "disk_full" }),
        });
      } else {
        await route.continue();
      }
    });
    await longPress(page, cdp, "Nami", 580);
    await page.waitForSelector('[data-testid="rail-pin-toggle"]');
    await page.locator('[data-testid="rail-pin-toggle"]').tap();
    await page.waitForFunction(() => {
      const msg = document.getElementById("arenaMsg");
      return !!msg && !msg.hidden && msg.dataset.tone === "error";
    });
    await sleep(300);
    assert.deepEqual(await shelfBots(page), ["Hoshi", "Kumo"], "failed save rolls back optimistic pin");
    await page.unroute("**/api/rail-prefs");
    assert.deepEqual(errors, [], "no page errors in P4");
    pass("P4", "settings pin persists; failed PUT rolls back and shows error banner");
    await ctx.close();
  }

  // P5: 3+ pinned bots -> compact icon-only shelf with needs-you dot + count + unread speech bubble (P2-5)
  {
    await setPinsViaApi(["Hoshi", "Kumo", "Tsuki"]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    await load(page);

    // Give Hoshi (which already has 1 pending ask -> orange dot + count pill) AND Kumo unread chat replies.
    await arriveUnread(page, "Hoshi", "朝のほうが涼しいので朝にしますね。");
    await arriveUnread(page, "Kumo", "雲のスケッチをまとめました。");
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="rail-pin-shelf"] button.led[data-bot="Hoshi"]')?.getAttribute("data-unread") === "true" &&
        document.querySelector('[data-testid="rail-pin-shelf"] button.led[data-bot="Kumo"]')?.getAttribute("data-unread") === "true",
      null,
      { timeout: 8_000 },
    );
    await sleep(250);

    const metrics = await page.evaluate(() => {
      const bar = document.getElementById("ledbar")!.getBoundingClientRect();
      const shelf = document.querySelector<HTMLElement>('[data-testid="rail-pin-shelf"]')!;
      const shelfRect = shelf.getBoundingClientRect();
      const btns = [...shelf.querySelectorAll<HTMLElement>("button.led[data-bot]")];
      const btnBoxes = btns.map((b) => {
        const r = b.getBoundingClientRect();
        const name = b.querySelector<HTMLElement>(".name");
        const dot = b.querySelector<HTMLElement>(".dot");
        const bubble = b.querySelector<HTMLElement>(".led-unread-bubble");
        const cnt = b.querySelector<HTMLElement>(".cnt");
        const box = (el: HTMLElement | null) => {
          if (!el || getComputedStyle(el).display === "none") return null;
          const x = el.getBoundingClientRect();
          return { left: x.left, right: x.right, top: x.top, bottom: x.bottom, width: x.width, height: x.height };
        };
        return {
          bot: b.dataset.bot!,
          width: r.width,
          height: r.height,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          nameHidden: !name || getComputedStyle(name).display === "none",
          dot: box(dot),
          bubble: box(bubble),
          cnt: box(cnt),
        };
      });
      return {
        compact: shelf.dataset.compact === "true",
        overflow: document.documentElement.scrollWidth - innerWidth,
        bar: { top: bar.top, bottom: bar.bottom, height: bar.height },
        shelf: { left: shelfRect.left, right: shelfRect.right, top: shelfRect.top, bottom: shelfRect.bottom },
        btns: btnBoxes,
      };
    });

    assert.equal(metrics.compact, true, "3+ pinned bots enable compact shelf");
    assert.equal(metrics.overflow, 0, "no horizontal page overflow");
    assert.equal(metrics.btns.length, 3);
    for (let i = 0; i < metrics.btns.length; i++) {
      const b = metrics.btns[i]!;
      assert.equal(b.nameHidden, true, `${b.bot} name is hidden in compact shelf`);
      assert.ok(b.width >= 44, `${b.bot} tap width >= 44px (got ${b.width})`);
      assert.ok(b.top >= metrics.bar.top - 0.5 && b.bottom <= metrics.bar.bottom + 0.5, `${b.bot} fits vertically in rail`);
      if (i > 0) {
        const prev = metrics.btns[i - 1]!;
        assert.ok(b.left >= prev.right + 1.5, `${prev.bot} and ${b.bot} keep visible spacing`);
      }
      if (b.bubble) {
        assert.ok(b.bubble.right <= b.right + 1, `${b.bot} unread bubble stays inside button right edge`);
        assert.ok(b.bubble.top >= metrics.bar.top && b.bubble.bottom <= metrics.bar.bottom, `${b.bot} unread bubble stays inside rail`);
      }
      if (b.dot) {
        assert.ok(b.dot.top >= metrics.bar.top && b.dot.bottom <= metrics.bar.bottom, `${b.bot} needs-you dot stays inside rail`);
      }
      if (b.dot && b.bubble) {
        // Needs-you orange dot (top-right) and unread bubble (bottom-right) must not overlap.
        assert.ok(b.dot.bottom <= b.bubble.top + 0.5, `${b.bot} orange dot clears unread bubble`);
      }
      if (b.bubble && b.cnt) {
        // Unread bubble and pending count pill must not overlap.
        assert.ok(b.bubble.right <= b.cnt.left - 1, `${b.bot} unread bubble clears count pill (${b.bubble.right} vs ${b.cnt.left})`);
      }
    }
    assert.ok(metrics.btns[0]!.dot && metrics.btns[0]!.bubble && metrics.btns[0]!.cnt, "Hoshi shows dot + bubble + count together");
    assert.deepEqual(errors, [], "no page errors in P5");
    pass("P5", "3+ compact shelf: >=44px tap targets, zero badge overlap/clipping with dot + count + unread bubble");
    await ctx.close();
  }

  // P6: All 16 theme variants (tap highlight transparent, 0px overflow, sharp corners on 8-Bit & Terminal)
  {
    await setPinsViaApi(["Hoshi", "Kumo", "Tsuki"]);
    const allThemes = [
      { id: "standard", mode: "dark" },
      { id: "standard", mode: "light" },
      ...surfaces.map((s) => ({ id: s.id, mode: s.mode })),
    ];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    watch(page, errors);

    for (const { id, mode } of allThemes) {
      const label = id === "standard" ? `standard-${mode}` : id;
      const query = `?theme=${id}${id === "standard" ? `&mode=${mode}` : ""}`;
      await load(page, query);
      // Open menu via right-click to check menu corner radius & tap highlight too
      await page.locator('#ledbar button.led[data-bot="Sora"]').click({ button: "right" });
      await page.waitForSelector('[data-testid="rail-pin-menu"]');
      const audit = await page.evaluate(() => {
        const shelf = document.querySelector<HTMLElement>('[data-testid="rail-pin-shelf"]')!;
        const menu = document.querySelector<HTMLElement>('[data-testid="rail-pin-menu"]')!;
        const spot = document.querySelector<HTMLElement>(".rail-pin-spot")!;
        const menuBtn = menu.querySelector<HTMLElement>("button")!;
        const taps = [...document.querySelectorAll<HTMLElement>("#ledbar .led, #ledbar .pin-shelf, .rail-pin-menu, .rail-pin-menu button")]
          .map((el) => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color"));
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          shelfRadius: getComputedStyle(shelf).borderTopLeftRadius,
          menuRadius: getComputedStyle(menu).borderTopLeftRadius,
          spotRadius: getComputedStyle(spot).borderTopLeftRadius,
          menuBtnRadius: getComputedStyle(menuBtn).borderTopLeftRadius,
          taps: [...new Set(taps)],
        };
      });
      assert.equal(audit.overflow, 0, `${label}: 0px horizontal overflow`);
      assert.deepEqual(audit.taps, ["rgba(0, 0, 0, 0)"], `${label}: transparent tap highlight`);
      if (id === "eight" || id === "terminal") {
        assert.equal(audit.shelfRadius, "0px", `${label}: sharp 0px shelf radius`);
        assert.equal(audit.menuRadius, "0px", `${label}: sharp 0px menu radius`);
        assert.equal(audit.spotRadius, "0px", `${label}: sharp 0px spot radius`);
        assert.equal(audit.menuBtnRadius, "0px", `${label}: sharp 0px menu button radius`);
      } else {
        assert.notEqual(audit.shelfRadius, "0px", `${label}: rounded shelf radius`);
        assert.notEqual(audit.menuRadius, "0px", `${label}: rounded menu radius`);
      }
      // Open Settings to verify frameless .rp-pin-btn across all 16 themes
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
      await page.locator("#openSettings").click();
      await page.waitForSelector('[data-testid="rail-pref-pin-Hoshi"]');
      const pinBtnAudit = await page.evaluate(() => {
        const onBtn = document.querySelector<HTMLElement>('[data-testid="rail-pref-pin-Hoshi"]')!;
        const offBtn = document.querySelector<HTMLElement>('[data-testid="rail-pref-pin-Nami"]')!;
        const onCs = getComputedStyle(onBtn);
        const offCs = getComputedStyle(offBtn);
        const onIcon = onBtn.querySelector<SVGElement>(".rp-pin-icon")!;
        const offIcon = offBtn.querySelector<SVGElement>(".rp-pin-icon")!;
        const onRect = onBtn.getBoundingClientRect();
        const offRect = offBtn.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          onBg: onCs.backgroundColor,
          offBg: offCs.backgroundColor,
          onBorder: onCs.borderTopWidth,
          offBorder: offCs.borderTopWidth,
          onShadow: onCs.boxShadow,
          offShadow: offCs.boxShadow,
          onColor: onCs.color,
          offColor: offCs.color,
          onFill: getComputedStyle(onIcon).fill,
          offFill: getComputedStyle(offIcon).fill,
          onTap: onCs.getPropertyValue("-webkit-tap-highlight-color"),
          offTap: offCs.getPropertyValue("-webkit-tap-highlight-color"),
          onRadius: onCs.borderTopLeftRadius,
          onW: onRect.width,
          onH: onRect.height,
          offW: offRect.width,
          offH: offRect.height,
        };
      });
      assert.equal(pinBtnAudit.overflow, 0, `${label}: 0px settings horizontal overflow`);
      assert.equal(pinBtnAudit.onBg, "rgba(0, 0, 0, 0)", `${label}: pinned btn is frameless (transparent bg)`);
      assert.equal(pinBtnAudit.offBg, "rgba(0, 0, 0, 0)", `${label}: unpinned btn is frameless (transparent bg)`);
      assert.equal(pinBtnAudit.onBorder, "0px", `${label}: pinned btn has no border`);
      assert.equal(pinBtnAudit.offBorder, "0px", `${label}: unpinned btn has no border`);
      assert.equal(pinBtnAudit.onShadow, "none", `${label}: pinned btn has no box-shadow`);
      assert.equal(pinBtnAudit.offShadow, "none", `${label}: unpinned btn has no box-shadow`);
      assert.notEqual(pinBtnAudit.onColor, pinBtnAudit.offColor, `${label}: pinned and unpinned icon colors differ`);
      assert.notEqual(pinBtnAudit.onFill, "none", `${label}: pinned icon is filled`);
      assert.equal(pinBtnAudit.offFill, "none", `${label}: unpinned icon is outline`);
      assert.equal(pinBtnAudit.onTap, "rgba(0, 0, 0, 0)", `${label}: pinned btn transparent tap highlight`);
      assert.equal(pinBtnAudit.offTap, "rgba(0, 0, 0, 0)", `${label}: unpinned btn transparent tap highlight`);
      assert.ok(pinBtnAudit.onW >= 44 && pinBtnAudit.onH >= 44, `${label}: pinned btn >= 44x44 (${pinBtnAudit.onW}x${pinBtnAudit.onH})`);
      assert.ok(pinBtnAudit.offW >= 44 && pinBtnAudit.offH >= 44, `${label}: unpinned btn >= 44x44 (${pinBtnAudit.offW}x${pinBtnAudit.offH})`);
      if (id === "eight" || id === "terminal") {
        assert.equal(pinBtnAudit.onRadius, "0px", `${label}: sharp 0px pin button radius`);
      }
      await page.locator("#settingsClose").click();
      await page.waitForFunction(() => document.getElementById("settingsBackdrop")!.hidden);
    }
    assert.deepEqual(errors, [], "no page errors across all 16 theme variants");
    pass("P6", `all ${allThemes.length} theme variants passed overflow, tap-highlight, frameless pin button, and corner-radius checks`);
    await ctx.close();
  }

  // P7: Visual audit screenshots (390px @2x across standard-dark, standard-light, terminal, eight, onair)
  if (takeShots) {
    mkdirSync(shotsDir, { recursive: true });
    const afterFramelessDir = join(shotsDir, "after-frameless");
    mkdirSync(afterFramelessDir, { recursive: true });
    const shotThemes = [
      { label: "standard-dark", query: "?theme=standard&mode=dark", full: true },
      { label: "standard-light", query: "?theme=standard&mode=light", full: true },
      { label: "terminal", query: "?theme=terminal", full: true },
      { label: "eight", query: "?theme=eight", full: false },
      { label: "onair", query: "?theme=onair", full: true },
    ];
    for (const { label, query, full } of shotThemes) {
      const ctx = await newContext(browser);
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      const cdp = await ctx.newCDPSession(page);

      if (full) {
        // 1. Two pinned bots (with names)
        await setPinsViaApi(["Kumo", "Tsuki"]);
        await load(page, query);
        await shoot(page, `1-two-pins-${label}`, true);

        // 2. Long-press menu open on Nami
        await longPress(page, cdp, "Nami", 580);
        await page.waitForSelector('[data-testid="rail-pin-menu"]');
        await shoot(page, `2-menu-${label}`, true);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
      }

      // 3. Three pinned bots (compact icon-only + Hoshi needs-you dot/count/unread bubble + Kumo unread bubble)
      await setPinsViaApi(["Hoshi", "Kumo", "Tsuki"]);
      await load(page, query);
      if (full) await shoot(page, `3-three-pins-unread-${label}`, true);

      // 4. Settings rail-prefs rows with frameless pin buttons
      await page.locator("#openSettings").click();
      await page.waitForSelector('[data-testid="rail-pref-pin-Hoshi"]');
      await page.evaluate(() => document.getElementById("pref-rail")!.scrollIntoView({ block: "start" }));
      await sleep(300);
      await page.evaluate(() => document.fonts.ready);
      const png = await page.screenshot({ animations: "disabled" });
      writeFileSync(join(shotsDir, `4-settings-${label}.png`), png);
      writeFileSync(join(afterFramelessDir, `4-settings-${label}.png`), png);
      await ctx.close();
    }
    pass("P7", `screenshots updated in ${shotsDir} and ${afterFramelessDir}`);
  }

  // P8 [P1-1]: Keyboard keys while pin menu is open must never commit cards or open #queueDialog.
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    await load(page);

    const initialCount = (await page.locator("#qCount").textContent())?.trim();
    assert.equal(initialCount, "1", "one pending card is visible on the deck");
    await page.locator('#ledbar button.led[data-bot="Kumo"]').click({ button: "right" });
    await page.waitForSelector('[data-testid="rail-pin-menu"]');

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("1");
    await page.keyboard.press("/");
    await page.keyboard.press("Control+k");
    await sleep(150);

    assert.equal((await page.locator("#qCount").textContent())?.trim(), "1", "deck card count unchanged while pin menu open");
    assert.equal(await page.evaluate(() => (document.getElementById("queueDialog") as HTMLDialogElement).open), false, "queueDialog did not open");
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 1, "pin menu stays open");

    // Menu keyboard navigation (ArrowDown -> ArrowUp -> Enter) still works cleanly.
    const save = page.waitForResponse((r) => r.url().includes("/api/rail-prefs") && r.request().method() === "PUT");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    assert.equal((await save).status(), 200);
    await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
    await page.waitForFunction(() => document.querySelector('[data-testid="rail-pin-shelf"] button.led[data-bot="Kumo"]') !== null);
    assert.equal((await page.locator("#qCount").textContent())?.trim(), "1", "menu Enter did not leak to deck");
    assert.deepEqual(errors, [], "no page errors in P8");
    pass("P8", "[P1-1] pin menu blocks ArrowRight/Left/digits/'/'/Ctrl+K from leaking to deck/navigator while keeping menu keyboard nav");
    await ctx.close();
  }

  // P9 [P1-2]: Mobile #queueDialog (Top Layer) long-press renders foreground menu, aligns spotlight, and cleans up on close.
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page, "?theme=standard&mode=dark");

    await page.locator("#openQueue").click();
    await page.waitForFunction(() => (document.getElementById("queueDialog") as HTMLDialogElement).open);
    await page.waitForSelector('#queueDialog #ledbar button.led[data-bot="Kumo"]');
    await sleep(250);

    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    await sleep(200);

    const dialogAudit = await page.evaluate(() => {
      const dlg = document.getElementById("queueDialog") as HTMLDialogElement;
      const btn = dlg.querySelector<HTMLElement>('#ledbar button.led[data-bot="Kumo"]')!;
      const menu = document.querySelector<HTMLElement>('[data-testid="rail-pin-menu"]')!;
      const toggle = document.querySelector<HTMLElement>('[data-testid="rail-pin-toggle"]')!;
      const spot = document.querySelector<HTMLElement>(".rail-pin-spot")!;
      const br = btn.getBoundingClientRect();
      const sr = spot.getBoundingClientRect();
      const mr = menu.getBoundingClientRect();
      const tr = toggle.getBoundingClientRect();
      const dr = dlg.getBoundingClientRect();
      const hit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2);
      return {
        dialogOpen: dlg.open,
        hostDialogId: menu.closest("dialog")?.id ?? null,
        toggleHit: !!hit && (hit === toggle || toggle.contains(hit)),
        spotDeltaX: Math.abs(sr.left - br.left),
        spotDeltaY: Math.abs(sr.top - br.top),
        menuInsideDialog: mr.left >= dr.left - 1 && mr.right <= dr.right + 1 && mr.top >= dr.top - 1 && mr.bottom <= dr.bottom + 1,
      };
    });
    assert.equal(dialogAudit.dialogOpen, true, "queueDialog is open");
    assert.equal(dialogAudit.hostDialogId, "queueDialog", "pin menu mounted inside open queueDialog Top Layer");
    assert.equal(dialogAudit.toggleHit, true, "rail-pin-toggle is interactive in foreground (elementFromPoint hit)");
    assert.ok(dialogAudit.spotDeltaX <= 2 && dialogAudit.spotDeltaY <= 2, `spotlight aligns with button (dx=${dialogAudit.spotDeltaX}, dy=${dialogAudit.spotDeltaY})`);
    assert.equal(dialogAudit.menuInsideDialog, true, "pin menu fits cleanly inside queueDialog without clipping");

    if (takeShots) {
      mkdirSync(shotsDir, { recursive: true });
      writeFileSync(join(shotsDir, "queue-dialog-menu.png"), await page.screenshot({ animations: "disabled" }));
    }

    // Tapping the foreground toggle pins Kumo while inside #queueDialog.
    const save = page.waitForResponse((r) => r.url().includes("/api/rail-prefs") && r.request().method() === "PUT");
    await page.locator('[data-testid="rail-pin-toggle"]').tap();
    assert.equal((await save).status(), 200);
    await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
    await page.waitForFunction(() => document.querySelector('#queueDialog [data-testid="rail-pin-shelf"] button.led[data-bot="Kumo"]') !== null);

    // Open menu again inside #queueDialog, then close #queueDialog -> zero ghost menu elements remain.
    await longPress(page, cdp, "Nami", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    await page.evaluate(() => (document.getElementById("queueDialog") as HTMLDialogElement).close());
    await page.waitForFunction(() => !(document.getElementById("queueDialog") as HTMLDialogElement).open);
    await sleep(100);
    const ghosts = await page.evaluate(() => document.querySelectorAll(".rail-pin-menu, .rail-pin-scrim, .rail-pin-spot").length);
    assert.equal(ghosts, 0, "no ghost pin menu elements remain after closing queueDialog");
    assert.deepEqual(errors, [], "no page errors in P9");
    pass("P9", "[P1-2] mobile #queueDialog long-press menu hits foreground, pins cleanly, and leaves zero ghosts after dialog close");
    await ctx.close();
  }

  // P10 [P1-3]: Android 400ms touch contextmenu must not bypass 420ms threshold or allow dual chat launch after 420ms.
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    await load(page);

    // Case A: touch pointerdown -> 400ms OS contextmenu(touch) -> lift at 400ms + click => no menu, chat opens normally.
    const caseA = await page.evaluate(async () => {
      const btn = document.querySelector<HTMLElement>('#ledbar button.led[data-bot="Nami"]')!;
      const r = btn.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 11, clientX: cx, clientY: cy }));
      await wait(400);
      const ctxEv = new PointerEvent("contextmenu", { bubbles: true, cancelable: true, pointerType: "touch", button: 0, clientX: cx, clientY: cy });
      btn.dispatchEvent(ctxEv);
      const menuAt400ms = document.querySelector('[data-testid="rail-pin-menu"]') !== null;
      btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 11, clientX: cx, clientY: cy }));
      const clickEv = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: cx, clientY: cy });
      btn.dispatchEvent(clickEv);
      return { ctxPrevented: ctxEv.defaultPrevented, menuAt400ms, clickPrevented: clickEv.defaultPrevented };
    });
    assert.equal(caseA.ctxPrevented, true, "native touch contextmenu is prevented");
    assert.equal(caseA.menuAt400ms, false, "400ms touch contextmenu does NOT bypass 420ms threshold");
    assert.equal(caseA.clickPrevented, false, "<420ms tap click is not suppressed");
    assert.equal(await openedAgent(page), "Nami", "<420ms tap after 400ms OS contextmenu still opens chat");
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "pin menu stays closed after <420ms tap");
    await closeChat(page);

    // Case B: touch pointerdown -> 400ms OS contextmenu(touch) -> hold past 420ms -> pointerup + click => menu opens, chat does NOT open.
    const caseB = await page.evaluate(async () => {
      const btn = document.querySelector<HTMLElement>('#ledbar button.led[data-bot="Sora"]')!;
      const r = btn.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 12, clientX: cx, clientY: cy }));
      await wait(400);
      const ctxEv = new PointerEvent("contextmenu", { bubbles: true, cancelable: true, pointerType: "touch", button: 0, clientX: cx, clientY: cy });
      btn.dispatchEvent(ctxEv);
      const menuAt400ms = document.querySelector('[data-testid="rail-pin-menu"]') !== null;
      await wait(160);
      const ready = btn.dataset.railDrag === "ready";
      const menuAt560ms = document.querySelector('[data-testid="rail-pin-menu"]') !== null;
      btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: "touch", isPrimary: true, pointerId: 12, clientX: cx, clientY: cy }));
      const clickEv = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: cx, clientY: cy });
      btn.dispatchEvent(clickEv);
      return {
        menuAt400ms,
        ready,
        menuAt560ms,
        openOnRelease: !!document.querySelector('[data-testid="rail-pin-menu"]'),
        clickPrevented: clickEv.defaultPrevented,
        chatOpen: (document.getElementById("agentDialog") as HTMLDialogElement).open,
      };
    });
    assert.equal(caseB.menuAt400ms, false, "menu still closed at 400ms");
    assert.equal(caseB.ready, true, "420ms timer arms the gesture despite OS contextmenu");
    assert.equal(caseB.menuAt560ms, false, "no menu until release");
    assert.equal(caseB.openOnRelease, true, "stationary release opens the menu");
    assert.equal(caseB.clickPrevented, true, "post-420ms click is suppressed by eatClick");
    assert.equal(caseB.chatOpen, false, "chat dialog does NOT dual-open after 420ms long-press");
    assert.deepEqual(errors, [], "no page errors in P10");
    pass("P10", "[P1-3] Android 400ms touch contextmenu does not bypass 420ms threshold and 420ms long-press suppresses post-release click");
    await ctx.close();
  }

  // P11 [R2 P1-1 / P1-2]: Real touch scrim tap prevents ghost-click tap-through on main screen & #queueDialog,
  // and window.__swipedeckAndroidCanClose() returns true while pin menu is open and false after closing.
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page, "?theme=standard&mode=dark");

    const touchTap = async (p: { x: number; y: number }) => {
      await touch(cdp, "touchStart", p.x, p.y);
      await sleep(45);
      await touch(cdp, "touchEnd");
      await sleep(160);
    };
    const androidCanClose = () =>
      page.evaluate(() => (window as Window & { __swipedeckAndroidCanClose?: () => boolean }).__swipedeckAndroidCanClose?.() ?? null);

    // 1. Main screen: open pin menu on Kumo -> verify __swipedeckAndroidCanClose() === true -> wait 450ms ->
    //    real-touch scrim directly over #openSettings -> menu closes, Settings does NOT open, __swipedeckAndroidCanClose() === false.
    assert.equal(await androidCanClose(), false, "__swipedeckAndroidCanClose is false at rest");
    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    assert.equal(await androidCanClose(), true, "__swipedeckAndroidCanClose is true while pin menu is open");
    await sleep(450);

    const settingsPos = await centerOf(page, "#openSettings");
    await touchTap(settingsPos);
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "scrim tap closes pin menu");
    assert.equal(await page.evaluate(() => document.getElementById("settingsBackdrop")!.hidden), true, "scrim tap over #openSettings does not open Settings");
    assert.equal(await androidCanClose(), false, "__swipedeckAndroidCanClose returns false after pin menu closes");

    // 2. Main screen: open pin menu on Kumo -> wait 450ms -> real-touch scrim directly over another rail bot (Sora) ->
    //    menu closes and Sora's chat dialog does NOT open.
    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    await sleep(450);

    const soraPos = await centerOf(page, '#ledbar button.led[data-bot="Sora"]');
    await touchTap(soraPos);
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "scrim tap over Sora closes pin menu");
    assert.equal(await chatOpen(page), false, "scrim tap over Sora does not open Sora chat");

    // Subsequent deliberate tap still works cleanly (swallow guard disarmed after the ghost click).
    await touchTap(settingsPos);
    assert.equal(await page.evaluate(() => document.getElementById("settingsBackdrop")!.hidden), false, "next deliberate tap opens Settings");
    await page.locator("#settingsClose").click();
    await page.waitForFunction(() => document.getElementById("settingsBackdrop")!.hidden);

    // 3. Inside mobile #queueDialog: open pin menu -> real-touch scrim over .nav-row and over #queueClose ->
    //    only pin menu closes; #queueDialog stays open and active card stays unchanged.
    const cardBefore = await page.evaluate(() => document.getElementById("cardTitle")?.textContent?.trim() ?? "");
    await page.locator("#openQueue").click();
    await page.waitForFunction(() => (document.getElementById("queueDialog") as HTMLDialogElement).open);
    await page.waitForSelector('#queueDialog #ledbar button.led[data-bot="Kumo"]');
    await page.waitForSelector("#queueDialog #queueItems button.nav-row");
    await sleep(200);

    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    await sleep(450);
    const navRowPos = await page.evaluate(() => {
      const r = document.querySelector<HTMLElement>("#queueDialog #queueItems button.nav-row")!.getBoundingClientRect();
      // Pick the far right end of the row so it sits outside the pin menu card over the scrim.
      return { x: r.right - 16, y: r.top + r.height / 2 };
    });
    await touchTap(navRowPos);
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "scrim tap over .nav-row closes pin menu");
    assert.equal(await page.evaluate(() => (document.getElementById("queueDialog") as HTMLDialogElement).open), true, "scrim tap over .nav-row keeps #queueDialog open");
    assert.equal(await page.evaluate(() => document.getElementById("cardTitle")?.textContent?.trim() ?? ""), cardBefore, "backing card unchanged after scrim tap over .nav-row");

    await longPress(page, cdp, "Kumo", 580);
    await page.waitForSelector('[data-testid="rail-pin-menu"]');
    await sleep(450);
    const closePos = await centerOf(page, "#queueClose");
    await touchTap(closePos);
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "scrim tap over #queueClose closes pin menu");
    assert.equal(await page.evaluate(() => (document.getElementById("queueDialog") as HTMLDialogElement).open), true, "scrim tap over #queueClose keeps #queueDialog open");

    assert.deepEqual(errors, [], "no page errors in P11");
    pass("P11", "[R2 P1-1/P1-2] real-touch scrim dismissal blocks ghost-click tap-through (main & #queueDialog) and __swipedeckAndroidCanClose tracks pin menu");
    await ctx.close();
  }

  // Direct rail gestures use the same live server and history as the pin tests.
  for (const mobile of [false, true]) {
    const order = ["Hoshi", "Kumo", "Nami", "Sora", "Tsuki"];
    app.railPrefs.set({ v: 1, order, hidden: [], pinned: [] });
    const ctx = await browser.newContext({
      viewport: mobile ? { width: 412, height: 915 } : { width: 1280, height: 900 },
      isMobile: mobile, hasTouch: mobile, locale: mobile ? "ja-JP" : "en-US",
      reducedMotion: mobile ? "no-preference" : "reduce", serviceWorkers: "block",
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    watch(page, errors);
    page.on("console", m => { if (/blocked.*vibrat|vibrat.*blocked/i.test(m.text())) errors.push(m.text()); });
    const cdp = await ctx.newCDPSession(page);
    const chip = (bot: string) => page.getByTestId("bot-led-" + bot);
    const saved = () => page.waitForResponse(r => r.url().endsWith("/api/rail-prefs") && r.request().method() === "PUT");
    const menu = page.getByTestId("rail-pin-toggle");
    const toggle = async (bot: string, label: string) => {
      if (mobile) await longPress(page, cdp, bot);
      else await chip(bot).click({ button: "right" });
      assert.equal(await menu.innerText(), label);
      const save = saved();
      if (mobile) await menu.tap();
      else await page.keyboard.press("Enter");
      assert.equal((await save).status(), 200);
      await menu.waitFor({ state: "detached" });
      await page.waitForFunction(({ bot, pin }) =>
        (document.querySelector<HTMLElement>(`#ledbar button.led[data-bot="${bot}"]`)?.dataset.pinned === "true") === pin,
        { bot, pin: label === "Pin" || label === "ピン留め" });
    };
    await load(page, mobile ? "?theme=carbon" : "?theme=standard&mode=light");
    assert.deepEqual(await railOrder(page), order);
    const a = await centerOf(page, '[data-bot="Hoshi"].led');
    const b = await centerOf(page, '[data-bot="Kumo"].led');
    if (mobile) {
      await touch(cdp, "touchStart", a.x, a.y);
      await page.waitForSelector('[data-rail-drag="ready"]');
      assert.equal(await menu.count(), 0);
      await touch(cdp, "touchMove", b.x, b.y);
    } else {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(a.x + 5, a.y);
      assert.equal(await page.locator("[data-rail-drag]").count(), 0);
      await page.mouse.move(a.x + 6, a.y);
      assert.equal(await chip("Hoshi").getAttribute("data-rail-drag"), "moving");
      await page.mouse.move(b.x, b.y);
    }
    const moved = ["Kumo", "Hoshi", "Nami", "Sora", "Tsuki"];
    await page.waitForSelector('[data-rail-drag="moving"]');
    assert.deepEqual(await railOrder(page), moved, "preview before release");
    const save = saved();
    if (mobile) await touch(cdp, "touchEnd");
    else await page.mouse.up();
    assert.equal((await save).status(), 200);
    assert.equal(await chatOpen(page), false);
    assert.equal(await chip("all").getAttribute("aria-pressed"), "true");
    await arriveUnread(page, "Tsuki", "並び順の確認");
    await sleep(RAIL_SETTLE_MS + 100);
    assert.deepEqual(await railOrder(page), moved, "new messages respect manual order");
    await page.reload();
    await chip("Kumo").waitFor();
    assert.deepEqual(await railOrder(page), moved, "manual order survives reload");
    await toggle("Hoshi", mobile ? "ピン留め" : "Pin");
    await toggle("Hoshi", mobile ? "ピン留めを外す" : "Unpin");
    assert.deepEqual(await railOrder(page), moved);
    if (mobile) {
      await page.setViewportSize({ width: 320, height: 800 });
      await load(page, "?theme=eight");
      const p = await centerOf(page, '[data-bot="Hoshi"].led');
      await touch(cdp, "touchStart", p.x, p.y);
      for (const dx of [16, 36, 60, 82]) await touch(cdp, "touchMove", p.x - dx, p.y);
      await touch(cdp, "touchEnd");
      await page.waitForFunction(() => document.getElementById("ledbar")!.scrollLeft > 0);
      await sleep(480);
      assert.equal(await page.locator("[data-rail-drag], .rail-pin-menu").count(), 0);
      assert.deepEqual(await railOrder(page), moved);
      await chip("Hoshi").tap();
      assert.equal(await openedAgent(page), "Hoshi", "tap opens chat");
      await closeChat(page);
      // Pre-arm vertical scroll & pointercancel reset cleanly without opening menu or reordering.
      const v = await centerOf(page, '[data-bot="Hoshi"].led');
      await touch(cdp, "touchStart", v.x, v.y);
      await sleep(120);
      await touch(cdp, "touchMove", v.x, v.y + 18);
      await sleep(420);
      await touch(cdp, "touchEnd");
      assert.equal(await page.locator("[data-rail-drag], .rail-pin-menu").count(), 0);
      await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('#ledbar button.led[data-bot="Kumo"]')!;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 91, clientX: r.left + 8, clientY: r.top + 8 }));
        window.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 91 }));
      });
      await sleep(480);
      assert.equal(await page.locator("[data-rail-drag], .rail-pin-menu").count(), 0);
      // Check 0px horizontal overflow across required mobile widths (320, 360, 390, 412) in JA & EN.
      for (const lang of ["ja", "en"] as const) {
        await page.evaluate((l) => localStorage.setItem("swipedeck.lang", l), lang);
        await load(page, "?theme=carbon");
        for (const width of [320, 360, 390, 412]) {
          await page.setViewportSize({ width, height: 844 });
          await sleep(60);
          const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          assert.equal(ov, 0, `mobile ${width}px ${lang}: 0px horizontal overflow`);
        }
      }
      // Check Carbon AAA (>= 7.0:1) contrast and menu button >= 44px height & transparent tap highlight.
      await longPress(page, cdp, "Hoshi", 580);
      await page.waitForSelector('[data-testid="rail-pin-menu"]');
      const carbonAudit = await page.evaluate(() => {
        const parse = (raw: string): [number, number, number] => {
          const c = document.createElement("canvas");
          c.width = 1; c.height = 1;
          const x = c.getContext("2d")!;
          x.fillStyle = raw; x.fillRect(0, 0, 1, 1);
          const d = x.getImageData(0, 0, 1, 1).data;
          return [d[0]!, d[1]!, d[2]!];
        };
        const lum = ([r, g, b]: [number, number, number]) => {
          const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const ratio = (a: [number, number, number], b: [number, number, number]) => {
          const l1 = lum(a), l2 = lum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const menuEl = document.querySelector<HTMLElement>('[data-testid="rail-pin-menu"]')!;
        const btnEl = menuEl.querySelector<HTMLElement>("button")!;
        const headEl = menuEl.querySelector<HTMLElement>(".rail-pin-menu-head")!;
        const bg = parse(getComputedStyle(menuEl).backgroundColor);
        const btnFg = parse(getComputedStyle(btnEl).color);
        const headFg = parse(getComputedStyle(headEl).color);
        return {
          btnHeight: btnEl.getBoundingClientRect().height,
          btnTap: getComputedStyle(btnEl).getPropertyValue("-webkit-tap-highlight-color"),
          btnRatio: ratio(btnFg, bg),
          headRatio: ratio(headFg, bg),
        };
      });
      assert.ok(carbonAudit.btnHeight >= 44, `menu button height >= 44px (got ${carbonAudit.btnHeight})`);
      assert.equal(carbonAudit.btnTap, "rgba(0, 0, 0, 0)", "menu button tap highlight transparent");
      assert.ok(carbonAudit.btnRatio >= 7.0, `Carbon menu button AAA contrast >= 7.0 (got ${carbonAudit.btnRatio.toFixed(2)})`);
      assert.ok(carbonAudit.headRatio >= 7.0, `Carbon menu head AAA contrast >= 7.0 (got ${carbonAudit.headRatio.toFixed(2)})`);
      await page.locator('[data-testid="rail-pin-scrim"]').dispatchEvent("pointerdown");
      await menu.waitFor({ state: "detached" });
    } else {
      await chip("all").click({ button: "right" });
      assert.equal(await menu.count(), 0);
      await toggle("Sora", "Pin");
      await toggle("Nami", "Pin");
      const pinSave = saved();
      await chip("Sora").dragTo(chip("Nami"));
      assert.equal((await pinSave).status(), 200);
      await chip("Nami").dragTo(chip("Kumo"));
      assert.deepEqual(await shelfBots(page), ["Nami", "Sora"]);
      assert.equal(await chatOpen(page), false);
      await page.evaluate(() => localStorage.setItem("swipedeck.lang", "ja"));
      await load(page, "?theme=terminal");
      assert.deepEqual(await railOrder(page), ["Nami", "Sora", "Kumo", "Hoshi", "Tsuki"]);
      await chip("Nami").focus();
      await page.keyboard.press("Shift+F10");
      assert.equal(await menu.innerText(), "ピン留めを外す");
      await page.keyboard.press("Escape");
      assert.equal(await menu.count(), 0);
      for (const lang of ["ja", "en"] as const) {
        await page.evaluate((l) => localStorage.setItem("swipedeck.lang", l), lang);
        await load(page, "?theme=standard&mode=light");
        for (const width of [1280, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await sleep(60);
          const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          assert.equal(ov, 0, `desktop ${width}px ${lang}: 0px horizontal overflow`);
        }
      }
    }
    assert.deepEqual(errors, []);
    pass(mobile ? "D2" : "D1", "live drag, click protection, save, new message, reload, pin/unpin, theme");
    await ctx.close();
  }

  console.log(`\n${results.length} checks passed`);
} finally {
  await browser?.close().catch(() => {});
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
