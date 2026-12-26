// #421 U7: Per-agent access tokens UI end-to-end test across all 16 themes at 390x844 @2x and 360x640.
// Verifies:
//   U7-1  Create token -> one-time reveal & copy -> sheet close wipes plaintext -> masked prefix only
//   U7-2  Zero-downtime rotation (24h grace) -> both old (with X-SwipeDeck-Token-Deprecated: grace) and new work
//   U7-3  Inline 2-step confirmation revoke (no window.confirm) -> immediate 401 for old & new -> delete
//   U7-4  Legacy shared token switch (inline 2-step confirm when 0 active keys) + disk 0600 + reload + EN locale
//   U7-5  All 16 themes at 390x844 and 360x640: 0px horizontal overflow, >= 44x44px tap targets,
//         transparent tap-highlight, pill geometry, strict 0px square corners on `eight` & `terminal`
//         (including :focus-visible), and WCAG AA contrast (>= 4.5:1 text, >= 3.0:1 UI)
//   U7-7  Visual audit R1: long agent names stay inside their chip, focus rings reach 3.0:1 on filled
//         controls and are not clipped, JA copy breaks between phrases, "grace" differs from "active"
//   U7-8  A token's life on a real server: an expired token gets a new expiry, rotating during a grace
//         period stops the older token, an answer that got lost, and a broken store opened again with the
//         very command the panel shows
//   U7-6  Captures 390x844 @2x screenshots for 5 key themes into .jade/u7-shots/

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { surfaces } from "../../src/client/surfaces";
import { AgentTokenStore } from "../../src/server/agent-tokens";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, TOKEN_DEPRECATED_HEADER } from "../../src/server/security";
import { AGENT_TOKEN_PREFIX } from "../../src/shared/agent-tokens";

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
  : resolve(import.meta.dir, "../../.jade/u7-shots");
const SHOOT = process.env.SWIPEDECK_SHOTS !== "0";
if (SHOOT) mkdirSync(SHOTS_DIR, { recursive: true });

const tmp = mkdtempSync(join(tmpdir(), "sd-u7-tokens-e2e-"));
const tokensPath = join(tmp, "agent-tokens.json");
const legacyToken = randomUUID() + "-legacy";

const startWith = (agentTokensPath: string) => startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 400,
  inboxToken: legacyToken,
  inboxStorePath: null,
  historyStorePath: null,
  chatReadStatePath: null,
  lexiconPath: null,
  railPrefsPath: null,
  questionGatePath: null,
  questionGateEnabled: false,
  notifySettingsPath: null,
  agentActivityPath: null,
  agentTokensPath,
  agentTokensEnv: {},
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});
const { app, server } = startWith(tokensPath);

// Longest name BOT_NAME_RE accepts: must be ellipsized inside its suggestion chip, never spill out.
const LONG_AGENT = "LongAgentNameAlphaBetaGammaDeltaEpsilonZetaEtaThetaIotaKappa1234";
assert.equal(LONG_AGENT.length, 64);

// Seed synthetic agents (zero personal info, zero real bot names)
for (const [agent, title] of [
  ["Forge", "ビルド方針の確認"],
  ["Atlas", "画面構成の選択"],
  ["Nova", "公開手順の確認"],
  [LONG_AGENT, "長い名前の確認"],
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

async function newPhoneContext(viewport = { width: 390, height: 844 }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    locale: "ja-JP",
    reducedMotion: "reduce",
    viewport,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    permissions: ["clipboard-read", "clipboard-write"],
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    errors.push("dialog: " + d.message());
    void d.dismiss();
  });
  return { ctx, page };
}

async function openAgentTokensPanel(page: Page, theme: { id: string; mode: string }, at = origin): Promise<void> {
  const q = theme.mode ? `?theme=${theme.id}&mode=${theme.mode}` : `?theme=${theme.id}`;
  await page.goto(at + "/" + q, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").tap();
  await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
  const details = page.locator("#settingsAgentTokens");
  await details.scrollIntoViewIfNeeded();
  const isOpen = await details.evaluate((el) => (el as HTMLDetailsElement).open);
  if (!isOpen) {
    await details.locator("summary").tap();
    await page.waitForFunction(() => (document.getElementById("settingsAgentTokens") as HTMLDetailsElement)?.open === true);
  }
  await page.locator("#agentTokensCreateCard").waitFor({ state: "visible" });
}

async function scrollSettingsTo(page: Page, id: string): Promise<void> {
  await page.evaluate((targetId) => {
    const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    const el = document.getElementById(targetId)!;
    const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTop += top - 16;
  }, id);
  await page.waitForTimeout(100);
}

/** The one-time token must be on screen and hold the focus the moment it exists (#421 U7 visual audit R2). */
async function assertSecretPresented(page: Page, label: string): Promise<void> {
  const seen = await page.evaluate(() => {
    const view = document.querySelector("#settingsSheet .st-body")!.getBoundingClientRect();
    const inside = (id: string) => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      return r.height > 0 && r.top >= view.top - 1 && r.bottom <= Math.min(view.bottom, window.innerHeight) + 1;
    };
    return { focus: document.activeElement?.id, code: inside("agentTokensRevealCode"), copy: inside("agentTokensRevealCopy") };
  });
  assert.deepEqual(seen, { focus: "agentTokensReveal", code: true, copy: true }, `${label}: one-time token on screen and focused`);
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
  focusIssues: string[];
}

