// #411 PR1: in-page arrival sound and notifications, and notification deep links, in a real
// Chromium with the real service worker. Ephemeral 127.0.0.1 server, synthetic inbox, mock Orca
// runner: no real CLI, inbox, bots or push service.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices, type BrowserContext, type Page, type Worker } from "playwright-core";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "sd-notifications-e2e-"));
const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
const BOT = "AtlasBot";
const CHAT_ID = "atlas-home-01";
const entries: RawAgentReadEntry[] = [];
const runner: Runner = async (args) => {
  switch (args.slice(0, 2).join(" ")) {
    case "bot list":
      return ok({ bots: [{ id: "atlas-1", name: BOT, paused: false, chats: { count: 1 } }] });
    case "bot chats":
      return ok({ bot: BOT, chats: [{ id: CHAT_ID, title: "Home", home: true, lastActivityAt: Date.now() - 30_000 }] });
    case "bot item":
      return ok({ items: [], counts: {} });
    case "agent read":
      return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries: [...entries] });
    case "agent send": {
      const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
      entries.push({ kind: "message", role: "user", text: textArg.slice("--text=".length) });
      return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
    }
    default:
      throw new Error("unexpected CLI: " + args.join(" "));
  }
};

const INBOX_TOKEN = randomUUID();
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  runner,
  providers: "all",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 300,
  chatUnreadSyncCooldownMs: 0,
  chatCacheTtlMs: 0,
  inboxToken: INBOX_TOKEN,
  inboxStorePath: null,
  historyStorePath: join(tmp, "history.json"),
  lexiconPath: null,
  notifySettingsPath: null, // the defaults are under test, not the settings of whoever runs it
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});
assert(app.selfTest.ok, JSON.stringify(app.selfTest.checks));
const origin = server.url.origin;

function ask(title: string): string {
  const made = app.inbox!.create({
    agent: "Forge",
    title,
    session: "notifications",
    question: title,
    stopped: "確認を待っています。",
    options: [
      { label: "進める", effect: "そのまま続けます。" },
      { label: "止める", effect: "ここで止めます。" },
    ],
  }) as { id?: string; ask?: { id: string } };
  const id = made.id ?? made.ask?.id;
  assert(id, "inbox ask id: " + JSON.stringify(made));
  return `inbox:${id}`;
}

interface Shown {
  title: string;
  body: string;
  tag: string;
  path: string | undefined;
}
/**
 * What is on show: Chrome's own list plus what this page has shown since `clearNotifications` (the real
 * `showNotification` resolved; see `recordShown`). The list alone is not enough on macOS, where all
 * Chromes of a machine share one notification centre: when another one quits, ours leave the list too.
 */
const notifications = (page: Page): Promise<Shown[]> =>
  page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    const shown = new Map((window as unknown as { __shown: Shown[] }).__shown.map((n) => [n.tag, n]));
    for (const n of await reg.getNotifications()) {
      shown.set(n.tag, { title: n.title, body: n.body, tag: n.tag, path: (n.data as { path?: string } | null)?.path });
    }
    return [...shown.values()];
  });
/** Page init script. A repeated tag replaces the earlier notification, as it does on the screen. */
function recordShown(): void {
  const log: Shown[] = ((window as unknown as { __shown: Shown[] }).__shown = []);
  const proto = window.ServiceWorkerRegistration?.prototype;
  if (!proto) return;
  const real = proto.showNotification;
  proto.showNotification = async function (title: string, options: NotificationOptions = {}) {
    await real.call(this, title, options);
    log.push({ title, body: options.body ?? "", tag: options.tag ?? "", path: (options.data as { path?: string } | undefined)?.path });
  };
}
const clearNotifications = (page: Page) =>
  page.evaluate(async () => {
    (window as unknown as { __shown: Shown[] }).__shown.length = 0;
    const reg = await navigator.serviceWorker.ready;
    for (const n of await reg.getNotifications()) n.close();
  });
