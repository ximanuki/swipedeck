// Bot rail ordered by newest message: the real server and UI, with Orca as an in-memory runner only
// (SWIPEDECK_ORCA_BIN points nowhere). Bot names and words are made up.
//   R1 starting order: bots with a message newest first, the rest in the saved order below
//   R2 a message arriving under a finger: nothing moves or is rebuilt, the pressed bot opens
//   R3 the order moves once the rail has been quiet for RAIL_SETTLE_MS
//   R4 a tap that starts just after a move opens the bot drawn there before it
//   R5 a later tap opens what is drawn now
//   R6 bots slide with motion, and do not move at all under reduced motion
//   R7 all 16 theme variants: rail fits, no platform tap highlight, reorder draws cleanly
//   R8 390px shots before and after a reorder (standard dark/light, terminal, onair)
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { RAIL_LATE_TAP_MS, RAIL_SETTLE_MS } from "../../src/shared/rail-recent";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const chrome = [
  process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium", Bun.which("chromium"), Bun.which("google-chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(chrome, "Set SWIPEDECK_CHROME to a local Chrome or Chromium executable");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rail-recent-order-")));
process.env.SWIPEDECK_DATA_DIR = tmp;
process.env.SWIPEDECK_ORCA_BIN = "/nonexistent-orca";
const shots = resolve(process.env.SWIPEDECK_RAIL_SORT_SHOTS_DIR || join(import.meta.dir, "../../.jade/rail-sort-shots"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

// Orca lists them in this order; nobody saved a Settings order.
const BOTS = ["Hoshi", "Kumo", "Nami", "Sora", "Tsuki"] as const;
type Bot = (typeof BOTS)[number];
const botId = (b: string) => b.toLowerCase() + "-bot";
const chatId = (b: string) => b.toLowerCase() + "-home";
const channelOf = (b: string) => digest("orca", botId(b), b, chatId(b));
const entries: Record<string, RawAgentReadEntry[]> = Object.fromEntries(BOTS.map((b) => [chatId(b), []]));

let seq = 0;
const row = (agent: string, role: "owner" | "agent", text: string, at: number) => ({
  id: `seed-${String(++seq).padStart(4, "0")}`, agent, channel: channelOf(agent), title: "Home", source: "orca",
  role, status: "received", text, at, ...(role === "owner" ? { transport: "agent" } : {}),
});
const t0 = Date.now() - 3 * 3600_000;
// Sora's reply is the newest, then Nami's: R1 expects Sora, Nami, then Hoshi, Kumo, Tsuki as listed.
writeFileSync(join(tmp, "history.json.messages"), JSON.stringify({ v: 1, rows: [
  row("Nami", "owner", "棚の札は替えましたか？", t0),
  row("Nami", "agent", "はい、三段目まで替えました。", t0 + 60_000),
  row("Sora", "owner", "雲の写真を三枚選んで。", t0 + 120_000),
  row("Sora", "agent", "朝・昼・夕の三枚にしました。", t0 + 180_000),
] }) + "\n");

const item = {
  number: 77, status: "needs-you", title: "庭の水やり当番", owner: { name: "Hoshi" },
  chat: { id: chatId("Hoshi"), title: "Home", kind: "home" },
  question: { eventId: "rail-77", text: "今週の水やりは朝と夕方のどちらにしますか？" },
};
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "orca", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: buildAllowedHosts("127.0.0.1"), publicUrl: null, inboxStorePath: null, lexiconPath: null,
  historyStorePath: join(tmp, "history.json"), mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  ssePollMs: 400, chatUnreadSyncCooldownMs: 0, log: () => {},
  runner: async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: BOTS.map((b) => ({ id: botId(b), name: b, paused: false, chats: { count: 1 } })) });
      case "bot chats": {
        const b = args[args.indexOf("--bot") + 1]!;
        return ok({ bot: b, chats: [{ id: chatId(b), title: "Home", home: true, lastActivityAt: Date.now() }] });
      }
      case "bot item": {
        if (args[2] === "list") {
          const only = args.includes("--bot") ? args[args.indexOf("--bot") + 1] : undefined;
          const items = args.includes("in-progress") || (only && only !== "Hoshi") ? [] : [item];
          return ok({ items, counts: { needs_you: items.length } });
        }
        return ok({ item, events: [] });
      }
      case "agent read": return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: entries[args[2]!] ?? [] });
      case "agent send": {
        const id = args[args.indexOf("--id") + 1]!;
        const text = (args.find((a) => a.startsWith("--text=")) ?? "").slice("--text=".length);
        (entries[id] ??= []).push({ kind: "message", role: "user", text });
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      }
      default: throw new Error("Unexpected mock request " + args.slice(0, 2).join(" "));
    }
  },
});

