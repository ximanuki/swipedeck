// Isolated Playwright regression. Both executable paths point to local fixtures.
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { runBounded } from "../../src/server/actions";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy } from "../../src/server/security";
import type { WhitelistedAction } from "../../src/shared/types";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME");
const dir = mkdtempSync(join(tmpdir(), "sd-action-ui-"));
const log = join(dir, "invocations");
writeFileSync(log, "");
const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
const token = crypto.randomUUID();
const sha = "a".repeat(40);
const fixture = [
  "#!/usr/bin/env bun",
  'import { appendFileSync } from "node:fs";',
  'const args = process.argv.slice(2);',
  'appendFileSync(process.env.ACTION_TEST_LOG, JSON.stringify(args) + "\\n");',
  'if (args[2] === "show") console.log(JSON.stringify({ok:true,result:{item:{number:12,version:8,status:"needs-you",links:[]}}}));',
  'else if (args[1] === "view") console.log(JSON.stringify({state:"OPEN",isDraft:false,headRefOid:"b".repeat(40),mergeable:"MERGEABLE",mergeStateStatus:"CLEAN",reviewDecision:"APPROVED",statusCheckRollup:[]}));',
  'else if (args[2] !== "done") process.exit(80);',
].join("\n");
for (const name of ["orca", "gh"]) writeFileSync(join(dir, name), fixture, { mode: 0o700 });
Object.assign(process.env, {
  PATH: dir + ":" + process.env.PATH, SWIPEDECK_ORCA_BIN: join(dir, "orca"), ACTION_TEST_LOG: log,
  SWIPEDECK_DATA_DIR: dir, SWIPEDECK_ACTION_ALLOWED_REPOS: "acme/widget", SWIPEDECK_ACTION_PRESETS_PATH: join(dir, "absent"),
});
for (const key of Object.keys(process.env)) {
  if (/^SWIPEDECK_(LEXICON_SYNC_|CLARIFY_CAPTURE_|WIKI_WAKARAN_|WIKI_CLI_NAME$)/.test(key)) delete process.env[key];
}
const shim = (name: "orca" | "gh") => (args: string[]) => runBounded([join(dir, name), ...args], 5000);
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, liveEnabled: true, providers: "inbox", demoMode: false,
  actionRunners: { orca: shim("orca"), gh: shim("gh") },
  publicUrl: null, demoShareEnabled: false, inboxToken: token, questionGateEnabled: false,
  inboxStorePath: join(dir, "inbox.json"), metricsPath: join(dir, "metrics-events.jsonl"),
  historyStorePath: join(dir, "history.json"), lexiconPath: join(dir, "lexicon.md"), chatReadStatePath: null,
  allowedHosts: buildAllowedHosts(""), mediaPolicy: buildMediaPolicy({ roots: [dir] }),
  botAvatars: new BotAvatars({ botsDir: dir, assetsDir: dir }), log: () => {},
});
const origin = server.url.origin;
process.env.SWIPEDECK_PORT = String(server.port);
process.env.SWIPEDECK_URL = origin;
const done = { id: "item_done", itemId: 12, expectedVersion: 8 } as const;
const stale = { ...done, expectedVersion: 7 };
const merge = { id: "gh_pr_merge", repo: "acme/widget", prNumber: 23, expectedHeadSha: sha } as const;
const errors: string[] = [];
const badge = "#card .is-selected .opt-wake";
const button = '#card [data-testid="card-confirm-btn"]';
const cta = button + " .cc-label";
const receipt = "#arenaMsg[data-receipt]";
const raw = /item_done|action:|gh_pr_merge|preset_runbook|wake:none|AI起床なし|version_mismatch|fallback_preflight/;
async function postAsk(title: string, body: object) {
  const res = await fetch(origin + "/api/inbox/asks", {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ title, agent: "Studio", ...body }),
  });
  assert.equal(res.status, 201);
  return (await res.json() as { id: string }).id;
}
async function seed(title: string, action: WhitelistedAction = done) {
  return postAsk(title, { question: "Is the work ready?", recommended: 0,
    options: [{ label: "Approve", action }, { label: "Keep a record", detail: "Effect: Log / action:record_only ／ Reversible" }] });
}
async function checkPage(page: Page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, "horizontal overflow");
  assert.doesNotMatch(await page.locator("body").innerText(), raw);
  assert.deepEqual(errors, []);
}
async function contrast(page: Page, selector: string): Promise<number> {
  return page.locator(selector).first().evaluate(el => {
    const color = (value: string) => {
      const parts = value.match(/[\d.]+/g)!.map(Number);
      const scale = value.startsWith("color(") ? 255 : 1;
      return [parts[0]! * scale, parts[1]! * scale, parts[2]! * scale, parts[3] ?? 1];
    };
    const blend = (fg: number[], bg: number[]) => fg.slice(0, 3).map((c, i) => c * fg[3]! + (1 - fg[3]!) * bg[i]!);
    const layers: number[][] = [];
    for (let node: Element | null = el; node; node = node.parentElement) layers.unshift(color(getComputedStyle(node).backgroundColor));
    const bg = layers.reduce((bg, layer) => blend(layer, bg), [0, 0, 0]);
    const lum = (rgb: number[]) => rgb.reduce((sum, c, i) => {
      const v = c / 255;
      return sum + [0.2126, 0.7152, 0.0722][i]! * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    }, 0);
    const l1 = lum(blend(color(getComputedStyle(el).color), bg)), l2 = lum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  });
}
async function checkContrast(page: Page, selector: string) {
  const ratio = await contrast(page, selector);
  assert(ratio >= 4.5, selector + " contrast " + ratio);
  return ratio;
}
async function send(page: Page, expected: string, before: number, square: boolean) {
  await page.locator("#undoToast:not([hidden]) #sendNowBtn").waitFor();
  await page.waitForFunction(() => !document.querySelector("#card")!.getAnimations().length);
  await page.locator("#sendNowBtn").click();
  const msg = page.locator(receipt);
  await msg.waitFor();
  assert.equal((await msg.innerText()).trim(), expected);
  const probe = await msg.evaluate(el => {
    const box = el.getBoundingClientRect();
    const text = el.querySelector(".msg-text")!;
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const style = getComputedStyle(el);
    return {
      front: el.parentElement === document.body && el.contains(hit),
      background: style.backgroundColor, radius: style.borderRadius, opacity: style.opacity,
      lines: text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight),
      clipped: text.scrollWidth > text.clientWidth, top: document.querySelector("#card")!.getBoundingClientRect().top,
    };
  });
  assert(probe.front && probe.opacity === "1" && !probe.background.includes("rgba(") && !probe.background.includes(" / "), JSON.stringify(probe));
  assert(probe.lines <= 1.05 && !probe.clipped, JSON.stringify(probe));
  assert.equal(Math.round(probe.top - before), 0, JSON.stringify(probe));
  if (square) assert.equal(probe.radius, "0px");
  await checkContrast(page, receipt);
  await checkPage(page);
  await msg.click();
  assert.equal(await top(page), probe.top, "dismissing receipt moved the current card");
}
const top = (page: Page) => page.locator("#card").evaluate(el => el.getBoundingClientRect().top);
async function waitForTitle(page: Page, title: string) {
  await page.locator('#card [data-testid="card-title"]', { hasText: title }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  // The card arrives from a little below: its place is measured once it has settled.
  await page.waitForFunction(() => !document.querySelector("#card")!.getAnimations().length);
}
async function verifyHistory(page: Page, desktop: boolean, ja: boolean) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  if (desktop) await page.click("#desktopHistory");
  else { await page.click("#openQueue"); await page.click("#mobileHistory"); }
  const rows = page.locator("#historyList .hist-row-btn");
  await rows.first().waitFor();
  for (const index of [0, 1]) {
    const row = rows.nth(index);
    const expected = index === 0 ? (ja ? "AI引き継ぎ" : "Handed off") : (ja ? "自動実行" : "Auto-executed");
    assert.equal(await row.locator(".hist-handling").textContent(), expected);
    await checkContrast(page, ".hist-handling");
    await row.click();
    await page.waitForSelector("#historyDetailView:not([hidden]) .hd-opt-item");
    assert.equal(await page.locator(".hd-handling-badge").textContent(), expected);
    const line = await page.locator('[data-testid="history-detail-action"]').innerText();
    assert.equal(line, index === 0 ? fallback(ja) : success(ja));
    await checkContrast(page, ".hd-handling-badge");
    await checkPage(page);
    await page.click("#historyDetailBack");
  }
}
const success = (ja: boolean) => ja ? "✓ 完了にしました" : "✓ Marked complete";
const fallback = (ja: boolean) => ja ? "前提が変わったため AI へ引き継ぎました" : "Conditions changed — handed off to AI";

