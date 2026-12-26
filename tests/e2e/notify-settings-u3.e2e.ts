// #421 U3: Owner notification settings UI end-to-end test across all 16 themes at 390x844 @2x.
// Verifies:
//   U3-1  UI interaction (preview toggle, batch threshold + conditional wait row, agent mute chips)
//   U3-2  Persistence to disk (0600) and reload restoration
//   U3-3  JA & EN i18n copy (no internal key names or jargon exposed)
//   U3-4  Android APK WebView compatibility (no PushManager, SwipedeckAndroid bridge -> zero errors/overflow)
//   U3-5  All 16 themes: 0px horizontal overflow, >= 44x44px tap targets, transparent tap-highlight,
//         strict 0px square corners on `eight` & `terminal`, and WCAG AA contrast (>= 4.5:1 text, >= 3:1 UI)
//   U3-6  Captures 390x844 @2x screenshots for 5 key themes (default & active states) into .jade/u3-shots/

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { surfaces } from "../../src/client/surfaces";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const SHOTS_DIR = process.env.SWIPEDECK_SHOTS_DIR
  ? resolve(process.env.SWIPEDECK_SHOTS_DIR)
  : resolve(import.meta.dir, "../../.jade/u3-shots");
const SHOOT = process.env.SWIPEDECK_SHOTS !== "0";
if (SHOOT) mkdirSync(SHOTS_DIR, { recursive: true });

const tmp = mkdtempSync(join(tmpdir(), "sd-u3-notify-e2e-"));
const settingsPath = join(tmp, "notify-settings.json");

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 400,
  inboxToken: randomUUID(),
  inboxStorePath: null,
  historyStorePath: null,
  chatReadStatePath: null,
  lexiconPath: null,
  railPrefsPath: null,
  questionGatePath: null,
  questionGateEnabled: false,
  notifySettingsPath: settingsPath,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});

// Seed synthetic agents so the mute chip list renders realistic entries (no personal data)
for (const [agent, title] of [
  ["Forge", "CI ビルド方針の確認"],
  ["Atlas", "デザイン確認の選択肢"],
  ["Nova", "リリース日時の確認"],
] as const) {
  app.inbox!.create({
    agent,
    title,
    question: `${agent} からの確認`,
    options: [
      { label: "進める", effect: "そのまま進めます" },
      { label: "保留", effect: "あとで確認します" },
    ],
  });
}

const origin = server.url.origin;
const errors: string[] = [];
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });

const ALL_THEMES: Array<{ id: string; mode: string; tag: string }> = [
  { id: "standard", mode: "dark", tag: "standard-dark" },
  { id: "standard", mode: "light", tag: "standard-light" },
  ...surfaces.map((s) => ({ id: s.id, mode: "", tag: s.id })),
];
assert.equal(ALL_THEMES.length, 16, "must audit all 16 themes");

const SHOT_THEMES = new Set(["standard-dark", "standard-light", "terminal", "eight", "onair"]);

async function newPhoneContext(opts: { androidWebView?: boolean } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    locale: "ja-JP",
    reducedMotion: "reduce",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent: opts.androidWebView
      ? "Mozilla/5.0 (Linux; Android 15; A142; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36"
      : "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
  if (opts.androidWebView) {
    await ctx.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      delete w.PushManager;
      w.SwipedeckAndroid = {
        isVoiceAvailable: () => false,
        startVoice: () => {},
        stopVoice: () => {},
        setThemeMode: () => {},
        openSettings: () => {},
      };
    });
  }
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    errors.push("dialog: " + d.message());
    void d.dismiss();
  });
  return { ctx, page };
}

