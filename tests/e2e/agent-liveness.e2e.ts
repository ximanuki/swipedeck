// #421 U5 E2E: Agent Health & Liveness Display across all 16 themes × 390x844 & 360x640 viewports.
// Verifies:
// 1. Active vs idle visual distinction on Bot Rail (`data-liveness="active"|"idle"` + bottom-left `.led-liveness` pip).
// 2. Zero overlap between `.led-liveness` and `.dot` (needs-you orange), `.led-unread-bubble`, and `.cnt` pill
//    even inside the 3+ pinned compact icon-only shelf (>= 44px tap widths).
// 3. Pressed rail pill (`aria-pressed="true"`) active pip contrast >= 3.0:1 across ALL 16 themes (incl. `halo`, `stack`).
// 4. Agent Chat header `#agentLiveness` displays natural localized relative timestamps with ZERO truncation
//    at both 390x844 AND narrow 360x640 across ALL 16 themes (including 25m and 12h idle strings), zero raw keys.
// 5. Settings `#settingsSheet` `.rp-liveness` sits cleanly on a single line (no mid-word wrap, no floating dot)
//    with AA text >= 4.5:1 and active dot >= 3.0:1 at both 390x844 and 360x640 across ALL 16 themes.
// 6. Live transition from idle -> active when an agent resumes activity via HTTP Inbox.
// 7. When SWIPEDECK_U5_SHOTS_DIR is set, captures key verification screenshots (5 key themes rail/chat/settings,
//    halo pressed 390px, onair & terminal 360px chat header, standard-dark 360px settings).
import "../isolate-data-dir";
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
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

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

// Pin 3 agents so compact icon-only shelf is active alongside 2 unpinned idle agents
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

async function auditSurface(page: Page, theme: { id: string; sharp?: boolean }, label: string) {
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
      if (pip.dataset.liveness === "active") {
        const bg = effectiveBg(btn);
        const fg = composite(parseColor(getComputedStyle(pip).backgroundColor), bg);
        const ratio = contrastRgb(fg, bg);
        const pressedTag = btn.getAttribute("aria-pressed") === "true" ? " (pressed)" : "";
        if (ratio < 3.0) failures.push(`${bot}${pressedTag} active pip contrast ${ratio.toFixed(2)} < 3.0`);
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
      const tap = getComputedStyle(liveText).getPropertyValue("-webkit-tap-highlight-color");
      if (tap !== "rgba(0, 0, 0, 0)" && tap !== "transparent") failures.push("header tap highlight " + tap);
      const height = liveText.getBoundingClientRect().height;
      if (height > parseFloat(getComputedStyle(liveText).lineHeight) + 1) {
        failures.push("wrapped header " + liveText.textContent + " at width " + liveText.clientWidth);
      }
      const queue = document.getElementById("agentQueue")!;
      const rect = queue.getBoundingClientRect();
      if (rect.width < 44 || rect.height < 44) failures.push("small queue button");
      if (sharp && getComputedStyle(queue).borderTopLeftRadius !== "0px") failures.push("rounded queue button");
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
      if (/\b(active|idle|queued|received)\b/i.test(txt.replace(/^Last active: /, ""))) {
        failures.push(`raw internal token leaked in agentLivenessText: ${txt}`);
      }
      if (liveText.scrollWidth > liveText.clientWidth + 1) {
        failures.push(`agentLivenessText truncated (${liveText.scrollWidth} > ${liveText.clientWidth}): ${txt}`);
      }
    }

    const settingsBackdrop = document.getElementById("settingsBackdrop");
    if (settingsBackdrop && !settingsBackdrop.hidden) {
      const sheet = document.getElementById("settingsSheet")!;
      const sheetOverflow = sheet.scrollWidth - sheet.clientWidth;
      if (sheetOverflow > 0) failures.push(`settingsSheet overflow ${sheetOverflow}px`);
      const rows = Array.from(sheet.querySelectorAll<HTMLElement>(".rp-liveness"));
      if (rows.length === 0) failures.push("settingsSheet missing .rp-liveness rows");
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        // Single-line layout must stay <= 22px tall (never mid-word wrap into 2 lines).
        if (rect.height > 22) {
          failures.push(`settings .rp-liveness wrapped (${rect.height.toFixed(1)}px > 22px): ${row.textContent}`);
        }
        const textEl = row.querySelector<HTMLElement>(".rp-liveness-text") ?? row;
        const dotEl = row.querySelector<HTMLElement>(".rp-liveness-dot")!;
        const bg = effectiveBg(textEl);
        const fg = composite(parseColor(getComputedStyle(textEl).color), bg);
        const tRatio = contrastRgb(fg, bg);
        if (tRatio < 4.5) failures.push(`settings .rp-liveness contrast ${tRatio.toFixed(2)} < 4.5`);
        if (row.dataset.liveness === "active") {
          const dFg = composite(parseColor(getComputedStyle(dotEl).backgroundColor), bg);
          const dRatio = contrastRgb(dFg, bg);
          if (dRatio < 3.0) failures.push(`settings active dot contrast ${dRatio.toFixed(2)} < 3.0`);
        }
        if (sharp) {
          const br = parseFloat(getComputedStyle(dotEl).borderTopLeftRadius || "0");
          if (br > 0) failures.push(`settings .rp-liveness-dot borderRadius ${br} > 0 on sharp theme`);
        }
      }
    }

    return failures;
  }, Boolean(theme.sharp));

  assert.deepEqual(result, [], `Theme ${theme.id} (${label}) audit failures: ${result.join("; ")}`);
}