async function auditTheme(page: Page, isSquare: boolean): Promise<AuditResult> {
  await page.keyboard.press("Tab");
  return page.evaluate((square) => {
    type RGBA = [number, number, number, number];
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
      return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.7152 * 0 + 0.0722 * ch(c[2]);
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

    const panel = document.getElementById("settingsAgentTokens")!;
    const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    const bodyRect = body.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();

    const interactive = [...panel.querySelectorAll<HTMLElement>("summary, button, input")].filter((el) => {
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
        ...panel.querySelectorAll<HTMLElement>(
          ".mcp-guide-summary, .mcp-guide-badge, .at-reveal-box, .at-secret-code, .at-cmd, .at-alert, .at-create-card, .at-input, .at-chip, .at-seg, .at-seg-btn, .at-btn, .at-item, .at-status-pill, .at-prefix, .at-inline-drawer, .at-confirm-box, .at-legacy-btn, .st-switch, .st-switch-knob",
        ),
      ].filter((el) => el.offsetParent !== null || el === panel);
      for (const el of checkEls) {
        const rad = getComputedStyle(el).borderRadius;
        if (rad !== "0px") nonZeroRadii.push({ sel: el.id || el.className, radius: rad });
      }
    } else {
      const pillEls = [...panel.querySelectorAll<HTMLElement>(".at-seg, .at-seg-btn, .at-chip, .at-btn")].filter(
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

    for (const segBtn of panel.querySelectorAll<HTMLButtonElement>(".at-seg-btn")) {
      if (segBtn.offsetParent === null) continue;
      if (segBtn.scrollWidth > segBtn.clientWidth + 1) {
        segTextClipped.push({ sel: segBtn.textContent?.trim() || segBtn.className, scrollW: segBtn.scrollWidth, clientW: segBtn.clientWidth });
      }
    }

    const lowTextContrasts: Array<{ text: string; ratio: number }> = [];
    const textEls = panel.querySelectorAll<HTMLElement>(
      ".mcp-guide-title, .at-intro, .at-reveal-title, .at-reveal-note, .at-secret-code, .at-sec-title, .at-field-label, .at-chip, .at-seg-btn, .at-btn, .at-item-agent, .at-item-memo, .at-status-pill, .at-prefix, .at-scopes-summary, .at-item-meta, .at-legacy-btn .st-item-title, .at-hint, .at-confirm-text, .at-alert-text, .at-cmd, .at-policy-note, .at-empty",
    );
    for (const el of textEls) {
      if (el.offsetParent === null) continue;
      const txt = el.textContent?.trim();
      if (!txt) continue;
      const cs = getComputedStyle(el);
      const bg = effectiveBg(el);
      const fg = over(parseColor(cs.color), bg);
      const ratio = contrast(fg, bg);
      if (ratio < 4.5) lowTextContrasts.push({ text: txt.slice(0, 28), ratio: Math.round(ratio * 100) / 100 });
    }
    for (const el of panel.querySelectorAll<HTMLInputElement>("input[placeholder]")) {
      if (el.offsetParent === null) continue;
      const cs = getComputedStyle(el, "::placeholder");
      const bg = effectiveBg(el);
      const color = parseColor(cs.color);
      const ratio = contrast(over([color[0], color[1], color[2], color[3] * Number(cs.opacity)], bg), bg);
      if (ratio < 4.5) lowTextContrasts.push({ text: `placeholder ${el.placeholder}`, ratio: Math.round(ratio * 100) / 100 });
    }

    const lowUiContrasts: Array<{ sel: string; ratio: number }> = [];
    const borderEls = panel.querySelectorAll<HTMLElement>(
      ".at-seg, .at-chip[aria-pressed='false'], .at-input, .at-item, .at-legacy-btn, .at-btn-ghost",
    );
    for (const el of borderEls) {
      if (el.offsetParent === null) continue;
      const parentBg = effectiveBg(el.parentElement!);
      const border = over(parseColor(getComputedStyle(el).borderTopColor), parentBg);
      const ratio = contrast(border, parentBg);
      if (ratio < 3.0) lowUiContrasts.push({ sel: el.id || el.className, ratio: Math.round(ratio * 100) / 100 });
    }

    const legacyBtn = panel.querySelector<HTMLButtonElement>("#agentTokensLegacyToggle");
    const swTrack = legacyBtn?.querySelector<HTMLElement>(".st-switch");
    const swKnob = legacyBtn?.querySelector<HTMLElement>(".st-switch-knob");
    if (legacyBtn && swTrack && swKnob && swTrack.offsetParent !== null) {
      const wellBg = effectiveBg(legacyBtn);
      const trackBg = over(parseColor(getComputedStyle(swTrack).backgroundColor), wellBg);
      const knobBg = over(parseColor(getComputedStyle(swKnob).backgroundColor), trackBg);
      const knobRatio = contrast(knobBg, trackBg);
      if (knobRatio < 3.0) {
        lowUiContrasts.push({ sel: "legacy-switch-knob-vs-track", ratio: Math.round(knobRatio * 100) / 100 });
      }
    }

    const focusIssues: string[] = [];
    const focusTargets = [
      panel.querySelector<HTMLElement>("#agentTokensCreateBtn"),
      panel.querySelector<HTMLElement>("#agentTokensLegacyToggle"),
      panel.querySelector<HTMLElement>('#agentTokensExpirySeg .at-seg-btn[aria-checked="true"]'),
    ];
    for (const ft of focusTargets) {
      if (!ft || ft.offsetParent === null) continue;
      ft.focus();
      const cs = getComputedStyle(ft);
      const ow = parseFloat(cs.outlineWidth) || 0;
      if (!ft.matches(":focus-visible") || ow < 1.5 || cs.outlineStyle === "none") {
        focusIssues.push(`missing-focus(${ft.id || ft.className})`);
      }
      if (square && cs.borderRadius !== "0px") {
        nonZeroRadii.push({ sel: `${ft.id || ft.className}:focus-visible`, radius: cs.borderRadius });
      }
      ft.blur();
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
      focusIssues,
    };
  }, isSquare);
}

interface VisualR1Result {
  chipSpills: string[];
  longChip: { ellipsized: boolean; title: string } | null;
  rings: Array<{ sel: string; ratio: number }>;
  lowRings: Array<{ sel: string; ratio: number }>;
  clippedRings: string[];
  midWordBreak: string[];
  pillLooks: Record<string, string>;
}

/** Visual audit R1 regressions. Focuses every visible control, so call it in each panel state worth checking. */
async function auditVisualR1(page: Page): Promise<VisualR1Result> {
  await page.keyboard.press("Tab"); // keyboard modality, so programmatic focus matches :focus-visible
  return page.evaluate((longName) => {
    type RGBA = [number, number, number, number];
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx2d = canvas.getContext("2d", { willReadFrequently: true })!;
    const parse = (css: string): RGBA => {
      ctx2d.clearRect(0, 0, 1, 1);
      ctx2d.fillStyle = "rgba(0,0,0,0)";
      ctx2d.fillStyle = css;
      ctx2d.fillRect(0, 0, 1, 1);
      const d = ctx2d.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (fg: RGBA, bg: RGBA): RGBA => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3]),
      1,
    ];
    const lum = (c: RGBA): number => {
      const ch = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4));
      return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
    };
    const contrast = (a: RGBA, b: RGBA): number =>
      (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const surface = (el: Element | null): RGBA => {
      const layers: RGBA[] = [];
      for (let cur = el; cur; cur = cur.parentElement) layers.push(parse(getComputedStyle(cur).backgroundColor));
      return layers.reverse().reduce((out, layer) => over(layer, out), [12, 12, 14, 1] as RGBA);
    };
    const visible = (el: HTMLElement) => el.offsetParent !== null && el.getBoundingClientRect().height > 0;

    const panel = document.getElementById("settingsAgentTokens")!;

    const chipSpills: string[] = [];
    for (const chip of [...panel.querySelectorAll<HTMLElement>(".at-chip")].filter(visible)) {
      const range = document.createRange();
      range.selectNodeContents(chip);
      const label = chip.querySelector<HTMLElement>("[data-user-text]");
      const text = (label ?? range).getBoundingClientRect();
      const box = chip.getBoundingClientRect();
      if (text.left < box.left || text.right > box.right || chip.scrollWidth > chip.clientWidth + 1) {
        chipSpills.push(chip.textContent ?? "");
      }
    }
    const longEl = panel.querySelector<HTMLElement>(`[data-agent-suggestion="${longName}"]`);
    const longLabel = longEl?.querySelector<HTMLElement>("[data-user-text]");
    const longChip =
      longEl && longLabel
        ? {
            ellipsized: longLabel.scrollWidth > longLabel.clientWidth && getComputedStyle(longLabel).textOverflow === "ellipsis",
            title: longLabel.title,
          }
        : null;

    const rings: Array<{ sel: string; ratio: number }> = [];
    const clippedRings: string[] = [];
    const controls = [...panel.querySelectorAll<HTMLElement>("summary, button, input")].filter(
      (el) => visible(el) && !(el as HTMLButtonElement).disabled,
    );
    for (const el of controls) {
      el.focus();
      const cs = getComputedStyle(el);
      const sel = el.id || el.dataset.testid || el.textContent?.trim().slice(0, 24) || el.className;
      const width = parseFloat(cs.outlineWidth) || 0;
      const offset = parseFloat(cs.outlineOffset) || 0;
      if (!el.matches(":focus-visible") || cs.outlineStyle === "none" || width < 1.5) {
        rings.push({ sel: `${sel} (no ring)`, ratio: 0 });
        continue;
      }
      // An outset ring is seen against what surrounds the control, an inset one against its own fill.
      const behind = surface(offset >= 0 ? el.parentElement : el);
      const ratio = contrast(over(parse(cs.outlineColor), behind), behind);
      rings.push({ sel, ratio: Math.round(ratio * 100) / 100 });
      const reach = offset + width;
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p && p.id !== "settingsSheet"; p = p.parentElement) {
        if (getComputedStyle(p).overflowX === "visible") continue;
        const pr = p.getBoundingClientRect();
        if (r.left - reach < pr.left - 0.5 || r.right + reach > pr.right + 0.5) clippedRings.push(`${sel} by ${p.className || p.id}`);
      }
      el.blur();
    }

    const midWordBreak = [
      ...panel.querySelectorAll<HTMLElement>(".at-intro, .at-reveal-note, .at-hint, .at-confirm-text, .at-scopes-summary, .at-alert-text"),
    ]
      .filter((el) => getComputedStyle(el).getPropertyValue("word-break") !== "auto-phrase")
      .map((el) => el.className);

    const pillLooks: Record<string, string> = {};
    for (const pill of panel.querySelectorAll<HTMLElement>(".at-status-pill")) {
      const cs = getComputedStyle(pill);
      pillLooks[pill.dataset.status!] = `${cs.borderTopStyle}|${surface(pill).map(Math.round).join(",")}`;
    }
    return { chipSpills, longChip, rings, lowRings: rings.filter((r) => r.ratio < 3), clippedRings, midWordBreak, pillLooks };
  }, LONG_AGENT);
}

