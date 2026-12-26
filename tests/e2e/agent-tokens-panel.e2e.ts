// #421 U7: the access-token panel in every state it can have, with the longest names and notes.
// Verifies:
//   P-1  Overflow: every state x 16 themes x JA/EN x 390/360 px keeps all text inside its box (0 px out).
//        States come from AGENT_TOKENS_PANEL_STATES: a state without a scene here fails typecheck, a scene
//        that does not reach its state fails here, and so does any `.at-*` class or panel id no scene shows.
//   P-2  The one-time token: right after create and rotate the whole box and its copy button are on screen,
//        the focus is on the box and Tab reaches Copy (motion on and off).
//   P-3  Errors and confirmations appear in view, next to what they are about.
//   P-4  The keyboard focus survives every repaint and has a place to go when its control disappears.
//   P-5  Nothing is shown that is not known: before the list is read, when it cannot be read, and after an
//        answer that got lost. Nothing can be pressed twice, and an uncopied token is never replaced.
//   P-6  Every change says so on the pressed button and to a screen reader while it waits, without moving
//        anything; and when the screen changes by itself or elsewhere, the way on is in view and in focus.
// The API is answered by the test itself (synthetic data only); agent-tokens-u7.e2e.ts covers the real one.

import "../isolate-data-dir";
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
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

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
    expiresInDays: null,
    previousPrefix: null,
    graceUntil: null,
    revokedAt: status === "revoked" ? NOW - HOUR : null,
    lastUsedAt: null,
    status,
    ...extra,
  };
}

const ROWS: PublicAgentToken[] = [
  token(1, "active", LONG_ASCII, MEMO_JA, { lastUsedAt: NOW - 26 * HOUR, expiresAt: NOW + 10 * HOUR, expiresInDays: 45 }),
  token(2, "grace", LONG_JA, WIDE, { graceUntil: NOW + 160 * HOUR, previousPrefix: "sd_ag_Prev" }),
  token(3, "grace", WIDE, LONG_ASCII, { graceUntil: NOW + HOUR / 2, previousPrefix: "sd_ag_Prev" }),
  token(4, "expired", LONG_JA, MEMO_JA, { expiresAt: NOW - HOUR, expiresInDays: 90 }),
  token(5, "revoked", WIDE, MEMO_JA),
  token(6, "active", LONG_ASCII, WIDE),
];
const [FIRST, GRACE, , EXPIRED, REVOKED, LAST] = ROWS as [PublicAgentToken, PublicAgentToken, PublicAgentToken, PublicAgentToken, PublicAgentToken, PublicAgentToken];

/** What the stand-in API answers. `lost`: the change is made (`after`) but its answer never arrives. */
interface Api {
  list: Partial<AgentTokensListResponse> & { tokens: PublicAgentToken[] };
  write: "ok" | "fail" | "hang" | "lost" | { status: number; code: string };
  /** The tokens there are once a change has been asked for. */
  after?: PublicAgentToken[];
  load?: "ok" | "fail" | "hang" | "liveOff" | "failAfterWrite";
}
const api = (list: Partial<AgentTokensListResponse> = {}, rest: Partial<Api> = {}): Api => ({
  list: { tokens: ROWS, ...list },
  write: "ok",
  ...rest,
});
const refused = (status: number, code: string, after?: PublicAgentToken[]) => api({}, { write: { status, code }, after });
const CREATED = token(9, "active", WIDE, MEMO_JA);
const ROTATED: PublicAgentToken = { ...FIRST, tokenPrefix: "sd_ag_Next", maskedToken: "sd_ag_Next••••", previousPrefix: FIRST.tokenPrefix, graceUntil: NOW + 10 * HOUR, status: "grace" };
const withFirst = (first: PublicAgentToken) => [first, ...ROWS.slice(1)];
/** As the server answers when it cannot read its token store. */
const BROKEN = api({ corrupt: true, readOnly: true, tokens: [], policy: { allowLegacyShared: false, strictAgentBinding: true } });

