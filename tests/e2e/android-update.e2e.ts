import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createApp, serveOptions } from "../../src/server/index";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome")].find((f): f is string => !!f && existsSync(f));
assert(executablePath);
const dir = mkdtempSync(join(tmpdir(), "sd-android-e2e-"));
const key = join(dir, "local.key");
const cert = join(dir, "local.crt");
const tls = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
  "-subj", "/CN=localhost", "-keyout", key, "-out", cert]);
assert.equal(tls.exitCode, 0);
const bytes = Buffer.from("PK\x03\x04test");
const notes = "<b>更新内容</b>\n" + "テスト".repeat(24);
writeFileSync(join(dir, "8.apk"), bytes);
writeFileSync(join(dir, "release.json"), JSON.stringify({
  applicationId: "com.ximanuki.swipedeck", versionCode: 8, versionName: "0.7.0",
  sizeBytes: bytes.length, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), releaseNotes: notes,
}));
function serve(enabled: boolean, https = true) {
  const app = createApp({ providers: "inbox", inboxStorePath: null, publicUrl: null, allowedHosts: ["127.0.0.1"],
    log: () => {}, ...(enabled ? { androidUpdateDir: dir } : {}) });
  const server = Bun.serve({ ...serveOptions(app, "127.0.0.1", 0),
    ...(https ? { tls: { key: Bun.file(key), cert: Bun.file(cert) } } : {}) });
  return { app, server };
}
const off = serve(false);
const on = serve(true);
const http = serve(true, false);
const browser = await chromium.launch({ executablePath, args: ["--disable-gpu"] });
const errors: string[] = [];
try {
  const themes = ["standard&mode=light", "standard&mode=dark", "onair", "eight", "terminal"];
  const cases: [typeof on, boolean, string, number][] = [
    [off, false, "standard", 360], [off, true, "eight", 360], [http, true, "terminal", 360],
    [on, false, "standard", 360], [on, true, "standard", 360],
  ];
  for (const width of [390, 1440]) for (const theme of themes) cases.push([on, true, theme, width]);
  for (const [host, mock, theme, width] of cases) {
    const retro = theme === "eight" || theme === "terminal";
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: "block", locale: "ja-JP",
      isMobile: width < 900, hasTouch: width < 900, viewport: { width, height: width === 1440 ? 900 : 844 },
      reducedMotion: "reduce" });
    if (mock) await ctx.addInitScript(() => {
      let state: Record<string, unknown> = {};
      const w = window as unknown as Record<string, unknown>;
      w.SwipedeckAndroid = { getAppVersion: () => "0.6.1", isVoiceAvailable: () => false, setThemeMode() {} };
      const bridge = {
        onmessage: (_: MessageEvent) => {},
        async postMessage(action: string) {
          if (action === "confirm") state = { ...state, phase: "downloading", percent: 42 };
          else if (action === "confirmLater") state.phase = "idle";
          else if (action === "confirmCancel") state.phase = "available";
          else {
            const r = await fetch("/api/android/release");
            const meta = r.ok ? await r.json() : null;
            state = meta ? { supported: true, current: "0.6.1", name: meta.versionName, notes: meta.releaseNotes,
              size: meta.sizeBytes, phase: "available", percent: 0 } : { supported: false };
            document.body.dataset.releaseStatus = String(r.status);
          }
          bridge.onmessage(new MessageEvent("message", { data: JSON.stringify(state) }));
        },
      };
      w.SwipedeckUpdate = bridge;
      window.addEventListener("mock-check-failure", () => {
        state.phase = "failed";
        bridge.onmessage(new MessageEvent("message", { data: JSON.stringify(state) }));
      });
    });
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(10_000);
    await page.goto(host.server.url.origin + "/?theme=" + theme, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    if (host === on && mock) {
      await page.waitForSelector("#openSettings[data-update]");
      const dot = await page.locator("#openSettings").evaluate(el => {
        const style = getComputedStyle(el, "::before");
        return { display: style.display, content: style.content, width: parseFloat(style.width),
          height: parseFloat(style.height), top: style.top, right: style.right, left: style.left,
          bottom: style.bottom, color: style.backgroundColor, radius: style.borderRadius,
          visible: style.visibility === "visible" && Number(style.opacity) > 0 };
      });
      console.log(width, theme, "badge", JSON.stringify(dot));
      assert.notEqual(dot.display, "none");
      assert.notEqual(dot.content, "none");
      assert(dot.visible && dot.width > 0 && dot.height > 0);
      assert.notEqual(dot.color, "rgba(0, 0, 0, 0)");
      assert.deepEqual([dot.top, dot.right], ["6px", "6px"]);
      assert(dot.left === "auto" || parseFloat(dot.left) > 6);
      assert(dot.bottom === "auto" || parseFloat(dot.bottom) > 6);
      if (retro) assert.equal(dot.radius, "0px");
    }
    await page.locator("#openSettings").click();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    if (mock && host !== http) await page.waitForSelector(`body[data-release-status="${host === off ? 404 : 200}"]`);
    const row = page.locator("#androidUpdate");
    const absent = page.locator("#androidUpdate, #openSettings[data-update]");
    if (host !== on || !mock) {
      assert.equal(await absent.count(), 0);
      console.log(`hidden=true server=${host === off ? "default" : host === http ? "http" : "enabled"} mock=${mock}`);
    } else {
      await row.scrollIntoViewIfNeeded();
      assert.equal(await absent.count(), 2);
      assert.equal(await row.locator("p").textContent(), notes);
      assert.equal(await row.locator("b").count(), 0);
      assert.match(await row.innerText(), /v0.6.1 → v0.7.0 · 8 B/);
      const metrics = await row.evaluate(el => {
        const buttons = Array.from(el.querySelectorAll("button"));
        return {
          design: document.documentElement.dataset.design,
          overflow: Math.max(...[el, el.closest(".st-body")!, ...buttons].map(n => n.scrollWidth - n.clientWidth)),
          height: Math.min(...buttons.map(b => b.getBoundingClientRect().height)),
          tap: [...new Set(buttons.map(b => getComputedStyle(b).getPropertyValue("-webkit-tap-highlight-color")))],
          corners: [...new Set(buttons.map(b => getComputedStyle(b).borderRadius))],
        };
      });
      console.log(theme, JSON.stringify(metrics));
      assert.equal(metrics.overflow, 0);
      assert(metrics.height >= 44);
      assert.deepEqual(metrics.tap, ["rgba(0, 0, 0, 0)"]);
      if (!theme.startsWith("standard")) assert.equal(metrics.design, theme);
      if (retro) {
        assert.deepEqual(metrics.corners, ["0px"]);
      }
      const button = (name: string) => row.getByRole("button", { name, exact: true });
      await page.evaluate(() => window.dispatchEvent(new Event("mock-check-failure")));
      const failure = await row.locator("output").evaluate(el => {
        const style = getComputedStyle(el);
        // Resolve CSS colors, including color-mix, through the browser's sRGB canvas.
        const canvas = document.createElement("canvas").getContext("2d")!;
        function luminance(color: string) {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          const channels = Array.from(canvas.getImageData(0, 0, 1, 1).data).map(value => {
            const v = value / 255;
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
        }
        const fg = luminance(style.color), bg = luminance(style.backgroundColor);
        return { color: style.color, background: style.backgroundColor,
          ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) };
      });
      console.log(width, theme, "failure", JSON.stringify(failure));
      assert(failure.ratio >= 4.5);
      assert.equal(await row.locator("button").count(), 1);
      await button("更新を確認").click();
      await button("更新する").click();
      const progress = await row.locator("progress").evaluate(el => {
        const style = getComputedStyle(el);
        return { appearance: style.appearance, radius: style.borderRadius, height: style.height };
      });
      console.log(width, theme, "progress", JSON.stringify(progress));
      assert.equal(progress.appearance, "none");
      assert.equal(progress.radius === "0px", retro);
      assert.equal(await row.locator("output").innerText(), "42%");
      await button("中止").click();
      await button("あとで").click();
      assert.equal(await row.locator("button").count(), 1);
      assert.equal(await page.locator("#openSettings[data-update]").count(), 0);
      await button("更新を確認").click();
      await button("更新する").waitFor();
      if (theme === "terminal" && width === 1440) {
        rmSync(join(dir, "release.json"));
        await button("更新を確認").click();
        await row.waitFor({ state: "detached" });
        assert.equal(await absent.count(), 0);
      }
    }
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log("Android update E2E passed");
} finally {
  await browser.close();
  for (const { app, server } of [on, off, http]) {
    app.events.closeAll();
    app.inbox?.dispose();
    await server.stop(true);
  }
  rmSync(dir, { recursive: true, force: true });
}
