// Attaching in a chat keeps working after the full-screen viewer, and inside older Android apps (#567).
//   A1  a poll that lands while the viewer covers the chat must not leave "+" off once it closes
//   A2  saving a file hides the page behind the viewer: polling starts again and "+" still opens the picker
//   A3  an app older than v0.6.1 is only given types its picker knows; a browser gets the whole list
// Phone and desktop sizes. Real Chrome + real server + fake Orca CLI. Synthetic fixtures only.

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { CHAT_ATTACH_ACCEPT } from "../../src/shared/agent-chat";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c) => c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "sd-attach-viewer-"));
const photo = { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(encodePng(32, 32, new Uint8Array(32 * 32 * 4).fill(200))) };
const chatId = "chat-567";

/** The chat stays "working", so it polls every three seconds. */
function fakeOrca(): Runner {
  let entries: unknown[] = [];
  const item = {
    number: 5, status: "needs-you", title: "添付の確認", owner: { name: "StudioBot" },
    chat: { id: chatId, title: "添付の確認", kind: "home" }, question: { eventId: "e5", text: "この案で進めてよいですか？" },
  };
  return async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: [{ id: "s1", name: "StudioBot", paused: false, chats: { count: 1 } }] });
      case "bot chats": return ok({ bot: "StudioBot", chats: [{ id: chatId, title: "添付の確認", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" }] });
      case "bot item": return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      case "agent read": return ok({ orcaSessionId: chatId, kind: "chat", state: "working", entries });
      case "agent send":
        entries = [...entries, { kind: "message", role: "user", text: args.find((a) => a.startsWith("--text="))!.slice(7) }];
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      default: return ok({});
    }
  };
}

const polled = (page: Page) => page.waitForResponse((r) => r.url().endsWith("/api/agent/thread"), { timeout: 8000 });
const composer = (page: Page) => page.evaluate(() => ({
  plusOff: (document.getElementById("agentAttachInput") as HTMLInputElement).disabled,
  destinationHidden: document.getElementById("agentDestBar")!.hidden,
}));
const READY = { plusOff: false, destinationHidden: false };

/** What the page sees when Android's save screen, or another tab, covers it and goes away. */
const setHidden = (page: Page, hidden: boolean) => page.evaluate((h) => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

const failures: string[] = [];
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}: ${(err as Error).message.split("\n").slice(0, 12).join(" ")}`);
  }
}

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  for (const phone of [true, false]) {
    const size = phone ? { width: 412, height: 915 } : { width: 1440, height: 900 };
    const { server, app } = startServer({
      host: "127.0.0.1", port: 0, providers: "orca", runner: fakeOrca(), liveEnabled: true, demoMode: false, ssePollMs: 30_000,
      historyStorePath: null, inboxStorePath: null, chatAttachmentsDir: join(tmp, `att-${size.width}`),
      lexiconPath: join(tmp, "LEXICON.md"), publicUrl: null, allowedHosts: buildAllowedHosts(""),
      mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
      botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }), log: () => {},
    });
    const open = async (oldApp: boolean) => {
      const context = await browser.newContext({ viewport: size, isMobile: phone, hasTouch: phone, locale: "ja-JP", serviceWorkers: "block", reducedMotion: "reduce" });
      if (oldApp) await context.addInitScript(() => { (window as unknown as Record<string, unknown>).SwipedeckAndroid = { openSettings() {} }; });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.goto(server.url.origin, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.dataset.ready === "1");
      await page.locator("#card .bot-chip").click();
      await page.locator("#agentDraft:visible").waitFor();
      return { context, page };
    };
    const accepts = (page: Page) => page.evaluate(() =>
      ["agentAttachInput", "commentAttachInput", "photoInput"].map((id) => (document.getElementById(id) as HTMLInputElement).accept));

    try {
      const { context, page } = await open(false);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.locator("#agentAttachInput").setInputFiles(photo);
      await page.waitForFunction(() => document.querySelector("#agentStaging .staged-item:not([data-uploading])"));
      await page.locator("#agentSend").click();
      const sent = page.locator("#agentFeed .chat-att-img-btn").first();
      await sent.waitFor();
      await polled(page);
      assert.deepEqual(await composer(page), READY, "the chat must start ready");

      const viewer = async (during: () => Promise<unknown>) => {
        await sent.click();
        await page.locator("#fsClose").waitFor();
        await during();
        await page.waitForTimeout(150); // the answer is drawn after the response event
        await page.locator("#fsClose").click();
        await page.locator("#agentDraft:visible").waitFor();
      };
      await check(`${size.width} A1 "+" is on right after the viewer closes`, async () => {
        await viewer(() => polled(page));
        assert.deepEqual(await composer(page), READY);
      });
      await polled(page);
      await check(`${size.width} A2 hidden and shown again behind the viewer: polls again, "+" opens the picker`, async () => {
        let restarted = false;
        await viewer(async () => {
          await polled(page);
          await setHidden(page, true);
          await page.waitForTimeout(300);
          const next = polled(page).then(() => true, () => false);
          await setHidden(page, false);
          restarted = await next;
        });
        assert.deepEqual({ restarted, ...(await composer(page)) }, { restarted: true, ...READY });
        const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 4000 }), page.locator("#agentAttach").click()]);
        await chooser.setFiles(photo);
        await page.waitForFunction(() => document.querySelector("#agentStaging .staged-item:not([data-uploading])"));
      });
      await check(`${size.width} A3 a browser is given every type`, async () => {
        assert.deepEqual((await accepts(page)).slice(0, 2), [CHAT_ATTACH_ACCEPT, CHAT_ATTACH_ACCEPT]);
        assert.deepEqual(errors, []);
      });
      await context.close();

      const old = await open(true);
      await check(`${size.width} A3 an older app is given only types its picker knows`, async () => {
        const known = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp,application/pdf,.pdf,text/plain,.txt,.md,.json";
        assert.deepEqual(await accepts(old.page), [known, known, "image/png,image/jpeg,image/webp,image/avif"]);
      });
      await old.context.close();
    } finally {
      app.inbox?.dispose();
      void server.stop(true);
    }
  }
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exit(1);
}
console.log("chat-attach-after-viewer E2E passed");
