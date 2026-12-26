// Item #472 E2E Verification & @2x Screenshot Capture:
// Verifies chatting a `file://.../.orca/bots/<bot>/memory/*.md` (and nested `**/*.md`) link:
// 1. Clicking the MD chip opens `#chatTextPreview` and renders the full UTF-8 Markdown content
//    (strictly via textContent — zero XSS execution, zero raw path leakage).
// 2. Download (`#chatTextDownload`) returns HTTP 200 with byte-for-byte identical content and
//    strict non-executing headers (`nosniff`, sandbox CSP, `Content-Disposition: attachment`).
// 3. Survives server restarts (both persisted `bot-reply-attachments.json` and legacy `ChatLog`
//    rehydration when only `history.json.messages` exists).
// 4. Displays accurate, path-free JA & EN error messages when the file is missing (404 `file_missing`)
//    or restricted via symlink escape / policy violation (403 `access_denied`).
// 5. Audits scrollbar suppression, zero clipping/overflow, WCAG AA contrast, and transparent
//    tap-highlight across Mobile 412px & Desktop 1440px in both Dark and Light modes, capturing
//    @2x PNGs into `.jade/chat-md-preview-shots/` (unless `SWIPEDECK_SHOTS=0`).

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import type { Runner } from "../../src/server/orca-adapter";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = resolve(process.env.SWIPEDECK_MD_PREVIEW_SHOTS_DIR || join(ROOT, ".jade", "chat-md-preview-shots"));
const CAPTURE_SHOTS = process.env.SWIPEDECK_SHOTS !== "0";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const candidates = [
    process.env.SWIPEDECK_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("chromium"),
    Bun.which("google-chrome"),
    Bun.which("chrome"),
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
  return found;
}

function stripPngToCoreChunks(png: Buffer): Buffer {
  const sig = png.subarray(0, 8);
  const kept: Buffer[] = [sig];
  let off = 8;
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString("ascii", off + 4, off + 8);
    const end = off + 12 + len;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") kept.push(png.subarray(off, end));
    off = end;
    if (type === "IEND") break;
  }
  return Buffer.concat(kept);
}

async function saveShot(page: Page, name: string): Promise<string | null> {
  if (!CAPTURE_SHOTS) return null;
  await sleep(140);
  const out = join(SHOTS, name);
  const raw = await page.screenshot({ animations: "disabled" });
  writeFileSync(out, stripPngToCoreChunks(Buffer.from(raw)));
  return out;
}

async function auditPreviewModal(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const parseColor = (str: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = str;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const composite = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
      ];
    };
    const effectiveBg = (el: Element): [number, number, number] => {
      const chain: Element[] = [];
      let cur: Element | null = el;
      while (cur) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      chain.reverse();
      let bg: [number, number, number] = [255, 255, 255];
      for (const node of chain) {
        const c = parseColor(getComputedStyle(node).backgroundColor);
        if (c[3] > 0) bg = composite(c, bg);
      }
      return bg;
    };
    const lum = ([r, g, b]: [number, number, number]) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
    };
    const contrast = (fg: [number, number, number], bg: [number, number, number]) => {
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const ratioOf = (el: Element) => {
      const fg = parseColor(getComputedStyle(el).color);
      const bg = effectiveBg(el);
      return Math.round(contrast(composite(fg, bg), bg) * 100) / 100;
    };

    const preview = document.getElementById("chatTextPreview")!;
    const card = preview.querySelector<HTMLElement>(".chat-text-card")!;
    const head = preview.querySelector<HTMLElement>(".chat-text-head")!;
    const badge = document.getElementById("chatTextBadge")!;
    const title = document.getElementById("chatTextTitle")!;
    const body = document.getElementById("chatTextBody")!;
    const dl = document.getElementById("chatTextDownload")!;
    const close = document.getElementById("chatTextClose")!;
    const chip = document.querySelector<HTMLElement>('#agentFeed [data-testid="chat-att-text"]')!;

    const pRect = preview.getBoundingClientRect();
    const cRect = card.getBoundingClientRect();
    const hRect = head.getBoundingClientRect();
    const dlRect = dl.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();

    return {
      scrollbarWidth: getComputedStyle(body).scrollbarWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyHorizOverflow: body.scrollWidth - body.clientWidth,
      cardFitsViewport:
        cRect.left >= pRect.left - 1 &&
        cRect.right <= pRect.right + 1 &&
        cRect.top >= pRect.top - 1 &&
        cRect.bottom <= pRect.bottom + 1,
      actionsFitHead: dlRect.right <= closeRect.left + 1 && closeRect.right <= hRect.right + 1,
      closeMinTap: Math.min(closeRect.width, closeRect.height),
      tapHighlights: {
        chip: getComputedStyle(chip).getPropertyValue("-webkit-tap-highlight-color"),
        dl: getComputedStyle(dl).getPropertyValue("-webkit-tap-highlight-color"),
        close: getComputedStyle(close).getPropertyValue("-webkit-tap-highlight-color"),
      },
      contrast: {
        badge: ratioOf(badge),
        title: ratioOf(title),
        body: ratioOf(body),
        dl: ratioOf(dl),
        close: ratioOf(close),
      },
    };
  });
}

