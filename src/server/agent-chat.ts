import {
  CHAT_ATTACH_ID_RE,
  CHAT_ATTACH_MAX_COUNT,
  matchesMessagePreview,
  PREVIEW_ASKED_MAX,
  type AgentThread,
  type ChatAttachment,
  type ChatReceipt,
} from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import type { Card, HistoryRecord } from "../shared/types";
import { type Destination, InboxChats, messageText, normChatText, optionalMessageText, OrcaChats } from "./agent-channels";
import { DispatchError } from "./card-core";
import {
  attachmentView,
  buildWireText,
  stripWireAttachmentBlock,
  type ChatAttachmentStore,
  type ResolvedChatAttachment,
} from "./chat-attachments";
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
function parseAttachmentIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new DispatchError("bad_attachments", "attachmentIds must be an array");
  if (value.length > CHAT_ATTACH_MAX_COUNT) {
    throw new DispatchError("too_many_attachments", `at most ${CHAT_ATTACH_MAX_COUNT} attachments per message`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !CHAT_ATTACH_ID_RE.test(entry) || seen.has(entry)) {
      throw new DispatchError("bad_attachments", "invalid attachment id");
    }
    seen.add(entry);
    out.push(entry);
  }
  return out;
}
function sameAttachmentIds(prev: readonly ChatAttachment[] | undefined, ids: readonly string[]): boolean {
  const existing = prev?.map((a) => a.id) ?? [];
  return existing.length === ids.length && existing.every((v, i) => v === ids[i]);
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
    private attachments: ChatAttachmentStore | null = null,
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
    const channelRows = selected ? this.log.forChannel(selected).sort((a,b) => a.at-b.at) : [];
    const messages = channelRows.slice(-100).map(messageView);
    let recent = choice?.recent;
    if (recent?.asked) {
      const wireMessages = channelRows.map((r) => ({ text: r.wireText ?? r.text }));
      const matchedAsked = matchesMessagePreview(wireMessages, recent.asked, PREVIEW_ASKED_MAX);
      const safeAsked = matchedAsked ? "" : stripWireAttachmentBlock(recent.asked);
      if (!safeAsked && !recent.said) {
        recent = undefined;
      } else {
        recent = {
          ...(safeAsked ? { asked: safeAsked } : {}),
          ...(recent.said ? { said: recent.said } : {}),
          at: recent.at,
        };
      }
    }
    const history = this.registry.historyItems(100,agent,source).map(this.withReceipt);
    return {ok:true,agent,channels:available.map(r => r.channel),selected,messages,history,recent,...(working ? { working: true } : {}),unavailable};
  }

  async send(raw: unknown): Promise<ChatReceipt> {
    const query = object(raw);
    if (query.confirmSend !== true) throw new DispatchError("confirm_required","explicit send required",403);
    const agent = name(query.agent);
    const channel = key(query.channel);
    const attachmentIds = parseAttachmentIds(query.attachmentIds);
    const text = attachmentIds.length > 0 ? optionalMessageText(query.text) : messageText(query.text);
    const id = checkRequestId(query.requestId);
    const existing = () => {
      const previous = this.log.find(id);
      if (!previous) return;
      if (
        previous.agent !== agent ||
        previous.channel !== channel ||
        previous.role !== "owner" ||
        previous.text !== text ||
        !sameAttachmentIds(previous.attachments, attachmentIds)
      ) {
        throw new DispatchError("request_id_conflict","message id already used",409);
      }
      return receipt(previous);
    };
    const replay = existing();
    if (replay) return replay;

    const resolvedAttachments: ResolvedChatAttachment[] = [];
    if (attachmentIds.length > 0) {
      if (!this.attachments) throw new DispatchError("attachments_unavailable", "attachments unavailable", 400);
      for (const attId of attachmentIds) {
        const resolved = this.attachments.resolve(attId);
        if (!resolved) throw new DispatchError("unknown_attachment", "attachment not found or expired", 400);
        resolvedAttachments.push(resolved);
      }
    }
    const publicAttachments = resolvedAttachments.length ? resolvedAttachments.map(attachmentView) : undefined;
    const wireText = resolvedAttachments.length ? buildWireText(text, resolvedAttachments) : text;

    let target: Destination | undefined = this.inbox?.list(agent).find(r => r.channel.key === channel);
    if (!target && this.orca) {
      try { target = (await this.orca.list(agent)).find(r => r.channel.key === channel); }
      catch { throw new DispatchError("chat_unavailable","unable to verify destination",503); }
    }
    const afterLookup = existing();
    if (afterLookup) return afterLookup;
    if (!target || target.channel.state !== "open") throw new DispatchError("chat_closed","conversation no longer available",409);
    const journalMatches = target.chatId && this.orca ? await this.orca.countPriorMatches(target.chatId, wireText) : undefined;
    const afterAnchor = existing();
    if (afterAnchor) return afterAnchor;
    let priorMatches: number | undefined;
    if (target.chatId && journalMatches !== undefined) {
      const normalized = normChatText(wireText);
      let prevMax = -1;
      for (const r of this.log.forChannel(channel)) {
        if (
          r.role === "owner" &&
          r.transport === "agent" &&
          (r.status === "sending" || r.status === "accepted" || r.status === "unknown") &&
          normChatText(r.wireText ?? r.text) === normalized &&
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
      ...(publicAttachments ? { attachments: publicAttachments, wireText } : {}),
    };
    if (target.chatId) {
      row.transport = "agent";
      if (priorMatches !== undefined) row.priorMatches = priorMatches;
    }
    this.log.save(row);
    if (attachmentIds.length > 0) this.attachments?.markReferenced(attachmentIds);
    if (!target.chatId) return receipt(row);
    try {
      const mailId = await this.orca!.adapter.message(agent,target.chatId,wireText);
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
