// #421 U7: the access-token panel in every state it can have, with the longest names and notes.
// Verifies:
//   P-1  Overflow: every state x 16 themes x JA/EN x 390/360 px keeps all text inside its box (0 px out).
//        States come from AGENT_TOKENS_PANEL_STATES: a state without a scene here fails typecheck, a scene
//        that does not reach its state fails here, and so does any `.at-*` class or panel id no scene shows.
//   P-2  The one-time token: right after create and rotate the whole box and its copy button are on screen,
//        the focus is on the box and Tab reaches Copy (motion on and off).
//   P-3  Errors and confirmations appear in view, next to what they are about.
//   P-4  The keyboard focus survives every repaint and has a place to go when its control disappears.
// The API is answered by the test itself (synthetic data only); agent-tokens-u7.e2e.ts covers the real one.

import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page, type Route } from "playwright-core";
import type { AgentTokensPanelState } from "../../src/client/agent-tokens-states";
import { AGENT_TOKENS_PANEL_STATES } from "../../src/client/agent-tokens-states";
import { surfaces } from "../../src/client/surfaces";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { AgentTokensListResponse, AgentTokenStatus, PublicAgentToken } from "../../src/shared/agent-tokens";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME");

// The longest values the server accepts, with and without places to break.
const LONG_ASCII = "LongAgentNameAlphaBetaGammaDeltaEpsilonZetaEtaThetaIotaKappa1234";
const LONG_JA = "経理担当エージェントの長い名前を最後まで確認するための見本です".padEnd(64, "確認用エージェント");
const WIDE = "W".repeat(64);
const MEMO_JA = "毎朝の経理確認用に使う接続鍵です。使い終わったら必ず失効してくださいね。引き継ぎ先は総務の担当者で、控えは残しません。".padEnd(64, "確認");
for (const s of [LONG_ASCII, LONG_JA, WIDE, MEMO_JA]) assert.equal(s.length, 64, s);
const TYPED = [LONG_ASCII, LONG_JA, WIDE, MEMO_JA];
const SECRET = "sd_ag_" + "Synthetic0-_".repeat(4).slice(0, 43);

const HOUR = 3_600_000;
const NOW = Date.now();

function token(i: number, status: AgentTokenStatus, agent: string, label: string, extra: Partial<PublicAgentToken> = {}): PublicAgentToken {
  return {
    id: `atk_${String(i).padStart(24, "0")}`,
    agent,
    agentKey: agent.toLowerCase(),
    label,
    tokenPrefix: "sd_ag_Test",
    maskedToken: "sd_ag_Test••••",
    scopes: ["asks", "chat", "lexicon", "clarify", "health"],
    createdAt: NOW - 90 * 24 * HOUR,
    expiresAt: null,
    previousPrefix: null,
    graceUntil: null,
    revokedAt: status === "revoked" ? NOW - HOUR : null,
    lastUsedAt: null,
    status,
    ...extra,
  };
}

const ROWS: PublicAgentToken[] = [
  token(1, "active", LONG_ASCII, MEMO_JA, { lastUsedAt: NOW - 26 * HOUR, expiresAt: NOW + 90 * 24 * HOUR }),
  token(2, "grace", LONG_JA, WIDE, { graceUntil: NOW + 160 * HOUR, previousPrefix: "sd_ag_Prev" }),
  token(3, "grace", WIDE, LONG_ASCII, { graceUntil: NOW - 1000, previousPrefix: "sd_ag_Prev" }),
  token(4, "expired", LONG_JA, MEMO_JA, { expiresAt: NOW - HOUR }),
  token(5, "revoked", WIDE, MEMO_JA),
  token(6, "active", LONG_ASCII, WIDE),
];
const [FIRST, , , , REVOKED, LAST] = ROWS as [PublicAgentToken, PublicAgentToken, PublicAgentToken, PublicAgentToken, PublicAgentToken, PublicAgentToken];

