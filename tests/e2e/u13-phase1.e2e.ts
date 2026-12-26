// Item #489 U13 Phase 1 — L2 visual & UX regression E2E:
// - Pre-answer opt-wake badge (確認で完了 / Marks done, 記録のみ / Record only) & contextual CTA
//   reverting to standard confirm copy when an owner note is added or a normal option is selected
// - Localized JA & EN single-line completion receipt (no hardcoded Japanese in EN, no mid-word wrap,
//   0px vertical #card anchor shift across 390x844 / 412x915 / 1440x900 in Dark & Light, consistent y
//   when History opens during the receipt window)
// - Clean structured History list & History Detail pills separate from clean answer summary,
//   WCAG AA contrast >= 4.5:1, 0px corners on 8-Bit/Terminal, -webkit-tap-highlight-color: transparent
// - ASCII `/` shorthand (`起こさない / あなた: ... / 戻せる`) parsed as wake:none & stripped from UI

import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";

const executablePath = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((f): f is string => !!f && existsSync(f));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

const tmp = mkdtempSync(join(tmpdir(), "sd-u13-e2e-"));
const token = randomUUID();
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  ssePollMs: 400,
  inboxToken: token,
  inboxStorePath: join(tmp, "inbox.json"),
  historyStorePath: join(tmp, "history.json"),
  metricsPath: join(tmp, "metrics-events.jsonl"),
  questionGateEnabled: false,
  chatReadStatePath: null,
  lexiconPath: join(tmp, "lexicon.md"),
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: buildAllowedHosts(""),
  mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
  botAvatars: new BotAvatars({ botsDir: join(tmp, "no-bots"), assetsDir: join(tmp, "no-assets") }),
  log: () => {},
});
assert(app.selfTest.ok, JSON.stringify(app.selfTest.checks));
const origin = server.url.origin;

async function postAsk(body: Record<string, unknown>) {
  const res = await fetch(`${origin}/api/inbox/asks`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201, `postAsk failed: ${res.status}`);
  return (await res.json()) as { id: string; itemNumber: number };
}

function srgbToLin(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function luminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b);
}
function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

async function measureContrast(page: Page, selector: string): Promise<number> {
  const colors = await page.evaluate((sel) => {
    const parseRgba = (s: string): [number, number, number, number] => {
      const m = s.match(/rgba?\(([^)]+)\)/);
      if (!m) return [0, 0, 0, 0];
      const parts = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const blend = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3];
      return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
    };
    const el = document.querySelector(sel) as HTMLElement | null;
    if (!el) return null;
    const layers: Array<[number, number, number, number]> = [];
    for (let cur: HTMLElement | null = el; cur; cur = cur.parentElement) {
      const bg = parseRgba(getComputedStyle(cur).backgroundColor);
      if (bg[3] > 0) layers.push(bg);
    }
    let effBg: [number, number, number] = [0, 0, 0];
    for (let i = layers.length - 1; i >= 0; i--) effBg = blend(layers[i]!, effBg);
    const fgRaw = parseRgba(getComputedStyle(el).color);
    const effFg = blend(fgRaw, effBg);
    return { fg: effFg, bg: effBg };
  }, selector);
  assert(colors, `missing element for contrast: ${selector}`);
  return contrastRatio(colors.fg, colors.bg);
}

