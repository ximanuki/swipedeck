// #446 E2E: Verifies the card utility row swap (複数選択 on the left, 原文 on the right)
// across link-rich & linkless cards, light/dark modes, multi-select ON/OFF, keyboard Tab order,
// >=44px real hit targets, transparent tap highlights, phone<->desktop resize, and all 15 themes.
// Synthetic data only.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { designs } from "../../src/client/surfaces";

const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  historyStorePath: null,
  inboxStorePath: null,
  inboxToken: randomUUID() + randomUUID(),
  lexiconPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  mediaPolicy: { roots: [], denied: [] },
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("mock: no Orca");
  },
  log: () => {},
} as any);

app.inbox!.create({
  title: "見積もりの設問",
  agent: "Lumen",
  session: "見積もり整理",
  question: "見積もりの8問、今このフォームで答えますか？",
  body: "見積もりの前提を8問にまとめました。",
  links: [{ url: "https://studio-mac.example-tail.ts.net:8877/estimate-form/index.html", title: "" }],
  options: [{ label: "今すぐ答える" }, { label: "あとで答える" }],
} as any);

app.inbox!.create({
  title: "差し替え画像の案",
  agent: "Lumen",
  session: "告知ページ",
  question: "告知ページの差し替え画像、B案で進めてよいですか？",
  body: "告知ページの差し替え画像をA・B・Cの3案で作りました。おすすめはBです。",
  options: [{ label: "B案で進める" }, { label: "A案にする" }, { label: "C案にする" }],
} as any);

const origin = server.url.origin;
const chrome = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!chrome) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

async function openPage(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  path: string,
  viewport = { width: 412, height: 915 },
  prefs?: Record<string, unknown>,
): Promise<Page> {
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: 2,
    isMobile: viewport.width < 900,
    hasTouch: viewport.width < 900,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  if (prefs) {
    await page.addInitScript((v) => localStorage.setItem("swipedeck.v2.prefs", JSON.stringify(v)), prefs);
  }
  await page.goto(origin + path, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready] #card:visible");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  return page;
}

async function showCard(page: Page, hasLink: boolean): Promise<void> {
  const check = async () => (await page.locator("#card .card-links, #card .card-link-pill").count()) > 0;
  if ((await check()) !== hasLink) {
    await page.locator("#card [data-act=next-card]").first().click();
    await page.waitForTimeout(250);
  }
  assert.equal(await check(), hasLink, `expected card with hasLink=${hasLink}`);
}

