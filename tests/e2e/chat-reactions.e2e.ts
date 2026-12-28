// Browser -> real Inbox ledger -> poll + reverse reactions. No external provider or media.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { STARTER_CHAT_REACTIONS } from "../../src/shared/agent-chat";

const executablePath = [process.env.SWIPEDUCK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome")].find((p): p is string => !!p && existsSync(p));
assert(executablePath, "Chrome/Chromium required");
const shots = process.env.SWIPEDUCK_CAPTURE_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const agent = "Studio";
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
const pill = ".chat-reaction-pill";
const menu = "#agentMsgMenu";
const bar = ".chat-reaction-undo";
const chip = (emoji: string) => target + ' .thread-reaction[data-emoji="' + emoji + '"]:not([data-pending])';
const option = (emoji: string) => pill + ' button[data-emoji="' + emoji + '"]';
const sends: string[] = [];
const updates: string[] = [];
const errors: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true });
async function pageFor(width: number, height: number, locale = "ja-JP") {
  const mobile = width < 900;
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile,
    locale, deviceScaleFactor: 2, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  page.on("request", req => {
    if (req.url().endsWith("/api/agent/message")) sends.push(req.postDataJSON().text);
    if (req.url().endsWith("/api/agent/reaction")) updates.push(req.postDataJSON().action);
  });
  page.on("pageerror", e => errors.push(e.message));
  return page;
}
async function open(p: Page, theme = "carbon") {
  await p.goto(root + "/?theme=" + theme);
  await p.locator("body[data-ready] #card .bot-chip").click();
  await p.locator(target).waitFor();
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
async function shot(p: Page, name: string) {
  if (shots) await p.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
async function checkMenu(page: Page) {
  assert.deepEqual(await page.locator(pill + " button").allTextContents(), [...STARTER_CHAT_REACTIONS, "＋"]);
  const state = await page.evaluate(() => {
    const dialog = document.getElementById("agentDialog")!;
    const card = document.getElementById("agentMsgMenu")!;
    const strip = document.querySelector<HTMLElement>(".chat-reaction-pill")!;
    const d = dialog.getBoundingClientRect();
    const m = card.getBoundingClientRect();
    const s = document.querySelector(".chat-msg-scrim")!.getBoundingClientRect();
    const p = strip.getBoundingClientRect();
    const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.bottom > b.top && a.top < b.bottom;
    const buttons = [...card.querySelectorAll("button"), ...strip.querySelectorAll("button")];
    return {
      side: card.dataset.side, above: p.bottom <= s.top && s.bottom <= m.top,
      clipped: [m, s, p].some(r => !r.width || !r.height || r.top < Math.max(0, d.top) || r.left < Math.max(0, d.left) ||
        r.bottom > Math.min(innerHeight, d.bottom) || r.right > Math.min(innerWidth, d.right)),
      overlap: overlap(s, m) || overlap(s, p) || overlap(m, p),
      overflow: Math.max(...[document.documentElement, card, dialog, document.getElementById("agentFeed")!].map(el => el.scrollWidth - el.clientWidth)),
      touch: buttons.every(el => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") === "rgba(0, 0, 0, 0)" &&
        el.getBoundingClientRect().width >= 44 && el.getBoundingClientRect().height >= 44),
      opacity: getComputedStyle(strip).opacity, boxes: [p, s, m].map(r => [r.x, r.y, r.width, r.height]),
    };
  });
  console.log("geometry", page.viewportSize(), JSON.stringify(state));
  assert(state.opacity === "1" && !state.clipped && !state.overlap && state.overflow === 0 && state.touch);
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
  for (const [width, height] of [[320, 568], [412, 915], [844, 390], [1280, 800], [1440, 900]] as const) {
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
  }
  const p = await pageFor(390, 844);
  await open(p);
  const cdp = await p.context().newCDPSession(p);
  await p.waitForTimeout(240);
  const b = (await p.locator(target + " .thread-copy").boundingBox())!;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + 22, y: b.y + 18 }] });
  await p.waitForTimeout(470);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await p.locator(pill).waitFor();
  await checkMenu(p);
  await shot(p, "01-carbon-menu");
  await p.locator(pill + " > button").tap();
  assert(await p.locator(menu + "[data-picker] button").count() >= 48);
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
  await p.locator(chip("👀")).filter({ hasText: "2" }).waitFor({ timeout: 2200 });
  await chat({ action: "react", messageId, emoji: "👍" });
  await p.locator(chip("👍")).waitFor();
  assert(await bodyNode!.evaluate(el => el.isConnected));
  assert(await p.locator("#agentDraft").evaluate(el => el === document.activeElement));
  await p.locator("#agentDraft").blur();
  await shot(p, "04-carbon-merged");
  assert.equal(await p.locator("#agentFeed .thread-line").count(), 2);
  await p.locator(chip("👀")).tap();
  await p.locator(target + ' span[data-emoji="👀"]').waitFor();
  assert.equal((await chat()).events, undefined);
  const start = Date.now();
  await choose(p, "🔥");
  await p.locator(chip("🔥")).waitFor();
  assert(Date.now() - start >= 2900);
  await choose(p, "🔥");
  await p.locator(chip("🔥")).waitFor({ state: "detached" });
  assert.deepEqual(updates, ["add", "remove", "add", "remove"]);
  assert.equal((await chat()).events.length, 1);
  console.log("PASS send now, reload, live reverse, count merge, silent removal, expiry");
  for (const { id, mode } of [{ id: "standard", mode: "light" }, { id: "standard", mode: "dark" }, ...surfaces]) {
    await open(p, id + "&mode=" + mode);
    await trigger(p);
    const shape = await p.locator(pill).evaluate(el => {
      const cs = getComputedStyle(el);
      return [cs.borderTopLeftRadius, cs.getPropertyValue("corner-shape")];
    });
    const ratios = await contrast(p, ".chat-reaction-pill > button, .chat-msg-menu-item");
    await p.locator(option("👀")).click();
    ratios.push(...await contrast(p, ".thread-reaction, .chat-reaction-undo > *"));
    const styles = await p.locator(".thread-reaction, .chat-reaction-undo, .chat-reaction-undo button").evaluateAll(els =>
      els.map(el => {
        const cs = getComputedStyle(el);
        return [cs.borderTopLeftRadius, cs.getPropertyValue("corner-shape"), cs.getPropertyValue("-webkit-tap-highlight-color")];
      }));
    const min = Math.min(...ratios);
    console.log(id, mode, "minimum contrast", min.toFixed(2), shape);
    assert(ratios.length >= 9 && min >= 4.5);
    if (id === "eight" || id === "terminal") assert(shape[0] === "0px" && styles.every(([radius]) => radius === "0px"));
    if (id === "carbon") assert(shape[1] === "superellipse(1.25)" && styles.every(([, curve]) => curve === "superellipse(1.4)" || curve === "superellipse(1.25)"));
    assert(styles.every(([, , tap]) => tap === "rgba(0, 0, 0, 0)"));
    await p.locator(bar + " [data-action=undo]").click();
  }
  await choose(p, "❤️");
  await choose(p, "✋");
  await p.locator(chip("❤️")).waitFor();
  await p.locator("#agentClose").click();
  await p.waitForTimeout(350);
  await open(p);
  await p.locator(chip("✋")).waitFor();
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
  await p.route("**/api/agent/thread", async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const ch of json.channels) Object.assign(ch, { state: "offline", closed: true, connected: false });
    await route.fulfill({ response, json });
  });
  await open(p);
  await trigger(p);
  assert.equal(await p.locator(pill).isVisible(), false);
  assert.equal(await p.locator(".thread-reaction").count(), 0);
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
