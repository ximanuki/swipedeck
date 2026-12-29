import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { inkCenterOffsetX, visibleReaction } from "../../src/client/chat-reactions";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import { ChatLog, messageView, type ChatRow } from "../../src/server/chat-log";
import { extractAgentTurns, InboxChats, matchesUserTurn, OrcaChats, type RawAgentReadEntry, type RawAgentReadResult } from "../../src/server/agent-channels";
import type { RunResult } from "../../src/server/orca-adapter";
import {
  CHAT_EMOJI_PALETTE, STARTER_CHAT_REACTIONS, isValidReactionEmoji, REACTION_EVENT_PREFIX,
  isMailHeaderPreview,
  matchesMessagePreview,
  ORCA_RESUME_PROMPT,
  nextPollDelayMs,
  POLL_ACTIVE_MS,
  POLL_IDLE_MS,
  PREVIEW_ASKED_MAX,
  PREVIEW_SAID_MAX,
  shouldShowRecentFirst,
  type AgentThread,
  type ChatReceipt,
} from "../../src/shared/agent-chat";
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
    reads:{} as Record<string, RawAgentReadResult>,
    readError:false,
    calls:[] as string[][], body:"", mode:0, logs:[] as string[],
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
        case "agent read":{
          if(fixture.readError) return {code:1,stdout:"",stderr:"incompatible_runtime"};
          const chatId=args[2]!;
          const state=fixture.reads[chatId] ?? {orcaSessionId:chatId,kind:"chat",entries:[]};
          return ok(state);
        }
        case "agent send":{
          const textArg=args.find(a=>a.startsWith("--text="));
          fixture.body=textArg ? textArg.slice("--text=".length) : "";
          if(fixture.mode===1)return {code:1,timedOut:true,stdout:"",stderr:""};
          if(fixture.mode===2)return {code:1,stdout:"",stderr:"do-not-expose-this"};
          if(fixture.mode===3)return {code:0,stdout:"partial",stderr:""};
          if(fixture.mode===4)return ok({status:"refused",code:"agent_unavailable",message:"do-not-expose-this"});
          await Bun.sleep(4);
          return ok({status:"accepted",receipt:{requestId:"request-for-test",delivery:"admitted_submitted"}});
        }
        default: throw Error("unexpected CLI: "+args.join(" "));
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
  const sent = () => fixture.calls.filter(a=>a[0]==="agent"&&a[1]==="send");
  return {fixture,app,call,read,post,pull,sent};
}

describe("reaction emoji ink centering", () => {
  for (const stride of [1, 4]) {
    const format = stride === 1 ? "alpha" : "RGBA";
    function offset(left: number, right: number) {
      const ink = new Uint8ClampedArray(40 * 40 * stride);
      for (let x = left; x <= right; x++) ink[(20 * 40 + x + 1) * stride - 1] = 9;
      return inkCenterOffsetX(ink, 40, 40);
    }
    test(format + " centers symmetric, left-biased and right-biased ink", () => {
      expect(offset(12, 27)).toBe(0);
      expect(offset(10, 25)).toBe(2);
      expect(offset(14, 29)).toBe(-2);
    });
    test(format + " preserves half pixels and limits corrections to three pixels", () => {
      expect(offset(12, 26)).toBe(0.5);
      expect(offset(13, 27)).toBe(-0.5);
      expect(offset(6, 21)).toBe(3);
      expect(offset(22, 37)).toBe(-3);
    });
    test(format + " ignores faint pixels and transparent colors", () => {
      const ink = new Uint8ClampedArray(40 * 40 * stride).fill(8);
      if (stride === 4) ink[0] = 255;
      expect(inkCenterOffsetX(ink, 40, 40)).toBe(0);
      ink[(20 * 40 + 18) * stride - 1] = 255;
      expect(inkCenterOffsetX(ink, 40, 40)).toBe(2.5);
    });
  }
  test("sub-half-pixel bias is zero on the integer pixel grid", () => {
    // Inclusive bounds put the center on a half-pixel grid, so only zero is below 0.5.
    expect(inkCenterOffsetX(new Uint8ClampedArray([0, 255, 0]), 3, 1)).toBe(0);
  });
  test("empty or malformed buffers have no correction", () => {
    expect(inkCenterOffsetX(new Uint8ClampedArray(), 40, 40)).toBe(0);
    expect(inkCenterOffsetX(new Uint8ClampedArray(1600), 40, 40)).toBe(0);
    const bad = new Uint8ClampedArray([255, 0, 0, 255]);
    expect(inkCenterOffsetX(bad, 40, 40)).toBe(0);
    expect(inkCenterOffsetX(bad, 0, 4)).toBe(0);
    expect(inkCenterOffsetX(bad, 4, -1)).toBe(0);
  });
});