async function assertReceiptUnoccluded(page: Page, label: string): Promise<{ top: number; height: number; spanHeight: number }> {
  const probe = await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg") as HTMLElement | null;
    if (!msg) return null;
    const rect = msg.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    const hitInside = !!hit && (hit === msg || msg.contains(hit));
    const span = msg.querySelector(".msg-text") as HTMLElement | null;
    const bg = getComputedStyle(msg).backgroundColor;
    const m = bg.match(/rgba?\(([^)]+)\)/);
    const parts = m ? m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number) : [0, 0, 0, 0];
    const alpha = parts.length >= 4 ? (parts[3] ?? 1) : 1;
    return {
      hidden: msg.hidden,
      parentTag: msg.parentElement?.tagName ?? "",
      rectTop: rect.top,
      rectHeight: rect.height,
      spanHeight: span?.getBoundingClientRect().height ?? 0,
      hitInside,
      hitTag: hit ? `${hit.tagName}${hit.id ? "#" + hit.id : ""}${hit.className ? "." + String(hit.className).trim().split(/\s+/).join(".") : ""}` : "null",
      bg,
      alpha,
      radius: getComputedStyle(msg).borderRadius,
    };
  });
  assert(probe, `${label}: #arenaMsg missing`);
  assert.equal(probe.hidden, false, `${label}: receipt should be visible`);
  assert.equal(probe.parentTag, "BODY", `${label}: receipt must be reparented to document.body (got ${probe.parentTag})`);
  assert.equal(probe.hitInside, true, `${label}: elementFromPoint at receipt center hit ${probe.hitTag} instead of #arenaMsg`);
  assert.equal(probe.alpha, 1, `${label}: receipt background must be 100% opaque (got ${probe.bg})`);
  assert(probe.spanHeight <= 24, `${label}: receipt must stay 1 line (spanHeight=${probe.spanHeight})`);
  return { top: probe.rectTop, height: probe.rectHeight, spanHeight: probe.spanHeight };
}

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
try {
  // Seed cards:
  // 1) wake: "none" + onSelect: "done" (structured)
  // 2) ASCII `/` shorthand (`起こさない / あなた: 内容確認のみ / 戻せる`)
  // 3) wake: "none" + onSelect: "done" (for EN locale test)
  // 4) Standard card kept behind to verify 0px #card vertical shift on receipt
  await postAsk({
    agent: "OpsBot",
    title: "完了確認カード #1",
    question: "この内容で完了にしてよいですか？",
    options: [
      { label: "表記OK（完了にする）", wake: "none", onSelect: "done", reversible: true },
      { label: "修正を依頼する", wake: "immediate", reversible: true },
    ],
    recommended: 0,
  });
  await postAsk({
    agent: "OpsBot",
    title: "ASCII スラッシュ短縮カード",
    question: "確認のみで閉じてよいですか？",
    options: [
      { label: "了解しました", detail: "起こさない / あなた: 内容確認のみ / 戻せる" },
      { label: "追加で相談する", detail: "変更点あり / 戻せる" },
    ],
    recommended: 0,
  });
  await postAsk({
    agent: "ReleaseBot",
    title: "EN locale record-only check",
    question: "Mark this release note done?",
    options: [
      { label: "Approve and mark done", detail: "auto-done / you: Review summary only / reversible", wake: "none", onSelect: "done", reversible: true },
      { label: "Acknowledge silently", wake: "none", onSelect: "none", reversible: true },
      { label: "Request edits", wake: "immediate", reversible: true },
    ],
    recommended: 0,
  });
  await postAsk({
    agent: "ReleaseBot",
    title: "Anchor stability card 1",
    question: "Keep this card anchored?",
    options: [
      { label: "Keep anchored", reversible: true },
      { label: "Skip", reversible: true },
    ],
    recommended: 0,
  });
  await postAsk({
    agent: "ReleaseBot",
    title: "Anchor stability card 2",
    question: "Keep deck stack depth steady?",
    options: [
      { label: "Steady", reversible: true },
      { label: "Skip", reversible: true },
    ],
    recommended: 0,
  });

  // ---- Mobile 390x844 Dark (JA): pre-answer badge, CTA reversion on note, 0px receipt shift, History pills ----
  const ctx = await browser.newContext({ locale: "ja-JP", reducedMotion: "reduce", viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem("swipedeck.lang", "ja");
  });
  await page.goto(origin + "/?mode=dark", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await page.locator('#card [data-testid="card-title"]', { hasText: "完了確認カード #1" }).waitFor();

  // 1) Pre-answer opt-wake badge + contextual CTA
  const badgeText = (await page.locator('[data-testid="opt-wake-badge"]').first().textContent())?.trim();
  assert.equal(badgeText, "確認で完了", `expected JA pre-answer badge, got ${badgeText}`);
  const ctaBefore = (await page.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim();
  assert.equal(ctaBefore, "完了として記録", `expected contextual CTA, got ${ctaBefore}`);

  // Contrast & tap highlight on pre-answer badge
  const badgeContrastDark = await measureContrast(page, '[data-testid="opt-wake-badge"]');
  assert(badgeContrastDark >= 4.5, `opt-wake dark contrast >= 4.5 (got ${badgeContrastDark.toFixed(2)})`);
  assert.equal(
    await page.locator('[data-testid="opt-wake-badge"]').first().evaluate((el) => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color")),
    "rgba(0, 0, 0, 0)",
  );

  // Selecting the non-wake:none option immediately reverts CTA to standard confirm copy
  await page.locator("#card .opt").nth(1).click();
  const ctaNormal = (await page.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim();
  assert.equal(ctaNormal, "この選択で決定", `CTA should revert on normal option, got ${ctaNormal}`);
  await page.locator("#card .opt").nth(0).click();
  assert.equal((await page.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim(), "完了として記録");

  // Attaching an owner note immediately reverts CTA to standard confirm copy AND suppresses .opt-wake badges (L2 P2-1)
  await page.locator("#openNoteDock").click();
  await page.locator("#drawer textarea").fill("あとでログも確認して");
  await page.locator("#drawer [data-act='memo'], #drSaveNote, #drawer button", { hasText: /メモとして添える|メモを保存/ }).first().click();
  const ctaWithNote = (await page.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim();
  assert.equal(ctaWithNote, "この選択で決定", `CTA should revert when note is attached, got ${ctaWithNote}`);
  assert.equal(await page.locator('[data-testid="opt-wake-badge"]').count(), 0, ".opt-wake badges must be suppressed while note is attached");

  // Clear note -> CTA returns to 完了として記録 AND .opt-wake badge returns
  await page.locator("#openNoteDock").click();
  await page.locator("#drawer textarea").fill("");
  await page.locator("#drawer [data-act='memo'], #drSaveNote, #drawer button", { hasText: /メモとして添える|メモを保存/ }).first().click();
  assert.equal((await page.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim(), "完了として記録");
  assert.equal(await page.locator('[data-testid="opt-wake-badge"]').count(), 1, ".opt-wake badge must return after clearing note");
  // Dismiss any memo notice before measuring baseline #card anchor
  if (await page.locator("#arenaMsg:not([hidden])").count()) {
    await page.locator("#arenaMsg").click();
    await page.waitForSelector("#arenaMsg[hidden]", { state: "attached" });
  }

  // Capture #card top BEFORE confirming, then confirm + send now -> verify 0px vertical #card shift!
  const cardTopBefore = await page.locator("#card").evaluate((el) => el.getBoundingClientRect().top);
  await page.locator('[data-testid="card-confirm-btn"]').click();
  await page.waitForSelector("#undoToast:not([hidden]) #sendNowBtn");
  await page.waitForTimeout(450);
  await page.locator("#sendNowBtn").click();

  // Wait for completion receipt and next card -> verify unoccluded above header.top (no sheet open) + 0px shift!
  await page.locator("#arenaMsg[data-receipt]").waitFor({ state: "visible" });
  const receiptText = (await page.locator("#arenaMsg").textContent())?.trim() ?? "";
  assert.equal(receiptText, "✓ OpsBot #1 完了として記録", `unexpected JA receipt: ${receiptText}`);
  assert(!receiptText.includes("AI 起床なし") && !receiptText.includes("AI起床なし"), "no developer calque in receipt");
  const unoccluded390 = await assertReceiptUnoccluded(page, "390x844 Dark JA (no sheet)");

  // Single-line check (no wrap) + 0px vertical #card anchor shift
  const receiptMetrics = await page.evaluate(() => {
    const msg = document.getElementById("arenaMsg")!;
    const card = document.getElementById("card")!;
    return {
      msgTop: msg.getBoundingClientRect().top,
      cardTop: card.getBoundingClientRect().top,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  assert.equal(Math.round(receiptMetrics.cardTop - cardTopBefore), 0, `card vertical shift must be 0px (before=${cardTopBefore}, after=${receiptMetrics.cardTop})`);
  assert.equal(receiptMetrics.overflowX, 0, "0px horizontal overflow");
  assert(unoccluded390.spanHeight <= 24, `receipt must stay 1 line (spanHeight=${unoccluded390.spanHeight})`);

  // Open History WHILE receipt is still visible -> receipt y must stay consistent (no jump!)
  await page.locator("#openQueue").click();
  await page.waitForSelector("#mobileHistory:visible");
  await page.locator("#mobileHistory").click();
  await page.waitForSelector("#historyBackdrop:not([hidden])");
  const receiptTopOverSheet = await page.locator("#arenaMsg").evaluate((el) => ((el as HTMLElement).hidden ? null : el.getBoundingClientRect().top));
  if (receiptTopOverSheet !== null) {
    assert(Math.abs(receiptTopOverSheet - receiptMetrics.msgTop) <= 1, `receipt y should not jump over sheet (${receiptMetrics.msgTop} -> ${receiptTopOverSheet})`);
  }

  // Verify clean structured History pill (no double parentheses, contrast >= 4.5, 0px corners on eight/terminal)
  const histPill = page.locator('[data-testid="history-handling-pill"]').first();
  await histPill.waitFor({ state: "visible" });
  assert.equal((await histPill.textContent())?.trim(), "完了・記録のみ");
  const histSummaryText = (await page.locator(".hist-summary").first().textContent())?.trim() ?? "";
  assert(!histSummaryText.includes("AI起床なし") && !histSummaryText.includes("）（"), `clean history summary: ${histSummaryText}`);
  const histPillContrast = await measureContrast(page, '[data-testid="history-handling-pill"]');
  assert(histPillContrast >= 4.5, `hist-handling dark contrast >= 4.5 (got ${histPillContrast.toFixed(2)})`);

  // Open History Detail -> wait for full detail render, verify separate pill in meta header & clean answer text
  await page.locator(".hist-row-btn").first().click();
  await page.waitForSelector("#historyDetailView:not([hidden]) .hd-opt-item");
  const hdPill = page.locator('[data-testid="history-detail-handling-pill"]');
  await hdPill.waitFor({ state: "visible" });
  assert.equal((await hdPill.textContent())?.trim(), "完了・記録のみ");
  const hdAnswer = (await page.locator(".hd-answer-text").textContent())?.trim();
  assert.equal(hdAnswer, "表記OK（完了にする）", `History Detail answer text must be clean, got ${hdAnswer}`);
  const hdContrast = await measureContrast(page, '[data-testid="history-detail-handling-pill"]');
  assert(hdContrast >= 4.5, `hd-handling-badge dark contrast >= 4.5 (got ${hdContrast.toFixed(2)})`);

  // 8-Bit & Terminal 0px corners on badges/pills
  for (const design of ["eight", "terminal"] as const) {
    await page.evaluate((d) => document.documentElement.setAttribute("data-design", d), design);
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="history-detail-handling-pill"]');
      return !!el && el.getAnimations().length === 0;
    });
    const radius = await hdPill.evaluate((el) => getComputedStyle(el).borderRadius);
    assert.equal(radius, "0px", `${design} hd-handling-badge must be 0px`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-design"));
  await page.locator("#historyDetailClose").click();
  await page.waitForSelector("#historyBackdrop[hidden]", { state: "attached" });

  // 2) Card #2 at 412x915 Dark: ASCII `/` directive (`起こさない / あなた: 内容確認のみ / 戻せる`) parsed & stripped + verb CTA + 0px shift + 8-Bit/Terminal unoccluded!
  await page.setViewportSize({ width: 412, height: 915 });
  await page.locator('#card [data-testid="card-title"]', { hasText: "ASCII スラッシュ短縮カード" }).waitFor();
  const cardFaceText = (await page.locator("#card").textContent()) ?? "";
  assert(!cardFaceText.includes("起こさない"), `raw directive leaked onto card face: ${cardFaceText}`);
  assert.equal((await page.locator('[data-testid="opt-wake-badge"]').first().textContent())?.trim(), "記録のみ");
  assert.equal((await page.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim(), "記録のみ残す");
  const cardTopBefore412 = await page.locator("#card").evaluate((el) => el.getBoundingClientRect().top);
  await page.locator('[data-testid="card-confirm-btn"]').click();
  await page.waitForSelector("#undoToast:not([hidden]) #sendNowBtn");
  await page.waitForTimeout(450);
  await page.locator("#sendNowBtn").click();
  await page.locator("#arenaMsg[data-receipt]").waitFor({ state: "visible" });
  assert.equal((await page.locator("#arenaMsg").textContent())?.trim(), "✓ OpsBot #2 記録のみ");
  await assertReceiptUnoccluded(page, "412x915 Dark JA (no sheet)");
  for (const design of ["eight", "terminal"] as const) {
    await page.evaluate((d) => document.documentElement.setAttribute("data-design", d), design);
    await page.waitForFunction(() => {
      const el = document.getElementById("arenaMsg");
      if (!el) return false;
      void getComputedStyle(el).borderRadius;
      return el.getAnimations().length === 0;
    });
    await assertReceiptUnoccluded(page, `412x915 ${design} JA (no sheet)`);
    assert.equal(await page.locator("#arenaMsg").evaluate((el) => getComputedStyle(el).borderRadius), "0px", `${design} receipt must have 0px corners`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute("data-design"));
  const cardTopAfter412 = await page.locator("#card").evaluate((el) => el.getBoundingClientRect().top);
  assert.equal(Math.round(cardTopAfter412 - cardTopBefore412), 0, `412x915 card vertical shift must be 0px (${cardTopBefore412} -> ${cardTopAfter412})`);
  // Also verify 0px shift AND clean reparenting back to #arena when the receipt auto-hides
  await page.waitForSelector("#arenaMsg[hidden]", { state: "attached", timeout: 6000 });
  assert.equal(await page.locator("#arenaMsg").evaluate((el) => el.parentElement?.id ?? ""), "arena", "hidden receipt must restore back inside #arena");
  const cardTopAfter412Hide = await page.locator("#card").evaluate((el) => el.getBoundingClientRect().top);
  assert.equal(Math.round(cardTopAfter412Hide - cardTopAfter412), 0, `412x915 card shift on receipt hide must be 0px (${cardTopAfter412} -> ${cardTopAfter412Hide})`);
  await page.setViewportSize({ width: 390, height: 844 });

  // 3) Fresh English (en-US) + Light mode context -> zero Japanese in badge, CTA, receipt, or History!
  await ctx.close();
  const enCtx = await browser.newContext({ locale: "en-US", reducedMotion: "reduce", viewport: { width: 390, height: 844 }, hasTouch: true });
  const enPage = await enCtx.newPage();
  enPage.setDefaultTimeout(12_000);
  enPage.on("pageerror", (e) => errors.push(e.message));
  await enPage.addInitScript(() => {
    localStorage.setItem("swipedeck.lang", "en");
  });
  await enPage.goto(origin + "/?mode=light", { waitUntil: "domcontentloaded" });
  await enPage.waitForSelector("body[data-ready]");
  await enPage.locator('#card [data-testid="card-title"]', { hasText: "EN locale record-only check" }).waitFor();

  assert.equal((await enPage.locator('[data-testid="opt-wake-badge"]').first().textContent())?.trim(), "Marks done");
  assert.equal((await enPage.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim(), "Record as done");
  // Plain wake:none option keeps chip "Record only" and verb-driven CTA "Save without reply" (L2 P2-2)
  await enPage.locator("#card .opt").nth(1).click();
  assert.equal((await enPage.locator('[data-testid="opt-wake-badge"]').nth(1).textContent())?.trim(), "Record only");
  assert.equal((await enPage.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim(), "Save without reply");
  await enPage.locator("#card .opt").nth(0).click();
  assert.equal((await enPage.locator('[data-testid="card-confirm-btn"] .cc-label').textContent())?.trim(), "Record as done");
  const badgeContrastLight = await measureContrast(enPage, '[data-testid="opt-wake-badge"]');
  assert(badgeContrastLight >= 4.5, `opt-wake light contrast >= 4.5 (got ${badgeContrastLight.toFixed(2)})`);

  // Desktop 1440x900 Light: confirm 0px vertical card shift AND unoccluded receipt above header.top!
  await enPage.setViewportSize({ width: 1440, height: 900 });
  const deskCardTopBefore = await enPage.locator("#card").evaluate((el) => el.getBoundingClientRect().top);
  await enPage.locator('[data-testid="card-confirm-btn"]').click();
  await enPage.waitForSelector("#undoToast:not([hidden]) #sendNowBtn");
  await enPage.waitForTimeout(450);
  await enPage.locator("#sendNowBtn").click();
  await enPage.locator("#arenaMsg[data-receipt]").waitFor({ state: "visible" });
  const enReceipt = (await enPage.locator("#arenaMsg").textContent())?.trim() ?? "";
  assert.equal(enReceipt, "✓ Recorded ReleaseBot #3 as done");
  assert(!/[\u3040-\u30ff\u4e00-\u9faf]/.test(enReceipt), `Japanese leaked into EN receipt: ${enReceipt}`);
  await assertReceiptUnoccluded(enPage, "1440x900 Light EN (no sheet)");
  for (const design of ["eight", "terminal"] as const) {
    await enPage.evaluate((d) => document.documentElement.setAttribute("data-design", d), design);
    await assertReceiptUnoccluded(enPage, `1440x900 ${design} EN (no sheet)`);
  }
  await enPage.evaluate(() => document.documentElement.removeAttribute("data-design"));
  const deskCardTopAfter = await enPage.locator("#card").evaluate((el) => el.getBoundingClientRect().top);
  assert.equal(Math.round(deskCardTopAfter - deskCardTopBefore), 0, `desktop card shift must be 0px (${deskCardTopBefore} -> ${deskCardTopAfter})`);

  // EN History pills & History Detail contain zero Japanese and zero stray fullwidth CJK ／ (L2 P2-3)
  await enPage.setViewportSize({ width: 390, height: 844 });
  await enPage.locator("#openQueue").click();
  await enPage.waitForSelector("#mobileHistory:visible");
  await enPage.locator("#mobileHistory").click();
  await enPage.waitForSelector("#historyBackdrop:not([hidden])");
  const enHistPill = (await enPage.locator('[data-testid="history-handling-pill"]').first().textContent())?.trim() ?? "";
  assert.equal(enHistPill, "Done · Record only");
  const enHistContrast = await measureContrast(enPage, '[data-testid="history-handling-pill"]');
  assert(enHistContrast >= 4.5, `hist-handling light contrast >= 4.5 (got ${enHistContrast.toFixed(2)})`);
  // The first two answers are from OpsBot, the third from ReleaseBot.
  const counts = [];
  for (const query of ["no-such-bot", "ReleaseBot", "OpsBot"]) {
    await enPage.locator("#historySearch").fill(query);
    await enPage.locator("#historyCount").waitFor();
    counts.push(await enPage.locator("#historyCount").innerText());
  }
  assert.deepEqual(counts, ["0 results", "1 result", "2 results"]);
  console.log("EN history:", counts.join(", "));
  await enPage.locator("#historySearch").clear();
  await enPage.locator(".hist-row-btn").first().click();
  await enPage.waitForSelector("#historyDetailView:not([hidden]) .hd-opt-item");
  const enOptDesc = (await enPage.locator("#historyDetailBody .hd-opt-desc").first().textContent())?.trim() ?? "";
  assert(!enOptDesc.includes("／"), `EN History Detail must not contain fullwidth CJK slash: ${enOptDesc}`);
  assert(enOptDesc.includes(" / "), `EN History Detail must preserve ASCII ' / ' separator: ${enOptDesc}`);

  await enCtx.close();

  // Exercise a crowded rail with real inbox agents and each theme's loaded fonts.
  for (let i = 1; i <= 8; i++) {
    await postAsk({
      agent: `ReviewBot${i}`, title: `Review ${i}`, question: "Ready?",
      options: [{ label: "Yes" }, { label: "No" }], recommended: 0,
    });
  }
  const desktop = { width: 1440, height: 900 };
  for (const locale of ["ja-JP", "en-US"]) {
    const desk = await browser.newPage({ locale, viewport: desktop, reducedMotion: "reduce", serviceWorkers: "block" });
    desk.setDefaultTimeout(12_000);
    desk.on("pageerror", (e) => errors.push(e.message));
    for (const theme of ["dark", "light", "eight", "terminal"]) {
      const retro = theme === "eight" || theme === "terminal";
      await desk.goto(`${origin}/?${retro ? "design" : "mode"}=${theme}`);
      await desk.locator("body[data-ready] #card").waitFor();
      await desk.locator("#ledbar .led[data-bot]").nth(7).waitFor();
      await desk.locator("#desktopHistory").waitFor();
      await desk.waitForFunction(() => document.fonts.ready.then(() => true));
      assert.equal(await desk.locator("html").getAttribute("lang"), locale.slice(0, 2));
      assert.equal(await desk.locator("html").getAttribute(retro ? "data-design" : "data-mode"), theme);
      const gap = await desk.evaluate(() => document.getElementById("desktopHistory")!.getBoundingClientRect().left
        - document.getElementById("ledbar")!.getBoundingClientRect().right);
      const label = `${locale} ${theme}`;
      console.log(`${label} desktop history gap: ${gap}px`);
      assert(gap >= 12, `${label}: only ${gap}px between bot rail and history`);
      if (retro) {
        for (const viewport of [desktop, { width: 360, height: 740 }]) {
          await desk.setViewportSize(viewport);
          const radius = await desk.locator("#card").evaluate(el => getComputedStyle(el).borderRadius);
          console.log(`${label} ${viewport.width}px card radius: ${radius}`);
          assert.equal(radius, theme === "eight" ? "2px" : "7px", `${label} ${viewport.width}px radius: ${radius}`);
        }
        await desk.setViewportSize(desktop);
      }
    }
    await desk.close();
  }
  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("; ")}`);
  console.log("PASS u13-phase1.e2e.ts: JA/EN receipts unoccluded above header.top, badges suppressed on note, verb CTAs, ASCII / preserved, History pills, contrast >= 4.5, 0px card shift");
  await ctx.close();
} finally {
  await browser.close();
  server.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
