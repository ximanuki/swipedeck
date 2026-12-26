// #421 U4 E2E: Persistent Agent Chat Inbox
// Verifies the full real-server browser flow:
// 1. Offline/disconnected persistent channel (after 90s / restart) displays accurate offline state
//    (rail pill offline, dialog header "未接続", offline notice banner, destination pill "未接続")
//    while still allowing the owner to send messages.
// 2. Three distinct owner delivery stages:
//    - Stage 1: 保存済み（預かり中） (queued)
//    - Stage 2: エージェント受取済み (acked / received without reply)
//    - Stage 3: 返信あり (replied)
//    Zero raw internal terms ("queued" / "received") displayed to the user.
// 3. Owner channel unregistration flow with 2-step confirmation (Cancel keeps it, Confirm deletes it).
// 4. Full 16-theme visual/geometry/contrast/0px-retro/44px-tap/tap-highlight/0px-overflow audit.
//    When SWIPEDECK_U4_SHOTS_DIR is set, captures 390px screenshots for the 5 key themes.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server";
import { INBOX_CHANNEL_LIVE_MS } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const SHOTS_DIR = process.env.SWIPEDECK_U4_SHOTS_DIR?.trim() || "";
const SHOTS_R2_DIR = SHOTS_DIR ? join(SHOTS_DIR, "after-r2") : "";
if (SHOTS_DIR) {
  mkdirSync(SHOTS_DIR, { recursive: true });
  mkdirSync(SHOTS_R2_DIR, { recursive: true });
}

const ALL_THEMES: ReadonlyArray<{ id: string; query: string; sharp?: boolean; shotKey?: string }> = [
  { id: "standard-dark", query: "theme=standard&mode=dark", shotKey: "1-after-chat-standard-dark" },
  { id: "standard-light", query: "theme=standard&mode=light", shotKey: "2-after-chat-standard-light" },
  { id: "terminal", query: "theme=terminal", sharp: true, shotKey: "3-after-chat-terminal" },
  { id: "eight", query: "theme=eight", sharp: true, shotKey: "4-after-chat-eight" },
  { id: "onair", query: "theme=onair", shotKey: "5-after-chat-onair" },
  { id: "night", query: "theme=night" },
  { id: "mist", query: "theme=mist" },
  { id: "dawn", query: "theme=dawn" },
  { id: "marine", query: "theme=marine" },
  { id: "carbon", query: "theme=carbon" },
  { id: "sky", query: "theme=sky" },
  { id: "daily", query: "theme=daily" },
  { id: "bloom", query: "theme=bloom" },
  { id: "porcelain", query: "theme=porcelain" },
  { id: "stack", query: "theme=stack" },
  { id: "halo", query: "theme=halo" },
];

const dataDir = mkdtempSync(join(tmpdir(), "sd-u4-e2e-"));
const secret = randomUUID() + randomUUID();
let fakeNow = Date.now();
const browser = await chromium.launch({ executablePath, headless: true });

function bootServer() {
  return startServer({
    host: "127.0.0.1",
    port: 0,
    providers: "inbox",
    liveEnabled: true,
    demoMode: false,
    historyStorePath: join(dataDir, "history.json"),
    inboxStorePath: join(dataDir, "inbox.json"),
    inboxChannelsPath: join(dataDir, "inbox-channels.json"),
    inboxChatNow: () => fakeNow,
    inboxToken: secret,
    lexiconPath: null,
    demoShareEnabled: false,
    publicUrl: null,
    allowedHosts: ["127.0.0.1"],
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    runner: async () => {
      throw new Error("No Orca in U4 E2E");
    },
  });
}