/** What the stand-in API answers. */
interface Api {
  list: Partial<AgentTokensListResponse> & { tokens: PublicAgentToken[] };
  write: "ok" | "fail" | "hang";
  loadFails?: boolean;
}
const api = (list: Partial<AgentTokensListResponse> = {}, rest: Partial<Api> = {}): Api => ({
  list: { tokens: ROWS, ...list },
  write: "ok",
  ...rest,
});

interface Scene {
  api: Api;
  /** Steps from the freshly opened panel to the state. */
  act?: (page: Page) => Promise<void>;
  /** Runs on a server started in demo mode. */
  demo?: boolean;
}

const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);
const fillLongest = async (page: Page) => {
  await page.locator("#agentTokensAgentInput").fill(WIDE);
  await page.locator("#agentTokensLabelInput").fill(MEMO_JA);
};
const submit = async (page: Page) => {
  await fillLongest(page);
  await page.locator("#agentTokensCreateBtn").click();
};
const revoke = async (page: Page, id: string) => {
  await tid(page, `agent-token-revoke-${id}`).click();
  await tid(page, `agent-token-revoke-confirm-${id}`).click();
};
const clipboard = (page: Page, works: boolean) =>
  page.evaluate((ok) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => (ok ? Promise.resolve() : Promise.reject(new Error("refused"))) },
    });
    document.execCommand = () => ok;
  }, works);

const SCENES = {
  list: { api: api({ policy: { allowLegacyShared: false, strictAgentBinding: true } }) },
  empty: {
    api: api({ tokens: [] }),
    act: async (page) => page.locator("#agentTokensLegacyToggle").click(),
  },
  revealed: { api: api(), act: submit },
  copied: {
    api: api(),
    act: async (page) => {
      await clipboard(page, true);
      await submit(page);
      await page.locator("#agentTokensRevealCopy").click();
    },
  },
  copyFailed: {
    api: api(),
    act: async (page) => {
      await clipboard(page, false);
      await submit(page);
      await page.locator("#agentTokensRevealCopy").click();
    },
  },
  creating: { api: api({}, { write: "hang" }), act: submit },
  noAgent: { api: api(), act: async (page) => page.locator("#agentTokensCreateBtn").click() },
  noScope: {
    api: api(),
    act: async (page) => {
      await fillLongest(page);
      for (const chip of await page.locator('#agentTokensScopeChips [aria-pressed="true"]').all()) await chip.evaluate((el) => (el as HTMLElement).dataset.pick = "1");
      for (const chip of await page.locator('#agentTokensScopeChips [data-pick="1"]').all()) await chip.click();
      await page.locator("#agentTokensCreateBtn").click();
    },
  },
  createError: { api: api({}, { write: "fail" }), act: submit },
  rotateOpen: { api: api(), act: async (page) => tid(page, `agent-token-rotate-${FIRST.id}`).click() },
  revokeOpen: { api: api(), act: async (page) => tid(page, `agent-token-revoke-${FIRST.id}`).click() },
  rowBusy: { api: api({}, { write: "hang" }), act: async (page) => revoke(page, FIRST.id) },
  rowError: { api: api({}, { write: "fail" }), act: async (page) => revoke(page, FIRST.id) },
  legacyError: {
    api: api({}, { write: "fail" }),
    act: async (page) => page.locator("#agentTokensLegacyToggle").click(),
  },
  forcedEnv: { api: api({ legacyForcedByEnv: true }) },
  disabledEnv: { api: api({ legacyDisabledByEnv: true, policy: { allowLegacyShared: false, strictAgentBinding: true } }) },
  corrupt: { api: api({ corrupt: true, readOnly: true }) },
  readOnly: { api: api({ readOnly: true }) },
  loadFailed: { api: api({}, { loadFails: true }) },
  demo: { api: api(), demo: true },
} satisfies Record<string, Scene>;