const results: string[] = [];
const pass = (id: string, detail = "") => { const line = `PASS ${id}${detail ? " " + detail : ""}`; results.push(line); console.log(line); };

async function newContext(browser: Browser, reducedMotion: "reduce" | "no-preference"): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block", reducedMotion,
  });
}

function watch(page: Page, errors: string[]): void {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
}

async function load(page: Page, query: string): Promise<void> {
  await page.goto(server.url.origin + "/" + query, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #ledbar button.led[data-bot]");
  await page.evaluate(() => document.fonts.ready);
  // Record every redraw of the rail (time and order) for the checks below.
  await page.evaluate(() => {
    const w = window as unknown as { __railMoves: Array<{ at: number; order: string[] }> };
    w.__railMoves = [];
    const bar = document.getElementById("ledbar")!;
    new MutationObserver(() => {
      const order = [...bar.querySelectorAll<HTMLElement>("button.led[data-bot]")].map((b) => b.dataset.bot!);
      const last = w.__railMoves[w.__railMoves.length - 1];
      if (!last || last.order.join() !== order.join()) w.__railMoves.push({ at: performance.now(), order });
    }).observe(bar, { childList: true });
  });
  // The first draw comes before the newest-message times; wait for the order they give.
  await page.waitForFunction(() => {
    const r = document.querySelector<HTMLElement>("#ledbar button.led[data-bot]");
    return r?.dataset.bot !== "Hoshi" || false;
  }, null, { timeout: 8_000 }).catch(() => {});
  await sleep(700);
}

const railOrder = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")].map((b) => b.dataset.bot!));

async function rectOf(page: Page, bot: string) {
  return page.evaluate((b) => {
    const r = document.querySelector<HTMLElement>(`#ledbar button.led[data-bot="${b}"]`)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, bot);
}

/** The owner writes to `bot` from SWIPEDECK and the bot answers: its newest message is now. */
async function arrive(page: Page, bot: Bot, text: string): Promise<void> {
  const sent = await page.evaluate(async ({ agent, channel, text: tx, requestId }) => {
    const token = document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "";
    const r = await fetch("/api/agent/message", {
      method: "POST", headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": token },
      body: JSON.stringify({ agent, channel, text: tx, requestId, confirmSend: true }),
    });
    return r.ok;
  }, { agent: bot, channel: channelOf(bot), text: text + "？", requestId: randomUUID() });
  assert.equal(sent, true, "owner send for " + bot);
  entries[chatId(bot)]!.push({ kind: "message", role: "assistant", text });
  await app.chatUnread.syncPendingOrca({ force: true });
}

const touch = (cdp: CDPSession, type: "touchStart" | "touchEnd", x = 0, y = 0) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });

async function openedAgent(page: Page): Promise<string> {
  await page.waitForFunction(() => (document.getElementById("agentDialog") as HTMLDialogElement).open);
  await page.waitForFunction(() => !!document.getElementById("agentName")?.textContent?.trim());
  return (await page.locator("#agentName").textContent())!.trim();
}

async function closeChat(page: Page): Promise<void> {
  await page.locator("#agentClose").click();
  await page.waitForFunction(() => !(document.getElementById("agentDialog") as HTMLDialogElement).open);
}

async function shoot(page: Page, file: string): Promise<void> {
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, file), await page.screenshot({ animations: "disabled" }));
}

