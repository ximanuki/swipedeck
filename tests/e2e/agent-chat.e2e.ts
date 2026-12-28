// Browser-level checks of the two different actions on one card.
// Both sides are local, use the real Inbox HTTP contract, and have no Orca runner.
import "../isolate-data-dir";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";

const executablePath = [process.env.SWIPEDECK_CHROME,"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");
const browser = await chromium.launch({executablePath,headless:true});
const secret = randomUUID()+randomUUID();
const {app,server} = startServer({
  host:"127.0.0.1", port:0, providers:"inbox", liveEnabled:true, demoMode:false,
  historyStorePath:null,inboxStorePath:null,inboxToken:secret,lexiconPath:null,
  demoShareEnabled:false,publicUrl:null,allowedHosts:["127.0.0.1"],
  botAvatars:new BotAvatars({botsDir:"",assetsDir:""}),
  runner:async()=>{throw new Error("No Orca access in a chat test");},
});
const root = server.url.origin;
const ch = {agent:"TestStudio",session:"UIレビュー",channelId:randomUUID()};
const rpc = async (args:object) => {
  const res = await fetch(root+"/api/inbox/chat",{method:"POST",
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+secret},body:JSON.stringify({...ch,action:"poll",...args})});
  assert.equal(res.status,200);
  return res.json() as Promise<{messages?:{id:string;text:string}[]}>;
};
try {
  const {ask} = app.inbox!.create({
    title:"修正の確認", agent:ch.agent,session:ch.session,
    question:"モバイルのメニューを更新しました。テスト環境で先に確認しますか？",
    options:[{label:"プレビューを表示する"},{label:"先に表示仕様を調整する"}],
  });
  app.inbox!.create({title:"別の相談",agent:"Other",question:"画像は何枚にしますか？",options:[{label:"2枚"},{label:"4枚"}]});
  for (const agent of [ch.agent,"Other"]) {
    app.providerRegistry.history.add({agent,title:agent+"の回答",summary:"確認済み",kind:"decide",source:"inbox",cardId:"sample:"+agent,itemNumber:7});
  }
  await rpc({askId:ask.id});
  const otherChannel=randomUUID();
  await rpc({channelId:otherChannel});
  for(const width of [390,1440]) {
    const phone=width<600;
    const p=await browser.newPage({viewport:{width,height:phone?844:900},locale:"ja-JP",isMobile:phone,hasTouch:phone,serviceWorkers:"block",reducedMotion:"reduce"});
    const errors:string[]=[], writes:string[]=[];
    p.on("pageerror",err=>errors.push(err.name));
    p.on("request",r=>{if(r.method()==="POST" && !r.url().endsWith("/api/agent/thread"))writes.push(new URL(r.url()).pathname);});
    p.setDefaultTimeout(6000);
    const hit=async(sel:string)=>{
      const el=p.locator(sel).first();
      if(phone)await el.tap();else await el.click();
      await p.waitForTimeout(80);
    };
    await p.goto(root+(phone?"/?theme=carbon":"/?theme=mist"),{waitUntil:"domcontentloaded"});
    await p.waitForSelector("body[data-ready] #card:visible");
    await p.evaluate(()=>document.fonts.ready);
    await p.waitForTimeout(650);
    const marker = p.locator("#card .agent-name");
    if(await marker.innerText() !== ch.agent) await hit("[data-act=next-card]");
    const activeId=await p.locator("#card").getAttribute("data-card-id");
    assert.equal(await marker.innerText(),ch.agent);
    await hit("#card .opt.d-left");
    await hit("#card .bot-av-card");
    await p.locator("#agentDraft:visible").waitFor();
    assert.equal(await p.locator("#agentName").textContent(),ch.agent);
    const selected=await p.locator("#agentDestBtn").getAttribute("data-channel-key") ?? "";
    assert.ok(selected, "expected selected channel key on destination pill");
    await hit("#agentDestBtn");
    await p.waitForSelector("#agentSessionSheet[open]");
    const items=await p.locator("#agentSessionSheet [data-testid=session-row] .cs-title").allTextContents();
    assert.equal(new Set(items).size,2,"even identical session names must be distinguishable");
    await hit("#agentSessionSheetClose");
    await p.waitForSelector("#agentSessionSheet",{state:"hidden"});
    const input=p.locator("#agentDraft");
    if(phone) {
      const text="".padEnd(10000,"変更内容を確認して、次に進めてください。");
      await p.context().grantPermissions(["clipboard-read","clipboard-write"],{origin:root});
      await input.focus();
      await p.evaluate(value=>navigator.clipboard.writeText(value),text);
      await input.press("ControlOrMeta+v");
      assert.equal(await input.inputValue(),text);
      await p.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())));
      const layout=await input.evaluate((el:HTMLTextAreaElement)=>{
        const dialog=document.querySelector<HTMLElement>("#agentDialog")!;
        const html=document.documentElement;
        return {maxLength:el.maxLength,mode:html.dataset.mode,design:html.dataset.design,
          height:el.getBoundingClientRect().height,maxHeight:getComputedStyle(el).maxHeight,
          scrollHeight:el.scrollHeight,scrollTop:el.scrollTop,
          overflow:[el,dialog,html].map(node=>node.scrollWidth-node.clientWidth)};
      });
      console.log("Paste layout",JSON.stringify(layout));
      assert.equal(layout.maxLength,10000);
      assert.equal(layout.mode,"dark");
      assert.equal(layout.design,"carbon");
      assert.equal(layout.maxHeight,"130px");
      assert(layout.height<=130 && layout.scrollHeight>layout.height && layout.scrollTop>0);
      assert.deepEqual(layout.overflow,[0,0,0]);
      if(process.env.SWIPEDECK_SHOTS_DIR) await p.screenshot({path:join(process.env.SWIPEDECK_SHOTS_DIR,"781-chat-10000.png")});
      await input.fill("");
    }
    const message="画面を見せて。<b>文字</b>\n先に確認します。 "+width;
    await input.fill(message);
    await hit("#agentDestBtn");
    await p.waitForSelector("#agentSessionSheet[open]");
    await hit("#agentSessionSheet [data-testid=session-row]:not(.is-current)");
    await p.waitForSelector("#agentSessionSheet",{state:"hidden"});
    await p.locator("#agentDraft:visible").waitFor();
    assert.equal(await input.inputValue(),"");
    await hit("#agentDestBtn");
    await p.waitForSelector("#agentSessionSheet[open]");
    await hit(`#agentSessionSheet [data-testid=session-row][data-channel-key="${selected}"]`);
    await p.waitForSelector("#agentSessionSheet",{state:"hidden"});
    await p.waitForFunction(()=>!!(document.querySelector("#agentDraft") as HTMLTextAreaElement)?.value);
    assert.equal(await input.inputValue(),message);
    await hit("#agentHistory");
    assert.equal(await p.locator(".thread-record").count(),1);
    assert(!(await p.locator("#agentFeed").innerText()).includes("Other"));
    await hit("#agentClose");
    await p.waitForSelector("#agentDialog",{state:"hidden"});
    assert.equal(await p.locator("#card .opt.d-left.is-selected").count(),1);
    await hit("#card .bot-chip");
    await p.locator("#agentDraft:visible").waitFor();
    assert.equal(await input.inputValue(),message);
    await input.press("End");
    await input.press("Enter");
    assert.deepEqual(writes,[]);
    await input.fill(message);
    if(phone)await hit("#agentSend");
    else await input.press("Control+Enter");
    await p.waitForSelector(".thread-line.out[data-state=queued]");
    assert.deepEqual(writes,["/api/agent/message"]);
    const pending=(await rpc({})).messages!;
    assert.equal(pending.length,1);
    assert.equal(pending[0]!.text,message);
    assert.equal((await rpc({channelId:otherChannel})).messages?.length,0);
    const reply="プレビューを送ります。 "+width;
    await rpc({action:"reply",replyTo:pending[0]!.id,text:reply,requestId:randomUUID()});
    await p.getByText(reply,{exact:true}).waitFor({timeout:6000});
    assert.equal(await p.locator("#agentFeed b").count(),0,"plain text only");
    assert.equal(app.inbox!.pendingCount,2);
    assert.equal(await p.locator("#card").getAttribute("data-card-id"),activeId);
    await hit("#agentQueue");
    assert.equal(await p.locator("#qCount").textContent(),"1");
    assert.equal(await p.locator(".led-all .cnt").textContent(),"2");
    await hit('[data-testid="bot-led-Other"] .name');
    await p.waitForSelector("#agentDialog[open]");
    await p.getByText("Otherの回答",{exact:true}).waitFor();
    assert(await input.isHidden());
    await p.keyboard.press("Escape");
    await p.waitForSelector("#agentDialog",{state:"hidden"});
    await hit('[data-testid="bot-led-all"]');
    assert.equal(await p.locator("#qCount").textContent(),"2");
    assert.deepEqual(errors,[]);
    assert.deepEqual(writes,["/api/agent/message"]);
    await p.close();
    console.log("Passed:",width,"participant, exact chat, drafts, history, one message, reply, cards preserved.");
  }
  console.log("Passed Inbox E2E. Starting mock Orca direct-chat E2E...");
}finally{
  app.inbox?.dispose();
  server.stop(true);
}