/** Typecheck fails here when a new panel state has no scene. */
const SCENE_OF: Record<AgentTokensPanelState, keyof typeof SCENES> = {
  demo: "demo",
  corrupt: "corrupt",
  readOnly: "readOnly",
  loadFailed: "loadFailed",
  revealed: "revealed",
  copied: "copied",
  copyFailed: "copyFailed",
  creating: "creating",
  agentError: "noAgent",
  scopeError: "noScope",
  createError: "createError",
  listEmpty: "empty",
  statusActive: "list",
  statusGrace: "list",
  statusGraceSoon: "list",
  statusExpired: "list",
  statusRevoked: "list",
  rotateOpen: "rotateOpen",
  revokeOpen: "revokeOpen",
  rowBusy: "rowBusy",
  rowError: "rowError",
  legacyOff: "list",
  legacyConfirm: "empty",
  legacyError: "legacyError",
  legacyForcedEnv: "forcedEnv",
  legacyDisabledEnv: "disabledEnv",
};

const THEMES = [
  { id: "standard", mode: "dark" },
  { id: "standard", mode: "light" },
  ...surfaces.map((s) => ({ id: s.id as string, mode: s.mode as string })),
];
assert.equal(THEMES.length, 16);

const tmp = mkdtempSync(join(tmpdir(), "sd-u7-panel-e2e-"));
const start = (demoMode: boolean) => {
  const started = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "inbox",
    liveEnabled: !demoMode,
    demoMode,
    ssePollMs: 400,
    inboxToken: "panel-e2e-legacy-token",
    inboxStorePath: null,
    historyStorePath: null,
    chatReadStatePath: null,
    lexiconPath: null,
    railPrefsPath: null,
    questionGatePath: null,
    questionGateEnabled: false,
    notifySettingsPath: null,
    agentActivityPath: null,
    agentTokensPath: join(tmp, demoMode ? "demo.json" : "live.json"),
    agentTokensEnv: {},
    demoShareEnabled: false,
    publicUrl: null,
    allowedHosts: buildAllowedHosts(""),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
    log: () => {},
  });
  if (!demoMode) {
    for (const agent of ["Forge", LONG_ASCII, LONG_JA, WIDE]) {
      started.app.inbox!.create({ agent, title: "見本", question: "見本", options: [{ label: "A", effect: "a" }, { label: "B", effect: "b" }] });
    }
  }
  return started;
};
const live = start(false);
const demo = start(true);
const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
const errors: string[] = [];

interface Phone {
  page: Page;
  use: (next: Api) => void;
  close: () => Promise<void>;
}

async function phone(opts: { lang: "ja" | "en"; width: number; height: number; motion?: boolean; demo?: boolean }): Promise<Phone> {
  let current = api();
  const ctx = await browser.newContext({
    locale: opts.lang === "ja" ? "ja-JP" : "en-US",
    reducedMotion: opts.motion ? "no-preference" : "reduce",
    viewport: { width: opts.width, height: opts.height },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    errors.push("dialog: " + d.message());
    void d.dismiss();
  });
  // "Copied" lasts 1.8 s; hold it so all 16 themes can be measured with it.
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => (ms === 1800 ? 0 : real(fn, ms, ...(rest as [])))) as typeof window.setTimeout;
  });
  const send = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  if (!opts.demo) {
    await page.route("**/api/agent-tokens**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const method = route.request().method();
      if (method === "GET") {
        if (current.loadFails) return send(route, 500, { ok: false, code: "internal", error: "x" });
        return send(route, 200, {
          ok: true,
          policy: { allowLegacyShared: true, strictAgentBinding: true },
          legacyConfigured: true,
          legacyForcedByEnv: false,
          legacyDisabledByEnv: false,
          readOnly: false,
          corrupt: false,
          serverTime: NOW,
          ...current.list,
        });
      }
      if (current.write === "hang") return; // answered never: the page closes first
      if (current.write === "fail") return send(route, 500, { ok: false, code: "internal", error: "x" });
      const id = /agent-tokens\/([^/]+)/.exec(path)?.[1];
      const row = current.list.tokens.find((r) => r.id === id);
      if (path.endsWith("/policy")) return send(route, 200, { ok: true, policy: { strictAgentBinding: true, ...(route.request().postDataJSON() as object) } });
      if (method === "DELETE") return send(route, 200, { ok: true });
      if (path.endsWith("/revoke")) return send(route, 200, { ok: true, record: { ...row, status: "revoked", revokedAt: NOW } });
      if (path.endsWith("/rotate")) return send(route, 200, { ok: true, token: SECRET, record: { ...row, status: "active" } });
      return send(route, 201, { ok: true, token: SECRET, record: token(9, "active", (route.request().postDataJSON() as { agent: string }).agent, MEMO_JA) });
    });
  }
  return { page, use: (next) => (current = next), close: () => ctx.close() };
}