const DAY = 86_400_000;
const item = (id: string, part = "item") => `[data-testid="agent-token-${part}-${id}"]`;
/** What `token` gets from the server: the status, and whether it is told that it is being replaced. */
async function answerTo(at: string, token: string): Promise<string> {
  const res = await fetch(`${at}/api/inbox/health`, { headers: { authorization: `Bearer ${token}` } });
  await res.body?.cancel();
  return `${res.status}${res.headers.get(TOKEN_DEPRECATED_HEADER) ? " grace" : ""}`;
}
/** Presses "rotate", reads the drawer, confirms, and returns the token shown. */
async function rotateInPanel(page: Page, id: string): Promise<{ drawer: string; token: string }> {
  await page.locator(item(id, "rotate")).tap();
  const drawer = await page.locator(item(id, "rotate-panel")).innerText();
  await page.locator(item(id, "rotate-confirm")).tap();
  await page.locator("#agentTokensReveal").waitFor({ state: "visible" });
  const token = (await page.locator("#agentTokensRevealCode").innerText()).trim();
  await page.locator("#agentTokensRevealDismiss").tap();
  return { drawer, token };
}

/** U7-8, first half: expired, rotated twice, answer lost. */
async function tokenLife(): Promise<void> {
  const path = join(tmp, "life", "agent-tokens.json");
  const past = new AgentTokenStore({ path, env: {}, now: () => Date.now() - 40 * DAY });
  const expired = past.create({ agent: "Atlas", expiresInDays: 30 });
  past.dispose();
  const { app: lifeApp, server: life } = startWith(path);
  const at = life.url.origin;
  const { ctx, page } = await newPhoneContext();
  try {
    await openAgentTokensPanel(page, ALL_THEMES[0]!, at);
    const id = expired.record.id;
    const record = () => lifeApp.agentTokens.list().find((r) => r.id === id)!;
    await page.locator(`${item(id)}[data-status="expired"]`).waitFor();
    assert.equal(await answerTo(at, expired.token), "401");

    // Expired: the new token gets a new expiry of the same length, and the old one stays refused.
    const second = await rotateInPanel(page, id);
    assert.match(second.drawer, /期限切れで使えないまま/);
    assert.equal(await answerTo(at, second.token), "200");
    assert.equal(await answerTo(at, expired.token), "401", "an expired token does not come back through a grace period");
    assert.ok(Math.abs(record().expiresAt! - (Date.now() + 30 * DAY)) < 60_000, "30 days from now");

    // Rotated twice: during the grace period the panel says which token stops, and that one does.
    const third = await rotateInPanel(page, id);
    assert.deepEqual([await answerTo(at, second.token), await answerTo(at, third.token)], ["200 grace", "200"]);
    const fourth = await rotateInPanel(page, id);
    assert.ok(fourth.drawer.includes(`${second.token.slice(0, 10)}••••`), "the token that stops is named");
    assert.deepEqual(
      [await answerTo(at, second.token), await answerTo(at, third.token), await answerTo(at, fourth.token)],
      ["401", "200 grace", "200"],
    );

    // The server creates the token, but its answer never reaches the phone.
    await page.route("**/api/agent-tokens", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch();
      await route.abort("connectionreset");
    });
    await page.locator("#agentTokensAgentInput").fill("Forge");
    await page.locator("#agentTokensCreateBtn").tap();
    const lost = page.locator('#agentTokensList [data-testid^="agent-token-error-"]');
    await lost.waitFor();
    assert.match(await lost.innerText(), /鍵は作られましたが/);
    const made = lifeApp.agentTokens.list().filter((r) => r.agent === "Forge");
    assert.equal(made.length, 1, "one press, one token");
    assert.equal(await answerTo(at, (await rotateInPanel(page, made[0]!.id)).token), "200", "rotating gives a token to copy");
    assert.equal(lifeApp.agentTokens.list().filter((r) => r.agent === "Forge").length, 1);
  } finally {
    await ctx.close();
    await life.stop(true);
  }
}

