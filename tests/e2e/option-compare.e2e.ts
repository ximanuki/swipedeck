// Comparison fields end to end: real browser + real server + the real MCP handler. Synthetic questions only.
//   C1  ask_owner with change / pros / cons / effort on two options:
//       - #card renders NO option-compare table and keeps option rows compact (no leaked fields).
//       - Opening 原文 (#origSheet) renders the 4-row table (変わる / よい点 / 悪い点 / 手間) above ul.or-opts,
//         and single + multi orig-choice-* clicks work cleanly without submitting.
//   C2  three options over HTTP stay three columns in #origSheet (360 / 393 / 412px) and #readerBody (1440px),
//       with zero horizontal overflow on #origBody / #readerBody / page.
//   C3  four options switch to one block per row heading inside #origSheet.
//   C4  options that use the fields but never say what changes are sent back, with an example.
//   C5  a look question with before / after and no picture is let through and keeps before / after on #card.
//   C6  a client that sends none of the fields gets the card it always got: no table on #card or #origBody.
//   C7  all 26 themes (12 Standard schemes Light/Dark + 14 Designs): table in #origBody inherits the theme's ink,
//       meets WCAG AA >= 4.5:1 contrast, keeps 0px corners on 8-Bit & Terminal and continuous corners elsewhere,
//       and has 0px horizontal overflow.
// Captures @2x shots into .jade/compare-to-orig-shots/ (untracked).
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

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "compare-to-orig-shots");
const TOKEN = "compare-e2e-inbox-token-".padEnd(48, "c");
/** Nothing Phone (2a): 1084 x 2412 at about 2.625x. */
const PHONE = { width: 412, height: 917 };
const MID_PHONE = { width: 393, height: 852 };
const NARROW = { width: 360, height: 800 };
const DESKTOP = { width: 1440, height: 900 };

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
async function closeOrigIfOpen(page: Page): Promise<void> {
  const open = await page.locator("#origBackdrop:not([hidden])").count();
  if (open > 0) {
    await page.locator("#origClose").click();
    await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
  }
}
async function openOrig(page: Page): Promise<void> {
  await page.locator('#card [data-testid="card-original-btn"]').click();
  await page.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
  await Bun.sleep(250);
}
async function cancelAll(page: Page): Promise<void> {
  await closeOrigIfOpen(page);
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
  aboveOpts: boolean;
  /** Right edge of the widest cell minus the right edge of the container (negative = inside). */
  spill: number;
  /** How much wider the table's scroll area is than its visible frame. */
  tableOverflowX: number;
  bodyOverflowX: number;
  pageOverflowX: number;
}
function probeTable(page: Page, containerId: "origBody" | "readerBody" = "origBody"): Promise<TableProbe> {
  return page.evaluate((cid) => {
    const container = document.getElementById(cid)!;
    const table = container.querySelector<HTMLElement>('[data-testid="option-compare"]')!;
    const scroller = table.parentElement!;
    const box = scroller.parentElement!;
    const opts = container.querySelector<HTMLElement>("ul.or-opts")!;
    const right = Math.max(...[...table.querySelectorAll("th, td")].map((c) => c.getBoundingClientRect().right));
    const aboveOpts = !!(box.compareDocumentPosition(opts) & Node.DOCUMENT_POSITION_FOLLOWING);
    return {
      layout: table.classList.contains("cols") ? "cols" : "rows",
      rows: [...table.querySelectorAll(".cmp-key")].map((n) => n.textContent!),
      columns: [...table.querySelectorAll("thead .cmp-label")].map((n) => n.textContent!),
      text: table.textContent!,
      aboveOpts,
      spill: right - container.getBoundingClientRect().right,
      tableOverflowX: scroller.scrollWidth - scroller.clientWidth,
      bodyOverflowX: container.scrollWidth - container.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, containerId);
}

async function scrollOrigToCompare(page: Page, containerId: "origBody" | "readerBody" = "origBody"): Promise<void> {
  await page.evaluate((cid) => {
    const body = document.getElementById(cid)!;
    const box = body.querySelector<HTMLElement>(".cmp-box");
    if (!box) return;
    body.scrollTop = Math.max(0, box.offsetTop - 28);
  }, containerId);
  await Bun.sleep(120);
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
  await page.goto(base + "?design=standard&scheme=smoke&mode=dark", { waitUntil: "load" });

  // C1: 2 options — clean card without table, table inside 原文 (#origSheet), single + multi selection
  const first = await askOwner(two);
  expect(first.isError === false, "C1: the question with fields is accepted");
  await waitCard(page, "週報の送り方");
  expect((await page.locator('#card [data-testid="option-compare"]').count()) === 0, "C1: #card renders zero option-compare tables");
  expect((await page.locator('#card [data-testid="card-compare"]').count()) === 0, "C1: #card renders no empty .cmp section without before/after");
  expect((await page.locator("#card .opt .choice-impact").count()) === 0, "C1: option rows on #card stay compact (no choice-impact)");
  const cardOptsText = (await page.locator('#card [data-testid="layer2"]').textContent()) ?? "";
  for (const o of two.options) {
    for (const v of [o.change, o.pros, o.cons, o.effort]) {
      expect(!cardOptsText.includes(v), `C1: compare value "${v}" must not leak onto #card options`);
    }
  }
  await shot(page, "mobile-dark-card-two-412.png");

  await openOrig(page);
  let t = await probeTable(page);
  expect(t.layout === "cols", "C1: two options are columns in #origBody");
  expect(t.aboveOpts, "C1: compare table sits directly above ul.or-opts");
  expect(JSON.stringify(t.columns) === JSON.stringify(["月曜の朝", "金曜の夕方"]), `C1: one column per option (got ${JSON.stringify(t.columns)})`);
  expect(JSON.stringify(t.rows) === JSON.stringify(["変わる", "よい点", "悪い点", "手間"]), `C1: the four rows (got ${JSON.stringify(t.rows)})`);
  for (const o of two.options) for (const v of [o.change, o.pros, o.cons, o.effort]) expect(t.text.includes(v), `C1: cell ${v}`);
  expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1, `C1: fits #origBody cleanly ${JSON.stringify(t)}`);
  const origOptsText = (await page.locator("#origBody ul.or-opts").textContent()) ?? "";
  expect(!origOptsText.includes("変わること:"), "C1: ul.or-opts avoids duplicating the 4 compare fields verbatim");
  await scrollOrigToCompare(page);
  await shot(page, "mobile-dark-orig-two-412.png");

  // Verify single-select orig-choice-* click works cleanly (syncs card, closes sheet, never submits)
  await page.locator('#origBody [data-testid="orig-choice-1"]').click();
  await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
  expect((await page.locator("#card .opt.d-left.is-selected").count()) === 1, "C1: single-select orig-choice-1 synced #card");
  expect((await page.locator("#undoToast").isHidden()) === true, "C1: orig-choice never submits");

  // Verify multi-select orig-choice-* clicks work cleanly with the compare table present
  await page.locator('#card [data-testid="opts-multi-toggle"]').click();
  await Bun.sleep(150);
  await openOrig(page);
  expect((await page.locator('#origBody [data-testid="option-compare"]').count()) === 1, "C1: compare table stays visible in multi-select mode");
  await page.locator('#origBody [data-testid="orig-choice-0"]').click();
  await page.locator('#origBody [data-testid="orig-choice-1"]').click();
  expect((await page.locator('#origBody [data-testid="orig-choice-0"]').getAttribute("aria-checked")) === "true", "C1: multi orig-choice-0 checked");
  expect((await page.locator('#origBody [data-testid="orig-choice-1"]').getAttribute("aria-checked")) === "true", "C1: multi orig-choice-1 checked");
  await closeOrigIfOpen(page);
  expect((await page.locator('#card .opt.multi.is-checked').count()) === 2, "C1: multi checks synced to #card");

  // Light mode 412px @2x shots (clean card + 2-option table in #origSheet)
  await page.goto(base + "?design=standard&scheme=smoke&mode=light", { waitUntil: "load" });
  await waitCard(page, "週報の送り方");
  await shot(page, "mobile-light-card-two-412.png");
  await openOrig(page);
  await scrollOrigToCompare(page);
  await shot(page, "mobile-light-orig-two-412.png");
  await closeOrigIfOpen(page);
  console.log("  ✓ C1 clean card surface + 2-option compare table in #origSheet + single/multi orig-choice");

  // C2: 3 options across 412px, 393px, 360px (mobile #origSheet) and 1440px (desktop #readerBody & #origSheet)
  await cancelAll(page);
  expect((await postAsk(three)).status === 201, "C2: HTTP accepts the fields");
  await page.goto(base + "?design=standard&scheme=smoke&mode=dark", { waitUntil: "load" });
  await waitCard(page, "写真のバックアップ先");
  expect((await page.locator('#card [data-testid="option-compare"]').count()) === 0, "C2: no compare table on #card");
  await openOrig(page);
  t = await probeTable(page);
  expect(t.layout === "cols" && t.columns.length === 3, "C2: three columns in #origBody");
  expect(t.aboveOpts && t.spill <= 0.5 && t.tableOverflowX <= 1 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1, `C2: fits 412px ${JSON.stringify(t)}`);
  await scrollOrigToCompare(page);
  await shot(page, "mobile-dark-orig-three-412.png");

  for (const vp of [MID_PHONE, NARROW]) {
    await page.setViewportSize(vp);
    await Bun.sleep(350);
    t = await probeTable(page);
    expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1, `C2: fits ${vp.width}px ${JSON.stringify(t)}`);
  }
  await page.setViewportSize(PHONE);
  await closeOrigIfOpen(page);

  await page.goto(base + "?design=standard&scheme=smoke&mode=light", { waitUntil: "load" });
  await waitCard(page, "写真のバックアップ先");
  await openOrig(page);
  await scrollOrigToCompare(page);
  await shot(page, "mobile-light-orig-three-412.png");
  await closeOrigIfOpen(page);

  // Desktop 1440px @2x Dark & Light (wide reader side-by-side + modal sheet check at 1024px)
  const desktopCtx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 2, locale: "ja-JP", serviceWorkers: "block", reducedMotion: "reduce" });
  const dPage = await desktopCtx.newPage();
  for (const mode of ["dark", "light"] as const) {
    await dPage.goto(base + `?design=standard&scheme=smoke&mode=${mode}`, { waitUntil: "load" });
    await waitCard(dPage, "写真のバックアップ先");
    expect((await dPage.locator('#card [data-testid="option-compare"]').count()) === 0, `C2 desktop ${mode}: no table on #card`);
    await dPage.locator('#card [data-testid="card-original-btn"]').click();
    await dPage.locator('#reader:not([hidden]) #readerBody [data-testid="option-compare"]').waitFor({ timeout: 5_000 });
    await Bun.sleep(250);
    const dt = await probeTable(dPage, "readerBody");
    expect(dt.layout === "cols" && dt.columns.length === 3 && dt.aboveOpts, `C2 desktop ${mode}: reader compare table (${JSON.stringify(dt)})`);
    expect(dt.bodyOverflowX <= 1 && dt.pageOverflowX <= 1, `C2 desktop ${mode}: zero overflow (${JSON.stringify(dt)})`);
    await scrollOrigToCompare(dPage, "readerBody");
    await shot(dPage, `desktop-${mode}-reader-three-1440.png`);
  }
  // Desktop modal (#origSheet) at 1024px (< 1200px breakpoint)
  await dPage.setViewportSize({ width: 1024, height: 800 });
  await dPage.goto(base + "?design=standard&scheme=smoke&mode=dark", { waitUntil: "load" });
  await waitCard(dPage, "写真のバックアップ先");
  await openOrig(dPage);
  const mt = await probeTable(dPage, "origBody");
  expect(mt.layout === "cols" && mt.columns.length === 3 && mt.bodyOverflowX <= 1 && mt.pageOverflowX <= 1, `C2 desktop modal 1024px: ${JSON.stringify(mt)}`);
  await desktopCtx.close();
  console.log("  ✓ C2 three options fit 360 / 393 / 412px (#origSheet) and 1024 / 1440px (desktop modal & #readerBody)");

  // C3: 4 options stacked layout inside #origSheet
  await cancelAll(page);
  expect((await postAsk(four)).status === 201, "C3: accepted");
  await waitCard(page, "リマインドの出し方");
  expect((await page.locator('#card [data-testid="option-compare"]').count()) === 0, "C3: no table on #card");
  await openOrig(page);
  t = await probeTable(page);
  expect(t.layout === "rows", "C3: four options are listed under each heading in #origBody");
  expect(JSON.stringify(t.rows) === JSON.stringify(["変わる", "よい点", "悪い点"]), `C3: a row nobody filled is left out (got ${JSON.stringify(t.rows)})`);
  expect(t.aboveOpts && t.spill <= 0.5 && t.tableOverflowX <= 1 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1, `C3: fits #origBody ${JSON.stringify(t)}`);
  await closeOrigIfOpen(page);
  console.log("  ✓ C3 four options switch to stacked layout inside #origSheet");

  // C4: gate bounce unchanged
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

  // C5: before / after STAYS on #card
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
  expect((await page.locator('#card [data-testid="option-compare"]').count()) === 0, "C5: no option-compare table on #card");
  const panelText = (await panel.textContent())!;
  expect(panelText.includes("今一覧の 1 行目に、日付だけが出る") && panelText.includes("変えた後一覧の 1 行目に、日付と担当者が出る"), `C5: both halves are shown (got ${panelText})`);
  expect((await page.locator('#card [data-testid="gate-note"]').count()) === 0, "C5: no notice");
  console.log("  ✓ C5 before / after stays on #card without option-compare");

  // C6: legacy card without compare fields gets neither table on #card nor in #origBody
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
  expect((await page.locator('#card [data-testid="card-compare"]').count()) === 0, "C6: no compare block on #card");
  expect((await page.locator("#card .opt .choice-impact").count()) === 2, "C6: the option rows still show their effect");
  await openOrig(page);
  expect((await page.locator('#origBody [data-testid="option-compare"]').count()) === 0, "C6: no compare table in #origBody");
  await closeOrigIfOpen(page);
  console.log("  ✓ C6 a client without the fields gets the card it always got");

  // C7: all 26 themes — WCAG AA >= 4.5:1 contrast, 0px corners on 8-Bit & Terminal, continuous corners elsewhere, 0px overflow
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
    expect((await page.locator('#card [data-testid="option-compare"]').count()) === 0, `C7 ${theme.name}: zero compare table on #card`);
    await openOrig(page);
    t = await probeTable(page);
    expect(t.columns.length === 3 && t.aboveOpts, `C7 ${theme.name}: three columns above ul.or-opts`);
    expect(t.spill <= 0.5 && t.tableOverflowX <= 1 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1, `C7 ${theme.name}: fits #origBody ${JSON.stringify(t)}`);
    const look = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("#origBody .cmp-box")!;
      const td = box.querySelector<HTMLElement>("tbody td:not(.is-rec)")!;
      const recTd = box.querySelector<HTMLElement>("tbody td.is-rec")!;
      const key = box.querySelector<HTMLElement>("tbody th.cmp-key")!;
      const probe = document.createElement("span");
      probe.style.color = "var(--ink-primary)";
      box.appendChild(probe);
      const ink = getComputedStyle(probe).color;
      probe.remove();

      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const parseRgba = (s: string): [number, number, number, number] => {
        if (!s || s === "transparent" || s === "rgba(0, 0, 0, 0)") return [0, 0, 0, 0];
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = s;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };
      const lum = ([r, g, b]: number[]) => {
        const ch = [r, g, b].map((v) => {
          const n = v! / 255;
          return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
      };
      const contrastOf = (el: HTMLElement): number => {
        const mode = document.documentElement.dataset.mode;
        let back = mode === "dark" ? [14, 14, 16] : [255, 255, 255];
        const chain: Element[] = [];
        for (let n: Element | null = el; n; n = n.parentElement) chain.push(n);
        for (const n of chain.reverse()) {
          const bg = parseRgba(getComputedStyle(n).backgroundColor);
          if (bg[3] > 0) back = [0, 1, 2].map((i) => bg[i]! * bg[3] + back[i]! * (1 - bg[3]));
        }
        const fg = parseRgba(getComputedStyle(el).color);
        const fore = [0, 1, 2].map((i) => fg[i]! * fg[3] + back[i]! * (1 - fg[3]));
        const [a, b] = [lum(fore), lum(back)].sort((x, y) => y - x);
        return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
      };
      return {
        root: `${document.documentElement.dataset.design ?? "standard"}-${document.documentElement.dataset.mode}`,
        design: document.documentElement.dataset.design ?? "standard",
        ink,
        color: getComputedStyle(td).color,
        tdContrast: contrastOf(td),
        recContrast: contrastOf(recTd),
        keyContrast: contrastOf(key),
        radius: parseFloat(getComputedStyle(box).borderTopLeftRadius),
        corner: getComputedStyle(box).getPropertyValue("corner-shape"),
        supported: CSS.supports("corner-shape", "superellipse(2)"),
      };
    });
    const expected = theme.name.startsWith("standard-") ? `standard-${theme.name.split("-").pop()}` : theme.name;
    expect(look.root === expected, `C7 ${theme.name}: the theme is applied (got ${look.root})`);
    expect(look.color === look.ink, `C7 ${theme.name}: cell text uses the theme's ink (${look.color} vs ${look.ink})`);
    expect(look.tdContrast >= 4.5, `C7 ${theme.name}: td contrast ${look.tdContrast} >= 4.5`);
    expect(look.recContrast >= 4.5, `C7 ${theme.name}: recommended td contrast ${look.recContrast} >= 4.5`);
    expect(look.keyContrast >= 4.5, `C7 ${theme.name}: row key contrast ${look.keyContrast} >= 4.5`);
    if (look.design === "eight" || look.design === "terminal") {
      expect(look.radius === 0, `C7 ${theme.name}: retro 0px corner radius (got ${look.radius})`);
    } else if (look.supported) {
      expect(look.corner.includes("superellipse"), `C7 ${theme.name}: continuous corners (got ${look.corner})`);
    }
    await closeOrigIfOpen(page);
  }
  console.log(`  ✓ C7 all ${themes.length} theme variants pass WCAG AA >= 4.5:1, geometry, and 0px overflow`);
  console.log("option-compare e2e: all passed");
} finally {
  await browser?.close();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