async function openPanel(page: Page, demoMode = false): Promise<void> {
  await page.goto((demoMode ? demo : live).server.url.origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").click();
  await page.waitForFunction(() => document.getElementById("settingsBackdrop")?.hidden === false);
  const synced = demoMode ? null : page.waitForResponse((r) => r.url().endsWith("/api/agent-tokens"));
  await page.locator("#settingsAgentTokens > summary").click();
  await synced;
  await page.locator("#agentTokensBody").waitFor({ state: "visible" });
  await installThemeSwitch(page);
  if (demoMode) await waitStates(page, ["demo"]);
}

const waitStates = (page: Page, states: string[]) =>
  page
    .waitForFunction(
      (want) => {
        const now = (document.getElementById("settingsAgentTokens")?.dataset.atStates ?? "").split(" ");
        return want.every((s) => now.includes(s));
      },
      states,
      { timeout: 6_000 },
    )
    .catch(async () => {
      const now = await page.locator("#settingsAgentTokens").getAttribute("data-at-states");
      throw new assert.AssertionError({ message: `scene did not reach [${states.join(", ")}]; panel says [${now}]` });
    });

/** `applyTheme` switches the way the picker does, without closing the sheet. */
const installThemeSwitch = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { applyTheme: ApplyTheme }).applyTheme = async ({ id, mode }) => {
    const root = document.documentElement;
    if (id === "standard") delete root.dataset.design;
    else root.dataset.design = id;
    const prefs = window.swipedeckPrefs!;
    prefs.set({ ...(id === "standard" ? prefs.standard() : { scheme: "ink" }), mode } as Parameters<typeof prefs.set>[0]);
    void root.offsetHeight; // starts the theme's font downloads
    await document.fonts.ready;
    };
  });
type ApplyTheme = (theme: { id: string; mode: string }) => Promise<void>;
const setTheme = (page: Page, theme: { id: string; mode: string }) =>
  page.evaluate((next) => (window as unknown as { applyTheme: ApplyTheme }).applyTheme(next), theme);

interface Measured {
  problems: string[];
  classes: string[];
  ids: string[];
}

