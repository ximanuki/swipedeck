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
//       every part meets WCAG AA contrast, the line has no frame or fill (only a left bar of 3:1 and a
//       small mark), the default leads the label, the countdown is one tight group (bold numbers in
//       the units' colour; in terminal's monospace the numbers stand out by colour), brackets sit
//       tight, the date, "まで" and the middle dot take small even gaps, going ahead takes the theme's
//       accent hue and a stop a grey bar.
//   T16 a notification tap that opens a card set aside with 後で, in the moment another dated card comes
//       back: the tapped card opens and the other card's 「戻りました」 notice still shows.
// Captures @2x shots into .jade/u2-shots-r11/ (untracked).
// Runs standalone (`bun tests/e2e/on-timeout.e2e.ts`).

import "../isolate-data-dir";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createMcpHandler } from "../../src/mcp/protocol";
import { BotAvatars } from "../../src/server/bot-avatars";
import { INBOX_TIMEOUT_GRACE_MS } from "../../src/server/inbox";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const SHOTS = join(resolve(import.meta.dir, "../.."), ".jade", "u2-shots-r11");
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
  /** Space from the label's last letter to the colon's box, and from the colon's box to the default, in ems. */
  colonSides: [number, number];
  /** The deadline group's text (must not open with a bracket). */
  whenText: string;
  icons: number;
  /** The mark sits before the label, on the first row. */
  iconFirst: boolean;
  /** No border (other than the left bar), no shadow, no fill, no rounded corners. */
  frameless: boolean;
  /** WCAG contrast of the left bar against the card. */
  barContrast: number;
  /** Advance from the letter before 「 to the letter after it, in ems (the bracket's own space included). */
  bracketGapEm: number;
  /** Space between "残り" and the first number, in ems. */
  countdownSpaceEm: number;
  /** Luminance ratio of the default against the decision heading (a quiet line must differ). */
  valueVsHeading: number;
  /** Luminance ratio of the line's surface against the card behind it. */
  surfaceVsCard: number;
  /** Luminance ratio of the countdown numbers against the text around them. */
  numbersVsText: number;
  /** The numbers' colour differs from the units' (luminance or hue). */
  numbersColored: boolean;
  /** Label weight (the default must outweigh it). */
  keyWeight: number;
  /** Luminance ratio of the default against the label. */
  valueVsKey: number;
  /** Largest channel spread of the bar and of the mark (0 = grey, a hue is well above 40). */
  barChroma: number;
  iconChroma: number;
  /** Space between the date and the time ("12/17" | "08:59"), in ems, ink to ink. */
  dateTimeGapEm: number;
  /** Space between "08:59" and "まで", in ems, ink to ink. */
  timeKanaGapEm: number;
  /** From "で" to "残" across the middle dot, in ems (the dot's own ink included). */
  dotSpanEm: number;
  /** The first character of every row of the default after the first (a row must not start with 」). */
  valueRowStarts: string[];
  /** Colour of the countdown numbers and of the default. */
  numberColor: string;
  /** Space on each side of every countdown number (残り|1|時間|58|分), box to box, in ems. */
  numberSidesEm: number[];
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
    const svg = line.querySelector("svg");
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
    const lineStyle = getComputedStyle(line);
    /** The first character of each row after the first, over every text node under `root`. */
    const rowStarts = (root: Element): string[] => {
      const starts: string[] = [];
      let lastTop: number | null = null;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        for (let i = 0; i < t.length; i++) {
          const r = document.createRange();
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          const rect = r.getBoundingClientRect();
          if (!rect.width && !rect.height) continue;
          if (lastTop !== null && rect.top > lastTop + 4) starts.push(t.data[i]!);
          lastTop = rect.top;
        }
      }
      return starts;
    };
    const charBox = (node: Node, i: number) => {
      const r = document.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + 1);
      return r.getBoundingClientRect();
    };
    // The text node right before 「 and right after it ("推奨" | 「 | "月曜の朝").
    const open = value.querySelector(".tl-open");
    let bracketGapEm = 0;
    // The bracket sits inside the option name's .tl-quote: the letter before it is just outside that.
    const beforeNode = open?.parentElement?.classList.contains("tl-quote") && !open.previousSibling ? open.parentElement.previousSibling : open?.previousSibling;
    if (open && beforeNode?.nodeType === 3 && open.nextSibling?.nodeType === 3) {
      const before = beforeNode as Text;
      const after = open.nextSibling as Text;
      bracketGapEm = Math.round(((charBox(after, 0).left - charBox(before, before.length - 1).right) / fontPxOf(value)) * 100) / 100;
    }
    function fontPxOf(el: Element) {
      return parseFloat(getComputedStyle(el).fontSize);
    }
    const firstNum = cd.querySelector(".cd-n");
    const lead = cd.firstChild;
    const countdownSpaceEm = firstNum && lead && lead.nodeType === 3
      ? Math.round(((firstNum.getBoundingClientRect().left - charBox(lead, (lead as Text).length - 1).right) / fontPxOf(cd)) * 100) / 100
      : 0;
    const barRgb = over(rgba(lineStyle.borderLeftColor), backdrop(line));
    const barContrast = ratio(lum(barRgb), lum(backdrop(line)));
    const chroma = (rgb: [number, number, number]) => Math.max(...rgb) - Math.min(...rgb);
    const textOf = (root: Element, pred: (t: Text) => boolean) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) if (pred(t)) return t;
      return null;
    };
    const atEl = q(".tl-at");
    const dateText = atEl.firstChild as Text;
    const timeText = atEl.lastChild as Text;
    const madeText = textOf(when, (t) => t.data.startsWith("まで"));
    const sep = when.querySelector(".tl-sep");
    const zanText = cd.firstChild as Text;
    const em = (px: number, el: Element) => Math.round((px / fontPxOf(el)) * 100) / 100;
    const dateTimeGapEm = dateText && timeText && dateText !== timeText ? em(charBox(timeText, 0).left - charBox(dateText, dateText.length - 1).right, atEl) : 0;
    const timeKanaGapEm = madeText ? em(charBox(madeText, 0).left - charBox(timeText, timeText.length - 1).right, when) : 0;
    const dotSpanEm = madeText && sep && zanText?.nodeType === 3 ? em(charBox(zanText, 0).left - charBox(madeText, madeText.length - 1).right, when) : 0;
    const svgColor = svg ? over(rgba(getComputedStyle(svg).color), backdrop(line)) : ([0, 0, 0] as [number, number, number]);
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
      contrast: { key: contrastOf(q(".tl-k")), value: contrastOf(value), at: contrastOf(q(".tl-at")), remaining: contrastOf(cd), ...(n ? { numbers: contrastOf(n) } : {}) },
      countdownPlain: parseFloat(cdStyle.borderTopWidth) === 0 && parseFloat(cdStyle.borderTopLeftRadius) === 0 && rgba(cdStyle.backgroundColor)[3] === 0,
      bar: parseFloat(getComputedStyle(line).borderLeftWidth),
      valueWeight: Number(getComputedStyle(value).fontWeight),
      numberWeight: n ? Number(getComputedStyle(n).fontWeight) : 0,
      unitWeight: Number(cdStyle.fontWeight),
      snoozeLabel: snooze?.textContent ?? "",
      color: getComputedStyle(value).color,
      colonGapEm: Math.round(((valueRects[0]!.left - lastLetter.right) / fontPx) * 100) / 100,
      colonSides: (() => {
        // Ink, not boxes: where each glyph's drawing starts and ends inside its box (canvas metrics in the
        // element's own font), so a colon drawn off-centre in its em still counts as off-centre.
        const ctx = document.createElement("canvas").getContext("2d")!;
        const ink = (ch: string, el: Element) => {
          const cs = getComputedStyle(el);
          // The font shorthand reads "" when a sub-property has no shorthand form: build it.
          ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
          const m = ctx.measureText(ch);
          return { left: -m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight };
        };
        const colonEl = q(".tl-colon");
        const c = colonEl.getBoundingClientRect();
        const ci = ink(colonEl.textContent!, colonEl);
        const li = ink(keyText.data[keyText.length - 1]!, q(".tl-k"));
        const valueEl = q(".tl-v");
        const vi = ink(valueEl.textContent!.trim()[0]!, valueEl);
        const before = c.left + ci.left - (lastLetter.left + li.right);
        const after = valueRects[0]!.left + vi.left - (c.left + ci.right);
        return [Math.round((before / fontPx) * 100) / 100, Math.round((after / fontPx) * 100) / 100] as [number, number];
      })(),
      whenText: when.textContent!,
      valueRowStarts: rowStarts(value),
      numberColor: n ? getComputedStyle(n).color : "",
      icons: line.querySelectorAll("svg").length,
      iconFirst: !!svg && line.querySelector(".tl-head")!.firstElementChild === svg && Math.abs(svg.getBoundingClientRect().top - keyBox.top) < 8,
      frameless:
        parseFloat(lineStyle.borderTopWidth) === 0 && parseFloat(lineStyle.borderRightWidth) === 0 && parseFloat(lineStyle.borderBottomWidth) === 0 &&
        lineStyle.boxShadow === "none" && rgba(lineStyle.backgroundColor)[3] === 0 && parseFloat(lineStyle.borderTopLeftRadius) === 0,
      barContrast,
      bracketGapEm,
      countdownSpaceEm,
      valueVsHeading: ratio(lumOf(getComputedStyle(value).color, value), lumOf(getComputedStyle(decideEl).color, decideEl)),
      surfaceVsCard: ratio(lineSurface, cardSurface),
      numbersVsText: n ? ratio(lumOf(getComputedStyle(n).color, n), lumOf(cdStyle.color, cd)) : 1,
      numbersColored: !!n && getComputedStyle(n).color !== cdStyle.color,
      keyWeight: Number(getComputedStyle(q(".tl-k")).fontWeight),
      valueVsKey: ratio(lumOf(getComputedStyle(value).color, value), lumOf(getComputedStyle(q(".tl-k")).color, q(".tl-k"))),
      barChroma: chroma(barRgb),
      iconChroma: chroma(svgColor),
      dateTimeGapEm,
      timeKanaGapEm,
      dotSpanEm,
      numberSidesEm: [...cd.querySelectorAll<HTMLElement>(".cd-n")].flatMap((num) => {
        const b = num.getBoundingClientRect();
        const prev = num.previousSibling?.nodeType === 3 ? (num.previousSibling as Text) : (num.previousSibling?.previousSibling as Text | null);
        const next = num.nextSibling as Text | null;
        const sides: number[] = [];
        if (prev?.nodeType === 3 && prev.length) sides.push(em(b.left - charBox(prev, prev.length - 1).right, cd));
        if (next?.nodeType === 3 && next.length) sides.push(em(charBox(next, 0).left - b.right, cd));
        return sides;
      }),
    };
  });
}