interface Scene {
  api: Api;
  /** Steps from the freshly opened panel to the state. */
  act?: (page: Page, use: (next: Api) => void) => Promise<void>;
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
const rotate = async (page: Page, id: string) => {
  await tid(page, `agent-token-rotate-${id}`).click();
  await tid(page, `agent-token-rotate-confirm-${id}`).click();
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

/** Runs the timer that hides an uncopied token (held back by `phone`). */
const fiveMinutesLater = (page: Page) => page.evaluate(() => (window as unknown as { __hideSecret: () => void }).__hideSecret());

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
  keepFirstByHand: {
    api: api(),
    act: async (page) => {
      await clipboard(page, false);
      await submit(page);
      await page.locator("#agentTokensRevealCopy").click();
      await waitStates(page, ["copyFailed"]);
      await submit(page);
    },
  },
  creating: { api: api({}, { write: "hang" }), act: submit },
  rotating: { api: api({}, { write: "hang" }), act: async (page) => rotate(page, GRACE.id) },
  deleting: { api: api({}, { write: "hang" }), act: async (page) => tid(page, `agent-token-delete-${REVOKED.id}`).click() },
  legacyChanging: { api: api({}, { write: "hang" }), act: async (page) => page.locator("#agentTokensLegacyToggle").click() },
  legacyTurningOff: {
    api: api({ tokens: [] }, { write: "hang" }),
    act: async (page) => {
      await page.locator("#agentTokensLegacyToggle").click();
      await page.locator("#agentTokensLegacyConfirmYes").click();
    },
  },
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
  keepFirst: {
    api: api(),
    act: async (page) => {
      await submit(page);
      await waitStates(page, ["revealed"]);
      await submit(page);
    },
  },
  secretHidden: {
    api: api(),
    act: async (page) => {
      await submit(page);
      await waitStates(page, ["revealed"]);
      await fiveMinutesLater(page);
    },
  },
  createError: { api: api({}, { write: "fail" }), act: submit },
  limitError: { api: refused(429, "token_limit"), act: submit },
  writeError: { api: refused(503, "store_write_failed"), act: submit },
  restartError: { api: refused(409, "store_changed"), act: submit },
  createdLost: { api: api({}, { write: "lost", after: [CREATED, ...ROWS] }), act: submit },
  rotatedLost: { api: api({}, { write: "lost", after: withFirst(ROTATED) }), act: async (page) => rotate(page, FIRST.id) },
  tokenGone: { api: refused(404, "not_found", ROWS.slice(1)), act: async (page) => rotate(page, FIRST.id) },
  outcomeUnknown: { api: api({}, { write: "lost", load: "failAfterWrite" }), act: submit },
  rotateOpen: { api: api(), act: async (page) => tid(page, `agent-token-rotate-${FIRST.id}`).click() },
  rotateInGrace: { api: api(), act: async (page) => tid(page, `agent-token-rotate-${GRACE.id}`).click() },
  rotateExpired: { api: api(), act: async (page) => tid(page, `agent-token-rotate-${EXPIRED.id}`).click() },
  revokeOpen: { api: api(), act: async (page) => tid(page, `agent-token-revoke-${FIRST.id}`).click() },
  rowBusy: { api: api({}, { write: "hang" }), act: async (page) => revoke(page, FIRST.id) },
  rowError: { api: api({}, { write: "fail" }), act: async (page) => revoke(page, FIRST.id) },
  legacyError: {
    api: api({}, { write: "fail" }),
    act: async (page) => page.locator("#agentTokensLegacyToggle").click(),
  },
  forcedEnv: { api: api({ legacyForcedByEnv: true }) },
  disabledEnv: { api: api({ legacyDisabledByEnv: true, policy: { allowLegacyShared: false, strictAgentBinding: true } }) },
  corrupt: { api: BROKEN },
  corruptForced: { api: api({ ...BROKEN.list, legacyForcedByEnv: true, policy: { allowLegacyShared: true, strictAgentBinding: true } }) },
  commandCopied: {
    api: BROKEN,
    act: async (page) => {
      await clipboard(page, true);
      await page.locator("#agentTokensFixCopy").click();
    },
  },
  commandCopyFailed: {
    api: BROKEN,
    act: async (page) => {
      await clipboard(page, false);
      await page.locator("#agentTokensFixCopy").click();
    },
  },
  readOnly: { api: api({ readOnly: true }) },
  loading: { api: api({}, { load: "hang" }) },
  loadFailed: { api: api({}, { load: "fail" }) },
  retrying: {
    api: api({}, { load: "fail" }),
    act: async (page, use) => {
      await waitStates(page, ["loadFailed"]);
      use(api({}, { load: "hang" }));
      await page.locator("#agentTokensRetry").click();
    },
  },
  liveOff: { api: api({}, { load: "liveOff" }) },
  demo: { api: api(), demo: true },
} satisfies Record<string, Scene>;

/** Typecheck fails here when a new panel state has no scene. */
const SCENE_OF: Record<AgentTokensPanelState, keyof typeof SCENES> = {
  demo: "demo",
  liveOff: "liveOff",
  loading: "loading",
  corrupt: "corrupt",
  corruptForced: "corruptForced",
  commandCopied: "commandCopied",
  commandCopyFailed: "commandCopyFailed",
  readOnly: "readOnly",
  loadFailed: "loadFailed",
  outcomeUnknown: "outcomeUnknown",
  retrying: "retrying",
  revealed: "revealed",
  copied: "copied",
  copyFailed: "copyFailed",
  keepFirst: "keepFirst",
  keepFirstByHand: "keepFirstByHand",
  secretHidden: "secretHidden",
  tokenGone: "tokenGone",
  creating: "creating",
  agentError: "noAgent",
  scopeError: "noScope",
  createError: "createError",
  limitError: "limitError",
  writeError: "writeError",
  restartError: "restartError",
  listEmpty: "empty",
  statusActive: "list",
  statusGrace: "list",
  statusGraceSoon: "list",
  statusExpired: "list",
  statusRevoked: "list",
  rotateOpen: "rotateOpen",
  rotateInGrace: "rotateInGrace",
  rotateExpired: "rotateExpired",
  revokeOpen: "revokeOpen",
  rowBusy: "rowBusy",
  rotating: "rotating",
  revoking: "rowBusy",
  deleting: "deleting",
  rowError: "rowError",
  createdLost: "createdLost",
  rotatedLost: "rotatedLost",
  legacyOff: "list",
  legacyConfirm: "empty",
  legacyChanging: "legacyChanging",
  legacyTurningOff: "legacyTurningOff",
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
  /** What the panel has asked to change so far. */
  writes: Array<{ path: string; body: unknown }>;
  close: () => Promise<void>;
}

async function phone(opts: { lang: "ja" | "en"; width: number; height: number; motion?: boolean; demo?: boolean; holdRequestTimeout?: boolean }): Promise<Phone> {
  let current = api();
  let changed = false;
  const writes: Phone["writes"] = [];
  const use = (next: Api) => {
    current = next;
    changed = false;
  };
  const ctx = await browser.newContext({
    locale: opts.lang === "ja" ? "ja-JP" : "en-US",
    reducedMotion: opts.motion ? "no-preference" : "reduce",
    viewport: { width: opts.width, height: opts.height },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    errors.push("dialog: " + d.message());
    void d.dismiss();
  });
  // "Copied" lasts 1.8 s; hold it so all 16 themes can be measured with it. The five minutes a token
  // stays on screen are ended by `fiveMinutesLater`.
  await page.addInitScript((holdReq) => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 300_000) (window as unknown as { __hideSecret: () => void }).__hideSecret = fn;
      return ms === 1800 || ms === 300_000 ? 0 : real(fn, ms, ...(rest as []));
    }) as typeof window.setTimeout;
    if (holdReq && typeof AbortSignal?.timeout === "function") {
      const realTimeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms: number) => realTimeout(ms === 8_000 ? 60_000 : ms);
    }
  }, !!opts.holdRequestTimeout);
  const send = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
  if (!opts.demo) {
    await page.route("**/api/agent-tokens**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const method = route.request().method();
      if (method === "GET") {
        const load = current.load ?? "ok";
        if (load === "hang") return;
        if (load === "liveOff") return send(route, 403, { ok: false, code: "live_disabled", error: "x" });
        if (load === "fail" || (load === "failAfterWrite" && changed)) return send(route, 500, { ok: false, code: "internal", error: "x" });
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
          ...(changed && current.after ? { tokens: current.after } : {}),
        });
      }
      writes.push({ path: path.replace("/api/agent-tokens", ""), body: route.request().postDataJSON() });
      changed = true;
      if (current.write === "hang") return; // answered never: the page closes first
      if (current.write === "fail") return send(route, 500, { ok: false, code: "internal", error: "x" });
      if (current.write === "lost") return route.abort("connectionreset").catch(() => {});
      if (typeof current.write === "object") return send(route, current.write.status, { ok: false, code: current.write.code, error: "x" });
      const id = /agent-tokens\/([^/]+)/.exec(path)?.[1];
      const row = current.list.tokens.find((r) => r.id === id);
      if (path.endsWith("/policy")) return send(route, 200, { ok: true, policy: { strictAgentBinding: true, ...(route.request().postDataJSON() as object) } });
      if (method === "DELETE") return send(route, 200, { ok: true });
      if (path.endsWith("/revoke")) return send(route, 200, { ok: true, record: { ...row, status: "revoked", revokedAt: NOW } });
      if (path.endsWith("/rotate")) return send(route, 200, { ok: true, token: SECRET, record: { ...row, status: "active" } });
      return send(route, 201, { ok: true, token: SECRET, record: token(9, "active", (route.request().postDataJSON() as { agent: string }).agent, MEMO_JA) });
    });
  }
  return { page, use, writes, close: () => ctx.close() };
}

