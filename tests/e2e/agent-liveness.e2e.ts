// #421 U5 E2E: Agent Health & Liveness Display across all 16 themes + 3+ compact pin shelf coexistence.
// Verifies:
// 1. Active vs idle visual distinction on Bot Rail (`data-liveness="active"|"idle"` + bottom-left `.led-liveness` pip).
// 2. Zero overlap between `.led-liveness` and `.dot` (needs-you orange), `.led-unread-bubble`, and `.cnt` pill
//    even inside the 3+ pinned compact icon-only shelf (>= 44px tap widths).
// 3. Agent Chat header `#agentLiveness` displays natural Japanese/English relative timestamps
//    ("最終活動: ..." vs "しばらく動きなし · ...") with zero raw internal keys ("active"/"idle").
// 4. Live transition from idle -> active when an agent resumes activity via HTTP Inbox.
// 5. Full 16-theme audit: 0px horizontal overflow, 0px sharp corners on `eight` & `terminal`,
//    -webkit-tap-highlight-color: transparent, >= 4.5:1 text contrast, >= 3.0:1 pip contrast.
// 6. When SWIPEDECK_U5_SHOTS_DIR is set, captures 390px @2x rail + chat screenshots for the 5 key themes.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME to a local browser");

const SHOTS_DIR = process.env.SWIPEDECK_U5_SHOTS_DIR?.trim() || "";
if (SHOTS_DIR) mkdirSync(SHOTS_DIR, { recursive: true });

const ALL_THEMES: ReadonlyArray<{ id: string; query: string; sharp?: boolean; shotIdx?: number }> = [
  { id: "standard-dark", query: "theme=standard&mode=dark", shotIdx: 1 },
  { id: "standard-light", query: "theme=standard&mode=light", shotIdx: 2 },
  { id: "terminal", query: "theme=terminal", sharp: true, shotIdx: 3 },
  { id: "eight", query: "theme=eight", sharp: true, shotIdx: 4 },
  { id: "onair", query: "theme=onair", shotIdx: 5 },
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

const dataDir = mkdtempSync(join(tmpdir(), "sd-u5-e2e-"));
const secret = randomUUID() + randomUUID();
const t0 = Date.now();
let fakeNow = t0;

// Pin 3 agents so compact icon-only shelf is active alongside 1 unpinned agent
writeFileSync(
  join(dataDir, "rail-prefs.json"),
  JSON.stringify({ v: 1, order: [], hidden: [], pinned: ["Muse", "Grok Bot", "BuildBot"], updatedAt: t0 }) + "\n",
);

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  demoShareEnabled: false,
  historyStorePath: join(dataDir, "history.json"),
  inboxStorePath: join(dataDir, "inbox.json"),
  inboxChannelsPath: join(dataDir, "inbox-channels.json"),
  agentActivityPath: join(dataDir, "agent-activity.json"),
  railPrefsPath: join(dataDir, "rail-prefs.json"),
  agentActivityNow: () => fakeNow,
  inboxChatNow: () => fakeNow,
  inboxToken: secret,
  lexiconPath: null,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("No Orca in U5 E2E");
  },
});

