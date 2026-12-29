// The visible buttons are smaller than their touch targets. Count consecutive
// on-screen CSS pixels, including the part supplied by the button's pseudo-element.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { startServer } from "../../src/server/index";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
assert(executablePath, "Pass --SWIPEDECK_CHROME=/path/to/chrome");

const viewports = [[390, 844], [320, 568], [412, 915], [844, 390]] as const;
const themes = ["eight", "terminal", "carbon", "standard", "sky", "onair"];
const failures: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true });
const { server } = startServer({ host: "127.0.0.1", port: 0, demoMode: true, log: () => {} });
try {
  for (const [width, height] of viewports) {
    for (const lang of ["ja", "en"]) {
      for (const theme of themes) {
        const label = `${width}x${height} ${lang} ${theme}`;
        const page = await browser.newPage({ viewport: { width, height }, locale: lang, isMobile: true, hasTouch: true });
        const mode = theme === "standard" || theme === "onair" ? "light" : "dark";
        await page.goto(`${server.url.origin}/?theme=${theme}&mode=${mode}`);
        await page.locator("body[data-ready] #dockChat").waitFor();
        const result = await page.evaluate(async () => {
          await document.fonts.ready;
          const root = document.documentElement;
          const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("#dock .dock-btn"), button => {
            const { x, y, width, height } = button.getBoundingClientRect();
            const center = Math.floor(x + width / 2);
            let run = 0, rows = 0, end = -1;
            for (let row = 0; row < innerHeight; row++) {
              run = button.contains(document.elementFromPoint(center, row)) ? run + 1 : 0;
              if (run > rows) {
                rows = run;
                end = row;
              }
            }
            return { id: button.id, rect: [x, y, width, height], start: end - rows + 1, end, rows };
          });
          return {
            theme: root.dataset.design ?? "standard", lang: root.lang, mode: root.dataset.mode,
            viewport: [innerWidth, innerHeight], overflow: root.scrollWidth - root.clientWidth, buttons,
          };
        });
        console.log(JSON.stringify(result));
        assert.deepEqual(result.viewport, [width, height], label);
        assert.equal(result.lang, lang, label);
        assert.equal(result.theme, theme, label);
        if (theme === "carbon" || theme === "standard") assert.equal(result.mode, mode, label);
        assert.equal(result.overflow, 0, label);
        assert.deepEqual(result.buttons.map(b => b.id), ["dockChat", "openLexicon", "openClarify", "openNoteDock"], label);
        for (const b of result.buttons) {
          if (b.rows < 44) failures.push(`${label} ${b.id}: y=${b.start}..${b.end} (${b.rows}px)`);
        }
        await page.close();
      }
    }
  }
  assert.equal(failures.length, 0, "Expected at least 44 consecutive rows:\n" + failures.join("\n"));
  console.log("PASS all dock buttons have at least 44 consecutive rows in the viewport");
} finally {
  await browser.close();
  server.stop(true);
}
