import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { ChatLog } from "../../src/server/chat-log";
import { InboxChats } from "../../src/server/agent-channels";
import type { RunResult } from "../../src/server/orca-adapter";
import type { AgentThread, ChatReceipt } from "../../src/shared/agent-chat";
import type { QueueResponse } from "../../src/shared/types";

function local(opts: {path?:string;demo?:boolean;off?:boolean;inboxOnly?:boolean} = {}) {
  const secret = randomUUID()+randomUUID();
  const origin = "http://127.0.0.1";
  const ok = (result:unknown):RunResult => ({code:0,stdout:JSON.stringify({ok:true,result}),stderr:""});
  const item = {number:12,status:"needs-you",title:"画面の比較",owner:{name:"Forge"},
    chat:{id:"private-side",title:"日報",kind:"side"},question:{eventId:"turn1",text:"A案ですか？"}};
  const fixture = {
    botId:"forge-local",paused:false,
    chats:[{id:"private-home",title:"Home",home:true},{id:"private-side",title:"日報",home:false},
      {id:"private-else",title:"日報",home:false},{id:"private-closed",title:"アーカイブ",home:false,closed:true}],
    messages:[] as Record<string,unknown>[], calls:[] as string[][], body:"", mode:0, logs:[] as string[],
  };
  const app = createApp({demoMode:!!opts.demo,liveEnabled:!opts.off,demoShareEnabled:false,providers:opts.inboxOnly?"inbox":"all",
    publicUrl:null,allowedHosts:["127.0.0.1"],lexiconPath:null,historyStorePath:opts.path??null,inboxStorePath:null,inboxToken:secret,
    botAvatars:new BotAvatars({botsDir:"",assetsDir:""}),mediaPolicy:{roots:[],denied:[]},adapterOptions:{from:"test-sender"},
    log:msg=>fixture.logs.push(msg),
    runner:async args=>{
      fixture.calls.push(args);
      switch(args.slice(0,2).join(" ")){
        case "bot list": return ok({bots:[{id:fixture.botId,name:"Forge",paused:fixture.paused}]});
        case "bot chats": return ok({bot:"Forge",chats:fixture.chats});
        case "bot item": return ok(args[2]==="list"?{items:[item],counts:{needs_you:1}}:{item,events:[]});
        case "orchestration inbox": return ok({messages:fixture.messages});
        case "orchestration send":{
          const path=args[args.indexOf("--body-file")+1]!;
          fixture.body=readFileSync(path,"utf8");
          expect(statSync(path).mode & 0o777).toBe(0o600);
          if(fixture.mode===1)return {code:1,timedOut:true,stdout:"",stderr:""};
          if(fixture.mode===2)return {code:1,stdout:"",stderr:"do-not-expose-this"};
          if(fixture.mode===3)return {code:0,stdout:"partial",stderr:""};
          await Bun.sleep(4);
          return ok({message:{id:"message-for-test"}});
        }
        default: throw Error("unexpected CLI");
      }
    },
  });
  const call=async(path:string,body?:unknown,auth:"browser"|"agent"|"none"="browser")=>{
    const h:Record<string,string>={host:"127.0.0.1",origin,"content-type":"application/json"};
    if(auth==="browser")h["x-swipedeck-token"]=app.token;
    if(auth==="agent")h.authorization="Bearer "+secret;
    const r=await app.fetch(new Request(origin+path,{method:body===undefined?"GET":"POST",headers:h,body:JSON.stringify(body)}));
    return {status:r.status,data:await r.json() as any};
  };
  const read = async (q:object={}) => (await call("/api/agent/thread",{agent:"Forge",...q})).data as AgentThread;
  const post = (q:object={}) => call("/api/agent/message",{agent:"Forge",text:"先に画面を見せて。\n項目は未決です。",requestId:"req-98765",confirmSend:true,...q});
  const pull = (q:object={}) => call("/api/inbox/chat",{agent:"Muse",session:"デザイン",action:"poll",channelId:"channel-X123",...q},"agent");
  const sent = () => fixture.calls.filter(a=>a[0]==="orchestration"&&a[1]==="send");
  return {fixture,app,call,read,post,pull,sent};
}