/**
 * 戻せない選択肢あり and its lock against what is painted behind them (alpha blended up the tree), how far
 * the label's colour is from grey (0-255), and the corners of the comparison table and of the card.
 */
function probeRisk(page: Page) {
  return page.evaluate(() => {
    const label = document.querySelector<HTMLElement>('#card [data-testid="risk-banner"] .risk-left > span:last-child');
    const lock = document.querySelector<Element>('#card [data-testid="risk-banner"] .risk-left .line-icon');
    if (!label || !lock) return null;
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string): [number, number, number, number] => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = "#000";
      canvas.fillStyle = c;
      canvas.fillRect(0, 0, 1, 1);
      const d = canvas.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const lum = (rgb: number[]) => {
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(rgb[0]!) + 0.7152 * f(rgb[1]!) + 0.0722 * f(rgb[2]!);
    };
    const ink = (el: Element) => {
      let back = [255, 255, 255];
      const chain: Element[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) chain.push(n);
      for (const n of chain.reverse()) {
        const bg = rgba(getComputedStyle(n).backgroundColor);
        if (bg[3] > 0) back = [0, 1, 2].map((i) => bg[i]! * bg[3] + back[i]! * (1 - bg[3]));
      }
      const fg = rgba(getComputedStyle(el).color);
      const fore = [0, 1, 2].map((i) => fg[i]! * fg[3] + back[i]! * (1 - fg[3]));
      const [a, b] = [lum(fore), lum(back)].sort((x, y) => y - x);
      return { ratio: Math.round(((a! + 0.05) / (b! + 0.05)) * 100) / 100, chroma: Math.round(Math.max(...fore) - Math.min(...fore)), color: getComputedStyle(el).color };
    };
    const l = ink(label);
    const k = ink(lock);
    const table = document.querySelector<HTMLElement>("#origBody .cmp-box") ?? document.querySelector<HTMLElement>("#card .cmp-box");
    return {
      label: l.ratio,
      lock: k.ratio,
      chroma: l.chroma,
      sameInk: l.color === k.color,
      tableRadius: table ? parseFloat(getComputedStyle(table).borderTopLeftRadius) : null,
      cardRadius: parseFloat(getComputedStyle(document.getElementById("card")!).borderTopLeftRadius),
    };
  });
}

/** The notice banner against the deck frame behind it (the empty-deck panel or the card). */
async function probeBanner(page: Page) {
  return page.evaluate(() => {
    const msg = document.getElementById("arenaMsg")!;
    const card = document.getElementById("card")!;
    const onCard = !card.hidden;
    const frame = onCard ? card : document.getElementById("queueZero")!;
    const m = msg.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    const ms = getComputedStyle(msg);
    const fs = getComputedStyle(frame);
    // Every character of the sentence (text and bracket spans, not the button), with its box.
    const chars: Array<{ ch: string; rect: DOMRect }> = [];
    const walk = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest("button") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
      for (let i = 0; i < n.length; i++) {
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + 1);
        const rect = r.getBoundingClientRect();
        if (rect.width || rect.height) chars.push({ ch: n.data[i]!, rect });
      }
    }
    const starts: string[] = [];
    for (let i = 1; i < chars.length; i++) if (chars[i]!.rect.top > chars[i - 1]!.rect.top + 4) starts.push(chars[i - 1]!.ch + chars[i]!.ch);
    // From the letter before an opening bracket to the letter after it, in ems (as on the card's line).
    const fontPx = parseFloat(ms.fontSize);
    const bracketGaps: Array<{ gap: number; latin: boolean }> = [];
    for (let i = 1; i + 1 < chars.length; i++) {
      if (!"「『".includes(chars[i]!.ch) || chars[i - 1]!.rect.top !== chars[i + 1]!.rect.top) continue;
      bracketGaps.push({ gap: Math.round(((chars[i + 1]!.rect.left - chars[i - 1]!.rect.right) / fontPx) * 100) / 100, latin: /[A-Za-z0-9]/.test(chars[i - 1]!.ch) });
    }
    // The sentence row by row (the last row must not be "です。" alone).
    const rows: string[] = [];
    for (let i = 0; i < chars.length; i++) {
      if (!i || chars[i]!.rect.top > chars[i - 1]!.rect.top + 4) rows.push("");
      rows[rows.length - 1] += chars[i]!.ch;
    }
    // What the banner covers: the card's head and heading must stay clear of it.
    const head = onCard ? document.querySelector("#card .card-head")!.getBoundingClientRect() : null;
    return {
      text: chars.map((c) => c.ch).join("").trim(),
      onCard,
      gap: { top: Math.round(m.top - f.top), left: Math.round(m.left - f.left), right: Math.round(f.right - m.right) },
      below: Math.round(f.top - m.bottom),
      headTop: head ? Math.round(head.top) : null,
      bannerBottom: Math.round(m.bottom),
      border: parseFloat(ms.borderTopWidth) + parseFloat(ms.borderLeftWidth),
      shadow: ms.boxShadow,
      radius: parseFloat(ms.borderTopLeftRadius),
      frameRadius: parseFloat(fs.borderTopLeftRadius),
      sameCurve: ms.getPropertyValue("corner-shape") === fs.getPropertyValue("corner-shape"),
      bracketGaps,
      backPeeks: [...document.querySelectorAll<HTMLElement>("#cardBack1, #cardBack2")].filter((b) => !b.hidden && getComputedStyle(b).visibility !== "hidden").length,
      rowStarts: starts,
      rows: rows.map((r) => r.trim()),
      /** The banner's left and right edges against the frame's (the same column). */
      sides: [Math.round(m.left - f.left), Math.round(f.right - m.right)],
    };
  });
}

