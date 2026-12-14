// Real Chromium E2E for Item #371: Theme editor stays open after Save, shows
// inline saved feedback, isolates saved/draft references across tabs, rolls
// back only unsaved edits on × / backdrop / Esc, and meets WCAG AA across all themes.
import { chromium } from "playwright-core";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { startServer } from "../../src/server/index";
import { surfaces } from "../../src/client/surfaces";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME to your Chrome or Chromium executable.");

const browser = await chromium.launch({ executablePath, headless: true });
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  demoMode: true,
  liveEnabled: false,
  inboxStorePath: null,
  historyStorePath: null,
  lexiconPath: null,
  log: () => {},
});
const base = "http://127.0.0.1:" + server.port;
const errors: string[] = [];

async function runFlow(width: number, lang: "ja-JP" | "en-US") {
  const mobile = width < 900;
  const height = mobile ? 852 : 900;
  const page = await browser.newPage({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    locale: lang,
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => errors.push(`[${width}/${lang}] ${e.message}`));

  const ready = async () => {
    await page.waitForSelector("body[data-ready='1'] #card");
    await page.evaluate(() => document.fonts.ready);
  };
  const click = (sel: string) => page.locator(sel).first().click();
  const openStudio = async (section: "visual" | "type" | "layout" | "sound") => {
    if (await page.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden)) {
      await click("#openSettings");
      await page.waitForSelector("#settingsSheet:visible");
    }
    await click(`[data-studio="${section}"]`);
    await page.waitForSelector(`#edit-${section}:visible`);
  };
  const setInput = async (sel: string, val: string) => {
    await page.locator(sel).evaluate((el, v) => {
      (el as HTMLInputElement).value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, val);
  };

  await page.goto(base + "/?theme=mist");
  await ready();
  const expectedSaved = lang.startsWith("ja") ? "保存しました" : "Saved";
  const expectedUnsaved = lang.startsWith("ja") ? "未保存の変更があります" : "Unsaved changes";

  // 1. Open visual tab, edit Tab 1 (color + heading), save -> modal & parent Settings stay open.
  await openStudio("visual");
  await click("#themeVariations [data-variant-id=Moss]");
  await setInput("[data-tint=cta]", "#cc8844");
  await page.waitForSelector('#themeStatus[data-state="unsaved"]:visible');
  assert.equal((await page.locator("#themeStatus").textContent())?.trim(), expectedUnsaved);

  const saveWidthBefore = (await page.locator("#themeSave").boundingBox())!.width;
  await click("#themeSave");
  await page.waitForSelector('#themeStatus[data-state="saved"]:visible');

  // Verify modal stays open, parent Settings stays logically open, inline feedback is visible inside dialog.
  assert.equal(await page.locator("#themeEditor").evaluate((e) => (e as HTMLDialogElement).open), true);
  assert.equal(await page.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden), false);
  assert.equal((await page.locator("#themeStatus").textContent())?.trim(), expectedSaved);
  assert.equal(await page.locator("#themeStatus").getAttribute("role"), "status");
  assert.equal(await page.locator("#themeStatus").getAttribute("aria-live"), "polite");

  const geometry = await page.evaluate(() => {
    const dlg = document.getElementById("themeEditor")!;
    const status = document.getElementById("themeStatus")!;
    const saveBtn = document.getElementById("themeSave")!;
    const dr = dlg.getBoundingClientRect();
    const sr = status.getBoundingClientRect();
    return {
      overflowX: dlg.scrollWidth - dlg.clientWidth,
      saveWidth: saveBtn.getBoundingClientRect().width,
      insideDialog: sr.top >= dr.top && sr.bottom <= dr.bottom && sr.left >= dr.left && sr.right <= dr.right,
    };
  });
  assert.equal(geometry.overflowX, 0, "no horizontal overflow in theme editor");
  assert.equal(geometry.insideDialog, true, "saved feedback must be visible inside dialog bounds");
  assert.ok(Math.abs(geometry.saveWidth - saveWidthBefore) < 0.5, "save button width must not jump");

  // 2. Switch to another tab immediately -> "保存しました" clears automatically.
  await click("#panel-sound");
  await page.waitForSelector("#edit-sound:visible");
  assert.equal(await page.locator("#themeStatus").isHidden(), true, "saved status clears on tab switch");

  // 3. Edit Tab 4 (sound bank, level, cue override) WITHOUT saving -> close with × (#themeCancel).
  await click('[data-bank="pearl"]');
  await setInput("#effectLevel", "41");
  await click(".te-by-action summary");
  await page.selectOption('[data-cue="undo"]', "off");
  await page.waitForSelector('#themeStatus[data-state="unsaved"]:visible');
  assert.equal(await page.locator("#activeLevel").textContent(), "41%");

  await click("#themeCancel");
  await page.waitForSelector("#themeEditor", { state: "hidden" });
  // Parent Settings sheet stays open and becomes visible again!
  assert.equal(await page.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden), false);
  await page.waitForSelector("#settingsSheet:visible");
  // Tab 1 saved changes MUST remain; Tab 4 unsaved changes MUST be rolled back.
  assert.equal(await page.locator("body").getAttribute("data-variant"), "Moss");
  assert.equal(await page.locator("body").evaluate((e) => e.style.getPropertyValue("--personal-cta").toLowerCase()), "#cc8844");
  assert.equal(await page.locator("#activeLevel").textContent(), "74%");

  // Reopen and confirm controls reflect saved Tab 1 and rolled-back Tab 4.
  await openStudio("sound");
  assert.equal(await page.inputValue("#effectBank"), "");
  assert.equal(await page.inputValue("#effectLevel"), "74");
  assert.equal(await page.inputValue('[data-cue="undo"]'), "");

  // 4. Backdrop click dismiss: edit layout tab without saving -> click outside dialog -> rollback only layout.
  await click("#panel-layout");
  await page.selectOption('[data-appearance="size"]', "xlarge");
  await page.selectOption('[data-appearance="motion"]', "off");
  assert.equal(await page.locator("body").getAttribute("data-user-size"), "xlarge");
  assert.equal(await page.locator("body").getAttribute("data-user-motion"), "off");
  await page.waitForTimeout(300); // pass BACKDROP_OPEN_GUARD_MS (250ms)
  const dlgBox = (await page.locator("#themeEditor").boundingBox())!;
  const outsideX = mobile ? Math.round(width / 2) : Math.min(width - 20, Math.round(dlgBox.x + dlgBox.width + 60));
  const outsideY = mobile ? Math.max(20, Math.round(dlgBox.y - 40)) : Math.round(height / 2);
  await page.mouse.click(outsideX, outsideY);
  await page.waitForSelector("#themeEditor", { state: "hidden" });
  assert.equal(await page.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden), false);
  await page.waitForSelector("#settingsSheet:visible");
  assert.equal(await page.locator("body").getAttribute("data-variant"), "Moss");
  assert.equal(await page.locator("body").getAttribute("data-user-size"), null);
  assert.equal(await page.locator("body").getAttribute("data-user-motion"), null);

  // 5. Esc dismiss: edit type + sound cue override without saving -> press Escape -> rollback only unsaved.
  await openStudio("type");
  await page.selectOption('[data-appearance="heading"]', "round");
  assert.equal(await page.locator("body").getAttribute("data-user-heading"), "round");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#themeEditor", { state: "hidden" });
  // Crucially, Settings sheet behind must NOT have been closed by Escape.
  assert.equal(await page.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden), false);
  await page.waitForSelector("#settingsSheet:visible");
  assert.equal(await page.locator("body").getAttribute("data-variant"), "Moss");
  assert.equal(await page.locator("body").getAttribute("data-user-heading"), null);

  // 6. Save Tab 2 + Tab 4, verify editing clears saved feedback immediately, save again, test Esc right after Save, then reload.
  await openStudio("type");
  await page.selectOption('[data-appearance="heading"]', "round");
  await click("#themeSave");
  await page.waitForSelector('#themeStatus[data-state="saved"]:visible');
  // Editing immediately after save clears "saved" and restores "unsaved".
  await page.selectOption('[data-appearance="logo"]', "terminal");
  await page.waitForSelector('#themeStatus[data-state="unsaved"]:visible');
  await click("#panel-sound");
  await click('[data-bank="pearl"]');
  await setInput("#effectLevel", "61");
  await click(".te-by-action summary");
  await page.selectOption('[data-cue="undo"]', "off");
  // Rapid double-tap on Save must not error or close the dialog.
  await Promise.all([click("#themeSave"), click("#themeSave")]);
  await page.waitForSelector('#themeStatus[data-state="saved"]:visible');
  assert.equal(await page.locator("#themeEditor").evaluate((e) => (e as HTMLDialogElement).open), true);

  // Wait for auto-clear of saved feedback (1900ms timer).
  await page.waitForSelector("#themeStatus", { state: "hidden", timeout: 3500 });
  assert.equal(await page.locator("#themeEditor").evaluate((e) => (e as HTMLDialogElement).open), true);

  // Save once more and press Escape immediately -> closes ONLY themeEditor, keeps Settings open.
  await click("#themeSave");
  await page.waitForSelector('#themeStatus[data-state="saved"]:visible');
  await page.keyboard.press("Escape");
  await page.waitForSelector("#themeEditor", { state: "hidden" });
  assert.equal(await page.locator("#settingsBackdrop").evaluate((e) => (e as HTMLElement).hidden), false);
  await page.waitForSelector("#settingsSheet:visible");

  // Reload and verify BOTH Tab 1 (Moss + #cc8844) AND Tab 2 (round + terminal) AND Tab 4 (pearl + 61 + undo=off) persisted.
  await page.reload();
  await ready();
  await page.waitForSelector("body[data-variant=Moss]");
  assert.equal(await page.locator("body").evaluate((e) => e.style.getPropertyValue("--personal-cta").toLowerCase()), "#cc8844");
  assert.equal(await page.locator("body").getAttribute("data-user-heading"), "round");
  assert.equal(await page.locator("#showDesign").getAttribute("data-logo"), "terminal");
  await openStudio("sound");
  assert.equal(await page.inputValue("#effectBank"), "pearl");
  assert.equal(await page.inputValue("#effectLevel"), "61");
  assert.equal(await page.inputValue('[data-cue="undo"]'), "off");

  console.log(`✓ [${width}/${lang}] keep-open save, inline feedback, deep clone rollback (×/backdrop/Esc), reload persistence`);
  await page.close();
}

