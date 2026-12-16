// "If no reply" (U2 #421) end to end: real browser + real server + the real MCP handler. Synthetic questions only.
//   T1  a card with onTimeout shows one line right under the decision: what happens and when, with the
//       countdown on that line (not beside the agent name). Fits a 390px phone.
//   T2  a card without onTimeout looks as it always did: the countdown beside the agent name, no line.
//   T3  a recommended option that cannot be undone: the line says the card stops instead.
//   T4  past the deadline the card leaves the deck by itself and the agent reads reason "expired".
//   T5  standard light, standard dark and terminal at 390px: the line is there and inherits the theme.
// Captures @2x shots into .jade/u2-shots/ (untracked).
// Runs standalone (`bun tests/e2e/on-timeout.e2e.ts`).

import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createMcpHandler } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "u2-shots");
const TOKEN = "u2-e2e-inbox-token-".padEnd(48, "u");
const PHONE = { width: 390, height: 844 };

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
  if (!found) throw new Error("Chrome/Chromium executable not found; set SWIPEDECK_CHROME.");
  return found;
}

function expect(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg");
    if (msg) msg.hidden = true;
  });
  await page.screenshot({ path: join(SHOTS, name), animations: "disabled" });
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-u2-e2e-")));
mkdirSync(SHOTS, { recursive: true });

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
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const mcp = createMcpHandler({ baseUrl: base, readToken: () => TOKEN, version: "e2e" });
let rpcId = 0;

async function mcpCall(name: string, args: Record<string, unknown>) {
  const res = (await mcp.handle({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } })) as {
    result: { isError: boolean; content: Array<{ text: string }>; structuredContent: Record<string, any> };
  };
  return res.result;
}
async function postAsk(body: Record<string, unknown>) {
  const res = await fetch(`${base}/api/inbox/asks`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
async function cancelAll(page: Page): Promise<void> {
  const list = (await (await fetch(`${base}/api/inbox/asks?status=pending`, { headers })).json()) as { asks: Array<{ id: string }> };
  for (const ask of list.asks) await fetch(`${base}/api/inbox/asks/${ask.id}`, { method: "DELETE", headers });
  await page.locator('#card [data-testid="card-title"]:visible').waitFor({ state: "detached", timeout: 10_000 });
}
async function waitCard(page: Page, title: string): Promise<void> {
  await page.locator('#card [data-testid="card-title"]', { hasText: title }).waitFor({ timeout: 10_000 });
  await Bun.sleep(500);
}

interface LineProbe {
  text: string;
  key: string;
  value: string;
  at: string;
  countdownInLine: boolean;
  headerCountdowns: number;
  rightAfterDecide: boolean;
  /** Right edge of the line minus the right edge of the card (negative = inside). */
  spill: number;
  pageOverflowX: number;
  color: string;
}
function probeLine(page: Page): Promise<LineProbe | null> {
  return page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('#card [data-testid="card-on-timeout"]');
    if (!line) return null;
    const card = document.getElementById("card")!;
    const decide = document.querySelector('#card [data-testid="card-decide"]');
    return {
      text: line.textContent!,
      key: line.querySelector(".tl-k")!.textContent!,
      value: line.querySelector(".tl-v")!.textContent!,
      at: line.querySelector(".tl-at")!.textContent!,
      countdownInLine: !!line.querySelector('[data-testid="card-countdown"]'),
      headerCountdowns: document.querySelectorAll('#card .card-head [data-testid="card-countdown"]').length,
      rightAfterDecide: !!decide && decide.nextElementSibling === line,
      spill: Math.max(...[...line.querySelectorAll<HTMLElement>("*")].map((n) => n.getBoundingClientRect().right), line.getBoundingClientRect().right) - card.getBoundingClientRect().right,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      color: getComputedStyle(line.querySelector(".tl-v")!).color,
    };
  });
}

const weekly = {
  agent: "DemoAgent",
  session: "newsletter",
  title: "週報の送り方",
  decide: "週報を、毎週月曜の朝に送るか、金曜の夕方に送るか",
  question: "週報はいつ送りますか?",
  options: [
    { label: "月曜の朝", change: "読む人の受信箱に、月曜 8 時に届く", pros: "週の予定に使える", cons: "先週の話に見える", effort: "設定 5 分" },
    { label: "金曜の夕方", change: "読む人の受信箱に、金曜 17 時に届く", pros: "記憶が新しい", cons: "週末に埋もれやすい", effort: "設定 5 分" },
  ],
  recommended: 0,
};

