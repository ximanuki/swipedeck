import { createHash } from "node:crypto";
import type { AgentThread, ChatChannel } from "../shared/agent-chat";
import { CHAT_TEXT_MAX } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import type { BotStatus, Card } from "../shared/types";
import { DispatchError } from "./card-core";
import { ChatLog, messageView, type ChatRow } from "./chat-log";
import type { GenericInbox } from "./inbox";
import { chatReference, parseJson, type OrcaAdapter, type Runner } from "./orca-adapter";
import { checkRequestId } from "./providers/registry";

export interface Destination {
  channel: ChatChannel;
  matches?: boolean;
  chatId?: string;
  botId?: string;
  recent?: AgentThread["recent"];
}
function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function messageText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > CHAT_TEXT_MAX || /[\0-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)) {
    throw new DispatchError("bad_message", "invalid message text");
  }
  return value.trim();
}
const clean = (v: unknown, max = 120) => typeof v === "string" ? v.replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, max) : "";

export class OrcaChats {
  constructor(readonly adapter: OrcaAdapter, private readonly run: Runner) {}

  async list(agent: string, card?: Card): Promise<Destination[]> {
    // Discover only sessions belonging to the chosen bot. Neither titles nor user data go into argv.
    const bots = (await this.adapter.fetchBots()).filter(b => b.name === agent);
    if (!bots.length) return [];
    if (bots.length !== 1) throw new Error("ambiguous bot");
    const bot = bots[0]!;
    const result = await this.run(["bot", "chats", "--bot", agent, "--json"]);
    if (result.code !== 0 || result.timedOut) throw new Error("unavailable");
    const { chats } = parseJson<{ chats: Array<{id: string; title?: string; home?: boolean; closed?: boolean; self?: boolean; lastActivityAt?: number; lastAsked?: string; lastSaid?: string}> }>(result.stdout);
    return chats.filter(c => !c.closed && !c.self && typeof c.id === "string" && c.id !== "new" &&
      c.id.length > 0 && c.id.length <= 256 && !/^-|[\s\x00-\x1F\x7F]/.test(c.id)).map(c => {
      const asked = clean(c.lastAsked, 800);
      const said = clean(c.lastSaid, 1000);
      return {
        channel: { key: digest("orca", bot.id, agent, c.id), source: "orca", title: clean(c.title), home: !!c.home, state: bot.paused ? "paused" : "open" },
        chatId: c.id, botId: bot.id,
        matches: !!card?.chatRef && card.chatRef === chatReference(agent, c.id),
        recent: (asked || said) && Number.isFinite(c.lastActivityAt) ? { asked, said, at: c.lastActivityAt! } : undefined,
      };
    });
  }

  /** Read our own mail without acknowledging it. Never imply that the latest unrelated chat
   * activity was a reply. Require both the actual sender and an exact conversation link. */
  async sync(agent: string, route: Destination, log: ChatLog) {
    const owner = log.forChannel(route.channel.key).filter(r => r.role === "owner" && r.thread);
    if (!owner.length) return;
    const result = await this.run(["orchestration","inbox","--terminal",this.adapter.sender,"--limit","100","--full","--json"]);
    if (result.code !== 0 || result.timedOut) return;
    const { messages } = parseJson<{messages: Record<string, unknown>[] }>(result.stdout);
    const updates = new Map<string, ChatRow>();
    for (const m of messages) {
      if (m.to_handle !== this.adapter.sender || (m.from_handle !== "bot:" + agent && m.from_handle !== "bot:" + route.botId)) continue;
      const parent = owner.find(r => (r.thread && r.thread === m.thread_id) ||
        (r.mailId && (r.mailId === m.reply_to || r.mailId === m.in_reply_to || r.mailId === m.reply_to_id)));
      if (!parent || typeof m.id !== "string" || !m.id || typeof m.body !== "string" || !m.body.trim()) continue;
      const id = digest("mail", route.channel.key, m.id);
      if (log.find(id)) continue;
      const ms = typeof m.created_at === "number" ? m.created_at : Date.parse(String(m.created_at));
      updates.set(id, {id, role: "agent", agent, channel: parent.channel, title: parent.title, replyTo: parent.id,
        source: "orca", text: m.body.slice(0, CHAT_TEXT_MAX), at: Number.isFinite(ms) && ms >= parent.at ? ms : Date.now(), status:"received"});
      updates.set(parent.id, {...parent, status: "received"});
    }
    log.save(...updates.values());
  }
}