/** Every visible text run must lie inside every box around it, up to the panel. */
const measureThemes = (page: Page, typed: string[]): Promise<Measured[]> =>
  page.evaluate(async ({ typedTexts, themes }) => {
    const out: Array<{ problems: string[]; classes: string[]; ids: string[] }> = [];
    for (const theme of themes) {
      await (window as unknown as { applyTheme: ApplyTheme }).applyTheme(theme);
      out.push(measure());
    }
    return out;

    function measure() {
    const panel = document.getElementById("settingsAgentTokens")!;
    const scroller = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    const problems: string[] = [];
    const name = (el: Element) => el.id || (el as HTMLElement).dataset?.testid || el.className || el.tagName;
    if (document.documentElement.scrollWidth > window.innerWidth) problems.push("the page scrolls sideways");
    if (scroller.scrollWidth > scroller.clientWidth) problems.push("the sheet scrolls sideways");

    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue ?? "";
      const holder = node.parentElement!;
      if (!text.trim() || holder.offsetParent === null) continue;
      if (typedTexts.some((s) => text.includes(s)) && !holder.closest("[data-user-text]")) {
        problems.push(`${name(holder)}: typed text was not set through setUserText()`);
      }
      const clip = holder.closest<HTMLElement>('[data-user-text="clip"]');
      if (clip) {
        if (getComputedStyle(clip).textOverflow !== "ellipsis" || clip.title !== clip.textContent) problems.push(`${name(clip)}: clipped without "…" and title`);
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      const runs = clip ? [clip.getBoundingClientRect()] : [...range.getClientRects()].filter((r) => r.width > 0);
      for (let box: Element | null = clip ? clip.parentElement : holder; box; box = box === panel ? null : box.parentElement) {
        const b = box.getBoundingClientRect();
        const out = Math.max(0, ...runs.map((r) => Math.max(r.right - b.right, b.left - r.left)));
        if (out > 0.5) {
          problems.push(`${name(holder)} is ${Math.round(out)}px outside ${name(box)}: ${text.trim().slice(0, 20)}`);
          break;
        }
        const down = Math.max(0, ...runs.map((r) => r.top + r.height / 2 - b.bottom));
        if (down > 0.5) {
          problems.push(`${name(holder)} hangs ${Math.round(down)}px below ${name(box)}: ${text.trim().slice(0, 20)}`);
          break;
        }
      }
    }
    for (const el of panel.querySelectorAll<HTMLElement>("*")) {
      if (el.offsetParent === null || el.matches('[data-user-text="clip"]')) continue;
      if (el instanceof HTMLInputElement && el.value) continue; // a filled field scrolls its own text
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline") {
        problems.push(`${name(el)} content is ${el.scrollWidth - el.clientWidth}px too wide`);
      }
    }
    if (document.documentElement.lang === "en") {
      for (const el of panel.querySelectorAll<HTMLElement>("*")) {
        const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join("");
        for (const s of [el.getAttribute("aria-label") ?? "", el.getAttribute("placeholder") ?? "", el.closest("[data-user-text]") ? "" : own]) {
          if (/[\u3040-\u30FF\u4E00-\u9FFF]/.test(s)) problems.push(`${name(el)}: Japanese in the English UI: ${s}`);
        }
      }
    }
    const shown = [panel, ...panel.querySelectorAll<HTMLElement>("*")].filter((el) => el.offsetParent !== null);
    return {
      problems: [...new Set(problems)],
      classes: [...new Set(shown.flatMap((el) => [...el.classList]))].filter((c) => c.startsWith("at-")),
      ids: shown.map((el) => el.id).filter(Boolean),
    };
    }
  }, { typedTexts: typed, themes: THEMES });

/** How much of the element is out of the sheet's visible part, and whether something covers its middle. */
const inView = (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el || el.offsetParent === null) return { shown: false, cut: -1, covered: true };
    const r = el.getBoundingClientRect();
    const v = document.querySelector("#settingsSheet .st-body")!.getBoundingClientRect();
    const cut = Math.max(0, v.top - r.top, r.bottom - Math.min(v.bottom, window.innerHeight));
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { shown: true, cut: Math.round(cut), covered: !hit || !(el.contains(hit) || hit.contains(el)) };
  }, selector);

async function assertInView(page: Page, selector: string, label: string): Promise<void> {
  // Smooth scrolling may still be under way: accept the first settled frame, fail with the last reading.
  let last = await inView(page, selector);
  for (let i = 0; i < 30 && (!last.shown || last.cut > 1 || last.covered); i++) {
    await page.waitForTimeout(50);
    last = await inView(page, selector);
  }
  assert.deepEqual(last, { shown: true, cut: last.cut <= 1 ? last.cut : 0, covered: false }, `${label}: ${selector} is not fully in view (${JSON.stringify(last)})`);
}

const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return !el || el === document.body ? "body" : el.tagName === "SUMMARY" ? "summary" : el.id || el.dataset.testid || el.dataset.agentSuggestion || el.dataset.atScope || el.tagName.toLowerCase();
  });
const press = async (page: Page, id: string, key = "Enter") => {
  await page.locator(id.startsWith("#") ? id : `[data-testid="${id}"]`).focus();
  await page.keyboard.press(key);
};
const expectFocus = async (page: Page, want: string, label: string) => {
  let now = await focused(page);
  for (let i = 0; i < 40 && now !== want; i++) {
    await page.waitForTimeout(25);
    now = await focused(page);
  }
  assert.equal(now, want, `${label}: focus`);
};