// Hold the first uncached channel read long enough to observe the loading state as well as the result.
async function checkIdleChannelSwitch(page: Page, expected: string) {
  await page.click("#agentDestBtn");
  const side = page.locator('#agentSessionSheet [data-testid=session-row]:not(.is-current)');
  const key = await side.getAttribute("data-channel-key");
  assert.ok(key);
  await page.route("**/api/agent/thread", async (route) => {
    assert.equal(route.request().postDataJSON().channel, key);
    await Bun.sleep(200);
    await route.continue();
  }, { times: 1 });
  const trace = await page.evaluateHandle(() => {
    const dialog = document.getElementById("agentDialog")!;
    const name = document.getElementById("agentName")!;
    const live = document.getElementById("agentLiveness")!;
    const text = document.getElementById("agentLivenessText")!;
    const top = name.getBoundingClientRect().top;
    const result = { loading: false, hidden: false, empty: false, shift: 0, labels: new Set<string>() };
    const sample = () => {
      result.loading ||= dialog.dataset.busy === "true";
      result.hidden ||= live.hasAttribute("hidden");
      result.empty ||= !text.textContent?.trim();
      result.shift = Math.max(result.shift, Math.abs(name.getBoundingClientRect().top - top));
      result.labels.add(text.textContent ?? "");
    };
    const observer = new MutationObserver(sample);
    observer.observe(dialog, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["hidden", "data-busy", "data-liveness"] });
    sample();
    return () => {
      observer.disconnect();
      sample();
      return { ...result, labels: [...result.labels] };
    };
  });
  await side.click();
  await page.locator('#agentDestBtn[data-channel-key="' + key + '"]').waitFor();
  const result = await trace.evaluate((finish) => finish());
  await trace.dispose();
  console.log("Idle channel switch", page.viewportSize()?.width, JSON.stringify(result));
  assert.deepEqual(result, { loading: true, hidden: false, empty: false, shift: 0, labels: [expected] });
}