async function openPanel(page: Page, demoMode = false, answered = true): Promise<void> {
  await page.goto((demoMode ? demo : live).server.url.origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator("#openSettings").click();
  await page.waitForFunction(() => document.getElementById("settingsBackdrop")?.hidden === false);
  const asked = demoMode ? null : page.waitForRequest((r) => r.url().endsWith("/api/agent-tokens"));
  await page.locator("#settingsAgentTokens > summary").click();
  // A list that never comes leaves the panel in its "loading" look, which is a scene of its own.
  if (answered) await (await asked)?.response();
  else await asked;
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
      { timeout: 15_000 },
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
    // Only the part under the heading may scroll: nothing in the panel may reach out of it.
    const sheet = document.getElementById("settingsSheet")!;
    if (sheet.scrollTop !== 0 || sheet.scrollHeight > sheet.clientHeight + 1) problems.push(`the sheet itself scrolls (${sheet.scrollTop} of ${sheet.scrollHeight - sheet.clientHeight}px)`);

    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue ?? "";
      const holder = node.parentElement!;
      if (!text.trim() || holder.offsetParent === null) continue;
      if (holder.id === "agentTokensProgress") continue; // for screen readers only: one pixel large, seen by nobody
      if (typedTexts.some((s) => text.includes(s)) && !holder.closest("[data-user-text]")) {
        problems.push(`${name(holder)}: typed text was not set through setUserText()`);
      }
      const clip = holder.closest<HTMLElement>('[data-user-text="clip"]');
      if (clip) {
        if (getComputedStyle(clip).textOverflow !== "ellipsis" || clip.title !== clip.textContent) problems.push(`${name(clip)}: clipped without "…" and title`);
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      if (document.documentElement.lang === "ja" && !holder.closest("[data-user-text]")) {
        // No line may begin with what belongs to the end of the one before: "…「失効」に / し、", "…（…） / は、".
        const lines: string[] = [];
        let bottom = -Infinity;
        for (let i = 0; i < text.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = range.getBoundingClientRect();
          if (r.width === 0) continue;
          if (r.top >= bottom - 1) lines.push("");
          bottom = Math.max(r.bottom, r.top >= bottom - 1 ? r.bottom : bottom);
          lines.push((lines.pop() ?? "") + text[i]);
        }
        for (const line of lines.slice(1)) {
          if (/^((?!ため)[ぁ-ん]{0,2}[、。」）]|[はがをにへともでや](?![ぁ-ん]))/.test(line)) problems.push(`${name(holder)}: a line begins with "${line.slice(0, 8)}"`);
        }
        range.selectNodeContents(node);
      }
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
      if (el.offsetParent === null || el.matches('[data-user-text="clip"], #agentTokensProgress')) continue;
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
    if (document.getElementById("settingsSheet")!.scrollTop !== 0) return { shown: false, cut: -2, covered: true }; // the heading is gone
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
  const main = await phone({ lang, ...size, holdRequestTimeout: true });
  const demoPhone = await phone({ lang, ...size, demo: true, holdRequestTimeout: true });
  const failures: string[] = [];
  for (const [sceneName, scene] of Object.entries(SCENES) as Array<[string, Scene]>) {
    const p = scene.demo ? demoPhone : main;
    p.use(scene.api);
    await openPanel(p.page, scene.demo, scene.api.load !== "hang");
    await scene.act?.(p.page, p.use);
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
  // One line per problem, not per theme: the same text usually fails in many of them.
  const kinds = [...new Set(failures.map((f) => f.replace(/^(\S+) \S+ /, "$1 ")))];
  assert.deepEqual(kinds.slice(0, 40), [], `${failures.length} overflow problems`);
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
  await expectFocus(page, `agent-token-item-${CREATED.id}`, label("dismiss"));
  await assertInView(page, `[data-testid="agent-token-item-${CREATED.id}"]`, label("the new token's card"));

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

  use(api({}, { load: "fail" }));
  await openPanel(page);
  await waitStates(page, ["loadFailed"]);
  await assertInView(page, "#agentTokensAlert", `load failure ${at}`);
  await assertInView(page, "#agentTokensRetry", `load failure ${at}`);

  use(BROKEN);
  await openPanel(page);
  await assertInView(page, "#agentTokensFixCopy", `broken store ${at}`);
  await clipboard(page, false);
  await page.locator("#agentTokensFixCopy").click();
  await assertInView(page, "#agentTokensFixMsg", `command not copied ${at}`);

  // An answer that got lost: what happened is said on the token's own card, wherever that is.
  use(api({}, { write: "lost", after: [...ROWS.slice(0, -1), { ...LAST, tokenPrefix: "sd_ag_Next" }] }));
  await openPanel(page);
  await rotate(page, LAST.id);
  await waitStates(page, ["rowError"]);
  await assertInView(page, `[data-testid="agent-token-error-${LAST.id}"]`, `lost rotate ${at}`);
  use(api({}, { write: "lost", load: "failAfterWrite" }));
  await openPanel(page);
  await rotate(page, LAST.id);
  await waitStates(page, ["outcomeUnknown"]);
  await assertInView(page, "#agentTokensRetry", `unknown outcome ${at}`);

  // A second token is asked for from the very bottom while the first has not been copied.
  use(api());
  await openPanel(page);
  await submit(page);
  await waitStates(page, ["revealed"]);
  await rotate(page, LAST.id);
  await waitStates(page, ["keepFirst"]);
  await assertInView(page, "#agentTokensRevealCopy", `copy the first token ${at}`);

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
  await page.locator('[data-at-rotate-expiry][aria-checked="true"]').focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.atRotateExpiry), "90", "expiry arrows: 45 days sits between 30 and 90");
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

  use(api({}, { write: "lost", load: "failAfterWrite" }));
  await openPanel(page);
  await press(page, `agent-token-revoke-${FIRST.id}`);
  await press(page, `agent-token-revoke-confirm-${FIRST.id}`);
  await waitStates(page, ["outcomeUnknown"]);
  await expectFocus(page, "agentTokensRetry", "the card is gone, the way on is the retry button");
  use(api({ tokens: withFirst({ ...FIRST, status: "revoked", revokedAt: NOW }) }));
  await press(page, "#agentTokensRetry");
  await expectFocus(page, "agentTokensListHeading", "loaded again");
  await close();
}

const usable = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#agentTokensBody :is(button, input)")]
      .filter((el) => el.offsetParent !== null)
      .filter((el) => !el.matches(":disabled") || (Number(getComputedStyle(el).opacity) > 0.6 && el.dataset.waiting !== "true"))
      .map((el) => el.id || el.dataset.testid || el.textContent),
  );