const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
];
const LANGS = ["ja", "en"] as const;

const seenClasses = new Set<string>();
const seenIds = new Set<string>();
let measuredCount = 0;

async function overflowMatrix(lang: "ja" | "en", size: { width: number; height: number }): Promise<void> {
  const statesOf = (scene: string) => AGENT_TOKENS_PANEL_STATES.filter((s) => SCENE_OF[s] === scene);
  const main = await phone({ lang, ...size });
  const demoPhone = await phone({ lang, ...size, demo: true });
  const failures: string[] = [];
  for (const [sceneName, scene] of Object.entries(SCENES) as Array<[string, Scene]>) {
    const p = scene.demo ? demoPhone : main;
    p.use(scene.api);
    await openPanel(p.page, scene.demo);
    await scene.act?.(p.page);
    await waitStates(p.page, statesOf(sceneName));
    for (const [i, res] of (await measureThemes(p.page, TYPED)).entries()) {
      const theme = THEMES[i]!;
      measuredCount++;
      res.classes.forEach((c) => seenClasses.add(c));
      res.ids.forEach((id) => seenIds.add(id));
      for (const problem of res.problems) failures.push(`${sceneName} ${theme.id}-${theme.mode} ${lang} ${size.width}: ${problem}`);
    }
    await waitStates(p.page, statesOf(sceneName)); // still the same state after the last theme
  }
  await main.close();
  await demoPhone.close();
  assert.deepEqual(failures.slice(0, 20), [], `${failures.length} overflow problems`);
}

async function secretInView(lang: "ja" | "en", size: { width: number; height: number }, motion: boolean): Promise<void> {
  const { page, use, close } = await phone({ lang, ...size, motion });
  use(api());
  await openPanel(page);
  const label = (what: string) => `${what} ${lang} ${size.width}x${size.height} motion=${motion}`;
  const check = async (what: string) => {
    await page.locator("#agentTokensReveal").waitFor({ state: "visible" });
    await expectFocus(page, "agentTokensReveal", label(what));
    await assertInView(page, "#agentTokensReveal", label(what));
    await assertInView(page, "#agentTokensRevealCopy", label(what));
  };
  await submit(page);
  await check("create");
  await page.keyboard.press("Tab");
  await expectFocus(page, "agentTokensRevealCopy", label("Tab from the box"));
  await page.locator("#agentTokensReveal").focus();
  await page.keyboard.press("Shift+Tab");
  await expectFocus(page, "summary", label("Shift+Tab from the box"));
  await page.locator("#agentTokensRevealDismiss").click();
  await expectFocus(page, "summary", label("dismiss"));

  // From the very last row, with the longest name, in every theme.
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await tid(page, `agent-token-rotate-${LAST.id}`).click();
    await assertInView(page, `[data-testid="agent-token-rotate-panel-${LAST.id}"]`, label(`rotate drawer ${theme.id}`));
    await tid(page, `agent-token-rotate-confirm-${LAST.id}`).click();
    await check(`rotate ${theme.id}-${theme.mode}`);
    await page.locator("#agentTokensRevealDismiss").click();
  }

  // The answer arrives while the panel is folded: it opens itself and shows the token.
  await fillLongest(page);
  await page.evaluate(() => {
    document.getElementById("agentTokensCreateBtn")!.click();
    (document.getElementById("settingsAgentTokens") as HTMLDetailsElement).open = false;
  });
  await check("answer after folding");
  await close();
}