// Part 2: Mock Orca direct-chat E2E (`orca agent send` + `orca agent read`, 3s auto-poll, zero recent duplication, reload persistence, zero cross-chat bleed).
const orcaDir = mkdtempSync(join(tmpdir(), "sd-orca-chat-e2e-"));
const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
const orcaBot = "StudioBot";
const homeChatId = "chat-home-001";
const sideChatId = "chat-side-002";
const orcaItem = {
  number: 42,
  status: "needs-you",
  title: "UI レビュー確認",
  owner: { name: orcaBot },
  chat: { id: sideChatId, title: "デザイン確認", kind: "side" },
  question: { eventId: "ev-42", text: "この構成で進めますか？" },
};
let orcaEntries: RawAgentReadEntry[] = [
  { kind: "message", role: "user", text: "PC側だけの別件メモ" },
  { kind: "message", role: "assistant", text: "PC側だけの返答" },
];
let orcaState: "working" | "done" = "done";
let lastAsked = "──── From: ORCA_SESSION_ID:other (question) ────";
let lastSaid = "";
let lastActivityAt = Date.now();
const orcaCalls: string[][] = [];

const orcaServer = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "orca",
  liveEnabled: true,
  demoMode: false,
  historyStorePath: join(orcaDir, "history.json"),
  inboxStorePath: null,
  lexiconPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async (args) => {
    orcaCalls.push(args);
    switch (args.slice(0, 2).join(" ")) {
      case "bot list":
        return ok({ bots: [{ id: "studio-bot-1", name: orcaBot, paused: false, chats: { count: 2 } }] });
      case "bot chats":
        return ok({
          bot: orcaBot,
          chats: [
            { id: homeChatId, title: "Home", home: true, lastActivityAt: Date.now() - 60_000, lastAsked: "別スレッドの話題", lastSaid: "別スレッドの返答" },
            { id: sideChatId, title: "デザイン確認", home: false, lastActivityAt, lastAsked, lastSaid },
          ],
        });
      case "bot item":
        return ok(args[2] === "list" ? { items: [orcaItem], counts: { needs_you: 1 } } : { item: orcaItem, events: [] });
      case "agent read": {
        const id = args[2];
        if (id === sideChatId) {
          return ok({ orcaSessionId: sideChatId, kind: "chat", state: orcaState, entries: orcaEntries });
        }
        return ok({ orcaSessionId: id, kind: "chat", state: "done", entries: [] });
      }
      case "agent send": {
        const textArg = args.find((a) => a.startsWith("--text=")) ?? "";
        const sentText = textArg.slice("--text=".length);
        // Simulate bot working first, then replying with a multiline answer after 1.1s so the 3s auto-poll catches it!
        orcaState = "working";
        orcaEntries = [
          ...orcaEntries,
          { kind: "message", role: "user", text: sentText },
          { kind: "message", role: "assistant", text: "確認しています…" },
        ];
        lastAsked = sentText.replace(/\n+/g, " ");
        lastActivityAt = Date.now() + 800;
        setTimeout(() => {
          const finalReply = "1行目: モバイル余白を修正しました。\n2行目: 全テストが通っています。";
          orcaEntries = [
            ...orcaEntries,
            { kind: "message", role: "assistant", text: "NO_REPLY" },
            { kind: "message", role: "assistant", text: finalReply },
          ];
          // Flattened single-line preview as Orca `bot chats` emits it
          lastSaid = ("確認しています… " + finalReply).replace(/\n+/g, " ");
          lastActivityAt = Date.now() + 800;
          orcaState = "done";
        }, 1100);
        return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
      }
      default:
        throw new Error("unexpected mock Orca CLI: " + args.join(" "));
    }
  },
});

