// Question gate end to end: real browser + real server + the real MCP handler. Synthetic questions only.
//   G1  ask_owner with a look question and no picture comes back as sent_back; the phone stays empty.
//   G2  the same question with a screenshot attached reaches the phone, without a notice.
//   G3  an agent that asks again unchanged gets through once, with the quiet notice (light + dark shots).
//   G4  Settings shows the switch and the count; switching it off lets a bare question through as is.
// Captures @2x shots into .jade/question-gate-shots/ (untracked).
// Runs standalone (`bun tests/e2e/question-gate.e2e.ts`) and inside `bun run test:e2e`.

import "../isolate-data-dir";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { createMcpHandler } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "question-gate-shots");
const TOKEN = "gate-e2e-inbox-token-".padEnd(48, "g");

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
    Bun.which("chrome"),
  ];
  const found = candidates.find((c) => c && existsSync(c));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function setMode(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => {
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "smoke", mode: m });
  }, mode);
  await Bun.sleep(400);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg");
    if (msg) msg.hidden = true;
  });
  await page.screenshot({ path: join(SHOTS, name), animations: "disabled" });
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-gate-e2e-")));
mkdirSync(SHOTS, { recursive: true });
const picture = join(tmp, "two-colour-schemes.png");
writeFileSync(
  picture,
  encodePng(480, 270, (() => {
    const px = new Uint8Array(480 * 270 * 4);
    for (let y = 0; y < 270; y++) {
      for (let x = 0; x < 480; x++) px.set(x < 240 ? [64, 104, 196, 255] : [70, 148, 112, 255], (y * 480 + x) * 4);
    }
    return px;
  })()),
);

const { server, app } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  inboxToken: TOKEN,
  liveEnabled: true,
  questionGateEnabled: true,
  runner: async () => {
    throw new Error("the Orca CLI must not run in this test");
  },
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  allowedHosts: buildAllowedHosts(""),
  lexiconPath: join(tmp, "LEXICON.md"),
  historyStorePath: null,
  inboxStorePath: null,
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});
const base = `http://127.0.0.1:${server.port}`;
const mcp = createMcpHandler({ baseUrl: base, readToken: () => TOKEN, version: "e2e" });
let rpcId = 0;
async function askOwner(args: Record<string, unknown>) {
  const res = (await mcp.handle({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "ask_owner", arguments: { ...args, wait: false } } })) as {
    result: { isError: boolean; content: Array<{ text: string }>; structuredContent: Record<string, any> };
  };
  return res.result;
}
async function cancelAll(): Promise<void> {
  const headers = { authorization: `Bearer ${TOKEN}` };
  const list = (await (await fetch(`${base}/api/inbox/asks?status=pending`, { headers })).json()) as { asks: Array<{ id: string }> };
  for (const ask of list.asks) await fetch(`${base}/api/inbox/asks/${ask.id}`, { method: "DELETE", headers });
}

const look = {
  agent: "DemoAgent",
  session: "landing",
  title: "トップページの配色",
  question: "トップページの配色はどれにしますか?",
  options: [
    { label: "青", detail: "落ち着いた印象。作業は10分" },
    { label: "緑", detail: "やわらかい印象。作業は10分" },
  ],
  recommended: 0,
};

let browser: Browser | null = null;
try {
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "ja-JP", hasTouch: true, isMobile: true, serviceWorkers: "block" });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "load" });

  // G1
  const first = await askOwner(look);
  expect(first.isError === true, "G1: the incomplete question is flagged as an error");
  expect(first.structuredContent.status === "sent_back", "G1: status is sent_back");
  expect(JSON.stringify(first.structuredContent.gate?.rules) === '["visual_without_media"]', "G1: the visual rule is named");
  expect(first.content[0]!.text.includes("画像（スクリーンショット）や動画を付けて出し直して"), "G1: the fix is spelled out");
  expect(app.inbox!.pendingCount === 0, "G1: no card was created");
  await Bun.sleep(1200);
  expect((await page.locator('[data-testid="card-title"]').count()) === 0, "G1: nothing reaches the phone");
  console.log("  ✓ G1 look question without a picture is sent back over MCP");

  // G2
  const fixed = await askOwner({ ...look, media: [{ path: picture }] });
  expect(fixed.isError === false, "G2: the fixed question is accepted");
  await page.locator('[data-testid="card-title"]', { hasText: "トップページの配色" }).first().waitFor({ timeout: 10_000 });
  expect((await page.locator('[data-testid="gate-note"]').count()) === 0, "G2: no notice on a complete question");
  console.log("  ✓ G2 the same question with a screenshot reaches the phone");

  // G3
  await cancelAll();
  await page.locator('[data-testid="card-title"]:visible').waitFor({ state: "detached", timeout: 10_000 });
  const again = { ...look, session: "settings", title: "設定ページの配色", question: "設定ページの配色はどれにしますか?" };
  expect((await askOwner(again)).structuredContent.status === "sent_back", "G3: first try is sent back");
  expect((await askOwner(again)).isError === false, "G3: second try is let through");
  const note = page.locator('[data-testid="gate-note"]:visible').first();
  await note.waitFor({ timeout: 10_000 });
  expect((await note.textContent()) === "抜けがあるかもしれません（画像なし）", "G3: the notice says what is missing");
  expect(await note.isVisible(), "G3: the notice is visible");
  await setMode(page, "light");
  await shot(page, "notice-light.png");
  await setMode(page, "dark");
  await shot(page, "notice-dark.png");
  await setMode(page, "light");
  console.log("  ✓ G3 asked again unchanged: shown once with the quiet notice");

  // G4
  await cancelAll();
  await page.locator("#openSettings").click();
  const row = page.locator('[data-testid="settings-question-gate"]');
  await row.waitFor({ timeout: 10_000 });
  await row.scrollIntoViewIfNeeded();
  expect((await row.getAttribute("aria-checked")) === "true", "G4: the gate is on by default");
  expect((await row.textContent())!.includes("これまでに 2 件をエージェントへ戻しました"), "G4: the count is shown");
  await shot(page, "settings-on.png");
  await row.click();
  await page.locator('[data-testid="settings-question-gate"][aria-checked="false"]').waitFor({ timeout: 10_000 });
  expect(app.questionGate.enabled === false, "G4: the server switched off");
  const bare = await askOwner({ agent: "DemoAgent", title: "Storage", question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }] });
  expect(bare.isError === false, "G4: off lets a bare question through");
  expect(Number(app.inbox!.pendingCount) === 1, "G4: the card exists");
  console.log("  ✓ G4 the settings switch turns the gate off");
  console.log("question-gate e2e: all passed");
} finally {
  await browser?.close();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