async function messagesInView(lang: "ja" | "en", size: { width: number; height: number }, motion: boolean): Promise<void> {
  const { page, use, close } = await phone({ lang, ...size, motion });
  const at = `${lang} ${size.width}x${size.height} motion=${motion}`;

  use(api());
  await openPanel(page);
  await page.locator("#agentTokensCreateBtn").click();
  await assertInView(page, "#agentTokensFormError", `empty name ${at}`);
  await assertInView(page, "#agentTokensAgentInput", `empty name ${at}`);
  await expectFocus(page, "agentTokensAgentInput", `empty name ${at}`);
  assert.equal(await page.locator("#agentTokensAgentInput").getAttribute("aria-describedby"), "agentTokensFormError");
  await page.locator("#agentTokensAgentInput").pressSequentially("ab");
  assert.equal(await page.locator("#agentTokensFormError").isHidden(), true, "typing clears the error");
  assert.equal(await page.locator("#agentTokensAgentInput").inputValue(), "ab", "typing keeps the caret");

  await clipboard(page, false);
  await submit(page);
  await page.locator("#agentTokensRevealCopy").click();
  await assertInView(page, "#agentTokensRevealMsg", `copy failure ${at}`);
  assert.equal(await page.evaluate(() => getSelection()?.toString().trim()), SECRET, "the token is selected for copying by hand");
  await expectFocus(page, "agentTokensRevealCopy", `copy failure ${at}`);

  use(api({}, { write: "fail" }));
  await openPanel(page);
  for (const id of [FIRST.id, LAST.id]) {
    await tid(page, `agent-token-revoke-${id}`).click();
    await assertInView(page, `[data-testid="agent-token-revoke-confirm-box-${id}"]`, `revoke question ${at}`);
    await tid(page, `agent-token-revoke-confirm-${id}`).click();
    await assertInView(page, `[data-testid="agent-token-error-${id}"]`, `revoke failure ${at}`);
  }
  await page.locator("#agentTokensLegacyToggle").click();
  await assertInView(page, "#agentTokensStatus", `policy failure ${at}`);
  await submit(page);
  await assertInView(page, "#agentTokensFormError", `create failure ${at}`);

  use(api({}, { loadFails: true }));
  await openPanel(page);
  await waitStates(page, ["loadFailed"]);
  await assertInView(page, "#agentTokensAlert", `load failure ${at}`);

  // The switch sits right at the lower edge: its warning must still come into view.
  use(api({ tokens: [] }));
  await openPanel(page);
  await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
    const toggle = document.getElementById("agentTokensLegacyToggle")!;
    body.scrollTop += toggle.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom + 4;
  });
  await page.evaluate(() => document.getElementById("agentTokensLegacyToggle")!.click());
  await assertInView(page, "#agentTokensLegacyConfirm", `no-token warning ${at}`);
  await close();
}

async function keyboardFocus(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[1]! });
  use(api());
  await openPanel(page);
  await press(page, '#agentTokensAgentChips [data-agent-suggestion="Forge"]');
  await expectFocus(page, "Forge", "agent chip");
  await press(page, `agent-token-rotate-${FIRST.id}`);
  await expectFocus(page, `agent-token-rotate-${FIRST.id}`, "open rotate");
  await page.locator('.at-grace-seg [aria-checked="true"]').focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.atGrace), "1", "grace arrows");
  await press(page, `agent-token-rotate-cancel-${FIRST.id}`);
  await expectFocus(page, `agent-token-rotate-${FIRST.id}`, "cancel rotate");
  await press(page, `agent-token-revoke-${FIRST.id}`);
  await expectFocus(page, `agent-token-revoke-${FIRST.id}`, "open revoke");
  await press(page, `agent-token-revoke-cancel-${FIRST.id}`);
  await expectFocus(page, `agent-token-revoke-${FIRST.id}`, "cancel revoke");
  await press(page, `agent-token-revoke-${FIRST.id}`);
  await press(page, `agent-token-revoke-confirm-${FIRST.id}`);
  await expectFocus(page, `agent-token-delete-${FIRST.id}`, "revoked");
  await press(page, `agent-token-delete-${REVOKED.id}`);
  await expectFocus(page, `agent-token-rotate-${LAST.id}`, "deleted, next row");

  use(api({ tokens: [REVOKED] }));
  await openPanel(page);
  await press(page, `agent-token-delete-${REVOKED.id}`);
  await expectFocus(page, "agentTokensListHeading", "deleted the last row");
  await press(page, "#agentTokensLegacyToggle");
  await press(page, "#agentTokensLegacyConfirmNo");
  await expectFocus(page, "agentTokensLegacyToggle", "kept the shared token");
  await press(page, "#agentTokensLegacyToggle");
  await press(page, "#agentTokensLegacyConfirmYes");
  await waitStates(page, ["legacyOff"]);
  await expectFocus(page, "agentTokensLegacyToggle", "turned the shared token off");

  use(api({}, { write: "fail" }));
  await openPanel(page);
  await fillLongest(page);
  await press(page, "#agentTokensCreateBtn");
  await waitStates(page, ["createError"]);
  await expectFocus(page, "agentTokensCreateBtn", "create failed");
  await press(page, `agent-token-revoke-${FIRST.id}`);
  await press(page, `agent-token-revoke-confirm-${FIRST.id}`);
  await waitStates(page, ["rowError"]);
  await expectFocus(page, `agent-token-revoke-confirm-${FIRST.id}`, "revoke failed");
  await close();
}