async function checkAnswerChanges(page: Page, ja: boolean) {
  const initial = calls().length;
  const options = [{ label: "Merge", action: merge }, { label: "Review" }];
  const record = { prompt: "Log this?", options: [{ label: "Save", action: { id: "record_only" } }, { label: "Discuss" }] };
  const multi = await postAsk("Both options", { question: "Select options", multi: true, options });
  const sequence = await postAsk("Two decisions", { questions: [{ prompt: "Ready?", options }, record] });
  const edited = await postAsk("Change answer", { questions: [record, { ...record, prompt: "Keep this too?" }] });
  const badges = page.locator('#card [data-testid="opt-wake-badge"]');
  const confirm = page.locator(button);
  async function submit(id: string, label: string) {
    assert.equal(await confirm.getAttribute("data-confirm-mode"), "tap", label);
    assert.equal(await page.locator(cta).textContent(), label);
    await confirm.click();
    await page.waitForSelector("#undoToast:not([hidden]), #holdBackdrop:not([hidden])");
    assert.equal(await page.isVisible("#holdBackdrop"), false, "handoff unexpectedly opened a hold sheet");
    await page.click("#sendNowBtn");
    await page.locator(receipt).click();
    const result = app.inbox!.get(id)!.resolution!;
    assert.equal(result.wakeTriggered, id !== edited);
    if (id === edited) assert.equal(result.handling, "record_only");
    else assert.equal(result.actionOutcome?.reasonCode, "escalated_multi");
    assert.equal(calls().length, initial);
    await checkPage(page);
  }

  await page.goto(origin + "/?mode=dark", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready]");
  await waitForTitle(page, "Both options");
  await page.click('[data-testid="opt-check-0"]');
  assert.equal(await confirm.getAttribute("data-confirm-mode"), "review-hold", "one merge still needs a hold");
  await page.click('[data-testid="opt-check-1"]');
  assert.equal(await page.locator('#card [aria-checked="true"]').count(), 2);
  assert.equal(await badges.count(), 0);
  await submit(multi, ja ? "2件で決定" : "Confirm 2");

  await waitForTitle(page, "Two decisions");
  assert.equal(await confirm.getAttribute("data-confirm-mode"), "next");
  await confirm.click();
  await page.waitForSelector('#card [data-act="back"]');
  // Within 0.55 s a press on a question nobody has answered yet is taken for a double press.
  await page.waitForTimeout(600);
  await submit(sequence, ja ? "この選択で決定" : "Choose this option");

  await waitForTitle(page, "Change answer");
  assert.equal(await badges.count(), 1);
  await page.click('[data-testid="opt-comment"]');
  await page.fill("#commentInput", "Replace this");
  await page.click("#commentSend");
  await page.waitForSelector('#card [data-act="back"]');
  assert.equal(await badges.count(), 0, "another step still has a saved comment");
  await page.click('#card [data-act="back"]');
  await page.waitForSelector('[data-testid="opt-comment"][aria-selected="true"]');
  assert.equal(await badges.count(), 0);
  await page.click('#card [data-act="select-opt"][data-dir="right"]');
  assert.deepEqual(await badges.allTextContents(), [ja ? "記録のみ" : "Record only"]);
  await confirm.click();
  await page.waitForSelector('#card [data-act="back"]');
  // Within 0.55 s a press on a question nobody has answered yet is taken for a double press.
  await page.waitForTimeout(600);
  await submit(edited, ja ? "回答を記録" : "Save answer");
  console.log("PASS", ja ? "ja" : "en", "multi and sequence CTA/hold parity, record badge restored after replacing comment");
}

const browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-gpu"] });
async function mobilePage(locale: string) {
  const page = await browser.newPage({ locale, viewport: { width: 390, height: 844 }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(lang => localStorage.setItem("swipedeck.lang", lang), locale);
  return page;
}
try {
  for (const locale of ["ja", "en"]) {
    const page = await mobilePage(locale);
    await checkAnswerChanges(page, locale === "ja");
    await page.close();
  }
  // Cover owner context vetoes and the irreversible confirmation path with real upload and hold gestures.
  for (const locale of ["ja", "en"]) {
    const ja = locale === "ja";
    const page = await mobilePage(locale);
    const ids = new Map<string, string>();
    for (const type of ["note", "attachment", "clarify", "merge", "tail", "last"]) ids.set(type, await seed(type, type === "merge" ? merge : done));
    const initial = calls().length;
    await page.goto(origin + "/?mode=dark", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("body[data-ready]");
    for (const type of ["note", "attachment", "clarify", "merge"]) {
      await waitForTitle(page, type);
      const before = await top(page);
      if (type === "merge") {
        assert.equal(await page.locator(badge).innerText(), ja ? "即マージ" : "Auto-merge");
        assert.equal(await page.locator(cta).innerText(), ja ? "長押しでマージ" : "Hold to merge");
        await page.click(button);
        assert.equal(await page.locator("#undoToast").isVisible(), false);
        assert.equal(calls().length, initial);
        const box = await page.locator(button).boundingBox();
        assert(box);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        try { await page.waitForSelector("#undoToast:not([hidden])"); }
        finally { await page.mouse.up(); }
      } else if (type === "clarify") {
        await page.click("#openClarify");
        await page.click('#clarifyReasons [data-reason="context"]');
        await page.click("#clarifySend");
      } else {
        await page.click("#openNoteDock");
        if (type === "note") {
          await page.fill("#commentInput", "Check first");
          await page.click("#noteSave");
          await page.click(button);
        } else {
          await page.setInputFiles("#commentAttachInput", { name: "check.txt", mimeType: "text/plain", buffer: Buffer.from("Review") });
          await page.waitForSelector("#commentSend:enabled");
          assert.equal(await page.locator("#card .opt-wake").count(), 0);
          await page.click("#commentSend");
        }
      }
      await send(page, type === "merge" ? fallback(ja) : ja ? "回答を AI へ引き継ぎました" : "Answer handed off to AI", before, false);
      const result = app.inbox!.get(ids.get(type)!)!.resolution!;
      assert.equal(result.wakeTriggered, true);
      assert.equal(result.actionOutcome?.reasonCode, type === "merge" ? "head_mismatch" : "escalated_" + type);
      assert.equal(calls().length, initial + Number(type === "merge"));
    }
    assert.match(calls().at(-1)!, /"pr","view"/);
    await page.close();
    for (const type of ["tail", "last"]) app.inbox!.cancel(ids.get(type)!);
    console.log("PASS", locale, "note, attachment, clarify, hold and SHA drift");
  }
  const sizes = [{ width: 390, height: 844 }, { width: 412, height: 915 }, { width: 1440, height: 900 }];
  for (const locale of ["ja", "en"]) for (const viewport of sizes) for (const theme of ["dark", "light", "8bit", "terminal"]) {
    const ja = locale === "ja";
    const square = theme === "8bit" || theme === "terminal";
    const label = [locale, viewport.width, viewport.height, theme].join("-");
    const context = await browser.newContext({ viewport, locale, reducedMotion: "reduce", hasTouch: viewport.width < 1000, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.addInitScript(lang => localStorage.setItem("swipedeck.lang", lang), locale);
    const first = await seed("Release ready");
    const second = await seed("Older version", stale);
    // Keep the same deck depth (one remaining card deliberately drops the stack).
    const anchors = [await seed("Next card"), await seed("Another card"), await seed("Last card")];
    const count = calls().length;
    try {
      await page.goto(origin + "/?" + (square ? "design=" : "mode=") + theme, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("body[data-ready]");
      await waitForTitle(page, "Release ready");
      assert.equal(await page.locator("html").getAttribute(square ? "data-design" : "data-mode"), theme === "8bit" ? "eight" : theme);
      await checkPage(page);
      const active = ja ? "完了にする" : "Mark complete";
      const normal = ja ? "この選択で決定" : "Choose this option";
      assert.equal(await page.locator(badge).innerText(), ja ? "即完了" : "Auto-complete");
      assert.equal(await page.locator(cta).innerText(), active);
      const ratio = await checkContrast(page, badge);
      assert.equal(await page.locator(badge).evaluate(el => getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color")), "rgba(0, 0, 0, 0)");
      if (square) assert.equal(await page.locator(badge).evaluate(el => getComputedStyle(el).borderRadius), "0px");
      await page.click("#openNoteDock");
      await page.fill("#commentInput", "Please double check");
      assert.equal(await page.locator("#card .opt-wake").count(), 0);
      assert.equal(await page.locator(cta).textContent(), normal);
      await page.click("#noteSave");
      assert.equal(await page.locator("#card .opt-wake").count(), 0);
      await page.click("#openNoteDock");
      await page.fill("#commentInput", "");
      await page.click("#noteSave");
      assert.equal(await page.locator(cta).innerText(), active);
      await page.locator(badge).waitFor();
      if (await page.locator("#arenaMsg").isVisible()) await page.click("#arenaMsg");
      if (viewport.width === 390 && theme === "dark") {
        await page.click('[data-testid="opts-multi-toggle"]');
        assert.equal(await page.locator("#card .opt-wake").count(), 0);
        await page.click('[data-testid="opts-multi-toggle"]');
        await page.locator(badge).waitFor();
      }
      const baseline = await top(page);
      await page.click(button);
      await send(page, success(ja), baseline, square);
      await waitForTitle(page, "Older version");
      assert.equal(app.inbox!.get(first)?.resolution?.wakeTriggered, false);
      const nextTop = await top(page);
      await page.click(button);
      await send(page, fallback(ja), nextTop, square);
      assert.equal(app.inbox!.get(second)?.resolution?.wakeTriggered, true);
      assert.equal(app.inbox!.get(second)?.resolution?.actionOutcome?.reasonCode, "version_mismatch");
      assert.equal(calls().length - count, 3);
      await verifyHistory(page, viewport.width === 1440, ja);
      console.log("PASS", label, "badge contrast", ratio.toFixed(2), "zero shift and overflow");
    } catch (e) {
      console.error(label, errors, calls().slice(-3), app.inbox!.get(first)?.resolution?.actionOutcome, await page.locator("body").innerText().then(s => s.slice(0, 700)));
      throw e;
    } finally {
      await context.close();
      for (const id of anchors) app.inbox!.cancel(id);
    }
  }
  assert.deepEqual(errors, []);
  console.log("PASS 24 combinations, 0 console and page errors");
} finally {
  await browser.close();
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
}