let browser: Browser | null = null;
try {
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--disable-gpu"] });

  // R1-R5 under reduced motion: nothing slides, so the late-tap rule is the only thing between a
  // tap and the bot that just jumped into its place.
  {
    const errors: string[] = [];
    const ctx = await newContext(browser, "reduce");
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page, "?theme=standard&mode=dark");

    assert.deepEqual(await railOrder(page), ["Sora", "Nami", "Hoshi", "Kumo", "Tsuki"]);
    pass("R1", "newest message first, the rest as Orca lists them");

    // R2: press Kumo, let Tsuki's message arrive, then lift.
    await page.evaluate(() => {
      for (const b of document.querySelectorAll<HTMLElement>("#ledbar button.led")) (b as unknown as { __kept: boolean }).__kept = true;
    });
    const kumo = await rectOf(page, "Kumo");
    await touch(cdp, "touchStart", kumo.x, kumo.y);
    const refreshed = page.waitForResponse((r) => r.url().includes("/api/agent/unread"), { timeout: 8_000 });
    await arrive(page, "Tsuki", "月の満ち欠けの表を作りました。");
    await refreshed;
    await page.waitForFunction(async () => {
      const r = await fetch("/api/agent/unread?sync=0").then((x) => x.json());
      return (r.lastAtByAgent?.Tsuki ?? 0) > 0;
    });
    await sleep(600);
    const held = await page.evaluate(() => ({
      order: [...document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")].map((b) => b.dataset.bot!),
      kept: [...document.querySelectorAll<HTMLElement>("#ledbar button.led")].every((b) => (b as unknown as { __kept?: boolean }).__kept === true),
    }));
    assert.deepEqual(held.order, ["Sora", "Nami", "Hoshi", "Kumo", "Tsuki"], "order holds under the finger");
    assert.equal(held.kept, true, "the rail is not rebuilt under the finger");
    await touch(cdp, "touchEnd");
    assert.equal(await openedAgent(page), "Kumo");
    pass("R2", "Tsuki's message arrived under the finger; Kumo opened and nothing moved");

    // R3: the order moves after the rail has been quiet.
    const releasedAt = Date.now();
    await closeChat(page);
    await page.waitForFunction(() => document.querySelector<HTMLElement>("#ledbar button.led[data-bot]")?.dataset.bot === "Tsuki", null, { timeout: 8_000 });
    const waited = Date.now() - releasedAt;
    assert.ok(waited >= RAIL_SETTLE_MS - 100, `moved only after the rail was quiet (${waited}ms)`);
    assert.deepEqual(await railOrder(page), ["Tsuki", "Sora", "Nami", "Hoshi", "Kumo"], "opening a chat is not a message");
    pass("R3", `moved ${waited}ms after the finger lifted (settle ${RAIL_SETTLE_MS}ms)`);
    assert.deepEqual(errors, [], "no page errors");
    await ctx.close();
  }

  // R4/R5 on a fresh page so no earlier touch is still settling.
  {
    const errors: string[] = [];
    const ctx = await newContext(browser, "reduce");
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    watch(page, errors);
    const cdp = await ctx.newCDPSession(page);
    await load(page, "?theme=standard&mode=dark");
    const before = await railOrder(page);
    const aim = before[1]!;
    const aimAt = await rectOf(page, aim);
    const last = before[before.length - 1]! as Bot;
    await arrive(page, last, "新しい地図を描きました。");
    await page.waitForFunction((b) => document.querySelector<HTMLElement>("#ledbar button.led[data-bot]")?.dataset.bot === b, last, { polling: "raf" });
    const under = await page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest("button.led") as HTMLElement | null)?.dataset.bot ?? "", aimAt);
    assert.notEqual(under, aim, `after the move another bot sits where ${aim} was (${under})`);
    await page.evaluate(() => {
      const w = window as unknown as { __downAt: number };
      document.addEventListener("pointerdown", () => { w.__downAt = performance.now(); }, { capture: true, once: true });
    });
    // About how long a person takes to land a tap they had already aimed.
    const sinceMove = await page.evaluate(() => performance.now() - (window as unknown as { __railMoves: Array<{ at: number }> }).__railMoves.at(-1)!.at);
    await sleep(Math.max(0, 250 - sinceMove));
    await touch(cdp, "touchStart", aimAt.x, aimAt.y);
    await touch(cdp, "touchEnd");
    const late = await page.evaluate(() => {
      const w = window as unknown as { __downAt: number; __railMoves: Array<{ at: number }> };
      return w.__downAt - w.__railMoves[w.__railMoves.length - 1]!.at;
    });
    assert.ok(late >= 0 && late < RAIL_LATE_TAP_MS, `tap started ${late.toFixed(0)}ms after the move`);
    assert.equal(await openedAgent(page), aim, "the late tap opens the bot drawn there before the move");
    pass("R4", `tap ${late.toFixed(0)}ms after the move opened ${aim}, not ${under}`);

    await closeChat(page);
    await sleep(RAIL_SETTLE_MS + RAIL_LATE_TAP_MS);
    const nowUnder = await page.evaluate(({ x, y }) => (document.elementFromPoint(x, y)?.closest("button.led") as HTMLElement | null)?.dataset.bot ?? "", aimAt);
    await touch(cdp, "touchStart", aimAt.x, aimAt.y);
    await touch(cdp, "touchEnd");
    assert.equal(await openedAgent(page), nowUnder, "a later tap opens what is drawn now");
    await closeChat(page);
    pass("R5", `a tap well after the move opened ${nowUnder}`);
    assert.deepEqual(errors, [], "no page errors");
    await ctx.close();
  }

  // R6: slide with motion, no movement under reduced motion.
  for (const motion of ["no-preference", "reduce"] as const) {
    const ctx = await newContext(browser, motion);
    const page = await ctx.newPage();
    await load(page, "?theme=standard&mode=light");
    const last = (await railOrder(page)).at(-1)! as Bot;
    await page.evaluate(() => {
      const w = window as unknown as { __anims: number };
      w.__anims = -1;
      const bar = document.getElementById("ledbar")!;
      new MutationObserver(() => {
        w.__anims = Math.max(w.__anims, bar.getAnimations({ subtree: true }).filter((a) => a.effect && (a.effect as KeyframeEffect).target instanceof HTMLButtonElement).length);
      }).observe(bar, { childList: true });
    });
    await arrive(page, last, "雨の記録をまとめました。");
    await page.waitForFunction((b) => document.querySelector<HTMLElement>("#ledbar button.led[data-bot]")?.dataset.bot === b, last);
    const anims = await page.evaluate(() => (window as unknown as { __anims: number }).__anims);
    if (motion === "reduce") assert.equal(anims, 0, "no slide under reduced motion");
    else assert.ok(anims > 0, "bots slide to their new place");
    pass("R6", `${motion}: ${anims} sliding bots`);
    await ctx.close();
  }

  // R7: all 16 variants.
  const themes = [{ id: "standard", mode: "dark" }, { id: "standard", mode: "light" }, ...surfaces.map((s) => ({ id: s.id, mode: s.mode }))];
  assert.equal(themes.length, 16);
  {
    const ctx = await newContext(browser, "reduce");
    const page = await ctx.newPage();
    const errors: string[] = [];
    watch(page, errors);
    for (const [i, { id, mode }] of themes.entries()) {
      await load(page, "?theme=" + id + (id === "standard" ? "&mode=" + mode : ""));
      const bot = (await railOrder(page)).at(-1)! as Bot;
      await arrive(page, bot, `${i + 1} 番目の確認が済みました。`);
      await page.waitForFunction((b) => document.querySelector<HTMLElement>("#ledbar button.led[data-bot]")?.dataset.bot === b, bot);
      const m = await page.evaluate(() => {
        const bar = document.getElementById("ledbar")!.getBoundingClientRect();
        const leds = [...document.querySelectorAll<HTMLElement>("#ledbar button.led")];
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          barHeight: Math.round(bar.height),
          inside: leds.every((b) => { const r = b.getBoundingClientRect(); return r.top >= bar.top - 0.5 && r.bottom <= bar.bottom + 0.5 && r.height > 20; }),
          highlight: [...new Set(leds.map((b) => getComputedStyle(b).getPropertyValue("-webkit-tap-highlight-color")))],
          names: leds.every((b) => !!b.querySelector(".name")?.textContent?.trim()),
        };
      });
      const label = id === "standard" ? `standard-${mode}` : id;
      assert.equal(m.overflow, 0, label + " page overflow");
      assert.equal(m.barHeight, 44, label + " rail height");
      assert.equal(m.inside, true, label + " bots inside the rail");
      assert.deepEqual(m.highlight, ["rgba(0, 0, 0, 0)"], label + " tap highlight");
      assert.equal(m.names, true, label + " names drawn");
    }
    assert.deepEqual(errors, [], "no page errors across themes");
    pass("R7", "16 variants: 0px overflow, 44px rail, transparent tap highlight, reorder drawn");
    await ctx.close();
  }

  // R8: shots before and after a reorder.
  {
    rmSync(shots, { recursive: true, force: true });
    const ctx = await newContext(browser, "no-preference");
    const page = await ctx.newPage();
    const set = [
      { label: "standard-dark", query: "?theme=standard&mode=dark" },
      { label: "standard-light", query: "?theme=standard&mode=light" },
      { label: "terminal", query: "?theme=terminal" },
      { label: "onair", query: "?theme=onair" },
    ];
    for (const { label, query } of set) {
      await load(page, query);
      await sleep(300);
      await shoot(page, `rail-390-${label}-before.png`);
      const bot = (await railOrder(page)).at(-1)! as Bot;
      await arrive(page, bot, "写真の色味を整えました。");
      await page.waitForFunction((b) => document.querySelector<HTMLElement>("#ledbar button.led[data-bot]")?.dataset.bot === b, bot);
      await sleep(500);
      await shoot(page, `rail-390-${label}-after.png`);
    }
    pass("R8", "8 shots in " + shots);
    await ctx.close();
  }

  console.log(`\n${results.length} checks passed`);
} finally {
  await browser?.close().catch(() => {});
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
