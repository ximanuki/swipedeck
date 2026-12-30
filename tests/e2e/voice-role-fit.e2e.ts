// #658 R2: Verify #themeEditor #voiceRole stacks vertically at full row width so
// "テーマの標準 · MC + SE" / "Theme default · MC + SE" renders without truncation
// on Carbon Dark and On Air across mobile and desktop viewports, with 0px overflow.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  Bun.which("chrome"),
].find((c): c is string => !!c && existsSync(c));
if (!executablePath) {
  throw new Error("Chrome/Chromium not found. Pass SWIPEDECK_CHROME=/path/to/chrome");
}

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  publicDir: join(ROOT, "public"),
  allowedHosts: buildAllowedHosts("127.0.0.1,localhost"),
  log: () => {},
});
const base = `http://127.0.0.1:${server.port}`;

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

const THEMES = [
  { id: "carbon", query: "theme=carbon&mode=dark", expectedDesign: "carbon", expectedMode: "dark" },
  { id: "onair", query: "theme=onair", expectedDesign: "onair", expectedMode: "light" },
] as const;

const VIEWPORTS = [
  { width: 320, height: 568, isMobile: true, hasTouch: true },
  { width: 390, height: 844, isMobile: true, hasTouch: true },
  { width: 1280, height: 800, isMobile: false, hasTouch: false },
  { width: 1440, height: 900, isMobile: false, hasTouch: false },
] as const;

const LOCALES = [
  { lang: "ja", locale: "ja-JP", expectedText: "テーマの標準 · MC + SE" },
  { lang: "en", locale: "en-US", expectedText: "Theme default · MC + SE" },
] as const;

const errors: string[] = [];