describe("chat reactions", () => {
  const url = "/api/agent/reaction";
  test("single emoji, not arbitrary text, identifiers, controls, unpaired or concatenated sequences", () => {
    const palette = Object.values(CHAT_EMOJI_PALETTE).flat();
    expect(new Set(palette).size).toBe(72);
    for (const emoji of [...STARTER_CHAT_REACTIONS, ...palette, "👨‍👩‍👧‍👦", "🇯🇵", "👍🏽", "👩🏾‍🚀"]) {
      expect(isValidReactionEmoji(emoji), emoji).toBe(true);
    }
    for (const bad of ["", " ", "a", "1", "1️⃣", "<b>", "👍👍", "👍a", "👍\n", "👀\0", "🚀‍", "🏽", "🇯", "👍".repeat(20), null, 1, []]) {
      expect(isValidReactionEmoji(bad), String(bad)).toBe(false);
    }
  });

  test("Undo reveals the original reaction or empty state without editing the confirmed data", () => {
    const original = { emoji: "👀", by: "agent", at: 20 } as const;
    for (const attached of [undefined, [], [original], [{ ...original, by: "owner" }]] as const) {
      expect(visibleReaction(attached, "👍")).toEqual({ emoji: "👍", by: "owner" });
      expect(visibleReaction(attached, undefined)).toBe(attached?.[0]);
    }
    expect(visibleReaction([{ ...original, by: "owner", at: 100 }, original])).toBe(original);
  });

  test("legacy ledgers load, views are detached, invalid badges or hidden markers fail closed", () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-reactions-"));
    try {
      const path = join(dir, "chat.json");
      const row: ChatRow = { agent: "Forge", channel: "a".repeat(32), title: "Home", source: "orca",
        id: "reaction-01", role: "owner", status: "received", text: "Continue?", at: 123 };
      const load = (fields: object) => {
        writeFileSync(path, JSON.stringify({ v: 1, rows: [{ ...row, ...fields }] }), { mode: 0o600 });
        return new ChatLog(path);
      };
      expect(messageView(load({}).find(row.id)!)).not.toHaveProperty("reactions");
      expect(() => messageView(load({ hidden: true }).find(row.id)!)).toThrow();
      for (const hidden of [0, false, null, "yes"]) expect(load({ hidden }).isCorrupt()).toBe(true);
      const all = Object.values(CHAT_EMOJI_PALETTE).flat().slice(0, 25).map((emoji, at) => ({ emoji, at, by: "owner" as const }));
      const log = load({ reactions: all.slice(0, 24) });
      const view = messageView(log.find(row.id)!);
      expect(view.reactions).toEqual([all[23]!]);
      view.reactions![0]!.at = 99;
      expect(log.find(row.id)!.reactions).toEqual([all[23]!]);
      const disk = () => JSON.parse(readFileSync(path, "utf8")).rows[0].reactions;
      expect(disk()).toHaveLength(24);
      log.save({ ...row, text: "Revised" });
      expect(disk()).toEqual([all[23]!]);
      const replacement = { emoji: "💙", at: 3, by: "agent" } as const;
      expect(log.react(row, replacement, false)).toBe(true);
      expect(disk()).toEqual([replacement]);
      for (const bad of [null, {}, [null], [all[0], all[0]], all, [{ ...all[0], by: "user" }],
        [{ ...all[0], emoji: "hi" }], [{ ...all[0], at: -1 }], [{ ...all[0], at: 1.5 }], [{ ...all[0], extra: true }]]) {
        expect(load({ reactions: bad }).isCorrupt()).toBe(true);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("neutral Orca dispatch is idempotent, hidden through restart and sync, removal never calls runner", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-badges-"));
    const path = join(dir, "history");
    const { read, call, fixture, app, sent } = local({ path });
    try {
      const channel = (await read()).selected!;
      const row: ChatRow = { agent: "Forge", channel, title: "Home", source: "orca",
        id: "reaction-01", role: "agent", status: "received", text: "Continue?", at: 123 };
      new ChatLog(path + ".messages").save(row);
      const h = local({ path });
      const body = { agent: "Forge", channel, messageId: row.id, action: "add", emoji: "🚀" };
      expect((await call(url)).status).toBe(405);
      for (const auth of ["none", "agent"] as const) expect((await call(url, body, auth)).status).toBe(403);
      for (const field of Object.keys(body)) {
        for (const value of [undefined, null, [], 1, "!", ""]) {
          expect((await h.call(url, { ...body, [field]: value })).status).toBe(400);
        }
      }
      for (const extra of [{ agent: "Other" }, { channel: "b".repeat(32) }, { messageId: "missing-01" }]) {
        expect((await h.call(url, { ...body, ...extra })).status).toBe(404);
      }
      expect(h.fixture.calls).toEqual([]);
      const responses = await Promise.all([h.call(url, body), h.call(url, body)]);
      expect(responses.map(r => r.status)).toEqual([200, 200]);
      expect(h.sent()).toHaveLength(1);
      const wire = h.fixture.body;
      expect(wire).toContain("[リアクション: 🚀]");
      expect(wire).toContain("id:reaction-01):\n> Continue?");
      expect(wire).toContain("NO_REPLY");
      const ledger = new ChatLog(path + ".messages");
      expect(ledger.find(row.id)?.reactions).toEqual([{ emoji: "🚀", by: "owner", at: expect.any(Number) }]);
      expect(ledger.all().filter(r => r.hidden)).toHaveLength(1);
      expect((await h.read()).messages).toHaveLength(1);
      h.fixture.reads["private-home"] = { orcaSessionId: "private-home", kind: "chat", state: "done", entries: [
        { kind: "message", role: "user", text: wire }, { kind: "message", role: "assistant", text: "Noted" },
      ] };
      expect((await h.read()).messages.map(m => [m.role, m.text])).toEqual([["agent", "Continue?"], ["agent", "Noted"]]);
      h.fixture.calls.length = 0;
      expect((await h.call(url, body)).status).toBe(200);
      expect((await h.call(url, { ...body, action: "remove" })).data.message.reactions).toEqual([]);
      expect(h.fixture.calls).toEqual([]);
      expect(sent()).toHaveLength(0);
      expect((await h.call(url, { ...body, emoji: "🐶" })).status).toBe(200);
      h.fixture.reads["private-home"]!.entries!.push(
        { kind: "message", role: "user", text: h.fixture.body }, { kind: "message", role: "assistant", text: "NO_REPLY" });
      expect((await h.read()).messages).toHaveLength(2);
      expect(new ChatLog(path + ".messages").all().filter(r => r.hidden).map(r => r.status)).toEqual(["received", "received"]);
      h.fixture.mode = 4;
      expect((await h.call(url, { ...body, emoji: "🎯" })).status).toBeGreaterThanOrEqual(400);
      expect(new ChatLog(path + ".messages").find(row.id)?.reactions?.map(r => r.emoji)).toEqual(["🐶"]);
      h.app.inbox?.dispose();
    } finally { app.inbox?.dispose(); rmSync(dir, { recursive: true, force: true }); }
  });

  test("chat list previews skip the hidden row of a reaction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chat-badges-"));
    const path = join(dir, "history");
    const { read, app } = local({ path });
    try {
      const channel = (await read()).channels.find(c => !c.home)!.key;
      new ChatLog(path + ".messages").save({ agent: "Forge", channel, title: "日報", source: "orca",
        id: "reaction-02", role: "agent", status: "received", text: "Continue?", at: 123 });
      const h = local({ path });
      const body = { agent: "Forge", channel, messageId: "reaction-02", action: "add", emoji: "🚀" };
      expect((await h.call(url, body)).status).toBe(200);
      const hidden = new ChatLog(path + ".messages").all().filter(r => r.hidden);
      expect(hidden.map(r => [r.status, r.channel])).toEqual([["accepted", channel]]);
      const item = (await h.read()).channels.find(c => c.key === channel)!;
      expect(item.lastSnippet).toBe("Continue?");
      expect(item.lastActivityAt).toBe(123);
      expect(item.working).toBeUndefined();
      h.app.inbox?.dispose();
    } finally { app.inbox?.dispose(); rmSync(dir, { recursive: true, force: true }); }
  });

  test("an Orca preview of a reaction event stays private without its ledger row", async () => {
    const preview = async (lastAsked: string) => {
      const { read, app, fixture } = local();
      Object.assign(fixture.chats[0]!, { lastAsked, lastActivityAt: Date.now() });
      try { return await read(); } finally { app.inbox?.dispose(); }
    };
    const plain = await preview("画面を直して");
    expect(plain.recent?.asked).toBe("画面を直して");
    expect(plain.channels.find(c => c.home)!.lastSnippet).toBe("画面を直して");
    const event = await preview(REACTION_EVENT_PREFIX + "🚀] 対象発言 (Forge 10:00, id:gone-01): > Continue?");
    expect(event.recent?.asked).toBeFalsy();
    expect(event.channels.find(c => c.home)!.lastSnippet).toBeUndefined();
    expect(JSON.stringify(event)).not.toContain("リアクション");
    // The same word typed by the owner is an ordinary prompt.
    expect((await preview("リアクションを直して")).recent?.asked).toBe("リアクションを直して");
  });

  test("automatic resume skips a reaction event in the journal and shows the real owner prompt", async () => {
    const event = REACTION_EVENT_PREFIX + "🚀] 対象発言 (Forge 10:00, id:gone-02): > Continue?";
    const thread = async (entries: RawAgentReadEntry[], mutate?: (f: ReturnType<typeof local>["fixture"]) => void) => {
      const { read, app, fixture } = local();
      Object.assign(fixture.chats[0]!, { lastAsked: ORCA_RESUME_PROMPT, lastActivityAt: Date.now() });
      fixture.reads["private-home"] = { orcaSessionId: "private-home", kind: "chat", state: "working", entries };
      mutate?.(fixture);
      try { return await read(); } finally { app.inbox?.dispose(); }
    };
    const user = (text: string): RawAgentReadEntry => ({ kind: "message", role: "user", text });
    // The hidden ledger row is gone: only the journal knows the real prompt before the event.
    const t = await thread([user("画面を直して"), user(event), user(ORCA_RESUME_PROMPT)]);
    expect(t.recent?.auto).toBe("resume");
    expect(t.recent?.asked).toBe("画面を直して");
    expect(JSON.stringify(t.recent)).not.toContain(REACTION_EVENT_PREFIX);
    // An ordinary Japanese prompt keeps working, and a lone reaction event leaves nothing to show.
    const plain = await thread([user("リアクションを直して"), user(ORCA_RESUME_PROMPT)]);
    expect(plain.recent?.auto).toBe("resume");
    expect(plain.recent?.asked).toBe("リアクションを直して");
    const only = await thread([user(event), user(ORCA_RESUME_PROMPT)]);
    expect(only.recent?.auto).toBe("resume");
    expect(only.recent?.asked).toBeFalsy();
  });

  test("a reaction event from resumeState never becomes the shown prompt (defense in depth)", async () => {
    const event = REACTION_EVENT_PREFIX + "👍] 対象発言 (Forge 10:00, id:gone-03): > Continue?";
    const original = OrcaChats.prototype.resumeState;
    const thread = async (asked: string) => {
      OrcaChats.prototype.resumeState = async () => ({ latest: "resume", asked });
      const { read, app, fixture } = local();
      Object.assign(fixture.chats[0]!, { lastAsked: ORCA_RESUME_PROMPT, lastActivityAt: Date.now() });
      fixture.reads["private-home"] = { orcaSessionId: "private-home", kind: "chat", state: "working",
        entries: [{ kind: "message", role: "user", text: ORCA_RESUME_PROMPT }] };
      try { return await read(); } finally { app.inbox?.dispose(); }
    };
    try {
      const t = await thread(event);
      expect(t.recent?.auto).toBe("resume");
      expect(t.recent?.asked).toBeFalsy();
      expect(JSON.stringify(t)).not.toContain(REACTION_EVENT_PREFIX);
      const ordinary = await thread("リアクションを直して");
      expect(ordinary.recent?.auto).toBe("resume");
      expect(ordinary.recent?.asked).toBe("リアクションを直して");
    } finally { OrcaChats.prototype.resumeState = original; }
  });

  test("demo fixture reactions survive reload in their tab without a runner", async () => {
    const { call, fixture } = local({ demo: true, off: true });
    const query = { agent: "DesignBot", demoSession: randomUUID() };
    const read = async (demoSession = query.demoSession) => (await call("/api/agent/thread", { ...query, demoSession })).data;
    const sample = await read();
    const body = { agent: query.agent, channel: sample.channel, messageId: sample.messages[1].id, action: "add", emoji: "👍" };
    expect((await call(url, body)).status).toBe(200);
    expect((await read()).messages[1].reactions[0].emoji).toBe("👍");
    expect((await read(randomUUID())).messages[1].reactions).toBeUndefined();
    expect((await call(url, { ...body, action: "remove" })).data.message.reactions).toEqual([]);
    expect(fixture.calls).toEqual([]);
  });
});