const root = server.url.origin;
const auth = { "Content-Type": "application/json", Authorization: "Bearer " + secret };
const browser = await chromium.launch({ executablePath, headless: true });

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
    const contrastRgb = (a: [number, number, number], b: [number, number, number]) => {
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const failures: string[] = [];
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    if (docOverflow > 0) failures.push(`doc overflow ${docOverflow}px`);

    const shelf = document.querySelector<HTMLElement>('[data-testid="rail-pin-shelf"]');
    if (!shelf || shelf.dataset.compact !== "true") failures.push("pin shelf not in compact mode");

    const ledbar = document.getElementById("ledbar")!;
    const barRect = ledbar.getBoundingClientRect();

    const overlap = (a: DOMRect, b: DOMRect) =>
      !(a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5);

    for (const btn of Array.from(document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]"))) {
      const bot = btn.dataset.bot!;
      const btnRect = btn.getBoundingClientRect();
      if (btn.closest('[data-testid="rail-pin-shelf"]') && btnRect.width < 44) {
        failures.push(`pinned ${bot} tap width ${btnRect.width.toFixed(1)} < 44`);
      }
      const tap = getComputedStyle(btn).getPropertyValue("-webkit-tap-highlight-color");
      if (tap && tap !== "rgba(0, 0, 0, 0)" && tap !== "transparent") {
        failures.push(`${bot} tap highlight ${tap}`);
      }
      const pip = btn.querySelector<HTMLElement>(".led-liveness");
      if (!pip) {
        failures.push(`${bot} missing .led-liveness`);
        continue;
      }
      const pipRect = pip.getBoundingClientRect();
      if (pipRect.top < barRect.top - 1 || pipRect.bottom > barRect.bottom + 1) {
        failures.push(`${bot} pip outside rail vertically`);
      }
      const dot = btn.querySelector<HTMLElement>(".dot");
      if (dot && getComputedStyle(dot).display !== "none") {
        if (overlap(pipRect, dot.getBoundingClientRect())) failures.push(`${bot} pip overlaps needs-you dot`);
      }
      const bubble = btn.querySelector<HTMLElement>(".led-unread-bubble");
      if (bubble) {
        if (overlap(pipRect, bubble.getBoundingClientRect())) failures.push(`${bot} pip overlaps unread bubble`);
      }
      const cnt = btn.querySelector<HTMLElement>(".cnt");
      if (cnt) {
        if (overlap(pipRect, cnt.getBoundingClientRect())) failures.push(`${bot} pip overlaps .cnt`);
      }
      if (sharp) {
        const br = parseFloat(getComputedStyle(pip).borderTopLeftRadius || "0");
        if (br > 0) failures.push(`${bot} pip borderRadius ${br} > 0 on sharp theme`);
      }
      // Check active pip non-text contrast >= 3.0:1 against parent button background
      if (pip.dataset.liveness === "active") {
        const bg = effectiveBg(btn);
        const fg = composite(parseColor(getComputedStyle(pip).backgroundColor), bg);
        const ratio = contrastRgb(fg, bg);
        if (ratio < 3.0) failures.push(`${bot} active pip contrast ${ratio.toFixed(2)} < 3.0`);
      }
    }

    const dlg = document.getElementById("agentDialog") as HTMLDialogElement;
    if (dlg.open) {
      const dlgOverflow = dlg.scrollWidth - dlg.clientWidth;
      if (dlgOverflow > 0) failures.push(`agentDialog overflow ${dlgOverflow}px`);
      const live = document.getElementById("agentLiveness")!;
      const liveText = document.getElementById("agentLivenessText")!;
      const liveDot = live.querySelector<HTMLElement>(".thread-liveness-dot")!;
      if (live.hidden) failures.push("agentLiveness hidden in open dialog");
      const bg = effectiveBg(liveText);
      const fg = composite(parseColor(getComputedStyle(liveText).color), bg);
      const textRatio = contrastRgb(fg, bg);
      if (textRatio < 4.5) failures.push(`agentLivenessText contrast ${textRatio.toFixed(2)} < 4.5`);
      if (live.dataset.liveness === "active") {
        const dotFg = composite(parseColor(getComputedStyle(liveDot).backgroundColor), bg);
        const dotRatio = contrastRgb(dotFg, bg);
        if (dotRatio < 3.0) failures.push(`agentLivenessDot active contrast ${dotRatio.toFixed(2)} < 3.0`);
      }
      if (sharp) {
        const br = parseFloat(getComputedStyle(liveDot).borderTopLeftRadius || "0");
        if (br > 0) failures.push(`thread-liveness-dot borderRadius ${br} > 0 on sharp theme`);
      }
      const txt = liveText.textContent ?? "";
      if (/\b(active|idle|queued|received)\b/i.test(txt)) {
        failures.push(`raw internal token leaked in agentLivenessText: ${txt}`);
      }
      if (liveText.scrollWidth > liveText.clientWidth + 1) {
        failures.push(`agentLivenessText truncated (${liveText.scrollWidth} > ${liveText.clientWidth}): ${txt}`);
      }
    }

    return failures;
  }, Boolean(theme.sharp));

  assert.deepEqual(result, [], `Theme ${theme.id} audit failures: ${result.join("; ")}`);
}

