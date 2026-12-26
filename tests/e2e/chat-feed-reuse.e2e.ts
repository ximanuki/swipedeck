// The chat feed draws only the messages that changed (#568).
//   F1  one new reply: every other bubble keeps its element, its loaded images, the reader's text
//       selection, focus, open fold and sideways scroll; a reader at the end stays at the end
//   F2  reading further up: the text in view does not move when old messages leave and new ones arrive
//   F3  a changed status, a removed message and a changed order leave nothing old behind
//   F4  sending -> delivered -> failed, next to messages with the very same words
//   F5  language and date changes redraw every bubble
//   F6  a picture that did not load is asked for again with the next redraw; its bubble stays
// Phone and desktop, light and dark. Real Chrome + real server; the chat's answers are synthetic.
// SWIPEDECK_FEED_DUMP=<dir> also writes the feed's HTML and a picture after every step.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { AgentThread, ChatMessage } from "../../src/shared/agent-chat";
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

const DUMP = process.env.SWIPEDECK_FEED_DUMP;
if (DUMP) mkdirSync(DUMP, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "sd-feed-reuse-"));
const BOT = "StudioBot";
const CHANNEL = "c".repeat(32);
const png = Buffer.from(encodePng(48, 32, new Uint8Array(48 * 32 * 4).fill(180)));

const runner: Runner = async (args) => {
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = {
    number: 5, status: "needs-you", title: "配色の確認", owner: { name: BOT },
    chat: { id: "chat-568", title: "配色の確認", kind: "home" }, question: { eventId: "e5", text: "この配色で進めてよいですか？" },
  };
  switch (args.slice(0, 2).join(" ")) {
    case "bot list": return ok({ bots: [{ id: "s1", name: BOT, paused: false, chats: { count: 1 } }] });
    case "bot item": return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
    default: return ok({});
  }
};

// Yesterday noon, so that no bubble's date changes while the check runs.
const start = new Date();
start.setHours(12, 0, 0, 0);
const T0 = start.getTime() - 86_400_000;
const LONG = "配信の時刻をそろえると確認の回数が減ります。今のままでも動きますが、毎朝の作業が二回に分かれます。";
const RICH = [
  "まとめです。", "", "| 項目 | いま | 変えたあと | 効果 | 次に見る日 |", "|---|---|---|---|---|",
  "| 配信の時刻をそろえる作業 | 毎朝 2 回に分かれている | 毎朝 1 回 | 確認が半分になる | 来週の月曜日 |", "",
  "<details><summary>くわしく</summary>", "", LONG, "", "</details>",
].join("\n");

function firstMessages(): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < 24; i++) {
    const mine = i % 2 === 0;
    out.push({
      id: `m${String(i).padStart(2, "0")}`, role: mine ? "owner" : "agent", at: T0 + i * 60_000, status: "received",
      text: i === 4 || i === 6 ? "はい" : `${i} 番目の発言です。` + (mine ? "" : LONG.repeat(1 + (i % 3))),
    });
  }
  out[20]!.quote = { messageId: "m17", role: "agent", at: out[17]!.at, snippet: "17 番目の発言です。" };
  out[21]!.text = RICH;
  out[22]!.attachments = [
    { id: "a".repeat(32), name: "photo.png", mime: "image/png", kind: "image", size: png.length, url: "/api/agent/attachment/" + "a".repeat(32) },
    { id: "b".repeat(32), name: "memo.md", mime: "text/markdown", kind: "text", size: 40, url: "/api/agent/attachment/" + "b".repeat(32) },
  ];
  out[23]!.arrivedAt = out[23]!.at + 7_200_000;
  return out;
}

/** The bubbles on screen: id -> the mark its element was given. Unmarked elements are new. */
const marks = (page: Page) => page.evaluate(() =>
  Array.from(document.querySelectorAll<HTMLElement & { mark?: number }>("#agentFeed .thread-line"), (el) => [el.dataset.msgId!, el.mark ?? 0] as [string, number]));
const markAll = (page: Page) => page.evaluate(() => {
  document.querySelectorAll<HTMLElement & { mark?: number }>("#agentFeed .thread-line").forEach((el, i) => { el.mark = i + 1; });
});
const rebuilt = async (page: Page) => (await marks(page)).filter(([, m]) => m === 0).map(([id]) => id);
const atEnd = (page: Page) => page.evaluate(() => {
  const f = document.getElementById("agentFeed")!;
  return Math.round(f.scrollHeight - f.clientHeight - f.scrollTop);
});

const failures: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });

async function scenario(phone: boolean, dark: boolean): Promise<void> {
  const name = `${phone ? "412" : "1440"}-${dark ? "dark" : "light"}`;
  const check = async (label: string, run: () => Promise<void>) => {
    try {
      await run();
      console.log(`ok   ${name} ${label}`);
    } catch (err) {
      failures.push(`${name} ${label}`);
      console.log(`FAIL ${name} ${label}: ${(err as Error).message.split("\n").slice(0, 14).join(" ")}`);
    }
  };
  const { server, app } = startServer({
    host: "127.0.0.1", port: 0, providers: "orca", runner, liveEnabled: true, demoMode: false, ssePollMs: 60_000,
    historyStorePath: null, inboxStorePath: null, chatAttachmentsDir: join(tmp, `att-${name}`),
    lexiconPath: join(tmp, "LEXICON.md"), publicUrl: null, allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }), log: () => {},
  });
  const context = await browser.newContext({
    viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone,
    locale: "ja-JP", colorScheme: dark ? "dark" : "light", serviceWorkers: "block", reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  let messages = firstMessages();
  const recent = { asked: "配色を確認して", said: "確認しました。落ち着いた方の案をおすすめします。理由は二つあります。", at: T0 - 60_000 };
  const thread = (): AgentThread => ({
    ok: true, agent: BOT, selected: CHANNEL, history: [], messages, recent, lastActiveAt: T0,
    channels: [{ key: CHANNEL, source: "orca", title: "配色の確認", state: "open", home: true, lastActivityAt: T0 }],
  });
  const unread: ChatUnreadSummary = {
    ok: true, totalUnread: 2, latest: { agent: BOT, channelKey: CHANNEL, at: T0 },
    byAgent: { [BOT]: { unreadCount: 2, unreadChannels: [CHANNEL], latestChannelKey: CHANNEL, latestAt: T0 } },
    byChannel: { [CHANNEL]: { unreadCount: 2, latestAt: T0 } },
  };
  let send: (body: { text: string; requestId: string }) => Promise<{ status: number; body: unknown }> = async () => ({ status: 500, body: {} });
  await page.route("**/api/agent/thread", (r) => r.fulfill({ json: thread() }));
  await page.route("**/api/agent/unread*", (r) => r.fulfill({ json: unread }));
  let noPictures = false;
  let askedPictures = 0;
  await page.route("**/api/agent/attachment/**", (r) => {
    askedPictures++;
    return noPictures ? r.fulfill({ status: 503, body: "" }) : r.fulfill({ body: png, contentType: "image/png" });
  });
  await page.route("**/api/agent/message", async (r) => {
    const res = await send(r.request().postDataJSON());
    await r.fulfill({ status: res.status, json: res.body });
  });
  /** Coming back to the page reads the chat again at once, without waiting for the next poll. */
  const poll = async () => {
    const answered = page.waitForResponse((r) => r.url().endsWith("/api/agent/thread"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await answered;
    await page.waitForFunction(() => !document.getElementById("agentDialog")!.dataset.revalidating);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  const dump = async (step: string) => {
    if (!DUMP) return;
    const html = await page.evaluate(() => document.getElementById("agentFeed")!.innerHTML);
    const ids = new Map<string, string>();
    const stable = html
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => ids.get(id) ?? (ids.set(id, `sent-${ids.size + 1}`), ids.get(id)!))
      .replace(/chatRecentSaid\d+/g, "chatRecentSaid");
    writeFileSync(join(DUMP, `${name}-${step}.html`), stable.replaceAll("><", ">\n<"));
    await page.locator("#agentDialog").screenshot({ path: join(DUMP, `${name}-${step}.png`), animations: "disabled", caret: "hide" });
  };

  try {
    await page.goto(`${server.url.origin}/?mode=${dark ? "dark" : "light"}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), dark ? "dark" : "light");
    await page.waitForFunction(() => document.querySelector('[data-testid="dock-chat-unread-dot"]:not([hidden])'));
    await page.locator("#dockChat").click();
    await page.locator('#agentFeed .thread-line[data-msg-id="m23"]').waitFor();
    await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>("#agentFeed img")).every((i) => i.complete));
    await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
    await dump("1-open");
    await page.evaluate(() => document.querySelector('[data-msg-id="m20"]')!.scrollIntoView({ block: "start" }));
    await dump("1-quote");
    await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });

    await check("F1 one new reply leaves the other bubbles alone", async () => {
      assert.equal(await page.locator('[data-testid="chat-new-divider"]').count(), 1);
      await markAll(page);
      await page.evaluate(() => {
        const rich = document.querySelector('[data-msg-id="m21"]')!;
        rich.querySelector("details")!.open = true;
        rich.querySelector(".md-scroll")!.scrollLeft = 30;
        document.querySelector<HTMLElement>('[data-msg-id="m20"] .thread-quote')!.focus({ preventScroll: true });
        const words = document.querySelector('[data-msg-id="m19"] .thread-copy')!;
        const range = document.createRange();
        range.selectNodeContents(words);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        const f = document.getElementById("agentFeed")!;
        f.scrollTop = f.scrollHeight;
      });
      const image = await page.$('[data-msg-id="m22"] img');
      const selected = await page.evaluate(() => getSelection()!.toString());
      // On a phone, bubble text is selected through the message menu only.
      assert.equal(selected.length > 10, !phone);
      messages = [...messages, { id: "m24", role: "agent", text: "新しい返事です。", at: T0 + 24 * 60_000, status: "received" }];
      await poll();
      assert.deepEqual(await rebuilt(page), ["m24"]);
      const seen = await page.evaluate((img) => {
        const rich = document.querySelector('[data-msg-id="m21"]')!;
        return {
          open: rich.querySelector("details")!.open, left: rich.querySelector(".md-scroll")!.scrollLeft,
          focus: document.activeElement?.className ?? "", selected: getSelection()!.toString(), image: !!img?.isConnected,
        };
      }, image);
      assert.deepEqual(seen, { open: true, left: 30, focus: "thread-quote", selected, image: true });
      assert.ok(await atEnd(page) <= 1, "a reader at the end stays at the end");
      await page.evaluate(() => getSelection()!.removeAllRanges());
    });
    await dump("2-new-reply");

    await check("F2 the text being read does not move", async () => {
      const place = () => page.evaluate(() => {
        const f = document.getElementById("agentFeed")!;
        return Math.round(document.querySelector('[data-msg-id="m11"]')!.getBoundingClientRect().top - f.getBoundingClientRect().top);
      });
      await page.evaluate(() => {
        const f = document.getElementById("agentFeed")!;
        f.scrollTop += document.querySelector('[data-msg-id="m11"]')!.getBoundingClientRect().top - f.getBoundingClientRect().top - 40;
      });
      const before = await place();
      await markAll(page);
      messages = [...messages.slice(2), { id: "m25", role: "agent", text: "さらに返事です。" + LONG, at: T0 + 25 * 60_000, status: "received" }];
      await poll();
      assert.deepEqual(await rebuilt(page), ["m25"]);
      assert.ok(Math.abs((await place()) - before) <= 1, `moved from ${before} to ${await place()}`);
    });

    await check("F3 status, removal and order", async () => {
      await markAll(page);
      messages = messages.filter((m) => m.id !== "m08").map((m) => (m.id === "m10" ? { ...m, status: "accepted" as const } : m));
      [messages[2], messages[3]] = [messages[3]!, messages[2]!];
      await poll();
      assert.deepEqual((await marks(page)).map(([id]) => id), messages.map((m) => m.id));
      assert.deepEqual(await rebuilt(page), ["m10"]);
      assert.equal(await page.locator('.thread-line[data-msg-id="m10"]').getAttribute("data-state"), "accepted");
    });
    await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
    await dump("3-changed");

    await check("F4 sending, delivered and failed beside the same words", async () => {
      const same = () => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("#agentFeed .thread-line.out"))
        .filter((el) => el.querySelector(".thread-copy")?.textContent === "はい").map((el) => el.dataset.state));
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      send = async ({ text, requestId }) => {
        await held;
        const message: ChatMessage = { id: requestId, role: "owner", text, at: T0 + 26 * 60_000, status: "received" };
        messages = [...messages, message];
        return { status: 200, body: { ok: true, agent: BOT, channel: CHANNEL, message } };
      };
      await markAll(page);
      await page.fill("#agentDraft", "はい");
      await page.click("#agentSend");
      await page.waitForFunction(() => document.querySelector('#agentFeed [data-state="sending"]'));
      assert.equal((await rebuilt(page)).length, 1, "only the message being sent is new");
      assert.deepEqual(await same(), ["received", "received", "sending"]);
      release();
      await page.waitForFunction(() => !document.querySelector('#agentFeed [data-state="sending"]'));
      assert.equal((await rebuilt(page)).length, 1, "only the sent message was drawn again");
      assert.deepEqual(await same(), ["received", "received", "received"]);
      assert.ok(await atEnd(page) <= 1, "the sent message is in view");
      await dump("4-sent");

      send = async () => ({ status: 502, body: { ok: false, error: "no", code: "chat_rejected" } });
      await page.fill("#agentDraft", "はい");
      await page.click("#agentSend");
      const failed = page.locator('#agentFeed [data-state="failed"]');
      await failed.waitFor();
      assert.deepEqual(await same(), ["received", "received", "received", "failed"]);
      // The words went back to the composer; the offer to restore them appears once they are edited away.
      assert.equal(await failed.locator('[data-testid="thread-restore-btn"]').count(), 0);
      await page.fill("#agentDraft", "別の下書き");
      await failed.locator('[data-testid="thread-restore-btn"]').waitFor();
      await dump("5-failed");
      await failed.locator('[data-testid="thread-dismiss-btn"]').click();
      await failed.waitFor({ state: "detached" });
      assert.deepEqual(await same(), ["received", "received", "received"]);
      await page.fill("#agentDraft", "");
    });

    await check("F6 pictures that did not load", async () => {
      const id = (c: string) => c.repeat(32);
      const loaded = () => page.evaluate(() => Array.from(document.querySelectorAll<HTMLImageElement>('[data-msg-id="p1"] img'), (i) => i.naturalWidth > 0));
      const fallback = () => page.locator('[data-msg-id="p1"] .chat-att-pdf-thumb').innerText();
      const settled = (n: number) => page.waitForFunction((want) => document.querySelectorAll('[data-msg-id="p1"] [data-img-failed]').length === want, n);
      const say = async (key: string) => {
        messages = [...messages, { id: key, role: "agent", text: `${key} です。`, at: T0 + 30 * 60_000, status: "received" }];
        await poll();
      };
      noPictures = true;
      messages = [...messages, { id: "p1", role: "agent", text: "図と資料です。", at: T0 + 29 * 60_000, status: "received", attachments: [
        { id: id("d"), name: "chart.png", mime: "image/png", kind: "image", size: png.length, url: "/api/agent/attachment/" + id("d") },
        { id: id("e"), name: "plan.pdf", mime: "application/pdf", kind: "pdf", size: 9_000, url: "/api/agent/attachment/" + id("e") },
      ] }];
      await poll();
      await page.evaluate(() => { const f = document.getElementById("agentFeed")!; f.scrollTop = f.scrollHeight; });
      await settled(2);
      assert.equal(await fallback(), "PDF");
      await markAll(page);
      // Still failing: asked for once more each, and the same things stay on screen.
      let before = askedPictures;
      await say("p2");
      await settled(2);
      assert.deepEqual([askedPictures - before, await loaded(), await fallback()], [2, [false], "PDF"]);
      noPictures = false;
      await say("p3");
      await page.waitForFunction(() => {
        const all = Array.from(document.querySelectorAll<HTMLImageElement>('[data-msg-id="p1"] img'));
        return all.length === 2 && all.every((i) => i.naturalWidth > 0);
      });
      assert.equal(await page.locator('[data-msg-id="p1"] :is(.is-fallback, [data-img-failed])').count(), 0);
      assert.deepEqual(await rebuilt(page), ["p2", "p3"], "the bubble itself was never built again");
      before = askedPictures;
      await say("p4");
      assert.equal(askedPictures, before, "loaded pictures are left alone");
    });

    await check("F5 language and date changes reach every bubble", async () => {
      await markAll(page);
      const total = (await marks(page)).length;
      await page.evaluate(() => document.querySelector<HTMLElement>('[data-testid="lang-opt-en"]')!.click());
      await page.waitForFunction(() => document.documentElement.lang.startsWith("en"));
      assert.equal((await rebuilt(page)).length, total);
      const meta = () => page.locator('.thread-line[data-msg-id="m10"] .thread-meta').innerText();
      assert.match(await meta(), /12:10/);
      await dump("6-english");
      await markAll(page);
      // On the day the messages were written, their time stands alone.
      await page.evaluate(() => { const real = Date.now; Date.now = () => real() - 86_400_000; });
      messages = messages.map((m) => (m.id === "m12" ? { ...m, status: "accepted" as const } : m));
      await poll();
      assert.equal((await rebuilt(page)).length, total);
      assert.match(await meta(), /^12:10/);
    });
    assert.deepEqual(errors, [], "no page errors");
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(err as Error).message.split("\n").slice(0, 12).join(" ")}`);
  } finally {
    await context.close();
    app.inbox?.dispose();
    void server.stop(true);
  }
}

try {
  await Promise.all([scenario(true, false), scenario(true, true), scenario(false, false), scenario(false, true)]);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
if (failures.length) {
  console.log(`\n${failures.length} failed: ${failures.join(" / ")}`);
  process.exit(1);
}
console.log("\nchat feed reuse: all passed");
