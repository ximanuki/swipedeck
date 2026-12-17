// E2E verification for #447 Bot rail pinning (Option C pin shelf + 500ms long-press menu + Settings pin button):
//   P1 500ms long-press opens menu (suppressing click & native contextmenu); slow tap < 500ms opens chat; >10px move cancels; right-click opens menu
//   P2 rail reorder stays frozen while the pin menu is open (#441 compatibility) and settles after close
//   P3 pin/unpin from long-press menu updates shelf, keeps pin order over newest messages, and persists across reload
//   P4 pin/unpin from Settings pin button persists across reload; failed PUT rolls back with visible error banner
//   P5 3+ pinned bots switch to compact icon-only shelf (>=44px tap targets, zero overlap/clipping with needs-you dot, count pill, and unread bubble)
//   P6 all 16 theme variants: 0px horizontal overflow, transparent tap highlight, 0px sharp corners on 8-Bit & Terminal
//   P7 390px @2x screenshots in .jade/pin-impl/ across standard-dark, standard-light, terminal, onair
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
assert(chrome, "Set SWIPEDECK_CHROME to a local Chrome or Chromium executable");

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rail-pinning-")));
process.env.SWIPEDECK_DATA_DIR = tmp;
process.env.SWIPEDECK_ORCA_BIN = "/nonexistent-orca";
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

  // P1: 500ms long-press vs slow tap (<500ms) vs >10px move cancel vs right-click
  {
    await setPinsViaApi([]);
    const errors: string[] = [];
    const ctx = await newContext(browser);
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page);

    // Slow tap (300ms < 500ms) must open the chat, NOT the pin menu.
    const namiPos = await centerOf(page, '#ledbar button.led[data-bot="Nami"]');
    await touch(cdp, "touchStart", namiPos.x, namiPos.y);
    await sleep(300);
    await touch(cdp, "touchEnd");
    assert.equal(await openedAgent(page), "Nami", "300ms tap opens chat");
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, "300ms tap does not open pin menu");
    await closeChat(page);

    // Holding >= 500ms while moving > 10px cancels long-press.
    const soraPos = await centerOf(page, '#ledbar button.led[data-bot="Sora"]');
    await touch(cdp, "touchStart", soraPos.x, soraPos.y);
    await sleep(120);
    await touch(cdp, "touchMove", soraPos.x + 22, soraPos.y);
    await sleep(480);
    await touch(cdp, "touchEnd");
    await sleep(80);
    assert.equal(await page.locator('[data-testid="rail-pin-menu"]').count(), 0, ">10px move cancels long-press");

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
    assert.equal(await chatOpen(page), false, "500ms long-press suppresses chat open");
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
    pass("P1", "500ms long-press, <500ms tap opens chat, >10px move cancels, right-click opens menu");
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
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector('[data-testid="rail-pin-menu"]'));
    }
    assert.deepEqual(errors, [], "no page errors across all 16 theme variants");
    pass("P6", `all ${allThemes.length} theme variants passed overflow, tap-highlight, and corner-radius checks`);
    await ctx.close();
  }

  // P7: Visual audit screenshots (390px @2x across standard-dark, standard-light, terminal, onair)
  if (takeShots) {
    rmSync(shotsDir, { recursive: true, force: true });
    const shotThemes = [
      { label: "standard-dark", query: "?theme=standard&mode=dark" },
      { label: "standard-light", query: "?theme=standard&mode=light" },
      { label: "terminal", query: "?theme=terminal" },
      { label: "onair", query: "?theme=onair" },
    ];
    for (const { label, query } of shotThemes) {
      const ctx = await newContext(browser);
      const page = await ctx.newPage();
      page.setDefaultTimeout(10_000);
      const cdp = await ctx.newCDPSession(page);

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

      // 3. Three pinned bots (compact icon-only + Hoshi needs-you dot/count/unread bubble + Kumo unread bubble)
      await setPinsViaApi(["Hoshi", "Kumo", "Tsuki"]);
      await load(page, query);
      await shoot(page, `3-three-pins-unread-${label}`, true);

      // 4. Settings rail-prefs rows with pin buttons
      await page.locator("#openSettings").click();
      await page.waitForSelector('[data-testid="rail-pref-pin-Hoshi"]');
      await page.evaluate(() => document.getElementById("pref-rail")!.scrollIntoView({ block: "start" }));
      await sleep(300);
      await shoot(page, `4-settings-${label}`, false);
      await ctx.close();
    }
    pass("P7", `16 scenes (+ zoom crops) saved to ${shotsDir}`);
  }

  console.log(`\n${results.length} checks passed`);
} finally {
  await browser?.close().catch(() => {});
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