async function rpc(root: string, body: Record<string, unknown>) {
  const res = await fetch(root + "/api/inbox/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `POST /api/inbox/chat failed (${res.status}): ${await res.clone().text()}`);
  return res.json() as Promise<{ ok: true; messages?: Array<{ id: string; text: string }>; nextCursor?: string }>;
}

async function auditTheme(page: Page, theme: { id: string; sharp?: boolean }) {
  const result = await page.evaluate((sharp) => {
    const cvs = document.createElement("canvas");
    cvs.width = 1;
    cvs.height = 1;
    const ctx2d = cvs.getContext("2d", { willReadFrequently: true })!;
    const parseColor = (str: string): [number, number, number, number] => {
      if (!str || str === "transparent" || str === "rgba(0, 0, 0, 0)") return [0, 0, 0, 0];
      ctx2d.clearRect(0, 0, 1, 1);
      ctx2d.fillStyle = "rgba(0, 0, 0, 0)";
      ctx2d.fillStyle = str;
      ctx2d.fillRect(0, 0, 1, 1);
      const d = ctx2d.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => [
      fg[0] * fg[3] + bg[0] * (1 - fg[3]),
      fg[1] * fg[3] + bg[1] * (1 - fg[3]),
      fg[2] * fg[3] + bg[2] * (1 - fg[3]),
    ];
    const effectiveBg = (el: HTMLElement): [number, number, number] => {
      const chain: [number, number, number, number][] = [];
      let cur: HTMLElement | null = el;
      while (cur) {
        const c = parseColor(getComputedStyle(cur).backgroundColor);
        if (c[3] > 0) chain.push(c);
        cur = cur.parentElement;
      }
      let rgb: [number, number, number] = [255, 255, 255];
      for (let i = chain.length - 1; i >= 0; i--) rgb = composite(chain[i]!, rgb);
      return rgb;
    };
    const lum = ([r, g, b]: [number, number, number]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const contrast = (el: HTMLElement): number => {
      const bg = effectiveBg(el);
      const fg = composite(parseColor(getComputedStyle(el).color), bg);
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const dlg = document.getElementById("agentDialog")!;
    const dlgOverflow = dlg.scrollWidth - dlg.clientWidth;
    const sheet = document.getElementById("agentSessionSheet") as HTMLDialogElement;
    const sheetOverflow = sheet.open ? sheet.scrollWidth - sheet.clientWidth : 0;
    const delDialog = document.getElementById("agentSessionDeleteDialog") as HTMLDialogElement;
    const delOverflow = delDialog.open ? delDialog.scrollWidth - delDialog.clientWidth : 0;

    const failures: string[] = [];
    if (dlgOverflow > 0) failures.push(`agentDialog overflow ${dlgOverflow}px`);
    if (sheetOverflow > 0) failures.push(`agentSessionSheet overflow ${sheetOverflow}px`);
    if (delOverflow > 0) failures.push(`agentSessionDeleteDialog overflow ${delOverflow}px`);

    const checkContrast = (label: string, sel: string) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el || el.offsetParent === null) return;
      const r = contrast(el);
      if (r < 4.5) failures.push(`${label} contrast ${r.toFixed(2)} < 4.5`);
    };

    checkContrast("offlineBanner", '#agentStatus[data-inbox-offline="true"]');
    checkContrast("destOffline", '[data-testid="agent-dest-offline"]');
    checkContrast("stageSaved", '[data-testid="thread-inbox-stage"][data-stage="saved"]');
    checkContrast("stagePicked", '[data-testid="thread-inbox-stage"][data-stage="picked"]');
    checkContrast("stageReplied", '[data-testid="thread-inbox-stage"][data-stage="replied"]');
    if (sheet.open) {
      checkContrast("rowOffline", '#agentSessionSheet [data-testid="session-row-offline"]');
      const wraps = Array.from(sheet.querySelectorAll<HTMLElement>(".cs-row-wrap"));
      for (const wrap of wraps) {
        const gap = parseFloat(getComputedStyle(wrap).columnGap || getComputedStyle(wrap).gap || "0");
        if (gap < 6) failures.push(`cs-row-wrap gap ${gap}px < 6px`);
      }
      const offlineRows = Array.from(sheet.querySelectorAll<HTMLElement>('[data-testid="session-row-offline"]'));
      for (const off of offlineRows) {
        const l2 = off.closest(".cs-l2");
        const snip = l2?.querySelector<HTMLElement>(".cs-snip");
        if (snip && (snip.textContent ?? "").trim().length > 0) {
          const sep = l2?.querySelector<HTMLElement>(".cs-dot-sep");
          if (!sep || sep.textContent !== "·") {
            failures.push("missing middot separator between offline state and snippet");
          }
        }
      }
    }
    if (delDialog.open) {
      checkContrast("delTitle", "#agentSessionDeleteTitle");
      checkContrast("delBody", "#agentSessionDeleteBody");
      checkContrast("delCancel", "#agentSessionDeleteCancel");
      checkContrast("delConfirm", "#agentSessionDeleteConfirm");

      // Zero .cs-row.is-pressed exposed while delete confirmation dialog is open (Code R1 P2-1).
      const pressedCount = sheet.querySelectorAll(".cs-row.is-pressed").length;
      if (pressedCount > 0) failures.push(`cs-row.is-pressed exposed (${pressedCount}) during delete confirm`);

      // Viewport containment & zero button clipping (Visual R1 P1-1).
      const dRect = delDialog.getBoundingClientRect();
      if (dRect.left < -0.5 || dRect.top < -0.5 || dRect.right > window.innerWidth + 0.5 || dRect.bottom > window.innerHeight + 0.5) {
        failures.push(
          `deleteDialog outside viewport: (${dRect.left.toFixed(1)},${dRect.top.toFixed(1)},${dRect.right.toFixed(1)},${dRect.bottom.toFixed(1)}) vs ${window.innerWidth}x${window.innerHeight}`,
        );
      }
      for (const [label, sel] of [
        ["delCancel", "#agentSessionDeleteCancel"],
        ["delConfirm", "#agentSessionDeleteConfirm"],
      ] as const) {
        const btn = document.querySelector<HTMLElement>(sel);
        if (!btn) {
          failures.push(`${label} missing`);
          continue;
        }
        const bRect = btn.getBoundingClientRect();
        const visTop = Math.max(bRect.top, dRect.top, 0);
        const visBot = Math.min(bRect.bottom, dRect.bottom, window.innerHeight);
        const visLeft = Math.max(bRect.left, dRect.left, 0);
        const visRight = Math.min(bRect.right, dRect.right, window.innerWidth);
        const visH = Math.max(0, visBot - visTop);
        const visW = Math.max(0, visRight - visLeft);
        if (visH < 44 || visW < 44) {
          failures.push(`${label} visible size ${visW.toFixed(1)}x${visH.toFixed(1)} < 44x44 (rect ${bRect.width.toFixed(1)}x${bRect.height.toFixed(1)})`);
        }
        if (bRect.bottom > dRect.bottom + 0.5 || bRect.top < dRect.top - 0.5) {
          failures.push(`${label} clipped inside deleteDialog`);
        }
      }
    }

    const checkTap = (label: string, sel: string) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el || el.offsetParent === null) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 44 || rect.height < 44) {
        failures.push(`${label} tap target ${rect.width.toFixed(1)}x${rect.height.toFixed(1)} < 44x44`);
      }
      const th = getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color").trim();
      if (th && th !== "rgba(0, 0, 0, 0)" && th !== "transparent") {
        failures.push(`${label} tap-highlight ${th}`);
      }
    };

    checkTap("destBtn", "#agentDestBtn");
    if (sheet.open) {
      checkTap("rowDelete", '#agentSessionSheet [data-testid="session-row-delete"]');
    }
    if (delDialog.open) {
      checkTap("delCancel", "#agentSessionDeleteCancel");
      checkTap("delConfirm", "#agentSessionDeleteConfirm");
    }

    if (sharp) {
      const sharpSels = [
        '#agentStatus[data-inbox-offline="true"]',
        ".thread-stage-dot",
        ...(sheet.open
          ? [
              "#agentSessionSheet .cs-row-wrap",
              '#agentSessionSheet [data-testid="session-row-delete"]',
              "#agentSessionSheet .cs-sig .offline-dot",
            ]
          : []),
        ...(delDialog.open
          ? [
              "#agentSessionDeleteDialog",
              "#agentSessionDeleteDialog .cs-del-card",
              "#agentSessionDeleteCancel",
              "#agentSessionDeleteConfirm",
            ]
          : []),
      ];
      for (const sel of sharpSels) {
        for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
          if (el.offsetParent === null) continue;
          const r = getComputedStyle(el).borderRadius;
          if (r !== "0px") failures.push(`${sel} borderRadius=${r} != 0px`);
        }
      }
    }

    return failures;
  }, Boolean(theme.sharp));

  assert.deepEqual(result, [], `Theme ${theme.id} audit failed: ${result.join("; ")}`);
}