/**
 * The banner never draws a line of its own (one line only: the frame's). Over a card and on the empty deck
 * alike it takes its own row above the frame, which moves down, so nothing is under it and it is never a
 * box nested just inside the frame. Brackets sit as tight as on the card, a little looser after #11.
 */
function checkBanner(b: Awaited<ReturnType<typeof probeBanner>>, where: string, terminal = false): void {
  expect(b.border === 0 && b.shadow === "none", `${where}: the banner has no outline or shadow (border ${b.border}, shadow ${b.shadow})`);
  expect(b.below >= 6, `${where}: the ${b.onCard ? "card" : "empty-deck panel"} starts below the banner (${b.below}px)`);
  expect(Math.abs(b.sides[0]! - b.sides[1]!) <= 1 && Math.abs(b.sides[0]!) <= 1, `${where}: the banner lines up with the frame under it (${JSON.stringify(b.sides)})`);
  if (b.onCard) {
    expect(b.headTop !== null && b.headTop > b.bannerBottom, `${where}: the card head is not under the banner (head ${b.headTop}, banner bottom ${b.bannerBottom})`);
    expect(b.backPeeks === 0, `${where}: no rear-card peeks between the banner and the card (${b.backPeeks})`);
  }
  expect(b.bracketGaps.length > 0 && b.bracketGaps.every(({ gap, latin }) => (latin ? gap >= 0.3 && gap <= 0.7 : terminal ? gap >= 0.6 && gap <= 0.85 : gap <= 0.45)), `${where}: brackets sit as tight as on the card, a little looser after a digit (${JSON.stringify(b.bracketGaps)}em)`);
  const lastRow = b.rows[b.rows.length - 1] ?? "";
  expect(b.rows.length === 1 || Array.from(lastRow).length > 4, `${where}: the last row is never a few letters alone like "です。" (${JSON.stringify(b.rows)})`);
  expect(/。$/.test(b.text), `${where}: the notice ends with a full stop (${b.text})`);
  expect(!b.rowStarts.some((p) => p === "回答" || p === "届い" || /^.[」』）、。]$/.test(p)), `${where}: no row breaks inside a word or starts with closing punctuation (${JSON.stringify(b.rowStarts)})`);
}

/** Pixels from the bottom of the card header to the first thing under it (the question, or the risk band above it). */
function probeHeadGap(page: Page): Promise<number> {
  return page.evaluate(() => {
    const head = document.querySelector("#card .card-head")!.getBoundingClientRect();
    // The first thing under the head: the question, or the "cannot be undone" band above it.
    const tops = [...document.querySelectorAll<HTMLElement>('#card [data-testid="card-decide"], #card .risk-band, #card .risk-note')]
      .filter((e) => e.getClientRects().length > 0)
      .map((e) => e.getBoundingClientRect().top);
    return Math.round(Math.min(...tops) - head.bottom);
  });
}

