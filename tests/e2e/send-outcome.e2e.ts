// False-failure regression (E2E, real browser + real server + fake Orca CLI).
// The owner answers a card; the server delivers it (sent=true) but the HTTP response never reaches the
// page (Playwright aborts it after the server answered, like a phone suspending mid-request). The deck
// must NOT show "送信に失敗しました…カードを戻しました": it confirms the outcome with GET /api/outcome
// and shows "送信を確認しました", with exactly one Orca send.
// Also: POST lost before the server -> one automatic re-send with the same requestId; send timeout
// (504 send_unknown) -> honest notice, card not restored, no re-send; definitive 502 -> card restored.
// Lost 409 refusal (outcome "rejected") -> the typed comment comes back in the drawer, never lost.
// Synthetic data only (bot "Harborlight", items 61-64). Runs standalone
// (`bun tests/e2e/send-outcome.e2e.ts`) and from `bun run test:e2e`.

import "../isolate-data-dir";
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner, RunResult } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const card = (n: number) => `orca:Harborlight:${n}`;

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const viewed = (page: Page) => page.getAttribute("[data-testid=deck-card]", "data-card-id");
const banners = (page: Page) => page.evaluate(() => (window as unknown as { __msgs: string[] }).__msgs.slice());
const clearBanners = (page: Page) => page.evaluate(() => ((window as unknown as { __msgs: string[] }).__msgs.length = 0));
const deckIds = (page: Page) =>
  page.evaluate(() => {
    // The deck renders one card; the LED rail / counters are not needed: read the live card plus the stack.
    return Array.from(document.querySelectorAll("[data-card-id]")).map((el) => el.getAttribute("data-card-id"));
  });

/** Decides the card in view with ArrowRight and skips the 8 s undo window with 今すぐ送る. */
async function decideNow(page: Page, id: string): Promise<void> {
  await page.waitForFunction((cid) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === cid, id, { timeout: 10_000 });
  await sleep(700); // ask settle window after a card change
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
  await sleep(420); // toast touch guard
  await page.locator("[data-testid=send-now-btn]").click();
}

async function waitBanner(page: Page, text: string, timeout = 15_000): Promise<void> {
  await page.waitForFunction((t) => (window as unknown as { __msgs: string[] }).__msgs.some((m) => m.includes(t)), text, { timeout });
}

