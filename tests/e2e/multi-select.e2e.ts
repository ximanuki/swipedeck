// Multi-select answers (#299) end to end: real browser + real server + fake Orca CLI (+ GenericInbox).
// Synthetic data only: PlannerBot #120–#133 ("Field Notes v3" planning), inbox agent "PlannerBot".
//   E1–E6   multi card: 0 checked (no 推奨, explaining CTA), every edge a wall, left keeps the checks,
//           right swipe stamps + sends "→ A, C" with options [0,2], confirm pill, undo restores the checks.
//   E7–E9   owner opt-in pill on a single-select card, untouched single card (regression), wording hint.
//   E10–E11 sequence with a multi step: "2件で次へ", step summary, comment save ⇄ checkbox, back-nav uncheck.
//   E12     irreversible option in the set: 確認して確定 sheet lists every option, 0.65 s hold sends.
//   E13–E16 M1 ask swap (checks cleared + settle window), M4 deferred reload, #294 lost response, M3 409.
//   E17     desktop keyboard: 1 / 3 toggle, key repeat and ⌘ ignored, → sends.
//   E18     inbox ask { multi: true } answered on screen; GET /wait returns multi / options / labels.
//   E19     fullscreen viewer never decides: checks survive, nothing is sent.
//   Extra   2-option opt-in renders vertical full-width rows at 390×844; 44×44 pill hit target;
//           Signal-Red pixel share ≤ 0.50% on the multi shots.
// Captures @2x Light/Dark shots into .jade/multi-select-shots/ (untracked).
// Runs standalone (`bun tests/e2e/multi-select.e2e.ts`) and inside `bun run test:e2e`.

import "../isolate-data-dir";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page, type Route } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "multi-select-shots");
const BOT = "PlannerBot";
const INBOX_TOKEN = "multi-e2e-inbox-token-".padEnd(48, "q");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SIX = [
  { label: "オフライン同期", detail: "通信がない場所でも下書きを編集できる" },
  { label: "共有リンク", detail: "閲覧専用のリンクを発行する" },
  { label: "タグの一括編集" },
  { label: "ダークモードの改善" },
  { label: "CSV 書き出し" },
  { label: "古い形式のデータを削除", reversible: "no", why: "削除したデータは戻せない" },
];
const THREE = [{ label: "検索の高速化" }, { label: "通知の整理" }, { label: "設定画面の刷新" }];

type Q = { prompt: string; options: Array<Record<string, unknown>>; multi?: boolean; recommended?: number };
interface Item {
  title: string;
  eventId: string;
  questions: Q[];
  image?: string;
}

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

const redShare: Record<string, number> = {};

/** Share of Signal-Red-like pixels in a PNG, measured by the page itself (canvas). */
async function signalRedShare(page: Page, path: string): Promise<number> {
  const b64 = readFileSync(path).toString("base64");
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let red = 0;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i]!, gg = px[i + 1]!, b = px[i + 2]!;
      if (r >= 170 && r - gg >= 90 && r - b >= 90) red++;
    }
    return red / (px.length / 4);
  }, b64);
}

async function shot(page: Page, name: string, opts: { animations?: "disabled" | "allow"; redMax?: number } = {}): Promise<void> {
  const path = join(SHOTS, name);
  if (opts.animations !== "allow") await sleep(120);
  await page.screenshot({ path, animations: opts.animations ?? "disabled" });
  const view = new DataView(await Bun.file(path).arrayBuffer());
  expect(view.getUint32(16, false) === (await page.evaluate(() => innerWidth)) * 2, `${name} is captured at @2x width`);
  const share = await signalRedShare(page, path);
  redShare[name] = share;
  if (opts.redMax !== undefined) expect(share <= opts.redMax, `${name}: Signal-Red share ${(share * 100).toFixed(3)}% > ${(opts.redMax * 100).toFixed(2)}%`);
}

async function setSkin(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => {
    const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme: string; mode: string }) => void } };
    w.swipedeckPrefs?.set({ scheme: "smoke", mode: m });
  }, mode);
  await sleep(150);
}

async function bothSkins(page: Page, base: string, opts: { animations?: "disabled" | "allow"; redMax?: number } = { redMax: 0.005 }): Promise<void> {
  // Transient banners (guides, "sent" notices) are asserted elsewhere; keep them out of the shots.
  await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
  await setSkin(page, "light");
  await shot(page, `${base}-light.png`, opts);
  await setSkin(page, "dark");
  await shot(page, `${base}-dark.png`, opts);
  await setSkin(page, "light");
}

async function touch(cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Array<{ x: number; y: number }>): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i, radiusX: 4, radiusY: 4, force: 1 })) });
}

async function swipe(cdp: CDPSession, x: number, y: number, dx: number, dy: number): Promise<void> {
  await touch(cdp, "touchStart", [{ x, y }]);
  for (let i = 1; i <= 14; i++) {
    await sleep(22);
    await touch(cdp, "touchMove", [{ x: x + (dx * i) / 14, y: y + (dy * i) / 14 }]);
  }
  await sleep(22);
  await touch(cdp, "touchEnd", []);
}

interface Sent {
  item: number;
  body: string;
}

const cardId = (page: Page) => page.getAttribute("[data-testid=deck-card]", "data-card-id");
const click = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => (el as HTMLElement).click());
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
const toastVisible = (page: Page) => page.locator("#undoToast").isVisible();
const msg = (page: Page) => page.evaluate(() => document.getElementById("arenaMsg")?.textContent ?? "");
const clearMsg = (page: Page) => page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).textContent = ""));
const checked = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-testid^=opt-check-]")].filter((b) => b.getAttribute("aria-checked") === "true").map((b) => Number(b.getAttribute("data-reply"))));
const confirmText = (page: Page) => page.textContent("[data-testid=card-confirm-btn]");
const trailer = (body: string) => JSON.parse(body.trim().split("\n").pop()!.replace(/^swipedeck: /, ""));

async function cardCenter(page: Page): Promise<{ x: number; y: number }> {
  const b = await page.locator("[data-testid=deck-card]").boundingBox();
  expect(b, "deck card has a box");
  return { x: b.x + b.width / 2, y: b.y + Math.min(90, b.height / 4) };
}

function mobile(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    screen: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
  });
}

