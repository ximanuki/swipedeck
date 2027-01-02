import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { DOUBLE_PRESS_MS } from "../../src/client/double-press";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c) => c && existsSync(c));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "sd-android-deck-"));
const photo = { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(encodePng(32, 32, new Uint8Array(32 * 32 * 4).fill(200))) };
const chatId = "chat-635";


function fakeOrca(): Runner {
  let entries: unknown[] = [];
  const item = {
    number: 5, status: "needs-you", title: "添付の確認", owner: { name: "StudioBot" },
    chat: { id: chatId, title: "添付の確認", kind: "home" }, question: { eventId: "e5", text: "この案で進めてよいですか？" },
  };
  const items = [item, { ...item, number: 6, title: "別のカード", question: { eventId: "e6", text: "色を変えますか？" } }];
  return async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list": return ok({ bots: [{ id: "s1", name: "StudioBot", paused: false, chats: { count: 1 } }] });
      case "bot chats": return ok({ bot: "StudioBot", chats: [{ id: chatId, title: "添付の確認", home: true, lastActivityAt: Date.now(), lastAsked: "", lastSaid: "" }] });
      case "bot item":
        if (args[2] === "list") return ok(args.includes("in-progress") ? { items: [] } : { items, counts: { needs_you: 2 } });
        return ok({ item: items.find((entry) => entry.number === Number(args[3])), events: [] });
      case "agent read": return ok({ orcaSessionId: chatId, kind: "chat", state: "working", entries });
      case "agent send":
        entries = [...entries, { kind: "message", role: "user", text: args.find((a) => a.startsWith("--text="))!.slice(7) }];
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      default: return ok({});
    }
  };
}

type Deck = typeof window & {
  __swipedeckHasUnsavedInput(): boolean;
  __swipedeckAndroidBack(): boolean;
};