let s1: ReturnType<typeof bootServer> | null = null;
let s2: ReturnType<typeof bootServer> | null = null;
try {
  // Phase 1: Register channel on Server 1, exchange messages to establish all 3 stages, then restart server!
  s1 = bootServer();
  const root1 = s1.server.url.origin;
  const chMain = { agent: "Muse", session: "永続チャット検証", channelId: "u4-e2e-main-01" };
  const chExtra = { agent: "Muse", session: "不要になった会話", channelId: "u4-e2e-extra-02" };
  await rpc(root1, { ...chMain, action: "poll" });
  await rpc(root1, { ...chExtra, action: "poll" });

  // Open mobile browser on Server 1 while agent is offline (>90s elapsed) -> send 3 messages.
  fakeNow += INBOX_CHANNEL_LIVE_MS + 5_000;

  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.setDefaultTimeout(8_000);

  await page.goto(root1 + "/?theme=standard&mode=dark", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);

  // Top rail must mark Muse as offline (NOT online!).
  const railOffline = await page.locator('[data-testid="bot-led-Muse"]').first().getAttribute("data-offline");
  assert.equal(railOffline, "true", "Disconnected inbox agent must appear offline on the rail");

  // Tap Muse -> open persistent chat dialog.
  await page.locator('[data-testid="bot-led-Muse"]').first().tap();
  await page.locator("#agentDraft:visible").waitFor();

  // Select chMain explicitly via switcher (since there are 2 channels).
  await page.locator("#agentDestBtn").tap();
  await page.waitForSelector("#agentSessionSheet[open]");
  await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "永続チャット検証" }).tap();
  await page.waitForSelector("#agentSessionSheet", { state: "hidden" });
  await page.locator("#agentDraft:visible").waitFor();

  // Verify offline indicators while composer remains enabled.
  assert.equal(await page.locator("#agentQueue").textContent(), "未接続");
  assert.equal(await page.locator('#agentStatus[data-inbox-offline="true"]').textContent(), "未接続（メッセージは預かり、再接続時に渡します）");
  assert.equal(await page.locator('[data-testid="agent-dest-offline"]').textContent(), "未接続");
  assert.equal(await page.locator("#agentDraft").isDisabled(), false);

  // Send message 1 (will become Stage 3: 返信あり).
  await page.locator("#agentDraft").fill("1通目: 配色案の進捗を教えてください。");
  await page.locator("#agentSend").tap();
  await page.waitForSelector('.thread-line.out[data-inbox-stage="saved"]');
  assert.equal(await page.locator('[data-testid="thread-inbox-stage"][data-stage="saved"]').first().textContent(), "保存済み（預かり中）");

  // Send message 2 (will become Stage 2: エージェント受取済み).
  await page.locator("#agentDraft").fill("2通目: テスト結果のサマリーも共有お願いします。");
  await page.locator("#agentSend").tap();
  await page.waitForFunction(() => document.querySelectorAll('.thread-line.out[data-inbox-stage="saved"]').length === 2);

  // Restart server (real persistence check across process restarts!).
  await page.close();
  s1.app.inboxChats?.dispose();
  s1.app.inbox?.dispose();
  await s1.server.stop(true);
  s1 = null;

  fakeNow += 10_000;
  s2 = bootServer();
  const root2 = s2.server.url.origin;

  // Agent polls on restarted server -> receives both messages!
  const polled = await rpc(root2, { ...chMain, action: "poll" });
  assert.equal(polled.messages?.length, 2, "Both offline messages must survive server restart");
  const [msg1, msg2] = polled.messages!;

  // Reply to msg1 (Stage 3: 返信あり), ack msg2 (Stage 2: エージェント受取済み).
  await rpc(root2, {
    ...chMain,
    action: "reply",
    replyTo: msg1!.id,
    text: "配色案をまとめました。主要5テーマのコントラスト確認済みです。",
    requestId: "e2e-rep-0001",
  });
  await rpc(root2, { ...chMain, action: "poll", ack: [msg2!.id] });

  // Advance clock >90s again so agent is offline again, then send msg3 (Stage 1: 保存済み（預かり中）)
  // so all 3 stages + offline notice are simultaneously visible on screen!
  fakeNow += INBOX_CHANNEL_LIVE_MS + 5_000;

  // Phase 2: Audit all 16 themes + capture 5 key screenshots (390x844)!
  const auditPage = await browser.newPage({
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  auditPage.on("pageerror", (err) => errors.push(err.message));
  auditPage.setDefaultTimeout(8_000);

  let sentMsg3 = false;
  for (const theme of ALL_THEMES) {
    await auditPage.goto(`${root2}/?${theme.query}`, { waitUntil: "domcontentloaded" });
    await auditPage.waitForSelector("body[data-ready]");
    await auditPage.evaluate(() => document.fonts.ready);
    await auditPage.waitForTimeout(250);

    await auditPage.locator('[data-testid="bot-led-Muse"]').first().tap();
    await auditPage.locator("#agentDialog[open]").waitFor();
    await auditPage.locator("#agentDestBtn").tap();
    await auditPage.waitForSelector("#agentSessionSheet[open]");
    await auditPage.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "永続チャット検証" }).tap();
    await auditPage.waitForSelector("#agentSessionSheet", { state: "hidden" });
    await auditPage.locator("#agentDraft:visible").waitFor();

    if (!sentMsg3) {
      await auditPage.locator("#agentDraft").fill("3通目: オフライン中に預けた追加メモです。");
      await auditPage.locator("#agentSend").tap();
      await auditPage.waitForSelector('.thread-line.out[data-inbox-stage="saved"]');
      sentMsg3 = true;
    }

    await auditPage.waitForSelector('.thread-line.out[data-inbox-stage="replied"]');
    await auditPage.waitForSelector('.thread-line.out[data-inbox-stage="picked"]');
    await auditPage.waitForSelector('.thread-line.out[data-inbox-stage="saved"]');
    await auditPage.waitForSelector('#agentStatus[data-inbox-offline="true"]');

    // Assert zero raw internal status names ("queued" / "received") in visible text.
    const feedText = await auditPage.locator("#agentFeed").innerText();
    assert(!/\b(queued|received)\b/i.test(feedText), `Raw internal status leaked in feed: ${feedText}`);
    assert(feedText.includes("返信あり"), "missing stage 3 label");
    assert(feedText.includes("エージェント受取済み"), "missing stage 2 label");
    assert(feedText.includes("保存済み（預かり中）"), "missing stage 1 label");

    await auditTheme(auditPage, theme);
    if (SHOTS_DIR && theme.shotKey) {
      await auditPage.screenshot({ path: join(SHOTS_DIR, `${theme.shotKey}.png`) });
    }

    // Open session switcher + delete confirmation dialog for visual & geometric audit on key themes (and sharp themes).
    if (theme.shotKey || theme.sharp) {
      await auditPage.locator("#agentDestBtn").tap();
      await auditPage.waitForSelector("#agentSessionSheet[open]");
      if (SHOTS_DIR && theme.id === "standard-dark") {
        await auditPage.screenshot({ path: join(SHOTS_DIR, "6-after-switcher-standard-dark.png") });
        await auditPage.screenshot({ path: join(SHOTS_R2_DIR, "6-after-switcher-standard-dark.png") });
      }
      await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
      await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
      await auditTheme(auditPage, theme);
      if (SHOTS_DIR && theme.id === "standard-dark") {
        await auditPage.screenshot({ path: join(SHOTS_DIR, "7-after-delete-confirm-standard-dark.png") });
      }
      await auditPage.locator('[data-testid="session-delete-cancel"]').tap();
      await auditPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
      await auditPage.locator("#agentSessionSheetClose").tap();
      await auditPage.waitForSelector("#agentSessionSheet", { state: "hidden" });
    }
  }

  // Phase 3: Test actual 2-step channel deletion on the extra channel, verify persistence + toast!
  await auditPage.goto(`${root2}/?theme=standard&mode=dark`, { waitUntil: "domcontentloaded" });
  await auditPage.waitForSelector("body[data-ready]");
  await auditPage.locator('[data-testid="bot-led-Muse"]').first().tap();
  await auditPage.locator("#agentDialog[open]").waitFor();
  await auditPage.locator("#agentDestBtn").tap();
  await auditPage.waitForSelector("#agentSessionSheet[open]");
  assert.equal(await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').count(), 2);

  // Tap delete on the 2nd row ("不要になった会話"), cancel first -> still 2 rows.
  const extraWrap = auditPage.locator("#agentSessionSheet .cs-row-wrap", { hasText: "不要になった会話" });
  await extraWrap.locator('[data-testid="session-row-delete"]').tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
  await auditPage.locator('[data-testid="session-delete-cancel"]').tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
  assert.equal(await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').count(), 2);

  // Tap delete again and confirm -> toast shown, only 1 row remains!
  await extraWrap.locator('[data-testid="session-row-delete"]').tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
  await auditPage.locator('[data-testid="session-delete-confirm"]').tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
  await auditPage.waitForFunction(() => document.querySelectorAll('#agentSessionSheet [data-testid="session-row"]').length === 1);
  assert.equal(await auditPage.locator("#agentQuoteToast").textContent(), "登録会話を削除しました");

  // Phase 4: R2 audit regressions
  // 4A. Single registered channel ONLY + 60+ char title across all 16 themes (390px) & compact 360px:
  //     zero clipping, viewport containment, buttons >= 44px, 0px retro corners, >= 4.5:1 AA, zero .is-pressed.
  const longTitle =
    "非常に長い永続会話タイトルのクリッピング検証テストケース・60文字以上のテキストでも削除確認ダイアログが切れないことの確認用タイトル";
  assert(Array.from(longTitle).length >= 60, "test title must be >= 60 chars");
  await rpc(root2, { agent: "LongBot", session: longTitle, channelId: "u4-e2e-long-01", action: "poll" });
  fakeNow += INBOX_CHANNEL_LIVE_MS + 5_000;

  const r2ShotMap: Record<string, string> = {
    "standard-dark": "7-after-delete-confirm-1item-long-standard-dark.png",
    terminal: "8-after-delete-confirm-1item-long-terminal.png",
    "standard-light": "9-after-delete-confirm-1item-long-standard-light.png",
    eight: "10-after-delete-confirm-1item-long-eight.png",
  };

  for (const theme of ALL_THEMES) {
    await auditPage.goto(`${root2}/?${theme.query}`, { waitUntil: "domcontentloaded" });
    await auditPage.waitForSelector("body[data-ready]");
    await auditPage.evaluate(() => document.fonts.ready);
    await auditPage.waitForTimeout(150);

    await auditPage.locator('[data-testid="bot-led-LongBot"]').first().tap();
    await auditPage.locator("#agentDialog[open]").waitFor();
    await auditPage.locator("#agentDestBtn").tap();
    await auditPage.waitForSelector("#agentSessionSheet[open]");
    assert.equal(await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').count(), 1);

    await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
    await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
    await auditTheme(auditPage, theme);

    if (SHOTS_R2_DIR && r2ShotMap[theme.id]) {
      await auditPage.screenshot({ path: join(SHOTS_R2_DIR, r2ShotMap[theme.id]!) });
    }

    await auditPage.locator("#agentSessionDeleteCancel").tap();
    await auditPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
    await auditPage.locator("#agentSessionSheetClose").tap();
    await auditPage.waitForSelector("#agentSessionSheet", { state: "hidden" });
  }

  // Also test compact 360x640 viewport with 1-item long-title delete confirmation on key themes.
  const compactPage = await browser.newPage({
    viewport: { width: 360, height: 640 },
    locale: "ja-JP",
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  compactPage.on("pageerror", (err) => errors.push(err.message));
  compactPage.setDefaultTimeout(8_000);
  for (const theme of ALL_THEMES.filter((th) => ["standard-dark", "standard-light", "terminal", "eight"].includes(th.id))) {
    await compactPage.goto(`${root2}/?${theme.query}`, { waitUntil: "domcontentloaded" });
    await compactPage.waitForSelector("body[data-ready]");
    await compactPage.evaluate(() => document.fonts.ready);
    await compactPage.locator('[data-testid="bot-led-LongBot"]').first().tap();
    await compactPage.locator("#agentDialog[open]").waitFor();
    await compactPage.locator("#agentDestBtn").tap();
    await compactPage.waitForSelector("#agentSessionSheet[open]");
    await compactPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
    await compactPage.waitForSelector("#agentSessionDeleteDialog[open]");
    await auditTheme(compactPage, theme);
    await compactPage.locator("#agentSessionDeleteCancel").tap();
    await compactPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
  }
  await compactPage.close();

  // 4B. Keyboard Tab / Shift+Tab focus trap + Enter non-penetration (Code R1 P1-1)
  //     for BOTH delete confirmation dialog AND long-press title popover.
  await auditPage.goto(`${root2}/?theme=standard&mode=dark`, { waitUntil: "domcontentloaded" });
  await auditPage.waitForSelector("body[data-ready]");
  await auditPage.locator('[data-testid="bot-led-LongBot"]').first().tap();
  await auditPage.locator("#agentDialog[open]").waitFor();
  await auditPage.locator("#agentDestBtn").tap();
  await auditPage.waitForSelector("#agentSessionSheet[open]");

  // Delete dialog focus trap: Tab x4, Shift+Tab x4 -> focus never leaves #agentSessionDeleteDialog.
  await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
  assert.equal(await auditPage.evaluate(() => document.activeElement?.id), "agentSessionDeleteCancel");
  for (let i = 0; i < 4; i++) {
    await auditPage.keyboard.press("Tab");
    const active = await auditPage.evaluate(() => ({
      id: document.activeElement?.id ?? "",
      inside: Boolean(document.activeElement?.closest("#agentSessionDeleteDialog")),
    }));
    assert.equal(active.inside, true, `Tab #${i + 1} escaped delete dialog to ${active.id}`);
  }
  for (let i = 0; i < 4; i++) {
    await auditPage.keyboard.press("Shift+Tab");
    const active = await auditPage.evaluate(() => ({
      id: document.activeElement?.id ?? "",
      inside: Boolean(document.activeElement?.closest("#agentSessionDeleteDialog")),
    }));
    assert.equal(active.inside, true, `Shift+Tab #${i + 1} escaped delete dialog to ${active.id}`);
  }
  // Active element is back on Cancel; pressing Enter closes delete dialog ONLY (sheet stays open, channel kept).
  assert.equal(await auditPage.evaluate(() => document.activeElement?.id), "agentSessionDeleteCancel");
  await auditPage.keyboard.press("Enter");
  await auditPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
  assert.equal(await auditPage.evaluate(() => (document.getElementById("agentSessionSheet") as HTMLDialogElement).open), true);
  assert.equal(await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').count(), 1);

  // Title popover focus trap + inert background (Code R1 P1-1).
  await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').first().dispatchEvent("contextmenu");
  await auditPage.waitForSelector('[data-testid="session-title-popover"]');
  const inertWhileOpen = await auditPage.evaluate(() => ({
    head: Boolean(document.querySelector<HTMLElement>("#agentSessionSheet .cs-head")?.inert),
    list: Boolean(document.getElementById("agentSessionList")?.inert),
  }));
  assert.deepEqual(inertWhileOpen, { head: true, list: true }, "Background must be inert while title popover is open");
  for (let i = 0; i < 5; i++) {
    await auditPage.keyboard.press("Tab");
    const insidePop = await auditPage.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="session-title-popover"]')),
    );
    assert.equal(insidePop, true, `Tab #${i + 1} escaped title popover`);
  }
  for (let i = 0; i < 5; i++) {
    await auditPage.keyboard.press("Shift+Tab");
    const insidePop = await auditPage.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="session-title-popover"]')),
    );
    assert.equal(insidePop, true, `Shift+Tab #${i + 1} escaped title popover`);
  }
  await auditPage.keyboard.press("Escape");
  await auditPage.waitForSelector('[data-testid="session-title-popover"]', { state: "hidden" });
  const inertAfterClose = await auditPage.evaluate(() => ({
    head: Boolean(document.querySelector<HTMLElement>("#agentSessionSheet .cs-head")?.inert),
    list: Boolean(document.getElementById("agentSessionList")?.inert),
    sheetOpen: (document.getElementById("agentSessionSheet") as HTMLDialogElement).open,
  }));
  assert.deepEqual(inertAfterClose, { head: false, list: false, sheetOpen: true });

  // 4C. Real-touch backdrop dismissal without ghost click penetrating to #agentSessionSheetClose (Code R1 P1-2).
  await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
  await auditPage.waitForTimeout(280);
  const tapPoint = await auditPage.evaluate(() => {
    const closeRect = document.getElementById("agentSessionSheetClose")!.getBoundingClientRect();
    const delRect = document.getElementById("agentSessionDeleteDialog")!.getBoundingClientRect();
    const cx = closeRect.left + closeRect.width / 2;
    const cy = closeRect.top + closeRect.height / 2;
    const overlapsDel = cx >= delRect.left && cx <= delRect.right && cy >= delRect.top && cy <= delRect.bottom;
    return overlapsDel ? { x: 20, y: 20 } : { x: Math.round(cx), y: Math.round(cy) };
  });
  await auditPage.touchscreen.tap(tapPoint.x, tapPoint.y);
  await auditPage.waitForSelector("#agentSessionDeleteDialog", { state: "hidden" });
  await auditPage.waitForTimeout(120);
  const afterBackdropTap = await auditPage.evaluate(() => ({
    del: (document.getElementById("agentSessionDeleteDialog") as HTMLDialogElement).open,
    sheet: (document.getElementById("agentSessionSheet") as HTMLDialogElement).open,
    dialog: (document.getElementById("agentDialog") as HTMLDialogElement).open,
  }));
  assert.deepEqual(afterBackdropTap, { del: false, sheet: true, dialog: true }, "Backdrop tap must not ghost-click sheet underneath");

  // 4D. 3-layer Android back navigation (Code R1 P1-2):
  //     Both old APK (querySelector("dialog[open]").requestClose()) AND new APK (querySelectorAll.at(-1).requestClose())
  //     must dismiss exactly 1 layer at a time: deleteDialog -> sheet -> agentDialog.
  const readDialogLayers = () =>
    auditPage.evaluate(() => ({
      del: (document.getElementById("agentSessionDeleteDialog") as HTMLDialogElement).open,
      pop: Boolean(document.querySelector('[data-testid="session-title-popover"]')),
      sheet: (document.getElementById("agentSessionSheet") as HTMLDialogElement).open,
      dialog: (document.getElementById("agentDialog") as HTMLDialogElement).open,
    }));

  // Old APK v0.5.0 script:
  await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
  assert.deepEqual(await readDialogLayers(), { del: true, pop: false, sheet: true, dialog: true });

  await auditPage.evaluate(() => (document.querySelector("dialog[open]") as HTMLDialogElement | null)?.requestClose());
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: true, dialog: true }, "Old APK Back 1 must close delete dialog only");

  await auditPage.evaluate(() => (document.querySelector("dialog[open]") as HTMLDialogElement | null)?.requestClose());
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: false, dialog: true }, "Old APK Back 2 must close sheet only");

  await auditPage.evaluate(() => (document.querySelector("dialog[open]") as HTMLDialogElement | null)?.requestClose());
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: false, dialog: false }, "Old APK Back 3 must close agentDialog");

  // New APK script (Array.from(querySelectorAll("dialog[open]")).at(-1).requestClose()):
  await auditPage.locator('[data-testid="bot-led-LongBot"]').first().tap();
  await auditPage.locator("#agentDialog[open]").waitFor();
  await auditPage.locator("#agentDestBtn").tap();
  await auditPage.waitForSelector("#agentSessionSheet[open]");
  await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
  await auditPage.waitForSelector("#agentSessionDeleteDialog[open]");
  assert.deepEqual(await readDialogLayers(), { del: true, pop: false, sheet: true, dialog: true });

  const runNewApkBack = () =>
    auditPage.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1);
      if (dlg) dlg.requestClose();
    });

  await runNewApkBack();
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: true, dialog: true }, "New APK Back 1 must close delete dialog only");

  // Also test title popover -> sheet -> agentDialog under Old APK script while sheet is open.
  await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').first().dispatchEvent("contextmenu");
  await auditPage.waitForSelector('[data-testid="session-title-popover"]');
  await auditPage.evaluate(() => (document.querySelector("dialog[open]") as HTMLDialogElement | null)?.requestClose());
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: true, dialog: true }, "Old APK Back on title popover must close popover only");

  await runNewApkBack();
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: false, dialog: true }, "New APK Back 2 must close sheet only");

  await runNewApkBack();
  assert.deepEqual(await readDialogLayers(), { del: false, pop: false, sheet: false, dialog: false }, "New APK Back 3 must close agentDialog");

  assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join("; ")}`);
  await auditPage.close();
  console.log(`Passed U4 Persistent Chat Inbox E2E across all ${ALL_THEMES.length} themes (offline send, restart persistence, 3-stage indicators, 2-step Top-Layer delete, 1-item long-title 360/390px, keyboard traps, touch backdrop, 3-layer Android back, AA contrast, 44px targets, 0px sharp retro, 0px overflow).`);
} finally {
  await browser.close();
  if (s1) {
    s1.app.inboxChats?.dispose();
    s1.app.inbox?.dispose();
    await s1.server.stop(true);
  }
  if (s2) {
    s2.app.inboxChats?.dispose();
    s2.app.inbox?.dispose();
    await s2.server.stop(true);
  }
  rmSync(dataDir, { recursive: true, force: true });
}
