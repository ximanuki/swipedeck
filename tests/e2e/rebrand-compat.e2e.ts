import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server";

const executablePath = [process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
assert(executablePath);
const token = crypto.randomUUID();
const { app, server } = startServer({
  port: 0, host: "127.0.0.1", providers: "inbox", inboxToken: token, inboxStorePath: null,
  historyStorePath: null, lexiconPath: null, notifySettingsPath: null, questionGateEnabled: false,
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }), ssePollMs: 300,
  runner: async () => { throw Error("unexpected CLI call"); }, log: () => {},
});
const origin = server.url.origin;
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => Object.assign(window, { SwipedeckAndroid: { getAppVersion: () => "0.6.1" } }));
  const old = await ctx.newPage();
  // L1 passes the pre-upgrade app built from the base commit. Standalone runs
  // can also check two current tabs without a second checkout.
  const legacy = process.argv.find(a => a.startsWith("--legacy-bundle="))?.slice("--legacy-bundle=".length);
  if (legacy) await old.route("**/dist/app.js?*", route => route.fulfill({ path: legacy, contentType: "text/javascript" }));
  const decisions: number[] = [];
  ctx.on("response", res => {
    if (new URL(res.url()).pathname === "/api/decide") decisions.push(res.status());
  });
  await old.goto(origin);
  await old.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal(await old.locator('meta[name="swipedeck-token"]').count(), 1);
  assert.equal(await old.locator('meta[name="swipeduck-token"]').count(), 0);
  await old.evaluate(() => localStorage.setItem("swipedeck.lang", "en"));
  await ctx.setOffline(true);
  const current = await ctx.newPage();
  const offline = await current.goto(origin);
  assert(offline?.fromServiceWorker());
  await current.locator('#queueZero[data-stage="offline"]').waitFor();
  assert.equal(await current.locator('meta[name$="-token"]').count(), 0);
  assert.equal(await current.evaluate(() => document.documentElement.lang), "en");
  const ask = await fetch(origin + "/api/inbox/asks", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ agent: "L1", title: "Compatibility", question: "Which color?",
      options: [{ label: "Cobalt" }, { label: "Amber" }] }),
  });
  assert.equal(ask.status, 201);
  const { id } = await ask.json() as { id: string };
  await ctx.setOffline(false);
  for (const page of [old, current]) await page.locator('#card [data-testid="card-title"]').waitFor();
  await current.locator('#card [data-testid^="opt-"]', { hasText: "Cobalt" }).first().click();
  await current.locator('[data-testid="card-confirm-btn"]').click();
  await current.locator('[data-testid="send-now-btn"]').click();
  await old.locator('#queueZero[data-stage="welcome"]').waitFor();
  assert.equal(app.inbox!.get(id)!.status, "answered");
  assert.equal(decisions.filter(code => code === 200).length, 1);
  assert(decisions.every(code => code === 200 || code === 403));
  console.log("PASS", legacy ? "base + current tabs" : "two tabs", "old Android bridge, offline shell, reconnect, one answer", decisions);
} finally {
  await browser.close();
  server.stop(true);
}