const text = (page: Page, selector: string) => page.locator(selector).innerText();

/** While a state is not known, or nothing may be changed, only the way out can be pressed. */
async function onlyTheWayOut(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[0]! });
  const cases: Array<[AgentTokensPanelState, Api, string[], string]> = [
    ["loading", api({}, { load: "hang" }), [], "確認中"],
    ["loadFailed", api({}, { load: "fail" }), ["agentTokensRetry"], "確認できません"],
    ["corrupt", BROKEN, ["agentTokensFixCopy"], "確認できません"],
    ["corruptForced", SCENES.corruptForced.api, ["agentTokensFixCopy"], "確認できません"],
    ["readOnly", api({ readOnly: true }), [], "4件"],
    ["liveOff", api({}, { load: "liveOff" }), [], "使えません"],
  ];
  for (const [state, next, wayOut, badge] of cases) {
    use(next);
    await openPanel(page, false, next.load !== "hang");
    await waitStates(page, [state]);
    assert.deepEqual(await usable(page), wayOut, `${state}: controls that look or are usable`);
    assert.equal(await text(page, "#agentTokensCountBadge"), badge, `${state}: badge`);
    if (state !== "readOnly") assert.equal(await tid(page, `agent-token-item-${FIRST.id}`).count(), 0, `${state}: no token is listed`);
    const none = await page.evaluate(() => document.querySelector("#agentTokensList .at-empty")?.textContent ?? "");
    assert.doesNotMatch(none, /まだ作っていません/, `${state}: unknown is not "none"`);
  }
  await close();
}

/** One change at a time: every control is out of use until the first one has been answered. */
async function oneAtATime(): Promise<void> {
  const { page, use, writes, close } = await phone({ lang: "ja", ...SIZES[0]! });
  use(api({}, { write: "hang" }));
  await openPanel(page);
  await fillLongest(page);
  await page.evaluate(() => {
    const create = document.getElementById("agentTokensCreateBtn")!;
    create.click();
    create.click();
    document.getElementById("agentTokensLegacyToggle")!.click();
  });
  await waitStates(page, ["creating"]);
  assert.deepEqual(await usable(page), [], "usable while a token is being created");
  assert.deepEqual(
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('#agentTokensBody [data-waiting="true"]')].map((el) => [el.id, el.disabled])),
    [["agentTokensCreateBtn", true]],
    "only the pressed button stands out, and it cannot be pressed again",
  );
  assert.equal(writes.length, 1, "one press, one token");
  await close();
}

/** An answer that never comes is given up after 8 s, and then treated like one that got lost. */
async function noAnswer(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[0]! });
  use(api({}, { write: "hang", after: [CREATED, ...ROWS] }));
  await openPanel(page);
  await submit(page);
  await waitStates(page, ["creating"]);
  await tid(page, `agent-token-error-${CREATED.id}`).waitFor({ timeout: 11_000 });
  await waitStates(page, ["createdLost"]);
  await close();
}

/** Times are told by the clock, not by the status that came with the list; a fixed switch says what fixed it. */
async function saysWhenAndWhy(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[0]! });
  const day = 24 * HOUR;
  const rows = [
    token(1, "active", "Forge", "", { expiresAt: NOW + 12.5 * day, expiresInDays: 30 }),
    token(2, "grace", "Atlas", "", { graceUntil: NOW - 1000, previousPrefix: "sd_ag_Prev" }),
    token(3, "active", "Nova", "", { expiresAt: NOW - 1000, expiresInDays: 30 }),
  ];
  use(api({ tokens: rows }));
  await openPanel(page);
  await waitStates(page, ["statusActive"]);
  const card = (i: number) => text(page, `[data-testid="agent-token-item-${rows[i]!.id}"]`);
  assert.match(await card(0), /有効[^]*（あと12日）/);
  assert.match(await card(1), /有効/, "the grace period is over");
  assert.match(await card(2), /期限切れ/, "expired since the list was made");
  assert.equal(await text(page, "#agentTokensCountBadge"), "2件");
  for (const [list, name] of [
    [{ legacyForcedByEnv: true }, "SWIPEDECK_ALLOW_LEGACY_TOKEN"],
    [{ legacyDisabledByEnv: true }, "SWIPEDECK_DISABLE_LEGACY_TOKEN"],
  ] as const) {
    use(api(list));
    await openPanel(page);
    await waitStates(page, ["statusActive"]);
    assert.equal(await page.locator("#agentTokensLegacyToggle").isDisabled(), true);
    assert.ok((await text(page, "#agentTokensPolicyNote")).includes(name), name);
  }
  await close();
}

/** What is asked of the server when rotating, for each kind of token. */
async function rotateRequests(): Promise<void> {
  const { page, use, writes, close } = await phone({ lang: "ja", ...SIZES[0]! });
  use(api());
  await openPanel(page);
  const drawer = (id: string) => text(page, `[data-testid="agent-token-rotate-panel-${id}"]`);

  await tid(page, `agent-token-rotate-${FIRST.id}`).click();
  assert.match(await drawer(FIRST.id), /今の鍵を残す時間[^]*今の鍵は、もとの期限の .*に使えなくなります[^]*新しい鍵の有効期限[^]*45日/);
  await page.locator('[data-at-grace="0"]').click();
  assert.match(await drawer(FIRST.id), /今の鍵はすぐ使えなくなります/);
  assert.doesNotMatch(await drawer(FIRST.id), /古い鍵/, "one token, one name");
  assert.equal(await tid(page, `agent-token-rotate-confirm-${FIRST.id}`).innerText(), "新しい鍵に作り直す", "the button says what it does");
  await page.locator('[data-at-grace="24"]').click();
  await tid(page, `agent-token-rotate-confirm-${FIRST.id}`).click();
  await waitStates(page, ["revealed"]);
  await page.locator("#agentTokensRevealDismiss").click();

  await tid(page, `agent-token-rotate-${GRACE.id}`).click();
  assert.match(await drawer(GRACE.id), /切り替え中の古い鍵（sd_ag_Prev••••）\u2060?はすぐ使えなくなります[^]*今の鍵を残す時間（sd_ag_Test••••）/);
  assert.equal(await tid(page, `agent-token-rotate-confirm-${GRACE.id}`).innerText(), "古い鍵を止めて作り直す");
  await page.locator('[data-at-rotate-expiry="30"]').click();
  await tid(page, `agent-token-rotate-confirm-${GRACE.id}`).click();
  await waitStates(page, ["revealed"]);
  await page.locator("#agentTokensRevealDismiss").click();

  await tid(page, `agent-token-rotate-${EXPIRED.id}`).click();
  assert.match(await drawer(EXPIRED.id), /期限切れで使えないままです/);
  assert.equal(await page.locator("[data-at-grace]").count(), 0, "an expired token gets no grace period");
  await tid(page, `agent-token-rotate-confirm-${EXPIRED.id}`).click();
  await waitStates(page, ["revealed"]);

  assert.deepEqual(writes.map((w) => w.body), [
    { graceHours: 24, expiresInDays: 45, expectedPrefix: FIRST.tokenPrefix },
    { graceHours: 24, expiresInDays: 30, expectedPrefix: GRACE.tokenPrefix },
    { graceHours: 0, expiresInDays: 90, expectedPrefix: EXPIRED.tokenPrefix },
  ]);
  await close();
}