describe("direct agent messages",()=>{
  test("card pins the exact side chat via orca agent send; no answer, suppression or orchestration fallback",async()=>{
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
    expect(cmd).toEqual(["agent","send","--id","private-side","--text=先に画面を見せて。\n項目は未決です。","--json"]);
    expect(fixture.body).toBe("先に画面を見せて。\n項目は未決です。");
    expect(fixture.calls.some(a=>a[0]==="orchestration")).toBe(false);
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

  test("strict agent read sync: extracts only SwipeDeck turns, joins assistant blocks, skips NO_REPLY/mail/desktop, waits while working", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    const text="進捗を教えて。";
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        {kind:"message",role:"user",text:"デスクトップの雑談"},
        {kind:"message",role:"assistant",text:"デスクトップの返答"},
        {kind:"message",role:"user",text:"──── From: RUN:RUN_123 (run:run_123) (question) ────\nSubject: X"},
        {kind:"message",role:"assistant",text:"NO_REPLY"},
      ],
    };
    await post({channel,text,requestId:"req-strict-1"});

    // Active turn in progress: intermediate assistant message must not finalize yet.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"working",
      entries:[
        ...fixture.reads["private-home"].entries!,
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"確認中です…"},
      ],
    };
    const mid=await read({channel});
    expect(mid.working).toBe(true);
    expect(mid.messages.map(m=>[m.role,m.status])).toEqual([["owner","accepted"]]);

    // Turn finished with multiple assistant blocks + NO_REPLY noise + later desktop turn.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        ...fixture.reads["private-home"].entries!,
        {kind:"message",role:"assistant",text:"NO_REPLY"},
        {kind:"message",role:"assistant",text:"PR #364 のテストが全件通りました。\nスクリーンショットも確認済みです。"},
        {kind:"message",role:"user",text:"デスクトップ側の別件"},
        {kind:"message",role:"assistant",text:"別件の回答"},
      ],
    };
    for(let i=0;i<2;i++){
      const done=await read({channel});
      expect(done.working).toBeUndefined();
      expect(done.messages.map(m=>[m.role,m.status])).toEqual([["owner","received"],["agent","received"]]);
      expect(done.messages[1]?.text).toBe("確認中です…\n\nPR #364 のテストが全件通りました。\nスクリーンショットも確認済みです。");
      // Desktop turns and inter-agent mail never leak into SwipeDeck bubbles.
      expect(JSON.stringify(done.messages)).not.toContain("デスクトップ");
      expect(JSON.stringify(done.messages)).not.toContain("NO_REPLY");
      expect(JSON.stringify(done.messages)).not.toContain("RUN_123");
    }
    // Never touches orchestration inbox or check/--ack.
    expect(fixture.calls.some(a=>a[0]==="orchestration"||a.includes("check")||a.includes("--ack"))).toBe(false);
    app.inbox?.dispose();
  });

  test("repeated identical text uses priorMatches anchor so 2nd send never steals 1st reply (even with limited:true)", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    const text="進めて";

    // Pre-existing identical desktop turn before SwipeDeck ever sends.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",limited:true,
      entries:[
        {kind:"message",role:"user",text:"進めて"},
        {kind:"message",role:"assistant",text:"PC側の古い返答"},
      ],
    };
    await post({channel,text,requestId:"req-dup-1"});
    // Still queued (not yet in journal): must NOT steal PC's reply even when limited:true.
    const queued=await read({channel});
    expect(queued.messages.map(m=>[m.role,m.status])).toEqual([["owner","accepted"]]);

    // 1st SwipeDeck turn completes.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",limited:true,
      entries:[
        ...fixture.reads["private-home"].entries!,
        {kind:"message",role:"user",text:"進めて"},
        {kind:"message",role:"assistant",text:"1回目の返信"},
      ],
    };
    const after1=await read({channel});
    expect(after1.messages.map(m=>[m.role,m.text])).toEqual([["owner","進めて"],["agent","1回目の返信"]]);

    // 2nd identical SwipeDeck send (priorMatches = 2): while queued, must NOT steal 1st reply.
    await post({channel,text,requestId:"req-dup-2"});
    const before2=await read({channel});
    expect(before2.messages.map(m=>[m.role,m.status])).toEqual([["owner","received"],["agent","received"],["owner","accepted"]]);

    // 2nd turn completes.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",limited:true,
      entries:[
        ...fixture.reads["private-home"].entries!,
        {kind:"message",role:"user",text:"進めて"},
        {kind:"message",role:"assistant",text:"2回目の返信"},
      ],
    };
    const after2=await read({channel});
    expect(after2.messages.map(m=>[m.role,m.text,m.status])).toEqual([
      ["owner","進めて","received"],
      ["agent","1回目の返信","received"],
      ["owner","進めて","received"],
      ["agent","2回目の返信","received"],
    ]);
    app.inbox?.dispose();
  });

  test("rapid consecutive identical sends before Turn 1 appears in agent read never steal Turn 1's reply on subsequent polls", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    const text="同じ確認です";

    // Journal is still empty when both identical messages are sent back-to-back.
    fixture.reads["private-home"]={orcaSessionId:"private-home",kind:"chat",state:"done",entries:[]};
    await post({channel,text,requestId:"req-rapid-001"});
    await post({channel,text,requestId:"req-rapid-002"});

    // Poll 1: Turn 1 completes; 1st becomes received, 2nd stays accepted.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"Rapid Reply 1"},
      ],
    };
    const poll1=await read({channel});
    expect(poll1.messages.find(m=>m.id==="req-rapid-001")?.status).toBe("received");
    expect(poll1.messages.find(m=>m.id==="req-rapid-002")?.status).toBe("accepted");
    expect(poll1.messages.filter(m=>m.role==="agent")).toHaveLength(1);

    // Poll 2 (Turn 2 still not in journal): 2nd must stay accepted and NEVER steal Rapid Reply 1.
    const poll2=await read({channel});
    expect(poll2.messages.find(m=>m.id==="req-rapid-002")?.status).toBe("accepted");
    expect(poll2.messages.filter(m=>m.role==="agent").map(m=>m.text)).toEqual(["Rapid Reply 1"]);

    // Poll 3: Turn 2 completes -> 2nd receives Rapid Reply 2 cleanly.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        ...fixture.reads["private-home"].entries!,
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"Rapid Reply 2"},
      ],
    };
    const poll3=await read({channel});
    expect(poll3.messages.find(m=>m.id==="req-rapid-002")?.status).toBe("received");
    expect(poll3.messages.filter(m=>m.role==="agent").map(m=>m.text)).toEqual(["Rapid Reply 1","Rapid Reply 2"]);
    app.inbox?.dispose();
  });

  test("2nd identical send after 1st is already visible in agent read (still accepted) does not double-count priorMatches", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    const text="そのまま進めて";

    fixture.reads["private-home"]={orcaSessionId:"private-home",kind:"chat",state:"done",entries:[]};
    await post({channel,text,requestId:"req-nodbl-001"});

    // 1st message is already in journal and bot is working on it (still accepted in SwipeDeck).
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"working",
      entries:[{kind:"message",role:"user",text}],
    };
    await post({channel,text,requestId:"req-nodbl-002"});

    // Both turns finish -> priorMatches must be 0 and 1 (not 0 and 2), so both receive their exact replies.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"Reply A"},
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"Reply B"},
      ],
    };
    const res=await read({channel});
    expect(res.messages.find(m=>m.id==="req-nodbl-001")?.status).toBe("received");
    expect(res.messages.find(m=>m.id==="req-nodbl-002")?.status).toBe("received");
    expect(res.messages.filter(m=>m.role==="agent").map(m=>m.text)).toEqual(["Reply A","Reply B"]);
    app.inbox?.dispose();
  });

  test("transient countPriorMatches failure (priorMatches undefined) reserves Turn 1 so unlanded 2nd send cannot steal Reply 1", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    const text="進捗どう？";

    fixture.reads["private-home"]={orcaSessionId:"private-home",kind:"chat",state:"done",entries:[]};
    await post({channel,text,requestId:"req-fb-00001"});
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"Fallback Reply 1"},
      ],
    };
    expect((await read({channel})).messages.find(m=>m.id==="req-fb-00001")?.status).toBe("received");

    // Transient pre-send agent read outage leaves req-fb-00002 with priorMatches === undefined.
    fixture.readError=true;
    await post({channel,text,requestId:"req-fb-00002"});
    fixture.readError=false;

    // Immediately after send (Turn 2 not yet in journal): Turn 1 must be reserved, 2nd stays accepted.
    const before2=await read({channel});
    expect(before2.messages.find(m=>m.id==="req-fb-00002")?.status).toBe("accepted");
    expect(before2.messages.filter(m=>m.role==="agent").map(m=>m.text)).toEqual(["Fallback Reply 1"]);

    // Once Turn 2 lands, 2nd receives Fallback Reply 2.
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        ...fixture.reads["private-home"].entries!,
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"Fallback Reply 2"},
      ],
    };
    const after2=await read({channel});
    expect(after2.messages.find(m=>m.id==="req-fb-00002")?.status).toBe("received");
    expect(after2.messages.filter(m=>m.role==="agent").map(m=>m.text)).toEqual(["Fallback Reply 1","Fallback Reply 2"]);
    app.inbox?.dispose();
  });

  test("scrolled-off older received turn on a limited window does not block a new send with identical text and reply", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    const text="了解したら進めて";

    fixture.reads["private-home"]={orcaSessionId:"private-home",kind:"chat",state:"done",entries:[]};
    await post({channel,text,requestId:"req-evict-001"});
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",
      entries:[
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"了解"},
      ],
    };
    expect((await read({channel})).messages.find(m=>m.id==="req-evict-001")?.status).toBe("received");

    // Older turn scrolled off the 100-entry limited window before the 2nd send.
    fixture.reads["private-home"]={orcaSessionId:"private-home",kind:"chat",state:"done",limited:true,entries:[]};
    await Bun.sleep(5);
    await post({channel,text,requestId:"req-evict-002"});

    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"done",limited:true,
      entries:[
        {kind:"message",role:"user",text},
        {kind:"message",role:"assistant",text:"了解"},
      ],
    };
    const res=await read({channel});
    expect(res.messages.find(m=>m.id==="req-evict-002")?.status).toBe("received");
    expect(res.messages.filter(m=>m.role==="agent").map(m=>m.text)).toEqual(["了解","了解"]);
    app.inbox?.dispose();
  });

  test("inter-agent mail arriving after our completed turn does not stall our turn when chat state is working", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    await post({channel,text:"--check-flag\n- 箇条書き確認",requestId:"req-flag-1"});
    fixture.reads["private-home"]={
      orcaSessionId:"private-home",kind:"chat",state:"working",
      entries:[
        {kind:"message",role:"user",text:"--check-flag\n- 箇条書き確認"},
        {kind:"message",role:"assistant",text:"箇条書きを確認しました。"},
        {kind:"message",role:"user",text:"──── From: OTHER (other) (question) ────\nSubject: unrelated"},
      ],
    };
    const res=await read({channel});
    expect(res.messages.map(m=>[m.role,m.text,m.status])).toEqual([
      ["owner","--check-flag\n- 箇条書き確認","received"],
      ["agent","箇条書きを確認しました。","received"],
    ]);
    app.inbox?.dispose();
  });

  test("shortened:true user entry matches by prefix and legacy v1 orchestration rows stay readable without false matching", async()=>{
    const dir=mkdtempSync(join(tmpdir(),"sd-legacy-"));
    try{
      const path=join(dir,"answers.json");
      const first=local({path});
      const channel=(await first.read()).selected!;
      first.app.inbox?.dispose();
      const legacyText="旧形式の質問".padEnd(2000,"あ");
      // Write a legacy v1 log row (no transport / priorMatches, old orchestration thread).
      writeFileSync(path+".messages",JSON.stringify({v:1,rows:[{
        id:"legacy-row-1",role:"owner",agent:"Forge",channel,title:"Home",source:"orca",
        text:legacyText,at:1000,status:"accepted",thread:"old-uuid-1",mailId:"msg_old",
      }]})+"\n",{mode:0o600});

      const second=local({path});
      const longText="あ".repeat(120)+"末尾の追記内容です。";
      second.fixture.reads["private-home"]={
        orcaSessionId:"private-home",kind:"chat",state:"done",
        entries:[
          {kind:"message",role:"user",text:legacyText},
          {kind:"message",role:"assistant",text:"旧形式へのPC応答（誤マッチさせない）"},
        ],
      };
      // Legacy row must remain readable and never be synced as an agent-transport turn.
      const before=await second.read({channel});
      expect(before.messages).toHaveLength(1);
      expect(before.messages[0]!.text).toBe(legacyText);
      expect(before.messages[0]!.id).toBe("legacy-row-1");
      expect(before.messages[0]!.status).toBe("accepted");

      // Send a long message whose user entry comes back shortened with ellipsis.
      await second.post({channel,text:longText,requestId:"req-short-1"});
      second.fixture.reads["private-home"]={
        orcaSessionId:"private-home",kind:"chat",state:"done",
        entries:[
          ...second.fixture.reads["private-home"].entries!,
          {kind:"message",role:"user",text:"あ".repeat(60)+"…",shortened:true},
          {kind:"message",role:"assistant",text:"長文を受け取りました。"},
        ],
      };
      const after=await second.read({channel});
      expect(after.messages.map(m=>[m.id,m.role,m.status])).toEqual([
        ["legacy-row-1","owner","accepted"],
        ["req-short-1","owner","received"],
        [expect.any(String),"agent","received"],
      ]);
      expect(after.messages[2]?.text).toBe("長文を受け取りました。");
      second.app.inbox?.dispose();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  test("owner text round-trips at 10,000 UTF-16 units and rejects one more before dispatch", async()=>{
    const dir=mkdtempSync(join(tmpdir(),"sd-chat-limit-"));
    const path=join(dir,"answers.json");
    const {read,post,sent,app}=local({path});
    try {
      const channel=(await read()).selected!;
      const texts=["x".repeat(10000),"あ".repeat(10000)];
      for(const text of texts) {
        expect((await post({channel,text,requestId:randomUUID()})).status).toBe(200);
      }
      const rejected=await post({channel,text:"x".repeat(10001),requestId:randomUUID()});
      expect([rejected.status,rejected.data.code]).toEqual([400,"bad_message"]);
      expect(sent()).toHaveLength(2);
      expect(new ChatLog(path+".messages").all().map(row=>row.text)).toEqual(texts);
    } finally {
      app.inbox?.dispose();
      rmSync(dir,{recursive:true,force:true});
    }
  });

  test("closed chats, stale bot id, paused bot, missing auth, invalid text and arbitrary destinations fail closed",async()=>{
    const {read,call,post,fixture,sent,app}=local();
    const channel=(await read()).selected;
    expect((await call("/api/agent/message",{},"none")).status).toBe(403);
    expect((await call("/api/agent/thread",{},"agent")).status).toBe(403);
    expect((await call("/api/inbox/chat",{},"browser")).status).toBe(401);
    for(const text of ["","   ","\0"])expect((await post({channel,text})).status).toBe(400);
    expect((await post({channel,confirmSend:false})).status).toBe(403);
    expect((await post({channel,agent:"--to"})).status).toBe(400);
    expect((await post({channel:"private-home"})).status).toBe(400);
    fixture.paused=true;
    app.invalidateChatCache();
    expect((await post({channel})).status).toBe(409);
    fixture.paused=false;
    fixture.botId="replacement";
    app.invalidateChatCache();
    expect((await post({channel})).status).toBe(409);
    fixture.botId="forge-local";
    fixture.chats.shift();
    app.invalidateChatCache();
    expect((await post({channel})).status).toBe(409);
    expect(sent()).toHaveLength(0);
    app.inbox?.dispose();
  });

  test("one receipt survives a restart, uncertain delivery is not retried (and recovers via read), and refused fails closed",async()=>{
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
      b.fixture.mode=4;
      expect((await b.post({channel,requestId:"refused-535"})).status).toBe(502);
      expect(b.fixture.logs.join(" ")).not.toContain("do-not-expose-this");
      // Recovery: if the timed-out send actually landed and received a reply, sync recovers it.
      b.fixture.reads["private-home"]={
        orcaSessionId:"private-home",kind:"chat",state:"done",
        entries:[
          {kind:"message",role:"user",text:"先に画面を見せて。\n項目は未決です。"},
          {kind:"message",role:"assistant",text:"了解、画面を出します。"},
        ],
      };
      const recovered=await b.read({channel});
      expect(recovered.messages.find(m=>m.id==="req-98765")?.status).toBe("received");
      expect(recovered.messages.some(m=>m.role==="agent" && m.text==="了解、画面を出します。")).toBe(true);
      a.app.inbox?.dispose();b.app.inbox?.dispose();
      writeFileSync(path+".messages","invalid");
      const c=local({path});
      expect((await c.post({channel})).status).toBe(503);
      expect(c.sent()).toHaveLength(0);
      expect(readFileSync(path+".messages","utf8")).toBe("invalid");
      c.app.inbox?.dispose();
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  test("agent read failure degrades gracefully without breaking thread read", async()=>{
    const {read,post,fixture,app}=local();
    const channel=(await read()).selected;
    await post({channel,requestId:"req-read-err"});
    fixture.readError=true;
    const res=await read({channel});
    expect(res.ok).toBe(true);
    expect(res.messages).toHaveLength(1);
    expect(res.working).toBeUndefined();
    app.inbox?.dispose();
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
    expect(inbox.addBots([])[0]?.offline).toBe(false);
    expect(inbox.list(agent)[0]?.channel.connected).toBe(true);
    now=91_000;
    // U4: persistent registration stays open for offline sends, while 90s live status flips offline.
    expect(inbox.list(agent)).toHaveLength(1);
    expect(inbox.list(agent)[0]?.channel.connected).toBe(false);
    expect(inbox.list(agent)[0]?.channel.state).toBe("open");
    expect(inbox.addBots([])[0]?.offline).toBe(true);
    expect(inbox.addBots([])[0]?.chats).toBe(0);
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

  test("the thread's answers come without their bodies; opening one still returns the whole answer (#568)",async()=>{
    const {read,call,app}=local();
    const original="決めること\n"+"本文".repeat(500);
    const row={agent:"Forge",source:"orca" as const,kind:"decide" as const,cardId:"orca:Forge:10",itemNumber:10,title:"前の問い",summary:"A案",handling:"action_required" as const};
    const kept=app.providerRegistry.history.add({...row,snapshot:{question:"どちら？",original,options:[{label:"A案",recommended:true}]}});
    const listed=(await read()).history[0]!;
    expect(listed).toMatchObject({...row,id:kept.id,hasDetail:true});
    expect(listed).not.toHaveProperty("snapshot");
    // The same row as the history sheet lists, so both open the same entry.
    expect(listed).toEqual((await call("/api/history?agent=Forge")).data.items[0]);
    const detail=(await call("/api/history/"+encodeURIComponent(kept.id))).data;
    expect(detail.snapshot).toMatchObject({question:"どちら？",original,options:[{label:"A案"}]});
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

describe("agent-chat pure helpers (preview dedup, ordering, polling, turn extraction)", () => {
  test("matchesMessagePreview deduplicates multiline and >1000-char replies cleanly", () => {
    const multiline = { text: "1行目の返答です。\n\n2行目の詳細はこちらです。" };
    // Orca `bot chats` flattens newlines to spaces
    expect(matchesMessagePreview([multiline], "1行目の返答です。 2行目の詳細はこちらです。", PREVIEW_SAID_MAX)).toBe(true);
    const longReply = { text: "長文の返信テストです。".repeat(120) };
    const clippedPreview = longReply.text.slice(0, 1000);
    expect(matchesMessagePreview([longReply], clippedPreview, PREVIEW_SAID_MAX)).toBe(true);
    expect(matchesMessagePreview([longReply], longReply.text.slice(0, 80) + "…", PREVIEW_SAID_MAX)).toBe(true);
    expect(matchesMessagePreview([longReply], longReply.text.slice(0, 80) + "...", PREVIEW_SAID_MAX)).toBe(true);
    expect(matchesMessagePreview([longReply], longReply.text.slice(0, 10) + "...", PREVIEW_SAID_MAX)).toBe(false);
    expect(matchesMessagePreview([multiline], "まったく別の会話の抜粋", PREVIEW_ASKED_MAX)).toBe(false);
    expect(isMailHeaderPreview("──── From: ORCA_SESSION_ID:abc (question) ────")).toBe(true);
    expect(isMailHeaderPreview("普通のメッセージ")).toBe(false);
  });

  test("shouldShowRecentFirst absorbs <=2000ms timestamp rounding jitter", () => {
    expect(shouldShowRecentFirst(5000, [])).toBe(true);
    expect(shouldShowRecentFirst(5000, [{ at: 4000 }])).toBe(true);
    expect(shouldShowRecentFirst(6000, [{ at: 4000 }])).toBe(true);
    expect(shouldShowRecentFirst(6001, [{ at: 4000 }])).toBe(false);
  });

  test("nextPollDelayMs tightens to 3s while awaiting/working on Orca and relaxes to 12.5s when idle", () => {
    const orcaChannel = { key: "a".repeat(32), source: "orca" as const, title: "Home", state: "open" as const };
    const inboxChannel = { key: "b".repeat(32), source: "inbox" as const, title: "Desk", state: "open" as const };
    expect(nextPollDelayMs({ channels: [orcaChannel], selected: orcaChannel.key, messages: [] })).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs({ channels: [orcaChannel], selected: orcaChannel.key, messages: [{ id: "1", role: "owner", text: "hi", at: 1, status: "accepted" }] }, 2)).toBe(POLL_ACTIVE_MS);
    expect(nextPollDelayMs({ channels: [orcaChannel], selected: orcaChannel.key, messages: [{ id: "1", role: "owner", text: "hi", at: 1, status: "received" }], working: true })).toBe(POLL_ACTIVE_MS);
    expect(nextPollDelayMs({ channels: [orcaChannel], selected: orcaChannel.key, messages: [{ id: "1", role: "owner", text: "hi", at: 1, status: "received" }] })).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs({ channels: [inboxChannel], selected: inboxChannel.key, messages: [] })).toBe(POLL_ACTIVE_MS);
  });

  test("extractAgentTurns and matchesUserTurn handle tool entries, CRLF and shortened prefixes", () => {
    const entries: RawAgentReadEntry[] = [
      { kind: "message", role: "user", text: "  質問A\r\n詳細  " },
      { kind: "tool", name: "run_command" },
      { kind: "message", role: "assistant", text: "回答1" },
      { kind: "message", role: "assistant", text: "NO_REPLY" },
      { kind: "message", role: "assistant", text: "回答2" },
    ];
    const turns = extractAgentTurns(entries);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.isLastTurn).toBe(true);
    expect(turns[0]!.assistantTexts).toEqual(["回答1", "回答2"]);
    expect(matchesUserTurn("質問A\n詳細", turns[0]!)).toBe(true);
    expect(matchesUserTurn("あ".repeat(40), { userText: "あ".repeat(25) + "...", shortened: true })).toBe(true);
    expect(matchesUserTurn("あ".repeat(40), { userText: "あ".repeat(10) + "…", shortened: true })).toBe(false);
  });
});
