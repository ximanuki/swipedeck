// Real inbox rendering with synthetic questions and a private test avatar
// directory. No requests or answers are routed to external services.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { designs } from "../../src/client/surfaces";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless: true });
const root = mkdtempSync(join(tmpdir(), "swipedeck-avatar-test-"));
const config = (slug: string, name: string, emoji: string) => {
  mkdirSync(join(root, slug), { recursive: true });
  writeFileSync(join(root, slug, "bot.json"), JSON.stringify({ name, avatar: "emoji:" + emoji, avatarColor: "#DAE2FA" }));
};
config("studio", "Studio", "🌙");
const botAvatars = new BotAvatars({ botsDir: root, assetsDir: "" });
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, providers: "inbox", inboxToken: crypto.randomUUID(),
  liveEnabled: true, demoMode: false, demoShareEnabled: false, botAvatars,
  inboxStorePath: null, historyStorePath: null, lexiconPath: null, log: () => {},
});
const base = "http://127.0.0.1:" + server.port;
const errors: string[] = [];
const shots = process.env.SWIPEDECK_ICON_SHOTS;
const questions = [
  ["Codex", "検索の改善を今回の更新に含めますか？"],
  ["Claude Code", "通知の文面はどちらにしますか？"],
  ["Gemini CLI", "週次レポートの集計範囲を選んでください。"],
  ["GitHub Copilot", "変更した箇所のテストを追加しますか？"],
  ["Hermes", "朝のダイジェストを何時に届けますか？"],
  ["Studio", "表紙の写真を選んでください。"],
  ["Atelier", "次のレビューの日程を決めますか？"],
] as const;
const ids = new Map<string, string>();
for (const [agent, decide] of questions) {
  const release = agent === "Codex";
  const created = app.inbox!.create({ agent, title: decide, decide, ...(release ? {
    stopped: "更新内容の最終確認",
    reassurance: "検索結果の並び順が変わります。保存済みのデータには影響しません。",
    options: [
      { label: "今回の更新に含める", reversible: true },
      { label: "先にチームで試す", reversible: true },
      { label: "次の更新に回す", reversible: true },
      { label: "変更内容を公開する", reversible: false, why: "すでに配布した内容は変更できません。" },
    ], recommended: 0,
  } : agent === "Claude Code" ? {
    stopped: "通知の設定画面を仕上げています。",
    reassurance: "受信を知らせる文面だけを変更します。",
    options: [{ label: "新しい質問が届きました" }, { label: "確認をお願いします" }],
    recommended: 0,
  } : {
    options: [{ label: "候補を確認する" }, { label: "相談して決める" }],
  }) });
  ids.set(agent,created.ask.cardId);
}

async function capture(p: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots,{recursive:true});
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(550);
  await p.screenshot({path:join(shots, "agents-"+name+".png"),animations:"disabled"});
}
async function verify(p: Page, selector: string, name: string, kind?: string) {
  const img = p.locator(selector).first();
  await img.waitFor({ state:"visible" });
  await img.evaluate((n) => (n as HTMLImageElement).decode());
  const check = await img.evaluate((n) => {
    const im = n as HTMLImageElement;
    const r = im.getBoundingClientRect();
    const url = new URL(im.src);
    return { name: im.dataset.bot, kind: im.dataset.kind, theme: url.searchParams.get("theme"),
      path: decodeURIComponent(url.pathname), local: url.origin === location.origin,
      visible: r.width >= 16 && r.height >= 16 && im.naturalWidth > 0 && getComputedStyle(im).visibility === "visible" };
  });
  assert.equal(check.name, name, selector);
  assert.equal(check.path,"/api/bot-avatar/"+name);
  assert.equal(check.local && check.visible, true, selector);
  if (kind) assert.equal(check.kind,kind,selector);
  return check.theme;
}