try {
  for (const vp of VIEWPORTS) {
    for (const loc of LOCALES) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        locale: loc.locale,
        reducedMotion: "reduce",
        serviceWorkers: "block",
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
      });
      await ctx.addInitScript((lang) => localStorage.setItem("swipedeck.lang", lang), loc.lang);
      const page = await ctx.newPage();
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(`console(${vp.width}x${vp.height}/${loc.lang}): ${m.text()}`);
      });
      page.on("pageerror", (e) => {
        errors.push(`pageerror(${vp.width}x${vp.height}/${loc.lang}): ${e.message}`);
      });

      try {
        for (const theme of THEMES) {
          const caseId = `${theme.id}/${loc.lang}/${vp.width}x${vp.height}`;
          await page.goto(`${base}/?${theme.query}`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector("body[data-ready]", { state: "attached" });
          await page.click("#openSettings");
          await page.click('#settingsSheet button[data-studio="sound"]');
          await page.waitForSelector("#themeEditor[open]");
          await page.waitForSelector("#edit-sound:not([hidden]) #voiceRole");
          await page.evaluate(() => document.fonts.ready);

          const m = await page.evaluate(() => {
            const html = document.documentElement;
            const editor = document.getElementById("themeEditor")!;
            const controls = editor.querySelector<HTMLElement>(".te-controls")!;
            const label = editor.querySelector<HTMLElement>("#edit-sound .te-voice label")!;
            const caption = label.querySelector<HTMLElement>("span")!;
            const select = document.getElementById("voiceRole") as HTMLSelectElement;
            const player = document.getElementById("voicePlayer")!;
            const labelStyle = getComputedStyle(label);
            const cs = getComputedStyle(select);
            const selectedText = select.selectedOptions[0]?.textContent?.trim() ?? "";

            const canvas = document.createElement("canvas");
            const g = canvas.getContext("2d")!;
            g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
            const measuredTextWidth = g.measureText(selectedText).width;

            const editorRect = editor.getBoundingClientRect();
            const labelRect = label.getBoundingClientRect();
            const captionRect = caption.getBoundingClientRect();
            const selectRect = select.getBoundingClientRect();

            return {
              design: html.dataset.design ?? "",
              mode: html.dataset.mode ?? "",
              lang: html.lang,
              value: select.value,
              selectedText,
              playerHidden: player.hidden,
              flexDirection: labelStyle.flexDirection,
              labelWidth: labelRect.width,
              captionBottom: captionRect.bottom,
              selectTop: selectRect.top,
              selectWidth: selectRect.width,
              selectHeight: selectRect.height,
              selectRight: selectRect.right,
              editorRight: editorRect.right,
              clientWidth: select.clientWidth,
              measuredTextWidth,
              docScrollWidth: html.scrollWidth,
              innerWidth: window.innerWidth,
              controlsScrollWidth: controls.scrollWidth,
              controlsClientWidth: controls.clientWidth,
            };
          });

          const issues: string[] = [];
          if (m.design !== theme.expectedDesign) issues.push(`design=${m.design} (expected ${theme.expectedDesign})`);
          if (m.mode !== theme.expectedMode) issues.push(`mode=${m.mode} (expected ${theme.expectedMode})`);
          if (m.lang !== loc.lang) issues.push(`lang=${m.lang} (expected ${loc.lang})`);
          if (m.value !== "") issues.push(`value="${m.value}" (expected "")`);
          if (m.selectedText !== loc.expectedText) issues.push(`selectedText="${m.selectedText}" (expected "${loc.expectedText}")`);
          if (m.playerHidden) issues.push("#voicePlayer hidden");
          if (m.flexDirection !== "column") issues.push(`label flexDirection=${m.flexDirection}`);
          if (m.selectTop < m.captionBottom - 0.5) {
            issues.push(`selectTop=${m.selectTop.toFixed(1)} < captionBottom=${m.captionBottom.toFixed(1)}`);
          }
          if (m.selectWidth < m.labelWidth - 2) {
            issues.push(`selectWidth=${m.selectWidth.toFixed(1)}px < labelWidth=${m.labelWidth.toFixed(1)}px`);
          }
          if (m.selectHeight < 44) issues.push(`selectHeight=${m.selectHeight.toFixed(1)}px < 44px`);
          if (m.measuredTextWidth + 36 > m.clientWidth) {
            issues.push(
              `text "${m.selectedText}" (${m.measuredTextWidth.toFixed(1)}px + 36px = ${(m.measuredTextWidth + 36).toFixed(1)}px) > clientWidth=${m.clientWidth}px`,
            );
          }
          if (m.docScrollWidth > m.innerWidth) {
            issues.push(`horizontal overflow docScrollWidth=${m.docScrollWidth} > innerWidth=${m.innerWidth}`);
          }
          if (m.controlsScrollWidth > m.controlsClientWidth + 1) {
            issues.push(`controls overflow ${m.controlsScrollWidth} > ${m.controlsClientWidth}`);
          }
          if (m.selectRight > m.editorRight + 1) {
            issues.push(`selectRight=${m.selectRight.toFixed(1)} > editorRight=${m.editorRight.toFixed(1)}`);
          }
          assert.deepEqual(issues, [], `${caseId}: ${issues.join("; ")}`);
          console.log(
            `OK ${caseId}: text=${m.measuredTextWidth.toFixed(1)}px (+36=${(m.measuredTextWidth + 36).toFixed(1)}px) <= clientWidth=${m.clientWidth}px, select=${m.selectWidth.toFixed(1)}x${m.selectHeight.toFixed(1)}px, label=${m.labelWidth.toFixed(1)}px, overflow=${m.docScrollWidth - m.innerWidth}px`,
          );
        }
      } finally {
        await ctx.close();
      }
    }
  }

  assert.deepEqual(errors, [], `Browser console/page errors:\n${errors.join("\n")}`);
  console.log("PASS voice-role-fit: Carbon Dark & On Air x 320/390/1280/1440 x JA/EN (16/16), full-width vertical #voiceRole with 0 truncation and 0px overflow.");
} finally {
  app.events.closeAll();
  await browser.close();
  void server.stop(true);
}
process.exit(0);
