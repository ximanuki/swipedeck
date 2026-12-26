// Item #501 E2E:
//   Part 1: 4-question sequence card (Item #489 shape: 2-opt, 3-opt, 3-opt, 2-opt) in 原文 (#origSheet)
//           & wide reader (#readerBody) across 412px Dark/Light and 1440px Dark/Light @2x:
//           - Fullwidth ／ inside parens & nested parens stays intact inside 変わる cells (zero 起きる: leak)
//           - Clean table copy innerText (no stray newlines around headers), 3-col edge-fade scroll, 0px overflow
//   Part 2: Per-question 「コメントで答える」 media attachments (file input, paste, remove, inline error,
//           attachment-only answer, card preview, edit restore, 原文 reflection, Orca --file delivery,
//           Inbox/MCP delivery + Bearer fetch, History Detail per-question attachments, 8-Bit/Terminal 0px corners).
// Captures @2x PNGs into .jade/seq-comment-media-shots/ (untracked).

import "../isolate-data-dir";
import { chromium, type Browser, type Page } from "playwright-core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "seq-comment-media-shots");
const TOKEN = "seq-media-e2e-token-".padEnd(48, "m");
const PHONE = { width: 412, height: 917 };
const DESKTOP = { width: 1440, height: 900 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

function makeSamplePng(r: number, g: number, b: number): Buffer {
  const w = 96;
  const h = 64;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const border = x < 4 || y < 4 || x >= w - 4 || y >= h - 4;
      rgba[i] = border ? 240 : r;
      rgba[i + 1] = border ? 240 : g;
      rgba[i + 2] = border ? 240 : b;
      rgba[i + 3] = 255;
    }
  }
  return encodePng(w, h, rgba);
}

const QUESTIONS_489 = [
  {
    prompt: "「問題なし・完了にする」（ひとこと無し）のとき、AI を起こさず 0 トークンで閉じてよいですか?",
    recommended: 0,
    options: [
      {
        label: "0 トークンで閉じる",
        detail: "変わること: ひとこと無しの完了承認は AI を起こさずそのまま完了にする ／ よい点: 1 件あたり数万トークン節約できる ／ 悪い点: AI の完了あいさつが出なくなる ／ 手間: なし（承認後に設計へ反映）",
      },
      {
        label: "今まで通り AI を起こす",
        detail: "変わること: 完了承認でも AI が起動して返事をする ／ よい点: 完了ログがチャットに残る ／ 悪い点: 毎回トークンを消費する ／ 手間: なし",
      },
    ],
  },
  {
    prompt: "連続スワイプのまとめ配送（コメントや分からんは常に即時）、どう待ちますか?",
    recommended: 0,
    options: [
      {
        label: "15 秒の無操作でまとめて送る",
        detail: "変わること: 連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時） ／ よい点: 起動回数を大きく減らせる ／ 悪い点: 最後のスワイプから最大 15 秒待つ ／ 手間: 初回設定のみ",
      },
      {
        label: "5 秒だけ待ってまとめて送る",
        detail: "変わること: 5 秒以内の連続スワイプだけまとめる ／ よい点: 反応が速い ／ 悪い点: 読む時間が長いとまとまらない ／ 手間: なし",
      },
      {
        label: "まとめず毎回すぐ送る",
        detail: "変わること: 今まで通り 1 件ずつ即座に送る ／ よい点: 待ち時間ゼロ ／ 悪い点: 連続承認のたびに AI が起きる ／ 手間: なし",
      },
    ],
  },
  {
    prompt: "比較表を「原文」へ移した今のカード面、さらに短い lite 表示を作りますか?",
    recommended: 0,
    options: [
      {
        label: "今は作らず現行のままでいく",
        detail: "変わること: 現行のカード面のまま運用する ／ よい点: 実装・保守コストが増えない ／ 悪い点: 情報量が多いカードでは少し縦に長い ／ 手間: なし",
      },
      {
        label: "設定で切替できる lite 表示を作る",
        detail: "変わること: タイトルと選択肢だけの短い表示を選べるようにする ／ よい点: 流し読みが速くなる ／ 悪い点: 切替 UI とテストが増える ／ 手間: なし",
      },
      {
        label: "自動で短い表示に切り替える",
        detail: "変わること: 設問数が多いカードだけ自動で lite 表示にする ／ よい点: 設定不要で画面がすっきりする ／ 悪い点: カードごとに見た目が変わる ／ 手間: なし",
      },
    ],
  },
  {
    prompt: "一番効く「長寿チャット切替運用」と「手順書短縮・返却最小化」からすぐ着手してよいですか?",
    recommended: 0,
    options: [
      {
        label: "この 2 つから着手する",
        detail: "変わること: 長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める ／ よい点: 削減効果が一番大きくすぐ効く ／ 悪い点: 他施策は後回しになる ／ 手間: なし（承認後に自動着手）",
      },
      {
        label: "まず計測レポートだけ先に確認する",
        detail: "変わること: 実装前にトークン消費の内訳レポートだけ先に出す ／ よい点: 数値を見てから優先順位を決められる ／ 悪い点: 着手が 1 ターン遅れる ／ 手間: なし",
      },
    ],
  },
];