describe("direct agent messages",()=>{
  test("card pins the exact side chat even when two share a name; no answer or suppression",async()=>{
    const {read,call,post,app,fixture,sent}=local();
    const queue = (await call("/api/queue")).data as QueueResponse;
    const card=queue.cards[0]!;
    expect(card.chatTitle).toBe("日報");
    const home=await read();
    const side=await read({cardId:card.id,eventId:card.eventId});
    expect(side.selected).toBeTruthy();
    expect(side.selected).not.toBe(home.selected);
    expect(side.channels).toHaveLength(3);
    expect(JSON.stringify([queue,side])).not.toContain("private-");
    expect((await read({cardId:card.id,eventId:"stale"})).selected).toBeUndefined();
    const channel=side.selected;
    const requests=await Promise.all([post({channel}),post({channel}),post({channel})]);
    expect(requests.every(r=>r.status===200)).toBe(true);
    expect(sent()).toHaveLength(1);
    const cmd=sent()[0]!;
    expect(cmd[cmd.indexOf("--chat")+1]).toBe("private-side");
    expect(cmd[cmd.indexOf("--to")+1]).toBe("bot:Forge");
    expect(cmd[cmd.indexOf("--type")+1]).toBe("question");
    expect(cmd).not.toContain("--item");
    expect(existsSync(cmd[cmd.indexOf("--body-file")+1]!)).toBe(false);
    expect(fixture.body).toBe("先に画面を見せて。\n項目は未決です。");
    expect(cmd.join(" ")).not.toContain("先に画面");
    expect((await post({channel,text:"other"})).status).toBe(409);
    expect((await post({channel:home.selected})).status).toBe(409);
    expect((await read({channel})).messages[0]!.status).toBe("accepted");
    expect((await read()).messages).toEqual([]);
    expect(app.adapter.awaitingBot).toBe(0);
    expect((await call("/api/queue")).data.cards[0].id).toBe(card.id);
    expect((await call("/api/history")).data.items).toEqual([]);
    expect(fixture.logs.join(" ")).not.toContain("先に画面");
    app.inbox?.dispose();
  });
  test("reply ingestion checks the sender, mailbox and correlation; never marks other mail read", async()=>{
    const {read,post,fixture,sent,app}=local();
    const channel=(await read()).selected;
    await post({channel});
    const cmd=sent()[0]!;
    const mail={id:"reply",thread_id:cmd[cmd.indexOf("--thread-id")+1],from_handle:"bot:Forge",to_handle:"test-sender",body:"添付します"};
    fixture.messages=[{...mail,id:"a",to_handle:"another"},{...mail,id:"b",from_handle:"bot:Other"},{...mail,id:"c",thread_id:"unrelated"},mail,mail];
    for(let i=0;i<2;i++){
      const result=await read();
      expect(result.messages.map(m=>m.status)).toEqual(["received","received"]);
      expect(result.messages[1]?.text).toBe("添付します");
    }
    expect(fixture.calls.some(a=>a.includes("check")||a.includes("--ack"))).toBe(false);
    app.inbox?.dispose();
  });
  test("closed chats, stale bot id, paused bot, missing auth, overlong text and arbitrary destinations fail closed",async()=>{
    const {read,call,post,fixture,sent,app}=local();
    const channel=(await read()).selected;
    expect((await call("/api/agent/message",{},"none")).status).toBe(403);
    expect((await call("/api/agent/thread",{},"agent")).status).toBe(403);
    expect((await call("/api/inbox/chat",{},"browser")).status).toBe(401);
    for(const text of ["","   ","\0","x".repeat(2001)])expect((await post({channel,text})).status).toBe(400);
    expect((await post({channel,confirmSend:false})).status).toBe(403);
    expect((await post({channel,agent:"--to"})).status).toBe(400);
    expect((await post({channel:"private-home"})).status).toBe(400);
    fixture.paused=true;
    expect((await post({channel})).status).toBe(409);
    fixture.paused=false;
    fixture.botId="replacement";
    expect((await post({channel})).status).toBe(409);
    fixture.botId="forge-local";
    fixture.chats.shift();
    expect((await post({channel})).status).toBe(409);
    expect(sent()).toHaveLength(0);
    app.inbox?.dispose();
  });
  test("one receipt survives a restart and uncertain delivery is not retried",async()=>{
    const dir=mkdtempSync(join(tmpdir(),"sd-direct-"));
    try{
      const path=join(dir,"answers.json");
      const a=local({path});
      const channel=(await a.read()).selected;
      a.fixture.mode=1;
      expect((await a.post({channel})).status).toBe(504);
      expect(statSync(path+".messages").mode & 0o777).toBe(0o600);
      const b=local({path});
      expect(((await b.post({channel})).data as ChatReceipt).message.status).toBe("unknown");
      expect(b.sent()).toHaveLength(0);
      b.fixture.mode=3;
      expect((await b.post({channel,requestId:"partial-91"})).status).toBe(504);
      b.fixture.mode=2;
      expect((await b.post({channel,requestId:"rejected-534"})).status).toBe(502);
      expect(b.fixture.logs.join(" ")).not.toContain("do-not-expose-this");
      a.app.inbox?.dispose();b.app.inbox?.dispose();
      writeFileSync(path+".messages","invalid");
      const c=local({path});
      expect((await c.post({channel})).status).toBe(503);
      expect(c.sent()).toHaveLength(0);
      expect(readFileSync(path+".messages","utf8")).toBe("invalid");
      c.app.inbox?.dispose();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
  test("a polling inbox agent receives only its own messages and can reply without settling the ask",async()=>{
    const {pull,app,read,call,post,sent}=local({inboxOnly:true});
    const {ask}=app.inbox!.create({agent:"Muse",title:"確認",question:"試しますか？",options:[{label:"今"},{label:"後で"}]});
    const agent="Muse";
    expect((await read({agent})).channels).toEqual([]);
    expect((await pull({askId:ask.id,agent:"Other"})).status).toBe(409);
    expect((await pull({askId:ask.id})).data.messages).toEqual([]);
    const channel=(await read({agent,cardId:ask.cardId,eventId:ask.id})).selected;
    expect(channel).toBeTruthy();
    const response=await post({agent,channel});
    expect(response.data.message.status).toBe("queued");
    expect((await pull({channelId:"other-0001"})).data.messages).toEqual([]);
    expect((await pull()).data.messages).toHaveLength(1);
    const reply={action:"reply",replyTo:"req-98765",text:"図解を用意します",requestId:"feedback-0001"};
    expect((await pull({...reply,channelId:"other-0001"})).status).toBe(404);
    expect((await pull({ack:["req-98765"]})).data.messages).toEqual([]);
    expect((await pull(reply)).status).toBe(200);
    expect((await pull(reply)).status).toBe(200);
    expect((await pull({...reply,text:"new text"})).status).toBe(409);
    const t=await read({agent,channel});
    expect(t.messages.map(m=>m.role)).toEqual(["owner","agent"]);
    expect(t.messages.at(-1)?.text).toBe(reply.text);
    expect(app.inbox!.get(ask.id)?.status).toBe("pending");
    expect((await call("/api/history")).data.items).toEqual([]);
    expect(sent()).toHaveLength(0);
    let now=0;
    const inbox=new InboxChats(app.inbox!, new ChatLog(null),()=>now);
    inbox.handle({agent,action:"poll",channelId:"channel-988"});
    expect(inbox.addBots([])[0]?.name).toBe(agent);
    now=91_000;
    expect(inbox.list(agent)).toEqual([]);
    app.inbox?.dispose();
  });
  test("a same-name inbox card cannot land in an Orca chat. Filter answers before taking the history limit",async()=>{
    const {read,call,app}=local();
    const row={agent:"Forge",source:"orca" as const,kind:"decide" as const,cardId:"orca:Forge:10",itemNumber:10,title:"前の問い",summary:"選択"};
    app.providerRegistry.history.add({...row,answeredAt:42});
    for(let n=0;n<111;n++)app.providerRegistry.history.add({...row,answeredAt:n+100,agent:"Other"});
    const {ask}=app.inbox!.create({agent:"Forge",title:"別の確認",question:"どちら？",options:[{label:"A"},{label:"B"}]});
    const t=await read({cardId:ask.cardId});
    expect(t.channels).toHaveLength(0);
    expect(t.history).toHaveLength(0);
    expect((await read()).history).toHaveLength(1);
    expect((await call("/api/history?agent=Forge&limit=1")).data.items[0].title).toBe(row.title);
    app.inbox?.dispose();
  });
  test("demo and disabled servers never accept live chat requests",async()=>{
    for(const opts of [{demo:true},{off:true}]){
      const t=local(opts);
      expect((await t.post()).status).toBe(403);
      expect((await t.call("/api/agent/thread",{agent:"Forge"})).status).toBe(403);
      expect(t.fixture.calls).toHaveLength(0);
    }
  });
});
