// "If no reply" (U2 #421) end to end: real browser + real server + the real MCP handler. Synthetic questions only.
//   T1  a card with onTimeout shows one line right under the decision: what happens and when, with the
//       countdown on that line (not beside the agent name). Fits a 390px phone.
//   T2  a card without onTimeout looks as it always did: the countdown beside the agent name, no line.
//   T3  a recommended option that cannot be undone: the line says the card stops instead.
//   T4  past the deadline the card leaves the deck by itself and the agent reads reason "expired".
//   T6  the owner answers 4 s before the deadline: the undo window shrinks so the answer arrives first,
//       and the owner's answer (not the recommended one) is what the agent reads.
//   T7  the recommended default got there first: the owner is told which option went ahead, that
//       their answer did not arrive, and can open the agent's chat from the notice.
//   T5  standard light, standard dark, terminal and on air at 390px: the line reads as one sentence,
//       every part meets WCAG AA contrast, the countdown is plain text in units with the numbers leading,
//       going ahead is marked and a stop is quiet.
// Captures @2x shots into .jade/u2-shots-r3/ (untracked).
// Runs standalone (`bun tests/e2e/on-timeout.e2e.ts`).

import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createMcpHandler } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { INBOX_TIMEOUT_GRACE_MS } from "../../src/server/inbox";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "u2-shots-r3");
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
  remaining: string;
  /** Number elements in the countdown ("1", "59"). */
  numbers: string[];
  countdownInLine: boolean;
  headerCountdowns: number;
  rightAfterDecide: boolean;
  /** The deadline group follows the text on the same row, or starts the next row at the line's left edge. */
  whenFlows: boolean;
  /** Right edge of the line minus the right edge of the card (negative = inside). */
  spill: number;
  pageOverflowX: number;
  /** WCAG contrast of each part against what is painted behind it. */
  contrast: Record<"key" | "value" | "at" | "remaining", number>;
  /** The countdown draws no frame, no fill and no rounded corners. */
  countdownPlain: boolean;
  /** Left bar width (recommended lines are marked). */
  bar: number;
  valueWeight: number;
  numberWeight: number;
  unitWeight: number;
  snoozeLabel: string;
  color: string;
  /** Space from the label's last letter to the default, in ems of the line (colon included). */
  colonGapEm: number;
  /** The deadline group's text (must not open with a bracket). */
  whenText: string;
  icons: number;
  radius: number;
  cornerShape: string;
  /** Luminance ratio of the default against the decision heading (a quiet line must differ). */
  valueVsHeading: number;
  /** Luminance ratio of the line's surface against the card behind it. */
  surfaceVsCard: number;
  /** Luminance ratio of the countdown numbers against the text around them. */
  numbersVsText: number;
}
function probeLine(page: Page): Promise<LineProbe | null> {
  return page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('#card [data-testid="card-on-timeout"]');
    if (!line) return null;
    const card = document.getElementById("card")!;
    const decide = document.querySelector('#card [data-testid="card-decide"]');
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (top: [number, number, number, number], under: [number, number, number]): [number, number, number] =>
      [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])) as [number, number, number];
    const backdrop = (el: Element): [number, number, number] => {
      const chain: Element[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) chain.push(n);
      let rgb: [number, number, number] = [255, 255, 255];
      for (const n of chain.reverse()) {
        const bg = rgba(getComputedStyle(n).backgroundColor);
        if (bg[3] > 0) rgb = over(bg, rgb);
      }
      return rgb;
    };
    const lum = ([r, g, b]: [number, number, number]) => {
      const f = (v: number) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrastOf = (el: Element) => {
      const back = backdrop(el);
      const fore = over(rgba(getComputedStyle(el).color), back);
      const [a, b] = [lum(fore), lum(back)].sort((x, y) => y - x);
      return Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100;
    };
    const q = (sel: string) => line.querySelector<HTMLElement>(sel)!;
    const value = q(".tl-v");
    const when = q(".tl-when");
    const cd = q('[data-testid="card-countdown"]');
    const lineBox = line.getBoundingClientRect();
    const padLeft = parseFloat(getComputedStyle(line).paddingLeft) + parseFloat(getComputedStyle(line).borderLeftWidth);
    const whenBox = when.getBoundingClientRect();
    const valueRects = [...value.getClientRects()];
    const lastValue = valueRects[valueRects.length - 1]!;
    const sameRow = Math.abs(whenBox.top - lastValue.top) < 4 && whenBox.left >= lastValue.right - 1;
    const wrappedLeft = whenBox.top > lastValue.top + 4 && Math.abs(whenBox.left - (lineBox.left + padLeft)) < 2;
    // The label, the icon and the first words of the value share the first row.
    const keyBox = q(".tl-k").getBoundingClientRect();
    const svg = value.querySelector("svg");
    const firstValueTop = valueRects[0]!.top;
    const keyText = q(".tl-k").firstChild as Text;
    const range = document.createRange();
    range.setStart(keyText, keyText.length - 1);
    range.setEnd(keyText, keyText.length);
    const lastLetter = range.getBoundingClientRect();
    const fontPx = parseFloat(getComputedStyle(line).fontSize);
    const lumOf = (c: string, el: Element) => lum(over(rgba(c), backdrop(el)));
    const ratio = (a: number, b: number) => Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
    const decideEl = decide ?? line;
    const lineSurface = lum(backdrop(line));
    const cardSurface = lum(backdrop(line.parentElement!));
    const oneSentence = Math.abs(firstValueTop - keyBox.top) < 6 && (!svg || Math.abs(svg.getBoundingClientRect().top - keyBox.top) < 8);
    const cdStyle = getComputedStyle(cd);
    const n = cd.querySelector(".cd-n");
    const snooze = document.querySelector('#card [data-testid="card-snooze-btn"] .snooze-label');
    return {
      text: line.textContent!,
      key: q(".tl-k").textContent!,
      value: value.textContent!,
      at: q(".tl-at").textContent!,
      remaining: cd.textContent!,
      numbers: [...cd.querySelectorAll(".cd-n")].map((x) => x.textContent!),
      countdownInLine: true,
      headerCountdowns: document.querySelectorAll('#card .card-head [data-testid="card-countdown"]').length,
      rightAfterDecide: !!decide && decide.nextElementSibling === line,
      whenFlows: (sameRow || wrappedLeft) && oneSentence,
      spill: Math.max(...[...line.querySelectorAll<HTMLElement>("*")].map((x) => x.getBoundingClientRect().right), lineBox.right) - card.getBoundingClientRect().right,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      contrast: { key: contrastOf(q(".tl-k")), value: contrastOf(value), at: contrastOf(q(".tl-at")), remaining: contrastOf(cd) },
      countdownPlain: parseFloat(cdStyle.borderTopWidth) === 0 && parseFloat(cdStyle.borderTopLeftRadius) === 0 && rgba(cdStyle.backgroundColor)[3] === 0,
      bar: parseFloat(getComputedStyle(line).borderLeftWidth),
      valueWeight: Number(getComputedStyle(value).fontWeight),
      numberWeight: n ? Number(getComputedStyle(n).fontWeight) : 0,
      unitWeight: Number(cdStyle.fontWeight),
      snoozeLabel: snooze?.textContent ?? "",
      color: getComputedStyle(value).color,
      colonGapEm: Math.round(((valueRects[0]!.left - lastLetter.right) / fontPx) * 100) / 100,
      whenText: when.textContent!,
      icons: line.querySelectorAll("svg").length,
      radius: parseFloat(getComputedStyle(line).borderTopLeftRadius),
      cornerShape: getComputedStyle(line).getPropertyValue("corner-shape"),
      valueVsHeading: ratio(lumOf(getComputedStyle(value).color, value), lumOf(getComputedStyle(decideEl).color, decideEl)),
      surfaceVsCard: ratio(lineSurface, cardSurface),
      numbersVsText: n ? ratio(lumOf(getComputedStyle(n).color, n), lumOf(cdStyle.color, cd)) : 1,
    };
  });
}