async function openSettingsAt(page: Page, theme: { id: string; mode: string }): Promise<void> {
  const q = theme.mode ? `?theme=${theme.id}&mode=${theme.mode}` : `?theme=${theme.id}`;
  await page.goto(origin + "/" + q, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").tap();
  await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
  await page.locator("#notifyPrefsPanel").waitFor({ state: "visible" });
}

async function frameNotifyPanel(page: Page, focusPanel = false): Promise<void> {
  await page.evaluate((centerPanel) => {
    const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    // The Android app has no switch row: frame its button instead.
    const row = document.getElementById("settingsNotify")!;
    const anchor = centerPanel ? document.getElementById("notifyPrefsPanel")! : row.hidden ? document.getElementById("notifyOpenApp")! : row;
    const top = anchor.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTop += top - (centerPanel ? 20 : 16);
  }, focusPanel);
  await page.waitForTimeout(120);
}

interface AuditResult {
  pageOverflowX: number;
  bodyOverflowX: number;
  panelSpillRight: number;
  smallTargets: Array<{ label: string; w: number; h: number }>;
  badTapHighlights: string[];
  nonZeroRadii: Array<{ sel: string; radius: string }>;
  badPillRadii: Array<{ sel: string; radius: string; minHalfH: number }>;
  segTextClipped: Array<{ sel: string; scrollW: number; clientW: number }>;
  lowTextContrasts: Array<{ text: string; ratio: number }>;
  lowUiContrasts: Array<{ sel: string; ratio: number }>;
  previewFocusClipped: string | null;
  segFocusClipped: string | null;
}

async function auditTheme(page: Page, isSquare: boolean): Promise<AuditResult> {
  // Trigger keyboard focus modality so #notifyPreviewToggle.focus() activates :focus-visible genuinely.
  await page.keyboard.press("Tab");
  return page.evaluate((square) => {
    type RGBA = [number, number, number, number];
    // Canvas-based color parser handles oklch(), color-mix(), lab(), rgb(), etc. accurately in Chromium!
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx2d = canvas.getContext("2d", { willReadFrequently: true })!;
    const parseColor = (css: string): RGBA => {
      if (!css || css === "transparent") return [0, 0, 0, 0];
      ctx2d.clearRect(0, 0, 1, 1);
      ctx2d.fillStyle = "rgba(0,0,0,0)";
      ctx2d.fillStyle = css;
      ctx2d.fillRect(0, 0, 1, 1);
      const d = ctx2d.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (fg: RGBA, bg: RGBA): RGBA => {
      const a = fg[3] + bg[3] * (1 - fg[3]);
      if (a <= 0) return [0, 0, 0, 0];
      return [
        (fg[0] * fg[3] + bg[0] * bg[3] * (1 - fg[3])) / a,
        (fg[1] * fg[3] + bg[1] * bg[3] * (1 - fg[3])) / a,
        (fg[2] * fg[3] + bg[2] * bg[3] * (1 - fg[3])) / a,
        a,
      ];
    };
    const lum = (c: RGBA): number => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
    };
    const contrast = (a: RGBA, b: RGBA): number => {
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const effectiveBg = (el: Element): RGBA => {
      const layers: RGBA[] = [];
      let cur: Element | null = el;
      while (cur) {
        const bg = parseColor(getComputedStyle(cur).backgroundColor);
        if (bg[3] > 0.001) layers.push(bg);
        cur = cur.parentElement;
      }
      let out: RGBA = [12, 12, 14, 1];
      for (let i = layers.length - 1; i >= 0; i--) out = over(layers[i]!, out);
      return out;
    };

    const panel = document.getElementById("notifyPrefsPanel")!;
    const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    const bodyRect = body.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();

    const interactive = [...panel.querySelectorAll<HTMLElement>("button")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.offsetParent !== null;
    });

    const smallTargets: Array<{ label: string; w: number; h: number }> = [];
    const badTapHighlights: string[] = [];
    for (const el of interactive) {
      const r = el.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) {
        smallTargets.push({ label: el.id || el.textContent?.trim() || el.className, w: Math.round(r.width), h: Math.round(r.height) });
      }
      const th = getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color");
      if (!/rgba\(0, 0, 0, 0\)|transparent/.test(th)) {
        badTapHighlights.push(`${el.id || el.className}: ${th}`);
      }
    }

    const nonZeroRadii: Array<{ sel: string; radius: string }> = [];
    const badPillRadii: Array<{ sel: string; radius: string; minHalfH: number }> = [];
    const segTextClipped: Array<{ sel: string; scrollW: number; clientW: number }> = [];
    if (square) {
      const checkEls = [
        panel,
        ...panel.querySelectorAll<HTMLElement>(".ns-list, .ns-preview-btn, .st-switch, .st-switch-knob, .ns-seg, .ns-seg-btn, .ns-chip, .ns-status"),
      ].filter((el) => el.offsetParent !== null || el === panel);
      for (const el of checkEls) {
        const rad = getComputedStyle(el).borderRadius;
        if (rad !== "0px") nonZeroRadii.push({ sel: el.id || el.className, radius: rad });
      }
    } else {
      const pillEls = [...panel.querySelectorAll<HTMLElement>(".ns-seg, .ns-seg-btn")].filter(
        (el) => el.offsetParent !== null && el.getBoundingClientRect().height > 0,
      );
      for (const el of pillEls) {
        const cs = getComputedStyle(el);
        const h = el.getBoundingClientRect().height;
        const minHalfH = Math.floor(h / 2);
        const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(
          (v) => parseFloat(v) || 0,
        );
        if (radii.some((r) => r < minHalfH)) {
          badPillRadii.push({ sel: el.id || el.textContent?.trim() || el.className, radius: cs.borderRadius, minHalfH });
        }
      }
    }
    for (const segBtn of panel.querySelectorAll<HTMLButtonElement>(".ns-seg-btn")) {
      if (segBtn.offsetParent === null) continue;
      if (segBtn.scrollWidth > segBtn.clientWidth + 1) {
        segTextClipped.push({ sel: segBtn.textContent?.trim() || segBtn.className, scrollW: segBtn.scrollWidth, clientW: segBtn.clientWidth });
      }
    }

    const lowTextContrasts: Array<{ text: string; ratio: number }> = [];
    const textEls = panel.querySelectorAll<HTMLElement>(".st-item-title, .ns-hint, .ns-sub-label, .ns-count, .ns-seg-btn, .ns-chip-label, .ns-empty");
    for (const el of textEls) {
      if (el.offsetParent === null) continue;
      const txt = el.textContent?.trim();
      if (!txt) continue;
      const cs = getComputedStyle(el);
      const bg = effectiveBg(el);
      const fg = over(parseColor(cs.color), bg);
      const ratio = contrast(fg, bg);
      if (ratio < 4.5) lowTextContrasts.push({ text: txt.slice(0, 24), ratio: Math.round(ratio * 100) / 100 });
    }

    const lowUiContrasts: Array<{ sel: string; ratio: number }> = [];
    const uiBorderEls = panel.querySelectorAll<HTMLElement>(".ns-seg, .ns-chip[aria-pressed='false']");
    for (const el of uiBorderEls) {
      if (el.offsetParent === null) continue;
      const parentBg = effectiveBg(el.parentElement!);
      const border = over(parseColor(getComputedStyle(el).borderTopColor), parentBg);
      const ratio = contrast(border, parentBg);
      if (ratio < 3.0) lowUiContrasts.push({ sel: el.id || el.className, ratio: Math.round(ratio * 100) / 100 });
    }
    for (const iconEl of panel.querySelectorAll<SVGElement>(".ns-chip-icon")) {
      const chip = iconEl.closest<HTMLElement>(".ns-chip");
      if (!chip || chip.offsetParent === null) continue;
      const bg = effectiveBg(chip);
      const fg = over(parseColor(getComputedStyle(iconEl).color), bg);
      const ratio = contrast(fg, bg);
      if (ratio < 4.5) lowUiContrasts.push({ sel: `chip-icon(${chip.dataset.muteAgent})`, ratio: Math.round(ratio * 100) / 100 });
    }

    // Visual P1-1: verify preview switch knob vs track (>= 3.0) and OFF track vs card well (>= 3.0)
    const previewBtn = panel.querySelector<HTMLButtonElement>("#notifyPreviewToggle");
    const swTrack = previewBtn?.querySelector<HTMLElement>(".st-switch");
    const swKnob = previewBtn?.querySelector<HTMLElement>(".st-switch-knob");
    if (previewBtn && swTrack && swKnob && swTrack.offsetParent !== null) {
      const wellBg = effectiveBg(previewBtn);
      const trackBg = over(parseColor(getComputedStyle(swTrack).backgroundColor), wellBg);
      const knobBg = over(parseColor(getComputedStyle(swKnob).backgroundColor), trackBg);
      const knobRatio = contrast(knobBg, trackBg);
      if (knobRatio < 3.0) {
        lowUiContrasts.push({ sel: "preview-switch-knob-vs-track", ratio: Math.round(knobRatio * 100) / 100 });
      }
      if (previewBtn.getAttribute("aria-checked") !== "true") {
        const isLight = document.documentElement.dataset.mode === "light";
        const trackRatio = contrast(trackBg, wellBg);
        if (isLight && trackRatio < 3.0) {
          lowUiContrasts.push({ sel: "preview-switch-track-vs-well", ratio: Math.round(trackRatio * 100) / 100 });
        }
      }
    }

    // Visual P2-1: verify .ns-status border contrast >= 3.0 against panel background
    const statusEl = panel.querySelector<HTMLElement>("#notifyPrefsStatus");
    if (statusEl) {
      const wasHidden = statusEl.hidden;
      if (wasHidden) statusEl.hidden = false;
      const statusBg = effectiveBg(statusEl.parentElement!);
      const statusBorder = over(parseColor(getComputedStyle(statusEl).borderTopColor), statusBg);
      const statusRatio = contrast(statusBorder, statusBg);
      if (wasHidden) statusEl.hidden = true;
      if (statusRatio < 3.0) {
        lowUiContrasts.push({ sel: "ns-status-border", ratio: Math.round(statusRatio * 100) / 100 });
      }
    }

    // Visual P1-2: verify #notifyPreviewToggle:focus-visible outline is inset (not clipped by .st-list overflow:hidden)
    let previewFocusClipped: string | null = null;
    if (previewBtn) {
      previewBtn.focus();
      const cs = getComputedStyle(previewBtn);
      const list = previewBtn.closest<HTMLElement>(".st-list");
      const outlineWidth = parseFloat(cs.outlineWidth) || 0;
      const outlineOffset = parseFloat(cs.outlineOffset) || 0;
      if (!previewBtn.matches(":focus-visible") || outlineWidth < 1.5 || cs.outlineStyle === "none") {
        previewFocusClipped = `no-focus-visible(match=${previewBtn.matches(":focus-visible")},w=${cs.outlineWidth},style=${cs.outlineStyle})`;
      } else if (list && getComputedStyle(list).overflow === "hidden") {
        const btnR = previewBtn.getBoundingClientRect();
        const listR = list.getBoundingClientRect();
        const outerExpand = outlineWidth + outlineOffset;
        if (
          btnR.top - outerExpand < listR.top - 0.5 ||
          btnR.left - outerExpand < listR.left - 0.5 ||
          btnR.right + outerExpand > listR.right + 0.5
        ) {
          previewFocusClipped = `clipped(w=${outlineWidth},off=${outlineOffset},btn=${Math.round(btnR.top)},${Math.round(btnR.left)},${Math.round(btnR.right)},list=${Math.round(listR.top)},${Math.round(listR.left)},${Math.round(listR.right)})`;
        }
      }
      if (square && cs.borderRadius !== "0px") {
        nonZeroRadii.push({ sel: "notifyPreviewToggle:focus", radius: cs.borderRadius });
      }
      previewBtn.blur();
    }

    // Verify active .ns-seg-btn:focus-visible stays unclipped inside .st-list and preserves 0px on square themes
    let segFocusClipped: string | null = null;
    const activeSegBtn = panel.querySelector<HTMLButtonElement>('#notifyBatchSeg .ns-seg-btn[aria-checked="true"]');
    if (activeSegBtn && activeSegBtn.offsetParent !== null) {
      activeSegBtn.focus();
      const cs = getComputedStyle(activeSegBtn);
      const list = activeSegBtn.closest<HTMLElement>(".st-list");
      const outlineWidth = parseFloat(cs.outlineWidth) || 0;
      const outlineOffset = parseFloat(cs.outlineOffset) || 0;
      if (!activeSegBtn.matches(":focus-visible") || outlineWidth < 1.5 || cs.outlineStyle === "none") {
        segFocusClipped = `no-focus-visible(match=${activeSegBtn.matches(":focus-visible")},w=${cs.outlineWidth},style=${cs.outlineStyle})`;
      } else if (list && getComputedStyle(list).overflow === "hidden") {
        const btnR = activeSegBtn.getBoundingClientRect();
        const listR = list.getBoundingClientRect();
        const outerExpand = outlineWidth + outlineOffset;
        if (
          btnR.top - outerExpand < listR.top - 0.5 ||
          btnR.bottom + outerExpand > listR.bottom + 0.5 ||
          btnR.left - outerExpand < listR.left - 0.5 ||
          btnR.right + outerExpand > listR.right + 0.5
        ) {
          segFocusClipped = `clipped(w=${outlineWidth},off=${outlineOffset})`;
        }
      }
      if (square && cs.borderRadius !== "0px") {
        nonZeroRadii.push({ sel: "ns-seg-btn:focus", radius: cs.borderRadius });
      }
      activeSegBtn.blur();
    }

    return {
      pageOverflowX: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      bodyOverflowX: Math.max(0, body.scrollWidth - body.clientWidth),
      panelSpillRight: Math.max(0, Math.round(panelRect.right - bodyRect.right)),
      smallTargets,
      badTapHighlights,
      nonZeroRadii,
      badPillRadii,
      segTextClipped,
      lowTextContrasts,
      lowUiContrasts,
      previewFocusClipped,
      segFocusClipped,
    };
  }, isSquare);
}