/** After a failure the panel says what is true now, not what it hoped for. */
async function afterFailure(): Promise<void> {
  const { page, use, writes, close } = await phone({ lang: "ja", ...SIZES[0]! });
  const rowMessage = async (id: string) => text(page, `[data-testid="agent-token-error-${id}"]`);
  const begin = async (next: Api) => {
    use(next);
    await openPanel(page);
  };

  await begin(api({}, { write: "lost", after: [CREATED, ...ROWS] }));
  await submit(page);
  await waitStates(page, ["createdLost"]);
  assert.match(await rowMessage(CREATED.id), /鍵は作られましたが.*「作り直す」/);
  assert.equal(await page.locator("#agentTokensAgentInput").inputValue(), "", "the form does not invite a second token");

  await begin(api({}, { write: "lost" }));
  await submit(page);
  await waitStates(page, ["createError"]);
  assert.match(await text(page, "#agentTokensFormError"), /届きませんでした/);
  assert.equal(await page.locator("#agentTokensAgentInput").inputValue(), WIDE, "the form keeps what was typed");

  await begin(api({}, { write: "lost", after: withFirst(ROTATED) }));
  await rotate(page, FIRST.id);
  await waitStates(page, ["rotatedLost"]);
  assert.match(await rowMessage(FIRST.id), /古い鍵（sd_ag_Test••••）\u2060?はまだ使えます/);
  await begin(api({}, { write: "lost", after: withFirst({ ...ROTATED, previousPrefix: null, graceUntil: null, status: "active" }) }));
  await rotate(page, FIRST.id);
  await waitStates(page, ["rowError"]);
  assert.match(await rowMessage(FIRST.id), /古い鍵はもう止まっています/);

  // Revoked after all: that is what was asked for, so there is nothing to complain about.
  await begin(api({}, { write: "lost", after: withFirst({ ...FIRST, status: "revoked", revokedAt: NOW }) }));
  await revoke(page, FIRST.id);
  await tid(page, `agent-token-delete-${FIRST.id}`).waitFor();
  assert.equal(await tid(page, `agent-token-error-${FIRST.id}`).count(), 0);

  const reasons: Array<[number, string, RegExp]> = [
    [429, "token_limit", /64件まで.*「止める」.*「一覧から消す」/],
    [503, "store_write_failed", /書き込めず.*空き容量/],
    [409, "store_changed", /外から変更.*再起動/],
    [500, "internal", /サーバー側で問題/],
  ];
  for (const [status, code, says] of reasons) {
    await begin(refused(status, code));
    await submit(page);
    await waitStates(page, ["createError"]);
    assert.match(await text(page, "#agentTokensFormError"), says, code);
  }

  // No connection at all: unknown until the list can be read, and loading again repeats nothing.
  await begin(api({}, { write: "lost", load: "failAfterWrite" }));
  await submit(page);
  await waitStates(page, ["outcomeUnknown"]);
  assert.match(await text(page, "#agentTokensAlert"), /済んだか確認できません/);
  const asked = writes.length;
  use(api({ tokens: [CREATED, ...ROWS] }));
  await page.locator("#agentTokensRetry").click();
  await waitStates(page, ["createdLost"]);
  assert.equal(writes.length, asked);
  await close();
}

/** An uncopied token is not replaced, and one that hides itself says so. */
async function onlyCopy(): Promise<void> {
  const { page, use, writes, close } = await phone({ lang: "ja", ...SIZES[0]! });
  use(api());
  await openPanel(page);
  await clipboard(page, true);
  await submit(page);
  await waitStates(page, ["revealed"]);
  await rotate(page, FIRST.id);
  await waitStates(page, ["keepFirst"]);
  assert.equal(writes.length, 1, "no second token while the first is not copied");
  await page.locator("#agentTokensRevealCopy").click();
  await waitStates(page, ["copied"]);
  await tid(page, `agent-token-rotate-confirm-${FIRST.id}`).click();
  await tid(page, `agent-token-rotate-panel-${FIRST.id}`).waitFor({ state: "detached" });
  await waitStates(page, ["revealed"]);
  assert.equal(writes.length, 2, "copied: the next one may come");

  await fiveMinutesLater(page);
  await waitStates(page, ["secretHidden"]);
  assert.equal(await page.locator("#agentTokensReveal").isHidden(), true);
  assert.match(await text(page, "#agentTokensNotice"), /隠しました.*「作り直す」/);
  assert.equal((await page.locator("#settingsAgentTokens").evaluate((el) => el.outerHTML)).includes(SECRET), false);

  // Closing the settings with an uncopied token says so the next time.
  await submit(page);
  await waitStates(page, ["revealed"]);
  await page.locator("#settingsClose").click();
  await page.locator("#openSettings").click();
  await waitStates(page, ["secretHidden"]);
  await close();
}

/** The same characters as the server, and the reason when a name is refused. */
async function namesAllowed(): Promise<void> {
  const { page, use, writes, close } = await phone({ lang: "ja", ...SIZES[0]! });
  use(api());
  await openPanel(page);
  for (const bad of ["a/b", "..", "-start", "a..b"]) {
    await page.locator("#agentTokensAgentInput").fill(bad);
    await page.locator("#agentTokensCreateBtn").click();
    await waitStates(page, ["agentError"]);
    assert.match(await text(page, "#agentTokensFormError"), /使えるのは/, bad);
    assert.doesNotMatch(await text(page, "#agentTokensFormError"), /・/, "a dot between the words reads as one of the characters");
  }
  assert.equal(writes.length, 0);
  await page.locator("#agentTokensAgentInput").fill("カ\u3099イド");
  await page.locator("#agentTokensCreateBtn").click();
  await waitStates(page, ["revealed"]);
  assert.equal((writes[0]!.body as { agent: string }).agent, "ガイド", "one spelling (NFC)");
  await close();
}