async function shot(page: Page, name: string): Promise<void> {
  if (process.env.SWIPEDECK_SHOTS === "0") return;
  await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg");
    if (msg) msg.hidden = true;
  });
  await sleep(120);
  await page.screenshot({ path: join(SHOTS, name), animations: "disabled" });
}

async function setMode(page: Page, mode: "dark" | "light"): Promise<void> {
  await page.evaluate((m) => {
    const w = window as Window & { swipedeckPrefs?: { set: (p: { design?: string; scheme?: string; mode?: string }) => void } };
    w.swipedeckPrefs?.set({ design: "standard", scheme: "smoke", mode: m });
  }, mode);
  await sleep(150);
}

async function pastePngIntoDrawer(page: Page, pngBytes: Buffer, filename: string): Promise<void> {
  await page.evaluate(
    ({ arr, name }) => {
      const dt = new DataTransfer();
      const file = new File([new Uint8Array(arr)], name, { type: "image/png" });
      dt.items.add(file);
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      document.getElementById("commentInput")!.dispatchEvent(ev);
    },
    { arr: Array.from(pngBytes), name: filename },
  );
}

export async function runSeqCommentMediaOrigE2E(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "swipedeck-seq-media-e2e-")));
  const img1Path = join(tmp, "q1-mockup.png");
  const img2Path = join(tmp, "q2-only.png");
  const badHtmlPath = join(tmp, "bad.html");
  const png1 = makeSamplePng(46, 114, 184);
  const png2 = makeSamplePng(52, 148, 108);
  writeFileSync(img1Path, png1);
  writeFileSync(img2Path, png2);
  writeFileSync(badHtmlPath, "<!doctype html><html><body>blocked</body></html>");

  const orcaSends: Array<{ body: string; files: string[] }> = [];
  let orcaOpen = true;
  const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const runner: Runner = async (args) => {
    if (args[0] === "bot" && args[1] === "list") {
      return ok({ bots: [{ id: "1", name: "Planner", paused: false, chats: { count: 1 } }] });
    }
    if (args[0] === "orchestration") {
      const body = readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8");
      const files: string[] = [];
      for (let i = 0; i < args.length; i++) if (args[i] === "--file" && args[i + 1]) files.push(args[i + 1]!);
      orcaSends.push({ body, files });
      orcaOpen = false;
      return ok({ delivered: true });
    }
    if (args[2] === "list") {
      if (args.includes("in-progress") || !orcaOpen) return ok({ items: [], counts: {} });
      return ok({ items: [{ number: 489, title: "トークン節約の運用方針（4問）", question: { eventId: "e13235" } }], counts: { needs_you: 1 } });
    }
    if (args[2] === "show") {
      return ok({
        item: { number: 489, owner: { name: "Planner" }, title: "トークン節約の運用方針（4問）", status: orcaOpen ? "needs_you" : "in_progress" },
        events: [
          {
            id: "e13235",
            kind: "comment",
            actor: { kind: "bot" },
            data: {
              text: "トークン消費を抑える 4 方針を決めてください。",
              ask: {
                context: "決めること: AI 起動回数とトークン消費を抑える 4 つの運用方針\n安心材料: どれも後から設定で戻せます",
                questions: QUESTIONS_489,
              },
            },
          },
        ],
      });
    }
    return ok({});
  };

  const { server } = startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "all",
    inboxToken: TOKEN,
    liveEnabled: true,
    questionGateEnabled: false,
    runner,
    mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
    allowedHosts: buildAllowedHosts(""),
    lexiconPath: join(tmp, "LEXICON.md"),
    historyStorePath: join(tmp, "history.json"),
    inboxStorePath: join(tmp, "inbox.json"),
    chatAttachmentsDir: join(tmp, "chat-attachments"),
    botAvatars: new BotAvatars({ botsDir: join(tmp, "nb"), assetsDir: join(tmp, "na") }),
    log: () => {},
  });
  const base = `http://127.0.0.1:${server.port}`;
  const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--disable-gpu"] });

    // ---- 1. Mobile 412px: Part 1 (原文 4-question compare tables) + Part 2 (seq comment attachments -> Orca -> History Detail)
    const mobCtx = await browser.newContext({
      viewport: PHONE,
      deviceScaleFactor: 2,
      locale: "ja-JP",
      hasTouch: true,
      isMobile: true,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await mobCtx.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.goto(base + "?design=standard&scheme=smoke&mode=dark", { waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator('#card [data-testid="card-title"]', { hasText: "トークン節約の運用方針" }).waitFor({ timeout: 10_000 });
    await sleep(300);

    // Open 原文 and verify all 4 compare tables
    await page.locator('#card [data-testid="card-original-btn"]').click();
    await page.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    await sleep(300);

    const origAudit = await page.evaluate(() => {
      const body = document.getElementById("origBody")!;
      const tables = [...body.querySelectorAll<HTMLElement>('[data-testid="option-compare"]')].map((t) => {
        const box = t.closest<HTMLElement>(".cmp-box")!;
        const scroller = t.parentElement!;
        const headLine = t.innerText.split("\n")[0] ?? "";
        return {
          options: t.dataset.options,
          rows: [...t.querySelectorAll(".cmp-key")].map((n) => n.textContent),
          changeCells: [...t.querySelectorAll('tbody tr[data-row="change"] td')].map((td) => td.textContent),
          overflow: box.dataset.overflow,
          scrollW: scroller.scrollWidth,
          clientW: scroller.clientWidth,
          headLine,
        };
      });
      const optListTexts = [...body.querySelectorAll("ul.or-opts")].map((ul) => ul.textContent ?? "");
      return {
        tables,
        optListTexts,
        bodyOverflowX: body.scrollWidth - body.clientWidth,
        pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(origAudit.tables.length === 4, `expected 4 compare tables, got ${origAudit.tables.length}`);
    expect(origAudit.tables[0]!.options === "2" && origAudit.tables[1]!.options === "3" && origAudit.tables[2]!.options === "3" && origAudit.tables[3]!.options === "2", `option counts mismatch: ${JSON.stringify(origAudit.tables.map((t) => t.options))}`);
    expect(
      origAudit.tables[1]!.changeCells[0] === "連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時）",
      `Q2 change truncated: ${origAudit.tables[1]!.changeCells[0]}`,
    );
    expect(
      origAudit.tables[3]!.changeCells[0] === "長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める",
      `Q4 nested parens truncated: ${origAudit.tables[3]!.changeCells[0]}`,
    );
    for (const ulText of origAudit.optListTexts) {
      expect(!ulText.includes("起きる:"), `leaked 起きる: fragment into ul.or-opts: ${ulText}`);
    }
    expect(origAudit.tables[0]!.headLine.includes("0 トークンで閉じる") && origAudit.tables[0]!.headLine.includes("今まで通り AI を起こす"), `clean single-line TSV header copy expected, got: ${JSON.stringify(origAudit.tables[0]!.headLine)}`);
    expect(origAudit.tables[1]!.overflow === "end" && origAudit.tables[2]!.overflow === "end", "3-option tables show end edge fade on 412px");
    expect(origAudit.bodyOverflowX <= 1 && origAudit.pageOverflowX <= 1, `0px horizontal overflow expected: ${JSON.stringify(origAudit)}`);

    // Shots: 412px Dark & Light for Q1/Q2 and Q3/Q4 in 原文
    await page.evaluate(() => document.querySelectorAll("#origBody .or-q")[0]?.scrollIntoView({ block: "start" }));
    await shot(page, "412-dark-orig-489-q1q2.png");
    await page.evaluate(() => document.querySelectorAll("#origBody .or-q")[2]?.scrollIntoView({ block: "start" }));
    await shot(page, "412-dark-orig-489-q3q4.png");

    await setMode(page, "light");
    await page.evaluate(() => document.querySelectorAll("#origBody .or-q")[0]?.scrollIntoView({ block: "start" }));
    await shot(page, "412-light-orig-489-q1q2.png");
    await page.evaluate(() => document.querySelectorAll("#origBody .or-q")[2]?.scrollIntoView({ block: "start" }));
    await shot(page, "412-light-orig-489-q3q4.png");
    await setMode(page, "dark");

    await page.locator("#origClose").click();
    await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    console.log("  ✓ Part 1 mobile 412px Dark/Light: 4-question 原文 compare tables verified");

    // ---- Part 2 on Mobile 412px: per-question comment attachments (file pick, paste, remove, error, edit restore, attachment-only, Orca delivery, History Detail)
    await page.locator('[data-testid="opt-comment"]').click();
    await page.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    expect((await page.getAttribute("#drawer", "data-mode")) === "answer", "drawer opens in answer mode");
    const attachMetrics = await page.evaluate(() => {
      const btn = document.getElementById("commentAttach")!;
      const rect = btn.getBoundingClientRect();
      const cs = getComputedStyle(btn);
      return {
        hidden: btn.hidden,
        w: rect.width,
        h: rect.height,
        tapHighlight: cs.getPropertyValue("-webkit-tap-highlight-color"),
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(!attachMetrics.hidden && attachMetrics.w >= 44 && attachMetrics.h >= 44, `attach btn >= 44px: ${JSON.stringify(attachMetrics)}`);
    expect(attachMetrics.tapHighlight === "rgba(0, 0, 0, 0)", `transparent tap highlight expected: ${attachMetrics.tapHighlight}`);
    expect(attachMetrics.overflowX <= 1, `0px overflow in answer drawer: ${attachMetrics.overflowX}`);

    // L2 P1-1: empty JA placeholder in answer mode must fit cleanly on 1 line with zero vertical clipping at 412px & 390px
    const placeholderCheck412 = await page.evaluate(() => {
      const inp = document.getElementById("commentInput") as HTMLTextAreaElement;
      return { placeholder: inp.placeholder, scrollH: inp.scrollHeight, clientH: inp.clientHeight };
    });
    expect(
      placeholderCheck412.scrollH <= placeholderCheck412.clientH + 1,
      `412px empty answer textarea must not vertically clip placeholder: ${JSON.stringify(placeholderCheck412)}`,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(100);
    const placeholderCheck390 = await page.evaluate(() => {
      const inp = document.getElementById("commentInput") as HTMLTextAreaElement;
      return { placeholder: inp.placeholder, scrollH: inp.scrollHeight, clientH: inp.clientHeight };
    });
    expect(
      placeholderCheck390.scrollH <= placeholderCheck390.clientH + 1,
      `390px empty answer textarea must not vertically clip placeholder: ${JSON.stringify(placeholderCheck390)}`,
    );
    await page.setViewportSize(PHONE);
    await sleep(100);

    // Unsupported HTML shows inline error (no alert)
    await page.locator('[data-testid="comment-attach-input"]').setInputFiles(badHtmlPath);
    await page.locator('[data-testid="comment-attach-status"]:not([hidden])').waitFor({ timeout: 5_000 });
    expect(((await page.textContent('[data-testid="comment-attach-status"]')) ?? "").includes("添付できません"), "unsupported format shows inline status");

    // Upload 1 PNG via file input + paste a 2nd PNG -> 2 staged thumbnails -> remove 1 -> 1 remains
    await page.locator('[data-testid="comment-attach-input"]').setInputFiles(img1Path);
    await page.waitForFunction(() => document.querySelectorAll('#commentStaging [data-testid="staged-item-image"]:not([data-uploading="true"])').length === 1);
    await pastePngIntoDrawer(page, png2, "pasted-q1.png");
    await page.waitForFunction(() => document.querySelectorAll('#commentStaging [data-testid="staged-item-image"]:not([data-uploading="true"])').length === 2);
    await page.locator('#commentStaging [data-testid="staged-remove"]').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('#commentStaging [data-testid="staged-item-image"]').length === 1);

    await page.fill('[data-testid="comment-input"]', "添付モックの構成で 0 トークン完了にしてください");
    await shot(page, "412-dark-seq-comment-attach-drawer.png");
    await setMode(page, "light");
    await shot(page, "412-light-seq-comment-attach-drawer.png");
    await setMode(page, "dark");

    // Confirm Q1 -> moves to Q2, seq-done-0 shows comment + 添付 1 件
    await page.locator('[data-testid="comment-send-btn"]').click();
    await page.locator("#drawerBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("2 / 4"));
    const seqDone0 = (await page.textContent('[data-testid="seq-done-0"]')) ?? "";
    expect(seqDone0.includes("添付 1 件") && seqDone0.includes("添付モックの構成で"), `seq-done-0 mismatch: ${seqDone0}`);

    // Navigate back to Q1 -> verify card preview thumbnail + edit restore + 原文 reflection
    await page.locator('[data-act="back"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("1 / 4"));
    expect((await page.locator('[data-testid="opt-comment-attachments"] img').count()) === 1, "Q1 opt-comment shows saved thumbnail");
    expect(((await page.textContent('[data-testid="opt-comment-attach-badge"]')) ?? "").includes("添付 1 件"), "Q1 attach badge shown");
    await shot(page, "412-dark-seq-comment-attach-card.png");

    // Tap opt-comment to edit -> staged attachment restored -> attach spec-notes.md chip so contrast & retro tests cover file chips too
    const mdPath = join(tmp, "spec-notes.md");
    writeFileSync(mdPath, "# Spec Notes\nKeep selected comment contrast >= 4.5:1.\n");
    await page.locator('[data-testid="opt-comment"]').click();
    await page.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    expect((await page.locator('#commentStaging [data-testid="staged-item-image"]').count()) === 1, "edit restores saved thumbnail");
    await page.locator('[data-testid="comment-close-btn"]').click();
    await page.locator("#drawerBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    expect((await page.locator('[data-testid="opt-comment-attachments"] img').count()) === 1, "closing edit keeps saved thumbnail");

    // Re-open Q1 edit to add a .md chip so .oc-att-chip/.oc-att-name/.oc-att-ext are verified live on selected card face
    await page.locator('[data-testid="opt-comment"]').click();
    await page.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    await page.locator('[data-testid="comment-attach-input"]').setInputFiles(mdPath);
    await page.waitForFunction(() => document.querySelectorAll('#commentStaging .staged-item:not([data-uploading="true"])').length === 2);
    await page.locator('[data-testid="comment-send-btn"]').click();
    await page.locator("#drawerBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("2 / 4"));
    await page.locator('[data-act="back"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("1 / 4"));
    expect((await page.locator('[data-testid="opt-comment-attachments"] .oc-att-chip').count()) === 1, "Q1 opt-comment shows file chip");

    // Open 原文 -> verify saved Q1 comment + thumbnail render alongside compare table
    await page.locator('#card [data-testid="card-original-btn"]').click();
    await page.locator("#origBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    expect((await page.locator('#origBody [data-testid="orig-comment-answer-0"]').count()) === 1, "原文 shows saved Q1 comment answer");
    expect((await page.locator('#origBody [data-testid="orig-comment-attachments-0"] img').count()) === 1, "原文 shows saved Q1 attachment thumbnail");
    await page.locator("#origClose").click();
    await page.locator("#origBackdrop").waitFor({ state: "hidden", timeout: 5_000 });

    // Check 8-Bit & Terminal retro 0px corners + WCAG AA >= 4.5:1 contrast on selected .opt.opt-comment across terminal, eight, dark, light (L2 P2-1 + R2 F1)
    const contrastThemes: Array<{ label: string; design: "standard" | "eight" | "terminal"; scheme: "smoke" | "ink"; mode: "dark" | "light" }> = [
      { label: "terminal", design: "terminal", scheme: "ink", mode: "dark" },
      { label: "eight", design: "eight", scheme: "ink", mode: "dark" },
      { label: "dark", design: "standard", scheme: "smoke", mode: "dark" },
      { label: "light", design: "standard", scheme: "smoke", mode: "light" },
    ];
    for (const theme of contrastThemes) {
      await page.evaluate(({ design, scheme, mode }) => {
        const w = window as Window & { swipedeckPrefs?: { set: (p: { scheme?: string; mode?: string }, o?: { animate?: boolean }) => void } };
        w.swipedeckPrefs?.set({ scheme, mode }, { animate: false });
        if (design === "standard") delete document.documentElement.dataset.design;
        else document.documentElement.dataset.design = design;
      }, theme);
      await sleep(160);
      if (theme.design !== "standard") {
        const radii = await page.evaluate(() => ({
          thumb: parseFloat(getComputedStyle(document.querySelector(".oc-att-thumb")!).borderTopLeftRadius),
          badge: parseFloat(getComputedStyle(document.querySelector(".oc-badge")!).borderTopLeftRadius),
          attBadge: parseFloat(getComputedStyle(document.querySelector(".oc-att-badge")!).borderTopLeftRadius),
          chip: parseFloat(getComputedStyle(document.querySelector(".oc-att-chip")!).borderTopLeftRadius),
          ext: parseFloat(getComputedStyle(document.querySelector(".oc-att-ext")!).borderTopLeftRadius),
        }));
        expect(
          radii.thumb === 0 && radii.badge === 0 && radii.attBadge === 0 && radii.chip === 0 && radii.ext === 0,
          `${theme.label}: retro comment attachment elements must have 0px border-radius (got ${JSON.stringify(radii)})`,
        );
      }
      const probe = await page.evaluate(() => {
        const parseRgba = (raw: string): [number, number, number, number] => {
          const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
          if (!m) return [0, 0, 0, 0];
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        };
        const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
          const a = fg[3];
          return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
        };
        const resolveBg = (el: Element): [number, number, number] => {
          const chain: Array<[number, number, number, number]> = [];
          let cur: Element | null = el;
          while (cur) {
            const c = parseRgba(getComputedStyle(cur).backgroundColor);
            if (c[3] > 0) chain.push(c);
            if (c[3] >= 0.999) break;
            cur = cur.parentElement;
          }
          let rgb: [number, number, number] = [255, 255, 255];
          for (let i = chain.length - 1; i >= 0; i--) rgb = composite(chain[i]!, rgb);
          return rgb;
        };
        const lum = ([r, g, b]: [number, number, number]) => {
          const lin = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
        };
        const ratio = (fg: [number, number, number], bg: [number, number, number]) => {
          const l1 = lum(fg);
          const l2 = lum(bg);
          return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
        };
        const root = document.querySelector("#card .opt.opt-comment.is-selected");
        if (!root) return { error: "missing .opt.opt-comment.is-selected" };
        const sels = [".oc-icon", ".oc-label", ".oc-preview", ".oc-edit", ".oc-badge:not(.oc-att-badge)", ".oc-att-badge", ".oc-att-chip", ".oc-att-name", ".oc-att-ext"];
        const ratios: Record<string, number> = {};
        for (const s of sels) {
          const node = root.querySelector(s);
          if (!node) return { error: `missing ${s}` };
          const bg = resolveBg(node);
          const fgRgba = parseRgba(getComputedStyle(node).color);
          const fg = composite(fgRgba, bg);
          ratios[s] = ratio(fg, bg);
        }
        return { rootBg: getComputedStyle(root).backgroundColor, ratios };
      });
      expect(!("error" in probe), `${theme.label} selected .opt-comment contrast probe failed: ${JSON.stringify(probe)}`);
      const { rootBg, ratios } = probe as { rootBg: string; ratios: Record<string, number> };
      if (theme.label === "terminal") {
        expect(rootBg === "rgb(146, 246, 185)", `terminal selected .opt-comment must use mint #92F6B9 background, got ${rootBg}`);
      }
      for (const [sel, val] of Object.entries(ratios)) {
        expect(val >= 4.5, `R2 F1 (${theme.label}): ${sel} inside .opt.opt-comment.is-selected contrast ${val}:1 < 4.5:1 (${JSON.stringify(ratios)})`);
      }
      if (theme.label === "terminal") {
        await shot(page, "412-terminal-seq-comment-attach-card.png");
        console.log(`  ✓ R2 F1 Terminal (${rootBg}) selected .opt-comment WCAG AA ratios: ${JSON.stringify(ratios)}`);
      }
    }
    await setMode(page, "dark");

    // Advance Q1 via confirm -> Q2 attachment-only comment answer -> Q3 option -> Q4 option -> send now
    await page.locator('[data-testid="card-confirm-btn"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("2 / 4"));
    await page.locator('[data-testid="opt-comment"]').click();
    await page.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    expect(await page.locator('[data-testid="comment-send-btn"]').isDisabled(), "Q2 send starts disabled");
    await page.locator('[data-testid="comment-attach-input"]').setInputFiles(img2Path);
    await page.waitForFunction(() => document.querySelectorAll('#commentStaging [data-testid="staged-item-image"]:not([data-uploading="true"])').length === 1);
    expect(!(await page.locator('[data-testid="comment-send-btn"]').isDisabled()), "Q2 attachment-only enables Send");
    await page.locator('[data-testid="comment-send-btn"]').click();
    await page.locator("#drawerBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("3 / 4"));
    expect(((await page.textContent('[data-testid="seq-done-1"]')) ?? "").includes("添付で回答"), "Q2 attachment-only shown with concise badge in seq-done-1");

    // L2 P2-2: go back to Q2 and confirm attachment-only renders single concise badge + thumbnail with no redundant preview line
    await page.locator('[data-act="back"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("2 / 4"));
    expect((await page.locator('[data-testid="opt-comment-badge"]').count()) === 0, "Q2 attachment-only omits redundant コメント入力済み badge");
    expect((await page.locator('[data-testid="opt-comment-preview"]').count()) === 0, "Q2 attachment-only omits redundant preview body line");
    expect(((await page.textContent('[data-testid="opt-comment-attach-badge"]')) ?? "").includes("添付で回答"), "Q2 attachment-only shows concise 添付で回答 badge");
    expect((await page.locator('[data-testid="opt-comment-attachments"] img').count()) === 1, "Q2 attachment-only shows thumbnail");
    await page.locator('[data-testid="card-confirm-btn"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("3 / 4"));

    // Q3 & Q4 options. A press within 0.55 s of the one before, on a question nobody has answered yet, is
    // taken for a double press.
    await sleep(600);
    await page.locator('[data-testid="card-confirm-btn"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes("4 / 4"));
    await sleep(600);
    await page.locator('[data-testid="card-confirm-btn"]').click();
    await page.locator("#undoToast:not([hidden])").waitFor({ timeout: 5_000 });
    await page.locator("#sendNowBtn").click();
    for (let i = 0; i < 60 && orcaSends.length === 0; i++) await sleep(100);
    expect(orcaSends.length === 1, `expected 1 Orca send, got ${orcaSends.length}`);
    expect(orcaSends[0]!.files.length === 3, `expected 3 --file args on Orca send, got ${orcaSends[0]!.files.length}`);
    expect(
      orcaSends[0]!.body.includes("q1-mockup.png") &&
        orcaSends[0]!.body.includes("spec-notes.md") &&
        orcaSends[0]!.body.includes("q2-only.png"),
      "Orca body includes all 3 filenames",
    );
    expect(!orcaSends[0]!.body.includes(tmp) && !orcaSends[0]!.body.includes("chat-attachments"), "L4 P1-1: Orca --body-file must not leak raw local filesystem paths");

    // Open History Detail and verify per-question attachments render
    await page.locator('[data-testid="qz-history-btn"]').click();
    await page.locator("#historyBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    await page.locator('#historyList button').first().click();
    await page.locator('[data-testid="history-detail-q-attachments-0"]').waitFor({ timeout: 5_000 });
    expect((await page.locator('[data-testid="history-detail-q-attachments-1"]').count()) === 1, "History detail shows Q2 attachment block");
    expect((await page.locator('[data-testid="history-detail-attachments"]').count()) === 0, "History detail avoids duplicate top-level attachment block");
    await page.locator('[data-testid="history-detail-q-attachments-0"]').scrollIntoViewIfNeeded();
    await shot(page, "412-dark-history-detail-seq-attach.png");

    // L2 P2-3: EN locale History List & History Detail must have ZERO Japanese [コメント] / (添付 / 添付ファイル leak
    await page.evaluate(() => localStorage.setItem("swipedeck.lang", "en"));
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.body.dataset.ready === "1");
    await page.locator('[data-testid="qz-history-btn"]').click();
    await page.locator("#historyBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    await page.locator("#historyList button").first().waitFor({ timeout: 5_000 });
    const enListText = (await page.textContent("#historyList")) ?? "";
    expect(
      enListText.includes("[Comment]") &&
        enListText.includes("(2 attached)") &&
        enListText.includes("Sent 1 attachment") &&
        !enListText.includes("attachment(s)") &&
        !enListText.includes("[コメント]") &&
        !enListText.includes("(添付") &&
        !enListText.includes("添付ファイル"),
      `L2 P2-3 + R2 F5: EN History List leaked Japanese or mechanical plural: ${enListText}`,
    );
    await page.locator("#historyList button").first().click();
    await page.locator('[data-testid="history-detail-q-attachments-0"]').waitFor({ timeout: 5_000 });
    const enDetailText = (await page.textContent("#historyDetailBody")) ?? "";
    expect(
      enDetailText.includes("[Comment]") &&
        enDetailText.includes("(2 attached)") &&
        enDetailText.includes("Sent 1 attachment") &&
        !enDetailText.includes("attachment(s)") &&
        !enDetailText.includes("[コメント]") &&
        !enDetailText.includes("(添付") &&
        !enDetailText.includes("添付ファイル"),
      `L2 P2-3 + R2 F5: EN History Detail leaked Japanese or mechanical plural: ${enDetailText}`,
    );
    expect(pageErrors.length === 0, `mobile page errors: ${pageErrors.join("; ")}`);
    await mobCtx.close();
    console.log("  ✓ Part 2 mobile 412px: Orca per-question comment attachments + History Detail verified");

    // ---- 2. Desktop 1440px: Part 1 (#readerBody Dark/Light) + Part 2 (Inbox/MCP delivery + Bearer fetch)
    const createdRes = await fetch(`${base}/api/inbox/asks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        agent: "SwipedeckBot",
        title: "トークン節約の運用方針（Inbox 4問）",
        context: "決めること: AI 起動回数とトークン消費を抑える 4 つの運用方針\n安心材料: どれも後から設定で戻せます",
        questions: QUESTIONS_489,
      }),
    });
    expect(createdRes.status === 201, `inbox ask creation failed: ${createdRes.status}`);
    const created = (await createdRes.json()) as { id: string };

    const deskCtx = await browser.newContext({
      viewport: DESKTOP,
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const dPage = await deskCtx.newPage();
    const deskErrors: string[] = [];
    dPage.on("pageerror", (e) => deskErrors.push(e.message));

    await dPage.goto(base + "?design=standard&scheme=smoke&mode=dark", { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await dPage.locator('#card [data-testid="card-title"]', { hasText: "トークン節約の運用方針" }).waitFor({ timeout: 10_000 });
    await sleep(300);

    await dPage.locator('#card [data-testid="card-original-btn"]').click();
    await dPage.locator('#reader:not([hidden]) #readerBody [data-testid="option-compare"]').first().waitFor({ timeout: 5_000 });
    await sleep(250);
    const readerAudit = await dPage.evaluate(() => {
      const rb = document.getElementById("readerBody")!;
      const tables = [...rb.querySelectorAll('[data-testid="option-compare"]')];
      const q2Change = tables[1]?.querySelector('tbody tr[data-row="change"] td')?.textContent ?? "";
      const q4Change = tables[3]?.querySelector('tbody tr[data-row="change"] td')?.textContent ?? "";
      return {
        count: tables.length,
        q2Change,
        q4Change,
        leaked: [...rb.querySelectorAll("ul.or-opts")].some((u) => (u.textContent ?? "").includes("起きる:")),
        overflowX: rb.scrollWidth - rb.clientWidth,
        pageOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(
      readerAudit.count === 4 &&
        readerAudit.q2Change === "連続スワイプを 15 秒まとめて 1 回で届ける（コメント／分からんは即時）" &&
        readerAudit.q4Change === "長寿チャット切替（上限到達／話題切替（自動／手動））と手順書短縮・返却最小化を先に進める" &&
        !readerAudit.leaked &&
        readerAudit.overflowX <= 1 &&
        readerAudit.pageOverflowX <= 1,
      `desktop reader audit failed: ${JSON.stringify(readerAudit)}`,
    );
    await shot(dPage, "1440-dark-reader-489.png");
    await setMode(dPage, "light");
    await shot(dPage, "1440-light-reader-489.png");
    await setMode(dPage, "dark");

    // Per-question comment with attachment on Desktop -> Inbox/MCP path
    await dPage.locator('[data-testid="opt-comment"]').click();
    await dPage.locator("#drawerBackdrop:not([hidden])").waitFor({ timeout: 5_000 });
    await dPage.locator('[data-testid="comment-attach-input"]').setInputFiles(img1Path);
    await dPage.waitForFunction(() => document.querySelectorAll('#commentStaging [data-testid="staged-item-image"]:not([data-uploading="true"])').length === 1);
    await dPage.fill('[data-testid="comment-input"]', "Desktop からも添付確認 OK");
    await shot(dPage, "1440-dark-seq-comment-attach.png");
    await setMode(dPage, "light");
    await shot(dPage, "1440-light-seq-comment-attach.png");
    await setMode(dPage, "dark");

    await dPage.locator('[data-testid="comment-send-btn"]').click();
    await dPage.locator("#drawerBackdrop").waitFor({ state: "hidden", timeout: 5_000 });
    for (let step = 2; step <= 4; step++) {
      await dPage.waitForFunction((s) => (document.querySelector('[data-testid="seq-step"]')?.textContent ?? "").includes(`${s} / 4`), step);
      await sleep(600);
      await dPage.locator('[data-testid="card-confirm-btn"]').click();
    }
    await dPage.locator("#undoToast:not([hidden])").waitFor({ timeout: 5_000 });
    await dPage.locator("#sendNowBtn").click();

    let resolvedAsk: any = null;
    for (let i = 0; i < 60; i++) {
      const r = await fetch(`${base}/api/inbox/asks/${created.id}`, { headers });
      const data = (await r.json()) as { ask?: any };
      if (data.ask?.status === "answered") {
        resolvedAsk = data.ask;
        break;
      }
      await sleep(100);
    }
    expect(resolvedAsk !== null, "Inbox ask did not settle");
    expect(resolvedAsk.resolution.answers[0].attachments?.length === 1, `Inbox Q1 attachment missing: ${JSON.stringify(resolvedAsk.resolution.answers[0])}`);
    const att = resolvedAsk.resolution.answers[0].attachments[0] as { id: string; url: string };
    expect(att.url === `/api/inbox/attachments/${att.id}`, `L4 P1-2: Inbox answer attachment URL must use Bearer /api/inbox/attachments/<id>, got ${att.url}`);
    const unauthAtt = await fetch(`${base}${att.url}`);
    expect(unauthAtt.status === 401, `L4 P1-2: unauthenticated ${att.url} must return 401, got ${unauthAtt.status}`);
    const wrongBearerAtt = await fetch(`${base}${att.url}`, { headers: { authorization: "Bearer wrong-token" } });
    expect(wrongBearerAtt.status === 401, `L4 P1-2: wrong Bearer ${att.url} must return 401, got ${wrongBearerAtt.status}`);
    const fetchedAtt = await fetch(`${base}${att.url}`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(
      fetchedAtt.status === 200 &&
        fetchedAtt.headers.get("content-type") === "image/png" &&
        fetchedAtt.headers.get("cache-control") === "no-store",
      `Bearer fetch failed or missing no-store: status=${fetchedAtt.status}, cc=${fetchedAtt.headers.get("cache-control")}`,
    );
    expect(deskErrors.length === 0, `desktop page errors: ${deskErrors.join("; ")}`);
    await deskCtx.close();
    console.log("  ✓ Part 1 & Part 2 desktop 1440px Dark/Light: reader compare tables + Inbox/MCP attachment delivery verified");
    console.log("seq-comment-media-orig e2e: all passed");
  } finally {
    await browser?.close();
    server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await runSeqCommentMediaOrigE2E();
}
