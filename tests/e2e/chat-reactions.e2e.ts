// Browser -> real Inbox ledger -> poll + reverse reactions. No external provider or media.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { decodePngRgba } from "../../scripts/build";
import { surfaces } from "../../src/client/surfaces";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { STARTER_CHAT_REACTIONS } from "../../src/shared/agent-chat";
import { relativeLuminance } from "../../src/shared/color-engine";

const executablePath = [process.env.SWIPEDUCK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome")].find((p): p is string => !!p && existsSync(p));
assert(executablePath, "Chrome/Chromium required");
const shots = process.env.SWIPEDUCK_CAPTURE_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const agent = "Studio";
// The server reads this clock: moving it past the 90 s presence window disconnects the Inbox agent.
const realNow = Date.now;
let clockSkew = 0;
Date.now = () => realNow() + clockSkew;
const secret = crypto.randomUUID() + crypto.randomUUID();
let calls = 0;
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, demoMode: false, demoShareEnabled: false,
  allowedHosts: ["127.0.0.1"], publicUrl: null, inboxStorePath: null, historyStorePath: null, lexiconPath: null,
  inboxToken: secret, botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => { calls++; throw Error("unexpected provider call"); },
});
const root = server.url.origin;
const post = async (path: string, body: object, inbox = false) => {
  const res = await fetch(root + path, { method: "POST", headers: { "content-type": "application/json",
    ...(inbox ? { authorization: "Bearer " + secret } : { origin: root, "x-swipedeck-token": app.token }) },
    body: JSON.stringify(body) });
  assert.equal(res.status, 200, path);
  return res.json() as Promise<any>;
};
const chat = (data: object = {}) => post("/api/inbox/chat", { agent, channelId: "studio-review", session: "デザイン相談", action: "poll", ...data }, true);
const target = "#agentFeed .thread-line[data-role=agent]:last-child";
const chatThemes = [{ id: "standard", mode: "light" }, { id: "standard", mode: "dark" }, ...surfaces];
const ownerRow = "#agentFeed .thread-line[data-role=owner]";
const pill = ".chat-reaction-pill";
const menu = "#agentMsgMenu";
const bar = ".chat-reaction-undo";
const chip = (emoji: string) => target + ' .thread-reaction[data-emoji="' + emoji + '"]:not([data-pending])';
const option = (emoji: string) => pill + ' button[data-emoji="' + emoji + '"]';
const sends: string[] = [];
const updates: string[] = [];
const errors: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true });
async function pageFor(width: number, height: number, locale = "ja-JP", reducedMotion: "reduce" | "no-preference" = "reduce") {
  const mobile = width < 900;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile,
    locale, deviceScaleFactor: 2, reducedMotion, serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  page.on("request", req => {
    if (req.url().endsWith("/api/agent/message")) sends.push(req.postDataJSON().text);
    if (req.url().endsWith("/api/agent/reaction")) updates.push(req.postDataJSON().action);
  });
  page.on("pageerror", e => errors.push(e.message));
  return page;
}
async function open(p: Page, theme = "carbon", ready = target) {
  await p.goto(root + "/?theme=" + theme);
  await p.locator("body[data-ready] #card .bot-chip").click();
  await p.locator(ready).waitFor();
  await p.evaluate(() => document.fonts.ready);
}
async function trigger(p: Page, row = target) {
  await p.locator(row + " .thread-actions-trigger").press("Enter");
  await p.locator(menu).waitFor();
}
async function choose(p: Page, emoji: string) {
  await trigger(p);
  await p.locator(option(emoji)).click();
}
async function hold(p: Page, row = target) {
  await p.locator(row + " .thread-copy").evaluate(el => el.scrollIntoView({ block: "center" }));
  await p.waitForTimeout(240);
  const b = (await p.locator(row + " .thread-copy").boundingBox())!;
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + 22, y: b.y + 18 }] });
  await p.waitForTimeout(470);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await p.locator(menu).waitFor();
}
/** The ring the eye sees on the focused control (none after a touch, back with the first key). */
const ring = (p: Page) => p.evaluate(async () => {
  await Promise.allSettled(document.activeElement!.getAnimations().map(a => a.finished));
  const cs = getComputedStyle(document.activeElement!);
  return cs.outlineStyle === "none" ? 0 : parseFloat(cs.outlineWidth);
});
/** A few pages at once: each has its own viewport and state, and none of these cases sends anything. */
async function batches<T>(items: readonly T[], run: (item: T) => Promise<void>, size = 4) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(run));
}
async function shot(p: Page, name: string) {
  if (shots) await p.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
async function checkMenu(page: Page, row = target, label = "") {
  assert.deepEqual(await page.locator(pill + " button").allTextContents(), [...STARTER_CHAT_REACTIONS, "＋"]);
  await page.evaluate(() => Promise.allSettled(document.getElementById("agentDialog")!.getAnimations({ subtree: true }).map(a => a.finished)));
  const state = await page.evaluate(row => {
    const dialog = document.getElementById("agentDialog")!;
    const card = document.getElementById("agentMsgMenu")!;
    const strip = document.querySelector<HTMLElement>(".chat-reaction-pill")!;
    const d = dialog.getBoundingClientRect();
    const m = card.getBoundingClientRect();
    const s = document.querySelector(".chat-msg-scrim")!.getBoundingClientRect();
    const p = strip.getBoundingClientRect();
    const preview = document.querySelector<HTMLElement>(".chat-msg-preview")!;
    // The lifted bubble: the pressed one where it is, or its copy when it had to move.
    const lifted = (preview.hidden ? document.querySelector(row + " .thread-copy")! : preview).getBoundingClientRect();
    const area = (a: DOMRect, b: DOMRect) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const buttons = [...card.querySelectorAll("button"), ...strip.querySelectorAll("button")];
    return {
      side: card.dataset.side, above: p.bottom <= s.top && s.bottom <= m.top,
      moved: !preview.hidden, empty: document.querySelector(".chat-msg-scrim")!.hasAttribute("data-empty"),
      cut: preview.querySelector("[data-cut]") !== null, scrolls: card.scrollHeight > card.clientHeight + 1,
      clipped: [m, s, p, lifted].some(r => !r.width || !r.height || r.top < Math.max(0, d.top) || r.left < Math.max(0, d.left) ||
        r.bottom > Math.min(innerHeight, d.bottom) || r.right > Math.min(innerWidth, d.right)),
      overlap: [area(lifted, m), area(lifted, p), area(s, m), area(s, p), area(m, p)],
      overflow: Math.max(...[document.documentElement, card, dialog, document.getElementById("agentFeed")!].map(el => el.scrollWidth - el.clientWidth)),
      touch: buttons.every(el => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") === "rgba(0, 0, 0, 0)" &&
        el.getBoundingClientRect().width >= 44 && el.getBoundingClientRect().height >= 44),
      opacity: getComputedStyle(strip).opacity, boxes: [p, lifted, m].map(r => [r.x, r.y, r.width, r.height].map(Math.round)),
    };
  }, row);
  const { width, height } = page.viewportSize()!;
  console.log("geometry", `${width}x${height}`, label, JSON.stringify(state));
  assert.deepEqual(state.overlap, [0, 0, 0, 0, 0], "0 px² between the lifted bubble, the bar and the menu");
  assert(state.opacity === "1" && !state.clipped && !state.empty && state.overflow === 0 && state.touch);
  if ([390, 1440].includes(page.viewportSize()!.width)) assert(state.above);
}
async function contrast(page: Page, selector: string) {
  return page.locator(selector).evaluateAll(elements => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (css: string) => { ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); };
    const lum = () => {
      const d = ctx.getImageData(0, 0, 1, 1).data;
      const lin = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      return .2126 * lin(d[0]! / 255) + .7152 * lin(d[1]! / 255) + .0722 * lin(d[2]! / 255);
    };
    return elements.map(el => {
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      paint("white");
      for (const layer of chain.reverse()) paint(getComputedStyle(layer).backgroundColor);
      const bg = lum();
      paint(getComputedStyle(el).color);
      const fg = lum();
      return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
    });
  });
}
async function checkQueuedContrast(channel: string) {
  const queued = '#agentFeed .thread-line.out[data-state="queued"] .thread-copy';
  await post("/api/agent/message", { agent, channel, requestId: crypto.randomUUID(), confirmSend: true, text: "了解！" });
  await batches(chatThemes, async ({ id, mode }) => {
    const p = await pageFor(390, 844);
    await open(p, id + "&mode=" + mode, queued);
    const bubble = p.locator(queued);
    assert.equal(await bubble.textContent(), "了解！");
    const [ratio] = await contrast(p, queued);
    console.log("queued contrast", id, mode, ratio);
    assert(ratio !== undefined && ratio >= 4.5, id + " queued message");
    if (id === "sky") {
      assert.equal(await p.locator('html[data-design="sky"][data-mode="dark"]').count(), 1);
      assert.equal(await p.evaluate(() => devicePixelRatio), 2);
      const { width, rgba } = decodePngRgba(await bubble.screenshot());
      const luminance = (x: number, y: number) => {
        const i = 4 * (y * width + x);
        return relativeLuminance([rgba[i]! / 255, rgba[i + 1]! / 255, rgba[i + 2]! / 255]);
      };
      // Sample the flat top padding and the brightest ink inside the first line at 2x.
      const fill = luminance(Math.floor(width / 2), 10);
      let ink = 0;
      for (let y = 20; y < 60; y++) for (let x = 28; x < width - 28; x++) {
        ink = Math.max(ink, luminance(x, y));
      }
      const rendered = (ink + .05) / (fill + .05);
      console.log("Sky queued PNG contrast", rendered);
      assert(rendered >= 4.5, "Sky queued message at 2x");
    }
    await p.close();
  });
}
function receivesTaps(el: Element) {
  const r = el.getBoundingClientRect();
  return ([[0, 0], [0, -21], [0, 21], [-21, 0], [21, 0]] as const).every(([x, y]) =>
    el.contains(document.elementFromPoint(r.left + r.width / 2 + x, r.top + r.height / 2 + y)));
}
/** The font's advance can be centered even when the painted emoji is off-center. */
async function checkEmojiCenter(page: Page) {
  const badge = page.locator(".thread-reaction-badge");
  const calibration = await badge.evaluate(el => {
    const { style } = document.getElementById("agentDialog")!;
    const x = style.getPropertyValue("--reaction-emoji-x");
    const indent = getComputedStyle(el).textIndent;
    try {
      style.setProperty("--reaction-emoji-x", "0px");
      return { x, indent, symmetric: getComputedStyle(el).textIndent };
    } finally {
      style.setProperty("--reaction-emoji-x", x);
    }
  });
  console.log("reaction calibration", calibration);
  assert.match(calibration.x, /^-?[0-3](?:\.5)?px$/);
  assert.equal(calibration.indent, `${2 * parseFloat(calibration.x)}px`);
  assert.equal(calibration.symmetric, "0px");
  const box = (await badge.boundingBox())!;
  const clip = { x: Math.floor(box.x), y: Math.floor(box.y), width: box.width + 1, height: box.height + 1 };
  const ink = decodePngRgba(await page.screenshot({ clip }));
  const blank = decodePngRgba(await page.screenshot({ clip, style: ".thread-reaction-badge { font-size: 0 !important }" }));
  const scale = ink.width / clip.width;
  let left = ink.width, top = ink.height, right = 0, bottom = 0;
  for (let y = 0; y < ink.height; y++) for (let x = 0; x < ink.width; x++) {
    const i = 4 * (y * ink.width + x);
    // Repainting the curved edge can round a color channel up or down by one.
    if ([0, 1, 2].every(c => Math.abs(ink.rgba[i + c]! - blank.rgba[i + c]!) <= 1)) continue;
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
  }
  assert(right > left && bottom > top, "emoji is visible");
  const dx = clip.x + (left + right) / (2 * scale) - (box.x + box.width / 2);
  const dy = clip.y + (top + bottom) / (2 * scale) - (box.y + box.height / 2);
  console.log("emoji offset", dx, dy);
  assert(Math.abs(dx) <= 1 && Math.abs(dy) <= 1, `emoji offset (${dx}, ${dy}) CSS px`);
}
async function checkBadge(page: Page, retro: boolean, pending: boolean) {
  const badge = page.locator(".thread-reaction-badge");
  const style = await badge.evaluate(el => {
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const hit = el.parentElement!.getBoundingClientRect();
    return {
      size: [box.width, box.height], target: [hit.width, hit.height],
      dx: box.left + box.width / 2 - hit.left - hit.width / 2,
      dy: box.top + box.height / 2 - hit.top - hit.height / 2,
      align: [cs.alignItems, cs.justifyContent], border: cs.borderTopWidth, line: cs.borderTopStyle,
      radius: cs.borderTopLeftRadius, curve: cs.getPropertyValue("corner-shape"),
      tap: cs.getPropertyValue("-webkit-tap-highlight-color"),
    };
  });
  assert.deepEqual(style.size, [29, 26]);
  assert.deepEqual(style.target, [44, 44]);
  assert.equal(style.dx, 0);
  assert.equal(style.dy, 0);
  assert.deepEqual(style.align, ["center", "center"]);
  assert.equal(style.border, pending ? "1px" : "0px");
  assert.equal(style.line, pending ? "dashed" : "none");
  assert.equal(style.radius, retro ? "0px" : "999px");
  if (!retro) assert(style.curve === "round" || style.curve === "superellipse(1)");
  assert.equal(style.tap, "rgba(0, 0, 0, 0)");
}
/** Mix old-format thread responses with current ones. The last entry wins even with clock skew. */
async function checkCorners() {
  const thread = () => post("/api/agent/thread", { agent });
  const { selected: channel, messages } = await thread();
  const bot = messages.at(-1);
  const requestId = crypto.randomUUID();
  await post("/api/agent/message", { agent, channel, requestId, confirmSend: true, text: "この案でお願いします。" });
  await chat({ action: "reply", replyTo: requestId, requestId: crypto.randomUUID(), text: "了解！" });
  const [owner, short] = (await thread()).messages.slice(-2);
  await chat({ action: "react", messageId: owner.id, emoji: "❤️" });
  for (const messageId of [bot.id, short.id]) {
    await post("/api/agent/reaction", { agent, channel, messageId, emoji: "👍", action: "add" });
  }
  const dir = process.env.SWIPEDUCK_CORNER_SHOTS_DIR;
  if (dir) mkdirSync(dir, { recursive: true });
  const themes = { carbon: "carbon", "standard-light": "standard&mode=light" };
  const sizes = [[390, 844], [320, 568], [844, 390], [412, 915]] as const;
  const cases = sizes.flatMap(([width, height]) => Object.entries(themes).flatMap(([name, theme]) =>
    ["ja-JP", "en-US"].map(locale => ({ width, height, name, theme, locale }))));
  await batches(cases, async ({ width, height, name, theme, locale }) => {
    const p = await pageFor(width, height, locale);
    const label = `${name}-${locale}-${width}x${height}`;
    const capture = async (suffix: string) => {
      if (dir && width !== 412) await p.screenshot({ path: join(dir, label + "-" + suffix + ".png"), scale: "css", animations: "disabled" });
    };
    await p.route("**/api/agent/thread", async route => {
      const response = await route.fetch();
      const json = await response.json();
      const row = json.messages.find((m: { id: string }) => m.id === bot.id);
      const [last] = row.reactions;
      row.reactions = [{ emoji: "👀", by: "owner", at: last.at + 1 }, { ...last, by: "agent" }, last];
      await route.fulfill({ response, json });
    });
    await open(p, theme);
    const rows = p.locator("#agentFeed .thread-line");
    const badges = rows.locator(".thread-reaction-badge");
    await rows.nth(1).locator("button.thread-reaction").waitFor();
    assert.deepEqual(await badges.allTextContents(), ["👍", "👍", "❤️", "👍"]);
    for (const phase of ["saved", "pending"]) {
      if (phase === "pending") {
        await choose(p, "🔥");
        await p.locator(target + " .thread-reaction[data-pending]").waitFor();
        assert.deepEqual(await badges.allTextContents(), ["👍", "👍", "❤️", "🔥"]);
        await rows.last().evaluate(el => el.scrollIntoView({ block: "end" }));
        await capture("pending");
      }
      const metrics = await rows.evaluateAll(lines => lines.map(line => {
        const body = line.querySelector(".thread-copy")!;
        const b = body.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(body);
        const last = Math.max(...Array.from(range.getClientRects(), r => r.bottom));
        const hit = line.querySelector(".thread-reaction")!.getBoundingClientRect();
        const badge = line.querySelector(".thread-reaction-badge")!.getBoundingClientRect();
        const next = line.nextElementSibling?.querySelector(".thread-copy")?.getBoundingClientRect();
        return {
          overlap: b.bottom - badge.top, inset: b.right - badge.right,
          textGap: badge.top - last, metaGap: line.querySelector(".thread-meta")!.getBoundingClientRect().top - badge.bottom,
          nextGap: next ? next.top - badge.bottom : null, height: badge.height, width: badge.width,
          hitW: hit.width, hitH: hit.height,
          overflow: Math.max(...[document.documentElement, document.getElementById("agentDialog")!, line.parentElement!, line,
            line.querySelector(".thread-reactions")!].map(el => el.scrollWidth - el.clientWidth),
            -hit.left, hit.right - innerWidth, b.left - hit.left, hit.right - b.right),
        };
      }));
      console.log("corners", label, phase, JSON.stringify(metrics));
      for (const m of metrics) {
        assert(m.overlap === 9 && m.inset >= 0 && m.inset <= 12);
        assert(m.width === 29 && m.height === 26);
        assert(m.textGap > 0 && m.metaGap > 0 && (m.nextGap === null || m.nextGap > 0));
        assert(m.hitW >= 44 && m.hitH >= 44 && m.overflow === 0);
      }
      if (phase === "pending") {
        await p.locator(bar + " [data-action=undo]").tap();
        assert.deepEqual(await badges.allTextContents(), ["👍", "👍", "❤️", "👍"]);
        continue;
      }
      for (const i of [1, 2, 3]) {
        const chip = rows.nth(i).locator(".thread-reaction");
        await chip.evaluate(el => el.scrollIntoView({ block: "center" }));
        assert(await chip.evaluate(receivesTaps), "the center and transparent edges of each 44px target receive taps");
        if (i === 1) {
          if (width > height) await rows.nth(i).evaluate(el => el.scrollIntoView({ block: "start" }));
          await capture("legacy");
        }
        if (i === 2 && width > height) await capture("owner");
        if (i === 3 && width !== 390) await capture("short");
      }
    }
    await p.close();
  });
  console.log("PASS single corner badges, legacy responses, Undo, hit testing, final lines, timestamps and following bubbles");
}