/** Where every visible control and line of text is, from the top of the panel, in each theme. */
const places = async (page: Page): Promise<Array<Record<string, number[]>>> => {
  const all: Array<Record<string, number[]>> = [];
  for (const theme of THEMES) {
    await setTheme(page, theme);
    all.push(
      await page.evaluate(() => {
        const panel = document.getElementById("settingsAgentTokens")!;
        const from = panel.getBoundingClientRect();
        const out: Record<string, number[]> = {};
        [...panel.querySelectorAll<HTMLElement>("button, input, p:not([role=status]), article")]
          .filter((el) => el.offsetParent !== null)
          .forEach((el, i) => {
            const r = el.getBoundingClientRect();
            out[el.id || el.dataset.testid || `${el.tagName}-${i}`] = [r.left - from.left, r.top - from.top, r.width, r.height].map((n) => Math.round(n * 10) / 10);
          });
        return out;
      }),
    );
  }
  return all;
};

/** Taking the keyboard focus must not change the corners of a control that shows an edge or a fill, in any theme. */
async function cornersOnFocus(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[1]! });
  use(api());
  await openPanel(page);
  await page.keyboard.press("Tab"); // from here on a scripted focus counts as one of the keyboard
  let seen = 0;
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const { count, changed } = await page.evaluate(() => {
      const controls = [...document.querySelectorAll<HTMLElement>("#settingsAgentTokens :is(button, input, summary)")].filter((el) => el.offsetParent && !el.matches(":disabled"));
      const corners = (el: HTMLElement) => getComputedStyle(el).borderRadius;
      // The heading of the panel shows neither: only its focus ring has corners, those of the box around it.
      const drawn = (el: HTMLElement) => {
        const s = getComputedStyle(el);
        return parseFloat(s.borderTopWidth) > 0 || s.backgroundColor !== "rgba(0, 0, 0, 0)" || s.boxShadow !== "none";
      };
      const changed: string[] = [];
      let count = 0;
      for (const el of controls) {
        (document.activeElement as HTMLElement | null)?.blur();
        if (!drawn(el)) continue;
        const before = corners(el);
        el.focus({ preventScroll: true });
        if (!el.matches(":focus-visible")) continue;
        count++;
        if (corners(el) !== before) changed.push(`${el.id || el.className}: ${before} -> ${corners(el)}`);
      }
      return { count, changed };
    });
    assert.deepEqual(changed, [], `${theme.id} ${theme.mode}: corners change on focus`);
    seen += count;
  }
  assert.ok(seen >= THEMES.length * 20, `only ${seen} controls were focused`);
  await close();
}

/** Contrast of the waiting text on its button, dimming included, in each theme. */
const waitContrast = async (page: Page, button: string): Promise<Array<[theme: string, ratio: number]>> => {
  const out: Array<[string, number]> = [];
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const ratio = await page.evaluate((sel) => {
      const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const rgba = (v: string) => {
        c.clearRect(0, 0, 1, 1);
        c.fillStyle = v;
        c.fillRect(0, 0, 1, 1);
        const d = c.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };
      const over = (a: number[], b: number[], k: number) => [0, 1, 2].map((i) => a[i]! * a[3]! * k + b[i]! * (1 - a[3]! * k));
      const btn = document.querySelector<HTMLElement>(sel)!;
      let back = [0, 0, 0];
      const chain: HTMLElement[] = [];
      for (let e = btn.parentElement; e; e = e.parentElement) chain.unshift(e);
      for (const e of chain) back = over(rgba(getComputedStyle(e).backgroundColor), back, 1);
      const k = Number(getComputedStyle(btn).opacity);
      const face = over(rgba(getComputedStyle(btn).backgroundColor), back, k);
      const inner = over(rgba(getComputedStyle(btn).backgroundColor), back, 1);
      const textEl = btn.querySelector<HTMLElement>(".at-legacy-wait") ?? btn;
      const solid = over(rgba(getComputedStyle(textEl).color), inner, 1);
      const ink = solid.map((v, i) => v * k + back[i]! * (1 - k));
      const lum = (v: number[]) => {
        const [r, g, b] = v.map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const [a, b] = [lum(ink), lum(face)];
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }, button);
    out.push([`${theme.id}-${theme.mode}`, Math.round(ratio * 100) / 100]);
  }
  return out;
};

/** The pressed button says what it is doing, so does the screen reader, and nothing on the panel moves. */
async function saysItIsWorking(lang: "ja" | "en", size: { width: number; height: number }): Promise<void> {
  const { page, use, close } = await phone({ lang, ...size, holdRequestTimeout: true });
  const hang = api({}, { write: "hang" });
  const click = (selector: string) => (p: Page) => p.locator(selector).click();
  const id = (testid: string) => `[data-testid="${testid}"]`;
  const cases: Array<[what: string, api: Api, open: ((p: Page) => Promise<void>) | null, press: string, says: [ja: string, en: string]]> = [
    ["rotate", hang, click(id(`agent-token-rotate-${FIRST.id}`)), id(`agent-token-rotate-confirm-${FIRST.id}`), ["作り直しています…", "Replacing…"]],
    ["rotate in grace", hang, click(id(`agent-token-rotate-${GRACE.id}`)), id(`agent-token-rotate-confirm-${GRACE.id}`), ["作り直しています…", "Replacing…"]],
    ["revoke", hang, click(id(`agent-token-revoke-${FIRST.id}`)), id(`agent-token-revoke-confirm-${FIRST.id}`), ["止めています…", "Disabling…"]],
    ["remove", hang, null, id(`agent-token-delete-${REVOKED.id}`), ["消しています…", "Removing…"]],
    ["shared token", hang, null, "#agentTokensLegacyToggle", ["変更しています…", "Changing…"]],
    ["shared token, last way in", api({ tokens: [] }, { write: "hang" }), click("#agentTokensLegacyToggle"), "#agentTokensLegacyConfirmYes", ["オフにしています…", "Turning off…"]],
    ["create", hang, fillLongest, "#agentTokensCreateBtn", ["作っています…", "Creating…"]],
  ];
  for (const [what, next, open, button, says] of cases) {
    const want = says[lang === "ja" ? 0 : 1];
    const label = `${what} ${lang} ${size.width}`;
    use(next);
    await openPanel(page);
    await open?.(page);
    const before = await places(page);
    await page.locator(button).click();
    await page.waitForFunction((sel) => document.querySelector<HTMLButtonElement>(sel)?.disabled !== false, button);
    assert.ok((await page.locator(button).innerText()).includes(want), `${label}: the pressed button says "${want}", not "${await page.locator(button).innerText()}"`);
    await assertInView(page, button, label);
    const heard = page.locator("#agentTokensProgress");
    assert.equal(await heard.getAttribute("role"), "status", label);
    assert.equal(await heard.textContent(), want, `${label}: screen reader`);
    assert.deepEqual(await places(page), before, `${label}: something moved`);
    const faint = (await waitContrast(page, button)).filter(([, ratio]) => ratio < 4.5);
    assert.deepEqual(faint, [], `${label}: the waiting text is too faint to read`);
  }
  // Once the answer is there, nobody is told to wait any more.
  use(api());
  await openPanel(page);
  await revoke(page, FIRST.id);
  await tid(page, `agent-token-delete-${FIRST.id}`).waitFor();
  assert.equal(await page.locator("#agentTokensProgress").textContent(), "");
  await close();
}

