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
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME to a local browser");

const SHOTS_DIR = process.env.SWIPEDECK_U4_SHOTS_DIR?.trim() || "";
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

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

    const failures: string[] = [];
    if (dlgOverflow > 0) failures.push(`agentDialog overflow ${dlgOverflow}px`);
    if (sheetOverflow > 0) failures.push(`agentSessionSheet overflow ${sheetOverflow}px`);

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
      checkContrast("delConfirm", '#agentSessionSheet [data-testid="session-delete-confirm"]');
      checkContrast("delCancel", '#agentSessionSheet [data-testid="session-delete-cancel"]');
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
      checkTap("delCancel", '#agentSessionSheet [data-testid="session-delete-cancel"]');
      checkTap("delConfirm", '#agentSessionSheet [data-testid="session-delete-confirm"]');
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
              '#agentSessionSheet [data-testid="session-delete-popover"]',
              '#agentSessionSheet [data-testid="session-delete-confirm"]',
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

    // Open session switcher + delete confirmation popover for visual & geometric audit on key themes (and sharp themes).
    if (theme.shotKey || theme.sharp) {
      await auditPage.locator("#agentDestBtn").tap();
      await auditPage.waitForSelector("#agentSessionSheet[open]");
      if (SHOTS_DIR && theme.id === "standard-dark") {
        await auditPage.screenshot({ path: join(SHOTS_DIR, "6-after-switcher-standard-dark.png") });
      }
      await auditPage.locator('#agentSessionSheet [data-testid="session-row-delete"]').first().tap();
      await auditPage.waitForSelector('[data-testid="session-delete-popover"]');
      await auditTheme(auditPage, theme);
      if (SHOTS_DIR && theme.id === "standard-dark") {
        await auditPage.screenshot({ path: join(SHOTS_DIR, "7-after-delete-confirm-standard-dark.png") });
      }
      await auditPage.locator('[data-testid="session-delete-cancel"]').tap();
      await auditPage.waitForSelector('[data-testid="session-delete-popover"]', { state: "hidden" });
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
  await auditPage.waitForSelector('[data-testid="session-delete-popover"]');
  await auditPage.locator('[data-testid="session-delete-cancel"]').tap();
  await auditPage.waitForSelector('[data-testid="session-delete-popover"]', { state: "hidden" });
  assert.equal(await auditPage.locator('#agentSessionSheet [data-testid="session-row"]').count(), 2);

  // Tap delete again and confirm -> toast shown, only 1 row remains!
  await extraWrap.locator('[data-testid="session-row-delete"]').tap();
  await auditPage.waitForSelector('[data-testid="session-delete-popover"]');
  await auditPage.locator('[data-testid="session-delete-confirm"]').tap();
  await auditPage.waitForSelector('[data-testid="session-delete-popover"]', { state: "hidden" });
  await auditPage.waitForFunction(() => document.querySelectorAll('#agentSessionSheet [data-testid="session-row"]').length === 1);
  assert.equal(await auditPage.locator("#agentQuoteToast").textContent(), "登録会話を削除しました");

  assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join("; ")}`);
  await auditPage.close();
  console.log(`Passed U4 Persistent Chat Inbox E2E across all ${ALL_THEMES.length} themes (offline send, restart persistence, 3-stage indicators, 2-step delete, AA contrast, 44px targets, 0px sharp retro, 0px overflow).`);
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