// #519: stale Inbox timestamps must not hide an Orca turn, including work outside SwipeDeck.
async function verifyOrcaLiveness() {
  const now = Date.parse("2026-12-19T15:23:00+09:00");
  const at = now - 5 * 60_000;
  const bots = ["XBR", "Vega", "ItemOnly", "Muse", "BuildBot", "Both", "Team", "Grok Bot"];
  const times: Record<string, number> = { XBR: now - 28 * 3600_000, Vega: now - 12 * 3600_000, ItemOnly: now - 6 * 86_400_000 };
  let sideWorking = false;
  let clock = now;
  const { app, server } = startServer({
    host: "127.0.0.1", port: 0, liveEnabled: true, providers: "all", demoMode: false, demoShareEnabled: false,
    allowedHosts: ["127.0.0.1"], publicUrl: null, inboxToken: secret, inboxStorePath: null, historyStorePath: null,
    lexiconPath: null, agentActivityPath: null, agentActivityNow: () => clock, inboxChatNow: () => clock, chatCacheTtlMs: 0,
    railPrefsPath: join(dataDir, "rail-prefs.json"), botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    runner: async (args) => {
      const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
      const name = args[args.indexOf("--bot") + 1]!;
      const lastActivityAt = name === "Dual" ? now - 6 * 86_400_000 : times[name] ?? at;
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [...bots, "Dual"].map((name) => ({ id: name, name })) });
        case "worktree ps": return ok({ worktrees: [
          { bot: "Muse", botHome: true, agents: [{ state: "working" }] },
          { bot: "BuildBot", botHome: false, agents: [{ state: "working", taskTitle: "Review" }] },
          { bot: "Both", botHome: true, agents: [{ state: "working" }] },
          { bot: "Both", botHome: false, agents: [{ state: "working", taskTitle: "Review" }] },
          { bot: "Team", botHome: false, agents: [{ state: "working", taskTitle: "Review" }, { state: "working", taskTitle: "Design" }] },
        ] });
        case "bot item": return ok({ items: name === "ItemOnly" && args.join(" ").includes("in-progress")
          ? [{ number: 202, title: "Review", status: "in-progress", updatedAt: at }] : [] });
        case "bot work": return ok({ items: [] });
        case "bot chats": return ok({ chats: [
          { id: "home", home: true, title: "Home", lastAsked: "Check the draft", lastActivityAt },
          { id: "side", title: "Side", working: sideWorking, lastActivityAt },
        ] });
        default: throw Error("Unexpected fixture command");
      }
    },
  });
  try {
    for (const bot of [...bots, "Dual"]) app.agentActivity.touch(bot, now - 6 * 86_400_000);
    for (const [width, height] of [[1440, 900], [390, 844], [412, 915]] as const) {
      for (const locale of ["ja-JP", "en-US"]) {
        for (const theme of ALL_THEMES.filter((t) => ["standard-dark", "standard-light", "eight", "terminal"].includes(t.id))) {
          sideWorking = false;
          const mobile = width < 900;
          const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
            locale, serviceWorkers: "block", reducedMotion: "reduce", timezoneId: "Asia/Tokyo" });
          const errors: string[] = [];
          page.on("pageerror", (err) => errors.push(err.message));
          page.setDefaultTimeout(8000);
          const hit = (selector: string) => mobile ? page.tap(selector) : page.click(selector);
          const ja = locale === "ja-JP";
          const day = ja ? "しばらく動きなし・1日前" : "No recent activity · 1d ago";
          const hours = ja ? "しばらく動きなし・12時間前" : "No recent activity · 12h ago";
          const work = ja ? "作業中" : "Working";
          const check = async (working: boolean, idle?: string) => {
            const expected = idle ?? (working ? work : ja ? "最終活動: 5分前" : "Last active: 5m ago");
            await page.locator(idle ? "#agentLiveness[data-liveness=idle]" : "#agentLiveness[data-liveness=active]")
              .getByText(expected, { exact: true }).waitFor();
            await auditSurface(page, theme, [width, locale, expected].join(" "));
            if (SHOTS_DIR) {
              const name = await page.locator("#agentName").textContent();
              await page.locator("#agentDialog").screenshot({ path: join(SHOTS_DIR, [theme.id, width, locale, name, working].join("-") + ".png") });
            }
          };
          await page.goto(server.url.origin + "/?" + theme.query, { waitUntil: "domcontentloaded" });
          await page.waitForSelector("body[data-ready]");
          await page.evaluate(() => document.fonts.ready);
          const cold = page.getByTestId("bot-led-XBR");
          await cold.waitFor();
          assert.ok((await cold.getAttribute("title"))?.includes(day));
          const item = page.getByTestId("bot-led-ItemOnly");
          assert.equal(await item.getAttribute("data-working"), "true");
          assert.equal(await item.getAttribute("data-led"), "in-progress");
          assert.ok((await item.getAttribute("title"))?.includes(work));
          await page.evaluate(() => {
            const header = document.getElementById("agentLivenessText")!;
            new MutationObserver((records) => {
              for (const record of records) for (const node of record.addedNodes) {
                if (/6日前|6d ago/.test(node.textContent ?? "")) header.dataset.stale = "true";
              }
            }).observe(header, { childList: true, subtree: true });
          });
          for (const bot of bots) {
            await hit('#ledbar button.led[data-bot="' + bot + '"]');
            await page.locator(".thread-recent").getByText("Check the draft").waitFor();
            const idle = bot === "XBR" ? day : bot === "Vega" ? hours : undefined;
            await check(!idle && bot !== "Grok Bot", idle);
            if (bot === "XBR") await checkIdleChannelSwitch(page, day);
            assert.equal(await page.locator("#agentLivenessText").getAttribute("data-stale"), null);
            if (!ja && ["BuildBot", "Both", "Team"].includes(bot)) {
              const button = page.getByTestId("bot-led-" + bot);
              const status = bot === "Both" ? "Bot replying · 1 background worker running" :
                bot === "Team" ? "2 background workers running (available)" : "1 background worker running (available)";
              for (const attr of ["title", "aria-label"]) {
                const value = await button.getAttribute(attr);
                assert.ok(value?.includes(status), bot + " " + attr + " was " + value);
              }
              assert.equal(await page.locator("#agentWorkerMain").textContent(),
                bot === "Both" ? "Bot replying · 1 background worker also running" :
                  bot === "Team" ? "2 background workers running" : "1 background worker running");
            }
            await hit("#agentClose");
          }
          await hit("#dockChat");
          await page.locator("#agentName").filter({hasText: "Grok Bot"}).waitFor();
          await check(false);
          sideWorking = true;
          await hit("#agentDestBtn");
          await hit('#agentSessionSheet [data-testid=session-row]:not(.is-current)');
          await check(true);
          if (theme.id === "standard-dark" && locale === "ja-JP") {
            sideWorking = false;
            await check(false); // next background poll, without reopening or sending
          }
          assert.deepEqual(errors, []);
          await page.close();
          console.log("Orca header passed", width, height, locale, theme.id);
        }
      }
    }
    // Keep the original queue snapshot while the real thread polls. Only an agent reply or poll
    // may advance the disconnected Inbox timestamp, even if another channel uses Orca.
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "ja-JP",
      isMobile: true, hasTouch: true, serviceWorkers: "block", reducedMotion: "reduce" });
    page.setDefaultTimeout(8000);
    const box = app.inboxChats!;
    const pure = { agent: "InboxOnly", channelId: randomUUID() };
    const mixed = { agent: "Dual", channelId: randomUUID() };
    clock = now - 6 * 86_400_000;
    for (const target of [pure, mixed]) box.handle({ ...target, action: "poll", session: "Inbox channel" });
    clock = now;
    const snapshot = await (await fetch(server.url.origin + "/api/queue")).json();
    await page.route("**/api/queue*", (route) => route.fulfill({ json: snapshot }));
    await page.goto(server.url.origin, { waitUntil: "domcontentloaded" });
    for (const target of [mixed, pure]) {
      await page.getByTestId("bot-led-" + target.agent).tap();
      if (target === mixed) {
        await page.tap("#agentDestBtn");
        await page.locator('#agentSessionSheet [data-testid="session-row"]', { hasText: "Inbox channel" }).tap();
      }
      await page.locator('#agentStatus[data-inbox-offline="true"]').waitFor();
      await page.fill("#agentDraft", "Anyone there?");
      const refresh = page.waitForResponse((r) => r.url().endsWith("/api/agent/thread"));
      await page.tap("#agentSend");
      await page.locator('.thread-line.out[data-inbox-stage="saved"]').waitFor();
      await refresh;
      assert.equal(await page.textContent("#agentLivenessText"), "しばらく動きなし・6日前");
      if (target === pure) {
        const pending = box.handle({ ...pure, action: "poll" });
        assert.ok("messages" in pending);
        box.handle({ ...pure, action: "reply", replyTo: pending.messages[0]!.id, requestId: randomUUID(), text: "Here" });
        await page.getByText("Here", { exact: true }).waitFor();
        assert.equal(await page.textContent("#agentLivenessText"), "最終活動: たった今");
        assert.match(await page.getByTestId("bot-led-InboxOnly").getAttribute("title") ?? "", /6日前/);
      }
      await page.tap("#agentClose");
    }
    await page.close();
    console.log("Disconnected mixed Inbox stays idle and pure Inbox reply wakes header with stale queue");
  } finally {
    await server.stop(true);
    app.inbox?.dispose();
    app.agentActivity.dispose();
  }
}