/** The token cannot be copied by the button: the way on to the next one is said, and it works. */
async function copiedByHand(lang: "ja" | "en"): Promise<void> {
  const { page, use, writes, close } = await phone({ lang, ...SIZES[1]! });
  use(api());
  await openPanel(page);
  await clipboard(page, false);
  await submit(page);
  await waitStates(page, ["revealed"]);
  const message = page.locator("#agentTokensRevealMsg");
  const dismiss = lang === "ja" ? "「閉じて隠す」" : "“Hide key”";
  await page.locator("#agentTokensRevealCopy").click();
  await assertInView(page, "#agentTokensRevealMsg", "not copied");
  assert.ok((await message.innerText()).includes(dismiss), `not copied: ${await message.innerText()}`);
  assert.doesNotMatch(await message.innerText(), /選択済み|is selected/, "the selection is gone with the next tap");

  await page.locator("#agentTokensAgentInput").fill("Forge");
  await page.locator("#agentTokensCreateBtn").click();
  await expectFocus(page, "agentTokensReveal", "brought back to the first token");
  await assertInView(page, "#agentTokensRevealMsg", "the way on");
  await assertInView(page, "#agentTokensRevealDismiss", "the way on");
  const way = await message.innerText();
  assert.ok(way.includes(dismiss) && (lang === "ja" ? /次の鍵はまだ.*次の鍵へ進めます/ : /not been created yet.*to continue/).test(way), `the way on: ${way}`);
  assert.doesNotMatch(way, /選択済み|is selected/);
  assert.equal(writes.length, 1);

  await page.locator("#agentTokensRevealCopy").click();
  await page.waitForFunction((was) => document.getElementById("agentTokensRevealMsg")!.textContent !== was, way); // pressed again, answered again
  await page.locator("#agentTokensRevealDismiss").click();
  assert.equal(await page.locator("#agentTokensAgentInput").inputValue(), "Forge", "the next name is still there");
  await page.locator("#agentTokensCreateBtn").click();
  await page.locator("#agentTokensReveal").waitFor({ state: "visible" });
  assert.equal(writes.length, 2);
  await close();
}

/** Five minutes are over in the middle of something else. `anchors`: whether the browser holds the page still by itself (Safari does not). */
async function fiveMinutes(size: { width: number; height: number }, anchors: boolean): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...size });
  const at = `${size.width} anchors=${anchors}`;
  const top = (selector: string) => page.evaluate((sel) => document.querySelector(sel)!.getBoundingClientRect().top, selector);
  const begin = async () => {
    use(api());
    await openPanel(page);
    if (!anchors) await page.addStyleTag({ content: ".st-body { overflow-anchor: none !important }" });
    await submit(page);
    await waitStates(page, ["revealed"]);
  };
  const still = async (selector: string, was: number, label: string) => {
    await page.waitForTimeout(120);
    const now = await top(selector);
    assert.ok(Math.abs(now - was) <= 1, `${label} ${at}: moved by ${Math.round(now - was)}px`);
  };
  const cdp = await page.context().newCDPSession(page);

  for (const field of ["agentTokensAgentInput", "agentTokensLabelInput"]) {
    await begin();
    await page.locator(`#${field}`).focus();
    await page.evaluate((id) => {
      const seen = ((window as unknown as { __seen: string[] }).__seen = []) as string[];
      const el = document.getElementById(id)!;
      for (const type of ["blur", "compositionend"]) el.addEventListener(type, () => seen.push(type));
    }, field);
    await cdp.send("Input.imeSetComposition", { text: "けいり", selectionStart: 3, selectionEnd: 3 });
    // The note is typed with its field at the upper edge, so the notice above the form is out of sight.
    if (field === "agentTokensLabelInput") await page.locator(`#${field}`).evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
    const was = await top(`#${field}`);
    await fiveMinutesLater(page);
    await waitStates(page, ["secretHidden"]);
    await still(`#${field}`, was, `typing in ${field}`);
    assert.equal(await focused(page), field, `typing ${at}`);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen), [], `the kana conversion goes on ${at}`);
    await cdp.send("Input.insertText", { text: "経理" });
    assert.equal(await page.locator(`#${field}`).inputValue(), "経理", `the converted word arrives ${at}`);
  }

  // Nobody saw that notice: it is shown together with the next token.
  assert.ok((await inView(page, "#agentTokensNotice")).cut > 1, `the notice is out of sight ${at}`);
  await page.locator("#agentTokensAgentInput").fill("Forge");
  await page.locator("#agentTokensCreateBtn").click();
  await waitStates(page, ["revealed"]);
  await assertInView(page, "#agentTokensRevealCopy", `the next token ${at}`);
  await assertInView(page, "#agentTokensNotice", `the notice nobody saw ${at}`);

  // Reading the list, with the focus nowhere.
  await begin();
  await tid(page, `agent-token-item-${LAST.id}`).evaluate((el) => {
    (document.activeElement as HTMLElement).blur();
    el.scrollIntoView({ block: "center", behavior: "instant" });
  });
  const row = `[data-testid="agent-token-item-${LAST.id}"]`;
  const was = await top(row);
  await fiveMinutesLater(page);
  await waitStates(page, ["secretHidden"]);
  await still(row, was, "reading the list");

  // On the box itself: it is replaced by the notice.
  await begin();
  await page.locator("#agentTokensRevealCopy").focus();
  await fiveMinutesLater(page);
  await expectFocus(page, "agentTokensNotice", `on the box ${at}`);
  await assertInView(page, "#agentTokensNotice", `on the box ${at}`);
  await close();
}