export async function runSendOutcomeE2E(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-send-outcome-"));
  const sends: number[] = [];
  const waiting = new Set([61, 62, 63, 64]);
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const item = (n: number) => ({ number: n, owner: { name: "Harborlight" }, title: `Pier 点検日程 ${n}`, status: waiting.has(n) ? "needs_you" : "in_progress", question: { eventId: `evt-${n}`, text: `点検日程の案 ${n} です。`, decisions: [] } });
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Harborlight", paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      const n = Number(args[args.indexOf("--item") + 1]);
      sends.push(n);
      if (n === 63) return { code: 143, stdout: "", stderr: "", timedOut: true }; // killed at the timeout
      if (n === 64) return { code: 1, stdout: "", stderr: "orca: refused" }; // definitive failure
      return ok({});
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      const items = [...waiting].sort((a, b) => a - b).map(item);
      return ok({ items, counts: { needs_you: items.length } });
    }
    if (args[2] === "show") return ok({ item: item(Number(args[3])), events: [] });
    return ok({});
  };
  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    runner,
    providers: "orca",
    liveEnabled: true,
    ssePollMs: 400,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: null,
    inboxStorePath: null,
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  const base = `http://127.0.0.1:${server.port}`;
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block" });
    await context.addInitScript(() => {
      // Records every banner text (the banner is reused, so later messages overwrite earlier ones).
      const w = window as unknown as { __msgs: string[] };
      w.__msgs = [];
      document.addEventListener("DOMContentLoaded", () => {
        const el = document.getElementById("arenaMsg");
        if (!el) return;
        new MutationObserver(() => {
          const t = el.textContent ?? "";
          if (t) w.__msgs.push(`${el.dataset.tone ?? ""}|${t}`);
        }).observe(el, { childList: true, characterData: true, subtree: true });
      });
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const outcomeChecks: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/outcome")) outcomeChecks.push(r.url());
    });
    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");

    // ---- 1. The incident: delivered, response lost ------------------------------------------------
    const decideBodies: Array<{ requestId?: string; cardId?: string }> = [];
    let mode: "drop-after-server" | "drop-before-server" | "pass" = "drop-after-server";
    await page.route("**/api/decide", async (route: Route) => {
      decideBodies.push(JSON.parse(route.request().postData() ?? "{}"));
      if (mode === "drop-after-server") {
        mode = "pass";
        const res = await route.fetch(); // the server handles it: sent=true
        await res.body();
        await route.abort("failed"); // ...but the page never gets the response (fetch -> TypeError)
        return;
      }
      if (mode === "drop-before-server") {
        mode = "pass";
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await clearBanners(page);
    await decideNow(page, card(61));
    await waitBanner(page, "送信結果を確認しています");
    await waitBanner(page, "Harborlight #61 への送信を確認しました");
    await sleep(1200); // any late restore / refresh would show up here
    let msgs = await banners(page);
    expect(!msgs.some((m) => m.includes("送信に失敗")), `incident: send.failed never fires (${msgs.join(" / ")})`);
    expect(msgs.some((m) => m.startsWith("info|") && m.includes("確認しています")), "incident: neutral info banner while verifying");
    expect(msgs.some((m) => m.startsWith("ok|") && m.includes("送信を確認しました")), "incident: ok confirmation banner");
    expect(!(await deckIds(page)).includes(card(61)), "incident: the delivered card is NOT restored to the deck");
    expect(sends.filter((n) => n === 61).length === 1, `incident: exactly 1 Orca send for #61 (${sends})`);
    expect(outcomeChecks.length >= 1, "incident: the client asked GET /api/outcome");
    expect(decideBodies.length === 1 && /^[A-Za-z0-9_-]{8,64}$/.test(decideBodies[0]!.requestId ?? ""), "incident: one POST carrying a requestId");
    console.log("  ✓ incident: server sent=true + lost response -> verifying -> 送信を確認しました (card not restored, 1 send)");

    // ---- 2. Lost before the server -> outcome unknown -> one automatic re-send ---------------------
    mode = "drop-before-server";
    decideBodies.length = 0;
    await clearBanners(page);
    await decideNow(page, card(62));
    await waitBanner(page, "Harborlight #62 への送信を確認しました");
    msgs = await banners(page);
    expect(!msgs.some((m) => m.includes("送信に失敗")), "unknown: no false failure");
    expect(decideBodies.length === 2 && decideBodies[0]!.requestId === decideBodies[1]!.requestId, `unknown: exactly one re-send with the same requestId (${JSON.stringify(decideBodies)})`);
    expect(sends.filter((n) => n === 62).length === 1, "unknown: exactly 1 Orca send for #62");
    expect(!(await deckIds(page)).includes(card(62)), "unknown: card stays answered");
    console.log("  ✓ unknown: POST never arrived -> one re-send (same requestId) -> confirmed, 1 send");

    // ---- 3. Send timed out (504 send_unknown) -> honest notice, no restore, no re-send --------------
    await clearBanners(page);
    await decideNow(page, card(63));
    await waitBanner(page, "確認できませんでした");
    await sleep(1500);
    msgs = await banners(page);
    expect(!msgs.some((m) => m.includes("送信に失敗")), "send_unknown: no send.failed");
    expect(!(await deckIds(page)).includes(card(63)), "send_unknown: card not restored");
    expect(sends.filter((n) => n === 63).length === 1, "send_unknown: never re-sent");
    console.log("  ✓ send_unknown: 504 -> 確認できませんでした, card not restored, 1 send attempt");

    // ---- 4. Definitive 502 orca_failed -> card restored + send.failed (unchanged behaviour) ---------
    await clearBanners(page);
    await decideNow(page, card(64));
    await waitBanner(page, "送信に失敗しました");
    await page.waitForFunction((cid) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === cid, card(64), { timeout: 5000 });
    expect((await viewed(page)) === card(64), "definitive failure: the card is back in view");
    console.log("  ✓ definitive 502 orca_failed: card restored + 送信に失敗しました");

    // ---- 5. A 409 refusal whose response was lost -> outcome "rejected" -> draft handed back ---------
    const DRAFT = "桟橋の点検は午前中にずらせますか？潮位の低い時間に合わせたいです。";
    let commentMode: "drop-after-server" | "pass" = "drop-after-server";
    await page.route("**/api/comment", async (route: Route) => {
      if (commentMode === "drop-after-server") {
        commentMode = "pass";
        const res = await route.fetch(); // the server refuses with 409 (the item moved on)
        await res.body();
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await clearBanners(page);
    await page.locator("[data-testid=dock-comment-btn]").click();
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    expect((await page.getAttribute("#drawerTarget", "data-card-id")) === card(64), "rejected: drawer bound to #64");
    await page.locator("[data-testid=comment-input]").fill(DRAFT);
    await page.locator("[data-testid=comment-send-btn]").click();
    await page.waitForSelector("#undoToast:not([hidden])", { timeout: 5000 });
    waiting.delete(64); // the bot moves #64 on while the comment waits in the undo window
    await sleep(420);
    await page.locator("[data-testid=send-now-btn]").click();
    await waitBanner(page, "確認しています");
    await page.waitForSelector("#drawerBackdrop:not([hidden])", { timeout: 15_000 });
    expect((await page.inputValue("[data-testid=comment-input]")) === DRAFT, "rejected: the typed comment is handed back 100% intact");
    expect((await page.getAttribute("#drawerTarget", "data-card-id")) === card(64), "rejected: draft stays locked on #64");
    msgs = await banners(page);
    expect(!msgs.some((m) => m.includes("送信に失敗")), `rejected: no send.failed (${msgs.join(" / ")})`);
    expect(msgs.some((m) => m.includes("送っていません")), "rejected: stale-target notice (nothing was sent)");
    expect(sends.filter((n) => n === 64).length === 1, "rejected: no comment was sent to #64 (only the earlier failed decide attempt)");
    console.log("  ✓ rejected: lost 409 -> outcome rejected -> comment draft handed back on #64");

    expect(pageErrors.length === 0, `no page errors (${pageErrors.join(" / ")})`);
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log("Send outcome E2E passed");
}

if (import.meta.main) {
  runSendOutcomeE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