async function assertSwappedRow(page: Page, label: string, expectLink: boolean): Promise<void> {
  const m = await page.evaluate(() => {
    const orig = document.querySelector<HTMLElement>('#card [data-testid="card-original-btn"]')!;
    const multi = document.querySelector<HTMLElement>('#card [data-testid="opts-multi-toggle"]')!;
    const opt = document.querySelector<HTMLElement>("#card .opt")!;
    const link = document.querySelector<HTMLElement>("#card .card-link-pill");
    const or = orig.getBoundingClientRect();
    const mr = multi.getBoundingClientRect();
    const optR = opt.getBoundingClientRect();
    const lr = link?.getBoundingClientRect() ?? null;

    const spanHit = (el: HTMLElement, r: DOMRect) => {
      const x = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = (y: number) => el.contains(document.elementFromPoint(x, y));
      let top = cy;
      let bottom = cy;
      while (top > cy - 60 && hit(top - 0.5)) top -= 0.5;
      while (bottom < cy + 60 && hit(bottom + 0.5)) bottom += 0.5;
      return {
        center: hit(cy),
        span: Math.round((bottom - top) * 10) / 10,
      };
    };

    const origSpan = spanHit(orig, or);
    const multiSpan = spanHit(multi, mr);
    const origAfterH = parseFloat(getComputedStyle(orig, "::after").height);
    const multiBeforeH = parseFloat(getComputedStyle(multi, "::before").height);
    const origCs = getComputedStyle(orig);
    const multiCs = getComputedStyle(multi);
    const pickStyle = (cs: CSSStyleDeclaration) => ({
      backgroundColor: cs.backgroundColor,
      borderTopColor: cs.borderTopColor,
      borderTopWidth: cs.borderTopWidth,
      borderRadius: cs.borderRadius,
      cornerShape: cs.getPropertyValue("corner-shape").trim(),
      fontWeight: cs.fontWeight,
      fontSize: cs.fontSize,
      height: cs.height,
      color: cs.color,
      paddingLeft: cs.paddingLeft,
      paddingRight: cs.paddingRight,
      columnGap: cs.columnGap,
      boxShadow: cs.boxShadow,
    });
    const acts = [...document.querySelectorAll<HTMLElement>("#card .decision-tools button")].map((b) => b.dataset.act ?? "");

    return {
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      design: document.documentElement.getAttribute("data-design") ?? "standard",
      hasLink: !!lr,
      belowLink: !lr || (mr.top >= lr.bottom - 1 && or.top >= lr.bottom - 1),
      aboveOpts: mr.bottom <= optR.top + 1 && or.bottom <= optR.top + 1,
      multiLeft: Math.round(mr.left * 10) / 10,
      multiRight: Math.round(mr.right * 10) / 10,
      origLeft: Math.round(or.left * 10) / 10,
      origRight: Math.round(or.right * 10) / 10,
      optLeft: Math.round(optR.left * 10) / 10,
      optRight: Math.round(optR.right * 10) / 10,
      origH: Math.round(or.height * 10) / 10,
      multiH: Math.round(mr.height * 10) / 10,
      origAfterH: Math.round(origAfterH * 10) / 10,
      multiBeforeH: Math.round(multiBeforeH * 10) / 10,
      origHitCenter: origSpan.center,
      origHitSpan: origSpan.span,
      multiHitCenter: multiSpan.center,
      multiHitSpan: multiSpan.span,
      midYDiff: Math.round(Math.abs((or.top + or.bottom) / 2 - (mr.top + mr.bottom) / 2) * 10) / 10,
      horizGap: Math.round((or.left - mr.right) * 10) / 10,
      origTap: origCs.getPropertyValue("-webkit-tap-highlight-color"),
      multiTap: multiCs.getPropertyValue("-webkit-tap-highlight-color"),
      origStyle: pickStyle(origCs),
      multiStyle: pickStyle(multiCs),
      acts,
    };
  });

  assert(!m.overflow, `${label}: horizontal overflow`);
  assert.equal(m.hasLink, expectLink, `${label}: link presence mismatch`);
  assert(m.belowLink, `${label}: utility row must stay below link pill (${JSON.stringify(m)})`);
  assert(m.aboveOpts, `${label}: utility row must stay above options (${JSON.stringify(m)})`);
  assert(Math.abs(m.multiLeft - m.optLeft) <= 1.5, `${label}: 複数選択 left=${m.multiLeft} vs opt left=${m.optLeft}`);
  assert(Math.abs(m.origRight - m.optRight) <= 1.5, `${label}: 原文 right=${m.origRight} vs opt right=${m.optRight}`);
  assert(m.horizGap >= 30, `${label}: 複数選択 must be left of 原文 with >=30px gap (got ${m.horizGap})`);
  assert(m.midYDiff <= 2, `${label}: buttons must sit on one horizontal row (diff=${m.midYDiff})`);
  assert.equal(m.origH, 26, `${label}: 原文 visible height=${m.origH}`);
  assert.equal(m.multiH, 26, `${label}: 複数選択 visible height=${m.multiH}`);
  assert(m.origAfterH >= 44 && m.origHitCenter && m.origHitSpan >= 44, `${label}: 原文 hit target <44px (${JSON.stringify(m)})`);
  assert(m.multiBeforeH >= 44 && m.multiHitCenter && m.multiHitSpan >= 44, `${label}: 複数選択 hit target <44px (${JSON.stringify(m)})`);
  assert.equal(m.origTap, "rgba(0, 0, 0, 0)", `${label}: 原文 tap highlight must be transparent`);
  assert.equal(m.multiTap, "rgba(0, 0, 0, 0)", `${label}: 複数選択 tap highlight must be transparent`);
  // Strict frame parity between 原文 and 複数選択 (OFF state)
  assert.equal(m.origStyle.backgroundColor, "rgba(0, 0, 0, 0)", `${label}: 原文 background must be transparent`);
  assert.equal(m.multiStyle.backgroundColor, "rgba(0, 0, 0, 0)", `${label}: 複数選択 background must be transparent`);
  assert.equal(m.origStyle.backgroundColor, m.multiStyle.backgroundColor, `${label}: backgroundColor mismatch`);
  assert.equal(m.origStyle.borderTopColor, m.multiStyle.borderTopColor, `${label}: borderTopColor mismatch`);
  assert.equal(m.origStyle.borderTopWidth, m.multiStyle.borderTopWidth, `${label}: borderTopWidth mismatch`);
  assert.equal(m.origStyle.borderTopWidth, "1px", `${label}: borderTopWidth must be 1px`);
  assert.equal(m.origStyle.borderRadius, m.multiStyle.borderRadius, `${label}: borderRadius mismatch`);
  if (m.design === "eight" || m.design === "terminal") {
    assert.equal(m.origStyle.borderRadius, "0px", `${label}: ${m.design} borderRadius must be 0px`);
  }
  assert.equal(m.origStyle.cornerShape, m.multiStyle.cornerShape, `${label}: cornerShape mismatch`);
  assert.equal(m.origStyle.fontWeight, m.multiStyle.fontWeight, `${label}: fontWeight mismatch`);
  assert.equal(m.origStyle.fontWeight, "580", `${label}: fontWeight must be 580`);
  assert.equal(m.origStyle.fontSize, m.multiStyle.fontSize, `${label}: fontSize mismatch`);
  assert.equal(m.origStyle.height, m.multiStyle.height, `${label}: computed height mismatch`);
  assert.equal(m.origStyle.height, "26px", `${label}: computed height must be 26px`);
  assert.equal(m.origStyle.color, m.multiStyle.color, `${label}: text color mismatch`);
  assert.equal(m.origStyle.paddingLeft, m.multiStyle.paddingLeft, `${label}: paddingLeft mismatch`);
  assert.equal(m.origStyle.paddingRight, m.multiStyle.paddingRight, `${label}: paddingRight mismatch`);
  assert.equal(m.origStyle.columnGap, m.multiStyle.columnGap, `${label}: columnGap mismatch`);
  assert.equal(m.origStyle.boxShadow, "none", `${label}: 原文 boxShadow must be none`);
  assert.equal(m.multiStyle.boxShadow, "none", `${label}: 複数選択 boxShadow must be none`);
  assert.deepEqual(m.acts, ["toggle-multi", "original"], `${label}: DOM/tab order must be [toggle-multi, original]`);
}

