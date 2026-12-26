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

import "../isolate-data-dir";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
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
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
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
  /** Right edge of .cmp-box minus the right edge of the container (must stay <= 0.5px). */
  boxSpill: number;
  /** How much wider the table's scroll area is than its visible frame. */
  tableOverflowX: number;
  overflow: string;
  rowRules: string;
  headerLines: string[][];
  firstRowLines: string[][];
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
    const linesOf = (el: HTMLElement): string[] => {
      const out: string[] = [];
      let curTop: number | null = null;
      let cur = "";
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        for (let i = 0; i < t.length; i++) {
          const r = document.createRange();
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          const b = r.getBoundingClientRect();
          if (!b.width && !b.height) continue;
          if (curTop === null || Math.abs(b.top - curTop) > 4) {
            if (cur) out.push(cur);
            cur = t.data[i]!;
            curTop = b.top;
          } else cur += t.data[i]!;
        }
      }
      if (cur) out.push(cur);
      return out;
    };
    return {
      layout: table.classList.contains("cols") ? "cols" : "rows",
      rows: [...table.querySelectorAll(".cmp-key")].map((n) => n.textContent!),
      columns: [...table.querySelectorAll("thead .cmp-label")].map((n) => n.textContent!),
      text: table.textContent!,
      aboveOpts,
      spill: right - container.getBoundingClientRect().right,
      boxSpill: box.getBoundingClientRect().right - container.getBoundingClientRect().right,
      tableOverflowX: scroller.scrollWidth - scroller.clientWidth,
      overflow: box.dataset.overflow ?? "",
      rowRules: box.style.getPropertyValue("--md-row-rules"),
      headerLines: [...table.querySelectorAll<HTMLElement>("thead th")].map(linesOf),
      firstRowLines: [...table.querySelectorAll<HTMLElement>("tbody tr:first-child td")].map(linesOf),
      bodyOverflowX: container.scrollWidth - container.clientWidth,
      pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, containerId);
}