try {
  // U3-1 & U3-2: Interactive controls, disk 0600 persistence, reload restore, and EN i18n
  {
    const { ctx, page } = await newPhoneContext();
    await openSettingsAt(page, ALL_THEMES[0]!);

    // Defaults
    assert.equal(await page.locator("#notifyPreviewToggle").getAttribute("aria-checked"), "false");
    assert.equal(await page.locator('[data-batch-threshold="1"]').getAttribute("aria-checked"), "true");
    assert.equal(await page.locator("#notifyBatchWaitRow").isHidden(), true, "wait row hidden at default threshold=1");
    assert.equal(await page.locator("#notifyMuteCount").innerText(), "全員通知");
    assert.equal(await page.locator("#notifyMuteList .ns-chip").count(), 3);

    // No internal key names in visible panel text (JA)
    const jaText = await page.locator("#notifyPrefsPanel").innerText();
    assert.doesNotMatch(jaText, /showPreview|batchThreshold|batchMaxWaitMin|mutedAgents|oldestWaitingSec/);

    // Toggle preview ON, set batchThreshold=3 -> wait row appears, pick 15m, mute Atlas
    await page.locator("#notifyPreviewToggle").tap();
    await page.waitForSelector('#notifyPreviewToggle[aria-checked="true"]');

    await page.locator('[data-batch-threshold="3"]').tap();
    await page.waitForSelector('[data-batch-threshold="3"][aria-checked="true"]');
    await page.locator("#notifyBatchWaitRow").waitFor({ state: "visible" });

    await page.locator('[data-batch-wait="15"]').tap();
    await page.waitForSelector('[data-batch-wait="15"][aria-checked="true"]');

    const atlasChip = page.locator('#notifyMuteList .ns-chip[data-mute-agent="Atlas"]');
    await atlasChip.tap();
    await page.waitForSelector('#notifyMuteList .ns-chip[data-mute-agent="Atlas"][aria-pressed="true"]');
    assert.equal(await page.locator("#notifyMuteCount").innerText(), "1 件ミュート");

    // Verify file mode 0600 on disk
    assert.equal(existsSync(settingsPath), true, "notify-settings.json written");
    if (process.platform !== "win32") {
      assert.equal(statSync(settingsPath).mode & 0o777, 0o600, "notify-settings.json mode is 0600");
    }

    // Reload page -> settings restored from server
    await openSettingsAt(page, ALL_THEMES[0]!);
    await page.waitForSelector('#notifyPreviewToggle[aria-checked="true"]');
    assert.equal(await page.locator('[data-batch-threshold="3"]').getAttribute("aria-checked"), "true");
    assert.equal(await page.locator("#notifyBatchWaitRow").isVisible(), true);
    assert.equal(await page.locator('[data-batch-wait="15"]').getAttribute("aria-checked"), "true");
    assert.equal(await page.locator('#notifyMuteList .ns-chip[data-mute-agent="Atlas"]').getAttribute("aria-pressed"), "true");

    // Switch to English -> clean English copy, no internal keys
    await page.locator('[data-lang-opt="en"]').tap();
    await page.waitForFunction(() => document.getElementById("notifyMuteCount")?.textContent === "1 muted");
    const enText = await page.locator("#notifyPrefsPanel").innerText();
    assert.match(enText, /Show titles and excerpts/);
    assert.match(enText, /Batch pending cards/);
    assert.match(enText, /Muted agents/);
    assert.doesNotMatch(enText, /showPreview|batchThreshold|batchMaxWaitMin|mutedAgents/);

    await ctx.close();
    console.log("PASS U3-1..U3-3: UI interaction, 0600 persistence, reload restore, JA/EN i18n");
  }

  // U3-3b: Non-preset API values keep first radio focusable (P2-4) + hidden-tab ask_renotify SSE delivery (P1-4)
  {
    app.notifySettings.update({ showPreview: false, batchThreshold: 4, batchMaxWaitMin: 20, mutedAgents: [] });
    const { ctx, page } = await newPhoneContext();
    await openSettingsAt(page, ALL_THEMES[0]!);
    const tabIndexes = await page.evaluate(() => ({
      batchFirst: document.querySelector<HTMLButtonElement>('#notifyBatchSeg [data-batch-threshold="1"]')?.tabIndex,
      waitFirst: document.querySelector<HTMLButtonElement>('#notifyWaitSeg [data-batch-wait="10"]')?.tabIndex,
    }));
    assert.equal(tabIndexes.batchFirst, 0, "non-preset batchThreshold keeps first radio tabIndex=0");
    assert.equal(tabIndexes.waitFirst, 0, "non-preset batchMaxWaitMin keeps first radio tabIndex=0");
    await ctx.close();

    // Hidden-tab SSE ask_renotify fires reminder notification with renotify:true even without Web Push
    const ctxRem = await browser.newContext({
      locale: "ja-JP",
      reducedMotion: "reduce",
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    await ctxRem.addInitScript(() => {
      localStorage.setItem("swipedeck.notify", "1");
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      const shown: Array<{ title: string; options: unknown }> = [];
      (window as unknown as { __shownNotifs: typeof shown }).__shownNotifs = shown;
      Object.defineProperty(window, "Notification", {
        configurable: true,
        value: { permission: "granted", requestPermission: async () => "granted" },
      });
      const fakeReg = {
        active: {},
        pushManager: { getSubscription: async () => null },
        getNotifications: async () => [],
        showNotification: async (title: string, options: unknown) => {
          shown.push({ title, options });
        },
      };
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: {
          ready: Promise.resolve(fakeReg),
          register: async () => fakeReg,
          getRegistration: async () => fakeReg,
          addEventListener: () => {},
        },
      });
    });
    const pageRem = await ctxRem.newPage();
    pageRem.on("pageerror", (e) => errors.push(e.message));
    await pageRem.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await pageRem.waitForSelector("body[data-ready]");
    await pageRem.waitForTimeout(300);

    app.notifySettings.update({ showPreview: false, batchThreshold: 1, batchMaxWaitMin: 30, mutedAgents: [] });
    const created = app.inbox!.create({
      agent: "Forge",
      title: "SECRET_REMINDER_TITLE",
      question: "期限再通知の確認",
      options: [{ label: "承認", reversible: true }],
      timeoutSeconds: 5,
      onTimeout: "renotify",
    });
    app.inbox!.sweepExpired(Date.now() + 10_000);
    await pageRem.waitForFunction(
      () =>
        ((window as unknown as { __shownNotifs?: Array<{ title: string; options?: { renotify?: boolean } }> }).__shownNotifs ?? []).some(
          (n) => n.options?.renotify === true,
        ),
      undefined,
      { timeout: 6_000 },
    );
    const remShown = await pageRem.evaluate(
      () => (window as unknown as { __shownNotifs: Array<{ title: string; options: { body?: string; renotify?: boolean; requireInteraction?: boolean } }> }).__shownNotifs,
    );
    const rem = remShown.find((n) => n.options?.renotify === true)!;
    assert.ok(rem, "hidden tab received ask_renotify reminder notification");
    assert.match(rem.title, /Forge.*期限/);
    assert.equal(rem.options.requireInteraction, true);
    assert.doesNotMatch(rem.options.body ?? "", /SECRET_REMINDER_TITLE/);
    app.inbox!.cancel(created.ask.id);
    await ctxRem.close();
    console.log("PASS U3-3b: non-preset radio tabIndex=0 and hidden-tab ask_renotify SSE delivery");
  }

  // U3-4: Android APK WebView (no PushManager, bridge present)
  {
    const { ctx, page } = await newPhoneContext({ androidWebView: true });
    await openSettingsAt(page, ALL_THEMES[0]!);
    const audit = await auditTheme(page, false);
    assert.equal(audit.pageOverflowX, 0, "WebView overflow");
    assert.equal(audit.bodyOverflowX, 0, "WebView body overflow");
    assert.deepEqual(audit.smallTargets, [], "WebView 44px targets");
    await ctx.close();
    console.log("PASS U3-4: Android APK WebView renders cleanly with zero errors/overflow");
  }

  // U3-5 & U3-6: Audit ALL 16 themes (both default & active states) + capture 5 key themes
  // First reset server settings to defaults for default-state screenshots/audit
  app.notifySettings.update({ showPreview: false, batchThreshold: 1, batchMaxWaitMin: 30, mutedAgents: [] });
  for (const theme of ALL_THEMES) {
    const isSquare = theme.id === "eight" || theme.id === "terminal";
    const { ctx, page } = await newPhoneContext();
    await openSettingsAt(page, theme);
    await frameNotifyPanel(page);
    const defAudit = await auditTheme(page, isSquare);
    assert.equal(defAudit.pageOverflowX, 0, `${theme.tag} default pageOverflowX=${defAudit.pageOverflowX}`);
    assert.equal(defAudit.bodyOverflowX, 0, `${theme.tag} default bodyOverflowX=${defAudit.bodyOverflowX}`);
    assert.equal(defAudit.panelSpillRight, 0, `${theme.tag} default panelSpillRight=${defAudit.panelSpillRight}`);
    assert.deepEqual(defAudit.smallTargets, [], `${theme.tag} default smallTargets=${JSON.stringify(defAudit.smallTargets)}`);
    assert.deepEqual(defAudit.badTapHighlights, [], `${theme.tag} default badTapHighlights=${JSON.stringify(defAudit.badTapHighlights)}`);
    assert.deepEqual(defAudit.nonZeroRadii, [], `${theme.tag} default nonZeroRadii=${JSON.stringify(defAudit.nonZeroRadii)}`);
    assert.deepEqual(defAudit.badPillRadii, [], `${theme.tag} default badPillRadii=${JSON.stringify(defAudit.badPillRadii)}`);
    assert.deepEqual(defAudit.segTextClipped, [], `${theme.tag} default segTextClipped=${JSON.stringify(defAudit.segTextClipped)}`);
    assert.deepEqual(defAudit.lowTextContrasts, [], `${theme.tag} default lowTextContrasts=${JSON.stringify(defAudit.lowTextContrasts)}`);
    assert.deepEqual(defAudit.lowUiContrasts, [], `${theme.tag} default lowUiContrasts=${JSON.stringify(defAudit.lowUiContrasts)}`);
    assert.equal(defAudit.previewFocusClipped, null, `${theme.tag} default previewFocusClipped=${defAudit.previewFocusClipped}`);
    assert.equal(defAudit.segFocusClipped, null, `${theme.tag} default segFocusClipped=${defAudit.segFocusClipped}`);

    if (SHOOT && SHOT_THEMES.has(theme.tag)) {
      await page.screenshot({ path: join(SHOTS_DIR, `${theme.tag}-1-default.png`), animations: "disabled" });
    }
    if (SHOOT && (theme.tag === "standard-light" || theme.tag === "standard-dark" || theme.tag === "eight" || theme.tag === "terminal")) {
      await page.keyboard.press("Tab");
      await page.locator("#notifyPreviewToggle").focus();
      await page.waitForTimeout(80);
      await page.screenshot({ path: join(SHOTS_DIR, `${theme.tag}-3-preview-focus.png`), animations: "disabled" });
    }
    if (SHOOT && (theme.tag === "standard-dark" || theme.tag === "terminal")) {
      await page.keyboard.press("Tab");
      await page.locator('#notifyBatchSeg .ns-seg-btn[aria-checked="true"]').focus();
      await page.waitForTimeout(80);
      await page.screenshot({ path: join(SHOTS_DIR, `${theme.tag}-4-seg-focus.png`), animations: "disabled" });
    }
    await ctx.close();
  }

  // Now set active state (showPreview=true, batchThreshold=3, batchMaxWaitMin=15, mutedAgents=["Atlas"]) and audit all 16 themes
  app.notifySettings.update({ showPreview: true, batchThreshold: 3, batchMaxWaitMin: 15, mutedAgents: ["Atlas"] });
  for (const theme of ALL_THEMES) {
    const isSquare = theme.id === "eight" || theme.id === "terminal";
    const { ctx, page } = await newPhoneContext();
    await openSettingsAt(page, theme);
    await page.locator("#notifyBatchWaitRow").waitFor({ state: "visible" });
    await frameNotifyPanel(page, true);
    const actAudit = await auditTheme(page, isSquare);
    assert.equal(actAudit.pageOverflowX, 0, `${theme.tag} active pageOverflowX=${actAudit.pageOverflowX}`);
    assert.equal(actAudit.bodyOverflowX, 0, `${theme.tag} active bodyOverflowX=${actAudit.bodyOverflowX}`);
    assert.equal(actAudit.panelSpillRight, 0, `${theme.tag} active panelSpillRight=${actAudit.panelSpillRight}`);
    assert.deepEqual(actAudit.smallTargets, [], `${theme.tag} active smallTargets=${JSON.stringify(actAudit.smallTargets)}`);
    assert.deepEqual(actAudit.badTapHighlights, [], `${theme.tag} active badTapHighlights=${JSON.stringify(actAudit.badTapHighlights)}`);
    assert.deepEqual(actAudit.nonZeroRadii, [], `${theme.tag} active nonZeroRadii=${JSON.stringify(actAudit.nonZeroRadii)}`);
    assert.deepEqual(actAudit.badPillRadii, [], `${theme.tag} active badPillRadii=${JSON.stringify(actAudit.badPillRadii)}`);
    assert.deepEqual(actAudit.segTextClipped, [], `${theme.tag} active segTextClipped=${JSON.stringify(actAudit.segTextClipped)}`);
    assert.deepEqual(actAudit.lowTextContrasts, [], `${theme.tag} active lowTextContrasts=${JSON.stringify(actAudit.lowTextContrasts)}`);
    assert.deepEqual(actAudit.lowUiContrasts, [], `${theme.tag} active lowUiContrasts=${JSON.stringify(actAudit.lowUiContrasts)}`);
    assert.equal(actAudit.previewFocusClipped, null, `${theme.tag} active previewFocusClipped=${actAudit.previewFocusClipped}`);
    assert.equal(actAudit.segFocusClipped, null, `${theme.tag} active segFocusClipped=${actAudit.segFocusClipped}`);

    if (SHOOT && SHOT_THEMES.has(theme.tag)) {
      await page.screenshot({ path: join(SHOTS_DIR, `${theme.tag}-2-active.png`), animations: "disabled" });
    }
    await ctx.close();
  }

  // U3-7: Narrow 360x640 + Android APK WebView verification & optional screenshots
  if (SHOOT) {
    app.notifySettings.update({ showPreview: false, batchThreshold: 1, batchMaxWaitMin: 30, mutedAgents: [] });
    const ctxNarrowLight = await browser.newContext({
      locale: "ja-JP",
      reducedMotion: "reduce",
      viewport: { width: 360, height: 640 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const pageNL = await ctxNarrowLight.newPage();
    pageNL.on("pageerror", (e) => errors.push(e.message));
    await openSettingsAt(pageNL, { id: "standard", mode: "light" });
    await frameNotifyPanel(pageNL);
    const nlAudit = await auditTheme(pageNL, false);
    assert.equal(nlAudit.pageOverflowX, 0, "360 light overflow");
    assert.deepEqual(nlAudit.badPillRadii, [], `360 light badPillRadii=${JSON.stringify(nlAudit.badPillRadii)}`);
    assert.deepEqual(nlAudit.segTextClipped, [], `360 light segTextClipped=${JSON.stringify(nlAudit.segTextClipped)}`);
    assert.deepEqual(nlAudit.lowUiContrasts, [], `360 light lowUiContrasts=${JSON.stringify(nlAudit.lowUiContrasts)}`);
    await pageNL.screenshot({ path: join(SHOTS_DIR, "narrow-360-standard-light-default.png"), animations: "disabled" });
    await ctxNarrowLight.close();

    app.notifySettings.update({ showPreview: true, batchThreshold: 3, batchMaxWaitMin: 15, mutedAgents: ["Atlas"] });
    const ctxNarrowDark = await browser.newContext({
      locale: "ja-JP",
      reducedMotion: "reduce",
      viewport: { width: 360, height: 640 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const pageND = await ctxNarrowDark.newPage();
    pageND.on("pageerror", (e) => errors.push(e.message));
    await openSettingsAt(pageND, { id: "standard", mode: "dark" });
    await pageND.locator("#notifyBatchWaitRow").waitFor({ state: "visible" });
    await frameNotifyPanel(pageND, true);
    const ndAudit = await auditTheme(pageND, false);
    assert.equal(ndAudit.pageOverflowX, 0, "360 dark overflow");
    assert.deepEqual(ndAudit.badPillRadii, [], `360 dark badPillRadii=${JSON.stringify(ndAudit.badPillRadii)}`);
    assert.deepEqual(ndAudit.segTextClipped, [], `360 dark segTextClipped=${JSON.stringify(ndAudit.segTextClipped)}`);
    await pageND.screenshot({ path: join(SHOTS_DIR, "narrow-360-standard-dark-active.png"), animations: "disabled" });
    await ctxNarrowDark.close();

    app.notifySettings.update({ showPreview: false, batchThreshold: 1, batchMaxWaitMin: 30, mutedAgents: [] });
    const { ctx: ctxWvLight, page: pageWvLight } = await newPhoneContext({ androidWebView: true });
    await pageWvLight.setViewportSize({ width: 360, height: 640 });
    await openSettingsAt(pageWvLight, { id: "standard", mode: "light" });
    await frameNotifyPanel(pageWvLight);
    const wvAudit = await auditTheme(pageWvLight, false);
    assert.equal(wvAudit.pageOverflowX, 0, "Android WebView 360 light overflow");
    assert.deepEqual(wvAudit.lowUiContrasts, [], `Android WebView 360 light lowUiContrasts=${JSON.stringify(wvAudit.lowUiContrasts)}`);
    await pageWvLight.screenshot({ path: join(SHOTS_DIR, "android-webview-360-light-default.png"), animations: "disabled" });
    await ctxWvLight.close();

    const { ctx: ctxWvDark, page: pageWvDark } = await newPhoneContext({ androidWebView: true });
    await openSettingsAt(pageWvDark, { id: "standard", mode: "dark" });
    await frameNotifyPanel(pageWvDark);
    await pageWvDark.screenshot({ path: join(SHOTS_DIR, "android-webview-390-dark-default.png"), animations: "disabled" });
    await ctxWvDark.close();
  }

  assert.deepEqual(errors, [], "page errors: " + errors.join("\n"));
  console.log("PASS U3-5..U3-6: all 16 themes passed geometry, square-corner, tap-highlight, 44px, and AA contrast checks");
  if (SHOOT) console.log("PASS screenshots ->", SHOTS_DIR);
} finally {
  await browser.close();
  await server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