/** The agent is away: the chat stays open, and reactions wait in the ledger like messages do. */
async function disconnected() {
  const thread = async () => post("/api/agent/thread", { agent });
  const messages = (await thread()).messages;
  const bot = messages.at(-1).id;
  const owner = messages.at(-2).id;
  await chat({ ack: ((await chat()).events ?? []).map((e: any) => e.id) });
  for (const r of messages.at(-1).reactions ?? []) {
    if (r.by === "owner") await post("/api/agent/reaction", { agent, channel: (await thread()).selected, messageId: bot, emoji: r.emoji, action: "remove" });
    else await chat({ action: "react", messageId: bot, emoji: r.emoji, remove: true });
  }
  await chat({ action: "react", messageId: owner, emoji: "👍" });
  await chat({ action: "react", messageId: bot, emoji: "👀" });
  await chat({ action: "react", messageId: bot, emoji: "👍" });
  clockSkew = 91_000;
  const { connected, state, closed } = (await thread()).channels[0];
  assert.deepEqual({ connected, state, closed: !!closed }, { connected: false, state: "open", closed: false });
  const banner = "#agentStatus[data-inbox-offline]";
  const cases = ([[320, 568], [844, 390], [390, 844]] as const).flatMap(([width, height]) =>
    ["carbon", "standard&mode=light"].flatMap(theme => ["ja-JP", "en-US"].map(locale => ({ width, height, theme, locale }))));
  await batches(cases, async ({ width, height, theme, locale }) => {
    const p = await pageFor(width, height, locale, theme === "carbon" ? "no-preference" : "reduce");
    await open(p, theme);
    await p.locator(banner).waitFor();
    await p.locator(ownerRow + ' .thread-reaction[data-emoji="👍"]').waitFor();
    await p.locator(chip("👍")).waitFor();
    assert.deepEqual(await p.locator(target + " .thread-reaction").allTextContents(), ["👍"]);
    for (const row of [ownerRow, target]) {
      const label = [theme, locale, row === target ? "bot" : "owner"].join(" ");
      await hold(p, row);
      await checkMenu(p, row, label);
      assert(await p.locator(banner).isVisible());
      assert.equal(await ring(p), 0);
      if (theme === "carbon" && locale === "ja-JP" && width === 320) await shot(p, row === target ? "06-320-disconnected-bot" : "07-320-disconnected-owner");
      if (theme === "carbon" && locale === "ja-JP" && width === 844) await shot(p, row === target ? "08-844-disconnected-bot" : "09-844-disconnected-owner");
      await p.keyboard.press("Escape");
      await p.locator(menu).waitFor({ state: "hidden" });
    }
    // A bubble partly under the header or the banner: brought forward clear of both.
    if (theme === "carbon") for (const row of [ownerRow, target]) for (const share of [0, .5, 1]) {
      await p.locator("#agentFeed").evaluate((el, share) => { el.scrollTop = (el.scrollHeight - el.clientHeight) * share; }, share);
      await p.waitForTimeout(80);
      await trigger(p, row);
      await checkMenu(p, row, [theme, locale, row === target ? "bot" : "owner", "scroll", share].join(" "));
      await p.keyboard.press("Escape");
      await p.locator(menu).waitFor({ state: "hidden" });
    }
    // The Undo bar and the chips keep full-size targets without a sideways scroll.
    await choose(p, "👀");
    const targets = await p.locator(bar + " button, button.thread-reaction, .thread-reaction[data-pending]").evaluateAll(els =>
      els.map(el => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, in: r.left >= 0 && r.right <= innerWidth }; }));
    assert(targets.length >= 3 && targets.every(r => r.w >= 44 && r.h >= 44 && r.in), JSON.stringify(targets));
    assert.equal(await p.evaluate(() => Math.max(...[document.documentElement, document.getElementById("agentDialog")!,
      document.getElementById("agentFeed")!, document.querySelector(".chat-reaction-undo")!].map(el => el.scrollWidth - el.clientWidth))), 0);
    if (theme === "carbon" && locale === "ja-JP" && width === 320) await shot(p, "10-320-disconnected-undo");
    await p.locator(bar + " [data-action=undo]").click();
    assert.deepEqual(await p.locator(target + " span.thread-reaction:not([data-owner])").allTextContents(), ["👍"]);
    await p.close();
  });
  const p = await pageFor(390, 844);
  await open(p);
  const before = updates.length;
  await hold(p);
  await p.locator(pill + " > button").tap();
  assert.equal(await p.locator(menu + "[data-picker] button").count(), 72);
  await p.locator(menu + ' [data-emoji="🎉"]').tap();
  assert.equal(await ring(p), 0, "no focus ring on the Undo bar after a tap");
  await p.locator(bar + " [data-action=undo]").tap();
  await p.waitForTimeout(3200);
  assert.equal(updates.length, before);
  await hold(p);
  await p.locator(option("👀")).tap();
  await p.locator('.thread-reaction[data-pending][data-emoji="👀"]').waitFor();
  assert.match(await p.locator(bar).innerText(), /3秒後に送信/);
  await shot(p, "11-disconnected-undo-replacement");
  await p.locator(bar + " [data-action=send]").tap();
  await p.locator(chip("👀")).waitFor();
  assert.deepEqual(await p.locator(target + " .thread-reaction").allTextContents(), ["👀"]);
  await shot(p, "12-disconnected-replaced");
  await open(p);
  await p.locator(chip("👀")).tap();
  await p.locator(target + " .thread-reaction").waitFor({ state: "detached" });
  assert.deepEqual(updates.slice(before), ["add", "remove"]);
  assert.equal((await thread()).channels[0].connected, false);
  const events = (await chat()).events;
  assert.deepEqual(events.map((e: any) => [e.messageId, e.emoji]), [[bot, "👀"]]);
  assert.equal((await thread()).channels[0].connected, true);
  await p.close();
  console.log("PASS disconnected Inbox: badges, bar, picker, undo, send now, replace, toggle off, delivery on the next poll");
}
try {
  const { ask } = app.inbox!.create({ agent, session: "デザイン相談", title: "公開前の確認",
    question: "新しい案内ページを確認しますか？", options: [{ label: "確認する" }, { label: "あとで" }] });
  await chat({ askId: ask.id });
  const channel = (await post("/api/agent/thread", { agent })).selected;
  const requestId = crypto.randomUUID();
  await post("/api/agent/message", { agent, channel, requestId, confirmSend: true, text: "案内ページの写真がもう少し目に入るようにできますか？" });
  await chat({ action: "reply", replyTo: requestId, requestId: crypto.randomUUID(),
    text: "見出しを短くして、写真を大きくしました。この案で公開準備を進めますか？" });
  const messageId = (await post("/api/agent/thread", { agent })).messages.at(-1).id;
  await batches([[320, 568], [412, 915], [844, 390], [1280, 800], [1440, 900]] as const, async ([width, height]) => {
    const p = await pageFor(width, height);
    await open(p, width === 1440 ? "standard&mode=light&scheme=cobalt" : "carbon");
    await p.locator(target + " .thread-copy").click({ button: "right" });
    await p.locator(pill).waitFor();
    await checkMenu(p);
    if (width === 320) {
      const strip = p.locator(pill + " > div");
      assert(await strip.evaluate(el => el.scrollWidth > el.clientWidth));
      await p.locator(option("🔥")).scrollIntoViewIfNeeded();
      assert(await strip.evaluate(el => el.scrollLeft > 0));
    }
    if (width === 1440) await shot(p, "05-standard-light-menu");
    await p.close();
  });
  const p = await pageFor(390, 844);
  await open(p);
  await hold(p);
  await checkMenu(p);
  assert.equal(await ring(p), 0, "no focus ring after a long press");
  await p.keyboard.press("ArrowDown");
  assert.equal(await ring(p), 2, "the first key brings the ring back");
  await p.keyboard.press("Escape");
  await hold(p);
  assert.equal(await ring(p), 0);
  await shot(p, "01-carbon-menu");
  await p.locator(pill + " > button").tap();
  assert.equal(await p.locator(menu + "[data-picker] button").count(), 72);
  assert.equal(await ring(p), 0, "no focus ring on a tapped picker");
  await shot(p, "02-carbon-picker");
  await p.locator(menu + ' [data-emoji="😂"]').tap();
  assert.match(await p.locator(bar).innerText(), /3秒後に送信/);
  await p.locator('.thread-reaction[data-pending][data-emoji="😂"]').waitFor();
  await p.locator(bar + " [data-action=undo]").tap();
  await p.waitForTimeout(3200);
  assert.equal(await p.locator(".thread-reaction[data-pending]").count(), 0);
  assert.equal(updates.length + sends.length + calls, 0);
  assert.equal((await chat()).events, undefined);
  console.log("PASS picker, undo, zero requests and events");
  await choose(p, "👀");
  await shot(p, "03-carbon-countdown");
  await p.locator(bar + " [data-action=send]").tap();
  await p.locator(chip("👀")).waitFor();
  const event = (await chat()).events[0];
  assert.equal(event.messageId, messageId);
  assert.equal(event.emoji, "👀");
  await chat({ ack: [event.id] });
  await open(p);
  await p.locator(chip("👀")).waitFor();
  const bodyNode = await p.locator(target + " .thread-copy").elementHandle();
  await p.locator("#agentDraft").focus();
  await chat({ action: "react", messageId, emoji: "👀" });
  await p.locator(target + ' span.thread-reaction[data-emoji="👀"]').waitFor({ timeout: 2200 });
  assert.deepEqual(await p.locator(target + " .thread-reaction").allTextContents(), ["👀"]);
  await chat({ action: "react", messageId, emoji: "👍" });
  await p.locator(chip("👍")).waitFor();
  assert(await bodyNode!.evaluate(el => el.isConnected));
  assert(await p.locator("#agentDraft").evaluate(el => el === document.activeElement));
  await p.locator("#agentDraft").blur();
  await shot(p, "04-carbon-replaced");
  assert.equal(await p.locator("#agentFeed .thread-line").count(), 2);
  const shown = p.locator(target + " .thread-reaction");
  assert.deepEqual(await shown.allTextContents(), ["👍"]);
  assert.equal((await chat()).events, undefined);
  const start = Date.now();
  await choose(p, "🔥");
  assert.deepEqual(await shown.allTextContents(), ["🔥"]);
  await p.locator(chip("🔥")).waitFor();
  assert(Date.now() - start >= 2900);
  await choose(p, "👀");
  assert.deepEqual(await shown.allTextContents(), ["👀"]);
  await p.locator(bar + " [data-action=undo]").tap();
  assert.deepEqual(await shown.allTextContents(), ["🔥"]);
  await choose(p, "👍");
  let releaseWrite!: () => void;
  const delayWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  await p.route("**/api/agent/reaction", async route => {
    await delayWrite;
    await route.continue();
  }, { times: 1 });
  await p.locator(bar + " [data-action=send]").tap();
  assert.deepEqual(await shown.allTextContents(), ["👍"], "no flash of the previous emoji before the receipt");
  releaseWrite();
  await p.locator(chip("👍")).waitFor();
  assert.deepEqual(await shown.allTextContents(), ["👍"]);
  await choose(p, "👍");
  await shown.waitFor({ state: "detached" });
  assert.deepEqual(updates, ["add", "add", "add", "remove"]);
  assert.deepEqual((await chat()).events.map((e: any) => e.emoji), ["🔥", "👍"]);
  console.log("PASS send now, reload, live reverse, replacement, Undo, silent removal, expiry");
  await post("/api/agent/reaction", { agent, channel, messageId, emoji: "👍", action: "add" });
  for (const { id, mode } of chatThemes) {
    await open(p, id + "&mode=" + mode);
    const retro = id === "eight" || id === "terminal";
    await checkBadge(p, retro, false);
    assert(await shown.evaluate(receivesTaps), id + " reaction target");
    if (id === "carbon" || (id === "standard" && mode === "light")) await checkEmojiCenter(p);
    await trigger(p);
    const shape = await p.locator(pill).evaluate(el => {
      const cs = getComputedStyle(el);
      return [cs.borderTopLeftRadius, cs.getPropertyValue("corner-shape")];
    });
    const ratios = await contrast(p, ".chat-reaction-pill button, .chat-msg-menu-item, .thread-reaction-badge");
    await p.locator(option("👀")).click();
    await checkBadge(p, retro, true);
    ratios.push(...await contrast(p, ".thread-reaction-badge, .chat-reaction-undo > *"));
    const styles = await p.locator(".chat-reaction-undo, .chat-reaction-undo button").evaluateAll(els =>
      els.map(el => {
        const cs = getComputedStyle(el);
        return [cs.borderTopLeftRadius, cs.getPropertyValue("corner-shape"), cs.getPropertyValue("-webkit-tap-highlight-color")];
      }));
    const min = Math.min(...ratios);
    assert.deepEqual(await shown.allTextContents(), ["👀"]);
    console.log(id, mode, "minimum contrast", min.toFixed(2), shape);
    assert(ratios.length >= 13 && min >= 4.5);
    if (retro) assert(shape[0] === "0px" && styles.every(([radius]) => radius === "0px"));
    else assert(shape[1] === "superellipse(1.25)" && styles.every(([, curve]) => curve === "superellipse(1.4)" || curve === "superellipse(1.25)"));
    assert(styles.every(([, , tap]) => tap === "rgba(0, 0, 0, 0)"));
    await p.locator(bar + " [data-action=undo]").click();
  }
  await post("/api/agent/reaction", { agent, channel, messageId, emoji: "👍", action: "remove" });
  await choose(p, "❤️");
  await choose(p, "✋");
  assert.deepEqual(await shown.allTextContents(), ["✋"]);
  await p.locator("#agentClose").click();
  await p.waitForTimeout(350);
  await open(p);
  await p.locator(chip("✋")).waitFor();
  assert.deepEqual(await shown.allTextContents(), ["✋"]);
  assert.deepEqual((await chat()).events.slice(-2).map((e: any) => e.emoji), ["❤️", "✋"]);
  assert.equal(sends.length + calls, 0);
  console.log("PASS 16 themes, supersession and close flush");
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await p.route("**/api/agent/message", async route => {
    await paused;
    await route.fulfill({ status: 409, json: { ok: false, code: "chat_closed" } });
  });
  await p.locator("#agentDraft").fill("テスト");
  await p.locator("#agentSend").click();
  await trigger(p, '[data-state="sending"]');
  assert.equal(await p.locator(pill).isVisible(), false);
  await p.keyboard.press("Escape");
  release();
  await trigger(p, '[data-state="failed"]');
  assert.equal(await p.locator(pill).isVisible(), false);
  await p.keyboard.press("Escape");
  // Chats that take no reaction keep showing the recorded ones, as plain badges.
  let patch: { state?: string; closed?: boolean; connected?: boolean } = {};
  await p.route("**/api/agent/thread", async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const ch of json.channels) Object.assign(ch, patch);
    await route.fulfill({ response, json });
  });
  await p.route("**/api/queue*", async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const bot of json.bots ?? []) if (bot.name === agent) Object.assign(bot, { origin: "external", offline: patch.state === "offline" });
    await route.fulfill({ response, json });
  });
  for (const [name, state] of Object.entries({
    closed: { state: "offline", closed: true, connected: false },
    archived: { state: "open", closed: true },
    offline: { state: "offline", connected: false },
    paused: { state: "paused" },
  })) {
    patch = state;
    await open(p);
    await p.locator(target + ' span.thread-reaction[data-owner][data-emoji="✋"]').waitFor();
    assert.equal(await p.locator("#agentDialog[data-offline-external]").count(), patch.state === "offline" ? 1 : 0, name);
    assert.deepEqual(await shown.allTextContents(), ["✋"]);
    assert.equal(await p.locator("button.thread-reaction").count(), 0, name);
    assert.doesNotMatch((await p.locator(target + ' [data-emoji="✋"]').getAttribute("aria-label"))!, /外す/);
    await trigger(p);
    assert.equal(await p.locator(pill).isVisible(), false, name);
    await p.keyboard.press("Escape");
  }
  patch = {};
  await open(p);
  await p.locator(target + ' button.thread-reaction[data-emoji="✋"]').waitFor();
  await p.locator("#agentHistory").click();
  await p.locator('#agentDialog[data-view="history"]').waitFor();
  assert.equal(await p.locator(pill).isVisible() || await p.locator(menu).isVisible() || await p.locator(".thread-actions-trigger").count() > 0, false);
  console.log("PASS read-only badges in closed, archived, offline and paused chats; no reactions in history");
  await p.close();
  const en = await pageFor(390, 844, "en-US");
  await open(en);
  await choose(en, "❓");
  assert.match(await en.locator(bar).innerText(), /Undo/);
  await en.locator(bar + " [data-action=undo]").click();
  await en.route("**/api/agent/reaction", route => route.fulfill({ status: 409, json: { ok: false, code: "chat_closed" } }));
  await choose(en, "❓");
  await en.locator(bar + " [data-action=send]").click();
  await en.locator("#agentQuoteToast").filter({ hasText: "Could not update reaction" }).waitFor();
  assert.equal(await en.locator(chip("❓")).count(), 0);
  await en.close();
  await disconnected();
  await checkCorners();
  await checkQueuedContrast(channel);
  const demo = startServer({
    host: "127.0.0.1", port: 0, liveEnabled: false, demoMode: true, demoShareEnabled: false,
    allowedHosts: ["127.0.0.1"], publicUrl: null, inboxStorePath: null, historyStorePath: null, lexiconPath: null,
    runner: async () => { calls++; throw Error("unexpected demo call"); },
  });
  try {
    const d = await pageFor(390, 844);
    for (const add of [true, false]) {
      await d.goto(demo.server.url.origin);
      await d.locator("body[data-ready] #ledbar button.led[data-bot]").first().tap();
      await d.locator(target).waitFor();
      if (add) {
        await choose(d, "👍");
        await d.locator(bar + " [data-action=send]").tap();
      }
      await d.locator(chip("👍")).waitFor();
    }
    await d.close();
    assert.equal(calls, 0);
    console.log("PASS rejected add rollback and demo reload without dispatch");
  } finally { demo.server.stop(true); }
  assert.deepEqual(errors, []);
  console.log("PASS optimistic, failed and offline hidden, English, no page errors");
} finally {
  await browser.close();
  server.stop(true);
  app.inbox?.dispose();
}