interface DecodedPng {
  width: number;
  height: number;
  bpp: number;
  pixels: Uint8Array;
}
function decodePng(buf: Buffer): DecodedPng {
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idats: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const bpp = colorType === 2 ? 3 : 4;
  const stride = width * bpp;
  const pixels = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]!;
      const a = x >= bpp ? pixels[outStart + x - bpp]! : 0;
      const b = y > 0 ? pixels[outStart - stride + x]! : 0;
      const c = y > 0 && x >= bpp ? pixels[outStart - stride + x - bpp]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        recon = (val + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      pixels[outStart + x] = recon;
    }
  }
  return { width, height, bpp, pixels };
}
function sampleRuleDeviceRows(img: DecodedPng, xStart: number, xEnd: number, centerPy: number, halfWin: number): number[] {
  const y0 = Math.max(0, centerPy - halfWin);
  const y1 = Math.min(img.height - 1, centerPy + halfWin);
  const medians: Array<{ py: number; val: number }> = [];
  for (let py = y0; py <= y1; py++) {
    const vals: number[] = [];
    for (let px = xStart; px <= xEnd; px++) {
      const idx = (py * img.width + px) * img.bpp;
      vals.push(0.2126 * img.pixels[idx]! + 0.7152 * img.pixels[idx + 1]! + 0.0722 * img.pixels[idx + 2]!);
    }
    vals.sort((a, b) => a - b);
    medians.push({ py, val: vals[Math.floor(vals.length / 2)]! });
  }
  const topBg = (medians[0]!.val + medians[1]!.val) / 2;
  const botBg = (medians[medians.length - 2]!.val + medians[medians.length - 1]!.val) / 2;
  const deltas = medians.map((m) => ({
    py: m.py,
    delta: Math.min(Math.abs(m.val - topBg), Math.abs(m.val - botBg)),
  }));
  const maxDelta = Math.max(...deltas.map((d) => d.delta));
  const thresh = Math.max(2.0, maxDelta * 0.25);
  return deltas.filter((d) => d.delta >= thresh).map((d) => d.py);
}
async function assertCmpRulePixelAlignment(
  page: Page,
  containerId: "origBody" | "readerBody",
  side: "end" | "both" | "start",
  label: string,
): Promise<void> {
  await page.evaluate(
    ({ cid, s }) => {
      const root = document.getElementById(cid)!;
      const scroller = root.querySelector<HTMLElement>(".cmp-scroll")!;
      if (s === "end") scroller.scrollLeft = 0;
      else if (s === "start") scroller.scrollLeft = scroller.scrollWidth;
      else scroller.scrollLeft = Math.round((scroller.scrollWidth - scroller.clientWidth) / 2);
      scroller.dispatchEvent(new Event("scroll"));
    },
    { cid: containerId, s: side },
  );
  await Bun.sleep(100);
  const geom = await page.evaluate((cid) => {
    const root = document.getElementById(cid)!;
    const frame = root.querySelector<HTMLElement>(".cmp-box")!;
    const fr = frame.getBoundingClientRect();
    const padTop = fr.top + frame.clientTop;
    const rows = [...frame.querySelectorAll<HTMLElement>("tbody > tr")].map((tr) => tr.getBoundingClientRect().top);
    const expectedRuleYs = rows.map((rt) => Math.max(0, Math.round(rt - 0.5) - Math.round(padTop)));
    const rawRules = frame.style.getPropertyValue("--md-row-rules");
    const paintedTopYs = [...new Set([...rawRules.matchAll(/top (\d+)px/g)].map((m) => Number(m[1])))];
    return {
      overflow: frame.dataset.overflow ?? "",
      left: fr.left + frame.clientLeft,
      right: fr.right - frame.clientLeft,
      rows,
      expectedRuleYs,
      paintedTopYs,
      vpH: window.innerHeight,
    };
  }, containerId);
  expect(geom.overflow === side, `${label}: expected data-overflow="${side}", got "${geom.overflow}"`);
  expect(
    JSON.stringify(geom.paintedTopYs) === JSON.stringify(geom.expectedRuleYs),
    `${label}: --md-row-rules Y mismatch (expected=${JSON.stringify(geom.expectedRuleYs)} vs painted=${JSON.stringify(geom.paintedTopYs)})`,
  );
  const dpr = 2;
  const img = decodePng(await page.screenshot({ animations: "disabled" }));
  const midX0 = Math.round((geom.left + 64) * dpr);
  const midX1 = Math.round((geom.left + 96) * dpr);
  const rightX0 = Math.round((geom.right - 22) * dpr);
  const rightX1 = Math.round((geom.right - 6) * dpr);
  const leftX0 = Math.round((geom.left + 6) * dpr);
  const leftX1 = Math.round((geom.left + 22) * dpr);
  let verified = 0;
  for (let i = 0; i < geom.rows.length; i++) {
    const cssY = Math.round(geom.rows[i]! - 0.5);
    if (cssY < 10 || cssY > geom.vpH - 10) continue;
    const centerPy = Math.round(cssY * dpr);
    const midPys = sampleRuleDeviceRows(img, midX0, midX1, centerPy, 6);
    if (midPys.length === 0) continue;
    expect(midPys.length === dpr, `${label} row[${i}]: expected thickness ${dpr}, got ${midPys.length}`);
    if (side === "end" || side === "both") {
      const rightPys = sampleRuleDeviceRows(img, rightX0, rightX1, centerPy, 6);
      expect(
        JSON.stringify(rightPys) === JSON.stringify(midPys),
        `${label} row[${i}]: right edge rule drifted/doubled (mid=${JSON.stringify(midPys)} vs right=${JSON.stringify(rightPys)})`,
      );
    }
    if (side === "start" || side === "both") {
      const leftPys = sampleRuleDeviceRows(img, leftX0, leftX1, centerPy, 6);
      expect(
        JSON.stringify(leftPys) === JSON.stringify(midPys),
        `${label} row[${i}]: left edge rule drifted/doubled (mid=${JSON.stringify(midPys)} vs left=${JSON.stringify(leftPys)})`,
      );
    }
    verified++;
  }
  expect(verified >= 2, `${label}: expected >= 2 verified rules, got ${verified}`);
}
async function verifyEdgeFadeTransitions(page: Page, containerId: "origBody" | "readerBody", label: string): Promise<void> {
  const states = await page.evaluate(async (cid) => {
    const root = document.getElementById(cid)!;
    const box = root.querySelector<HTMLElement>(".cmp-box")!;
    const scroller = root.querySelector<HTMLElement>(".cmp-scroll")!;
    const max = scroller.scrollWidth - scroller.clientWidth;
    scroller.scrollLeft = 0;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(r));
    const start = box.dataset.overflow ?? "";
    scroller.scrollLeft = Math.round(max / 2);
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(r));
    const mid = box.dataset.overflow ?? "";
    scroller.scrollLeft = max;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(r));
    const end = box.dataset.overflow ?? "";
    scroller.scrollLeft = 0;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((r) => requestAnimationFrame(r));
    return { max, start, mid, end, reset: box.dataset.overflow ?? "" };
  }, containerId);
  expect(
    states.max > 0 && states.start === "end" && states.mid === "both" && states.end === "start" && states.reset === "end",
    `${label}: edge-fade transition mismatch ${JSON.stringify(states)}`,
  );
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
  await page.addInitScript(() => {
    const OrigRO = window.ResizeObserver;
    const OrigMO = window.MutationObserver;
    const stats = { roCreated: 0, roDisconnected: 0, moCreated: 0, moDisconnected: 0 };
    (window as unknown as { __obsStats: typeof stats }).__obsStats = stats;
    window.ResizeObserver = class extends OrigRO {
      private _done = false;
      constructor(cb: ResizeObserverCallback) {
        super(cb);
        stats.roCreated++;
      }
      override disconnect() {
        if (!this._done) {
          this._done = true;
          stats.roDisconnected++;
        }
        return super.disconnect();
      }
    };
    window.MutationObserver = class extends OrigMO {
      private _done = false;
      private _isDocSubtree = false;
      override observe(target: Node, options?: MutationObserverInit) {
        if (target === document.documentElement && options?.childList && options?.subtree && !this._isDocSubtree) {
          this._isDocSubtree = true;
          stats.moCreated++;
        }
        return super.observe(target, options);
      }
      override disconnect() {
        if (this._isDocSubtree && !this._done) {
          this._done = true;
          stats.moDisconnected++;
        }
        return super.disconnect();
      }
    };
  });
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
  const activeBeforeOrig = await page.evaluate(() => {
    const s = (window as unknown as { __obsStats: { roCreated: number; roDisconnected: number; moCreated: number; moDisconnected: number } }).__obsStats;
    return { ro: s.roCreated - s.roDisconnected, mo: s.moCreated - s.moDisconnected };
  });
  await openOrig(page);
  t = await probeTable(page);
  expect(t.layout === "cols" && t.columns.length === 3, "C2: three columns in #origBody");
  expect(
    t.aboveOpts && t.tableOverflowX > 0 && t.overflow === "end" && t.rowRules.length > 0 && t.boxSpill <= 0.5 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1,
    `C2: 3-col scrolls with edge-fade & 0px page overflow at 412px ${JSON.stringify(t)}`,
  );
  // Natural Japanese wrapping: no 1-char orphan break on 外付けディスク, no katakana split on インターネット
  expect(t.headerLines.some((ls) => ls.length === 1 && ls[0] === "外付けディスク"), `C2: 外付けディスク stays on 1 line (${JSON.stringify(t.headerLines)})`);
  expect(t.firstRowLines.some((ls) => ls.some((line) => line.includes("インターネット"))), `C2: インターネット not split mid-word (${JSON.stringify(t.firstRowLines)})`);
  await verifyEdgeFadeTransitions(page, "origBody", "C2 412px #origBody");
  await scrollOrigToCompare(page);
  await assertCmpRulePixelAlignment(page, "origBody", "end", "C2 412px #origBody end");
  await assertCmpRulePixelAlignment(page, "origBody", "both", "C2 412px #origBody both");
  await assertCmpRulePixelAlignment(page, "origBody", "start", "C2 412px #origBody start");
  // Reset scrollLeft to 0 before taking the resting screenshot
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("#origBody .cmp-scroll")!;
    scroller.scrollLeft = 0;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await Bun.sleep(100);
  await shot(page, "mobile-dark-orig-three-412.png");

  // Real CDP horizontal touch drag on .cmp-scroll scrolls table without dismissing #origSheet
  const cdp = await context.newCDPSession(page);
  const scrollerBox = (await page.locator("#origBody .cmp-scroll").boundingBox())!;
  const dragX = scrollerBox.x + scrollerBox.width - 36;
  const dragY = scrollerBox.y + scrollerBox.height / 2;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: dragX, y: dragY, id: 1 }] });
  for (let i = 1; i <= 10; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: dragX - i * 18, y: dragY + i * 1.2, id: 1 }] });
    await Bun.sleep(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await Bun.sleep(200);
  const afterHDrag = await page.evaluate(() => ({
    open: !document.getElementById("origBackdrop")!.hidden,
    scrollLeft: document.querySelector<HTMLElement>("#origBody .cmp-scroll")?.scrollLeft ?? 0,
    overflow: document.querySelector<HTMLElement>("#origBody .cmp-box")?.dataset.overflow ?? "",
  }));
  expect(afterHDrag.open && afterHDrag.scrollLeft > 0, `C2: CDP horizontal touch drag scrolled without closing #origSheet (${JSON.stringify(afterHDrag)})`);

  // Real CDP downward swipe from #origBody top (scrollTop === 0) dismisses #origSheet and releases observers
  await page.evaluate(() => { document.getElementById("origBody")!.scrollTop = 0; });
  const bodyBox = (await page.locator("#origBody").boundingBox())!;
  const pullX = bodyBox.x + bodyBox.width / 2;
  const pullY = bodyBox.y + 30;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pullX, y: pullY, id: 2 }] });
  for (let i = 1; i <= 10; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: pullX, y: pullY + i * 26, id: 2 }] });
    await Bun.sleep(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
  const afterPullClose = await page.evaluate(() => {
    const s = (window as unknown as { __obsStats: { roCreated: number; roDisconnected: number; moCreated: number; moDisconnected: number } }).__obsStats;
    return {
      ro: s.roCreated - s.roDisconnected,
      mo: s.moCreated - s.moDisconnected,
      origChildren: document.getElementById("origBody")!.childNodes.length,
    };
  });
  expect(
    afterPullClose.origChildren === 0 && afterPullClose.ro === activeBeforeOrig.ro && afterPullClose.mo === activeBeforeOrig.mo,
    `C2: closing #origSheet via pull releases observers (${JSON.stringify({ activeBeforeOrig, afterPullClose })})`,
  );

  // Re-open cleanly and test 393px & 360px + Escape close observer cleanup
  await openOrig(page);
  for (const vp of [MID_PHONE, NARROW]) {
    await page.setViewportSize(vp);
    await Bun.sleep(350);
    t = await probeTable(page);
    expect(
      t.tableOverflowX > 0 && t.overflow === "end" && t.boxSpill <= 0.5 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1,
      `C2: 3-col scrolls with edge-fade & 0px overflow at ${vp.width}px ${JSON.stringify(t)}`,
    );
    await verifyEdgeFadeTransitions(page, "origBody", `C2 ${vp.width}px #origBody`);
  }
  await page.setViewportSize(PHONE);
  await page.keyboard.press("Escape");
  await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
  const afterEscClose = await page.evaluate(() => {
    const s = (window as unknown as { __obsStats: { roCreated: number; roDisconnected: number; moCreated: number; moDisconnected: number } }).__obsStats;
    return { ro: s.roCreated - s.roDisconnected, mo: s.moCreated - s.moDisconnected, origChildren: document.getElementById("origBody")!.childNodes.length };
  });
  expect(
    afterEscClose.origChildren === 0 && afterEscClose.ro === activeBeforeOrig.ro && afterEscClose.mo === activeBeforeOrig.mo,
    `C2: closing #origSheet via Escape releases observers (${JSON.stringify({ activeBeforeOrig, afterEscClose })})`,
  );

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
    expect(
      dt.tableOverflowX > 0 && dt.overflow === "end" && dt.boxSpill <= 0.5 && dt.bodyOverflowX <= 1 && dt.pageOverflowX <= 1,
      `C2 desktop ${mode}: reader 3-col scrolls with edge-fade & 0px overflow (${JSON.stringify(dt)})`,
    );
    expect(dt.headerLines.some((ls) => ls.length === 1 && ls[0] === "外付けディスク"), `C2 desktop ${mode}: 外付けディスク stays on 1 line`);
    expect(dt.firstRowLines.some((ls) => ls.some((line) => line.includes("インターネット"))), `C2 desktop ${mode}: インターネット not split mid-word`);
    await verifyEdgeFadeTransitions(dPage, "readerBody", `C2 desktop ${mode} #readerBody`);
    await scrollOrigToCompare(dPage, "readerBody");
    await shot(dPage, `desktop-${mode}-reader-three-1440.png`);
  }
  // Desktop modal (#origSheet) at 1024px (< 1200px breakpoint)
  await dPage.setViewportSize({ width: 1024, height: 800 });
  await dPage.goto(base + "?design=standard&scheme=smoke&mode=dark", { waitUntil: "load" });
  await waitCard(dPage, "写真のバックアップ先");
  await openOrig(dPage);
  const mt = await probeTable(dPage, "origBody");
  expect(mt.layout === "cols" && mt.columns.length === 3 && mt.boxSpill <= 0.5 && mt.bodyOverflowX <= 1 && mt.pageOverflowX <= 1, `C2 desktop modal 1024px: ${JSON.stringify(mt)}`);
  await desktopCtx.close();

  // C2-motion (R2 P1-1 regression): reducedMotion "no-preference" arrival animation resync @2x
  const waitAnimsSettled = async (p: Page, rootSel: string) => {
    await p.evaluate(async (sel) => {
      const target = document.querySelector(sel);
      const anims = target ? target.getAnimations({ subtree: true }) : [];
      await Promise.allSettled(anims.map((a) => a.finished));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, rootSel);
    await Bun.sleep(150);
  };
  for (const mode of ["dark", "light"] as const) {
    const mobMotionCtx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      hasTouch: true,
      isMobile: true,
      serviceWorkers: "block",
      reducedMotion: "no-preference",
    });
    const mp = await mobMotionCtx.newPage();
    await mp.goto(base + `?design=standard&scheme=smoke&mode=${mode}`, { waitUntil: "load" });
    await waitCard(mp, "写真のバックアップ先");
    await mp.locator('#card [data-testid="card-original-btn"]').click();
    await mp.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    await Bun.sleep(650);
    await waitAnimsSettled(mp, "#origBackdrop");
    await scrollOrigToCompare(mp, "origBody");
    for (const side of ["end", "both", "start"] as const) {
      await assertCmpRulePixelAlignment(mp, "origBody", side, `C2-motion 412x915@2x ${mode} #origSheet ${side}`);
    }
    await mobMotionCtx.close();
  }
  for (const mode of ["light", "dark"] as const) {
    const deskMotionCtx = await browser.newContext({
      viewport: DESKTOP,
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "no-preference",
    });
    const dp = await deskMotionCtx.newPage();
    await dp.goto(base + `?design=standard&scheme=smoke&mode=${mode}`, { waitUntil: "load" });
    await waitCard(dp, "写真のバックアップ先");
    await dp.locator('#card [data-testid="card-original-btn"]').click();
    await dp.locator('#reader:not([hidden]) #readerBody [data-testid="option-compare"]').waitFor({ timeout: 5_000 });
    await Bun.sleep(450);
    await waitAnimsSettled(dp, "#reader");
    await scrollOrigToCompare(dp, "readerBody");
    for (const side of ["end", "both", "start"] as const) {
      await assertCmpRulePixelAlignment(dp, "readerBody", side, `C2-motion 1440x900@2x ${mode} #readerBody ${side}`);
    }
    await deskMotionCtx.close();
  }
  console.log("  ✓ C2 three options scroll cleanly with edge fade across 360 / 393 / 412px (#origSheet) and 1024 / 1440px (desktop modal & #readerBody), incl. no-preference motion @2x pixel alignment");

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
    expect(t.tableOverflowX > 0 && t.overflow === "end" && t.boxSpill <= 0.5 && t.bodyOverflowX <= 1 && t.pageOverflowX <= 1, `C7 ${theme.name}: 3-col scrolls with edge fade & 0px overflow ${JSON.stringify(t)}`);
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
