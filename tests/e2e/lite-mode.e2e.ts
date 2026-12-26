// Real inbox and touch gestures, isolated from the owner's deck. Optional PNGs go outside the repo.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { contrastRatio } from "../../src/shared/color-engine";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome")].find((p): p is string => !!p && existsSync(p));
const dir = mkdtempSync(join(tmpdir(), "swipedeck-lite-"));
process.env.SWIPEDECK_DATA_DIR = dir;
const token = crypto.randomUUID();
const { server } = startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", liveEnabled: true, inboxToken: token, questionGateEnabled: false,
  inboxStorePath: null, historyStorePath: null, lexiconPath: join(dir, "LEXICON.md"),
  botAvatars: new BotAvatars({ botsDir: dir, assetsDir: dir }), log: () => {},
  runner: async () => { throw Error("Unexpected CLI call"); },
});
const base = server.url.origin;
Object.assign(process.env, { SWIPEDECK_PORT: String(server.port), SWIPEDECK_URL: base });
const normal = {
  title: "通知設定の見直し", agent: "Forge", question: "連続して回答したときの通知をまとめますか？",
  stopped: "次の更新に入れる通知設定が未定です", reassurance: "いつでも元に戻せます",
  before: "回答のたびに通知", after: "連続した回答はまとめて通知", context: "https://example.org/updates",
  options: [
    { label: "まとめて通知する", effect: "通知が一度で済みます", reversible: true },
    { label: "今のままにする", effect: "一件ずつ届きます" },
    { label: "週末だけまとめる", effect: "平日は変わりません" },
    { label: "あとで決める", effect: "明日もう一度確認します" },
  ], recommended: 0,
};
const comparisonOnly = {
  title: "配信時刻", agent: "Forge", question: "配信を朝に変更しますか？",
  before: "毎日午後6時", after: "毎日午前8時", options: [{ label: "朝に変更する" }, { label: "夕方のままにする" }],
};
const risk = {
  title: "古い下書きの整理", agent: "Editor", question: "先月の下書きを削除しますか？",
  stopped: "整理を保留しています", reassurance: "今月の下書きは残ります",
  options: [{ label: "残す", effect: "すべて残ります", reversible: true },
    { label: "削除する", effect: "先月分を削除します", reversible: false, why: "控えがないため復元できません" }],
  recommended: 0, timeoutSeconds: 3600, onTimeout: "recommended",
};
async function seed(body: object) {
  const response = await fetch(base + "/api/inbox/asks", { method: "POST", body: JSON.stringify(body),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" } });
  assert.equal(response.status, 201, await response.text());
}
const phone = { width: 412, height: 915 };
const toggle = "#settingsLite", details = "#card .lite-details", confirm = "#card [data-hold-confirm]";
const errors: string[] = [];
function setup(page: Page) {
  page.setDefaultTimeout(10_000);
  page.on("pageerror", e => errors.push(e.message));
}
async function shot(page: Page, name: string) {
  if (process.env.SWIPEDECK_LITE_SHOTS) await page.screenshot({
    path: join(process.env.SWIPEDECK_LITE_SHOTS, name + ".png"), animations: "disabled",
  });
}
async function contrast(page: Page, selector: string) {
  const { fg, bg } = await page.locator(selector).evaluate(el => {
    // Let the browser composite translucent surfaces and CSS color-mix().
    const ctx = document.createElement("canvas").getContext("2d")!;
    const layers: string[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
    const paint = (color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    };
    const pixel = () => "#" + Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), v => v.toString(16).padStart(2, "0")).join("");
    layers.forEach(paint);
    const bg = pixel();
    paint(getComputedStyle(el).color);
    return { fg: pixel(), bg };
  });
  const ratio = contrastRatio(fg, bg);
  assert(ratio >= 4.5, selector + " contrast " + ratio);
  return ratio;
}
async function layout(page: Page, control: string) {
  assert.equal(await page.locator(control).evaluate(el => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color")), "rgba(0, 0, 0, 0)");
  assert.deepEqual(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll<HTMLElement>(
    "#card, .card-scroll, .lite-details, #settingsLite, #settingsSheet, #origBody"
  )].filter(el => el.scrollWidth > el.clientWidth).map(el => el.id || el.className)), []);
}
async function switchMode(page: Page, on: boolean, name?: string) {
  await page.tap("#openSettings");
  assert.equal(await page.getAttribute(toggle, "aria-checked"), String(!on));
  await page.locator(toggle).evaluate(el => el.scrollIntoView({ block: "center" }));
  await page.tap(toggle);
  assert.equal(await page.getAttribute(toggle, "aria-checked"), String(on));
  await layout(page, toggle);
  await contrast(page, "#liteHint");
  if (name) await shot(page, name);
  await page.tap("#settingsClose");
}
async function folded(page: Page) {
  await page.waitForSelector(details + '[aria-expanded="false"]');
  assert.equal(await page.locator("#card .cmp").count(), 0);
  assert.equal(await page.locator("#card :is(.l1-row,.card-links,.cmp,.choice-impact,.opt-details,.opt-compact):visible").count(), 0);
  await layout(page, details);
}
async function checkComparison(page: Page, card: typeof normal | typeof comparisonOnly) {
  await page.locator("#card .card-title", { hasText: card.title }).waitFor();
  for (const viewport of [{ width: 844, height: 390 }, { width: 812, height: 375 }, phone]) {
    await page.setViewportSize(viewport);
    const landscape = viewport.width > viewport.height;
    await page.locator("#card .split-question").waitFor({ state: landscape ? "visible" : "detached" });
    await folded(page);
    await page.tap(details);
    await page.waitForSelector(details + '[aria-expanded="true"]');
    const panel = page.locator(landscape ? "#card .split-question > .cmp" : "#card .card-scroll > .cmp");
    await panel.waitFor();
    const text = await panel.innerText();
    assert(text.includes(card.before) && text.includes(card.after));
    await layout(page, details);
    if (viewport.width === 812) {
      await page.setViewportSize(phone);
      await page.locator("#card .split-question").waitFor({ state: "detached" });
      await page.waitForSelector(details + '[aria-expanded="true"]');
      await page.locator("#card .card-scroll > .cmp").waitFor();
      await page.setViewportSize(viewport);
      await page.locator("#card .split-question > .cmp").waitFor();
      await page.waitForSelector(details + '[aria-expanded="true"]');
    }
    await page.tap(details);
    await folded(page);
    console.log("PASS comparison toggle", card.title, viewport);
  }
}
async function swipe(page: Page, dx: number, dy: number) {
  const box = (await page.locator(details).boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i <= 6; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart",
      touchPoints: [{ x: box.x + box.width / 2 + dx * i / 6, y: box.y + box.height / 2 + dy * i / 6 }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await page.waitForSelector("#undoToast:not([hidden])");
  await page.tap("[data-testid=undo-btn]");
  await page.waitForSelector("#card .card-title", { state: "visible" });
  await page.locator("#card .card-title", { hasText: normal.title }).waitFor();
  await folded(page);
}
const browser = await chromium.launch({ executablePath });
try {
  await seed(normal);
  await seed(risk);
  await seed(comparisonOnly);
  const mobile = await browser.newPage({ locale: "ja", viewport: phone, hasTouch: true, isMobile: true, reducedMotion: "reduce", serviceWorkers: "block" });
  setup(mobile);
  await mobile.goto(base);
  await mobile.waitForSelector("#card .choice-impact");
  await switchMode(mobile, true);
  await checkComparison(mobile, normal);
  await mobile.tap("#card [data-act=next-card]");
  await mobile.waitForSelector("#card .risk-band");
  await mobile.tap("#card [data-act=next-card]");
  await checkComparison(mobile, comparisonOnly);
  await mobile.close();
  for (const locale of ["ja", "en"]) {
    const page = await browser.newPage({ locale, viewport: phone, hasTouch: true, isMobile: true, reducedMotion: "reduce", serviceWorkers: "block" });
    setup(page);
    for (const theme of ["dark", "light", "eight", "terminal"]) {
      const retro = theme === "eight" || theme === "terminal";
      const name = locale + "-" + theme;
      const capture = name === "ja-dark";
      await page.goto(base + "/?" + (retro ? "design" : "mode") + "=" + theme);
      await page.waitForSelector("#card .choice-impact");
      assert.equal(await page.getAttribute("html", retro ? "data-design" : "data-mode"), theme);
      assert.equal(await page.locator(details).count(), 0);
      assert.equal(await page.locator("#card .l1-row:visible").count(), 2);
      const height = () => page.locator("#card").evaluate(el => el.getBoundingClientRect().height);
      const standard = await height();
      if (capture) await shot(page, "standard");
      await switchMode(page, true, capture || name === "en-terminal" ? "settings-" + name : undefined);
      await folded(page);
      if (capture) await page.reload();
      await folded(page);
      assert.equal(await page.innerText(details), locale === "ja" ? "補足を表示" : "Show details");
      const lite = await height();
      const ratio = await contrast(page, details);
      assert(lite < standard, name + " should shorten the card content");
      if (retro) {
        assert.equal(await page.locator("#card").evaluate(el => getComputedStyle(el).borderRadius), theme === "eight" ? "2px" : "7px");
        assert.equal(await page.locator(details).evaluate(el => getComputedStyle(el).borderRadius), "0px");
      }
      if (capture || locale === "en") await shot(page, "lite-" + name);
      await page.tap("#card [data-act=original]");
      const original = await page.innerText("#origBody");
      for (const text of [normal.stopped, normal.reassurance, normal.before, normal.after, ...normal.options.map(o => o.effect)]) assert(original.includes(text), text);
      assert(await page.locator('#origBody a[href="https://example.org/updates"]').count());
      if (capture) await shot(page, "original");
      await page.tap("#origClose");
      await page.tap(details);
      for (const selector of [".stopped", ".reassure", ".card-links", ".cmp", ".opt-details"]) assert(await page.locator("#card " + selector).first().isVisible(), selector);
      await layout(page, details);
      if (capture) await shot(page, "expanded");
      await page.tap("#card [data-testid=opt-left]");
      assert.equal(await page.getAttribute("#card [data-testid=opt-left]", "aria-selected"), "true");
      assert.equal(await page.getAttribute(details, "aria-expanded"), "true");
      await page.tap("#card [data-act=next-card]");
      await folded(page);
      await page.waitForSelector("#card.risk-hard .risk-band");
      assert(await page.locator("#card").evaluate(el => {
        const [r, g, b] = getComputedStyle(el).borderTopColor.match(/[0-9]+/g)!.map(Number);
        return r! > g! && r! > b!;
      }), "irreversible card has a red border");
      await contrast(page, "#card .risk-band");
      assert.equal(await page.innerText("#card .opt-why-text"), risk.options[1]!.why!);
      await page.waitForSelector('#card .timeout-line[data-action=recommended] [role=timer]');
      await page.tap("#card .opt:has(.opt-why)");
      assert.equal(await page.getAttribute(confirm, "data-confirm-mode"), "direct-hold");
      if (capture) await shot(page, "risk-timer");
      await page.tap(details);
      assert(await page.isVisible("#card .opt-why"));
      assert(await page.isVisible("#card .timeout-line [role=timer]"));
      await page.tap("#card [data-act=prev-card]");
      await folded(page);
      if (capture) {
        for (const [dx, dy] of [[165, 0], [-165, 0], [0, -165], [0, 165]] as const) await swipe(page, dx, dy);
        await page.tap("#card [data-testid=opts-multi-toggle]");
        await folded(page);
        await page.tap(details);
        assert(await page.isVisible("#card .multi .opt-details >> nth=0"));
        await page.tap("#card [data-testid=opts-multi-toggle]");
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForSelector("#desktopHistory");
      const gap = await page.evaluate(() => document.getElementById("desktopHistory")!.getBoundingClientRect().left -
        document.getElementById("ledbar")!.getBoundingClientRect().right);
      assert(gap >= 33, name + " gap " + gap);
      await page.setViewportSize(phone);
      await switchMode(page, false);
      if (capture) await page.reload();
      await page.waitForSelector("#card .choice-impact");
      console.log("PASS", name, { standard, lite, gap, ratio });
    }
    await page.close();
  }
  const page = await browser.newPage({ locale: "ja", viewport: phone, hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block" });
  setup(page);
  await page.addInitScript(() => {
    for (const method of ["getItem", "setItem"] as const) {
      const original = Storage.prototype[method];
      Object.defineProperty(Storage.prototype, method, { value(this: Storage, ...args: string[]) {
        if (args[0] === "swipedeck.v2.prefs") throw new DOMException("Blocked", "SecurityError");
        return Reflect.apply(original, this, args);
      } });
    }
  });
  await page.goto(base);
  await page.waitForSelector("#card .choice-impact");
  await switchMode(page, true);
  await folded(page);
  await page.tap("#card [data-act=next-card]");
  await page.tap("#card .opt:has(.opt-why)");
  await page.tap(confirm);
  assert(await page.isVisible("#card .opt-why"));
  await page.locator(confirm).click({ delay: 900 });
  await page.waitForSelector("#undoToast:not([hidden])");
  assert.deepEqual(errors, []);
  console.log("PASS storage exceptions and hold");
} finally {
  await browser.close();
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
}