export async function runMultiSelectE2E(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-multi-")));
  const imagePath = join(tmp, "field-notes-sketch.png");
  {
    const W = 320;
    const H = 180;
    const px = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const x = i % W;
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = x < W / 2 ? 120 : 200;
      px[i * 4 + 3] = 255;
    }
    writeFileSync(imagePath, encodePng(W, H, px));
  }
  const sent: Sent[] = [];
  const multiQ = (prompt = "次のリリースに入れる機能はどれですか？"): Q => ({ prompt, options: SIX, multi: true });
  const items = new Map<number, Item>([
    [120, { title: "Field Notes v3: 次のリリースの機能選定", eventId: "evt-120", questions: [multiQ()] }],
    [121, { title: "Field Notes v3: 最優先の改善", eventId: "evt-121", questions: [{ prompt: "最優先で直すのはどれですか？", options: THREE, recommended: 0 }] }],
    [122, { title: "Field Notes v3: 改善の候補", eventId: "evt-122", questions: [{ prompt: "入れたい改善はどれですか？（複数選択可）", options: THREE }] }],
    [
      123,
      {
        title: "Field Notes v3: 公開の段取り",
        eventId: "evt-123",
        questions: [
          { prompt: "公開日はいつにしますか？", options: [{ label: "今月末" }, { label: "来月頭" }], recommended: 0 },
          { prompt: "告知に使う場所はどれですか？", options: [{ label: "ブログ" }, { label: "ニュースレター" }, { label: "フォーラム" }], multi: true },
          { prompt: "旧版の配布はどうしますか？", options: [{ label: "3か月残す" }, { label: "すぐ止める" }], recommended: 0 },
        ],
      },
    ],
    [124, { title: "Field Notes v3: 同期方式", eventId: "evt-124", questions: [{ prompt: "同期の方式はどちらにしますか？", options: [{ label: "端末どうしで直接同期する方式" }, { label: "サーバーを経由して同期する方式" }], recommended: 0 }] }],
    [125, { title: "Field Notes v3: 画面案の要素", eventId: "evt-125", questions: [multiQ("この画面案に残す要素はどれですか？")], image: imagePath }],
    [126, { title: "Field Notes v3: 整理する機能", eventId: "evt-126", questions: [multiQ("今回まとめて片付けるものはどれですか？")] }],
    [127, { title: "Field Notes v3: 次の検証", eventId: "evt-127", questions: [{ prompt: "次に検証するのはどれですか？", options: THREE, recommended: 0 }] }],
    [128, { title: "Field Notes v3: 実験の対象", eventId: "evt-128a", questions: [multiQ("実験に入れる機能はどれですか？")] }],
    [129, { title: "Field Notes v3: β版の範囲", eventId: "evt-129", questions: [multiQ("β版に入れる機能はどれですか？")] }],
    [130, { title: "Field Notes v3: 移行の範囲", eventId: "evt-130", questions: [multiQ("移行に含める機能はどれですか？")] }],
    [133, { title: "Field Notes v3: 公開の判断", eventId: "evt-133", questions: [{ prompt: "どうしますか？（複数選択可）", options: [{ label: "公開する" }, { label: "やめる" }, { label: "延期" }], recommended: 1 }] }],
    [
      134,
      {
        title: "Field Notes v3: リリース告知の手順",
        eventId: "evt-134",
        questions: [
          { prompt: "公開日はいつにしますか？", options: [{ label: "今月末" }, { label: "来月頭" }], recommended: 0 },
          { prompt: "告知先はどこにしますか？", options: [{ label: "ブログ" }, { label: "メール" }, { label: "フォーラム" }], recommended: 0 },
          { prompt: "旧版はどうしますか？", options: [{ label: "残す" }, { label: "止める" }], recommended: 0 },
        ],
      },
    ],
  ]);
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: BOT, paused: false, chats: { count: 1 } }] });
    if (args[0] === "orchestration") {
      const file = args[args.indexOf("--body-file") + 1]!;
      const item = Number(args[args.indexOf("--item") + 1]);
      sent.push({ item, body: readFileSync(file, "utf8") });
      items.delete(item); // the bot picks the item up
      return ok({});
    }
    if (args[2] === "list") {
      if (args.includes("in-progress")) return ok({ items: [], counts: {} });
      const list = [...items].map(([number, it]) => ({ number, title: it.title, question: { eventId: it.eventId } }));
      return ok({ items: list, counts: { needs_you: list.length } });
    }
    if (args[2] === "show") {
      const n = Number(args[3]);
      const it = items.get(n);
      if (!it) return ok({ item: { number: n, owner: { name: BOT }, title: "done", status: "in_progress" }, events: [] });
      const data: Record<string, unknown> = { text: "次のリリースに向けて決めてください。", ask: { context: "決めること: Field Notes v3 の範囲\n止まっているもの: 開発計画の確定", questions: it.questions } };
      if (it.image) data.images = [{ path: it.image, name: "field-notes-sketch.png" }];
      return ok({ item: { number: n, owner: { name: BOT }, title: it.title, status: "needs_you" }, events: [{ id: it.eventId, kind: "comment", actor: { kind: "bot" }, data }] });
    }
    return ok({});
  };
  const serve = (assetVersion?: string) =>
    startServer({
      host: "127.0.0.1",
      port: 0,
      runner,
      providers: "all",
      inboxToken: INBOX_TOKEN,
      liveEnabled: true,
      ssePollMs: 400,
      ...(assetVersion ? { assetVersion } : {}),
      mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
      allowedHosts: buildAllowedHosts(""),
      lexiconPath: join(tmp, "LEXICON.md"),
      historyStorePath: null,
      inboxStorePath: null,
      botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
      log: () => {},
    }).server;
  const server = serve();
  const server2 = serve("e2e-multi-next-bundle");
  const base = `http://127.0.0.1:${server.port}`;
  const base2 = `http://127.0.0.1:${server2.port}`;
  let browser: Browser | null = null;
  const passed: string[] = [];
  const pass = (s: string) => {
    passed.push(s);
    console.log(`  ✓ ${s}`);
  };
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });
    const context = await mobile(browser);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const refreshServer = (p: Page = page) => p.evaluate(async () => void (await fetch("/api/queue?mode=live", { cache: "no-store" })).json());
    const view = async (id: string, p: Page = page) => {
      for (let k = 0; k < 60; k++) {
        if ((await cardId(p)) === id) return;
        if (k % 6 === 0) {
          await refreshServer(p);
          await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await click(p, "#refreshQueue").catch(() => {});
          await sleep(250);
          if ((await cardId(p)) === id) return;
        }
        await p.locator("[data-testid=deck-card] [data-act=next-card]").evaluate((el) => (el as HTMLButtonElement).click()).catch(() => {});
        await sleep(120);
      }
      throw new Error(`${id} never came into view (at ${await cardId(p)})`);
    };
    const orca = (n: number) => `orca:${BOT}:${n}`;
    const sendNowAndWait = async (count: number, p: Page = page) => {
      await p.waitForSelector("#undoToast:not([hidden])");
      await click(p, "#sendNowBtn");
      for (let k = 0; k < 80 && sent.length < count; k++) await sleep(100);
      expect(sent.length === count, `expected ${count} Orca sends, got ${sent.length}`);
    };

    await page.goto(base, { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await setSkin(page, "light");

    // ---- E1: multi card, nothing checked ------------------------------------------------------
    await view(orca(120));
    await page.waitForSelector("[data-select=multi]");
    expect((await page.locator("[data-testid^=opt-check-]").count()) === 6, "E1: 6 check rows");
    expect((await checked(page)).length === 0, "E1: starts with 0 checked");
    const recBadges = await page.locator("[data-testid=deck-card] [data-select=multi]").evaluate((el) => (el.textContent ?? "").includes("推奨"));
    expect(!recBadges, "E1: no 推奨 badge on a multi question without an explicit recommendation");
    expect((await confirmText(page))?.includes("項目をタップして選択"), `E1: CTA explains (${await confirmText(page)})`);
    expect((await page.getAttribute("[data-testid=card-confirm-btn]", "aria-disabled")) === "true", "E1: CTA aria-disabled");
    expect((await page.textContent("[data-testid=opts-multi-badge]"))?.includes("0/6"), "E1: badge 複数選択 · 0/6");
    expect((await page.locator("[data-testid=opts-multi-toggle]").count()) === 0, "E1: asker-fixed multi shows no toggle");
    const order = await page.evaluate(() => [...document.querySelectorAll("[data-testid^=opt-check-]")].map((b) => Number(b.getAttribute("data-reply"))));
    expect(JSON.stringify(order) === "[0,1,2,3,4,5]", `E1: agent order kept (${order})`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "E1: no horizontal overflow at 390");
    await bothSkins(page, "m01-multi-empty");
    pass("E1 multi card: 6 rows, 0 checked, no 推奨, explaining CTA (aria-disabled), agent order");

    // ---- E2: every edge is a wall with 0 checked ----------------------------------------------
    const c0 = await cardCenter(page);
    for (const [dx, dy] of [[240, 0], [-240, 0], [0, -260], [0, 260]] as const) {
      await swipe(cdp, c0.x, c0.y, dx, dy);
      await sleep(350);
      expect((await cardId(page)) === orca(120), `E2: card stays after (${dx},${dy})`);
      expect(!(await toastVisible(page)), `E2: nothing queued after (${dx},${dy})`);
    }
    expect((sent.length as number) === 0, "E2: nothing reached Orca");
    expect((await msg(page)).includes("項目をタップして選択"), `E2: guide shown (${await msg(page)})`);
    pass("E2 0 checked: right / left / up / down all bounce, guide shown, 0 sends");

    // ---- E3: 2 checked, left swipe bounces and keeps the checks -------------------------------
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-2]");
    expect(JSON.stringify(await checked(page)) === "[0,2]", "E3: 2 checked");
    expect((await confirmText(page))?.includes("2件で決定"), `E3: CTA 2件で決定 (${await confirmText(page)})`);
    expect((await page.textContent("[data-testid=opts-multi-badge]"))?.includes("2/6"), "E3: badge 2/6");
    await bothSkins(page, "m02-multi-two");
    await sleep(1100); // guide throttle
    await clearMsg(page);
    await swipe(cdp, c0.x, c0.y, -240, 0);
    await sleep(350);
    expect((await cardId(page)) === orca(120) && !(await toastVisible(page)), "E3: left swipe bounces");
    expect(JSON.stringify(await checked(page)) === "[0,2]", "E3: checks kept after the wall");
    expect((await msg(page)).includes("右スワイプで決定"), `E3: guide says right swipe (${await msg(page)})`);
    // Wall-left shot (m04): release the left swipe, let the card bounce back to rest, verify the
    // steady-state guidance toast (opacity === 1) and M7 zero-overlap with the confirm CTA and dock
    // in both Light and Dark modes before capturing @2x Retina PNGs.
    const captureWallLeftToast = async (mode: "light" | "dark", filename: string) => {
      await setSkin(page, mode);
      await sleep(1100); // wait past guide throttle / previous toast
      await clearMsg(page);
      await swipe(cdp, c0.x, c0.y, -240, 0);
      await page.waitForFunction(() => {
        const toast = document.getElementById("arenaMsg") as HTMLElement | null;
        const card = document.querySelector("[data-testid=deck-card]") as HTMLElement | null;
        const wall = document.getElementById("wallBump") as HTMLElement | null;
        if (!toast || toast.hidden || !card) return false;
        const text = toast.textContent ?? "";
        if (!text.includes("右スワイプで決定")) return false;
        const op = parseFloat(getComputedStyle(toast).opacity);
        const tr = getComputedStyle(card).transform;
        const settled = tr === "none" || tr === "matrix(1, 0, 0, 1, 0, 0)";
        const wallGone = !wall || wall.hidden;
        return op >= 0.99 && settled && wallGone;
      }, null, { timeout: 3000 });
      const m7 = await page.evaluate(() => {
        const toast = document.getElementById("arenaMsg")!;
        const cta = document.querySelector("[data-testid=card-confirm-btn]")!;
        const dock = document.getElementById("dock")!;
        const tr = toast.getBoundingClientRect();
        const cr = cta.getBoundingClientRect();
        const dr = dock.getBoundingClientRect();
        return {
          text: toast.textContent ?? "",
          opacity: parseFloat(getComputedStyle(toast).opacity),
          toast: { top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height },
          ctaTop: cr.top,
          dockTop: dr.top,
        };
      });
      expect(m7.opacity === 1, `m04 (${mode}): guidance toast steady opacity === 1 (got ${m7.opacity})`);
      expect(m7.text.includes("右スワイプで決定"), `m04 (${mode}): guidance toast text (${m7.text})`);
      expect(m7.toast.height > 0 && m7.toast.width > 0, `m04 (${mode}): guidance toast has layout box`);
      expect(m7.toast.bottom <= m7.ctaTop, `m04 (${mode}) M7: toast bottom (${m7.toast.bottom}) <= CTA top (${m7.ctaTop})`);
      expect(m7.toast.bottom <= m7.dockTop, `m04 (${mode}) M7: toast bottom (${m7.toast.bottom}) <= dock top (${m7.dockTop})`);
      await shot(page, filename, { animations: "allow", redMax: 0.005 });
    };
    await captureWallLeftToast("light", "m04-multi-wall-left-light.png");
    await captureWallLeftToast("dark", "m04-multi-wall-left-dark.png");
    await setSkin(page, "light");
    await page.evaluate(() => ((document.getElementById("arenaMsg") as HTMLElement).hidden = true));
    pass("E3 2 checked + left swipe: bounce, checks kept, steady 右スワイプで決定 toast & M7 zero-overlap (Light/Dark)");

    const waitStampSteady = async () => {
      await page.waitForFunction(() => {
        const st = document.querySelector("[data-testid=decision-stamp]") as HTMLElement | null;
        const ut = document.getElementById("undoToast") as HTMLElement | null;
        if (!st || !ut || ut.hidden) return false;
        const stOp = parseFloat(getComputedStyle(st).opacity);
        const utOp = parseFloat(getComputedStyle(ut).opacity);
        const anim = st.getAnimations()[0];
        const t = typeof anim?.currentTime === "number" ? anim.currentTime : 350;
        return stOp >= 0.99 && utOp >= 0.99 && t >= 260 && t <= 500;
      }, null, { timeout: 2000 });
    };

    // ---- E4: right swipe commits the set (stamp), E6: undo restores the checks ----------------
    await touch(cdp, "touchStart", [c0]);
    for (let i = 1; i <= 8; i++) {
      await sleep(22);
      await touch(cdp, "touchMove", [{ x: c0.x + i * 14, y: c0.y }]);
    }
    expect((await page.evaluate(() => document.body.textContent ?? "")).includes("2件で決定"), "E4: right pill reads ✓ 2件で決定 while dragging");
    await bothSkins(page, "m03-multi-swipe-right", { animations: "allow", redMax: 0.005 });
    for (let i = 9; i <= 18; i++) {
      await sleep(22);
      await touch(cdp, "touchMove", [{ x: c0.x + i * 14, y: c0.y }]);
    }
    await touch(cdp, "touchEnd", []);
    await waitStampSteady();
    expect((await page.textContent("[data-testid=decision-stamp]"))?.includes("2件で決定"), "E4: stamp 2件で決定");
    expect((await page.textContent("[data-testid=decision-stamp]"))?.includes("オフライン同期 他1件"), "E4: stamp sub names the first + 他1件");
    await shot(page, "m09-stamp-light.png", { animations: "allow", redMax: 0.005 });
    await page.waitForSelector("#undoToast:not([hidden])");
    expect((sent.length as number) === 0, "E4: nothing sent inside the undo window");
    await sleep(420);
    await page.locator("[data-testid=undo-btn]").click();
    await page.waitForSelector("#undoToast", { state: "hidden" });
    await page.waitForFunction((id) => document.querySelector("[data-testid=deck-card]")?.getAttribute("data-card-id") === id, orca(120));
    expect(JSON.stringify(await checked(page)) === "[0,2]", "E6: undo brings the card back with both checks");
    pass("E4 right swipe: pill ✓ 2件で決定, stamp 2件で決定 / オフライン同期 他1件; E6 undo keeps the 2 checks");

    // ---- E5: confirm pill sends the same set ---------------------------------------------------
    await setSkin(page, "dark");
    await click(page, "[data-testid=card-confirm-btn]");
    await waitStampSteady();
    await shot(page, "m09-stamp-dark.png", { animations: "allow", redMax: 0.005 });
    await setSkin(page, "light");
    await sendNowAndWait(1);
    const m1 = sent[0]!;
    expect(m1.item === 120, "E5: delivered to #120");
    expect(m1.body.includes("次のリリースに入れる機能はどれですか？ → オフライン同期, タグの一括編集"), `E5: Orca line "→ A, C":\n${m1.body}`);
    const t1 = trailer(m1.body);
    expect(t1.via === "multi" && JSON.stringify(t1.answers[0].options) === "[0,2]" && t1.answers[0].multi === true && t1.answers[0].multiBy === "ask", `E5: trailer ${JSON.stringify(t1)}`);
    pass("E5 confirm pill: one Orca message → オフライン同期, タグの一括編集, options [0,2], via multi");

    // ---- E7: owner opt-in pill on a single-select card -----------------------------------------
    await view(orca(121));
    expect((await page.locator("[data-testid^=opt-check-]").count()) === 0, "E7: single card starts without check rows");
    const pill = page.locator("[data-testid=opts-multi-toggle]");
    expect((await pill.getAttribute("aria-pressed")) === "false", "E7: pill off");
    const hit = await pill.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const before = getComputedStyle(el, "::before");
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      const hits = [cy - 20, cy + 20].map((y) => el.contains(document.elementFromPoint(cx, y)));
      return { h: before.height, w: parseFloat(before.width), hits, boxH: b.height };
    });
    expect(hit.h === "44px" && hit.w >= 44 && hit.hits.every(Boolean), `E7: pill hit target ≥ 44×44 (${JSON.stringify(hit)})`);
    await bothSkins(page, "m05-single-optin-pill");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForSelector("[data-select=multi]");
    await click(page, "[data-testid=opt-check-2]");
    await click(page, "[data-testid=opt-check-1]");
    expect(JSON.stringify(await checked(page)) === "[1,2]", "E7: 2 checked after opt-in");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    const sel = await page.evaluate(() => document.querySelector("[data-testid=layer2] [aria-selected=true]")?.textContent ?? "");
    expect(sel.includes("通知の整理"), `E7: back to single selects the first checked row in display order (${sel})`);
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForSelector("[data-select=multi]");
    expect(JSON.stringify(await checked(page)) === "[1,2]", "E7: the 2 checks come back");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    await sleep(100);
    await click(page, "[data-testid=card-confirm-btn]");
    await sendNowAndWait(2);
    expect(sent[1]!.item === 121 && sent[1]!.body.includes("最優先で直すのはどれですか？ → 通知の整理"), `E7: single answer sent:\n${sent[1]!.body}`);
    expect(!sent[1]!.body.includes('"multi"'), "E7: a single answer carries no multi fields");
    pass("E7 opt-in pill: 44×44 hit, checks survive mode flips, back to single sends the first checked row");

    // ---- E8: untouched single card still swipes as before --------------------------------------
    await view(orca(127));
    const c8 = await cardCenter(page);
    await swipe(cdp, c8.x, c8.y, 240, 0);
    await sendNowAndWait(3);
    expect(sent[2]!.item === 127 && sent[2]!.body.includes("→ 検索の高速化"), "E8: right swipe sends the recommended option");
    expect(trailer(sent[2]!.body).via === "swipe-right", "E8: via swipe-right");
    pass("E8 regression: untouched single card sends with one right swipe");

    // ---- E9: wording hint defaults to multi, 単一に戻す ----------------------------------------
    await view(orca(122));
    await page.waitForSelector("[data-select=multi]");
    expect((await page.textContent("[data-testid=opts-multi-badge]"))?.includes("文面から判定"), "E9: badge says the wording made it multi");
    expect((await page.textContent("[data-testid=opts-multi-toggle]"))?.includes("単一に戻す"), "E9: 単一に戻す switch");
    await click(page, "[data-testid=opt-check-0]");
    expect((await page.textContent("[data-testid=opts-multi-badge]")) === "複数選択（文面から判定） · 1/3", `E9: symmetric middot spacing (${await page.textContent("[data-testid=opts-multi-badge]")})`);
    await bothSkins(page, "m06-hint-default");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    const c9 = await cardCenter(page);
    await swipe(cdp, c9.x, c9.y, 240, 0);
    await sendNowAndWait(4);
    expect(sent[3]!.item === 122 && sent[3]!.body.includes("→ 検索の高速化") && trailer(sent[3]!.body).via === "swipe-right", `E9: single swipe after 単一に戻す:\n${sent[3]!.body}`);
    pass("E9 hint: multi by default (文面から判定 · 1/3), 単一に戻す restores a normal swipe");

    // ---- F1 E2E: hint card with recommended: 1 -> multi matches single display order [1,0,2], 単一に戻す keeps 右 = 推奨 (index 1) -----
    await view(orca(133));
    await page.waitForSelector("[data-select=multi]");
    const f1MultiOrder = await page.evaluate(() =>
      [...document.querySelectorAll("[data-testid^=opt-check-]")].map((b) => ({
        reply: Number(b.getAttribute("data-reply")),
        label: b.querySelector(".opt-label")?.textContent ?? "",
        rec: (b.textContent ?? "").includes("推奨"),
      })),
    );
    expect(
      JSON.stringify(f1MultiOrder) ===
        JSON.stringify([
          { reply: 1, label: "やめる", rec: true },
          { reply: 0, label: "公開する", rec: false },
          { reply: 2, label: "延期", rec: false },
        ]),
      `F1: hint multi rows match single-select display order [1,0,2] with explicit 推奨 at top (${JSON.stringify(f1MultiOrder)})`,
    );
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    const f1Top = await page.evaluate(() => {
      const first = document.querySelector("[data-testid=layer2] [role=option]") as HTMLElement | null;
      return { testid: first?.getAttribute("data-testid"), text: first?.textContent ?? "" };
    });
    expect(
      f1Top.testid === "opt-right" && f1Top.text.includes("→") && f1Top.text.includes("推奨") && f1Top.text.includes("やめる"),
      `F1: 単一に戻す keeps やめる (index 1) at top with → + 推奨 (${JSON.stringify(f1Top)})`,
    );
    const beforeF1 = sent.length;
    const cf1 = await cardCenter(page);
    await swipe(cdp, cf1.x, cf1.y, 240, 0);
    await sendNowAndWait(beforeF1 + 1);
    const sf1 = sent.at(-1)!;
    const tf1 = trailer(sf1.body);
    expect(
      sf1.item === 133 && sf1.body.includes("どうしますか？（複数選択可） → やめる") && !sf1.body.includes("→ 公開する"),
      `F1: right swipe sends → やめる (not option 0):\n${sf1.body}`,
    );
    expect(tf1.via === "swipe-right" && tf1.answers[0].option === 1 && tf1.answers[0].label === "やめる", `F1: trailer option 1 (${JSON.stringify(tf1)})`);
    pass("F1 hint + recommended: 1: multi keeps display order [1,0,2] without jumping, 単一に戻す keeps → やめる (推奨) at top, right swipe sends option 1");

    // ---- F3 E2E (Probe B): multi pill ON -> OFF preserves a saved comment answer ----------------
    await view(orca(134));
    await blur(page);
    await page.keyboard.press("ArrowRight"); // Q1 -> 今月末
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForSelector("[data-select=multi]");
    await click(page, "[data-testid=opt-check-1]");
    expect(JSON.stringify(await checked(page)) === "[1]", "F3: row 1 checked on Q2");
    await click(page, "[data-testid=opt-check-1]");
    expect((await checked(page)).length === 0, "F3: row 1 unchecked on Q2");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await page.fill("[data-testid=comment-input]", "自分の言葉の回答");
    await click(page, "[data-testid=comment-send-btn]");
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    await click(page, "[data-testid=card-back-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    expect((await page.getAttribute("[data-testid=opt-comment]", "data-answered")) === "true", "F3: Q2 comment answer saved before pill toggle");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForSelector("[data-select=multi]");
    expect((await page.getAttribute("[data-testid=opt-comment]", "data-answered")) === "true", "F3: multi pill ON keeps saved comment answer");
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForFunction(() => !document.querySelector("[data-select=multi]"));
    expect((await page.getAttribute("[data-testid=opt-comment]", "data-answered")) === "true", "F3: multi pill OFF keeps saved comment answer");
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    expect((await page.getAttribute("[data-testid=seq-done-1]", "data-via")) === "comment", "F3: Q2 summary remains comment on Q3");
    const beforeF3 = sent.length;
    await blur(page);
    await page.keyboard.press("ArrowRight"); // Q3 -> 残す
    await sendNowAndWait(beforeF3 + 1);
    const sf3 = sent.at(-1)!;
    const tf3 = trailer(sf3.body);
    expect(sf3.item === 134 && sf3.body.includes("2. 告知先はどこにしますか？ → [コメント] 自分の言葉の回答"), `F3: final message preserves Q2 comment:\n${sf3.body}`);
    expect(tf3.via === "sequence" && tf3.answers[1].via === "comment" && tf3.answers[1].label === "自分の言葉の回答", `F3: trailer preserves comment (${JSON.stringify(tf3.answers)})`);
    pass("F3 sequence (Probe B): multi pill ON/OFF preserves saved comment answer and delivers it intact");

    // ---- E10 / E11: sequence with a multi step -------------------------------------------------
    const before10 = sent.length;
    await view(orca(123));
    await blur(page);
    await page.keyboard.press("ArrowRight"); // Q1 -> 今月末
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    await page.waitForSelector("[data-select=multi]");
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-2]");
    expect((await confirmText(page))?.includes("2件で次へ"), `E10: CTA 2件で次へ (${await confirmText(page)})`);
    await bothSkins(page, "m07-sequence-multi-step");
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    const done1 = await page.textContent("[data-testid=seq-done-1]");
    expect(done1?.includes("2. 2件: ブログ, フォーラム"), `E10: step summary (${done1})`);
    expect((await page.getAttribute("[data-testid=seq-done-1]", "data-via")) === "multi", "E10: summary marked multi");
    expect((sent.length as number) === before10, "E10: nothing sent before the last step");
    // E11: back to Q2, answer it by comment, then a checkbox switches it back to the checked set.
    await click(page, "[data-testid=card-back-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    expect(JSON.stringify(await checked(page)) === "[0,2]", "E11: back-nav shows the saved checks");
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await page.fill("[data-testid=comment-input]", "告知はブログだけで十分");
    await click(page, "[data-testid=comment-close-btn]"); // cancel
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    expect(JSON.stringify(await checked(page)) === "[0,2]", "E11: cancel keeps the checks");
    await click(page, "[data-testid=opt-comment]");
    await page.waitForSelector("#drawerBackdrop:not([hidden])");
    await page.fill("[data-testid=comment-input]", "告知はブログだけで十分");
    await click(page, "[data-testid=comment-send-btn]");
    await page.waitForSelector("#drawerBackdrop", { state: "hidden" });
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    expect((await page.getAttribute("[data-testid=seq-done-1]", "data-via")) === "comment", "E11: Q2 answered by comment");
    await click(page, "[data-testid=card-back-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("2 / 3"));
    expect(JSON.stringify(await checked(page)) === "[0,2]", "E11: checks preserved under the comment answer");
    await click(page, "[data-testid=opt-check-1]");
    expect(JSON.stringify(await checked(page)) === "[0,1,2]", "E11: checkbox toggled");
    expect((await page.locator("[data-testid=opt-comment]").getAttribute("data-answered")) === "false", "E11: tapping a checkbox switches the answer back to the checked set");
    // Back-nav uncheck: 0 checked clears the step's answer.
    for (const i of [0, 1, 2]) await click(page, `[data-testid=opt-check-${i}]`);
    expect((await checked(page)).length === 0, "back-nav: all unchecked");
    expect((await confirmText(page))?.includes("項目をタップして選択"), "back-nav: CTA explains again");
    await click(page, "[data-testid=opt-check-1]");
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForFunction(() => document.querySelector("[data-testid=seq-step]")?.textContent?.includes("3 / 3"));
    await blur(page);
    await page.keyboard.press("ArrowRight"); // Q3 -> 3か月残す
    await sendNowAndWait(before10 + 1);
    const s5 = sent.at(-1)!;
    expect(s5.item === 123 && s5.body.includes("告知に使う場所はどれですか？ → ニュースレター") && !s5.body.includes("告知はブログだけで十分"), `E11: final message uses the checked set:\n${s5.body}`);
    const t5 = trailer(s5.body);
    expect(t5.via === "sequence" && JSON.stringify(t5.answers[1].options) === "[1]" && t5.answers[1].multiBy === "ask", `E10: trailer ${JSON.stringify(t5.answers)}`);
    pass("E10 sequence: 2件で次へ + step summary; E11 comment cancel keeps / save replaces / checkbox switches back; back-nav uncheck clears");

    // ---- 2-option opt-in renders vertical full-width rows ---------------------------------------
    await view(orca(124));
    await click(page, "[data-testid=opts-multi-toggle]");
    await page.waitForSelector("[data-select=multi]");
    const geo = await page.evaluate(() => {
      const list = document.querySelector("[data-select=multi]")!.getBoundingClientRect();
      const rows = [...document.querySelectorAll("[data-select=multi] > li")].map((li) => li.getBoundingClientRect()).filter((r) => r.width > 0);
      return { listW: list.width, rows: rows.map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })) };
    });
    expect(geo.rows.length === 2, `2-option: 2 rows (${JSON.stringify(geo)})`);
    expect(geo.rows[1]!.y >= geo.rows[0]!.y + geo.rows[0]!.h - 1, "2-option: rows stacked vertically");
    expect(geo.rows.every((r) => r.w >= geo.listW * 0.95), "2-option: rows full width");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "2-option: no horizontal overflow");
    await click(page, "[data-testid=opts-multi-toggle]");
    pass("2-option opt-in: vertical full-width checkbox rows at 390×844");

    // ---- E12: irreversible option in the set -> 確認して確定 sheet, hold sends -----------------
    const before12 = sent.length;
    await view(orca(126));
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-5]");
    expect((await confirmText(page))?.includes("確認して確定"), `E12: CTA 確認して確定 (${await confirmText(page)})`);
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForSelector("#holdBackdrop:not([hidden])");
    const rows = await page.evaluate(() => [...document.querySelectorAll("[data-testid=hold-list] li.multi")].map((li) => ({ hard: li.classList.contains("hard"), text: li.textContent ?? "" })));
    expect(rows.length === 2 && rows.filter((r) => r.hard).length === 1, `E12: 2 rows, 1 hard (${JSON.stringify(rows)})`);
    expect(rows.some((r) => r.text.includes("削除したデータは戻せない")), "E12: the hard row explains why");
    await bothSkins(page, "m08-hold-sheet-multi", { redMax: 0.02 });
    const hb = await page.locator("[data-testid=hold-btn]").boundingBox();
    expect(hb, "hold button box");
    const hc = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 };
    await touch(cdp, "touchStart", [hc]);
    await sleep(220);
    await touch(cdp, "touchEnd", []);
    await sleep(200);
    expect(await page.locator("#holdBackdrop").isVisible(), "E12: a short press keeps the sheet");
    expect((sent.length as number) === before12, "E12: a short press sends nothing");
    await touch(cdp, "touchStart", [hc]);
    await sleep(850);
    await touch(cdp, "touchEnd", []);
    await sendNowAndWait(before12 + 1);
    const s12 = sent.at(-1)!;
    expect(s12.item === 126 && s12.body.includes("押さえて確定") && JSON.stringify(trailer(s12.body).answers[0].options) === "[0,5]", `E12: held send:\n${s12.body}`);
    pass("E12 irreversible in the set: 確認して確定 sheet (2 rows, 1 hard + why), 0.65 s hold sends options [0,5]");

    // ---- E13 (M1): the ask changes while 2 are checked -----------------------------------------
    await view(orca(128));
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-1]");
    expect(JSON.stringify(await checked(page)) === "[0,1]", "E13: 2 checked");
    items.get(128)!.eventId = "evt-128b";
    await refreshServer();
    await page.waitForFunction(() => (document.querySelector("[data-testid=deck-card]")?.getAttribute("data-render-key") ?? "").includes("|evt-128b|"), null, { timeout: 10_000 });
    await clearMsg(page);
    await blur(page);
    await page.keyboard.press("1");
    await sleep(80);
    expect((await checked(page)).length === 0, "E13: checks cleared on the new ask; a key inside the settle window toggles nothing");
    expect((await msg(page)).includes("問いが更新されました"), `E13: ask-updated notice (${await msg(page)})`);
    const before13 = sent.length;
    await click(page, "[data-testid=card-confirm-btn]");
    await sleep(100);
    expect(!(await toastVisible(page)) && (sent.length as number) === before13, "E13: nothing queued or sent");
    await sleep(650);
    await page.keyboard.press("1");
    expect(JSON.stringify(await checked(page)) === "[0]", "E13: after the settle window the key toggles");
    await page.keyboard.press("1");
    pass("E13 M1: new ask clears the checks; key / confirm inside 600 ms ignored with 問いが更新されました");

    // ---- E15 (#294): lost response is verified, never double-sent ------------------------------
    await view(orca(129));
    await click(page, "[data-testid=opt-check-1]");
    await click(page, "[data-testid=opt-check-3]");
    let dropped = false;
    await page.route("**/api/decide", async (route: Route) => {
      if (!dropped) {
        dropped = true;
        const res = await route.fetch();
        await res.body();
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForSelector("#undoToast:not([hidden])");
    await click(page, "#sendNowBtn");
    await page.waitForFunction(() => (document.getElementById("arenaMsg")?.textContent ?? "").includes("送信を確認しました"), null, { timeout: 10_000 });
    await sleep(1200);
    expect(dropped, "E15: the response was dropped");
    expect(sent.filter((s) => s.item === 129).length === 1, `E15: exactly one send for #129 (${sent.map((s) => s.item)})`);
    expect(JSON.stringify(trailer(sent.find((s) => s.item === 129)!.body).answers[0].options) === "[1,3]", "E15: the verified send carries options [1,3]");
    await page.unroute("**/api/decide");
    pass("E15 #294: lost response -> verifying -> 送信を確認しました, exactly 1 send");

    // ---- E16 (M3): the item left Needs you before the send -------------------------------------
    await view(orca(130));
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-4]");
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForSelector("#undoToast:not([hidden])");
    const before16 = sent.length;
    items.delete(130);
    await refreshServer();
    const decided = page.waitForResponse((r) => r.url().includes("/api/decide"), { timeout: 8000 });
    await click(page, "#sendNowBtn");
    const res16 = await decided;
    expect(res16.status() === 409, `E16: 409 for a gone item (got ${res16.status()})`);
    expect(((await res16.json()) as { code?: string }).code === "stale_target", "E16: code stale_target");
    await sleep(500);
    expect(sent.length === before16, "E16: nothing reached Orca");
    pass("E16 M3: item gone before the send -> 409 stale_target, 0 sends");

    // ---- E19: fullscreen viewer never decides --------------------------------------------------
    await view(orca(125));
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-1]");
    await page.locator("[data-testid=card-media]").first().click();
    await page.waitForSelector("[data-testid=fullscreen-modal]:not([hidden])");
    const st = await page.locator("[data-testid=fs-stage]").boundingBox();
    expect(st, "fs stage box");
    const before19 = sent.length;
    await swipe(cdp, st.x + st.width / 2, st.y + st.height / 2, 240, 0);
    await sleep(500);
    expect(!(await toastVisible(page)) && sent.length === before19, "E19: a right swipe in the viewer decides nothing");
    await click(page, "[data-testid=fs-close-btn]");
    await page.waitForSelector("[data-testid=fullscreen-modal]", { state: "hidden" });
    expect((await cardId(page)) === orca(125) && JSON.stringify(await checked(page)) === "[0,1]", "E19: card and checks intact after the viewer");
    pass("E19 fullscreen: viewer swipes never decide; checks survive");

    // ---- E18: inbox ask { multi: true } answered on screen --------------------------------------
    const created = await page.evaluate(async (token) => {
      const r = await fetch("/api/inbox/asks", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ agent: "PlannerBot", title: "Field Notes v3: 調査の対象", question: "調べる対象はどれですか？", options: [{ label: "競合アプリ" }, { label: "既存ユーザー" }, { label: "新規ユーザー" }], multi: true }),
      });
      return { status: r.status, body: (await r.json()) as { id: string; cardId: string } };
    }, INBOX_TOKEN);
    expect(created.status === 201, `E18: inbox ask created (${created.status})`);
    await view(created.body.cardId);
    await page.waitForSelector("[data-select=multi]");
    await click(page, "[data-testid=opt-check-0]");
    await click(page, "[data-testid=opt-check-2]");
    await click(page, "[data-testid=card-confirm-btn]");
    await page.waitForSelector("#undoToast:not([hidden])");
    await click(page, "#sendNowBtn");
    const waited = await page.evaluate(
      async ({ token, id }) => {
        const r = await fetch(`/api/inbox/asks/${id}/wait?timeout=10`, { headers: { authorization: `Bearer ${token}` } });
        return (await r.json()) as { ask?: { status: string; resolution?: { answers?: Array<Record<string, unknown>> } }; status?: string; resolution?: { answers?: Array<Record<string, unknown>> } };
      },
      { token: INBOX_TOKEN, id: created.body.id },
    );
    const av = waited.ask ?? waited;
    const a0 = av.resolution?.answers?.[0];
    expect(av.status === "answered" && a0?.multi === true && JSON.stringify(a0.options) === "[0,2]" && JSON.stringify(a0.labels) === JSON.stringify(["競合アプリ", "新規ユーザー"]), `E18: /wait answer ${JSON.stringify(av)}`);
    pass("E18 inbox: multi ask answered on screen; /wait returns multi / options [0,2] / labels");
    expect(pageErrors.length === 0, `browser errors: ${pageErrors.join("; ")}`);
    await context.close();

    // ---- E17: desktop keyboard (1280×800) -------------------------------------------------------
    items.set(131, { title: "Field Notes v3: 次の四半期", eventId: "evt-131", questions: [multiQ("次の四半期に入れる機能はどれですか？")] });
    const desk = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale: "ja-JP", serviceWorkers: "block" });
    const dp = await desk.newPage();
    const deskErrors: string[] = [];
    dp.on("pageerror", (e) => deskErrors.push(e.message));
    await dp.goto(base, { waitUntil: "load" });
    await dp.waitForFunction(() => document.body.dataset.ready === "1");
    await view(orca(131), dp);
    await setSkin(dp, "light");
    await blur(dp);
    await dp.keyboard.press("1");
    await dp.keyboard.press("3");
    expect(JSON.stringify(await checked(dp)) === "[0,2]", `E17: keys 1 and 3 toggle rows (${await checked(dp)})`);
    await dp.keyboard.down("2");
    await dp.keyboard.down("2"); // auto-repeat
    await dp.keyboard.down("2");
    await dp.keyboard.up("2");
    expect(JSON.stringify(await checked(dp)) === "[0,1,2]", "E17: a held key toggles once (repeat ignored)");
    await dp.keyboard.press("2");
    await dp.keyboard.press("Meta+1");
    await dp.keyboard.press("Control+1");
    expect(JSON.stringify(await checked(dp)) === "[0,2]", "E17: ⌘1 / Ctrl+1 ignored");
    expect(await dp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "E17: no horizontal overflow at 1280");
    await bothSkins(dp, "d01-desktop-multi-keyboard");
    await dp.keyboard.press("ArrowLeft");
    await sleep(200);
    expect(!(await toastVisible(dp)), "E17: ← is a wall in multi mode");
    const before17 = sent.length;
    await dp.keyboard.press("ArrowRight");
    await sendNowAndWait(before17 + 1, dp);
    const s17 = sent.at(-1)!;
    expect(s17.item === 131 && JSON.stringify(trailer(s17.body).answers[0].options) === "[0,2]", `E17: → sends options [0,2]:\n${s17.body}`);
    expect(deskErrors.length === 0, `browser errors (desktop): ${deskErrors.join("; ")}`);
    await desk.close();
    pass("E17 keyboard: 1 / 3 toggle, repeat + ⌘ ignored, ← wall, → sends [0,2]");

    // ---- E14 (M4): checks defer a stale-bundle reload until the send ----------------------------
    items.set(132, { title: "Field Notes v3: 版の確認", eventId: "evt-132", questions: [multiQ("この版に入れる機能はどれですか？")] });
    const c2 = await mobile(browser);
    const p2 = await c2.newPage();
    const loads = { n: 0 };
    p2.on("load", () => loads.n++);
    let releaseHealth: () => void = () => {};
    const healthGate = new Promise<void>((r) => (releaseHealth = r));
    await p2.route("**/api/health", async (route) => {
      await healthGate;
      await route.continue();
    });
    await p2.route("**/api/events", (route) => route.abort());
    await p2.goto(base2, { waitUntil: "load" });
    await p2.waitForFunction(() => document.body.dataset.ready === "1");
    await view(orca(132), p2);
    await click(p2, "[data-testid=opt-check-0]");
    await click(p2, "[data-testid=opt-check-1]");
    releaseHealth();
    await p2.waitForFunction(() => document.body.dataset.reloadPending === "1", null, { timeout: 6000 });
    await sleep(1000);
    expect(loads.n === 1, `E14: no reload while 2 checks are unsent (loads=${loads.n})`);
    expect(JSON.stringify(await checked(p2)) === "[0,1]", "E14: checks intact");
    await p2.unroute("**/api/health");
    const before14 = sent.length;
    await click(p2, "[data-testid=card-confirm-btn]");
    await p2.waitForSelector("#undoToast:not([hidden])");
    await click(p2, "#sendNowBtn");
    for (let k = 0; k < 80 && sent.length === before14; k++) await sleep(100);
    expect(sent.length === before14 + 1 && sent.at(-1)!.item === 132, "E14: the checked set was sent");
    // SSE is cut in this context: the next queue sync (here the refresh button) drops the delivered
    // card's UI state, and the deferred reload runs once nothing unsent is left.
    await sleep(600);
    await click(p2, "#refreshQueue").catch(() => {});
    for (let k = 0; k < 60 && loads.n < 2; k++) await sleep(100);
    expect((loads.n as number) === 2, `E14: reloaded once after the send (loads=${loads.n})`);
    await c2.close();
    pass("E14 M4: reload deferred (data-reload-pending=1) while checks are unsent; reloads once after the send");

    const reds = Object.entries(redShare).map(([k, v]) => `${k}=${(v * 100).toFixed(3)}%`);
    console.log(`  Signal-Red share: ${reds.join(", ")}`);
    console.log(`Multi-select E2E passed (${passed.length} groups, ${sent.length} Orca sends); screenshots: ${SHOTS}`);
  } finally {
    await browser?.close();
    server.stop(true);
    server2.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  runMultiSelectE2E().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
