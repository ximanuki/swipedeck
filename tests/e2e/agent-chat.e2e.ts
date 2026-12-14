// Browser-level checks of the two different actions on one card.
// Both sides are local, use the real Inbox HTTP contract, and have no Orca runner.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { startServer } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";

const executablePath = [process.env.SWIPEDECK_CHROME,"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("chromium"), Bun.which("google-chrome"), Bun.which("chrome")].find((p): p is string => !!p && existsSync(p));
if (!executablePath) throw new Error("Set SWIPEDECK_CHROME to a local browser");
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
  for(const width of [393,1440]) {
    const phone=width<600;
    const p=await browser.newPage({viewport:{width,height:phone?852:900},locale:"ja-JP",isMobile:phone,hasTouch:phone,serviceWorkers:"block",reducedMotion:"reduce"});
    const errors:string[]=[], writes:string[]=[];
    p.on("pageerror",err=>errors.push(err.name));
    p.on("request",r=>{if(r.method()==="POST" && !r.url().endsWith("/api/agent/thread"))writes.push(new URL(r.url()).pathname);});
    p.setDefaultTimeout(6000);
    const hit=async(sel:string)=>{
      const el=p.locator(sel).first();
      if(phone)await el.tap();else await el.click();
      await p.waitForTimeout(80);
    };
    await p.goto(root+"/?theme=mist",{waitUntil:"domcontentloaded"});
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
    const selected=await p.locator("#agentChannel").inputValue();
    const items=await p.locator("#agentChannel option").allTextContents();
    assert.equal(new Set(items).size,2,"even identical session names must be distinguishable");
    const input=p.locator("#agentDraft");
    const message="画面を見せて。<b>文字</b>\n先に確認します。 "+width;
    await input.fill(message);
    const other=await p.locator("#agentChannel option").evaluateAll((els,k)=>
      els.map(e=>(e as HTMLOptionElement).value).find(v=>v!==k)!,selected);
    await p.locator("#agentChannel").selectOption(other);
    await p.locator("#agentDraft:visible").waitFor();
    assert.equal(await input.inputValue(),"");
    await p.locator("#agentChannel").selectOption(selected);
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
    await hit("#agentRefresh");
    await p.getByText(reply,{exact:true}).waitFor();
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
}finally{
  await browser.close();
  app.inbox?.dispose();
  server.stop(true);
}