try {
  await verifyOrcaLiveness();
  // 1. Seed LongIdleBot (12 hours ago -> tests longest Japanese string "しばらく動きなし・12時間前" on 360px!)
  const longIdlePoll = await fetch(root + "/api/inbox/chat", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      action: "poll",
      agent: "LongIdleBot",
      channelId: "chan-longidle-01",
      session: "Main",
    }),
  });
  assert.equal(longIdlePoll.status, 200);

  // Advance 11h 35m, then seed BuildBot & TenTen (so after +25m they are 25m idle while LongIdleBot is 12h idle)
  fakeNow += (11 * 60 + 35) * 60_000;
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

  // Advance 25 minutes -> BuildBot & TenTen are 25m idle; LongIdleBot is 12h idle!
  fakeNow += 25 * 60_000;

  // 2. Seed 2 recently active agents: Muse (pinned, pending card + unread reply) & Grok Bot (pinned, active chat)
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

  // Send an owner chat message to Muse & have Muse reply so Muse gets an unread bubble too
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

  const musePoll = (await (
    await fetch(root + "/api/inbox/chat", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ action: "poll", agent: "Muse", channelId: "chan-muse-01" }),
    })
  ).json()) as { messages: Array<{ id: string }> };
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

  // 3. Audit all 16 themes at 390x844 (rail + pressed pill + chat idle/active + settings) AND 360x640 (chat 25m/12h + settings)
  for (const theme of ALL_THEMES) {
    // --- 390x844 standard mobile viewport ---
    {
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
      await page.waitForTimeout(220);

      // Rail unpressed audit
      await auditSurface(page, theme, "390-rail");
      if (SHOTS_DIR && theme.shotIdx !== undefined) {
        await page.screenshot({ path: join(SHOTS_DIR, `${theme.shotIdx}-rail-${theme.id}-390.png`) });
      }

      // Open Muse -> tap #agentQueue ("判断待ち 1") to filter rail to Muse -> aria-pressed="true" on active pip!
      await page.click('#ledbar button.led[data-bot="Muse"]');
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForTimeout(180);
      await page.click("#agentQueue");
      await page.waitForSelector('#ledbar button.led[data-bot="Muse"][aria-pressed="true"]');
      await page.waitForTimeout(180);
      await auditSurface(page, theme, "390-rail-pressed");
      if (SHOTS_DIR && theme.id === "halo") {
        await page.screenshot({ path: join(SHOTS_DIR, "4-rail-pressed-halo-390.png") });
      }
      // Reset filter to ALL
      await page.click('#ledbar button[data-testid="bot-led-all"]');

      // Open TenTen (25m idle) chat dialog
      await page.click('#ledbar button.led[data-bot="TenTen"]');
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForTimeout(200);
      const tenTenHeader = await page.textContent("#agentLivenessText");
      assert.ok(tenTenHeader?.includes("しばらく動きなし・25分前"), `TenTen header expected idle text, got: ${tenTenHeader}`);
      await auditSurface(page, theme, "390-chat-idle");
      if (SHOTS_DIR && theme.shotIdx !== undefined) {
        await page.screenshot({ path: join(SHOTS_DIR, `${theme.shotIdx}-chat-idle-${theme.id}-390.png`) });
      }

      // Open Grok Bot (active) chat dialog
      await page.click("#agentClose");
      await page.waitForTimeout(120);
      await page.click('#ledbar button.led[data-bot="Grok Bot"]');
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForTimeout(200);
      const grokHeader = await page.textContent("#agentLivenessText");
      assert.ok(grokHeader?.includes("最終活動:"), `Grok Bot header expected active text, got: ${grokHeader}`);
      await auditSurface(page, theme, "390-chat-active");
      if (SHOTS_DIR && theme.shotIdx === 1) {
        await page.screenshot({ path: join(SHOTS_DIR, "1-chat-active-standard-dark-390.png") });
      }

      // Open Settings sheet and audit `.rp-liveness` single-line layout + contrast + 0px corners
      await page.click("#agentClose");
      await page.waitForTimeout(120);
      await page.click("#openSettings");
      await page.waitForSelector('#settingsBackdrop:not([hidden]) [data-testid="rail-pref-liveness-TenTen"]');
      await page.locator("#pref-rail").scrollIntoViewIfNeeded();
      await page.waitForTimeout(180);
      await auditSurface(page, theme, "390-settings");
      if (SHOTS_DIR && theme.shotIdx !== undefined) {
        await page.screenshot({ path: join(SHOTS_DIR, `${theme.shotIdx}-settings-${theme.id}-390.png`) });
      }

      assert.deepEqual(errors, [], `Page errors on ${theme.id} (390): ${errors.join(", ")}`);
      await ctx.close();
    }

    // --- 360x640 narrow mobile viewport (P1-2 & P1-3 regression across ALL 16 themes) ---
    {
      const ctx = await browser.newContext({
        viewport: { width: 360, height: 640 },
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
      await page.waitForSelector('body[data-ready] #ledbar button.led[data-bot="LongIdleBot"]');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(200);

      // 25m idle chat header at 360px
      await page.click('#ledbar button.led[data-bot="TenTen"]');
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForTimeout(180);
      await auditSurface(page, theme, "360-chat-idle-25m");

      // 12h idle chat header at 360px (longest Japanese string "しばらく動きなし・12時間前")
      await page.click("#agentClose");
      await page.waitForTimeout(120);
      await page.click('#ledbar button.led[data-bot="LongIdleBot"]');
      await page.waitForSelector("#agentDialog[open]");
      await page.waitForTimeout(180);
      const longHeader = await page.textContent("#agentLivenessText");
      assert.ok(longHeader?.includes("しばらく動きなし・12時間前"), `LongIdleBot 360 header expected 12時間前, got: ${longHeader}`);
      await auditSurface(page, theme, "360-chat-idle-12h");
      if (SHOTS_DIR && (theme.id === "onair" || theme.id === "terminal")) {
        await page.screenshot({ path: join(SHOTS_DIR, `5-chat-idle-${theme.id}-360.png`) });
      }

      // Settings sheet at 360px (must remain single-line, zero mid-word wrap!)
      await page.click("#agentClose");
      await page.waitForTimeout(120);
      await page.click("#openSettings");
      await page.waitForSelector('#settingsBackdrop:not([hidden]) [data-testid="rail-pref-liveness-LongIdleBot"]');
      await page.locator("#pref-rail").scrollIntoViewIfNeeded();
      await page.waitForTimeout(180);
      await auditSurface(page, theme, "360-settings");
      if (SHOTS_DIR && theme.id === "standard-dark") {
        await page.screenshot({ path: join(SHOTS_DIR, "5-settings-standard-dark-360.png") });
      }

      assert.deepEqual(errors, [], `Page errors on ${theme.id} (360): ${errors.join(", ")}`);
      await ctx.close();
    }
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
  await liveCtx.close();

  console.log(
    `Passed U5 Agent Health & Liveness E2E across all ${ALL_THEMES.length} themes x 2 viewports (390x844 & 360x640): active/idle rail pips, pressed pill contrast incl. halo/stack, 3+ compact pin coexistence, single-line Settings liveness, untruncated 360px chat header (25m & 12h), live idle->active transition, 0px sharp retro, AA contrast, 0px overflow.`,
  );
} finally {
  await browser.close();
  await server.stop(true);
  app.agentActivity.dispose();
  rmSync(dataDir, { recursive: true, force: true });
}