/** U7-8, second half: a broken store stays closed over restarts, and the command on screen opens it. */
async function brokenStore(): Promise<void> {
  const path = join(tmp, "broken", "agent-tokens.json");
  const before = new AgentTokenStore({ path, env: {} });
  const own = before.create({ agent: "Forge" });
  before.dispose();
  writeFileSync(path, "{ not json");

  let command = "";
  for (const start of ["first", "second"]) {
    const { server: broken } = startWith(path);
    const at = broken.url.origin;
    const { ctx, page } = await newPhoneContext();
    try {
      assert.deepEqual([await answerTo(at, legacyToken), await answerTo(at, own.token)], ["401", "401"], `${start} start`);
      await openAgentTokensPanel(page, ALL_THEMES[0]!, at);
      await page.locator("#agentTokensFix").waitFor({ state: "visible" });
      assert.equal(await page.locator("#agentTokensCountBadge").innerText(), "確認できません");
      assert.equal(await page.locator("#agentTokensLegacyToggle").getAttribute("aria-checked"), "false");
      await page.locator("#agentTokensFixCopy").tap();
      command = await page.evaluate(() => navigator.clipboard.readText());
      assert.equal(command, await page.locator("#agentTokensFixCmd").innerText());
      if (start === "first") continue;
      for (const theme of ALL_THEMES) {
        await openAgentTokensPanel(page, theme, at);
        await page.locator("#agentTokensFix").waitFor({ state: "visible" });
        const res = await auditTheme(page, theme.id === "eight" || theme.id === "terminal");
        assert.deepEqual(
          [res.pageOverflowX, res.bodyOverflowX, res.smallTargets, res.nonZeroRadii, res.badPillRadii, res.lowTextContrasts, res.lowUiContrasts],
          [0, 0, [], [], [], [], []],
          `${theme.tag}: broken store`,
        );
      }
    } finally {
      await ctx.close();
      await broken.stop(true);
    }
  }

  const [bin, ...args] = command.split(" ");
  assert.equal(bin, "bun");
  const run = Bun.spawnSync([process.execPath, ...args], {
    cwd: resolve(import.meta.dir, "../.."),
    env: { PATH: process.env.PATH ?? "", HOME: tmp, SWIPEDECK_DATA_DIR: join(tmp, "broken"), SWIPEDECK_AGENT_TOKENS_PATH: path },
  });
  assert.equal(run.exitCode, 0, run.stderr.toString());
  const { server: opened } = startWith(path);
  try {
    assert.deepEqual([await answerTo(opened.url.origin, legacyToken), await answerTo(opened.url.origin, own.token)], ["200", "401"]);
  } finally {
    await opened.stop(true);
  }
}

