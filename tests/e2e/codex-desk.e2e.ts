// Regression for the opt-in desk. A preview cannot launch the Codex app server.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { startDesk } from "../../scripts/codex-desk";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless: true });

try {
  for (const [width, height, fail] of [[393, 852, false], [1440, 900, false], [320, 568, true]] as const) {
    const desk = await startDesk({ mode: fail ? "preview-failure" : "preview" });
    const mobile = width < 900;
    const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
      locale: "ja-JP", reducedMotion: fail ? "reduce" : "no-preference" });
    try {
      const errors: string[] = [], writes: string[] = [];
      page.on("pageerror", e => errors.push(e.name));
      page.on("console", m => { if (m.type() === "error") errors.push("console error"); });
      page.on("request", req => { if (req.method() === "POST") writes.push(new URL(req.url()).pathname); });
      page.on("response", r => { if (r.status() >= 400) errors.push(String(r.status())); });
      const hit = async (id: string) => {
        const l = page.getByTestId(id);
        if (mobile) await l.tap(); else await l.click();
      };
      page.setDefaultTimeout(10_000);
      await page.goto(desk.url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('body[data-ready] #card:visible');
      await page.waitForTimeout(750);
      const view = page.locator("#latestReceipt .codex-receipt");
      assert.equal(await page.getByTestId("card-confirm-btn").isEnabled(), false);
      assert.equal(await page.locator(".desk-choices").count(), 1);
      await hit("opt-left");
      await hit("card-confirm-btn");
      await page.waitForSelector("#undoToast:visible");
      await page.waitForTimeout(450);
      assert.equal(await view.isVisible(), false);
      if (width === 393) {
        await hit("undo-btn");
        await page.waitForSelector("#card:visible");
        await page.waitForTimeout(800);
        assert.deepEqual(writes, []);
        await hit("opt-right");
        await hit("card-confirm-btn");
        await page.waitForSelector("#undoToast:visible");
        await page.waitForTimeout(450);
      }
      await hit("send-now-btn");
      await view.waitFor();
      const phase = fail ? "unavailable" : "complete";
      if (!mobile) {
        // Leave the sheet open while the reply arrives. The query and focus should survive.
        await hit("qz-history-btn");
        const search = page.locator("#historySearch");
        await search.fill("明日");
        await page.waitForSelector('#historyList [data-phase="complete"]');
        assert.equal(await search.inputValue(), "明日");
        assert(await search.evaluate(n => n === document.activeElement));
        await hit("history-close-btn");
      }
      const status = '[data-phase="' + phase + '"]';
      await page.waitForSelector("#latestReceipt " + status);
      assert.deepEqual(await view.locator("li").evaluateAll(nodes => nodes.map(n => n.dataset.state)),
        fail ? ["done", "done", "waiting"] : ["done", "done", "done"]);
      assert(await view.locator(".receipt-preview").isVisible());
      if (!fail) assert((await view.locator(".receipt-response").innerText()).includes(width === 393 ? "質問をまとめる" : "画像を見比べる"));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("#latestReceipt " + status);
      assert(await page.getByTestId("qz-refresh-btn").isVisible());
      assert(await page.getByTestId("qz-history-btn").isVisible());
      assert(!(await page.locator("#tryInbox").isVisible()));
      const history = await (await page.request.get(new URL("/api/history", desk.url).href)).json();
      assert.equal(history.items.length, 1);
      assert.equal(history.items[0].codexReceipt.preview, true);
      assert.equal(!!history.items[0].codexReceipt.resumedAt, !fail);
      assert.deepEqual(writes, ["/api/decide"]);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await desk.close();
    }
  }
  console.log("Codex desk E2E passed (undo, receipt, history, failure, reload, one POST; no live Codex).");
} finally { await browser.close(); }