// Inbox agents opt in by polling a named channel. Merely submitting an ask never
// gives another process permission to receive free-form messages addressed to it.
type ActiveChannel = { agent: string; title: string; expires: number; asks: Set<string> };
export class InboxChats {
  private active = new Map<string,ActiveChannel>();
  constructor(private inbox: GenericInbox, private log: ChatLog, private now = Date.now) {}
  private prune() {
    for (const [k,c] of this.active) if (c.expires <= this.now()) this.active.delete(k);
  }
  addBots(bots: BotStatus[]) {
    this.prune();
    const result = bots.slice();
    for (const {agent} of this.active.values()) if (!result.some(b => b.name === agent)) {
      result.push({id:"inbox:"+agent,name:agent,chats:1,paused:false,needsYou:0,inProgress:0,led:"idle"});
    }
    return result;
  }
  list(agent: string, card?: Card): Destination[] {
    this.prune();
    const out: Destination[] = [];
    for (const [key,c] of this.active) if (c.agent === agent) {
      out.push({channel:{key,source:"inbox",title:c.title,state:"open"},matches: !!card && c.asks.has(card.id)});
    }
    return out;
  }
  handle(input: unknown) {
    if (!input || typeof input !== "object") throw new DispatchError("bad_body","object required");
    const raw = input as Record<string,unknown>;
    const agent = raw.agent;
    if (!isValidBotName(agent)) throw new DispatchError("bad_agent","invalid agent");
    const id = checkRequestId(raw.channelId);
    const channel = digest("inbox", agent, id);
    if (raw.action === "poll") {
      this.prune();
      const old = this.active.get(channel);
      if (!old && this.active.size >= 128) throw new DispatchError("channel_limit", "too many channels",429);
      const title = clean(raw.session) || old?.title || agent;
      const asks = new Set(old?.asks);
      if (raw.askId !== undefined) {
        const ask = typeof raw.askId === "string" ? this.inbox.get(raw.askId) : null;
        if (!ask || ask.agent !== agent) throw new DispatchError("wrong_agent","ask does not belong to agent",409);
        asks.add(ask.cardId);
        if (asks.size > 100) asks.delete(asks.values().next().value!);
      }
      if (raw.ack !== undefined) {
        if (!Array.isArray(raw.ack) || raw.ack.length > 50) throw new DispatchError("bad_ack","invalid ack list");
        const ack = raw.ack.map(v => this.parent(channel, v));
        this.log.save(...ack.map(row => ({...row,status:"received" as const})));
      }
      this.active.set(channel,{agent,title,asks,expires:this.now()+90_000});
      const messages = this.log.forChannel(channel).filter(m => m.status === "queued").slice(0,50).map(messageView);
      return {ok:true, messages};
    }
    if (raw.action !== "reply") throw new DispatchError("bad_action","use poll or reply");
    const parent = this.parent(channel, raw.replyTo);
    const text = messageText(raw.text);
    const replyId = digest("reply",channel,checkRequestId(raw.requestId));
    const existing = this.log.find(replyId);
    if (existing && (existing.replyTo !== parent.id || existing.text !== text)) throw new DispatchError("request_id_conflict","reply already used",409);
    if (!existing) this.log.save({...parent,status:"received"},{
      id:replyId,replyTo:parent.id,text,agent,channel,role:"agent",source:"inbox",at:this.now(),title:parent.title,status:"received",
    });
    return {ok:true};
  }
  private parent(channel: string, id: unknown): ChatRow {
    const row = this.log.find(checkRequestId(id));
    if (!row || row.channel !== channel || row.role !== "owner") throw new DispatchError("unknown_message","no such message in channel",404);
    return row;
  }
}