/** Pixels from the bottom of the card header to the top of the question heading. */
function probeHeadGap(page: Page): Promise<number> {
  return page.evaluate(() => {
    const head = document.querySelector("#card .card-head")!.getBoundingClientRect();
    const decide = document.querySelector('#card [data-testid="card-decide"]')!.getBoundingClientRect();
    return Math.round(decide.top - head.bottom);
  });
}

/** The visual rules every "if no reply" line keeps, in every theme. */
function checkLine(line: LineProbe | null, where: string, action: "recommended" | "quiet"): asserts line is LineProbe {
  expect(line, `${where}: the line is on the card`);
  expect(line.key === "返事がなければ:", `${where}: the label ends with a colon (got ${line.key})`);
  expect(line.countdownInLine && line.headerCountdowns === 0, `${where}: the countdown is on the line, not beside the name`);
  expect(line.rightAfterDecide, `${where}: right under the decision`);
  expect(line.whenFlows, `${where}: the deadline follows the text or starts the next row on the left`);
  expect(line.spill <= 0.5 && line.pageOverflowX <= 1, `${where}: fits 390px ${JSON.stringify(line)}`);
  for (const [part, ratio] of Object.entries(line.contrast)) expect(ratio >= 4.5, `${where}: ${part} contrast ${ratio} < 4.5 (WCAG AA)`);
  expect(line.countdownPlain, `${where}: the countdown is plain text, not a pill`);
  expect(/^残り \d+(日|時間|分|秒)( \d+(時間|分|秒))?$/.test(line.remaining), `${where}: countdown in units (got ${line.remaining})`);
  expect(line.numbers.length >= 1 && line.numberWeight > line.unitWeight, `${where}: the numbers lead (number ${line.numberWeight}, unit ${line.unitWeight})`);
  expect(line.snoozeLabel === "後で", `${where}: the snooze clock is named (got ${line.snoozeLabel})`);
  expect(line.colonGapEm <= 0.85, `${where}: the colon does not leave a wide gap (${line.colonGapEm}em)`);
  expect(!/^[（(「]/.test(line.whenText), `${where}: the deadline does not open with a bracket (got ${line.whenText})`);
  expect(/^\d+\/\d+ \d\d:\d\dまで・残り /.test(line.whenText), `${where}: deadline wording (got ${line.whenText})`);
  expect(line.icons === 0, `${where}: no icon between the colon and the default`);
  expect(line.numbersVsText >= 1.15, `${where}: the countdown numbers stand out from the text around them (${line.numbersVsText})`);
  const terminal = where.includes("terminal");
  if (action === "recommended") {
    expect(line.valueWeight >= 650, `${where}: going ahead is bold (weight ${line.valueWeight})`);
    expect(line.surfaceVsCard >= 1.1, `${where}: the marked surface stands off the card (${line.surfaceVsCard})`);
    if (terminal) expect(line.radius === 0, `${where}: terminal keeps square corners (${line.radius})`);
    else expect(line.radius >= 8 && (!line.cornerShape || line.cornerShape.includes("superellipse") || line.cornerShape === "round"), `${where}: the theme's corners (${line.radius}px ${line.cornerShape})`);
  } else {
    expect(line.surfaceVsCard < 1.02 && line.valueWeight < 600, `${where}: a stop stays quiet (surface ${line.surfaceVsCard}, weight ${line.valueWeight})`);
    expect(line.valueVsHeading >= 1.3, `${where}: a stop is dimmer than the heading (${line.valueVsHeading})`);
  }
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

const riskyBody = {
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
  onTimeout: "recommended",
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
  checkLine(line, "T1", "recommended");
  expect(line.value === "推奨「月曜の朝」で進めます", `T1: value (got ${line.value})`);
  const d = new Date(deadline);
  const expectedAt = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  expect(line.at === expectedAt, `T1: deadline ${expectedAt} (got ${line.at})`);
  expect(/^残り [12]時間 \d\d分$/.test(line.remaining), `T1: hours and minutes (got ${line.remaining})`);
  console.log("  ✓ T1 the line shows the default, the deadline and the countdown under the decision");

  // T2
  await cancelAll(page);
  expect((await postAsk({ ...weekly, title: "期限だけのカード", timeoutSeconds: 3600 })).status === 201, "T2: accepted");
  await waitCard(page, "期限だけのカード");
  expect((await probeLine(page)) === null, "T2: no line without onTimeout");
  expect((await page.locator('#card .card-head [data-testid="card-countdown"]').count()) === 1, "T2: the countdown stays beside the agent name");
  expect((await page.locator('#card [data-testid="card-snooze-btn"] .snooze-label').count()) === 0, "T2: the snooze clock stays an icon");
  console.log("  ✓ T2 a card without onTimeout is unchanged");

  // T3
  await cancelAll(page);
  const risky = await postAsk({ ...riskyBody, timeoutSeconds: 1800 });
  expect(risky.status === 201 && risky.body.warnings.length === 1, `T3: accepted with a warning ${JSON.stringify(risky.body.warnings)}`);
  await waitCard(page, "古い試験フォルダの片付け");
  line = await probeLine(page);
  checkLine(line, "T3", "quiet");
  // The risk band and the option already explain that it cannot be undone: the line only says what happens.
  expect(line.value === "止めて、カードを下げます", `T3: the line says it stops (got ${line.value})`);
  expect(!line.text.includes("取り消せない") && !line.text.includes("戻せない"), "T3: the line does not repeat the irreversible warning");
  expect(/^残り 29分 \d\d秒$|^残り 30分 00秒$/.test(line.remaining), `T3: minutes and seconds (got ${line.remaining})`);
  console.log("  ✓ T3 an irreversible recommendation stops instead, quietly, without a third warning");

  // T4
  await cancelAll(page);
  const short = await mcpCall("ask_owner", { ...weekly, title: "すぐ期限が来るカード", wait: false, timeoutSeconds: 5, onTimeout: "stop" });
  expect(short.isError === false && short.structuredContent.onTimeout === "stop", `T4: MCP accepted ${JSON.stringify(short.structuredContent)}`);
  await waitCard(page, "すぐ期限が来るカード");
  line = await probeLine(page);
  checkLine(line, "T4", "quiet");
  expect(line.value === "止めて、カードを下げます", `T4: line (got ${line.value})`);
  await page.locator('#card [data-testid="card-title"]:visible', { hasText: "すぐ期限が来るカード" }).waitFor({ state: "detached", timeout: 15_000 });
  const read = await mcpCall("get_answer", { askId: short.structuredContent.askId });
  expect(read.structuredContent.status === "cancelled" && read.structuredContent.reason === "expired", `T4: expired ${JSON.stringify(read.structuredContent)}`);
  expect(JSON.stringify(read.structuredContent.appliedDefault) === '{"action":"stop","requested":"stop"}', "T4: appliedDefault stop");
  console.log("  ✓ T4 past the deadline the card leaves the deck and the agent reads reason expired");

  // T6
  await cancelAll(page);
  const pick = async (label: string) => {
    await page.locator('#card [data-testid^="opt-"]', { hasText: label }).first().click();
    await page.locator('#card [data-testid="card-confirm-btn"]').click();
  };
  const lateDeadline = Date.now() + 14_000;
  const late = await postAsk({ ...weekly, title: "期限直前に答えるカード", expiresAt: lateDeadline, onTimeout: "recommended" });
  expect(late.status === 201, `T6: accepted ${JSON.stringify(late.body)}`);
  await waitCard(page, "期限直前に答えるカード");
  await Bun.sleep(Math.max(0, lateDeadline - 4_000 - Date.now()));
  await pick("金曜の夕方");
  const answeredAt = Date.now();
  await page.locator("#undoSecs").waitFor({ timeout: 2_000 });
  const undoSecs = (await page.locator("#undoSecs").textContent()) ?? "";
  const secs = Number((undoSecs.match(/\d+/) ?? ["99"])[0]);
  expect(secs <= 3, `T6: the undo window shrinks to the time left minus 1 s (toast says ${undoSecs})`);
  await Bun.sleep(Math.max(0, lateDeadline + INBOX_TIMEOUT_GRACE_MS + 1_500 - Date.now()));
  const lateRead = await mcpCall("get_answer", { askId: late.body.id });
  const lr = lateRead.structuredContent;
  expect(lr.status === "answered" && lr.via !== "default" && lr.reason === undefined, `T6: the owner's answer stands ${JSON.stringify(lr)}`);
  expect(lr.answers?.[0]?.label === "金曜の夕方", `T6: the agent reads the owner's choice (got ${lr.answers?.[0]?.label})`);
  console.log(`  ✓ T6 an answer 4 s before the deadline wins (answered ${lateDeadline - answeredAt} ms before it, undo ${undoSecs})`);

  // T7
  await cancelAll(page).catch(() => {});
  const lost = await postAsk({ ...weekly, title: "既定が先に決まるカード", timeoutSeconds: 600, onTimeout: "recommended" });
  expect(lost.status === 201, "T7: accepted");
  await waitCard(page, "既定が先に決まるカード");
  await pick("金曜の夕方");
  await page.locator("#undoSecs").waitFor({ timeout: 2_000 });
  // The owner's answer is still in its undo window when the default runs (e.g. the app was in the background).
  expect(app.inbox!.sweepExpired(Date.now() + 600_000 + INBOX_TIMEOUT_GRACE_MS) === 1, "T7: the default ran");
  await page.locator("#sendNowBtn").evaluate((el) => (el as HTMLButtonElement).click());
  const notice = page.locator('[data-testid="arena-message"]');
  await notice.filter({ hasText: "届いていません" }).waitFor({ timeout: 10_000 });
  const noticeText = (await notice.textContent()) ?? "";
  expect(noticeText.includes("期限が来たため、推奨「月曜の朝」で進みました"), `T7: says which option went ahead (got ${noticeText})`);
  expect(noticeText.includes("あなたの回答「金曜の夕方」は届いていません"), `T7: says the owner's answer did not arrive (got ${noticeText})`);
  const tell = page.locator('[data-testid="arena-message-action"]');
  expect((await tell.textContent()) === "DemoAgent に伝える", `T7: a way to tell the agent (got ${await tell.textContent()})`);
  await page.locator("#queueZero", { hasText: "期限が来て、既定どおりに進みました" }).waitFor({ timeout: 5_000 });
  expect(!((await page.locator("#queueZero").textContent()) ?? "").includes("質問が更新されました"), "T7: the empty deck does not say the question changed");
  await page.screenshot({ path: join(SHOTS, "expired-default-notice-390.png"), animations: "disabled" });
  await tell.click();
  await page.locator("#agentDialog[open]").waitFor({ timeout: 5_000 });
  const lostRead = (await mcpCall("get_answer", { askId: lost.body.id })).structuredContent;
  expect(lostRead.via === "default" && lostRead.answers?.[0]?.label === "月曜の朝", `T7: the agent reads the default ${JSON.stringify(lostRead)}`);
  await page.keyboard.press("Escape");
  await page.locator("#agentDialog[open]").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
  console.log("  ✓ T7 a refused late answer says the recommended option went ahead and offers the agent's chat");

  // T5
  const themes = [
    { name: "standard-light", design: "standard", query: "?design=standard&scheme=smoke&mode=light" },
    { name: "standard-dark", design: "standard", query: "?design=standard&scheme=smoke&mode=dark" },
    { name: "terminal", design: "terminal", query: "?design=terminal" },
    { name: "onair", design: "onair", query: "?design=onair" },
  ];
  const fixtures = [
    { file: "recommended", title: "週報の送り方", action: "recommended" as const, body: { ...weekly, expiresAt: deadline, onTimeout: "recommended" } },
    { file: "irreversible-stop", title: "古い試験フォルダの片付け", action: "quiet" as const, body: { ...riskyBody, timeoutSeconds: 1800 } },
  ];
  const colors = new Set<string>();
  const headGap = new Map<string, number>();
  for (const fixture of fixtures) {
    await cancelAll(page);
    expect((await postAsk(fixture.body)).status === 201, `T5 ${fixture.file}: fixture`);
    for (const theme of themes) {
      await page.evaluate((design) => localStorage.setItem("swipedeck.design", design), theme.design);
      await page.goto(base + theme.query, { waitUntil: "load" });
      await waitCard(page, fixture.title);
      line = await probeLine(page);
      checkLine(line, `T5 ${fixture.file} ${theme.name}`, fixture.action);
      colors.add(line.color);
      console.log(`    ${fixture.file} ${theme.name}: contrast ${JSON.stringify(line.contrast)} surface ${line.surfaceVsCard} numbers ${line.numbersVsText} vsHeading ${line.valueVsHeading} colon ${line.colonGapEm}em radius ${line.radius} ${line.cornerShape}`);
      if (theme.name === "onair") headGap.set(fixture.file, await probeHeadGap(page));
      await shot(page, `${fixture.file}-${theme.name}-390.png`);
    }
  }
  expect(colors.size >= 3, `T5: the line takes the theme's ink (got ${[...colors].join(", ")})`);
  // On air: the space between the dashed header and the question is the theme's own, not this line's.
  await cancelAll(page);
  expect((await postAsk({ ...weekly, title: "期限なしのカード" })).status === 201, "T5 plain: fixture");
  await page.evaluate(() => localStorage.setItem("swipedeck.design", "onair"));
  await page.goto(base + "?design=onair", { waitUntil: "load" });
  await waitCard(page, "期限なしのカード");
  const plainGap = await probeHeadGap(page);
  await shot(page, "plain-onair-390.png");
  console.log(`    onair header → question gap: plain ${plainGap}px, ${[...headGap].map(([k, v]) => `${k} ${v}px`).join(", ")}`);
  // The gap is on air's own layout (the same card without the line has it too); the line never adds to it.
  for (const [k, v] of headGap) expect(v <= plainGap + 4, `T5 onair ${k}: the line does not widen the header gap (${v}px vs ${plainGap}px without the line)`);
  console.log("  ✓ T5 standard light / dark, terminal and on air at 390px");
  console.log(`on-timeout e2e: ok (shots in ${SHOTS})`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