/** Fails unless every control named in `mustInclude` was really focused and measured. */
function assertVisualR1(res: VisualR1Result, label: string, mustInclude: readonly string[]): void {
  assert.deepEqual(res.chipSpills, [], `${label}: chip text spills out of its pill`);
  assert.deepEqual(res.longChip, { ellipsized: true, title: LONG_AGENT }, `${label}: long agent chip`);
  assert.deepEqual(res.lowRings, [], `${label}: focus ring contrast < 3.0:1`);
  assert.deepEqual(res.clippedRings, [], `${label}: focus ring clipped`);
  assert.deepEqual(res.midWordBreak, [], `${label}: copy without phrase-aware line breaks`);
  for (const sel of mustInclude) {
    assert.ok(res.rings.some((r) => r.sel === sel), `${label}: ${sel} was not measured (${res.rings.map((r) => r.sel).join(", ")})`);
  }
}

try {
  // ---- U7-1, U7-2, U7-3, U7-4: End-to-end token lifecycle, API verification, reload & EN locale ----
  {
    const { ctx, page } = await newPhoneContext();
    await openAgentTokensPanel(page, ALL_THEMES[0]!);

    // Defaults: no expiry selected, legacy shared ON, badge = 有効なし
    assert.equal(await page.locator('#agentTokensExpirySeg [data-expiry-days=""]').getAttribute("aria-checked"), "true");
    assert.equal(await page.locator("#agentTokensLegacyToggle").getAttribute("aria-checked"), "true");
    assert.equal(await page.locator("#agentTokensCountBadge").innerText(), "有効なし");

    // Zero internal key names in JA UI
    const jaText = await page.locator("#settingsAgentTokens").innerText();
    assert.doesNotMatch(jaText, /tokenHash|previousHash|agentKey|allowLegacyShared|strictAgentBinding|graceUntil|revokedAt|lastUsedAt/);

    // Turning OFF legacy shared with 0 active keys opens inline 2-step confirm (never window.confirm)
    await page.locator("#agentTokensLegacyToggle").tap();
    await page.locator("#agentTokensLegacyConfirm").waitFor({ state: "visible" });
    await page.locator("#agentTokensLegacyConfirmNo").tap();
    await page.locator("#agentTokensLegacyConfirm").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#agentTokensLegacyToggle").getAttribute("aria-checked"), "true");

    // Create a token for Forge via agent suggestion chip + memo
    await page.locator('#agentTokensAgentChips [data-agent-suggestion="Forge"]').tap();
    await page.locator("#agentTokensLabelInput").fill("本番 Bot");
    await page.locator("#agentTokensCreateBtn").tap();
    await page.locator("#agentTokensReveal").waitFor({ state: "visible" });

    await assertSecretPresented(page, "create");

    const createdPlaintext = (await page.locator("#agentTokensRevealCode").innerText()).trim();
    assert.ok(createdPlaintext.startsWith(AGENT_TOKEN_PREFIX), "plaintext must have sd_ag_ prefix");
    assert.equal(await page.locator("#agentTokensCountBadge").innerText(), "1件");

    // Copy button works and secret is NEVER stored in localStorage / sessionStorage
    await page.locator("#agentTokensRevealCopy").tap();
    const storageCheck = await page.evaluate((secret) => {
      const dump = JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } });
      return dump.includes(secret);
    }, createdPlaintext);
    assert.equal(storageCheck, false, "plaintext token must never enter web storage");

    // Verify 0600 mode on disk and zero plaintext on disk
    assert.equal(statSync(tokensPath).mode & 0o777, 0o600, "agent-tokens.json must be 0600");
    assert.equal(readFileSync(tokensPath, "utf8").includes(createdPlaintext), false, "plaintext must never be written to disk");

    // Verify issued token authenticates against live GET /api/inbox/health and scopes to Forge only
    const healthRes = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${createdPlaintext}` },
    });
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { authenticatedAgent?: string; inboxPending: number; agents: Array<{ agent: string }> };
    assert.equal(healthJson.authenticatedAgent, "Forge");
    assert.equal(healthJson.inboxPending, 1);
    assert.deepEqual(healthJson.agents.map((a) => a.agent), ["Forge"]);

    // Close settings sheet -> reopen -> plaintext is wiped and only masked prefix remains
    await page.locator("#settingsClose").tap();
    await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === true);
    await page.locator("#openSettings").tap();
    await page.waitForFunction(() => document.querySelector("#settingsBackdrop")?.hasAttribute("hidden") === false);
    const detailsOpen = await page.locator("#settingsAgentTokens").evaluate((el) => (el as HTMLDetailsElement).open);
    if (!detailsOpen) await page.locator("#settingsAgentTokens summary").tap();
    assert.equal(await page.locator("#agentTokensReveal").isHidden(), true, "reveal banner must be cleared after closing settings");
    assert.equal(await page.locator("#agentTokensRevealCode").innerText(), "");
    const listText = await page.locator("#agentTokensList").innerText();
    assert.ok(listText.includes(`${createdPlaintext.slice(0, 10)}••••`), "list must show masked prefix");
    assert.equal(listText.includes(createdPlaintext), false, "list must never contain plaintext token");

    // U7-2: Zero-downtime rotation with 24h grace period
    const itemId = await page.locator("#agentTokensList .at-item").first().getAttribute("data-token-id");
    assert.ok(itemId);
    await page.locator(`[data-testid="agent-token-rotate-${itemId}"]`).tap();
    await page.locator(`[data-testid="agent-token-rotate-panel-${itemId}"]`).waitFor({ state: "visible" });
    await page.locator(`[data-testid="agent-token-rotate-confirm-${itemId}"]`).tap();
    await page.locator("#agentTokensReveal").waitFor({ state: "visible" });

    await assertSecretPresented(page, "rotate");

    const rotatedPlaintext = (await page.locator("#agentTokensRevealCode").innerText()).trim();
    assert.ok(rotatedPlaintext.startsWith(AGENT_TOKEN_PREFIX));
    assert.notEqual(rotatedPlaintext, createdPlaintext);
    assert.equal(await page.locator(`[data-testid="agent-token-item-${itemId}"] .at-status-pill`).getAttribute("data-status"), "grace");

    // Both old token (with grace deprecation header) and new token succeed
    const graceCheck = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${createdPlaintext}` },
    });
    assert.equal(graceCheck.status, 200);
    assert.equal(graceCheck.headers.get(TOKEN_DEPRECATED_HEADER), "grace");

    const newCheck = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${rotatedPlaintext}` },
    });
    assert.equal(newCheck.status, 200);
    assert.equal(newCheck.headers.get(TOKEN_DEPRECATED_HEADER), null);

    // Dismiss reveal banner
    await page.locator("#agentTokensRevealDismiss").tap();
    await page.locator("#agentTokensReveal").waitFor({ state: "hidden" });

    // U7-3: Inline 2-step revoke invalidates both old & new immediately -> delete removes row
    await page.locator(`[data-testid="agent-token-revoke-${itemId}"]`).tap();
    await page.locator(`[data-testid="agent-token-revoke-confirm-box-${itemId}"]`).waitFor({ state: "visible" });
    await page.locator(`[data-testid="agent-token-revoke-confirm-${itemId}"]`).tap();
    await page.waitForSelector(`[data-testid="agent-token-item-${itemId}"][data-status="revoked"]`);

    const revokedOld = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${createdPlaintext}` },
    });
    const revokedNew = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${rotatedPlaintext}` },
    });
    assert.equal(revokedOld.status, 401);
    assert.equal(revokedNew.status, 401);

    await page.locator(`[data-testid="agent-token-delete-${itemId}"]`).tap();
    await page.waitForFunction(() => document.querySelectorAll("#agentTokensList .at-item").length === 0);

    // U7-4: Turn OFF legacy shared with 0 active tokens via inline 2-step confirmation + reload restore
    await page.locator("#agentTokensLegacyToggle").tap();
    await page.locator("#agentTokensLegacyConfirm").waitFor({ state: "visible" });
    await page.locator("#agentTokensLegacyConfirmYes").tap();
    await page.waitForSelector('#agentTokensLegacyToggle[aria-checked="false"]');

    const legacyOffCheck = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${legacyToken}` },
    });
    assert.equal(legacyOffCheck.status, 401);

    // Reload and verify persisted state
    await openAgentTokensPanel(page, ALL_THEMES[0]!);
    assert.equal(await page.locator("#agentTokensLegacyToggle").getAttribute("aria-checked"), "false");

    // Re-enable legacy shared
    await page.locator("#agentTokensLegacyToggle").tap();
    await page.waitForSelector('#agentTokensLegacyToggle[aria-checked="true"]');
    const legacyOnCheck = await fetch(`${origin}/api/inbox/health`, {
      headers: { authorization: `Bearer ${legacyToken}` },
    });
    assert.equal(legacyOnCheck.status, 200);

    // Switch to EN locale and verify copy hygiene
    await page.locator('#languageSeg [data-lang-opt="en"]').scrollIntoViewIfNeeded();
    await page.locator('#languageSeg [data-lang-opt="en"]').tap();
    await page.waitForFunction(() => document.documentElement.lang === "en");
    const enText = await page.locator("#settingsAgentTokens").innerText();
    assert.ok(enText.includes("Per-agent access keys"));
    assert.doesNotMatch(enText, /tokenHash|previousHash|agentKey|allowLegacyShared|strictAgentBinding|graceUntil|revokedAt|lastUsedAt/);

    await ctx.close();
  }

  await Promise.all([tokenLife(), brokenStore()]);
  console.log("PASS U7-8 expired, rotated twice, answer lost, broken store");

  // ---- U7-5 & U7-6: 16-theme visual & a11y audit (390x844 & 360x640) + 5-theme screenshots ----
  // Seed 2 realistic mock tokens so list cards, status pills, rotate drawer, and legacy toggle are all audited.
  const seededForge = app.agentTokens.create({ agent: "Forge", label: "本番 Bot" });
  app.agentTokens.rotate(seededForge.record.id, { graceHours: 24 });
  const seededAtlas = app.agentTokens.create({ agent: "Atlas", label: "CI チェック", expiresInDays: 90 });

  for (const vp of [
    { width: 390, height: 844, tag: "390x844" },
    { width: 360, height: 640, tag: "360x640" },
  ]) {
    const { ctx, page } = await newPhoneContext({ width: vp.width, height: vp.height });
    for (const theme of ALL_THEMES) {
      const isSquare = theme.id === "eight" || theme.id === "terminal";
      await openAgentTokensPanel(page, theme);

      // Open the inline rotate drawer on the first item so `.at-grace-seg` is audited at both 390px and 360px
      const firstId = await page.locator("#agentTokensList .at-item").first().getAttribute("data-token-id");
      if (firstId) {
        await page.locator(`[data-testid="agent-token-rotate-${firstId}"]`).tap();
        await page.locator(`[data-testid="agent-token-rotate-panel-${firstId}"]`).waitFor({ state: "visible" });
      }

      const res = await auditTheme(page, isSquare);
      const label = `${theme.tag}@${vp.tag}`;
      assert.equal(res.pageOverflowX, 0, `${label}: pageOverflowX=${res.pageOverflowX}`);
      assert.equal(res.bodyOverflowX, 0, `${label}: bodyOverflowX=${res.bodyOverflowX}`);
      assert.ok(res.panelSpillRight <= 1, `${label}: panelSpillRight=${res.panelSpillRight}`);
      assert.deepEqual(res.smallTargets, [], `${label}: small tap targets`);
      assert.deepEqual(res.badTapHighlights, [], `${label}: non-transparent tap highlight`);
      assert.deepEqual(res.nonZeroRadii, [], `${label}: non-zero radius on square theme`);
      assert.deepEqual(res.badPillRadii, [], `${label}: broken pill radius`);
      assert.deepEqual(res.segTextClipped, [], `${label}: segmented text clipped`);
      assert.deepEqual(res.lowTextContrasts, [], `${label}: text contrast < 4.5:1`);
      assert.deepEqual(res.lowUiContrasts, [], `${label}: UI contrast < 3.0:1`);
      assert.deepEqual(res.focusIssues, [], `${label}: focus-visible issues`);

      const chipLabel = await page.locator('#agentTokensAgentChips [data-agent-suggestion="Nova"]').innerText();
      await page.locator('#agentTokensAgentChips [data-agent-suggestion="Nova"]').tap(); // audit a pressed (filled) chip
      const r1 = await auditVisualR1(page);
      assertVisualR1(r1, label, ["agentTokensCreateBtn", "agentTokensLegacyToggle", chipLabel]);
      assert.ok(r1.pillLooks.active && r1.pillLooks.grace, `${label}: needs an active and a grace pill`);
      assert.match(r1.pillLooks.grace, /^dashed\|/, `${label}: grace pill is dashed`);
      assert.notEqual(r1.pillLooks.grace.split("|")[1], r1.pillLooks.active.split("|")[1], `${label}: grace and active share a fill`);

      // The filled danger button only exists while a revoke confirmation is open.
      const atlasId = seededAtlas.record.id;
      await page.locator(`[data-testid="agent-token-revoke-${atlasId}"]`).tap();
      await page.locator(`[data-testid="agent-token-revoke-confirm-box-${atlasId}"]`).waitFor({ state: "visible" });
      assertVisualR1(await auditVisualR1(page), `${label} revoke-confirm`, [`agent-token-revoke-confirm-${atlasId}`]);
      await page.locator(`[data-testid="agent-token-revoke-${atlasId}"]`).tap();
      if (firstId) await page.locator(`[data-testid="agent-token-rotate-${firstId}"]`).tap();

      // Capture 390x844 @2x screenshots for 5 key themes (reveal + list/policy)
      if (SHOOT && vp.width === 390 && SHOT_THEMES.has(theme.tag)) {
        // Close rotate drawer for clean list + policy shot
        if (firstId) {
          await page.locator(`[data-testid="agent-token-rotate-${firstId}"]`).tap();
        }
        // Trigger a fresh mock token creation ONLY on standard-dark/standard-light/terminal/eight/onair to shoot reveal banner
        await page.locator('#agentTokensAgentChips [data-agent-suggestion="Nova"]').tap();
        await page.locator("#agentTokensLabelInput").fill("デプロイ確認");
        await page.locator("#agentTokensCreateBtn").tap();
        await page.locator("#agentTokensReveal").waitFor({ state: "visible" });
        await scrollSettingsTo(page, "settingsAgentTokens");
        await page.screenshot({ path: join(SHOTS_DIR, `u7-reveal-${theme.tag}.png`) });

        // Scroll so both the issued token cards and the full legacy switch box sit cleanly inside the viewport
        await page.evaluate(() => {
          const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
          const policy = document.getElementById("agentTokensPolicyBox")!;
          const bodyRect = body.getBoundingClientRect();
          const policyRect = policy.getBoundingClientRect();
          body.scrollTop += policyRect.bottom - bodyRect.bottom + 20;
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(SHOTS_DIR, `u7-list-policy-${theme.tag}.png`) });

        // Clean up the temporary Nova token so the store stays tidy across themes
        const novaRow = page.locator("#agentTokensList .at-item").first();
        const novaId = await novaRow.getAttribute("data-token-id");
        if (novaId) {
          await page.locator(`[data-testid="agent-token-revoke-${novaId}"]`).tap();
          await page.locator(`[data-testid="agent-token-revoke-confirm-${novaId}"]`).tap();
          await page.waitForSelector(`[data-testid="agent-token-item-${novaId}"][data-status="revoked"]`);
          await page.locator(`[data-testid="agent-token-delete-${novaId}"]`).tap();
        }
      }
    }
    await ctx.close();
  }

  assert.deepEqual(errors, [], `unexpected browser errors/dialogs: ${errors.join("; ")}`);
  console.log("PASS agent-tokens-u7.e2e (16 themes x 390x844 & 360x640, lifecycle, API isolation, screenshots)");
} finally {
  await browser.close();
  await server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