try {
  // 1. Seed 2 idle agents (25 minutes ago): BuildBot (pinned) and TenTen (unpinned)
  for (const agent of ["BuildBot", "TenTen"]) {
    const poll = await fetch(root + "/api/inbox/chat", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        action: "poll",
        agent,
        channelId: `chan-${agent.toLowerCase()}-01`,
        session: "Main",
      }),
    });
    assert.equal(poll.status, 200);
  }

  // Advance clock by 25 minutes -> BuildBot & TenTen are now idle (> 15m)
  fakeNow += 25 * 60_000;

  // 2. Seed 2 recently active agents: Muse (pinned, pending card + unread chat reply!) & Grok Bot (pinned, active chat)
  const askRes = await fetch(root + "/api/inbox/asks", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      agent: "Muse",
      title: "リリースの確認",
      decide: "今日リリースするか決める",
      question: "進めてよいですか？",
      options: [
        { label: "進める", effect: "本番に反映する", reversible: true },
        { label: "待つ", effect: "明日へ回す", reversible: true },
      ],
    }),
  });
  assert.equal(askRes.status, 201);

  for (const agent of ["Muse", "Grok Bot"]) {
    const poll = await fetch(root + "/api/inbox/chat", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        action: "poll",
        agent,
        channelId: `chan-${agent.toLowerCase().replace(/\s+/g, "-")}-01`,
        session: "Main",
      }),
    });
    assert.equal(poll.status, 200);
  }

  // Send an owner chat message to Muse & have Muse reply so Muse gets an unread bubble too!
  // (Tests dot + count + unread bubble + liveness pip all coexisting in 3+ compact pin shelf!)
  const pageSetupCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const setupPage = await pageSetupCtx.newPage();
  await setupPage.goto(root + "/?theme=standard&mode=dark", { waitUntil: "domcontentloaded" });
  await setupPage.waitForSelector('body[data-ready] #ledbar button.led[data-bot="Muse"]');
  await setupPage.click('#ledbar button.led[data-bot="Muse"]');
  await setupPage.waitForSelector("#agentDialog[open]");
  await setupPage.fill("#agentDraft", "進捗どう？");
  await setupPage.click("#agentSend");
  await setupPage.waitForTimeout(200);
  await setupPage.click("#agentClose");
  await setupPage.waitForTimeout(150);
  await pageSetupCtx.close();

  // Muse polls and replies so the owner has an unread bubble on Muse
  const musePoll = await (
    await fetch(root + "/api/inbox/chat", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ action: "poll", agent: "Muse", channelId: "chan-muse-01" }),
    })
  ).json() as { messages: Array<{ id: string }> };
  assert.ok(musePoll.messages.length >= 1, "Muse received owner chat message");
  const replyRes = await fetch(root + "/api/inbox/chat", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      action: "reply",
      agent: "Muse",
      channelId: "chan-muse-01",
      replyTo: musePoll.messages[0]!.id,
      requestId: "reply-muse-u5-01",
      text: "確認完了しました！",
    }),
  });
  assert.equal(replyRes.status, 200);

  // Verify GET /api/inbox/health reports exact active vs idle states
  const healthRes = await fetch(root + "/api/inbox/health", { headers: auth });
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as {
    ok: boolean;
    inboxPending: number;
    agents: Array<{ agent: string; liveness: string }>;
  };
  assert.equal(health.ok, true);
  assert.equal(health.inboxPending, 1);
  assert.equal(health.agents.find((a) => a.agent === "Muse")?.liveness, "active");
  assert.equal(health.agents.find((a) => a.agent === "Grok Bot")?.liveness, "active");
  assert.equal(health.agents.find((a) => a.agent === "BuildBot")?.liveness, "idle");
  assert.equal(health.agents.find((a) => a.agent === "TenTen")?.liveness, "idle");

  // 3. Audit all 16 themes + capture 5 key theme screenshots (rail + chat header)
  for (const theme of ALL_THEMES) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${root}/?${theme.query}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('body[data-ready] #ledbar button.led[data-bot="TenTen"]');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);

    // Check active vs idle attributes on rail buttons
    const railStates = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("#ledbar button.led[data-bot]")).map((b) => ({
        bot: b.dataset.bot!,
        liveness: b.dataset.liveness ?? "",
        title: b.title,
        unread: b.dataset.unread === "true",
      })),
    );
    const byBot = new Map(railStates.map((r) => [r.bot, r]));
    assert.equal(byBot.get("Muse")?.liveness, "active");
    assert.equal(byBot.get("Muse")?.unread, true, "Muse has unread bubble coexisting with liveness pip");
    assert.equal(byBot.get("Grok Bot")?.liveness, "active");
    assert.equal(byBot.get("BuildBot")?.liveness, "idle");
    assert.equal(byBot.get("TenTen")?.liveness, "idle");
    assert.ok(byBot.get("Muse")?.title.includes("最終活動:"), "Muse tooltip shows localized last active");
    assert.ok(byBot.get("TenTen")?.title.includes("しばらく動きなし"), "TenTen tooltip shows localized idle");

    // Capture rail screenshot for the 5 key themes
    if (SHOTS_DIR && theme.shotIdx !== undefined) {
      await page.screenshot({ path: join(SHOTS_DIR, `${theme.shotIdx}-after-rail-${theme.id}.png`) });
    }

    // Open TenTen (idle) chat dialog and verify header liveness text + audit theme
    await page.click('#ledbar button.led[data-bot="TenTen"]');
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForTimeout(220);
    const tenTenHeader = await page.textContent("#agentLivenessText");
    assert.ok(tenTenHeader?.includes("しばらく動きなし"), `TenTen header expected idle text, got: ${tenTenHeader}`);
    assert.ok(tenTenHeader?.includes("25分前"), `TenTen header expected 25分前, got: ${tenTenHeader}`);
    await auditTheme(page, theme);

    if (SHOTS_DIR && theme.shotIdx !== undefined) {
      await page.screenshot({ path: join(SHOTS_DIR, `${theme.shotIdx}-after-chat-idle-${theme.id}.png`) });
    }

    // Close and open Grok Bot (active) chat dialog and audit active pip + header text
    await page.click("#agentClose");
    await page.waitForTimeout(150);
    await page.click('#ledbar button.led[data-bot="Grok Bot"]');
    await page.waitForSelector("#agentDialog[open]");
    await page.waitForTimeout(220);
    const grokHeader = await page.textContent("#agentLivenessText");
    assert.ok(grokHeader?.includes("最終活動:"), `Grok Bot header expected active text, got: ${grokHeader}`);
    await auditTheme(page, theme);

    if (SHOTS_DIR && theme.shotIdx === 1) {
      await page.screenshot({ path: join(SHOTS_DIR, `1-after-chat-active-standard-dark.png`) });
    }

    assert.deepEqual(errors, [], `Page errors on ${theme.id}: ${errors.join(", ")}`);
    await ctx.close();
  }

  // 4. Verify live transition: BuildBot resumes polling -> transitions from idle to active on UI!
  const wakeRes = await fetch(root + "/api/inbox/chat", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ action: "poll", agent: "BuildBot", channelId: "chan-buildbot-01" }),
  });
  assert.equal(wakeRes.status, 200);

  const liveCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const livePage = await liveCtx.newPage();
  await livePage.goto(root + "/?theme=standard&mode=dark", { waitUntil: "domcontentloaded" });
  await livePage.waitForSelector('body[data-ready] #ledbar button.led[data-bot="BuildBot"][data-liveness="active"]');
  await livePage.click('#ledbar button.led[data-bot="BuildBot"]');
  await livePage.waitForSelector("#agentDialog[open]");
  const buildHeader = await livePage.textContent("#agentLivenessText");
  assert.ok(buildHeader?.includes("最終活動: たった今"), `BuildBot should transition to active, got: ${buildHeader}`);

  // Also check Settings rail row shows liveness metadata cleanly
  await livePage.click("#agentClose");
  await livePage.click("#openSettings");
  await livePage.waitForSelector('#settingsBackdrop:not([hidden]) [data-testid="rail-pref-liveness-TenTen"]');
  await livePage.waitForTimeout(200);
  const settingsLiveness = await livePage.textContent('[data-testid="rail-pref-liveness-TenTen"]');
  assert.ok(settingsLiveness?.includes("しばらく動きなし"), `Settings TenTen row expected idle text, got: ${settingsLiveness}`);
  const settingsActive = await livePage.textContent('[data-testid="rail-pref-liveness-BuildBot"]');
  assert.ok(settingsActive?.includes("最終活動:"), `Settings BuildBot row expected active text, got: ${settingsActive}`);
  await liveCtx.close();

  console.log(
    `Passed U5 Agent Health & Liveness E2E across all ${ALL_THEMES.length} themes (active/idle rail pips, 3+ compact pin coexistence, chat header liveness, live idle->active transition, 0px sharp retro, AA contrast, 0px overflow).`,
  );
} finally {
  await browser.close();
  await server.stop(true);
  app.agentActivity.dispose();
  rmSync(dataDir, { recursive: true, force: true });
}
