// Wave 3 live-feature E2E against an in-process Bun server with the real HTTP Inbox provider.
import "../isolate-data-dir";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { EXIT_WITH_PARENT, track } from "../fixtures/children";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, "tmp", "v2-refresh-shots");
const VIEWPORTS = [
  { width: 412, height: 915, label: "412x915" },
  { width: 390, height: 844, label: "390x844" },
  { width: 1280, height: 800, label: "1280x800" },
] as const;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function waitForCard(page: Page, id: string): Promise<void> {
  await page.waitForFunction((wanted) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === wanted, id, { timeout: 8000 });
}

async function gotoCard(page: Page, id: string): Promise<void> {
  for (let i = 0; i < 12; i++) {
    if ((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === id) return;
    await page.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click());
    await sleep(30);
  }
  await waitForCard(page, id);
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "swipedeck-wave3-"));
  const imagePath = join(tmp, "glossary.png");
  const audioPath = join(tmp, "sample.wav");
  const png = encodePng(8, 8, new Uint8Array(8 * 8 * 4).fill(210));
  writeFileSync(imagePath, png);
  // Minimal valid PCM/WAVE header; playback UI is tested without relying on audio output.
  const wav = Buffer.alloc(44 + 16000);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  writeFileSync(audioPath, wav);

  const inboxToken = "wave3-inbox-test-token".padEnd(43, "x");
  const { app, server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "inbox",
    inboxToken,
    inboxStorePath: null,
    historyStorePath: null,
    lexiconPath: join(tmp, "lexicon.md"),
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
  });
  const base = `http://127.0.0.1:${server.port}`;
  let browser: Browser | null = null;
  const created: Record<string, string> = {};

  const postAsk = async (label: string, ask: Record<string, unknown>): Promise<string> => {
    const response = await fetch(`${base}/api/inbox/asks`, {
      method: "POST",
      headers: { authorization: `Bearer ${inboxToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agent: "Wave3 Agent", options: [{ label: "Keep", reversible: true }, { label: "Change", reversible: true }], ...ask }),
    });
    const body = await response.json() as { cardId?: string; error?: string };
    expect(response.status === 201 && body.cardId, `create ${label}: ${body.error ?? response.status}`);
    created[label] = body.cardId!;
    return body.cardId!;
  };
  const screen = async (page: Page, name: string) => {
    const path = join(SHOTS, name);
    await page.screenshot({ path, animations: "disabled" });
    const bytes = await Bun.file(path).arrayBuffer();
    const view = new DataView(bytes);
    expect(view.getUint32(16, false) === (await page.evaluate(() => innerWidth)) * 2, `${name} is captured at @2x width`);
  };

  try {
    await postAsk("history-seed", { title: "History seed", question: "Record this answer." });
    await postAsk("code", {
      title: "Live code diff",
      decide: "Review this safe text-only diff",
      question: "Keep or change the patch?",
      expiresAt: Date.now() + 90_000,
      code: [{
        label: "unsafe-looking.diff",
        lang: "diff",
        content: `@@ -1 +1 @@\n- old value\n+ <script>window.injected=1</script>\n+ <img src=x onerror=alert(1)>\n+ ${"horizontal-scroll-line ".repeat(12)}`,
      }],
    });
    await postAsk("tall", {
      title: "Tall glossary card",
      question: "Review the attached glossary specimen.",
      media: [{ path: imagePath, name: "glossary.png" }],
      terms: Array.from({ length: 12 }, (_, i) => ({
        word: `Glossary-${String(i + 1).padStart(2, "0")}`,
        note: `Long glossary explanation that must stay visible inside a narrow card while the reader scrolls. `.repeat(2),
      })),
      context: `Details:\n${"A long supporting sentence to exercise vertical scrolling and preserve glossary terms. ".repeat(14)}`,
    });
    await postAsk("audio", {
      title: "Inline audio card",
      question: "Inspect this audio attachment.",
      media: [{ path: audioPath, name: "sample.wav" }],
    });

    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--disable-gpu"] });
    const context = await browser.newContext({
      viewport: VIEWPORTS[0],
      screen: VIEWPORTS[0],
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
    });
    await context.grantPermissions(["notifications"]);
    await context.addInitScript(() => {
      (window as unknown as { __badgeCalls: Array<string | number> }).__badgeCalls = [];
      Object.defineProperty(navigator, "setAppBadge", { configurable: true, value: (count: number) => {
        (window as unknown as { __badgeCalls: Array<string | number> }).__badgeCalls.push(count);
        return Promise.resolve();
      } });
      Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: () => {
        (window as unknown as { __badgeCalls: Array<string | number> }).__badgeCalls.push("clear");
        return Promise.resolve();
      } });
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    expect(await page.evaluate(() => (window as unknown as { __badgeCalls: Array<string | number> }).__badgeCalls.some((n) => n === 4)), "app badge reflects pending queue count");
    const initialId = created["history-seed"]!;
    await waitForCard(page, initialId);

    // Answer the seed card first so History is populated for the sheet and screenshots.
    await page.locator("[data-testid=card-confirm-btn]").evaluate((el) => (el as HTMLButtonElement).click());
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.locator("#sendNowBtn").evaluate((el) => (el as HTMLButtonElement).click());
    await waitForCard(page, created.code!);
    await page.waitForFunction(() => (window as unknown as { __badgeCalls: Array<string | number> }).__badgeCalls.at(-1) === 3);

    // Code/diff is safe DOM text; block 0 defaults open, toggles cleanly, and has flush right edges.
    const codeId = created.code!;
    const beforeCountdown = await page.textContent("[data-testid=card-countdown]");
    await expect(Boolean(beforeCountdown), "countdown rendered");
    await sleep(1150);
    expect((await page.textContent("[data-testid=card-countdown]")) !== beforeCountdown, "countdown ticks at one-second cadence");
    expect(await page.locator(".card-code-block").getAttribute("open") !== null, "code details defaults open");
    // Unselected structured option with only reversible:true must not echo duplicate 戻せる subline.
    expect(await page.locator("[data-testid=opt-left] .opt-compact").count() === 0, "unselected reversible-only option omits redundant 戻せる subline");
    await page.locator(".card-code-block summary").click();
    expect(await page.locator(".card-code-block").getAttribute("open") === null, "code details toggles closed");
    await page.locator(".card-code-block summary").click();
    expect(await page.locator(".card-code-block").getAttribute("open") !== null, "code details toggles back open");
    expect(await page.locator(".card-code-block script").count() === 0, "no injected script element");
    expect(await page.locator(".card-code-block img").count() === 0, "no injected image element");
    expect(await page.locator(".card-code-block .diff-add").count() >= 2, "diff additions are classified");
    const rightEdges = await page.evaluate(() => {
      const rows = [...document.querySelectorAll<HTMLElement>(".code-pre .code-line")];
      return rows.map((r) => Math.round(r.getBoundingClientRect().right));
    });
    expect(rightEdges.length >= 5 && new Set(rightEdges).size === 1, `diff rows share identical right edge (${JSON.stringify(rightEdges)})`);
    const codeText = await page.locator(".card-code-block code").textContent();
    expect(codeText?.includes("<script>window.injected=1</script>"), "hostile-looking payload remains text");
    const codePre = page.locator(".code-pre");
    const codePreBox = await codePre.boundingBox();
    expect(codePreBox, "code block has a scrollable viewport");
    const codeCdp = await context.newCDPSession(page);
    await codeCdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: codePreBox!.x + codePreBox!.width - 16, y: codePreBox!.y + 22, id: 2 }] });
    await codeCdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: codePreBox!.x + 25, y: codePreBox!.y + 22, id: 2 }] });
    await codeCdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(100);
    expect(await codePre.evaluate((el) => (el as HTMLElement).scrollLeft > 0), "horizontal touch scroll stays inside the code block");
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === codeId, "code horizontal scroll does not decide the card");
    await codeCdp.detach();
    await screen(page, "412x915-light-code-diff-countdown.png");

    // A real Inbox ask arrives while the deck is open. The active selection and saved memo survive sync.
    await page.locator("[data-testid=dock-comment-btn]").click();
    await page.locator("[data-testid=comment-input]").fill("Memo survives the SSE refresh.");
    await page.locator("[data-testid=note-save-btn]").click();
    await page.locator("[data-testid=opt-left]").click();
    const arrivalId = await postAsk("arrival", { title: "Arrived over SSE", question: "Did the queue refresh live?" });
    await waitForCard(page, codeId);
    await page.waitForFunction(() => document.querySelector("#qCount")?.textContent === "4");
    const refreshedQueue = await page.evaluate(async () => await (await fetch("/api/queue?mode=live")).json()) as { cards?: Array<{ id: string }> };
    expect(refreshedQueue.cards?.some((card) => card.id === arrivalId), "the SSE arrival is present in the refreshed live queue");
    expect((await page.getAttribute("[data-testid=opt-left]", "aria-selected")) === "true", "selected option survived SSE refresh");
    expect((await page.textContent("[data-testid=card-note]"))?.includes("Memo survives"), "typed memo survived SSE refresh");
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === codeId, "active card selection survived SSE refresh");

    // Simulate background/visible transitions within the undo window; hidden does not flush the queue.
    await page.locator("[data-testid=card-confirm-btn]").evaluate((el) => (el as HTMLButtonElement).click());
    await page.waitForSelector("#undoToast:not([hidden])");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await sleep(250);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const asks = await fetch(`${base}/api/inbox/asks?status=all`, { headers: { authorization: `Bearer ${inboxToken}` } }).then((r) => r.json()) as { asks: Array<{ cardId: string; status: string }> };
    expect(asks.asks.find((ask) => ask.cardId === codeId)?.status === "pending", "visibility return did not flush an 8-second undo");
    await page.locator("[data-testid=undo-btn]").click();
    await waitForCard(page, codeId);
    expect((await page.getAttribute("[data-testid=opt-left]", "aria-selected")) === "true", "undo retained the selected option");

    // Clarify uses the shared file + note capsule and the deck stays visible behind the scrim.
    await page.locator("[data-testid=open-clarify-btn]").click();
    await page.waitForSelector("#clarifyBackdrop:not([hidden])");
    expect(await page.locator("#clarifySheet .dr-composer > .dr-attach + #clarifyNote").isVisible(), "clarify has an integrated file and note input");
    expect(await page.locator("#clarifySheet :is(.voice-btn, .voice-status)").count() === 0, "clarify has no dictation controls");
    expect(await page.evaluate(() => getComputedStyle(document.getElementById("card")!).visibility !== "hidden"), "card deck stays visible behind Clarify scrim");
    await page.locator("#clarifyClose").click();
    await page.locator("[data-testid=open-settings-btn]").click();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    await page.waitForFunction(() => document.querySelector("#settingsInboxStatus")?.textContent === "有効");
    expect(await page.getAttribute("#settingsSseStatus", "data-status") === "connected", "Settings receives connected SSE state");
    const jaLangStyle = await page.evaluate(() => {
      const ja = document.querySelector<HTMLElement>("[data-lang-opt=ja]")!;
      const en = document.querySelector<HTMLElement>("[data-lang-opt=en]")!;
      return {
        jaChecked: ja.getAttribute("aria-checked"),
        enChecked: en.getAttribute("aria-checked"),
        jaBg: getComputedStyle(ja).backgroundColor,
        enBg: getComputedStyle(en).backgroundColor,
      };
    });
    expect(jaLangStyle.jaChecked === "true" && jaLangStyle.enChecked === "false", `JA active checked (${JSON.stringify(jaLangStyle)})`);
    expect(jaLangStyle.jaBg !== jaLangStyle.enBg && jaLangStyle.jaBg !== "rgba(0, 0, 0, 0)", `JA active pill has distinct fill (${JSON.stringify(jaLangStyle)})`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Settings has no horizontal overflow");
    await page.setViewportSize({ width: 320, height: 568 });
    const settingsBox = await page.locator("#settingsSheet").boundingBox();
    expect(settingsBox && settingsBox.x >= 0 && settingsBox.x + settingsBox.width <= 321, "Settings fits 320px width");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Settings has no 320px horizontal overflow");
    await page.setViewportSize({ width: 412, height: 915 });
    await page.locator("[data-testid=settings-notify-toggle]").click();
    expect(await page.getAttribute("[data-testid=settings-notify-toggle]", "aria-checked") === "true", "notification preference turns on after explicit click");
    await page.locator("[data-testid=settings-notify-toggle]").click();

    // Test Card reaches the Inbox and appears in the live queue without a manual refresh.
    await page.locator("[data-testid=settings-test-card]").click();
    await page.waitForFunction(() => document.querySelector<HTMLElement>("#settingsBackdrop")?.hidden === true);
    await page.waitForFunction(async () => {
      const r = await fetch("/api/queue?mode=live");
      const q = await r.json() as { cards?: Array<{ title: string }> };
      return q.cards?.some((card) => card.title.includes("Test card"));
    });
    expect((await page.locator("[data-testid=deck-card]").getAttribute("data-card-id")) === codeId, "background sync keeps the active card");

    // Locale switch translates card controls, dock undo, and live Settings rows, and survives reload.
    await page.locator("[data-testid=open-settings-btn]").click();
    await page.waitForFunction(() => document.querySelector("#settingsInboxStatus")?.textContent === "有効");
    await page.locator("[data-testid=lang-opt-en]").click();
    expect(await page.textContent("#settingsInboxStatus") === "Active", "open Settings inbox status updates live on EN switch");
    expect(await page.textContent("#settingsOrcaStatus") === "Not detected", "open Settings Orca status updates live on EN switch");
    const enLangStyle = await page.evaluate(() => {
      const ja = document.querySelector<HTMLElement>("[data-lang-opt=ja]")!;
      const en = document.querySelector<HTMLElement>("[data-lang-opt=en]")!;
      return { jaChecked: ja.getAttribute("aria-checked"), enChecked: en.getAttribute("aria-checked"), jaBg: getComputedStyle(ja).backgroundColor, enBg: getComputedStyle(en).backgroundColor };
    });
    expect(enLangStyle.enChecked === "true" && enLangStyle.jaChecked === "false" && enLangStyle.enBg !== enLangStyle.jaBg, `EN active pill fill (${JSON.stringify(enLangStyle)})`);
    expect(await page.locator("[data-testid=card-original-btn]").textContent() === "Original", "card action translated to English");
    expect((await page.locator("[data-testid=dock-chat-btn]").textContent())?.trim() === "Chat", "dock Chat button translated to English");
    expect((await page.locator("[data-testid=dock-comment-btn]").textContent())?.includes("Comment"), "dock label translated to English");
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    expect(await page.locator("html").getAttribute("lang") === "en", "locale persists across reload");
    expect(await page.locator("[data-testid=card-original-btn]").textContent() === "Original", "English card copy persists");
    expect((await page.locator("[data-testid=dock-chat-btn]").textContent())?.trim() === "Chat", "English dock Chat persists");
    expect(await page.locator(".card-code-block").getAttribute("open") !== null, "code diff block stays expanded in English main card");
    expect(await page.locator("[data-testid=opt-left] .opt-compact").count() === 0, "English unselected reversible-only option has no Japanese 戻せる subline");
    await screen(page, "412x915-en-main-card.png");

    // Answer-history sheet can open from Settings; then test Font Size Scale & MCP Guide in Settings.
    await page.locator("[data-testid=open-settings-btn]").click();
    await page.locator("[data-testid=lang-opt-ja]").click();

    // Feature A: 4-step font size scale (sm < md < lg < xl), active aria-pressed, persistence, no horizontal overflow, and overflow fit at xl.
    const fontMetrics: Record<string, { attr: string | null; pressed: string | null; headline: number; opt: number }> = {};
    for (const scale of ["sm", "md", "lg", "xl"] as const) {
      await page.locator(`[data-font-scale-opt=${scale}]`).click();
      await sleep(80);
      fontMetrics[scale] = await page.evaluate((s) => {
        const btn = document.querySelector<HTMLElement>(`[data-font-scale-opt="${s}"]`)!;
        const headline = parseFloat(getComputedStyle(document.querySelector(".l1-decide")!).fontSize);
        const opt = parseFloat(getComputedStyle(document.querySelector(".opt-label")!).fontSize);
        return {
          attr: document.documentElement.getAttribute("data-font-scale"),
          pressed: btn.getAttribute("aria-pressed"),
          headline,
          opt,
        };
      }, scale);
      expect(fontMetrics[scale]!.attr === scale, `html[data-font-scale] is ${scale} (${JSON.stringify(fontMetrics[scale])})`);
      expect(fontMetrics[scale]!.pressed === "true", `fontScale ${scale} button has aria-pressed=true`);
    }
    expect(
      fontMetrics.sm!.headline < fontMetrics.md!.headline &&
      fontMetrics.md!.headline < fontMetrics.lg!.headline &&
      fontMetrics.lg!.headline < fontMetrics.xl!.headline,
      `.l1-decide fontSize strictly increases sm < md < lg < xl (${JSON.stringify(fontMetrics)})`,
    );
    expect(
      fontMetrics.sm!.opt < fontMetrics.md!.opt &&
      fontMetrics.md!.opt < fontMetrics.lg!.opt &&
      fontMetrics.lg!.opt < fontMetrics.xl!.opt,
      `.opt-label fontSize strictly increases sm < md < lg < xl (${JSON.stringify(fontMetrics)})`,
    );
    await page.locator("#settingsClose").click();
    // Check horizontal overflow at 390x844 and 412x915 while at xl, and verify reload persistence.
    for (const vp of [{ width: 390, height: 844 }, { width: 412, height: 915 }]) {
      await page.setViewportSize(vp);
      await sleep(60);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `fontScale=xl has no horizontal overflow at ${vp.width}x${vp.height}`);
    }
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-font-scale")) === "xl", "fontScale=xl persists across reload");
    // Tall card at xl cleanly enters overflow scroll mode when space is tight (e.g. 390x844 with tall content / 320x568) without breaking confirm button reachability.
    await gotoCard(page, created.tall!);
    await page.setViewportSize({ width: 320, height: 568 });
    await sleep(80);
    const xlOverflow = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>("[data-testid=deck-card]")!;
      const scroll = card.querySelector<HTMLElement>(".card-scroll")!;
      return { overflow: card.dataset.overflow, density: card.dataset.density, scrollH: scroll.scrollHeight, clientH: scroll.clientHeight };
    });
    expect(xlOverflow.overflow === "true", `tall card enters overflow scroll mode at fontScale=xl (${JSON.stringify(xlOverflow)})`);
    const xlConfirmBox = await page.locator("[data-testid=card-confirm-btn]").boundingBox();
    expect(xlConfirmBox && xlConfirmBox.height >= 34 && xlConfirmBox.y + xlConfirmBox.height <= 568, `confirm button stays reachable at xl (${JSON.stringify(xlConfirmBox)})`);
    await page.setViewportSize({ width: 412, height: 915 });

    // Feature B: Collapsible MCP Connection Guide inside Settings + copy buttons + live JA/EN switch + 1280x800 & 320x568 scroll reachability.
    await page.locator("[data-testid=open-settings-btn]").click();
    await page.waitForSelector("#settingsBackdrop:not([hidden])");
    expect(await page.locator("#settingsMcpGuide").getAttribute("open") === null, "#settingsMcpGuide is collapsed by default");
    await page.locator("[data-testid=settings-mcp-guide-summary]").click();
    expect(await page.locator("#settingsMcpGuide").getAttribute("open") !== null, "#settingsMcpGuide expands on click");
    const mcpContent = await page.evaluate(() => ({
      endpoint: document.getElementById("mcpEndpointValue")?.textContent ?? "",
      doctor: document.getElementById("mcpDoctorCmd")?.textContent ?? "",
      json: document.getElementById("mcpHttpJson")?.textContent ?? "",
      origin: window.location.origin,
    }));
    expect(mcpContent.endpoint === `${mcpContent.origin}/mcp`, `MCP endpoint matches origin/mcp (${mcpContent.endpoint})`);
    expect(mcpContent.doctor === "bun src/cli.ts doctor", `MCP doctor cmd rendered (${mcpContent.doctor})`);
    expect(mcpContent.json.includes("<TOKEN_FROM_SWIPEDUCK_DATA_DIR/inbox-token>"), `MCP JSON snippet shows token placeholder (${mcpContent.json})`);
    expect(JSON.parse(mcpContent.json).url === `${mcpContent.origin}/mcp`, "MCP JSON snippet is valid JSON with origin/mcp");
    // Click copy buttons -> コピーしました in JA, then live-switch to EN -> Copied and localized labels.
    await page.locator("[data-testid=mcp-copy-endpoint]").click();
    await page.waitForFunction(() => document.querySelector("[data-testid=mcp-copy-endpoint]")?.getAttribute("data-copied") === "true" && document.getElementById("copyToast")?.textContent === "コピーしました");
    await page.locator("[data-testid=lang-opt-en]").click();
    expect(await page.textContent("[data-testid=settings-mcp-guide-summary] .mcp-guide-title") === "Connect AI agents (MCP)", "MCP guide summary translates live to EN");
    expect(await page.textContent("[data-testid=font-scale-xl]") === "XL", "font scale buttons translate live to EN");
    expect(await page.getAttribute("[data-testid=mcp-copy-endpoint]", "aria-label") === `Copy ${await page.textContent(".mcp-guide-label[data-i18n='settings.mcpEndpointLabel']")}`, "the copy button's name translates live to EN");
    await page.locator("[data-testid=mcp-copy-json]").click();
    await page.waitForFunction(() => document.querySelector("[data-testid=mcp-copy-json]")?.getAttribute("data-copied") === "true" && document.getElementById("copyToast")?.textContent === "Copied");
    // Expanded Settings sheet reaches the bottom cleanly via scroll at 1280x800 and 320x568 with zero horizontal overflow.
    for (const vp of [{ width: 1280, height: 800 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(vp);
      await sleep(80);
      await page.locator("[data-testid=mcp-http-json]").scrollIntoViewIfNeeded();
      const mcpLay = await page.evaluate(() => {
        const sheet = document.getElementById("settingsSheet")!;
        const body = sheet.querySelector<HTMLElement>(".st-body")!;
        const jsonBox = document.getElementById("mcpHttpJson")!.getBoundingClientRect();
        const sheetBox = sheet.getBoundingClientRect();
        return {
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          sheetOverflow: sheet.scrollWidth - sheet.clientWidth,
          bodyOverflow: body.scrollWidth - body.clientWidth,
          jsonVisible: jsonBox.height > 0 && jsonBox.bottom <= sheetBox.bottom + 2,
        };
      });
      expect(mcpLay.docOverflow <= 0 && mcpLay.sheetOverflow <= 0 && mcpLay.bodyOverflow <= 0, `expanded MCP guide has zero horizontal overflow at ${vp.width}x${vp.height} (${JSON.stringify(mcpLay)})`);
      expect(mcpLay.jsonVisible, `expanded MCP JSON is reachable via scroll at ${vp.width}x${vp.height} (${JSON.stringify(mcpLay)})`);
    }
    // Reset to default fontScale=md, collapsed MCP guide, JA locale, and 412x915 before continuing.
    await page.setViewportSize({ width: 412, height: 915 });
    await page.locator("[data-testid=settings-mcp-guide-summary]").click();
    await page.locator("[data-font-scale-opt=md]").click();
    await page.locator("[data-testid=lang-opt-ja]").click();

    await page.locator("[data-testid=settings-open-history]").click();
    await page.waitForSelector("#historyBackdrop:not([hidden])");
    await page.waitForSelector("#historyList .hist-row");
    await page.locator("#historyClose").click();
    expect(await page.locator("#settingsSheet").isVisible(), "History returns to Settings when opened from there");
    await page.locator("#settingsClose").click();
    await gotoCard(page, codeId);

    const testCard = async (id: string) => gotoCard(page, id);
    // At 320×568, the tall specimen keeps its glossary scrollable and still opens the single image.
    await page.setViewportSize({ width: 320, height: 568 });
    await testCard(created.tall!);
    // Long glossaries start collapsed so all directions remain swipeable.
    const glossaryToggle = page.locator("#card .terms-toggle");
    if (await glossaryToggle.getAttribute("aria-expanded") === "false") await glossaryToggle.tap();
    await page.waitForSelector("#card [data-testid=card-terms]:visible");
    expect(await page.locator("#card [data-testid=card-terms] .term").count() === 12, "all twelve definitions are available");
    expect(await page.getAttribute("[data-testid=deck-card]", "data-overflow") === "true", "tall card enters constrained overflow mode at 320×568");
    await page.locator("#card [data-testid=card-media]").scrollIntoViewIfNeeded();
    await page.locator("[data-testid=card-media]").click();
    await page.waitForSelector("#fs:not([hidden])");
    await page.locator("[data-testid=fs-close-btn]").click();
    const overflowCdp = await context.newCDPSession(page);
    const overflowImage = await page.locator("[data-testid=card-media]").boundingBox();
    expect(overflowImage, "overflow card image is visible");
    await overflowCdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: overflowImage!.x + overflowImage!.width / 2, y: overflowImage!.y + overflowImage!.height / 2, id: 3 }] });
    await overflowCdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: overflowImage!.x + overflowImage!.width / 2 - 150, y: overflowImage!.y + overflowImage!.height / 2, id: 3 }] });
    await overflowCdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForFunction((wanted) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") !== wanted, created.tall);
    await page.locator("[data-testid=undo-btn]").click();
    await waitForCard(page, created.tall!);
    await overflowCdp.detach();
    await page.setViewportSize({ width: 412, height: 915 });
    for (const mode of ["light", "dark"] as const) {
      await page.evaluate((m) => (window as unknown as { swipedeckPrefs?: { set: (v: { mode: string }) => void } }).swipedeckPrefs?.set({ mode: m }), mode);
      await sleep(120);
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        const prefix = `${viewport.label}-${mode}`;
        await testCard(codeId);
        expect(await page.locator(".card-code-block").getAttribute("open") !== null, `${prefix}: code diff block stays open`);
        await screen(page, `${prefix}-code-diff-countdown.png`);
        await testCard(created.audio!);
        expect(await page.locator("[data-testid=card-audio-toggle-0]").count() === 1, "single audio has inline play/pause");
        expect(await page.locator("[data-testid=card-media-open-0]").count() === 1, "single audio has expand control");
        await page.locator("[data-testid=card-audio-toggle-0]").click();
        await page.waitForFunction(() => document.querySelector("[data-testid=card-audio-toggle-0]")?.getAttribute("aria-pressed") === "true");
        await page.locator("[data-testid=card-audio-toggle-0]").click();
        await page.waitForFunction(() => document.querySelector("[data-testid=card-audio-toggle-0]")?.getAttribute("aria-pressed") === "false");
        await screen(page, `${prefix}-single-audio.png`);
        await testCard(created.tall!);
        expect(await page.locator("[data-testid=card-terms] .term").count() >= 4, "glossary terms remain in the tall card");
        await screen(page, `${prefix}-tall-glossary.png`);
        await page.locator("[data-testid=open-clarify-btn]").click();
        await page.waitForSelector("#clarifyBackdrop:not([hidden])");
        expect(await page.evaluate(() => getComputedStyle(document.getElementById("card")!).visibility !== "hidden"), `${prefix}: card visible behind Clarify scrim`);
        await screen(page, `${prefix}-clarify-voice.png`);
        await page.locator("#clarifyClose").click();
        await page.locator("[data-testid=open-settings-btn]").click();
        await page.waitForSelector("#settingsBackdrop:not([hidden])");
        if (viewport.label === "1280x800") {
          await page.waitForFunction(() => Math.round(document.getElementById("settingsSheet")!.getBoundingClientRect().bottom) <= window.innerHeight + 1, undefined, { timeout: 3000 });
          const layout = await page.evaluate(() => {
            const hist = document.getElementById("settingsOpenHistory")!.getBoundingClientRect();
            const lex = document.getElementById("settingsOpenLexicon")!.getBoundingClientRect();
            const sheet = document.getElementById("settingsSheet")!.getBoundingClientRect();
            const body = document.querySelector<HTMLElement>("#settingsSheet .st-body")!;
            return { histH: Math.round(hist.height), lexH: Math.round(lex.height), lexBottom: Math.round(lex.bottom), sheetBottom: Math.round(sheet.bottom), scrollHeight: body.scrollHeight, clientHeight: body.clientHeight };
          });
          expect(layout.histH >= 32 && layout.lexH >= 32, `${prefix}: settings rows are uncrushed (${JSON.stringify(layout)})`);
          expect(layout.lexBottom <= Math.min(viewport.height, layout.sheetBottom) - 12, `${prefix}: lexicon row is unclipped with breathing room at 1280x800 (${JSON.stringify(layout)})`);
        }
        await screen(page, `${prefix}-settings.png`);
        await page.locator("#settingsClose").click();
        await page.locator("[data-testid=open-settings-btn]").click();
        await page.locator("[data-testid=settings-open-history]").click();
        await page.waitForSelector("#historyBackdrop:not([hidden])");
        await page.waitForSelector("#historyList .hist-row");
        expect(await page.evaluate(() => getComputedStyle(document.getElementById("card")!).visibility !== "hidden"), `${prefix}: card visible behind History scrim`);
        await screen(page, `${prefix}-history.png`);
        await page.locator("#historyClose").click();
        await page.locator("#settingsClose").click();
      }
    }

    // Single image tap opens the fullscreen viewer; a horizontal swipe on the tall overflow card still decides.
    await testCard(created.tall!);
    await page.locator("[data-testid=card-media]").click();
    await page.waitForSelector("#fs:not([hidden])");
    expect(await page.locator("#fsFrame img").count() === 1, "single attached image opens in fullscreen");
    const owner = page.locator("#fsHudTop img.bot-av");
    expect(await owner.count() === 1 && await owner.isVisible(), "fullscreen identifies the agent separately from the attachment");
    expect(await owner.getAttribute("data-bot") === await page.locator("#card .bot-av-card").getAttribute("data-bot"), "fullscreen sender matches the card");
    expect(await page.locator("#fs img").count() === 2, "only the attachment and its sender are mounted");
    await page.locator("[data-testid=fs-close-btn]").click();
    expect((await page.getAttribute("[data-testid=deck-card]", "data-card-id")) === created.tall, "fullscreen close leaves card selected");
    const cdp = await context.newCDPSession(page);
    const imageBox = await page.locator("[data-testid=card-media]").boundingBox();
    expect(imageBox, "tall card image has a visible hit target");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: imageBox!.x + imageBox!.width / 2, y: imageBox!.y + imageBox!.height / 2, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: imageBox!.x + imageBox!.width / 2 - 150, y: imageBox!.y + imageBox!.height / 2, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForFunction((wanted) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") !== wanted, created.tall);
    await page.locator("[data-testid=undo-btn]").click();
    await waitForCard(page, created.tall!);

    // Queue Zero exposes History directly; settle remaining Inbox asks through the real API.
    while (Number(await page.textContent("#qCount")) > 0) {
      const previousCount = Number(await page.textContent("#qCount"));
      const response = await page.evaluate(async () => {
        const queue = await (await fetch("/api/queue?mode=live")).json() as { cards: Array<{ id: string; botName: string; itemNumber: number }> };
        const cardId = document.querySelector<HTMLElement>("[data-testid=deck-card]")?.dataset.cardId;
        const card = queue.cards.find((item) => item.id === cardId);
        if (!card) return { status: 0 };
        const token = document.querySelector<HTMLMetaElement>('meta[name="swipedeck-token"]')?.content ?? "";
        const r = await fetch("/api/decide", {
          method: "POST",
          headers: { "content-type": "application/json", "X-SwipeDeck-Token": token },
          body: JSON.stringify({ cardId: card.id, botName: card.botName, itemNumber: card.itemNumber, mode: "live", confirmLive: true, direction: "right" }),
        });
        return { status: r.status };
      });
      expect(response.status === 200, `answer endpoint accepted current card (${response.status})`);
      await page.waitForFunction((n) => Number(document.querySelector("#qCount")?.textContent) < n, previousCount, { timeout: 8000 });
    }
    await page.waitForSelector("#queueZero:not([hidden])");
    await page.waitForFunction(() => (window as unknown as { __badgeCalls: Array<string | number> }).__badgeCalls.at(-1) === "clear");
    await page.locator("[data-testid=qz-history-btn]").click();
    await page.waitForSelector("#historyBackdrop:not([hidden])");
    await page.waitForFunction(() => document.querySelectorAll("#historyList .hist-row").length > 0);
    expect(await page.locator("#historyList .hist-row").count() > 0, "Queue Zero opens populated answer history");
    await page.locator("#historyClose").click();

    expect(pageErrors.length === 0, `browser errors: ${pageErrors.join("; ")}`);
    await context.close();
    console.log(`Wave 3 feature E2E passed; screenshots: ${SHOTS}`);
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

// The cross-item misdelivery regression (target lock) runs as part of this suite.
/** The misdelivery target-lock regression, in its own process (own server + browser). */
export async function runTargetLock(): Promise<void> {
  // Each follow-up suite runs in its own process (its own server + browser).
  for (const [file, name] of [
    ["target-lock.e2e.ts", "target-lock"],
    ["scotoma-fixes.e2e.ts", "scotoma-fixes"],
  ] as const) {
    const proc = track(Bun.spawn([process.execPath, ...EXIT_WITH_PARENT, join(import.meta.dir, file), ...process.argv.slice(2)], { stdout: "inherit", stderr: "inherit" }));
    const code = await proc.exited;
    if (code !== 0) throw new Error(`${name} E2E failed (exit ${code})`);
  }
}

if (import.meta.main) {
  main()
    .then(() => (process.exitCode ? undefined : runTargetLock()))
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