try {
  const orcaRoot = orcaServer.server.url.origin;
  for (const width of [393, 1440]) {
    const phone = width < 600;
    const p = await browser.newPage({
      viewport: { width, height: phone ? 852 : 900 },
      locale: "ja-JP",
      isMobile: phone,
      hasTouch: phone,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const errors: string[] = [];
    p.on("pageerror", (err) => errors.push(err.message));
    p.setDefaultTimeout(10_000);
    const hit = async (sel: string) => {
      const el = p.locator(sel).first();
      if (phone) await el.tap();
      else await el.click();
      await p.waitForTimeout(80);
    };

    await p.goto(orcaRoot + "/?theme=standard", { waitUntil: "domcontentloaded" });
    await p.waitForSelector("body[data-ready] #card:visible");
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(450);

    await hit("#card .bot-chip");
    await p.locator("#agentDraft:visible").waitFor();
    assert.equal(await p.locator("#agentName").textContent(), orcaBot);
    // Initial mail header preview must be suppressed.
    assert.equal(await p.locator("#agentFeed .thread-recent").count(), 0, "mail header preview must not show");

    const prompt = `--確認 (${width})\n余白とテスト結果を教えて。`;
    await p.locator("#agentDraft").fill(prompt);
    if (phone) await hit("#agentSend");
    else await p.locator("#agentDraft").press("Control+Enter");

    await p.waitForSelector(".thread-line.out[data-state=accepted]");
    // Dynamic 3s poll automatically picks up the multiline reply without clicking Refresh!
    const expectedReply = "確認しています…\n\n1行目: モバイル余白を修正しました。\n2行目: 全テストが通っています。";
    await p.getByText("2行目: 全テストが通っています。", { exact: false }).waitFor({ timeout: 8000 });
    // Since #406 replies render as Markdown paragraphs: compare the rendered
    // text (paragraph break = blank line), and keep the in-paragraph line break.
    const replyCopy = p.locator(".thread-line:not(.out) .thread-copy").last();
    assert.equal(await replyCopy.innerText(), expectedReply);
    assert.deepEqual(await replyCopy.locator("p").allTextContents(), expectedReply.split("\n\n"));
    assert.equal(await p.locator(".thread-line.out[data-state=received]").last().locator(".thread-meta").textContent()?.then((t) => t?.includes("受け取り済み")), true);
    // Multiline reply + flattened lastSaid/lastAsked must NEVER double-render `.thread-recent`.
    assert.equal(await p.locator("#agentFeed .thread-recent").count(), 0, "thread-recent must not duplicate multiline reply");
    // Desktop-only unrelated messages and NO_REPLY must NEVER appear.
    const feedText = await p.locator("#agentFeed").innerText();
    assert(!feedText.includes("PC側だけの別件メモ"), "unrelated desktop turn leaked");
    assert(!feedText.includes("NO_REPLY"), "NO_REPLY leaked");

    // Reload and verify persisted bubbles restore cleanly.
    await p.reload({ waitUntil: "domcontentloaded" });
    await p.waitForSelector("body[data-ready] #card:visible");
    await hit("#card .bot-chip");
    await p.locator("#agentDraft:visible").waitFor();
    await p.getByText("2行目: 全テストが通っています。", { exact: false }).waitFor();
    assert.equal(await p.locator("#agentFeed .thread-recent").count(), 0, "thread-recent must stay deduplicated after reload");

    // Switch to Home chat -> zero cross-chat bleed.
    await hit("#agentDestBtn");
    await p.waitForSelector("#agentSessionSheet[open]");
    await hit("#agentSessionSheet [data-testid=session-row]:not(.is-current)");
    await p.waitForSelector("#agentSessionSheet", { state: "hidden" });
    await p.waitForFunction(() => !document.querySelector("#agentFeed")?.textContent?.includes("モバイル余白"));
    assert.equal(await p.locator("#agentFeed .thread-line").count(), 0, "other chat must not inherit side chat bubbles");

    assert.deepEqual(errors, []);
    await p.close();
    console.log("Passed mock Orca E2E:", width, "agent send, 3s auto-poll, multiline reply, zero recent dup, reload, zero bleed.");
  }
  assert(orcaCalls.some((c) => c[0] === "agent" && c[1] === "send"), "must use orca agent send");
  assert(orcaCalls.some((c) => c[0] === "agent" && c[1] === "read"), "must use orca agent read");
  assert(!orcaCalls.some((c) => c[0] === "orchestration"), "must never fall back to orchestration");
} finally {
  await browser.close();
  orcaServer.app.inbox?.dispose();
  orcaServer.server.stop(true);
  rmSync(orcaDir, { recursive: true, force: true });
}