let cases = 0;
const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  // 1. Standard cobalt dark & light at 412px + multi-select ON + real Tab key navigation
  for (const mode of ["dark", "light"] as const) {
    const page = await openPage(browser, "/", { width: 412, height: 915 }, { scheme: "cobalt", mode });
    for (const hasLink of [true, false]) {
      await showCard(page, hasLink);
      const tag = `cobalt/${mode}/${hasLink ? "link" : "nolink"}/412px`;
      await assertSwappedRow(page, tag, hasLink);
      cases++;

      // Keyboard Tab from 複数選択 lands directly on 原文
      await page.locator('#card [data-testid="opts-multi-toggle"]').focus();
      await page.keyboard.press("Tab");
      const activeTestId = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
      assert.equal(activeTestId, "card-original-btn", `${tag}: Tab from 複数選択 must focus 原文`);

      // Multi-select ON: 複数選択 left, badge middle, 原文 right, and .is-on preserves distinct selected style
      await page.locator('#card [data-testid="opts-multi-toggle"]').click();
      await page.waitForTimeout(100);
      const multiState = await page.evaluate(() => {
        const multiEl = document.querySelector<HTMLElement>('#card [data-testid="opts-multi-toggle"]')!;
        const multi = multiEl.getBoundingClientRect();
        const badge = document.querySelector<HTMLElement>('#card [data-testid="opts-multi-badge"]')!.getBoundingClientRect();
        const orig = document.querySelector<HTMLElement>('#card [data-testid="card-original-btn"]')!.getBoundingClientRect();
        const multiCs = getComputedStyle(multiEl);
        return {
          multiRight: Math.round(multi.right * 10) / 10,
          badgeLeft: Math.round(badge.left * 10) / 10,
          badgeRight: Math.round(badge.right * 10) / 10,
          origLeft: Math.round(orig.left * 10) / 10,
          onBg: multiCs.backgroundColor,
          onWeight: multiCs.fontWeight,
          sameRow:
            Math.abs((multi.top + multi.bottom) / 2 - (badge.top + badge.bottom) / 2) <= 2 &&
            Math.abs((multi.top + multi.bottom) / 2 - (orig.top + orig.bottom) / 2) <= 2,
        };
      });
      assert(multiState.sameRow, `${tag}/multi: all controls on one row (${JSON.stringify(multiState)})`);
      assert(multiState.multiRight <= multiState.badgeLeft + 1, `${tag}/multi: badge right of multi (${JSON.stringify(multiState)})`);
      assert(multiState.badgeRight <= multiState.origLeft + 1, `${tag}/multi: badge left of orig (${JSON.stringify(multiState)})`);
      assert.notEqual(multiState.onBg, "rgba(0, 0, 0, 0)", `${tag}/multi: .opts-multi-pill.is-on must keep selected background`);
      assert.equal(multiState.onWeight, "680", `${tag}/multi: .opts-multi-pill.is-on must keep selected fontWeight`);
      await page.locator('#card [data-testid="opts-multi-toggle"]').click();
      await page.waitForTimeout(100);
    }

    // Desktop <-> phone viewport resize round-trip
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
    const inHead = await page.locator('#card .head-actions [data-act="original"]').count();
    assert.equal(inHead, 1, `cobalt/${mode}: desktop keeps 原文 in .head-actions`);
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(150);
    await assertSwappedRow(page, `cobalt/${mode}/resized-360px`, false);
    cases++;
    await page.close();
  }

  // 2. All 15 themes (14 designs + Standard) × link & nolink at 393px
  for (const design of designs) {
    const page = await openPage(browser, `/?theme=${design.id}`, { width: 393, height: 852 });
    for (const hasLink of [true, false]) {
      await showCard(page, hasLink);
      await assertSwappedRow(page, `${design.id}/${hasLink ? "link" : "nolink"}/393px`, hasLink);
      cases++;
    }
    await page.close();
  }

  console.log(`utility-row-swap.e2e: PASS (${cases} cases verified across all 15 themes, dark/light, link/nolink, Tab order, multi-select, and resize)`);
} finally {
  await browser.close();
  server.stop(true);
}