async function waitForNotifications(page: Page, count: number): Promise<Shown[]> {
  const until = Date.now() + 12_000;
  for (;;) {
    const list = await notifications(page);
    if (list.length === count) return list;
    if (Date.now() > until) assert.fail(`expected ${count} notification(s), got ${JSON.stringify(list)}`);
    await Bun.sleep(100);
  }
}
const sounds = (page: Page) => page.evaluate(() => (window as unknown as { __sounds: number }).__sounds);
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    (window as unknown as { __hidden: boolean }).__hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
const waitForQueued = (page: Page, n: number) =>
  page.waitForFunction((want) => document.getElementById("qCount")?.textContent === want, String(n));
const currentCard = (page: Page) => page.locator("#card").getAttribute("data-card-id");

const errors: string[] = [];
const answerWrites: string[] = [];
function watch(page: Page): void {
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && ["/api/decide", "/api/comment", "/api/clarify"].includes(path)) answerWrites.push(path);
  });
}

async function serviceWorkerOf(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
}
/**
 * Fires `notificationclick` inside the real worker. A synthetic event has no user activation and
 * cannot extend its lifetime, so waitUntil, focus and openWindow are stubbed in the worker scope;
 * the routing and the postMessage to the page are the shipped code.
 */
async function tapNotification(worker: Worker, path: string | null, noTabs = false): Promise<string[]> {
  return worker.evaluate(async ({ path: target, noTabs: empty }) => {
    const scope = self as unknown as {
      clients: { matchAll: (o: unknown) => Promise<unknown[]>; openWindow: (url: string) => Promise<unknown> };
      registration: { getNotifications(): Promise<Array<{ data: unknown; close(): void }>> };
      WindowClient: { prototype: { focus: () => Promise<unknown> } };
      NotificationEvent: new (type: string, init: unknown) => Event;
      dispatchEvent(e: Event): boolean;
      showNotification?: unknown;
    };
    const reg = self as unknown as { registration: { showNotification(t: string, o: unknown): Promise<void> } };
    const tag = "e2e-tap";
    // showNotification() resolves before the system lists the notification, and another Chrome quitting on
    // this Mac can take it out of the list at once (see `notifications`): ask again, and show it again.
    // What is tested is the tap, which needs a real Notification to act on.
    const find = async () => (await scope.registration.getNotifications()).find((n) => (n as unknown as { tag: string }).tag === tag);
    let notification: Awaited<ReturnType<typeof find>>;
    for (let tries = 0; !notification && tries < 20; tries++) {
      await reg.registration.showNotification("tap", { tag, ...(target ? { data: { path: target } } : {}) });
      for (let wait = 0; !notification && wait < 5; wait++) {
        notification = await find();
        if (!notification) await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (!notification) throw new Error("test notification was not created");
    const opened: string[] = [];
    const { matchAll, openWindow } = scope.clients;
    const focus = scope.WindowClient.prototype.focus;
    scope.WindowClient.prototype.focus = async function () { return this; };
    scope.clients.openWindow = async (url: string) => void opened.push(url);
    if (empty) scope.clients.matchAll = async () => [];
    let work: Promise<unknown> | undefined;
    const event = new scope.NotificationEvent("notificationclick", { notification });
    Object.defineProperty(event, "waitUntil", { value: (p: Promise<unknown>) => { work = p; } });
    scope.dispatchEvent(event);
    try {
      if (!work) throw new Error("notificationclick handler did not run");
      await work;
    } finally {
      scope.clients.matchAll = matchAll;
      scope.clients.openWindow = openWindow;
      scope.WindowClient.prototype.focus = focus;
    }
    return opened;
  }, { path, noTabs });
}
const cardPath = (id: string) => `/?open=card&id=${encodeURIComponent(id)}`;

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  ask("最初の質問");
  const context = await browser.newContext({ ...devices["Pixel 7"], locale: "ja-JP", reducedMotion: "reduce" });
  await context.grantPermissions(["notifications"], { origin });
  await context.addInitScript(recordShown);
  await context.addInitScript(() => {
    if (localStorage.getItem("swipedeck.notify") === null) localStorage.setItem("swipedeck.notify", "1");
    const w = window as unknown as { __hidden: boolean; __sounds: number; __constructed: number };
    w.__hidden = false;
    w.__sounds = 0;
    w.__constructed = 0;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (w.__hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => w.__hidden });
    document.addEventListener("swipedeck:arrival-sound", () => { w.__sounds += 1; });
    // Android Chrome: the constructor exists but throws.
    window.Notification = new Proxy(window.Notification, {
      construct() {
        w.__constructed += 1;
        throw new TypeError("Illegal constructor");
      },
    });
  });
  const page = await context.newPage();
  watch(page);
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #card");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.match(await page.evaluate(() => navigator.userAgent), /Android/);
  assert.equal(await page.evaluate(() => Notification.permission), "granted");
  await waitForQueued(page, 1);
  assert.equal(await sounds(page), 0, "cards already queued at launch are not arrivals");

  // AC-E2: visible -> one sound, no OS notification.
  ask("表示中に届いた質問");
  await waitForQueued(page, 2);
  await page.waitForFunction(() => (window as unknown as { __sounds: number }).__sounds === 1);
  await page.waitForTimeout(600);
  assert.deepEqual(await notifications(page), []);
  assert.equal(await sounds(page), 1);
  console.log("PASS visible: sound only");

  // AC-E1: hidden on Android Chrome -> one notification through the service worker, no sound.
  // Q6 default: showPreview is false so title stays off the lock screen.
  await setHidden(page, true);
  const awayId = ask("本番に反映してよいですか");
  const single = await waitForNotifications(page, 1);
  assert.equal(single[0]!.title, "Forge から新しい質問");
  assert.match(single[0]!.body, /^判断待ち \d+ 件・/);
  assert.doesNotMatch(single[0]!.body, /本番に反映してよいですか/);
  assert.equal(single[0]!.tag, `card:${awayId}`);
  assert.equal(single[0]!.path, cardPath(awayId));
  assert.equal(await sounds(page), 1);
  assert.equal(await page.evaluate(() => (window as unknown as { __constructed: number }).__constructed), 0);
  assert.deepEqual(errors, []);
  console.log("PASS hidden (Pixel 7): showNotification, no constructor, no sound");

  // §7 #11: three at once -> one notification.
  await clearNotifications(page);
  await waitForQueued(page, 3);
  ask("まとめて一つめ");
  ask("まとめて二つめ");
  ask("まとめて三つめ");
  await waitForQueued(page, 6);
  const grouped = await waitForNotifications(page, 1);
  assert.equal(grouped[0]!.title, "新しい質問 3 件");
  assert.match(grouped[0]!.body, /^判断待ち \d+ 件・/);
  assert.doesNotMatch(grouped[0]!.body, /まとめて/);
  assert.equal(grouped[0]!.tag, "cards");
  assert.equal(grouped[0]!.path, "/");
  console.log("PASS three at once: one notification");

  // Switch off -> nothing while hidden.
  await clearNotifications(page);
  await page.evaluate(() => localStorage.setItem("swipedeck.notify", "0"));
  ask("スイッチが切れている間の質問");
  await waitForQueued(page, 7);
  await page.waitForTimeout(900);
  assert.deepEqual(await notifications(page), []);
  assert.equal(await sounds(page), 1);
  await page.evaluate(() => localStorage.setItem("swipedeck.notify", "1"));
  console.log("PASS switch off: silent");

  // §5.4: a reply in a conversation the owner started -> sender + opening, same switch.
  const token = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
  const channel = await page.evaluate(async ({ t, agent }) => {
    const r = await fetch("/api/agent/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": t },
      body: JSON.stringify({ agent }),
    });
    const data = await r.json() as { channels: Array<{ key: string }> };
    return data.channels[0]!.key;
  }, { t: token, agent: BOT });
  // Every reply answers a new owner message: the server only polls channels with one waiting.
  let turn = 0;
  const reply = async (text: string, from: Page = page) => {
    turn += 1;
    const sent = await from.evaluate(async ({ t, agent, key, id, said }) => {
      const r = await fetch("/api/agent/message", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-SwipeDeck-Token": t },
        body: JSON.stringify({ agent, channel: key, text: said, requestId: id, confirmSend: true }),
      });
      return r.ok;
    }, { t: token, agent: BOT, key: channel, id: randomUUID(), said: `進み具合を教えて (${turn})` });
    assert.equal(sent, true);
    await Bun.sleep(40);
    entries.push({ kind: "message", role: "assistant", text });
    await app.chatUnread.syncPendingOrca({ force: true });
  };
  await reply("**本番**への反映が終わりました。`v2` です。");
  assert.deepEqual(await waitForNotifications(page, 1), [{
    title: `${BOT} から返信`,
    body: "新しい返信が届きました",
    tag: `chat:${channel}`,
    path: `/?open=chat&agent=${BOT}&channel=${channel}`,
  }]);
  assert.equal(await sounds(page), 1);
  await page.locator('[data-testid="bot-unread-badge"]').waitFor();
  console.log("PASS hidden reply: sender + opening, blink unchanged");

  // AC-E4: tapping that notification opens the conversation and clears the blink.
  await clearNotifications(page);
  await setHidden(page, false);
  const worker = await serviceWorkerOf(context);
  await tapNotification(worker, `/?open=chat&agent=${BOT}&channel=${channel}`);
  await page.locator("#agentDialog[open]").waitFor();
  await page.locator("#agentFeed").filter({ hasText: "反映が終わりました" }).waitFor();
  await page.locator('[data-testid="bot-unread-badge"]').waitFor({ state: "detached" });
  const unread = await page.evaluate(() => fetch("/api/agent/unread?sync=0").then((r) => r.json())) as { totalUnread: number };
  assert.equal(unread.totalUnread, 0);
  assert.equal(new URL(page.url()).search, "");
  console.log("PASS chat tap: conversation opened and marked read");

  // §7 #12: a reply to the conversation on screen -> no sound, no notification.
  await clearNotifications(page);
  const beforeOpenReply = await sounds(page);
  // Hold the dialog's own polling back, so the page learns about the reply from the unread summary
  // (the path that would otherwise tick) before the dialog can mark it read.
  await page.route("**/api/agent/thread", (route) => route.abort());
  const sawUnread = page.waitForResponse(async (r) =>
    new URL(r.url()).pathname === "/api/agent/unread" &&
    !!((await r.json().catch(() => null)) as { byChannel?: Record<string, unknown> } | null)?.byChannel?.[channel]);
  await reply("開いている会話への返信です。");
  await sawUnread;
  await page.waitForTimeout(1200);
  assert.equal(await sounds(page), beforeOpenReply);
  assert.deepEqual(await notifications(page), []);
  await page.unroute("**/api/agent/thread");
  await page.locator("#agentClose").click();
  await page.locator("#agentDialog").waitFor({ state: "hidden" });
  console.log("PASS open conversation: silent");

  // The same reply with the dialog closed and the page visible -> sound only.
  await page.waitForTimeout(1200);
  const beforeClosedReply = await sounds(page);
  await reply("閉じたあとに届いた返信です。");
  await page.waitForFunction((n) => (window as unknown as { __sounds: number }).__sounds === n + 1, beforeClosedReply);
  assert.deepEqual(await notifications(page), []);
  console.log("PASS visible reply: sound only");

  // Two tabs, one on screen: that tab plays the sound, so the hidden one must not also notify.
  const other = await context.newPage();
  watch(other);
  await other.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await other.waitForSelector("body[data-ready] #card");
  await setHidden(page, true);
  ask("別のタブを見ている間の質問");
  await other.waitForFunction(() => (window as unknown as { __sounds: number }).__sounds === 1);
  await waitForQueued(page, 8);
  await page.waitForTimeout(900);
  assert.deepEqual(await notifications(page), []);
  await other.close();
  ask("どのタブも見ていない間の質問");
  const noTabNote = (await waitForNotifications(page, 1))[0]!;
  assert.match(noTabNote.body, /^判断待ち \d+ 件・/);
  assert.doesNotMatch(noTabNote.body, /どのタブも見ていない間の質問/);
  await clearNotifications(page);
  await setHidden(page, false);
  console.log("PASS two tabs: sound in the visible one, no duplicate notification");

  // Card tap with the page already open: the service worker hands the path over.
  assert.notEqual(await currentCard(page), awayId);
  await tapNotification(worker, cardPath(awayId));
  await page.locator(`#card[data-card-id="${awayId}"]`).waitFor();
  assert.equal(new URL(page.url()).search, "");
  console.log("PASS card tap: the tapped question is in view");

  // With no tab, the worker opens the deep link itself.
  assert.deepEqual(await tapNotification(worker, cardPath(awayId), true), [origin + cardPath(awayId)]);
  assert.deepEqual(await tapNotification(worker, "https://evil.example/", true), [origin + "/"]);
  assert.deepEqual(await tapNotification(worker, null, true), [origin + "/"]);
  console.log("PASS no tab: opens the deep link, or / for anything else");
  await clearNotifications(page);

  // A card that arrived a moment before the tap is fetched, then shown.
  const freshId = ask("タップ直前に届いた質問");
  await tapNotification(worker, cardPath(freshId));
  await page.locator(`#card[data-card-id="${freshId}"]`).waitFor();
  console.log("PASS fresh card tap");

  // An answered or expired question: toast, deck stays where it was.
  const stay = await currentCard(page);
  await tapNotification(worker, cardPath("inbox:already-answered"));
  await page.getByText("この質問は回答済みか、期限切れです").first().waitFor();
  assert.equal(await currentCard(page), stay);
  console.log("PASS missing card tap: toast");

  // AC-C4: a sheet with unsent words is never interrupted.
  await page.locator("#openNoteDock").click();
  const input = page.locator("#commentInput");
  await input.fill("書きかけの指示");
  await tapNotification(worker, cardPath(awayId));
  await page.getByText("入力や操作の途中のため、通知の内容は開きませんでした").first().waitFor({ state: "attached" });
  await tapNotification(worker, `/?open=chat&agent=${BOT}&channel=${channel}`);
  await page.waitForTimeout(500);
  assert(await input.isVisible());
  assert.equal(await input.inputValue(), "書きかけの指示");
  assert.equal(await currentCard(page), stay);
  assert.equal(await page.locator("#agentDialog[open]").count(), 0);
  await input.fill("");
  await page.locator("#drawerClose").click();
  await page.locator("#drawerBackdrop").waitFor({ state: "hidden" });
  console.log("PASS draft: not interrupted");

  // P1-2: tapping notifications while a chat dialog is open.
  const relayToken = await page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "");
  await tapNotification(worker, `/?open=chat&agent=${BOT}&channel=${channel}`);
  await page.locator("#agentDialog[open]").waitFor();
  await page.locator("#agentName").filter({ hasText: BOT }).waitFor();
  // 1) Chat open with NO draft -> card notification closes chat and opens the tapped card.
  await tapNotification(worker, cardPath(awayId));
  await page.locator("#agentDialog").waitFor({ state: "hidden" });
  await page.locator(`#card[data-card-id="${awayId}"]`).waitFor();
  console.log("PASS open chat (no draft) -> card tap closes chat and focuses card");

  // 2) Chat open with NO draft -> another bot's chat notification switches in place.
  const secondBot = "RelayBot";
  const secondChId = "relay-ch-01";
  const pollRes = await app.fetch(new Request(`${origin}/api/inbox/chat`, {
    method: "POST",
    headers: { host: new URL(origin).host, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ agent: secondBot, session: "連絡用", action: "poll", channelId: secondChId }),
  }));
  assert.equal(pollRes.status, 200);
  const relayThread = await (await app.fetch(new Request(`${origin}/api/agent/thread`, {
    method: "POST",
    headers: { host: new URL(origin).host, origin, "x-swipedeck-token": relayToken, "content-type": "application/json" },
    body: JSON.stringify({ agent: secondBot }),
  }))).json() as { selected: string };
  const relayChannel = relayThread.selected;
  const relayReqId = "req-e2e-relay-01";
  const msgRes = await app.fetch(new Request(`${origin}/api/agent/message`, {
    method: "POST",
    headers: { host: new URL(origin).host, origin, "x-swipedeck-token": relayToken, "content-type": "application/json" },
    body: JSON.stringify({ agent: secondBot, channel: relayChannel, text: "確認お願い", requestId: relayReqId, confirmSend: true }),
  }));
  assert.equal(msgRes.status, 200);
  const repRes = await app.fetch(new Request(`${origin}/api/inbox/chat`, {
    method: "POST",
    headers: { host: new URL(origin).host, authorization: `Bearer ${INBOX_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ agent: secondBot, session: "連絡用", action: "reply", channelId: secondChId, replyTo: relayReqId, text: "RelayBot の返信です", requestId: "rep-e2e-relay-01" }),
  }));
  assert.equal(repRes.status, 200);

  // Open BOT chat (empty composer), then tap RelayBot chat notification via window.__swipedeckOpen (same path as Android).
  await tapNotification(worker, `/?open=chat&agent=${BOT}&channel=${channel}`);
  await page.locator("#agentDialog[open]").waitFor();
  await page.locator("#agentName").filter({ hasText: BOT }).waitFor();
  const switched = await page.evaluate((p) => (window as unknown as { __swipedeckOpen?: (x: string) => boolean }).__swipedeckOpen?.(p), `/?open=chat&agent=${secondBot}&channel=${relayChannel}`);
  assert.equal(switched, true);
  await page.locator("#agentName").filter({ hasText: secondBot }).waitFor();
  await page.locator("#agentFeed").filter({ hasText: "RelayBot の返信です" }).waitFor();
  console.log("PASS open chat (no draft) -> another chat tap switches in place");

  // 3) Chat open WITH draft:
  //    3a) Tapping the SAME chat's own notification keeps draft and shows NO "couldn't open" banner (P3-5).
  //    Clear any earlier persistent banner from AC-C4 first so we strictly observe step 3a's behavior.
  await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg");
    if (msg && !msg.hidden) msg.click();
  });
  const deferredBtn = page.locator('[data-testid="arena-message-action"]');
  assert.equal(await deferredBtn.count(), 0);
  await page.locator("#agentDraft").fill("書きかけの返信");
  const sameChatHandled = await page.evaluate(
    (p) => (window as unknown as { __swipedeckOpen?: (x: string, trusted?: boolean) => boolean }).__swipedeckOpen?.(p, true),
    `/?open=chat&agent=${secondBot}&channel=${relayChannel}`,
  );
  assert.equal(sameChatHandled, true);
  await page.waitForTimeout(200);
  assert.equal(await deferredBtn.count(), 0);
  assert.equal(await page.locator("#agentName").textContent(), secondBot);
  assert.equal(await page.locator("#agentDraft").inputValue(), "書きかけの返信");
  console.log("PASS open chat (with draft) -> same chat tap keeps draft without busy banner");

  //    3b) Tapping a DIFFERENT chat's notification keeps draft and shows actionable deferred button.
  await tapNotification(worker, `/?open=chat&agent=${BOT}&channel=${channel}`);
  await deferredBtn.waitFor({ state: "visible" });
  assert.equal(await page.locator("#agentName").textContent(), secondBot);
  assert.equal(await page.locator("#agentDraft").inputValue(), "書きかけの返信");
  // Clicking the deferred "通知を開く" button switches to BOT without dropping RelayBot's draft.
  await deferredBtn.click();
  await page.locator("#agentName").filter({ hasText: BOT }).waitFor();
  await page.locator("#agentClose").click();
  await page.locator("#agentDialog").waitFor({ state: "hidden" });
  console.log("PASS open chat (with draft) -> keeps draft and opens via deferred banner action");

  // Aggregate notifications ({ kind: "cards" } and { kind: "chats" }) protect chat drafts & staged attachments
  // without reloading the page, show the deferred banner, navigate on button click, and preserve drafts on return.
  {
    // Seed an unread reply on BOT so { kind: "chats" } has an unread destination to switch to.
    await reply("まとめ通知から開く未読返信です。");
    await page.locator('[data-testid="bot-unread-badge"]').waitFor();

    // Open RelayBot chat, type a draft, and stage a PNG attachment.
    await page.evaluate(
      (p) => (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen?.(p, true),
      `/?open=chat&agent=${secondBot}&channel=${relayChannel}`,
    );
    await page.locator("#agentDialog[open]").waitFor();
    await page.locator("#agentName").filter({ hasText: secondBot }).waitFor();
    await page.locator("#agentDraft").fill("添付つきの書きかけ下書き");
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    await page.locator("#agentAttachInput").setInputFiles({
      name: "draft-shot.png",
      mimeType: "image/png",
      buffer: png1x1,
    });
    await page.locator('[data-testid="staged-item-image"]').waitFor({ state: "visible" });
    await page.evaluate(() => {
      (window as unknown as { __noReloadToken?: string }).__noReloadToken = "alive";
    });

    // Invalid aggregate payloads are strictly rejected.
    const rejectedPayloads = await page.evaluate(() => {
      const fn = (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen!;
      return [
        fn({ kind: "cards", extra: 1 }),
        fn({ kind: "chats", url: "https://evil.example/" }),
        fn("/?open=cards&extra=1"),
        fn("/?open=chats&extra=1"),
        fn({ kind: "unknown" }),
      ];
    });
    assert.deepEqual(rejectedPayloads, [false, false, false, false, false]);

    // 1) Aggregate cards notification while chat has draft + attachment -> no reload, shows deferred banner.
    const cardsHandled = await page.evaluate(() =>
      (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen?.({ kind: "cards" }, true),
    );
    assert.equal(cardsHandled, true);
    await deferredBtn.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken), "alive");
    assert.equal(await page.locator("#agentName").textContent(), secondBot);
    assert.equal(await page.locator("#agentDraft").inputValue(), "添付つきの書きかけ下書き");
    assert.equal(await page.locator('[data-testid="staged-item-image"]').count(), 1);

    // Click "通知を開く" -> closes chat dialog to show card deck without reloading; returning keeps draft + attachment.
    await deferredBtn.click();
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
    await page.locator("#card").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken), "alive");

    await page.evaluate(
      (p) => (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen?.(p, true),
      `/?open=chat&agent=${secondBot}&channel=${relayChannel}`,
    );
    await page.locator("#agentDialog[open]").waitFor();
    await page.locator("#agentName").filter({ hasText: secondBot }).waitFor();
    assert.equal(await page.locator("#agentDraft").inputValue(), "添付つきの書きかけ下書き");
    await page.locator('[data-testid="staged-item-image"]').waitFor({ state: "visible" });

    // 2) Aggregate chats notification while chat has draft + attachment -> no reload, shows deferred banner.
    const chatsHandled = await page.evaluate(() =>
      (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen?.({ kind: "chats" }, true),
    );
    assert.equal(chatsHandled, true);
    await deferredBtn.waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken), "alive");
    assert.equal(await page.locator("#agentName").textContent(), secondBot);
    assert.equal(await page.locator("#agentDraft").inputValue(), "添付つきの書きかけ下書き");
    assert.equal(await page.locator('[data-testid="staged-item-image"]').count(), 1);

    // Click "通知を開く" -> switches to unread BOT chat without reloading; returning to RelayBot keeps draft + attachment.
    await deferredBtn.click();
    await page.locator("#agentName").filter({ hasText: BOT }).waitFor();
    await page.locator("#agentFeed").filter({ hasText: "まとめ通知から開く未読返信です" }).waitFor();
    assert.equal(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken), "alive");

    // Clear BOT chat (no draft) and verify returning to RelayBot preserves both draft text and staged attachment.
    await page.evaluate(
      (p) => (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen?.(p, true),
      `/?open=chat&agent=${secondBot}&channel=${relayChannel}`,
    );
    await page.locator("#agentName").filter({ hasText: secondBot }).waitFor();
    assert.equal(await page.locator("#agentDraft").inputValue(), "添付つきの書きかけ下書き");
    await page.locator('[data-testid="staged-item-image"]').waitFor({ state: "visible" });

    // Clean up draft + staged attachment so subsequent steps start clean, then verify non-busy aggregate open.
    await page.locator("#agentDraft").fill("");
    await page.locator('[data-testid="staged-remove"]').click();
    await page.locator('[data-testid="staged-item-image"]').waitFor({ state: "detached" });
    const immediateCards = await page.evaluate(() =>
      (window as unknown as { __swipedeckOpen?: (x: unknown, trusted?: boolean) => boolean }).__swipedeckOpen?.("/?open=cards", true),
    );
    assert.equal(immediateCards, true);
    await page.locator("#agentDialog").waitFor({ state: "hidden" });
    assert.equal(await deferredBtn.count(), 0);
    assert.equal(await page.evaluate(() => (window as unknown as { __noReloadToken?: string }).__noReloadToken), "alive");
    console.log("PASS aggregate cards/chats notifications protect chat drafts & attachments without reload");
  }

  // A message that does not come from the service worker is ignored.
  const forged = await context.newPage();
  watch(forged);
  await forged.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await forged.waitForSelector("body[data-ready] #card");
  const forgedBefore = await currentCard(forged);
  assert.notEqual(forgedBefore, freshId);
  await forged.evaluate((path) => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "swipedeck:open", path }, origin: location.origin }));
  }, cardPath(freshId));
  await forged.waitForTimeout(700);
  assert.equal(await currentCard(forged), forgedBefore);
  console.log("PASS forged message: ignored");

  // AC-E3: cold start on a deep link.
  await forged.goto(origin + cardPath(freshId), { waitUntil: "domcontentloaded" });
  await forged.locator(`#card[data-card-id="${freshId}"]`).waitFor();
  assert.equal(new URL(forged.url()).search, "");
  assert.equal(new URL(forged.url()).pathname, "/");
  await forged.goto(origin + cardPath("inbox:already-answered"), { waitUntil: "domcontentloaded" });
  await forged.getByText("この質問は回答済みか、期限切れです").first().waitFor();
  assert.equal(new URL(forged.url()).search, "");
  console.log("PASS cold start: card, and the toast for an answered question");

  // AC-E4 as a cold start, with a real unread reply. A bare link (it could come from any site) opens
  // the chat but leaves it unread until the owner acts in it (PR1 review P2-3).
  await forged.waitForTimeout(400);
  await page.close();
  await forged.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await forged.waitForSelector("body[data-ready] #card");
  await reply("起動前に届いていた返信です。", forged);
  await forged.locator('[data-testid="bot-unread-badge"]').waitFor();
  const chatPath = `/?open=chat&agent=${BOT}&channel=${channel}`;
  await forged.goto(origin + chatPath, { waitUntil: "domcontentloaded" });
  await forged.locator("#agentDialog[open]").waitFor();
  await forged.locator("#agentFeed").filter({ hasText: "起動前に届いていた返信です" }).waitFor();
  await forged.waitForTimeout(800);
  assert.equal(await forged.locator('[data-testid="bot-unread-badge"]').count(), 1, "a link alone does not mark the chat read");
  assert.equal(new URL(forged.url()).search, "");
  await forged.locator("#agentFeed").dispatchEvent("pointerdown");
  await forged.locator('[data-testid="bot-unread-badge"]').waitFor({ state: "detached" });
  await forged.locator("#agentClose").click();
  console.log("PASS cold start by link: chat shown, read only once the owner acts in it");

  // A cold start from a notification tap: the worker records the tap before opening the window, so
  // that one URL is trusted and the chat is read at once.
  await reply("タップから開く前の返信です。", forged);
  await forged.locator('[data-testid="bot-unread-badge"]').waitFor();
  const coldWorker = await serviceWorkerOf(context);
  assert.deepEqual(await tapNotification(coldWorker, chatPath, true), [origin + chatPath]);
  await forged.goto(origin + chatPath, { waitUntil: "domcontentloaded" });
  await forged.locator("#agentDialog[open]").waitFor();
  await forged.locator("#agentFeed").filter({ hasText: "タップから開く前の返信です" }).waitFor();
  await forged.locator('[data-testid="bot-unread-badge"]').waitFor({ state: "detached" });
  await forged.locator("#agentClose").click();
  console.log("PASS cold start by tap: chat opened and marked read");

  // An agent that is not in the bot list, and malformed links.
  await forged.goto(`${origin}/?open=chat&agent=Nobody&channel=${channel}`, { waitUntil: "domcontentloaded" });
  await forged.getByText("このチャットは見つかりませんでした").first().waitFor();
  assert.equal(await forged.locator("#agentDialog[open]").count(), 0);
  for (const query of ["?open=card&id=javascript:alert(1)", `?open=chat&agent=${BOT}&channel=${"A".repeat(32)}`, "?open=unknown"]) {
    await forged.goto(origin + "/" + query, { waitUntil: "domcontentloaded" });
    await forged.waitForSelector("body[data-ready] #card");
    assert.equal(new URL(forged.url()).search, "", query);
    assert.equal(await forged.locator("#agentDialog[open]").count(), 0, query);
  }
  console.log("PASS cold start: unknown agent and malformed links refused");

  // AC-S5: opening from a notification never answered or sent anything.
  assert.deepEqual(answerWrites, []);
  assert.deepEqual(errors, []);
  console.log("PASS notifications: arrival rules, deep links, service worker routing");
  await context.close();
} finally {
  await browser.close();
  app.events.closeAll();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