/** The settings were closed on a token that had not been copied: opened again, they say so in view. */
async function saysSoWhenOpenedAgain(size: { width: number; height: number }, motion: boolean): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...size, motion });
  const at = `${size.width} motion=${motion}`;
  use(api());
  await openPanel(page);
  await submit(page);
  await waitStates(page, ["revealed"]);
  await page.locator("#settingsClose").click();
  await page.waitForFunction(() => document.getElementById("settingsBackdrop")?.hidden === true);
  await page.locator("#openSettings").click();
  await waitStates(page, ["secretHidden"]);
  await assertInView(page, "#agentTokensNotice", `opened again ${at}`);
  await expectFocus(page, "agentTokensNotice", `opened again ${at}`);
  await page.locator("#settingsClose").click();
  await page.waitForFunction(() => document.getElementById("settingsBackdrop")?.hidden === true);
  await expectFocus(page, "openSettings", `closed: back to where it was opened ${at}`);

  // Said once: the next time the settings open at the top, as always.
  await page.locator("#openSettings").click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.querySelector("#settingsSheet .st-body")!.scrollTop), 0, `third time ${at}`);
  await close();
}

/** The pressed button is gone because the token changed elsewhere: the focus goes to what is said about it. */
async function changedElsewhere(): Promise<void> {
  const { page, use, close } = await phone({ lang: "ja", ...SIZES[1]! });
  const begin = async (next: Api) => {
    use(next);
    await openPanel(page);
    await press(page, `agent-token-rotate-${FIRST.id}`);
    await press(page, `agent-token-rotate-confirm-${FIRST.id}`);
  };
  await begin(refused(404, "not_found", ROWS.slice(1)));
  await waitStates(page, ["tokenGone"]);
  await expectFocus(page, "agentTokensNotice", "removed elsewhere");
  await assertInView(page, "#agentTokensNotice", "removed elsewhere");

  await begin(refused(409, "token_changed", withFirst({ ...FIRST, tokenPrefix: "sd_ag_Next" })));
  await waitStates(page, ["rowError"]);
  await expectFocus(page, `agent-token-item-${FIRST.id}`, "rotated elsewhere");
  await assertInView(page, `[data-testid="agent-token-error-${FIRST.id}"]`, "rotated elsewhere");

  await begin(refused(409, "token_revoked", withFirst({ ...FIRST, status: "revoked", revokedAt: NOW })));
  await waitStates(page, ["rowError"]);
  await expectFocus(page, `agent-token-item-${FIRST.id}`, "revoked elsewhere");

  // The same after the connection was gone for a while.
  await begin(api({}, { write: "lost", load: "failAfterWrite" }));
  await waitStates(page, ["outcomeUnknown"]);
  use(api({ tokens: ROWS.slice(1) }));
  await press(page, "#agentTokensRetry");
  await waitStates(page, ["tokenGone"]);
  await expectFocus(page, "agentTokensNotice", "removed elsewhere, loaded again");
  await assertInView(page, "#agentTokensNotice", "removed elsewhere, loaded again");

  use(api({}, { write: "lost", after: [CREATED, ...ROWS] }));
  await openPanel(page);
  await fillLongest(page);
  await press(page, "#agentTokensCreateBtn");
  await waitStates(page, ["createdLost"]);
  await expectFocus(page, `agent-token-item-${CREATED.id}`, "created, answer lost");
  await assertInView(page, `[data-testid="agent-token-error-${CREATED.id}"]`, "created, answer lost");

  // Refused: the question about the shared token stays, with the reason under it.
  use(api({ tokens: [] }, { write: "fail" }));
  await openPanel(page);
  await press(page, "#agentTokensLegacyToggle");
  await press(page, "#agentTokensLegacyConfirmYes");
  await waitStates(page, ["legacyError", "legacyConfirm"]);
  await expectFocus(page, "agentTokensLegacyConfirmYes", "shared token: failed");
  await assertInView(page, "#agentTokensStatus", "shared token: failed");
  await close();
}

const P5: Record<string, () => Promise<unknown>> = { onlyTheWayOut, oneAtATime, noAnswer, saysWhenAndWhy, rotateRequests, afterFailure, onlyCopy, namesAllowed };
const P6: Record<string, () => Promise<unknown>> = {
  working: async () => {
    for (const size of SIZES) await Promise.all(LANGS.map((lang) => saysItIsWorking(lang, size)));
  },
  byHand: () => Promise.all(LANGS.map(copiedByHand)),
  fiveMinutes: () => Promise.all(SIZES.flatMap((size) => [true, false].map((anchors) => fiveMinutes(size, anchors)))),
  openedAgain: () => Promise.all(SIZES.flatMap((size) => [true, false].map((motion) => saysSoWhenOpenedAgain(size, motion)))),
  elsewhere: changedElsewhere,
};

/** Runs all of them and then fails with everything that went wrong. `PANEL_ONLY=a,b` picks some by name. */
async function runAll(checks: Record<string, () => Promise<unknown>>, together: boolean): Promise<void> {
  const only = process.env.PANEL_ONLY?.split(",");
  const failed: string[] = [];
  const run = async ([name, check]: [string, () => Promise<unknown>]) => {
    await check().catch((e: Error) => failed.push(`${name}: ${e.message}`));
  };
  const picked = Object.entries(checks).filter(([name]) => !only || only.includes(name));
  if (together) await Promise.all(picked.map(run));
  else for (const one of picked) await run(one);
  assert.deepEqual(failed, []);
}

/** `PANEL_PARTS=2,3` runs only those parts while working on them; the suite runs all six. */
const parts = new Set((process.env.PANEL_PARTS ?? "1,2,3,4,5,6").split(","));

try {
  if (parts.has("1")) {
    const from = Date.now();
    for (const size of SIZES) for (const lang of LANGS) await overflowMatrix(lang, size);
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
    await keyboardFocus();
    await cornersOnFocus();
    console.log("PASS P-4 keyboard focus");
  }

  if (parts.has("5")) {
    await runAll(P5, true);
    console.log("PASS P-5 shows only what is known; one change at a time; the only copy is kept");
  }
  if (parts.has("6")) {
    await runAll(P6, false);
    console.log("PASS P-6 waiting is said and moves nothing; what changed is in view and in focus");
  }
  assert.deepEqual(errors, [], "browser errors/dialogs");
  console.log("PASS agent-tokens-panel.e2e");
} finally {
  await browser.close();
  await live.server.stop(true);
  await demo.server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