try {
  assert.equal(app.providers.orca,false);
  const p = await browser.newPage({viewport:{width:1440,height:900},locale:"ja-JP",reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(5500);
  p.on("pageerror", (e) => errors.push(e.name));
  p.on("request", r => { if (new URL(r.url()).origin !== base) errors.push("outside request"); });
  await p.goto(base+"/?theme=night");
  await p.waitForSelector("body[data-ready] #card");
  const row = (bot: string) => '#queueItems button[data-id="' + ids.get(bot) + '"]';
  const select = async (bot: string) => { await p.locator(row(bot)).click(); };
  await select("Codex");
  assert.equal(await verify(p, "#card .bot-av-card", "Codex", "agent"), "dark");
  for (const [bot] of questions) {
    const kind = bot === "Studio" ? "emoji" : bot === "Atelier" ? "fallback" : "agent";
    await verify(p, row(bot) + " img", bot, kind);
    await verify(p, '.led-face img[data-bot="' + bot + '"]', bot, kind);
  }
  await p.locator("#toggleReader").click();
  await verify(p,"#reader .bot-av","Codex","agent");
  await capture(p,"pc");
  await p.locator("#readerClose").click();
  for (const [bot] of questions) {
    await select(bot);
    await verify(p,"#card .bot-av-card",bot);
    assert.equal(await p.locator("#card .agent-symbol").count(),0);
  }
  await select("Codex");
  await p.setViewportSize({width:393,height:852});
  await capture(p,"phone");
  await p.locator("#openQueue").click();
  await verify(p,row("Claude Code")+" img", "Claude Code","agent");
  await capture(p,"inbox");
  await p.locator("#queueClose").click();
  for (const d of designs) {
    await p.locator("#showDesign").click();
    await p.locator('[data-design-choice="' + d.id + '"]').click();
    const mode = await verify(p,"#card .bot-av-card","Codex","agent");
    assert.equal(mode,d.mode,d.id);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    if (d.id==="daily") await capture(p, "daily");
  }
  await p.locator("#showDesign").click();
  await p.locator('[data-design-choice="night"]').click();
  await p.locator('#card [data-act="original"]').click();
  await verify(p,"#origSheet .bot-av","Codex","agent");
  await capture(p, "original");
  await p.locator("#origClose").click();
  await p.keyboard.press("ArrowDown");
  await verify(p,"#holdRecipient .bot-av","Codex","agent");
  await capture(p, "hold");
  await p.locator("#holdCancel").click();
  await p.locator("#card [data-testid=opt-left]").click();
  await p.locator("#card [data-testid=card-confirm-btn]").click();
  await verify(p,"#undoAv img","Codex","agent");
  await capture(p, "pending");
  await p.setViewportSize({width:320,height:568});
  await verify(p,"#undoAv img","Codex","agent");
  await p.locator("#undoLabel").click();
  await verify(p,"#pendingItems img","Codex","agent");
  await p.locator("#pendingClose").click();
  await p.locator("#sendNowBtn").click();
  await p.waitForSelector("#undoToast",{state:"hidden"});
  await p.setViewportSize({width:1440,height:900});
  await p.locator("#desktopHistory").click();
  await verify(p,"#historyList img","Codex");
  await capture(p,"history");
  await p.locator("#historyClose").click();
  await select("Gemini CLI");
  await p.locator("#card [data-testid=opt-left]").click();
  await verify(p,"#card .bot-av-card","Gemini CLI","agent");
  config("gemini", "Gemini CLI", "🌿");
  botAvatars.refresh(true);
  await p.locator("#refreshQueue").click();
  await p.waitForSelector('#card .bot-av-card[data-kind="emoji"]');
  await verify(p,"#card .bot-av-card","Gemini CLI","emoji");
  assert.equal(await p.getAttribute("#card [data-testid=opt-left]", "aria-selected"), "true");
  assert.equal(app.sandboxLog.length,0);
  assert.deepEqual(errors,[]);
  console.log("✓ Live sender icons and custom overrides on every theme, inbox, reader, hold, pending and history");
} finally {
  await browser.close();
  server.stop(true);
  rmSync(root,{recursive:true,force:true});
}