const dirty = (page: Page) => page.evaluate(() => (window as Deck).__swipedeckHasUnsavedInput());
const back = (page: Page) => page.evaluate(() => (window as Deck).__swipedeckAndroidBack());

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  const size = { width: 412, height: 915 };
  const { server, app } = startServer({
    host: "127.0.0.1", port: 0, providers: "orca", runner: fakeOrca(), liveEnabled: true, demoMode: false, ssePollMs: 30_000,
    historyStorePath: null, inboxStorePath: null, chatAttachmentsDir: join(tmp, `att-${size.width}`),
    lexiconPath: join(tmp, "LEXICON.md"), publicUrl: null, allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }), log: () => {},
  });
  try {
    const page = await browser.newPage({
      viewport: size, isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block", reducedMotion: "reduce",
    });
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.url.origin);
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    const click = (selector: string) => page.locator(selector).click();
    const switchCard = async () => {
      await click("#openQueue");
      await click(".nav-row:not([aria-current])");
    };
    await click("#openSettings");
    assert.equal(await dirty(page), false);
    await click("#settingsOpenHistory");
    await page.locator("#historySheet:visible").waitFor();
    assert.equal(await dirty(page), false);
    assert.equal(await back(page), true);
    assert.equal(await page.locator("#settingsSheet").isVisible(), true);
    assert.equal(await back(page), true);
    assert.equal(await back(page), false);
    await click("#openClarify");
    assert.equal(await page.locator("#clarifyReasons [data-reason]").count(), 9);
    assert.equal(await dirty(page), false);
    await click("[data-testid=clarify-reason-why]");
    assert.equal(await dirty(page), true);
    await click("[data-testid=clarify-reason-why]");
    assert.equal(await dirty(page), false);
    await page.locator("#clarifyNote").fill("clarification");
    assert.equal(await dirty(page), true);
    await page.locator("#clarifyNote").fill("  ");
    assert.equal(await dirty(page), false);
    await click("[data-testid=clarify-reason-visual]");
    assert.equal(await back(page), true);
    assert.equal(await page.locator("#clarifySheet").isVisible(), false);
    assert.equal(await back(page), false);
    // Back keeps what was picked, so it still counts as unsent until it is taken off and closed again.
    assert.equal(await dirty(page), true);
    await click("#openClarify");
    assert.equal(await page.locator("[data-testid=clarify-reason-visual]").getAttribute("aria-checked"), "true");
    await click("[data-testid=clarify-reason-visual]");
    assert.equal(await back(page), true);
    assert.equal(await dirty(page), false);
    await click("#openNoteDock");
    const draft = page.locator("#commentInput");
    await draft.fill("keep this");
    assert.equal(await dirty(page), true);
    await draft.fill("");
    assert.equal(await dirty(page), false);
    const input = page.locator("#commentAttachInput");
    await input.setInputFiles(photo);
    const ready = page.locator("#commentStaging .staged-item:not([data-uploading])");
    await ready.waitFor();
    assert.equal(await dirty(page), true);
    await draft.fill("keep this");
    await click("#drawerClose");
    assert.equal(await dirty(page), true);
    await switchCard();
    await click("#openNoteDock");
    assert.equal(await draft.inputValue(), "");
    assert.equal(await ready.count(), 0);
    await page.keyboard.press("Escape");
    await switchCard();
    await click("#openNoteDock");
    await ready.waitFor();
    assert.equal(await draft.inputValue(), "keep this");
    console.log("PASS S1 settings, text, attachment, close, target isolation and reopen");

    let sends = 0;
    page.on("request", (request) => { if (request.url().endsWith("/api/comment")) sends++; });
    await click("#drawerClose");
    await page.route("**/api/comment/attachment/*", (route) =>
      route.request().method() === "HEAD" ? route.fulfill({ status: 404 }) : route.continue());
    await click("#openNoteDock");
    await page.locator("#commentAttachStatus:visible").waitFor();
    assert.equal(await ready.count(), 0);
    assert.equal(await draft.inputValue(), "keep this");
    assert.equal(sends, 0);
    await click("#commentSend");
    await page.locator("#undoToast:visible").waitFor();
    assert.equal(await dirty(page), true);
    assert.equal(await back(page), false);
    assert.equal(sends, 0);
    console.log("PASS S1 expired attachment keeps text without sending, send-wait stays protected");

    await page.locator("#undoToast:not([data-guard])").waitFor();
    // A second tap on the same spot is intentionally ignored after the bar becomes ready.
    await page.waitForTimeout(DOUBLE_PRESS_MS);
    await click("#undoBtn");
    await page.locator("#undoToast").waitFor({ state: "hidden" });
    assert.equal(sends, 0);
    // Taken back: the words are on the card again, so they still count as unsent until they are cleared.
    assert.equal(await dirty(page), true);
    await click("#openNoteDock");
    assert.equal(await draft.inputValue(), "keep this");
    await draft.fill("");
    await click("#drawerClose");
    assert.equal(await dirty(page), false);
    await click("#openQueue");
    assert.equal(await dirty(page), false);
    await click('#queueDialog [data-testid="bot-led-StudioBot"]');
    await page.locator("#agentDraft:visible").waitFor();
    await page.locator("#agentDraft").fill("chat text");
    assert.equal(await dirty(page), true);
    await page.locator("#agentDraft").fill("");
    assert.equal(await dirty(page), false);
    await page.locator("#agentAttachInput").setInputFiles(photo);
    await page.locator("#agentStaging .staged-item:not([data-uploading])").waitFor();
    assert.equal(await dirty(page), true);
    await click("#agentSend");
    await page.locator("#agentFeed .chat-att-img-btn").first().click();
    await page.locator("#fsClose:visible").waitFor();
    assert.equal(await back(page), true);
    await page.locator("#agentDraft:visible").waitFor();
    // The chat dialog is modal, so exercise the same programmatic trigger as the app.
    await page.evaluate(() => document.getElementById("openSettings")!.click());
    await page.locator("#settingsSheet:visible").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#settingsSheet").isVisible(), false);
    assert.equal(await page.locator("#agentDialog").isVisible(), true);
    assert.equal(await back(page), true);
    assert.equal(await page.locator("#agentDialog").isVisible(), false);
    assert.equal(await page.locator("#queueDialog").isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#queueDialog").isVisible(), false);
    assert.equal(await back(page), false);
    assert.deepEqual(errors, []);
    console.log("PASS S4 list → chat → media, chat → settings, Android Back and Escape pop one layer each");
  } finally {
    app.inbox?.dispose();
    void server.stop(true);
  }
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
