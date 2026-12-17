// Comparison fields end to end: real browser + real server + the real MCP handler. Synthetic questions only.
//   C1  ask_owner with change / pros / cons / effort on two options: the card shows them side by side.
//   C2  three options over HTTP stay three columns and fit a 412px and a 360px phone.
//   C3  four options switch to one block per row heading.
//   C4  options that use the fields but never say what changes are sent back, with an example.
//   C5  a look question with before / after and no picture is let through and shows both halves.
//   C6  a client that sends none of the fields gets the card it always got: no table.
//   C7  every design and every Standard scheme in light and dark: the table is there, inherits the
//       theme's ink, keeps continuous corners and doesn't widen the card.
// Captures @2x shots into .jade/option-compare-shots/ (untracked).
// Runs standalone (`bun tests/e2e/option-compare.e2e.ts`) and inside `bun run test:e2e`.

import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { surfaces } from "../../src/client/surfaces";
import { createMcpHandler } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import { PRESET_SCHEME_IDS, THEME_MODES } from "../../src/shared/themes";

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "option-compare-shots");
const TOKEN = "compare-e2e-inbox-token-".padEnd(48, "c");
/** Nothing Phone (2a): 1084 x 2412 at about 2.625x. */
const PHONE = { width: 412, height: 917 };
const NARROW = { width: 360, height: 800 };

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

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-compare-e2e-")));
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
async function askOwner(args: Record<string, unknown>) {
  const res = (await mcp.handle({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "ask_owner", arguments: { ...args, wait: false } } })) as {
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

interface TableProbe {
  layout: string;
  rows: string[];
  columns: string[];
  text: string;
  /** Right edge of the widest cell minus the right edge of the card (negative = inside). */
  spill: number;
  /** How much wider the table's content is than its box. */
  tableOverflowX: number;
  pageOverflowX: number;
}
function probeTable(page: Page): Promise<TableProbe> {
  return page.evaluate(() => {
    const table = document.querySelector<HTMLElement>('#card [data-testid="option-compare"]')!;
    const card = document.getElementById("card")!;
    const box = table.parentElement!;
    const right = Math.max(...[...table.querySelectorAll("th, td")].map((c) => c.getBoundingClientRect().right));
    return {
      layout: table.classList.contains("cols") ? "cols" : "rows",
      rows: [...table.querySelectorAll(".cmp-key")].map((n) => n.textContent!),
      columns: [...table.querySelectorAll("thead .cmp-label")].map((n) => n.textContent!),
      text: table.textContent!,
      spill: right - card.getBoundingClientRect().right,
      tableOverflowX: box.scrollWidth - box.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

const two = {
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

const three = {
  agent: "DemoAgent",
  session: "backup",
  title: "写真のバックアップ先",
  question: "写真のバックアップはどこに置きますか?",
  options: [
    { label: "外付けディスク", change: "写真が家の中だけに残る", pros: "月額なし", cons: "家が被災すると失う", effort: "毎月 10 分" },
    { label: "クラウド", change: "写真がインターネット上に自動で残る", pros: "触らなくてよい", cons: "月 400 円", effort: "初回 30 分" },
    { label: "両方", change: "写真が家とネットの 2 か所に残る", pros: "いちばん安全", cons: "月 400 円と置き場所", effort: "初回 1 時間" },
  ],
  recommended: 2,
};

const four = {
  agent: "DemoAgent",
  session: "reminder",
  title: "リマインドの出し方",
  question: "締め切りのリマインドはどれにしますか?",
  options: [
    { label: "当日だけ", change: "あなたに届く通知が 1 回になる", pros: "静か" },
    { label: "前日と当日", change: "あなたに届く通知が 2 回になる", pros: "準備できる" },
    { label: "3 日前から毎日", change: "あなたに届く通知が 4 回になる", cons: "うるさい" },
    { label: "出さない", change: "あなたに通知は届かない", cons: "忘れる" },
  ],
  recommended: 1,
};

let browser: Browser | null = null;
try {
  browser = await chromium.launch({ executablePath: chromePath(), headless: true });
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, locale: "ja-JP", hasTouch: true, isMobile: true, serviceWorkers: "block", reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "load" });

  // C1
  const first = await askOwner(two);
  expect(first.isError === false, "C1: the question with fields is accepted");
  await waitCard(page, "週報の送り方");
  let t = await probeTable(page);
  expect(t.layout === "cols", "C1: two options are columns");
  expect(JSON.stringify(t.columns) === JSON.stringify(["月曜の朝", "金曜の夕方"]), `C1: one column per option (got ${JSON.stringify(t.columns)})`);
  expect(JSON.stringify(t.rows) === JSON.stringify(["変わる", "よい点", "悪い点", "手間"]), `C1: the four rows (got ${JSON.stringify(t.rows)})`);
  for (const o of two.options) for (const v of [o.change, o.pros, o.cons, o.effort]) expect(t.text.includes(v), `C1: cell ${v}`);
  expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.pageOverflowX <= 1, `C1: fits the phone ${JSON.stringify(t)}`);
  expect(
    await page.evaluate(() => {
      const table = document.querySelector('#card [data-testid="option-compare"]')!;
      const l1 = document.querySelector('#card [data-testid="layer1"]')!;
      const opts = document.querySelector('#card [data-testid="layer2"]')!;
      const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return after(l1, table) && after(table, opts);
    }),
    "C1: the table sits between the card text and the options",
  );
  expect((await page.locator("#card .opt .choice-impact").count()) === 0, "C1: the option rows don't repeat what the table says");
  await shot(page, "two-options-412.png");
  console.log("  ✓ C1 two options with fields are compared side by side");

  // C2
  await cancelAll(page);
  expect((await postAsk(three)).status === 201, "C2: HTTP accepts the fields");
  await waitCard(page, "写真のバックアップ先");
  t = await probeTable(page);
  expect(t.layout === "cols" && t.columns.length === 3, "C2: three columns");
  expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.pageOverflowX <= 1, `C2: fits 412px ${JSON.stringify(t)}`);
  await shot(page, "three-options-412.png");
  await page.setViewportSize(NARROW);
  await Bun.sleep(600);
  t = await probeTable(page);
  expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.pageOverflowX <= 1, `C2: fits 360px ${JSON.stringify(t)}`);
  await shot(page, "three-options-360.png");
  await page.setViewportSize(PHONE);
  console.log("  ✓ C2 three options fit a 412px and a 360px phone");

  // C3
  await cancelAll(page);
  expect((await postAsk(four)).status === 201, "C3: accepted");
  await waitCard(page, "リマインドの出し方");
  t = await probeTable(page);
  expect(t.layout === "rows", "C3: four options are listed under each heading");
  expect(JSON.stringify(t.rows) === JSON.stringify(["変わる", "よい点", "悪い点"]), `C3: a row nobody filled is left out (got ${JSON.stringify(t.rows)})`);
  expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.pageOverflowX <= 1, `C3: fits the phone ${JSON.stringify(t)}`);
  await shot(page, "four-options-412.png");
  console.log("  ✓ C3 four options switch to the stacked layout");

  // C4
  await cancelAll(page);
  const vague = {
    agent: "DemoAgent",
    session: "cache",
    title: "読み込みの直し方",
    question: "読み込みはどちらの直し方にしますか?",
    options: [
      { label: "案A", pros: "速い", cons: "作業が多い", effort: "2 時間" },
      { label: "案B", pros: "軽い", cons: "効果が小さい", effort: "30 分" },
    ],
  };
  const held = await askOwner(vague);
  expect(held.isError === true && held.structuredContent.status === "sent_back", "C4: fields without change are sent back");
  expect(JSON.stringify(held.structuredContent.gate?.rules) === '["options_without_outcomes"]', "C4: the rule is named");
  for (const needle of ["変わること: 読者のトップ画面の記事が 5 件から 10 件になる", "run-cognitive-ease-infographic", "erabo", "hyperframes"]) {
    expect(held.content[0]!.text.includes(needle), `C4: the fix mentions ${needle}`);
  }
  expect(app.inbox!.pendingCount === 0, "C4: no card was created");
  const fixed = await askOwner({
    ...vague,
    options: [
      { ...vague.options[0], change: "読む人の画面が 1 秒で出る" },
      { ...vague.options[1], change: "読む人の画面が 2 秒で出る" },
    ],
  });
  expect(fixed.isError === false, "C4: with change filled in it is accepted");
  await waitCard(page, "読み込みの直し方");
  console.log("  ✓ C4 fields without what changes are sent back once, then accepted");

  // C5
  await cancelAll(page);
  const look = {
    agent: "DemoAgent",
    session: "list",
    title: "一覧の見た目",
    question: "一覧の見た目は、この変更でよいですか。それとも別の案にしますか?",
    options: [
      { label: "この変更にする", detail: "1 行目に担当者を足す" },
      { label: "別の案にする", detail: "2 行に分ける" },
    ],
  };
  const noLook = await askOwner(look);
  expect(noLook.isError === true && JSON.stringify(noLook.structuredContent.gate?.rules) === '["visual_without_media"]', "C5: without a picture or before / after it is sent back");
  const described = await askOwner({ ...look, session: "list-2", before: "一覧の 1 行目に、日付だけが出る", after: "一覧の 1 行目に、日付と担当者が出る" });
  expect(described.isError === false, "C5: before / after is enough");
  await waitCard(page, "一覧の見た目");
  const panel = page.locator('#card [data-testid="before-after"]');
  await panel.waitFor({ timeout: 10_000 });
  const panelText = (await panel.textContent())!;
  expect(panelText.includes("今一覧の 1 行目に、日付だけが出る") && panelText.includes("変えた後一覧の 1 行目に、日付と担当者が出る"), `C5: both halves are shown (got ${panelText})`);
  expect((await page.locator('#card [data-testid="gate-note"]').count()) === 0, "C5: no notice");
  await shot(page, "before-after-412.png");
  console.log("  ✓ C5 a look question with before / after goes through and shows both");

  // C6
  await cancelAll(page);
  const old = await postAsk({
    agent: "DemoAgent",
    session: "legacy",
    title: "ログの残し方",
    question: "ログは何日残しますか?",
    options: [
      { label: "7 日", detail: "容量は小さいまま" },
      { label: "30 日", detail: "先月の不具合も追える" },
    ],
  });
  expect(old.status === 201, "C6: an old payload is accepted as before");
  expect(JSON.stringify(old.body.ask.questions[0].options) === JSON.stringify([{ label: "7 日", detail: "容量は小さいまま" }, { label: "30 日", detail: "先月の不具合も追える" }]), "C6: the API view is unchanged");
  await waitCard(page, "ログの残し方");
  expect((await page.locator('#card [data-testid="card-compare"]').count()) === 0, "C6: no table");
  expect((await page.locator("#card .opt .choice-impact").count()) === 2, "C6: the option rows still show their effect");
  console.log("  ✓ C6 a client without the fields gets the card it always got");

  // C7
  await cancelAll(page);
  expect((await postAsk(three)).status === 201, "C7: fixture");
  await waitCard(page, "写真のバックアップ先");
  const themes: Array<{ name: string; query: string }> = [
    ...PRESET_SCHEME_IDS.flatMap((scheme) => THEME_MODES.map((mode) => ({ name: `standard-${scheme}-${mode}`, query: `?design=standard&scheme=${scheme}&mode=${mode}` }))),
    ...surfaces.map((s) => ({ name: `${s.id}-${s.mode}`, query: `?design=${s.id}` })),
  ];
  for (const theme of themes) {
    const id = theme.name.startsWith("standard-") ? "standard" : theme.name.replace(/-(?:light|dark)$/, "");
    await page.evaluate((design) => localStorage.setItem("swipedeck.design", design), id);
    await page.goto(base + theme.query, { waitUntil: "load" });
    await waitCard(page, "写真のバックアップ先");
    t = await probeTable(page);
    expect(t.columns.length === 3, `C7 ${theme.name}: three columns`);
    expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.pageOverflowX <= 1, `C7 ${theme.name}: fits the phone ${JSON.stringify(t)}`);
    const look = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("#card .cmp-box")!;
      const td = box.querySelector<HTMLElement>("tbody td:not(.is-rec)")!;
      const probe = document.createElement("span");
      probe.style.color = "var(--ink-primary)";
      box.appendChild(probe);
      const ink = getComputedStyle(probe).color;
      probe.remove();
      return {
        root: `${document.documentElement.dataset.design ?? "standard"}-${document.documentElement.dataset.mode}`,
        ink,
        color: getComputedStyle(td).color,
        corner: getComputedStyle(box).getPropertyValue("corner-shape"),
        supported: CSS.supports("corner-shape", "superellipse(2)"),
      };
    });
    const expected = theme.name.startsWith("standard-") ? `standard-${theme.name.split("-").pop()}` : theme.name;
    expect(look.root === expected, `C7 ${theme.name}: the theme is applied (got ${look.root})`);
    expect(look.color === look.ink, `C7 ${theme.name}: cell text uses the theme's ink (${look.color} vs ${look.ink})`);
    if (look.supported) expect(look.corner.includes("superellipse"), `C7 ${theme.name}: continuous corners (got ${look.corner})`);
    await shot(page, `theme-${theme.name}.png`);
  }
  console.log(`  ✓ C7 ${themes.length} theme variants show the table in their own ink`);
  console.log("option-compare e2e: all passed");
} finally {
  await browser?.close();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