let browser: Browser | null = null;
try {
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, locale: "ja-JP", hasTouch: true, isMobile: true, serviceWorkers: "block", reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "load" });

  // T1
  const deadline = Date.now() + 2 * 3600_000;
  const created = await postAsk({ ...weekly, expiresAt: deadline, onTimeout: "recommended" });
  expect(created.status === 201, `T1: accepted (got ${created.status} ${JSON.stringify(created.body)})`);
  expect(JSON.stringify(created.body.warnings) === "[]", "T1: no warning");
  await waitCard(page, "週報の送り方");
  let line = await probeLine(page);
  expect(line, "T1: the line is on the card");
  expect(line.key === "返事がなければ", `T1: key (got ${line.key})`);
  expect(line.value === "推奨「月曜の朝」で進めます", `T1: value (got ${line.value})`);
  const d = new Date(deadline);
  const expectedAt = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  expect(line.at === expectedAt, `T1: deadline ${expectedAt} (got ${line.at})`);
  expect(line.countdownInLine && line.headerCountdowns === 0, `T1: the countdown moved onto the line ${JSON.stringify(line)}`);
  expect(line.rightAfterDecide, "T1: the line sits right under the decision");
  expect(line.spill <= 0.5 && line.pageOverflowX <= 1, `T1: fits 390px ${JSON.stringify(line)}`);
  const remaining = await page.locator('#card [data-testid="card-on-timeout"] [data-testid="card-countdown"]').textContent();
  expect(remaining?.startsWith("残り"), `T1: countdown text (got ${remaining})`);
  console.log("  ✓ T1 the line shows the default, the deadline and the countdown under the decision");

  // T2
  await cancelAll(page);
  expect((await postAsk({ ...weekly, title: "期限だけのカード", timeoutSeconds: 3600 })).status === 201, "T2: accepted");
  await waitCard(page, "期限だけのカード");
  expect((await probeLine(page)) === null, "T2: no line without onTimeout");
  expect((await page.locator('#card .card-head [data-testid="card-countdown"]').count()) === 1, "T2: the countdown stays beside the agent name");
  console.log("  ✓ T2 a card without onTimeout is unchanged");

  // T3
  await cancelAll(page);
  const risky = await postAsk({
    agent: "DemoAgent",
    session: "cleanup",
    title: "古い試験フォルダの片付け",
    decide: "試験用フォルダを消すか、残すか",
    question: "試験用フォルダを消しますか?",
    options: [
      { label: "消す", change: "試験用フォルダがディスクから消える", reversible: false, why: "消したファイルは戻らない" },
      { label: "残す", change: "試験用フォルダがそのまま残る" },
    ],
    recommended: 0,
    timeoutSeconds: 1800,
    onTimeout: "recommended",
  });
  expect(risky.status === 201 && risky.body.warnings.length === 1, `T3: accepted with a warning ${JSON.stringify(risky.body.warnings)}`);
  await waitCard(page, "古い試験フォルダの片付け");
  line = await probeLine(page);
  expect(line && line.value === "止めます（推奨は取り消せないため）", `T3: the line says it stops (got ${line?.value})`);
  expect(line.spill <= 0.5 && line.pageOverflowX <= 1, `T3: fits 390px ${JSON.stringify(line)}`);
  await shot(page, "irreversible-standard-dark-390.png");
  console.log("  ✓ T3 an irreversible recommendation stops instead, and the card says so");

  // T4
  await cancelAll(page);
  const short = await mcpCall("ask_owner", { ...weekly, title: "すぐ期限が来るカード", wait: false, timeoutSeconds: 5, onTimeout: "stop" });
  expect(short.isError === false && short.structuredContent.onTimeout === "stop", `T4: MCP accepted ${JSON.stringify(short.structuredContent)}`);
  await waitCard(page, "すぐ期限が来るカード");
  line = await probeLine(page);
  expect(line && line.value === "止めて、カードを下げます", `T4: line (got ${line?.value})`);
  await page.locator('#card [data-testid="card-title"]:visible', { hasText: "すぐ期限が来るカード" }).waitFor({ state: "detached", timeout: 15_000 });
  const read = await mcpCall("get_answer", { askId: short.structuredContent.askId });
  expect(read.structuredContent.status === "cancelled" && read.structuredContent.reason === "expired", `T4: expired ${JSON.stringify(read.structuredContent)}`);
  expect(JSON.stringify(read.structuredContent.appliedDefault) === '{"action":"stop","requested":"stop"}', "T4: appliedDefault stop");
  console.log("  ✓ T4 past the deadline the card leaves the deck and the agent reads reason expired");

  // T5
  expect((await postAsk({ ...weekly, expiresAt: deadline, onTimeout: "recommended" })).status === 201, "T5: fixture");
  const themes = [
    { name: "standard-light", design: "standard", query: "?design=standard&scheme=smoke&mode=light" },
    { name: "standard-dark", design: "standard", query: "?design=standard&scheme=smoke&mode=dark" },
    { name: "terminal", design: "terminal", query: "?design=terminal" },
  ];
  const colors = new Set<string>();
  for (const theme of themes) {
    await page.evaluate((design) => localStorage.setItem("swipedeck.design", design), theme.design);
    await page.goto(base + theme.query, { waitUntil: "load" });
    await waitCard(page, "週報の送り方");
    line = await probeLine(page);
    expect(line && line.value === "推奨「月曜の朝」で進めます", `T5 ${theme.name}: line`);
    expect(line.spill <= 0.5 && line.pageOverflowX <= 1, `T5 ${theme.name}: fits 390px ${JSON.stringify(line)}`);
    colors.add(line.color);
    await shot(page, `on-timeout-${theme.name}-390.png`);
  }
  expect(colors.size >= 2, `T5: the line takes the theme's ink (got ${[...colors].join(", ")})`);
  console.log("  ✓ T5 standard light / dark and terminal at 390px");
  console.log(`on-timeout e2e: ok (shots in ${SHOTS})`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