/** The visual rules every "if no reply" line keeps, in every theme. */
function checkLine(line: LineProbe | null, where: string, action: "recommended" | "quiet"): asserts line is LineProbe {
  expect(line, `${where}: the line is on the card`);
  expect(line.key === "返事がなければ:", `${where}: the label ends with a colon (got ${line.key})`);
  // Ink to ink, the colon sits a little closer to ば (its dakuten reaches past its body at the top right),
  // so the two spaces look the same at the colon's height: never the old tight-before, wide-after.
  const [cb, ca] = line.colonSides;
  expect(ca - cb >= 0.05 && ca - cb <= 0.3 && cb >= 0.1, `${where}: the colon's two spaces read the same (${JSON.stringify(line.colonSides)}em ink to ink)`);
  expect(line.countdownInLine && line.headerCountdowns === 0, `${where}: the countdown is on the line, not beside the name`);
  expect(line.rightAfterDecide, `${where}: right under the decision`);
  expect(line.whenFlows, `${where}: the deadline follows the text or starts the next row on the left`);
  expect(line.spill <= 0.5 && line.pageOverflowX <= 1, `${where}: fits 390px ${JSON.stringify(line)}`);
  for (const [part, ratio] of Object.entries(line.contrast)) expect(ratio >= 4.5, `${where}: ${part} contrast ${ratio} < 4.5 (WCAG AA)`);
  expect(line.countdownPlain, `${where}: the countdown is plain text, not a pill`);
  expect(/^残り\u202F\d+(日|時間|分|秒)(\u202F\d+(時間|分|秒))?$/.test(line.remaining), `${where}: countdown in units joined by narrow spaces (got ${JSON.stringify(line.remaining)})`);
  expect(line.numbers.length >= 1 && line.numberWeight > line.unitWeight, `${where}: the numbers lead (number ${line.numberWeight}, unit ${line.unitWeight})`);
  const terminal = where.includes("terminal");
  // Terminal's monospace face shows no bold, so there the numbers stand out by colour; elsewhere they
  // share the units' colour and lead by weight only.
  if (terminal) expect(line.numbersColored, `${where}: monospace numbers stand out by colour`);
  else expect(line.numbersVsText < 1.05, `${where}: numbers and units share one colour (${line.numbersVsText})`);
  expect(line.valueWeight > line.keyWeight, `${where}: the default leads the label (value ${line.valueWeight}, label ${line.keyWeight})`);
  expect(line.barContrast >= 3, `${where}: the bar is at least 3:1 against the card (${line.barContrast})`);
  expect(line.timeKanaGapEm >= 0.08 && line.timeKanaGapEm <= 0.3, `${where}: "08:59" and "まで" have a small even gap (${line.timeKanaGapEm}em)`);
  if (terminal && action === "quiet") expect(line.valueVsKey >= 1.2, `${where}: in monospace a stop's default leads its label by light (${line.valueVsKey})`);
  // The dot parts the deadline from the countdown more widely than a number from its kana.
  expect(line.dotSpanEm >= 0.6 && line.dotSpanEm <= 1 && line.dotSpanEm / 2 > line.timeKanaGapEm + 0.12, `${where}: the middle dot parts the two groups more widely than a number and its kana (${line.dotSpanEm}em from で to 残, number→kana ${line.timeKanaGapEm}em)`);
  expect(!line.valueRowStarts.some((c) => /[」』）】〕、。・]/.test(c)), `${where}: no row of the default starts with a closing bracket (${JSON.stringify(line.valueRowStarts)})`);
  expect(line.dateTimeGapEm <= 0.45, `${where}: one narrow space between date and time (${line.dateTimeGapEm}em)`);
  expect(line.snoozeLabel === "後で", `${where}: the snooze clock is named (got ${line.snoozeLabel})`);
  expect(line.colonGapEm <= 0.85, `${where}: the colon does not leave a wide gap (${line.colonGapEm}em)`);
  expect(!/^[（(「]/.test(line.whenText), `${where}: the deadline does not open with a bracket (got ${line.whenText})`);
  expect(/^\d+\/\d+ \d\d:\d\dまで・残り\u202F/.test(line.whenText), `${where}: deadline wording (got ${line.whenText})`);
  expect(line.icons === 1 && line.iconFirst, `${where}: one small mark before the label (icons ${line.icons})`);
  expect(line.frameless && line.surfaceVsCard < 1.02, `${where}: no frame, fill or corners, so it does not look like an option button (surface ${line.surfaceVsCard})`);
  expect(line.bar >= 2, `${where}: a thin bar on the left (${line.bar}px)`);
  expect(line.countdownSpaceEm <= 0.3, `${where}: "残り" and the number sit together (${line.countdownSpaceEm}em)`);
  if (terminal) expect(line.countdownSpaceEm <= 0.2, `${where}: monospace keeps the countdown gaps narrow too (${line.countdownSpaceEm}em)`);
  // Each theme's brackets take about the same visual room: proportional faces are trimmed more than monospace cells.
  if (line.value.includes("「") && !where.startsWith("T10")) {
    if (terminal) expect(line.bracketGapEm >= 0.6 && line.bracketGapEm <= 0.85, `${where}: the monospace bracket keeps some air (${line.bracketGapEm}em)`);
    else expect(line.bracketGapEm <= 0.45, `${where}: the bracket sits tight (${line.bracketGapEm}em)`);
  }
  if (action === "recommended") {
    expect(line.valueWeight >= 650, `${where}: going ahead is bold (weight ${line.valueWeight})`);
    expect(line.barChroma >= 40 && line.iconChroma >= 40, `${where}: the bar and the mark take the theme's accent hue (bar ${line.barChroma}, mark ${line.iconChroma})`);
  } else {
    // What happens at the deadline reads as strongly as going ahead does (Gemini R8): bold, full ink.
    expect(line.valueWeight >= 650, `${where}: a stop's sentence is as bold as going ahead (weight ${line.valueWeight})`);
    expect(line.valueVsHeading < 1.1, `${where}: a stop's sentence is in full ink, like going ahead (${line.valueVsHeading} against the heading)`);
    // The theme's own grey: terminal's greys lean green (about 20), a hue is well above 40.
    expect(line.barChroma <= 30, `${where}: a stop's bar stays grey (${line.barChroma})`);
    // The deadline row never outweighs the default above it.
    expect(line.numberWeight <= line.valueWeight, `${where}: a stop's countdown numbers are no bolder than its default (${line.numberWeight} vs ${line.valueWeight})`);
  }
  // Every number in the countdown has the same small space on both sides (残り 1 時間 58 分), in every theme.
  const sides = line.numberSidesEm;
  expect(sides.length >= 2 && Math.max(...sides) - Math.min(...sides) <= 0.06 && Math.min(...sides) >= 0.08 && Math.max(...sides) <= 0.3, `${where}: even space on both sides of each countdown number (${JSON.stringify(sides)}em)`);
  // The time and まで take the same space as a number and its unit.
  expect(Math.abs(line.timeKanaGapEm - sides[0]!) <= 0.1, `${where}: "08:59 まで" is spaced like the countdown (${line.timeKanaGapEm}em vs ${sides[0]}em)`);
}

const weekly = {
  agent: "DemoAgent",
  session: "newsletter",
  title: "週報の送り方",
  decide: "週報を、毎週月曜の朝に送るか、金曜の夕方に送るか",
  question: "週報はいつ送りますか?",
  options: [
    // Plan B: the deadline goes ahead only on a recommended option marked reversible.
    { label: "月曜の朝", change: "読む人の受信箱に、月曜 8 時に届く", pros: "週の予定に使える", cons: "先週の話に見える", effort: "設定 5 分", reversible: true },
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
  expect(/^残り\u202F[12]時間\u202F\d\d分$/.test(line.remaining), `T1: hours and minutes (got ${line.remaining})`);
  console.log("  ✓ T1 the line shows the default, the deadline and the countdown under the decision");

  // T2
  await cancelAll(page);
  expect((await postAsk({ ...weekly, title: "期限だけのカード", timeoutSeconds: 3600 })).status === 201, "T2: accepted");
  await waitCard(page, "期限だけのカード");
  expect((await probeLine(page)) === null, "T2: no line without onTimeout");
  expect((await page.locator('#card .card-head [data-testid="card-countdown"]').count()) === 1, "T2: the countdown stays beside the agent name");
  expect(((await page.locator('#card [data-testid="card-snooze-btn"] .snooze-label').textContent()) ?? "") === "後で", "T2: the snooze clock is named on every card, as on a card with a deadline line");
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
  expect(/^残り\u202F(29分\u202F\d\d|30分\u202F00)秒$/.test(line.remaining), `T3: minutes and seconds (got ${line.remaining})`);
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
  checkBanner(await probeBanner(page), "T7");
  const dock = await page.evaluate(() => {
    const btn = document.getElementById("openNoteDock") as HTMLButtonElement;
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const L = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
    let bg = "rgb(0, 0, 0)";
    for (let e: Element | null = btn; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (rgb(c).length === 3 || (rgb(c)[3] ?? 0) === 1) { bg = c; break; }
    }
    let opacity = 1;
    for (let e: Element | null = btn.querySelector("span:not(.dock-ico)") ?? btn; e; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
    const fg = rgb(getComputedStyle(btn).color);
    const b = rgb(bg);
    const mixed = fg.slice(0, 3).map((v, i) => v * opacity + b[i]! * (1 - opacity));
    const [hi, lo] = [L(mixed), L(b)].sort((x, y) => y - x);
    return { disabled: btn.disabled, ratio: Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100, color: getComputedStyle(btn).color, bg, opacity };
  });
  expect(!dock.disabled || dock.ratio >= 4.5, `T7: the unavailable コメント label stays readable (${JSON.stringify(dock)})`);
  console.log(`    dock コメント on the empty deck: ${JSON.stringify(dock)}`);
  await page.screenshot({ path: join(SHOTS, "expired-default-notice-390.png"), animations: "disabled" });
  await tell.click();
  await page.locator("#agentDialog[open]").waitFor({ timeout: 5_000 });
  const lostRead = (await mcpCall("get_answer", { askId: lost.body.id })).structuredContent;
  expect(lostRead.via === "default" && lostRead.answers?.[0]?.label === "月曜の朝", `T7: the agent reads the default ${JSON.stringify(lostRead)}`);
  await page.keyboard.press("Escape");
  await page.locator("#agentDialog[open]").waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
  console.log("  ✓ T7 a refused late answer says the recommended option went ahead and offers the agent's chat");

  // T8 plan B: a recommended option without reversible: true is accepted, warned about, and the line stops.
  await cancelAll(page).catch(() => {});
  const unmarked = { ...weekly, options: weekly.options.map(({ reversible: _r, ...o }) => o) };
  const unconfirmed = await postAsk({ ...unmarked, title: "戻せるか書いていないカード", timeoutSeconds: 3600, onTimeout: "recommended" });
  expect(unconfirmed.status === 201, `T8: accepted, not 400 (got ${unconfirmed.status})`);
  expect(JSON.stringify(unconfirmed.body.warnings).includes("set reversible: true"), `T8: the warning asks for reversible: true ${JSON.stringify(unconfirmed.body.warnings)}`);
  await waitCard(page, "戻せるか書いていないカード");
  line = await probeLine(page);
  checkLine(line, "T8", "quiet");
  expect(line.value === "止めて、カードを下げます", `T8: the line says it stops, not that it goes ahead (got ${line.value})`);
  console.log("  ✓ T8 plan B: without reversible: true the card is accepted with a warning and its line says it stops");

  // T9 R2 P2-2: a late answer to a card that stopped: the empty deck says it stopped, not that it went ahead.
  await cancelAll(page).catch(() => {});
  const stopped = await postAsk({ ...weekly, title: "止まるカード", timeoutSeconds: 600, onTimeout: "stop" });
  expect(stopped.status === 201, "T9: accepted");
  await waitCard(page, "止まるカード");
  await pick("金曜の夕方");
  await page.locator("#undoSecs").waitFor({ timeout: 2_000 });
  expect(app.inbox!.sweepExpired(Date.now() + 600_000) === 1, "T9: the stop ran");
  await page.locator("#sendNowBtn").evaluate((el) => (el as HTMLButtonElement).click());
  await page.locator("#queueZero", { hasText: "期限が来て、止まりました" }).waitFor({ timeout: 10_000 });
  expect(!((await page.locator("#queueZero").textContent()) ?? "").includes("既定どおりに進みました"), "T9: the empty deck does not say it went ahead");
  const stoppedBanner = await probeBanner(page);
  checkBanner(stoppedBanner, "T9");
  expect(stoppedBanner.text.includes("期限が来たため、止まりました。"), `T9: the same comma as the default notice (${stoppedBanner.text})`);
  await page.screenshot({ path: join(SHOTS, "expired-stopped-empty-deck-390.png"), animations: "disabled" });
  console.log("  ✓ T9 a late answer to a stopped card: the empty deck says it stopped");

  // T10 R2 P2-4: an option name with no break opportunity wraps inside the card.
  // The notice from T9 takes its own row above the card; close it, so the card has its usual height.
  if (await page.locator('[data-testid="arena-message"]').isVisible()) await page.locator('[data-testid="arena-message"]').click({ position: { x: 8, y: 8 } });
  for (const name of ["DEPLOY_PRODUCTION_RELEASE_CANDIDATE_2026", "X".repeat(120)]) {
    await cancelAll(page).catch(() => {});
    const title = `切れ目のない名前 ${name.length}`;
    const longAsk = await postAsk({ ...weekly, title, options: [{ ...weekly.options[0]!, label: name }, weekly.options[1]!], timeoutSeconds: 3600, onTimeout: "recommended" });
    expect(longAsk.status === 201, `T10: accepted ${JSON.stringify(longAsk.body)}`);
    await waitCard(page, title);
    line = await probeLine(page);
    checkLine(line, `T10 ${name.length}`, "recommended");
    expect(line.text.includes("」で進めます"), `T10: the closing bracket and the rest stay visible (got ${line.text})`);
    // Every option stays on the card, whole and tappable, with no scrolling: the long name is cut to a few rows.
    const fit = await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll")!.getBoundingClientRect();
      const rows = (el: Element) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      return {
        overflow: document.getElementById("card")!.dataset.overflow,
        options: [...document.querySelectorAll<HTMLElement>("#card .opts .opt")].map((o) => {
          const r = o.getBoundingClientRect();
          return { label: o.querySelector(".opt-label")!.textContent!.slice(0, 12), inView: r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1 };
        }),
        labelRows: [...document.querySelectorAll("#card .opt-label[data-unbroken]")].map((e) => [4, rows(e)] as const),
        titled: [...document.querySelectorAll<HTMLElement>("#card .opt-label[data-unbroken]")].every((e) => e.title.length === e.textContent!.length),
      };
    });
    if (!fit.options.every((o) => o.inView)) await page.screenshot({ path: join(SHOTS, `debug-t10-${name.length}.png`) });
    expect(fit.options.length === 2 && fit.options.every((o) => o.inView), `T10 ${name.length}: every option is in view (${JSON.stringify(fit)})`);
    expect(fit.labelRows.length === 1 && fit.labelRows.every(([max, n]) => n <= max) && fit.titled, `T10 ${name.length}: the long name takes at most four rows in the option, the full name in its tooltip (${JSON.stringify(fit)})`);
    expect(fit.overflow === "false", `T10 ${name.length}: the card fits without scrolling (${fit.overflow})`);
    // Also verify the compare table header in 原文 clamps unbroken names to 3 rows with full tooltip.
    await page.locator('#card [data-testid="card-original-btn"]').click();
    await page.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    const origClamp = await page.evaluate(() => {
      const rows = (el: Element) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      const labels = [...document.querySelectorAll<HTMLElement>("#origBody .cmp-label[data-unbroken]")];
      return {
        rows: labels.map((e) => rows(e)),
        titled: labels.every((e) => e.title.length === e.textContent!.length),
      };
    });
    expect(origClamp.rows.length === 1 && origClamp.rows[0]! <= 3 && origClamp.titled, `T10 ${name.length}: table head in 原文 clamps to <= 3 rows (${JSON.stringify(origClamp)})`);
    await page.locator("#origClose").click();
    await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    if (name.length > 40) await shot(page, "unbroken-name-390.png");
  }
  console.log("  ✓ T10 an option name with no break opportunity wraps inside the card");

  // T11 R3 P2-2: a card that "後で" brings back before its deadline lands behind the card on screen.
  // The deck says it is back and offers to show it, without replacing the card in use.
  await cancelAll(page).catch(() => {});
  const backDeadline = Date.now() + 64_000;
  const back = await postAsk({ ...weekly, title: "後で戻るカード", expiresAt: backDeadline, onTimeout: "recommended" });
  expect(back.status === 201, `T11: accepted ${JSON.stringify(back.body)}`);
  await waitCard(page, "後で戻るカード");
  expect((await postAsk({ ...weekly, title: "手前のカード" })).status === 201, "T11: a second card");
  await Bun.sleep(1_500);
  await page.locator('#card [data-testid="card-snooze-btn"]').click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "手前のカード" }).waitFor({ timeout: 5_000 });
  const backNotice = page.locator('[data-testid="arena-message"]', { hasText: "戻りました" });
  await backNotice.waitFor({ timeout: Math.max(5_000, backDeadline - 60_000 - Date.now() + 3_000) });
  const backText = (await backNotice.textContent()) ?? "";
  const bd = new Date(backDeadline);
  const backTime = `${bd.getHours()}:${String(bd.getMinutes()).padStart(2, "0")}`;
  expect(backText.includes("「後で戻るカード」が戻りました。") && backText.includes(`期限は ${backTime} です。`), `T11: names the card and its deadline (got ${backText})`);
  expect(((await page.locator('#card [data-testid="card-title"]').textContent()) ?? "").includes("手前のカード"), "T11: the card on screen stays");
  checkBanner(await probeBanner(page), "T11");
  // With a card behind (its peek stepped aside), the notice starts where it does over a single card, not
  // under the room kept for the peeks (VISUAL_U2_R10 minor 3: 20px lower than the expired notice).
  const noticeDrop = await page.evaluate(() => Math.round(document.getElementById("arenaMsg")!.getBoundingClientRect().top - document.getElementById("arena")!.getBoundingClientRect().top));
  expect(noticeDrop <= 8, `T11: the notice starts right under the filter row (${noticeDrop}px into the deck)`);
  await page.screenshot({ path: join(SHOTS, "snooze-back-notice-390.png"), animations: "disabled" });
  const show = page.locator('[data-testid="arena-message-action"]');
  expect((await show.textContent()) === "このカードを見る", `T11: a way to show it (got ${await show.textContent()})`);
  // A tap never flashes the platform's tinted highlight (Android's blue) on the notice, its button, the card or the dock.
  const highlights = await page.evaluate(() =>
    ["#arenaMsg", '[data-testid="arena-message-action"]', "#card .opt", '#card [data-testid="card-snooze-btn"]', "#openNoteDock"].map((sel) => {
      const el = document.querySelector(sel);
      return [sel, el ? getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color") : "missing"];
    }),
  );
  expect(highlights.every(([, c]) => c === "rgba(0, 0, 0, 0)"), `T11: no tinted tap highlight (${JSON.stringify(highlights)})`);
  await show.click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "後で戻るカード" }).waitFor({ timeout: 5_000 });
  expect(await page.locator('[data-testid="arena-message"]').isHidden(), "T11: the notice closes when the card is shown");
  console.log("  ✓ T11 a card back from 後で before its deadline is announced and one tap shows it");

  // T12 R4 P2-1: a card that comes back while an error notice is up, with a refresh in between, is still
  // announced once the error is closed. R4 P2-2: the notice goes when its card is withdrawn.
  await cancelAll(page).catch(() => {});
  const waitDeadline = Date.now() + 66_000;
  const waiting = await postAsk({ ...weekly, title: "エラー中に戻るカード", expiresAt: waitDeadline, onTimeout: "recommended" });
  await waitCard(page, "エラー中に戻るカード");
  expect((await postAsk({ ...weekly, title: "手前のカード 2" })).status === 201, "T12: a second card");
  await Bun.sleep(1_200);
  await page.locator('#card [data-testid="card-snooze-btn"]').click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "手前のカード 2" }).waitFor({ timeout: 5_000 });
  // An error notice is up (as after a refused send) when the card comes back. The short 後で notice
  // clears itself first, so it does not take the error with it.
  await page.locator('[data-testid="arena-message"]').waitFor({ state: "hidden", timeout: 5_000 });
  await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg")!;
    msg.hidden = false;
    msg.dataset.tone = "error";
    msg.textContent = "送信できませんでした。";
  });
  await Bun.sleep(Math.max(0, waitDeadline - 60_000 - Date.now()) + 600);
  // A new card arrives while the notice waits behind the error (the refresh used to drop it).
  expect((await postAsk({ ...weekly, title: "待つ間に届くカード" })).status === 201, "T12: a card arrives");
  await Bun.sleep(3_000);
  expect(((await page.locator('[data-testid="arena-message"]').textContent()) ?? "") === "送信できませんでした。", "T12: the error is still up, the notice waits behind it");
  await page.locator('[data-testid="arena-message"]').click({ position: { x: 8, y: 8 } });
  const waitedNotice = page.locator('[data-testid="arena-message"]', { hasText: "「エラー中に戻るカード」が戻りました。" });
  await waitedNotice.waitFor({ timeout: 4_000 });
  console.log("  ✓ T12 a card back while an error is up is announced after it, even with a refresh in between");
  // The agent withdraws the card: the notice no longer names a card that is not waiting.
  await fetch(`${base}/api/inbox/asks/${waiting.body.id}`, { method: "DELETE", headers });
  await waitedNotice.waitFor({ state: "hidden", timeout: 15_000 });
  console.log("  ✓ T13 the notice goes when its card is withdrawn");

  // T14 R4 P2-1: two cards back 0.3 s apart: one notice for both ("ほか 1 件"), never one replacing the other.
  await cancelAll(page).catch(() => {});
  const pairDeadline = Date.now() + 67_000;
  expect((await postAsk({ ...weekly, title: "続けて戻るカード A", expiresAt: pairDeadline, onTimeout: "recommended" })).status === 201, "T14: A");
  await waitCard(page, "続けて戻るカード A");
  expect((await postAsk({ ...weekly, title: "続けて戻るカード B", expiresAt: pairDeadline + 300, onTimeout: "recommended" })).status === 201, "T14: B");
  expect((await postAsk({ ...weekly, title: "手前のカード 3" })).status === 201, "T14: a third card");
  await Bun.sleep(1_200);
  await page.locator('#card [data-testid="card-snooze-btn"]').click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "続けて戻るカード B" }).waitFor({ timeout: 5_000 });
  await Bun.sleep(600); // within 0.55 s the same button of the next card is taken for a double press
  await page.locator('#card [data-testid="card-snooze-btn"]').click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "手前のカード 3" }).waitFor({ timeout: 5_000 });
  const pairNotice = page.locator('[data-testid="arena-message"]', { hasText: "ほか 1 件が戻りました。" });
  await pairNotice.waitFor({ timeout: Math.max(5_000, pairDeadline - 60_000 - Date.now() + 4_000) });
  expect(((await pairNotice.textContent()) ?? "").includes("「続けて戻るカード A」ほか 1 件"), `T14: names the first card and counts the other (${await pairNotice.textContent()})`);
  console.log("  ✓ T14 two cards back 0.3 s apart share one notice");

  // T16 R7 P2-1: the owner taps the notification of a card set aside with 後で in the very moment another
  // dated card's 後で runs out (the page was busy, so its timer had not run yet). The tapped card opens,
  // and the other card is still announced as back.
  await cancelAll(page).catch(() => {});
  const tapDeadline = Date.now() + 68_000;
  expect((await postAsk({ ...weekly, title: "タップの間に戻るカード", expiresAt: tapDeadline, onTimeout: "recommended" })).status === 201, "T16: A");
  await waitCard(page, "タップの間に戻るカード");
  const tapped = await postAsk({ ...weekly, title: "通知で開くカード" });
  expect(tapped.status === 201, `T16: B ${JSON.stringify(tapped.body)}`);
  expect((await postAsk({ ...weekly, title: "手前のカード 4" })).status === 201, "T16: a third card");
  await Bun.sleep(1_200);
  await page.locator('#card [data-testid="card-snooze-btn"]').click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "通知で開くカード" }).waitFor({ timeout: 5_000 });
  await Bun.sleep(600); // within 0.55 s the same button of the next card is taken for a double press
  await page.locator('#card [data-testid="card-snooze-btn"]').click();
  await page.locator('#card [data-testid="card-title"]', { hasText: "手前のカード 4" }).waitFor({ timeout: 5_000 });
  await page.locator('[data-testid="arena-message"]').waitFor({ state: "hidden", timeout: 5_000 });
  const tapTiming = await page.evaluate((cardId) => new Promise<{ late: number }>((done) => {
    const until = JSON.parse(localStorage.getItem("swipedeck.snoozed") || "{}") as Record<string, number>;
    const first = Math.min(...Object.values(until).map(Number));
    window.setTimeout(() => {
      // Hold the page past A's return, then deliver the tap before A's own timer gets to run.
      while (Date.now() < first + 20) { /* busy */ }
      const ev = new MessageEvent("message", { data: { type: "swipedeck:open", path: `/?open=card&id=${encodeURIComponent(cardId)}` }, origin: location.origin });
      Object.defineProperty(ev, "source", { value: Object.create(ServiceWorker.prototype) });
      navigator.serviceWorker.dispatchEvent(ev);
      done({ late: Date.now() - first });
    }, Math.max(0, first - Date.now() - 40));
  }), tapped.body.cardId as string);
  expect(tapTiming.late >= 20 && tapTiming.late < 1_000, `T16: the tap lands right after A's return (${JSON.stringify(tapTiming)})`);
  await page.locator('#card [data-testid="card-title"]', { hasText: "通知で開くカード" }).waitFor({ timeout: 5_000 });
  const tapNotice = page.locator('[data-testid="arena-message"]', { hasText: "「タップの間に戻るカード」が戻りました。" });
  await tapNotice.waitFor({ timeout: 5_000 });
  expect(((await page.locator('#card [data-testid="card-title"]').textContent()) ?? "").includes("通知で開くカード"), "T16: the tapped card stays on screen");
  console.log("  ✓ T16 a notification tap in the moment another card comes back from 後で keeps that card's notice");

  // T15 R5 P1-1: ordinary Japanese with numbers, English words, long words and emoji, in the comparison
  // table (2, 3 and 4 options) and in 今 / 変えた後: nothing reaches into the next column or past the
  // table's edge, in every theme, at 320px and 390px. R5 P2-1: names that differ only at the end, or put a
  // URL first, are read in full in the option rows.
  const cmp = (v: string[][]) => v.map(([label, change, pros, cons, effort]) => ({ label, change, pros, cons, effort, reversible: true }));
  const numberCases: Record<string, Record<string, unknown>> = {
    two: { options: cmp([
      ["月曜の朝", "週の定例会議がはじまる前の月曜 8 時に届く", "準備の時間が今より 30 分ほど長くとれる 📅", "読まれるまでに平均で 2 時間かかる", "最初の設定におよそ 15 分"],
      ["金曜の夕方", "一週間の作業が終わったあとの金曜 17 時に届く", "その週のできごとを思い出しやすい", "週末をはさむので返事が 2 日ほど遅れる", "最初の設定におよそ 15 分"],
    ]) },
    three: { options: cmp([
      ["外付け", "写真が家の中のディスク 1 台に残る 💾", "毎月の支払いが 0 円", "同時にこわれると 10 年分を失う", "毎月の作業に 10 分"],
      ["クラウド", "写真が Amazon S3 Glacier Deep Archive の 2 か所に残る", "何もしなくても 1 日ごとに残る", "毎月の支払いが 400 円", "初回だけ 30 分"],
      ["両方", "写真が家とインターネットの 3 か所に残る", "いちばん安全", "支払いと置き場所が両方いる", "初回だけ 1 時間"],
    ]) },
    four: { options: cmp([
      ["A", "写真が家の中のディスク 1 台に残る", "毎月の支払いが 0 円", "", "毎月の作業に 10 分"],
      ["B", "写真がインターネット上の 2 か所に残る", "何もしなくても 1 日ごとに残る", "", "初回だけ 30 分"],
      ["C", "写真が家とネットの 3 か所に残る", "いちばん安全", "", "初回だけ 1 時間"],
      ["D", "いままでどおりに家族それぞれのスマートフォン 4 台に残る 📱", "", "", "なし"],
    ]) },
    // R6 P2-1: a sign and every separator stay with the number, and 、 stays with its unit.
    money: { options: cmp([
      ["今のまま", "費用が 1,234,567 円から 987,654 円になる", "差額は −12.5 万円、前月は +3.25 万円", "バージョン 1.2.3 版から 10.20.30 版へ上げる", "毎朝 12:30:45 時点の値を見る"],
      ["減らす", "利用者は 12,345,678 人で、1 日に 1,500 人ずつ増える", "気温が -15 度から -3 度まで上がる", "成功率が 99.95% になり、失敗は 1,000 件あたり 5 件まで減る", "電気代は月 3,500 円、年間では 42,000 円かかる"],
      ["やめる", "朝は 8 時、昼は 12 時、夕方は 17 時。夜は（22 時）です", "割合は 0.5 割から 12.75 割へ、誤差は ±0.05 割", "なし", "なし"],
    ]) },
    beforeAfter: {
      before: "申し込みの確認メールが送られるまでに平均しておよそ 45 分かかっている（Gmail と Outlook の両方）",
      after: "申し込みの確認メールが送られるまでの時間がどの曜日でもおよそ 3 分になる ✉️",
      options: [{ label: "変える", detail: "起きること: 送り方が変わる ／ 戻せる" }, { label: "変えない", detail: "起きること: 何も変わらない ／ 戻せる" }],
    },
  };
  const spills = (p: Page, scope: "#card" | "#origBody") => p.evaluate((rootSel) => {
    const out: string[] = [];
    const cells = [...document.querySelectorAll<HTMLElement>(`${rootSel} .cmp-table td, ${rootSel} .cmp-table th, ${rootSel} .cmp-ba-text`)];
    for (const cell of cells) {
      const c = cell.getBoundingClientRect();
      const r = document.createRange();
      r.selectNodeContents(cell);
      for (const box of r.getClientRects()) {
        if (box.width && (box.right > c.right + 1 || box.left < c.left - 1)) out.push(`${(cell.textContent ?? "").slice(0, 16)} ${Math.round(box.left - c.left)}..${Math.round(box.right - c.right)}`);
      }
      for (const n of cell.querySelectorAll<HTMLElement>(".cmp-num")) {
        const b = n.getBoundingClientRect();
        if (b.right > c.right + 1) out.push(`${n.textContent} past its cell by ${Math.round(b.right - c.right)}px`);
      }
    }
    const rootEl = document.querySelector<HTMLElement>(rootSel);
    if (rootEl && rootEl.scrollWidth > rootEl.clientWidth + 1) out.push(`${rootSel} overflows ${rootEl.scrollWidth - rootEl.clientWidth}px`);
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) {
      out.push(`page overflows ${document.documentElement.scrollWidth - document.documentElement.clientWidth}px`);
    }
    const box = document.querySelector<HTMLElement>(`${rootSel} .cmp-box`);
    if (box && rootEl && box.getBoundingClientRect().right > rootEl.getBoundingClientRect().right + 1) {
      out.push(`cmp-box spills past ${rootSel}`);
    }
    const table = document.querySelector<HTMLElement>(`${rootSel} .cmp-table`);
    const scroller = document.querySelector<HTMLElement>(`${rootSel} .cmp-scroll`) ?? box;
    // Column-layout tables (.cols) intentionally scroll inside .cmp-scroll on narrow screens;
    // stacked tables (.rows) and card-surface before/after panels must never scroll horizontally.
    if (scroller && (!table || !table.classList.contains("cols")) && scroller.scrollWidth > scroller.clientWidth + 1) {
      out.push(`table scrolls ${scroller.scrollWidth - scroller.clientWidth}px`);
    }
    // A number (sign and separators included) never breaks across rows, and no row starts with 、。）.
    const splits: string[] = [];
    for (const cell of cells) {
      const chars: Array<{ ch: string; top: number; width: number }> = [];
      const cs = getComputedStyle(cell);
      const room = cell.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        for (let i = 0; i < t.length; i++) {
          const r = document.createRange();
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          const b = r.getBoundingClientRect();
          if (b.width || b.height) chars.push({ ch: t.data[i]!, top: b.top, width: b.width });
        }
      }
      const text = chars.map((c) => c.ch).join("");
      // Only a number that fits on one row of its cell: one wider than the cell (a long number in a narrow
      // monospace column) has to wrap somewhere, and does so inside its own piece.
      for (const m of text.matchAll(/[-−+±]?\d+(?:[.,:]\d+)*/g)) {
        const run = chars.slice(m.index!, m.index! + m[0].length);
        const width = run.reduce((sum, c) => sum + c.width, 0);
        if (width <= room && run.some((c) => Math.abs(c.top - run[0]!.top) > 4)) splits.push(`${m[0]} (${Math.round(width)}px in ${Math.round(room)}px)`);
      }
      for (let i = 1; i < chars.length; i++) {
        if (chars[i]!.top > chars[i - 1]!.top + 4 && /[、。，．）」』]/.test(chars[i]!.ch)) splits.push(`row starts with ${chars[i]!.ch}`);
      }
    }
    out.push(...splits);
    return { cells: cells.length, nums: document.querySelectorAll(`${rootSel} .cmp-num`).length, out };
  }, scope);
  for (const theme of [
    { name: "standard-light", design: "standard", query: "?design=standard&scheme=smoke&mode=light" },
    { name: "standard-dark", design: "standard", query: "?design=standard&scheme=smoke&mode=dark" },
    { name: "terminal", design: "terminal", query: "?design=terminal" },
    { name: "onair", design: "onair", query: "?design=onair" },
  ]) {
    for (const width of [320, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: width === 320 ? 640 : 844 }, deviceScaleFactor: 2, locale: "ja-JP", hasTouch: true, isMobile: true, serviceWorkers: "block", reducedMotion: "reduce" });
      const p = await ctx.newPage();
      await p.addInitScript((design) => localStorage.setItem("swipedeck.design", design), theme.design);
      await p.goto(base + theme.query, { waitUntil: "load" });
      for (const [key, body] of Object.entries(numberCases)) {
        await cancelAll(page).catch(() => {});
        const title = `数字の表 ${key}`;
        const made = await postAsk({ agent: "DemoAgent", session: "numbers", title, decide: "写真や週報の扱いをどれにするか", question: "どれにしますか?", recommended: 0, ...body });
        expect(made.status === 201, `T15 ${key}: accepted ${JSON.stringify(made.body)}`);
        await waitCard(p, title);
        const inOrig = key !== "beforeAfter";
        if (inOrig) {
          await p.locator('#card [data-testid="card-original-btn"]').click();
          await p.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
          await Bun.sleep(150);
        }
        const found = await spills(p, inOrig ? "#origBody" : "#card");
        expect(found.cells > 0 && found.out.length === 0, `T15 ${theme.name} ${width}px ${key}: nothing overlaps or is cut (${JSON.stringify(found)})`);
        if (key === "two" && width === 390 && theme.name === "standard-dark") await shot(p, "numbers-table-390.png");
        if (inOrig) {
          await p.locator("#origClose").click();
          await p.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
        }
      }
      const names: Record<string, string[]> = {
        suffix: ["DEPLOY_PRODUCTION_RELEASE_2026_12_17_REGION_ASIA_NORTHEAST_TO_TOKYO", "DEPLOY_PRODUCTION_RELEASE_2026_12_17_REGION_ASIA_NORTHEAST_TO_OSAKA"],
        url: ["https://example.com/docs/guide の手順どおりに進めて、終わったらお客様へメールを送る", "https://example.com/docs/guide の手順どおりに進めて、お客様へのメールは送らない"],
        branch: ["feat-421-u2-timeout-branch を本番の環境に反映する（元に戻せません）", "feat-421-u2-timeout-branch は反映せず、来週の会議まで待つ"],
      };
      for (const [key, labels] of Object.entries(names)) {
        await cancelAll(page).catch(() => {});
        const title = `長い名前 ${key}`;
        const made = await postAsk({ agent: "DemoAgent", session: "names", title, question: "どれにしますか?", recommended: 0, options: labels.map((label) => ({ label, detail: "起きること: 進む ／ 戻せる" })) });
        expect(made.status === 201, `T15 ${key}: accepted ${JSON.stringify(made.body)}`);
        await waitCard(p, title);
        const cut = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("#card .opt-label")].filter((e) => e.scrollHeight > e.clientHeight + 2).map((e) => e.textContent!.slice(-12)));
        expect(cut.length === 0, `T15 ${theme.name} ${width}px ${key}: every option name is read in full (${JSON.stringify(cut)})`);
      }
      await ctx.close();
    }
  }
  await cancelAll(page).catch(() => {});
  console.log("  ✓ T15 numbers, English, long words and emoji in the table and 今 / 変えた後 stay in their cells; long names read in full");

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
      console.log(`    ${fixture.file} ${theme.name}: contrast ${JSON.stringify(line.contrast)} bar ${line.bar}px/${line.barContrast}/chroma ${line.barChroma} mark ${line.iconChroma} numbers ${line.numbersVsText} (${line.numberWeight}/${line.unitWeight}) vsHeading ${line.valueVsHeading} colon ${line.colonGapEm}em ${JSON.stringify(line.colonSides)} bracket ${line.bracketGapEm}em 残り→数字 ${line.countdownSpaceEm}em 日付→時刻 ${line.dateTimeGapEm}em 時刻→まで ${line.timeKanaGapEm}em で→残 ${line.dotSpanEm}em label ${line.keyWeight}`);
      if (fixture.file === "irreversible-stop") {
        // The lock and its reason sit inside the selected option, the same in every theme, and say what
        // they are the reason for (not the reason for 推奨).
        const why = await page.evaluate(() => {
          const note = document.querySelector<HTMLElement>('#card .opt.is-selected [data-testid="opt-why"]');
          if (!note) return null;
          const opt = note.closest(".opt")!.getBoundingClientRect();
          const r = note.getBoundingClientRect();
          return {
            text: note.textContent!.trim(),
            lock: !!note.querySelector("svg"),
            inside: r.left >= opt.left && r.right <= opt.right + 0.5 && r.top >= opt.top && r.bottom <= opt.bottom + 0.5,
            outside: document.querySelectorAll("#card .consequence .why, #card .opt:not(.is-selected) .opt-why").length,
            badgeLocks: [...document.querySelectorAll<HTMLElement>("#card .opt.is-selected .opt-rev")].filter((b) => getComputedStyle(b).display !== "none").length,
            colon: getComputedStyle(note.querySelector(".opt-k")!, "::after").content,
          };
        });
        expect(why && why.text.startsWith("戻せない理由") && why.text.endsWith("消したファイルは戻らない") && why.lock && why.inside && why.outside === 0 && why.badgeLocks === 0, `T5 ${fixture.file} ${theme.name}: the lock and 戻せない理由 sit inside the selected option (${JSON.stringify(why)})`);
        expect(why.colon === '":"', `T5 ${theme.name}: the reason takes the same narrow colon as the deadline line (${why.colon})`);
        // 戻せない選択肢あり meets 4.5:1 against what is painted behind it, in every theme (R9: standard light
        // was 4.26:1).
        const riskContrast = (await probeRisk(page))?.label ?? null;
        expect(riskContrast !== null && riskContrast >= 4.5, `T5 ${theme.name}: 戻せない選択肢あり contrast ${riskContrast} >= 4.5`);
        console.log(`    ${theme.name}: 戻せない選択肢あり contrast ${riskContrast}`);
      }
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
  expect(plainGap <= 40, `T5 onair: the question starts under the head, no empty upper half (${plainGap}px)`);
  for (const [k, v] of headGap) expect(v <= plainGap + 4, `T5 onair ${k}: the line does not widen the header gap (${v}px vs ${plainGap}px without the line)`);
  console.log("  ✓ T5 standard light / dark, terminal and on air at 390px");

  // T5 every theme (R7 P2-2): 戻せない選択肢あり reaches 4.5:1 in each Standard scheme in light and dark and
  // in each design, and reads as a warning there (VISUAL_U2_R10 minor 5: on air showed it in body grey): a
  // warm hue, the lock in the same ink. The comparison table never rounds more than its card (minor 1:
  // terminal's table kept Standard's 16px corner on a 7px card).
  const everyTheme = [
    ...["smoke", "sage", "cobalt", "sand", "plum", "ink"].flatMap((scheme) =>
      ["light", "dark"].map((mode) => ({ name: `standard-${scheme}-${mode}`, design: "standard", query: `?design=standard&scheme=${scheme}&mode=${mode}` })),
    ),
    ...["terminal", "eight", "onair", "marine", "mist", "night", "sky", "carbon", "daily", "porcelain", "stack", "dawn", "bloom", "halo"].map((design) => ({ name: design, design, query: `?design=${design}` })),
  ];
  await cancelAll(page);
  expect((await postAsk({ ...riskyBody, timeoutSeconds: 1800 })).status === 201, "T5 every theme: fixture");
  for (const theme of everyTheme) {
    await page.evaluate((design) => localStorage.setItem("swipedeck.design", design), theme.design);
    await page.goto(base + theme.query, { waitUntil: "load" });
    await waitCard(page, riskyBody.title);
    await page.locator('#card [data-testid="card-original-btn"]').click();
    await page.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    const risk = await probeRisk(page);
    await page.locator("#origClose").click();
    await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    expect(risk, `T5 ${theme.name}: the risk band is there`);
    console.log(`    ${theme.name}: 戻せない選択肢あり ${risk.label} lock ${risk.lock} hue ${risk.chroma} table ${risk.tableRadius}px card ${risk.cardRadius}px`);
    expect(risk.label >= 4.5, `T5 ${theme.name}: 戻せない選択肢あり contrast ${risk.label} >= 4.5`);
    expect(risk.lock >= 3, `T5 ${theme.name}: its lock ${risk.lock} >= 3 (non-text)`);
    expect(risk.chroma >= 40 && risk.sameInk, `T5 ${theme.name}: 戻せない選択肢あり and its lock take one warning hue (${JSON.stringify(risk)})`);
    expect(risk.tableRadius !== null && risk.tableRadius <= risk.cardRadius, `T5 ${theme.name}: the table's corner (${risk.tableRadius}px) is no rounder than the card's (${risk.cardRadius}px)`);
  }
  console.log(`  ✓ T5 every theme (${everyTheme.length}): 戻せない選択肢あり is a warning at 4.5:1 or more, the table's corner follows the card`);

  // On air keeps 14px under the question block; the deadline line closing that block does not add its own
  // 10px on top (VISUAL_U2_R10 minor 2), so the next block sits as far below as on a card without the line.
  const blockToNext = async () => page.evaluate(() => {
    const block = document.querySelector<HTMLElement>('#card [data-testid="card-on-timeout"]') ?? document.querySelector<HTMLElement>('#card [data-testid="card-decide"]')!;
    const next = document.querySelector<HTMLElement>("#card .cmp") ?? document.querySelector<HTMLElement>("#card .decision-tools") ?? document.querySelector<HTMLElement>('#card [data-testid="layer2"]')!;
    return Math.round(next.getBoundingClientRect().top - block.getBoundingClientRect().bottom);
  });
  await page.evaluate(() => localStorage.setItem("swipedeck.design", "onair"));
  await cancelAll(page);
  expect((await postAsk({ ...weekly, expiresAt: Date.now() + 3_600_000, onTimeout: "recommended" })).status === 201, "T5 onair gap: fixture");
  await page.goto(base + "?design=onair", { waitUntil: "load" });
  await waitCard(page, weekly.title);
  const withLine = await blockToNext();
  await cancelAll(page);
  expect((await postAsk({ ...weekly, title: "期限なしの表" })).status === 201, "T5 onair gap: plain fixture");
  await waitCard(page, "期限なしの表");
  const withoutLine = await blockToNext();
  console.log(`    onair: deadline line → next ${withLine}px, question → next without the line ${withoutLine}px`);
  expect(Math.abs(withLine - withoutLine) <= 4, `T5 onair: the next block sits as far under the deadline line (${withLine}px) as under the question without it (${withoutLine}px)`);
  console.log("  ✓ T5 on air: the deadline line adds no gap above the next block");
  console.log(`on-timeout e2e: ok (shots in ${SHOTS})`);
} finally {
  await browser?.close();
  app.inbox?.dispose();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
