// Real SSE and browser, with only local agent fixtures. An unchanged question
// must never mask work starting/ending in another session, or reset selection.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { bothLists } from "../fixtures/both-lists";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";

const executablePath = [process.env.SWIPEDECK_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({ executablePath, headless: true });
let working = 0;
let parallel = 1;
let paused = false;
let posts = 0;
let unexpected = 0;
const response = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
const { app, server } = startServer({
  host: "127.0.0.1", port: 0, liveEnabled: true, demoMode: false, demoShareEnabled: false,
  providers: "all", publicUrl: null, allowedHosts: ["127.0.0.1"], ssePollMs: 125,
  historyStorePath: null, inboxStorePath: null, inboxToken: randomUUID() + randomUUID(),
  lexiconPath: null, mediaPolicy: { roots: [], denied: [] },
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: bothLists(async args => {
    if (args[0] === "bot" && args[1] === "chats") return response({ chats: [] });
    // The rail shows a solid arc only while the bot itself is working.
    if (args[0] === "worktree" && args[1] === "ps") {
      return response({ worktrees: ["Muse", "Forge"].map(name => ({
        bot: name, botHome: true, worktreeId: "home-" + name,
        agents: [{ state: (name === "Muse" ? working : parallel) ? "working" : "done" }],
      })) });
    }
    if (args.slice(0, 3).join(" ") === "bot work list") return response({ items: [] });
    if (args[0] === "bot" && args[1] === "list") {
      return response({ bots: ["Muse", "Forge"].map(name => ({ name, id: name, paused: name === "Muse" && paused })) });
    }
    if (args.slice(0, 3).join(" ") === "bot item list") {
      const name = args[args.indexOf("--bot") + 1];
      const count = name === "Muse" ? working : parallel;
      const items = args.includes("in-progress") ? Array.from({ length: count }, (_, i) =>
        ({ number: i + 1, title: name + " の試験作業 " + i })) : [];
      return response({ items, counts: { needs_you: 0, in_progress: count } });
    }
    unexpected++;
    throw new Error("The activity test never sends to an agent");
  }),
});
try {
  app.inbox!.create({
    agent: "Forge", session: "非送信テスト", title: "案内を公開する前の確認",
    question: "体験会の前に説明書をどの範囲で配りますか？",
    options: [
      { label: "登録済みの参加者全員に案内を送り、当日の受付を省略する", effect: "初参加者が事前に資料を読めます。" },
      { label: "会場の受付時に参加者へ案内を渡す", effect: "直前の修正を当日の資料に反映できます。" },
      { label: "スタッフだけに案内を共有して、説明を担当してもらう", effect: "質問にその場で回答できます。" },
    ],
  });
  const p = await browser.newPage({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, locale: "ja-JP" });
  p.setDefaultTimeout(9000);
  p.on("request", req => { if (req.method() === "POST" && new URL(req.url()).pathname !== "/api/agent/thread") posts++; });
  await p.goto(server.url.origin + "/?theme=mist", { waitUntil: "domcontentloaded" });
  const muse = p.getByTestId("bot-led-Muse"), forge = p.getByTestId("bot-led-Forge");
  const arc = muse.locator(".orbit-arc");
  await forge.locator(".orbit-arc").waitFor();
  await p.waitForTimeout(730);
  assert(await forge.locator(".dot").isVisible());
  assert(!await arc.isVisible());
  assert.equal(await p.getByTestId("bot-led-all").locator(".name").innerText(), "ALL");
  assert.equal(await p.locator(".top").first().evaluate(e => getComputedStyle(e).borderBottomWidth), "0px");
  assert.equal(await p.locator("#card .choice-impact:visible").count(), 3);
  assert.equal(await p.locator("#card .opt-ar:visible").count(), 3);
  assert.equal(await p.locator("#card .decision-tools [data-act=original]:visible").count(), 1);
  assert.equal(await p.getByTestId("evidence-toggle").count(), 0);
  await p.getByTestId("opts-multi-toggle").tap();
  await p.waitForSelector('#card [data-select="multi"]');
  assert.equal(await p.locator("#card .choice-impact:visible").count(), 3);
  assert.equal(await p.locator("#card .opt-ar:visible").count(), 0);
  await p.getByTestId("opts-multi-toggle").tap();
  await p.getByTestId("opt-left").waitFor();
  working = 1;
  await arc.waitFor();
  const node = await arc.elementHandle();
  const angle = () => arc.locator("g").evaluate(e => getComputedStyle(e).transform);
  const first = await angle();
  await p.waitForTimeout(450);
  assert.notEqual(await angle(), first);
  await p.getByTestId("opt-left").tap();
  await p.waitForTimeout(300);
  assert(await node!.evaluate(e => e.isConnected), "unchanged rail should not restart animation on a tap");
  await muse.tap();
  assert.equal(await p.locator("#agentName").textContent(), "Muse");
  await p.locator("#agentQueue").tap();
  await p.waitForSelector("#queueZero:visible");
  await p.waitForFunction(() => document.querySelector("#activeWorkPanel")?.textContent?.includes("Muse の試験作業"));
  assert(!(await p.locator("#activeWorkPanel").innerText()).includes("Forge の試験作業"));
  working = 2;
  await p.waitForFunction(() => document.querySelector("#emptyTitle")?.textContent?.includes("2"));
  await p.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await arc.locator("g").evaluate(e => getComputedStyle(e).animationName), "none");
  paused = true;
  await p.waitForSelector('[data-testid=bot-led-Muse][data-led=paused]');
  assert.equal(await arc.count(), 0);
  paused = false;
  working = parallel = 0;
  await p.waitForSelector('[data-testid=bot-led-Muse][data-led=idle]');
  await forge.locator(".orbit-arc").waitFor({ state: "detached" });
  assert(await forge.locator(".dot").isVisible());
  await p.getByTestId("bot-led-all").tap();
  await p.getByTestId("opt-left").waitFor();
  assert.equal(await p.getByTestId("opt-left").getAttribute("aria-selected"), "true");
  assert.equal(app.inbox!.pendingCount, 1);
  assert.equal(posts, 0);
  assert.equal(unexpected, 0);
  console.log("Agent activity passed: idle, waiting, working, both, paused, completed, filters and preserved selection.");
} finally {
  await browser.close();
  app.inbox!.dispose();
  server.stop(true);
}
