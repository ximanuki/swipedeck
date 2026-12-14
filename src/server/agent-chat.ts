import type { AgentThread, ChatReceipt } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import type { Card, HistoryRecord } from "../shared/types";
import { type Destination, InboxChats, messageText, normChatText, OrcaChats } from "./agent-channels";
import { DispatchError } from "./card-core";
import { ChatLog, messageView, type ChatRow } from "./chat-log";
import { checkRequestId, type ProviderRegistry } from "./providers/registry";

function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new DispatchError("bad_body","expected a JSON object");
  return raw as Record<string, unknown>;
}
function name(value: unknown) {
  if (!isValidBotName(value)) throw new DispatchError("bad_agent","invalid agent");
  return value;
}
function key(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value)) throw new DispatchError("bad_channel","invalid channel");
  return value;
}
function receipt(row: ChatRow): ChatReceipt {
  return {ok:true, agent:row.agent,channel:row.channel,message:messageView(row)};
}

export class AgentChat {
  constructor(
    private log: ChatLog,
    private registry: ProviderRegistry,
    private orca: OrcaChats | null,
    readonly inbox: InboxChats | null,
    private withReceipt: (item: HistoryRecord) => HistoryRecord,
  ) {}

  /** Resolve a card to its current source. A stale tap must not become a Home Chat send. */
  private origin(id: unknown, event: unknown, agent: string): Card | undefined {
    if (typeof id !== "string") return;
    const provider = this.registry.providers.find(p => p.enabled && p.ownsCard(id));
    const card = provider?.peekCard?.(id);
    if (card?.botName === agent && (event ?? null) === (card.eventId ?? null)) return card;
  }

  private async routes(agent: string, card?: Card) {
    const routes = this.inbox?.list(agent,card) ?? [];
    let unavailable = false;
    if (this.orca && !card?.id.startsWith("inbox:")) {
      try { routes.push(...await this.orca.list(agent,card)); }
      catch { unavailable = true; }
    }
    return {routes, unavailable};
  }

  async read(raw: unknown): Promise<AgentThread> {
    const query = object(raw);
    const agent = name(query.agent);
    const requested = query.channel === undefined ? undefined : key(query.channel);
    const card = this.origin(query.cardId,query.eventId,agent);
    const fromCard = query.cardId !== undefined;
    const source = !fromCard ? undefined : String(query.cardId).startsWith("inbox:") ? "inbox" : "orca";
    const {routes, unavailable} = await this.routes(agent,card);
    // Keep old sessions readable, but closed sessions cannot be used as destinations.
    for (const row of this.log.forAgent(agent)) {
      if (!routes.some(r => r.channel.key === row.channel)) {
        routes.push({channel:{key:row.channel,source:row.source,title:row.title,state:"offline"}});
      }
    }
    const available = routes.filter(r => !source || r.channel.source === source);
    const matched = available.filter(r => r.matches);
    const current = available.filter(r => r.channel.state !== "offline");
    // A rail tap may land in Home. From a card, require the exact originating
    // thread (including the zero/ambiguous case). A manual choice is explicit.
    let choice = available.find(r => r.channel.key === requested);
    if (!requested && fromCard && matched.length === 1) choice = matched[0];
    if (!requested && !fromCard) {
      if (current.length === 1) choice = current[0];
      else if (current.every(r => r.channel.source === "orca")) choice = current.find(r => r.channel.home);
      if (!current.length && available.length === 1) choice = available[0];
    }
    let working = false;
    if (choice?.chatId && this.orca) {
      try { ({ working } = await this.orca.sync(agent,choice,this.log)); }
      catch { /* The ledger and the agent's latest preview are still readable. */ }
    }
    const selected = choice?.channel.key;
    const messages = selected ? this.log.forChannel(selected).sort((a,b) => a.at-b.at).slice(-100).map(messageView) : [];
    const history = this.registry.historyItems(100,agent,source).map(this.withReceipt);
    return {ok:true,agent,channels:available.map(r => r.channel),selected,messages,history,recent:choice?.recent,...(working ? { working: true } : {}),unavailable};
  }

  async send(raw: unknown): Promise<ChatReceipt> {
    const query = object(raw);
    if (query.confirmSend !== true) throw new DispatchError("confirm_required","explicit send required",403);
    const agent = name(query.agent);
    const channel = key(query.channel);
    const text = messageText(query.text);
    const id = checkRequestId(query.requestId);
    const existing = () => {
      const previous = this.log.find(id);
      if (!previous) return;
      if (previous.agent !== agent || previous.channel !== channel || previous.role !== "owner" || previous.text !== text) {
        throw new DispatchError("request_id_conflict","message id already used",409);
      }
      return receipt(previous);
    };
    const replay = existing();
    if (replay) return replay;
    let target: Destination | undefined = this.inbox?.list(agent).find(r => r.channel.key === channel);
    if (!target && this.orca) {
      try { target = (await this.orca.list(agent)).find(r => r.channel.key === channel); }
      catch { throw new DispatchError("chat_unavailable","unable to verify destination",503); }
    }
    const afterLookup = existing();
    if (afterLookup) return afterLookup;
    if (!target || target.channel.state !== "open") throw new DispatchError("chat_closed","conversation no longer available",409);
    const journalMatches = target.chatId && this.orca ? await this.orca.countPriorMatches(target.chatId, text) : undefined;
    const afterAnchor = existing();
    if (afterAnchor) return afterAnchor;
    let priorMatches: number | undefined;
    if (target.chatId && journalMatches !== undefined) {
      const normalized = normChatText(text);
      let prevMax = -1;
      for (const r of this.log.forChannel(channel)) {
        if (
          r.role === "owner" &&
          r.transport === "agent" &&
          (r.status === "sending" || r.status === "accepted" || r.status === "unknown") &&
          normChatText(r.text) === normalized &&
          r.priorMatches !== undefined &&
          r.priorMatches > prevMax
        ) {
          prevMax = r.priorMatches;
        }
      }
      priorMatches = Math.max(journalMatches, prevMax + 1);
    }
    const row: ChatRow = {
      id,agent,channel,text,at:Date.now(),role:"owner",title:target.channel.title,
      source:target.channel.source,status:target.chatId ? "sending" : "queued",
    };
    if (target.chatId) {
      row.transport = "agent";
      if (priorMatches !== undefined) row.priorMatches = priorMatches;
    }
    this.log.save(row);
    if (!target.chatId) return receipt(row);
    try {
      const mailId = await this.orca!.adapter.message(agent,target.chatId,text);
      const delivered: ChatRow = {...row,status:"accepted",mailId};
      this.log.save(delivered);
      return receipt(delivered);
    } catch (e) {
      if (e instanceof DispatchError && e.code === "chat_rejected") {
        this.log.reject(id);
        throw e;
      }
      try { this.log.save({...row,status:"unknown"}); } catch { /* durable reservation remains */ }
      throw new DispatchError("send_unknown","message delivery unconfirmed",504);
    }
  }
}