async function auditAllThemesContrast() {
  const page = await browser.newPage({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => errors.push(`[contrast] ${e.message}`));

  const themes: Array<{ label: string; url: string; mode?: "light" | "dark" }> = [
    { label: "standard-light", url: base + "/", mode: "light" },
    { label: "standard-dark", url: base + "/", mode: "dark" },
    ...surfaces.map((s) => ({ label: s.id, url: `${base}/?theme=${s.id}` })),
  ];

  for (const theme of themes) {
    await page.goto(theme.url);
    await page.waitForSelector("body[data-ready='1'] #card");
    if (theme.mode) {
      await page.evaluate((m) => {
        document.documentElement.dataset.mode = m;
      }, theme.mode);
    }
    await page.locator("#openSettings").click();
    await page.waitForSelector("#settingsSheet:visible");
    await page.locator('[data-studio="visual"]').click();
    await page.waitForSelector("#edit-visual:visible");
    await page.evaluate(() => Promise.all(
      document.getElementById("themeEditor")!.getAnimations({ subtree: true })
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ));

    const wBefore = await page.locator("#themeSave").evaluate((el) => ({
      layout: (el as HTMLElement).offsetWidth,
      rect: el.getBoundingClientRect().width,
    }));
    await page.locator("#themeSave").click();
    await page.waitForSelector('#themeStatus[data-state="saved"]:visible');
    await page.evaluate(() => Promise.all(
      document.getElementById("themeSave")!.getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ));

    const audit = await page.evaluate(() => {
      const parseRgba = (css: string): [number, number, number, number] => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "rgba(0,0,0,0)";
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };
      const composite = (fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number, number] => {
        const a = fg[3] + bg[3] * (1 - fg[3]);
        if (a <= 0) return [0, 0, 0, 0];
        return [
          (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
          (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
          (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
          a,
        ];
      };
      const luminance = ([r, g, b]: [number, number, number, number]) => {
        const lin = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
      };
      const ratio = (a: [number, number, number, number], b: [number, number, number, number]) => {
        const l1 = luminance(a);
        const l2 = luminance(b);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };

      const dlg = document.getElementById("themeEditor")!;
      const pill = dlg.querySelector<HTMLElement>(".te-status-pill")!;
      const icon = dlg.querySelector<HTMLElement>(".te-status-icon")!;
      const saveBtn = document.getElementById("themeSave")!;

      const rootBg = parseRgba(getComputedStyle(document.body).backgroundColor || "#ffffff");
      const baseOpaque: [number, number, number, number] = rootBg[3] > 0.5 ? [rootBg[0], rootBg[1], rootBg[2], 1] : [255, 255, 255, 1];
      const dlgBg = composite(parseRgba(getComputedStyle(dlg).backgroundColor), baseOpaque);
      const pillBg = composite(parseRgba(getComputedStyle(pill).backgroundColor), dlgBg);
      const pillFg = composite(parseRgba(getComputedStyle(pill).color), pillBg);
      const iconBg = composite(parseRgba(getComputedStyle(icon).backgroundColor), pillBg);
      const iconFg = composite(parseRgba(getComputedStyle(icon).color), iconBg);

      return {
        textContrast: Number(ratio(pillFg, pillBg).toFixed(2)),
        iconContrast: Number(ratio(iconFg, iconBg).toFixed(2)),
        overflowX: dlg.scrollWidth - dlg.clientWidth,
        saveLayoutWidth: saveBtn.offsetWidth,
        saveRectWidth: saveBtn.getBoundingClientRect().width,
      };
    });

    assert.ok(audit.textContrast >= 4.5, `[${theme.label}] pill text contrast ${audit.textContrast} < 4.5`);
    assert.ok(audit.iconContrast >= 3.0, `[${theme.label}] check icon contrast ${audit.iconContrast} < 3.0`);
    assert.equal(audit.overflowX, 0, `[${theme.label}] overflowX ${audit.overflowX} !== 0`);
    assert.equal(audit.saveLayoutWidth, wBefore.layout, `[${theme.label}] save offsetWidth jumped ${wBefore.layout} -> ${audit.saveLayoutWidth}`);
    assert.ok(Math.abs(audit.saveRectWidth - wBefore.rect) < 0.5, `[${theme.label}] save rect width jumped ${wBefore.rect} -> ${audit.saveRectWidth}`);
  }
  console.log(`✓ all ${themes.length} theme modes passed WCAG AA (>=4.5:1), 0px width jump, 0px overflow`);
  await page.close();
}

try {
  await runFlow(393, "ja-JP");
  await runFlow(1440, "en-US");
  await auditAllThemesContrast();
  assert.deepEqual(errors, []);
  assert.equal(app.sandboxLog.length, 0);
} finally {
  await browser.close();
  server.stop(true);
}