async function disabledLook(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[0]! });
  use(api({ corrupt: true, readOnly: true }));
  await openPanel(page);
  await waitStates(page, ["corrupt"]);
  const usable = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#agentTokensBody :is(button, input)")]
      .filter((el) => el.offsetParent !== null)
      .filter((el) => !el.matches(":disabled") || Number(getComputedStyle(el).opacity) > 0.6)
      .map((el) => el.id || el.textContent),
  );
  assert.deepEqual(usable, [], "controls that look or are usable while the store is locked");
  await close();
}

/** `PANEL_PARTS=2,3` runs only those parts while working on them; the suite runs all four. */
const parts = new Set((process.env.PANEL_PARTS ?? "1,2,3,4").split(","));

try {
  if (parts.has("1")) {
    const from = Date.now();
    for (const size of SIZES) await Promise.all(LANGS.map((lang) => overflowMatrix(lang, size)));
    assert.equal(measuredCount, Object.keys(SCENES).length * 16 * 4);

    // Nothing drawn by the panel may stay out of the scenes above.
    const css = readFileSync(resolve(import.meta.dir, "../../src/client/styles/74-agent-tokens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const styled = [...new Set([...css.matchAll(/\.(at-[a-z0-9-]+)/g)].map((m) => m[1]!))];
    assert.deepEqual(styled.filter((c) => !seenClasses.has(c)), [], "styled parts no scene shows");
    const html = readFileSync(resolve(import.meta.dir, "../../src/client/index.template.html"), "utf8");
    const ids = [...html.matchAll(/id="(agentTokens[A-Za-z]+)"/g)].map((m) => m[1]!).filter((id) => id !== "agentTokensLegacyState");
    assert.deepEqual(ids.filter((id) => !seenIds.has(id)), [], "panel parts no scene shows");
    console.log(`PASS P-1 ${measuredCount} states measured, 0 px outside (${Math.round((Date.now() - from) / 1000)}s)`);
  }

  if (parts.has("2")) {
    await Promise.all(LANGS.map((lang, i) => secretInView(lang, SIZES[0]!, i === 0)));
    await Promise.all(LANGS.map((lang, i) => secretInView(lang, SIZES[1]!, i === 1)));
    console.log("PASS P-2 one-time token in view and focused after create and rotate");
  }

  if (parts.has("3")) {
    await Promise.all(LANGS.map((lang, i) => messagesInView(lang, SIZES[0]!, i === 1)));
    await Promise.all(LANGS.map((lang, i) => messagesInView(lang, SIZES[1]!, i === 0)));
    console.log("PASS P-3 errors and confirmations in view");
  }

  if (parts.has("4")) {
    await Promise.all([keyboardFocus(), disabledLook()]);
    console.log("PASS P-4 keyboard focus and disabled look");
  }
  assert.deepEqual(errors, [], "browser errors/dialogs");
  console.log("PASS agent-tokens-panel.e2e");
} finally {
  await browser.close();
  await live.server.stop(true);
  await demo.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