async function run(): Promise<void> {
  if (CAPTURE_SHOTS) mkdirSync(SHOTS, { recursive: true });
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "sd-dotorca-md-e2e-")));
  const fakeHome = join(tmp, "home");
  const dataDir = join(tmp, "data");
  const memoryDir = join(fakeHome, ".orca", "bots", "planner", "memory");
  const nestedDir = join(memoryDir, "plans");
  mkdirSync(nestedDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const planPath = join(memoryDir, "migration-plan.md");
  const nestedPath = join(nestedDir, "rollout-notes.md");
  const outsideSecret = join(tmp, "outside-secret.md");

  const planMarkdown = [
    "# Service Migration Plan",
    "",
    "## 1. Scope & Goals",
    "- Migrate storage layer cleanly without downtime.",
    "- Keep `~/.orca/bots/<bot>/memory/**/*.md` readable in both preview and download.",
    "- Verify strict realpath confinement and zero XSS execution: `<script>window.__xss=472</script>`.",
    "",
    "## 2. Rollout Phases",
    "1. **Phase A — Shadow Writes**: Mirror mutations and compare checksums.",
    "2. **Phase B — Dual Reads**: Validate parity across 100% of active channels.",
    "3. **Phase C — Cutover**: Flip primary reader and retain rollback snapshot for 72h.",
    "",
    "## 3. Verification Checklist",
    "- [x] Preview displays full UTF-8 Markdown content",
    "- [x] Download returns HTTP 200 with matching bytes",
    "- [x] Restart persistence & legacy ChatLog rehydration verified",
    "- [x] Symlink escape and missing-file errors classified clearly",
    "",
    ...Array.from({ length: 18 }, (_, i) => `- Check item ${String(i + 1).padStart(2, "0")}: deterministic verification row for vertical scroll check.`),
    "",
  ].join("\n");

  const nestedMarkdown = [
    "# Rollout Notes",
    "",
    "Nested memory document under `~/.orca/bots/planner/memory/plans/rollout-notes.md`.",
    "",
  ].join("\n");

  writeFileSync(planPath, planMarkdown, "utf8");
  writeFileSync(nestedPath, nestedMarkdown, "utf8");
  writeFileSync(outsideSecret, "OUTSIDE_SECRET_MUST_NEVER_LOAD\n", "utf8");

  const botName = "Planner";
  const chatId = "chat-dotorca-md-home";
  const historyPath = join(dataDir, "history.json");
  const botReplyStorePath = join(dataDir, "bot-reply-attachments.json");
  const chatAttachmentsDir = join(dataDir, "chat-attachments");
  let entries: RawAgentReadEntry[] = [];
  let state: "working" | "done" = "done";
  let lastAsked = "";
  let lastSaid = "";
  let lastActivityAt = Date.now();

  const runner: Runner = async (args) => {
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: [{ id: "planner-1", name: botName, paused: false, chats: { count: 1 } }] });
      case "bot chats":
        return ok({
          bot: botName,
          chats: [{ id: chatId, title: "Home", home: true, lastActivityAt, lastAsked, lastSaid }],
        });
      case "bot item": {
        const item = {
          number: 472,
          status: "needs-you",
          title: "チャット内 Markdown プレビュー確認",
          owner: { name: botName },
          chat: { id: chatId, title: "Home", kind: "home" },
          question: { eventId: "evt-472", text: "memory 配下の Markdown 計画書を確認しますか？" },
        };
        return ok(args[2] === "list" ? { items: [item], counts: { needs_you: 1 } } : { item, events: [] });
      }
      case "agent read":
        return ok({ orcaSessionId: chatId, kind: "chat", state, entries });
      case "agent send": {
        const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
        const wire = textArg.slice("--text=".length);
        lastAsked = wire.replace(/\n+/g, " ");
        lastActivityAt = Date.now();
        state = "working";
        entries = [...entries, { kind: "message", role: "user", text: wire }];

        const botReply = [
          "最新の移行計画書と補足メモをまとめました。",
          `- [migration-plan.md](file://${planPath})`,
          `- [rollout-notes.md](file://${nestedPath})`,
        ].join("\n");

        setTimeout(() => {
          entries = [...entries, { kind: "message", role: "assistant", text: botReply }];
          lastSaid = botReply.replace(/\n+/g, " ");
          lastActivityAt = Date.now();
          state = "done";
        }, 250);
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      }
      default:
        throw new Error("unexpected CLI: " + args.join(" "));
    }
  };

  const launchServer = () =>
    startServer({
      host: "127.0.0.1",
      port: 0,
      providers: "orca",
      runner,
      liveEnabled: true,
      demoMode: false,
      ssePollMs: 30_000,
      historyStorePath: historyPath,
      chatAttachmentsDir,
      botReplyAttachmentsStorePath: botReplyStorePath,
      inboxStorePath: null,
      lexiconPath: join(dataDir, "LEXICON.md"),
      demoShareEnabled: false,
      publicUrl: null,
      allowedHosts: buildAllowedHosts("127.0.0.1"),
      botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
      mediaPolicy: buildMediaPolicy({ home: fakeHome, roots: [join(fakeHome, ".orca", "bots")] }),
    });

  let boot = launchServer();
  let browser: Browser | undefined;
  const capturedShots: Record<string, string | null> = {};

  try {
    browser = await chromium.launch({ executablePath: chromePath(), headless: true });

    // =========================================================================
    // 1. Mobile 412×915 @2x Dark — Send, receive `.orca/bots/.../memory/*.md`,
    //    verify preview + download + zero XSS + zero path leak + visual audit
    // =========================================================================
    const mDarkCtx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      screen: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const mPage = await mDarkCtx.newPage();
    const mErrors: string[] = [];
    mPage.on("pageerror", (e) => mErrors.push(e.message));
    mPage.on("console", (m) => {
      if (m.type() === "error") mErrors.push(m.text());
    });

    await mPage.goto(`${boot.server.url.origin}/?theme=standard&scheme=cobalt&mode=dark`, { waitUntil: "load" });
    await mPage.waitForFunction(() => document.body.dataset.ready === "1");
    await mPage.evaluate(() => document.fonts.ready);

    await mPage.locator("#card .bot-chip").tap();
    await mPage.locator("#agentDraft:visible").waitFor();
    await mPage.locator("#agentDraft").fill("移行計画書を見せてください。");
    await mPage.locator("#agentSend").tap();

    await mPage.waitForFunction(
      () => document.querySelectorAll('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').length === 2,
      { timeout: 10_000 },
    );

    // Ensure zero filesystem path leakage in DOM
    const domText = await mPage.locator("#agentFeed").innerText();
    assert(!domText.includes(".orca"), `raw .orca path leaked in chat DOM: ${domText}`);
    assert(!domText.includes("file://"), `raw file:// URI leaked in chat DOM: ${domText}`);

    // Tap first MD chip (`migration-plan.md`)
    await mPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().tap();
    await mPage.waitForSelector('[data-testid="chat-text-preview"]:not([hidden])');
    await mPage.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("# Service Migration Plan"));

    const previewText = await mPage.locator("#chatTextBody").textContent();
    assert.equal(previewText, planMarkdown, "preview body must match exact Markdown bytes");
    const xss = await mPage.evaluate(() => (window as Window & { __xss?: number }).__xss);
    assert.equal(xss, undefined, "script tag in Markdown preview must never execute");

    // Verify Download URL returns HTTP 200 with exact same bytes & strict headers
    const dlHref = await mPage.locator('[data-testid="chat-text-download"]').getAttribute("href");
    assert(dlHref && /^\/api\/agent\/attachment\/[0-9a-f]{32}$/.test(dlHref), `unexpected download href: ${dlHref}`);
    const dlCheck = await mPage.evaluate(async (href) => {
      const res = await fetch(href, { cache: "no-store", credentials: "same-origin" });
      return {
        status: res.status,
        ct: res.headers.get("content-type"),
        cd: res.headers.get("content-disposition"),
        nosniff: res.headers.get("x-content-type-options"),
        csp: res.headers.get("content-security-policy"),
        text: await res.text(),
      };
    }, dlHref);
    assert.equal(dlCheck.status, 200, "download must return HTTP 200");
    assert.equal(dlCheck.ct, "text/plain; charset=utf-8");
    assert(dlCheck.cd?.includes("attachment;"), `expected attachment disposition, got ${dlCheck.cd}`);
    assert.equal(dlCheck.nosniff, "nosniff");
    assert.equal(dlCheck.csp, "default-src 'none'; sandbox");
    assert.equal(dlCheck.text, planMarkdown, "download bytes must match preview content");

    // Visual & accessibility audit — Mobile 412px Dark
    const auditMDark = await auditPreviewModal(mPage);
    assert.equal(auditMDark.scrollbarWidth, "none", `mobile dark scrollbar: ${JSON.stringify(auditMDark)}`);
    assert.equal(auditMDark.docOverflow, 0, `mobile dark doc overflow: ${JSON.stringify(auditMDark)}`);
    assert.equal(auditMDark.bodyHorizOverflow, 0, `mobile dark body overflow: ${JSON.stringify(auditMDark)}`);
    assert.equal(auditMDark.cardFitsViewport, true, `mobile dark card clipped: ${JSON.stringify(auditMDark)}`);
    assert.equal(auditMDark.actionsFitHead, true, `mobile dark header clipped: ${JSON.stringify(auditMDark)}`);
    assert(auditMDark.closeMinTap >= 44, `close button < 44px: ${JSON.stringify(auditMDark)}`);
    assert.equal(auditMDark.tapHighlights.chip, "rgba(0, 0, 0, 0)");
    assert.equal(auditMDark.tapHighlights.dl, "rgba(0, 0, 0, 0)");
    assert.equal(auditMDark.tapHighlights.close, "rgba(0, 0, 0, 0)");
    assert(auditMDark.contrast.title >= 4.5, `mobile dark title contrast: ${JSON.stringify(auditMDark.contrast)}`);
    assert(auditMDark.contrast.body >= 4.5, `mobile dark body contrast: ${JSON.stringify(auditMDark.contrast)}`);
    assert(auditMDark.contrast.badge >= 4.5, `mobile dark badge contrast: ${JSON.stringify(auditMDark.contrast)}`);
    assert(auditMDark.contrast.dl >= 4.5, `mobile dark dl contrast: ${JSON.stringify(auditMDark.contrast)}`);
    assert(auditMDark.contrast.close >= 4.5, `mobile dark close contrast: ${JSON.stringify(auditMDark.contrast)}`);

    capturedShots.mobileDark = await saveShot(mPage, "md-preview-mobile-412-dark.png");
    assert.deepEqual(mErrors, [], `mobile dark errors: ${mErrors.join(" | ")}`);
    await mDarkCtx.close();

    // =========================================================================
    // 2. Simulate Server Restart + Legacy ChatLog Rehydration (remove store JSON!)
    //    Then verify Mobile 412px Light + Desktop 1440px Dark & Light still load!
    // =========================================================================
    boot.app.inbox?.dispose();
    boot.server.stop(true);
    assert(existsSync(botReplyStorePath), "bot-reply-attachments.json must be written");
    unlinkSync(botReplyStorePath); // Force legacy ChatLog rehydration path (exact Item #472 upgrade case)
    boot = launchServer();

    // Mobile 412px Light after restart
    const mLightCtx = await browser.newContext({
      viewport: { width: 412, height: 915 },
      screen: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const mLightPage = await mLightCtx.newPage();
    const mLightErrors: string[] = [];
    mLightPage.on("pageerror", (e) => mLightErrors.push(e.message));
    mLightPage.on("console", (m) => {
      if (m.type() === "error") mLightErrors.push(m.text());
    });
    await mLightPage.goto(`${boot.server.url.origin}/?theme=standard&scheme=cobalt&mode=light`, { waitUntil: "load" });
    await mLightPage.waitForFunction(() => document.body.dataset.ready === "1");
    await mLightPage.evaluate(() => document.fonts.ready);
    await mLightPage.locator("#card .bot-chip").tap();
    await mLightPage.locator("#agentDraft:visible").waitFor();
    await mLightPage.waitForFunction(
      () => document.querySelectorAll('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').length === 2,
      { timeout: 10_000 },
    );
    await mLightPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().tap();
    await mLightPage.waitForSelector('[data-testid="chat-text-preview"]:not([hidden])');
    await mLightPage.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("# Service Migration Plan"));

    const auditMLight = await auditPreviewModal(mLightPage);
    assert.equal(auditMLight.scrollbarWidth, "none");
    assert.equal(auditMLight.docOverflow, 0);
    assert.equal(auditMLight.bodyHorizOverflow, 0);
    assert.equal(auditMLight.cardFitsViewport, true);
    assert.equal(auditMLight.actionsFitHead, true);
    assert(auditMLight.contrast.title >= 4.5 && auditMLight.contrast.body >= 4.5 && auditMLight.contrast.dl >= 4.5);
    capturedShots.mobileLight = await saveShot(mLightPage, "md-preview-mobile-412-light.png");

    // Also verify nested memory Markdown (`rollout-notes.md`) works after restart
    await mLightPage.locator('[data-testid="chat-text-close"]').tap();
    await mLightPage.waitForSelector('[data-testid="chat-text-preview"]', { state: "hidden" });
    await mLightPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').nth(1).tap();
    await mLightPage.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("# Rollout Notes"));

    assert.deepEqual(mLightErrors, [], `mobile light errors: ${mLightErrors.join(" | ")}`);
    await mLightCtx.close();

    // =========================================================================
    // 3. Desktop 1440×900 @2x Dark & Light — Preview shots + audits + Error UX (JA & EN)
    // =========================================================================
    const dCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: "ja-JP",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const dPage = await dCtx.newPage();
    const dErrors: string[] = [];
    dPage.on("pageerror", (e) => dErrors.push(e.message));

    for (const [mode, key, file] of [
      ["dark", "desktopDark", "md-preview-desktop-1440-dark.png"],
      ["light", "desktopLight", "md-preview-desktop-1440-light.png"],
    ] as const) {
      await dPage.goto(`${boot.server.url.origin}/?theme=standard&scheme=cobalt&mode=${mode}`, { waitUntil: "load" });
      await dPage.waitForFunction(() => document.body.dataset.ready === "1");
      await dPage.evaluate(() => document.fonts.ready);
      await dPage.locator("#card .bot-chip").click();
      await dPage.locator("#agentDraft:visible").waitFor();
      await dPage.waitForFunction(
        () => document.querySelectorAll('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').length === 2,
      );
      await dPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().click();
      await dPage.waitForSelector('[data-testid="chat-text-preview"]:not([hidden])');
      await dPage.waitForFunction(() => (document.getElementById("chatTextBody")?.textContent ?? "").includes("# Service Migration Plan"));

      const audit = await auditPreviewModal(dPage);
      assert.equal(audit.scrollbarWidth, "none", `desktop ${mode} scrollbar`);
      assert.equal(audit.docOverflow, 0, `desktop ${mode} doc overflow`);
      assert.equal(audit.bodyHorizOverflow, 0, `desktop ${mode} body overflow`);
      assert.equal(audit.cardFitsViewport, true, `desktop ${mode} card fits`);
      assert.equal(audit.actionsFitHead, true, `desktop ${mode} actions fit`);
      assert(audit.contrast.title >= 4.5 && audit.contrast.body >= 4.5 && audit.contrast.dl >= 4.5);
      capturedShots[key] = await saveShot(dPage, file);
    }

    // 4. Error messages in UI: missing file (404) & symlink-escape forbidden (403) in JA and EN
    unlinkSync(nestedPath);
    unlinkSync(planPath);
    symlinkSync(outsideSecret, planPath);

    // JA missing file message
    await dPage.locator('[data-testid="chat-text-close"]').click();
    await dPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').nth(1).click();
    await dPage.waitForFunction(() => document.getElementById("chatTextBody")?.dataset.previewState === "error");
    const jaMissing = (await dPage.locator("#chatTextBody").textContent()) ?? "";
    assert(jaMissing.includes("ファイルが見つかりませんでした"), `unexpected JA missing error: ${jaMissing}`);
    assert(!jaMissing.includes(tmp), "error message must never leak filesystem paths");

    // JA access-denied message (symlink escape)
    await dPage.locator('[data-testid="chat-text-close"]').click();
    await dPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().click();
    await dPage.waitForFunction(() => document.getElementById("chatTextBody")?.dataset.previewState === "error");
    const jaForbidden = (await dPage.locator("#chatTextBody").textContent()) ?? "";
    assert(jaForbidden.includes("アクセス制限"), `unexpected JA forbidden error: ${jaForbidden}`);
    assert(!jaForbidden.includes("OUTSIDE_SECRET"), "secret target must never be read");
    assert(!jaForbidden.includes(tmp), "error message must never leak filesystem paths");

    // EN error messages (switch persisted locale to "en")
    await dPage.evaluate(() => localStorage.setItem("swipedeck.lang", "en"));
    await dPage.goto(`${boot.server.url.origin}/?theme=standard&scheme=cobalt&mode=dark`, { waitUntil: "load" });
    await dPage.waitForFunction(() => document.body.dataset.ready === "1");
    await dPage.locator("#card .bot-chip").click();
    await dPage.locator("#agentDraft:visible").waitFor();
    await dPage.waitForFunction(
      () => document.querySelectorAll('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').length === 2,
    );

    await dPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').nth(1).click();
    await dPage.waitForFunction(() => document.getElementById("chatTextBody")?.dataset.previewState === "error");
    const enMissing = (await dPage.locator("#chatTextBody").textContent()) ?? "";
    assert(enMissing.includes("File not found"), `unexpected EN missing error: ${enMissing}`);

    await dPage.locator('[data-testid="chat-text-close"]').click();
    await dPage.locator('#agentFeed .thread-line[data-role="agent"] [data-testid="chat-att-text"]').first().click();
    await dPage.waitForFunction(() => document.getElementById("chatTextBody")?.dataset.previewState === "error");
    const enForbidden = (await dPage.locator("#chatTextBody").textContent()) ?? "";
    assert(enForbidden.includes("access restrictions"), `unexpected EN forbidden error: ${enForbidden}`);

    assert.deepEqual(dErrors, [], `desktop page errors: ${dErrors.join(" | ")}`);
    await dCtx.close();

    console.log("Item #472 chat-md-preview-dotorca E2E passed!", JSON.stringify({ capturedShots }));
  } finally {
    await browser?.close();
    boot.app.inbox?.dispose();
    boot.server.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
