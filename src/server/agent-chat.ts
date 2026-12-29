import {
  isOrcaResumePrompt,
  isValidReactionEmoji,
  matchesMessagePreview,
  normPreview,
  PREVIEW_ASKED_MAX,
  REACTION_EVENT_PREFIX,
  saidShownIn,
  type AgentThread,
  type ChatChannelDeleteResponse,
  type ChatQuote,
  type ChatReceipt,
} from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import {
  buildQuoteWireText,
  formatQuoteHHMM,
  makeChatQuote,
  QUOTE_OWNER_WIRE_SPEAKER,
  stripWireQuoteBlock,
} from "../shared/chat-quote";
import { REQUEST_ID_RE } from "../shared/types";
import type { Card, HistoryRecord } from "../shared/types";
import { type Destination, InboxChats, messageText, normChatText, optionalMessageText, OrcaChats, type RawAgentReadResult, unseenSaidOf } from "./agent-channels";
import { dropCutLinkTail, localMediaToWords } from "./bot-reply-attachments";
import { DispatchError } from "./card-core";
import { stripHistorySnapshot } from "./history-detail";
import {
  attachmentView,
  buildWireText,
  parseAttachmentIds,
  resolveAttachmentIds,
  sameAttachmentIds,
  stripWireAttachmentBlock,
  type ChatAttachmentStore,
} from "./chat-attachments";
import { ChatLog, messageView, type ChatRow } from "./chat-log";
import { checkRequestId, type ProviderRegistry } from "./providers/registry";

/**
 * How long a thread request waits, in all, for the journal behind the recent conversation (Orca's
 * automatic resume and the recent reply's whole text; usually 0.1–0.5 s) before it answers with
 * Orca's preview; the read goes on and serves the next poll.
 */
export const RECENT_LOOKUP_WAIT_MS = 2500;

/** `work`'s result, or undefined once `ms` has passed first (`work` goes on; its failure is dropped). */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  work.catch(() => { /* Settled by whoever reads it later. */ });
  let timer: Parameters<typeof clearTimeout>[0];
  const late = new Promise<undefined>((done) => { timer = setTimeout(done, Math.max(0, ms)); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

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
/** Reads only `quote.messageId`; every other client-declared key (snippet, role, at) is ignored. */
function parseQuoteRef(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DispatchError("bad_quote","invalid quote");
  const messageId = (value as Record<string, unknown>).messageId;
  if (typeof messageId !== "string" || !REQUEST_ID_RE.test(messageId)) throw new DispatchError("bad_quote","invalid quote");
  return messageId;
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

  private async routes(agent: string, card?: Card, opts: { bypassCache?: boolean } = {}) {
    const routes = this.inbox?.list(agent,card) ?? [];
    let unavailable = false;
    let fromCache = false;
    if (this.orca && !card?.id.startsWith("inbox:")) {
      fromCache = !opts.bypassCache && this.orca.hasFreshCache(agent);
      try { routes.push(...await this.orca.list(agent,card,opts)); }
      catch { unavailable = true; fromCache = false; }
    }
    return {routes, unavailable, fromCache};
  }

  /**
   * The quoted message must be a settled row of the same agent and channel. Missing, foreign-agent
   * and foreign-channel ids get one identical refusal so a caller cannot probe which ids exist.
   */
  private resolveQuote(agent: string, channel: string, quoteId: string): ChatQuote {
    const row = this.log.find(quoteId);
    if (!row || row.hidden || row.agent !== agent || row.channel !== channel || row.status === "sending") {
      throw new DispatchError("quote_unavailable","quoted message unavailable",409);
    }
    return makeChatQuote(row);
  }

  private computePriorMatches(channel: string, wireText: string, journalMatches: number): number {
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
    return Math.max(journalMatches, prevMax + 1);
  }

  async read(raw: unknown): Promise<AgentThread> {
    const query = object(raw);
    const agent = name(query.agent);
    const requested = query.channel === undefined ? undefined : key(query.channel);
    const card = this.origin(query.cardId,query.eventId,agent);
    const fromCard = query.cardId !== undefined;
    const source = !fromCard ? undefined : String(query.cardId).startsWith("inbox:") ? "inbox" : "orca";
    let {routes, unavailable, fromCache} = await this.routes(agent,card);
    // If a warm cache missed a card's side-chat or an explicitly requested open channel, bypass cache once.
    if (
      fromCache &&
      ((fromCard && card && !requested && !routes.some(r => r.matches)) ||
        (requested && !routes.some(r => r.channel.key === requested && r.channel.state === "open")))
    ) {
      ({routes, unavailable, fromCache} = await this.routes(agent, card, { bypassCache: true }));
    }
    // Keep old sessions readable, but closed sessions cannot be used as destinations.
    for (const row of this.log.forAgent(agent)) {
      if (!routes.some(r => r.channel.key === row.channel)) {
        routes.push({channel:{key:row.channel,source:row.source,title:row.title,state:"offline",closed:true}});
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
    // The journal page read for this request (by sync), shared by its other lookups below: null when
    // the read failed, so they never read it again.
    let journal: RawAgentReadResult | null | undefined;
    if (choice?.chatId && this.orca) {
      // The bot's latest reply in no bubble yet may be a reply sync has not placed (one sent again
      // after Orca mail cut in): let sync look for it in the journal.
      const unseenSaid = unseenSaidOf(this.log, choice);
      try { ({ working, read: journal } = await this.orca.sync(agent,choice,this.log,{ unseenSaid, saidAt: choice.recent?.at })); }
      catch { /* The ledger and the agent's latest preview are still readable. */ }
      // A turn started in Orca has no pending SwipeDeck send, so sync can skip the journal.
      working = choice.channel.state === "open" && (working || journal?.state === "working" ||
        (!journal?.state && choice.channel.working === true));
    }
    const selected = choice?.channel.key;
    const channelRows = selected ? this.log.forChannel(selected).sort((a,b) => a.at-b.at) : [];
    const repliedOwnerIds = new Set<string>();
    for (const r of channelRows) {
      if (r.role === "agent" && r.replyTo) repliedOwnerIds.add(r.replyTo);
    }
    const messages = channelRows.filter(row => !row.hidden).slice(-100).map((row) => {
      const view = messageView(row);
      return row.role === "owner" && row.source === "inbox" && repliedOwnerIds.has(row.id)
        ? { ...view, replied: true as const }
        : view;
    });
    let recent = choice?.recent;
    if (recent) {
      const wireMessages = channelRows.map((r) => ({ text: r.wireText ?? r.text }));
      // A reaction event is not a prompt, even when its hidden row has left the ledger.
      let safeAsked = recent.asked?.startsWith(REACTION_EVENT_PREFIX) ? "" : recent.asked ?? "";
      // Orca's automatic resume after a usage limit is nobody's words: show a muted line for it and
      // the real prompt before it instead. If the owner sent that exact text here, it stays theirs.
      let auto: "resume" | undefined;
      // One wait for the journal, however many lookups below need it.
      const deadline = Date.now() + RECENT_LOOKUP_WAIT_MS;
      let journalRead: Promise<RawAgentReadResult | null> | undefined;
      // The journal decides (a `user` message with exactly Orca's prompt, after the last real one);
      // when it is unreadable or holds no prompt, Orca's own `lastAsked` with that exact text does.
      if (isOrcaResumePrompt(safeAsked) && !wireMessages.some((m) => isOrcaResumePrompt(m.text))) {
        let state: Awaited<ReturnType<OrcaChats["resumeState"]>> = null;
        if (choice?.chatId && this.orca) {
          try {
            if (journal === undefined) {
              journalRead = this.orca.readChat(choice.chatId);
              const page = await within(journalRead, deadline - Date.now());
              if (page !== undefined) journal = page;
            }
            // Still unread past the wait: the read goes on for the reply lookup below.
            if (journal !== undefined) state = await this.orca.resumeState(choice.chatId, journal);
          }
          catch { /* The muted line alone still replaces the resume text. */ }
        }
        if (state?.latest !== "real") auto = "resume";
        safeAsked = state?.asked ?? "";
        // Defense in depth: a reaction event never becomes the shown prompt, whatever the journal says.
        if (safeAsked.startsWith(REACTION_EVENT_PREFIX)) safeAsked = "";
      }
      if (safeAsked) {
        if (matchesMessagePreview(wireMessages, safeAsked, PREVIEW_ASKED_MAX)) safeAsked = "";
        else {
          // Quote header first, then the attachment block: snippets never hold ASCII brackets.
          safeAsked = stripWireAttachmentBlock(stripWireQuoteBlock(safeAsked));
          if (safeAsked && matchesMessagePreview(messages, safeAsked, PREVIEW_ASKED_MAX)) safeAsked = "";
        }
      }
      let safeSaid = recent.said ?? "";
      let saidCut = recent.saidCut === true;
      if (safeSaid) {
        // Also hidden when it is the very reply sync placed last (a short last reply joined after an
        // earlier one in the same bubble); the same words in some older bubble never hide it.
        const matchedSaid = saidShownIn(wireMessages, safeSaid) || saidShownIn(messages, safeSaid) ||
          (!!selected && !!this.orca?.saidPlaced(selected, safeSaid, recent.at));
        // A local link keeps its words, as in the whole reply; a link Orca's cut splits keeps its label.
        safeSaid = matchedSaid ? "" : localMediaToWords(saidCut ? dropCutLinkTail(safeSaid) : safeSaid).trim();
      }
      // Orca's preview is one flattened line, cut at a fixed length with no mark. The chat's journal
      // holds the whole reply: it is drawn like a reply bubble, and it says whether Orca cut the
      // preview (an unreadable journal keeps the length's guess and the flattened preview).
      // A slow journal never holds the whole chat up: past RECENT_LOOKUP_WAIT_MS the preview is sent
      // as it is, and the lookup, still running, serves the next poll.
      let saidFull: string | undefined;
      let saidFullCut = false;
      if (safeSaid && choice?.chatId && this.orca) {
        try {
          const said = recent.said ?? "";
          const lookup = this.orca.saidReply(choice.chatId, said, recent.at, { mayBeCut: saidCut, read: journal !== undefined ? journal : journalRead });
          // Past the wait, the reply already found for this preview (if any) stands.
          const reply = await within(lookup, deadline - Date.now()) ?? this.orca.saidKnown(choice.chatId, said, recent.at);
          if (reply) {
            saidCut = reply.cut;
            if (reply.full) ({ full: saidFull, fullCut: saidFullCut } = reply);
          }
        } catch { /* The length's guess stands. */ }
      }
      if (!safeAsked && !safeSaid && !auto) {
        recent = undefined;
      } else {
        if (selected && safeSaid) this.saidShown.set(selected, { shown: safeSaid, orca: recent.said ?? "", at: recent.at });
        recent = {
          ...(safeAsked ? { asked: safeAsked } : {}),
          ...(safeSaid ? {
            said: safeSaid,
            ...(saidCut ? { saidCut: true as const } : {}),
            ...(saidFull ? { saidFull, ...(saidFullCut ? { saidFullCut: true as const } : {}) } : {}),
          } : {}),
          at: recent.at,
          ...(auto ? { auto } : {}),
        };
      }
    }
    // An open chat asks for these rows again and again; the answer's body is read per row (`GET /api/history/:id`).
    const history = this.registry.historyItems(100, agent, source).map((r) => stripHistorySnapshot(this.withReceipt(r)));
    const enrichedChannels = available.map((r) => {
      const ch = { ...r.channel };
      const rows = this.log.forChannel(ch.key).filter(row => !row.hidden);
      if (rows.length) {
        let newest = rows[0]!;
        let newestAt = Math.max(newest.at, newest.placedAt ?? 0);
        let hasAcceptedOwner = false;
        for (const row of rows) {
          const rowAt = Math.max(row.at, row.placedAt ?? 0);
          if (rowAt >= newestAt) {
            newest = row;
            newestAt = rowAt;
          }
          if (row.role === "owner" && row.status === "accepted") hasAcceptedOwner = true;
        }
        if (newestAt > 0 && (ch.lastActivityAt === undefined || newestAt >= ch.lastActivityAt)) {
          ch.lastActivityAt = newestAt;
          const textSnip = normPreview(localMediaToWords(newest.text), 140);
          const attSnip = !textSnip && newest.attachments?.length ? normPreview(newest.attachments[0]!.name, 80) : "";
          const snip = textSnip || attSnip;
          if (snip) ch.lastSnippet = snip;
        }
        if (ch.key !== selected && ch.state === "open" && ch.source === "orca" && hasAcceptedOwner) {
          ch.working = true;
        }
      }
      if (ch.key === selected) {
        if (working) ch.working = true;
        else if (choice?.chatId && this.orca) delete ch.working;
      }
      return ch;
    });
    return {ok:true,agent,channels:enrichedChannels,selected,messages,history,recent,...(working ? { working: true } : {}),unavailable};
  }

  /**
   * Per chat, the latest-reply line last shown and Orca's own preview behind it: the line shows a
   * link's words (and a link Orca's cut split as its label), while the report placed later is known by
   * Orca's words (see `orcaSaidShown`).
   */
  private readonly saidShown = new Map<string, { shown: string; orca: string; at: number }>();

  /**
   * Orca's own preview behind a latest-reply line `read` returned (`shown`, with the chat's activity
   * time `at`), for telling the bot's report the owner already saw; `shown` itself when unknown.
   */
  orcaSaidShown(channel: string | undefined, shown: string | undefined, at: number | undefined): string | undefined {
    const seen = channel ? this.saidShown.get(channel) : undefined;
    return seen && shown !== undefined && seen.shown === shown && seen.at === at ? seen.orca : shown;
  }

  /** MCP allows an omitted target only when the conversation is unambiguous. */
  async reactFromTool(agent: string, query: Record<string, unknown>) {
    if (!this.inbox) throw new DispatchError("inbox_disabled", "inbox unavailable", 403);
    const id = query.messageId === undefined ? undefined : checkRequestId(query.messageId);
    const requested = query.channel === undefined ? undefined : checkRequestId(query.channel);
    const match = requested && this.inbox.list(agent).find(r => this.inbox?.lookup(r.channel.key)?.channelId === requested);
    let channel = match ? match.channel.key : requested;
    if (id && !channel) channel = this.log.find(id)?.channel;
    if (!id) {
      const { routes } = await this.routes(agent);
      const active = routes.filter(r => r.channel.state === "open" && !r.channel.closed && r.channel.connected !== false &&
        (!channel || r.channel.key === channel));
      if (active.length !== 1) throw new DispatchError("choose_channel", "specify one active channel", 409);
      channel = active[0]!.channel.key;
    }
    if (!channel) throw new DispatchError("unknown_message", "no matching message", 404);
    const messageId = id ?? this.log.forChannel(channel)
      .filter(r => r.agent === agent && r.role === "owner" && !r.hidden && r.status !== "sending" && r.status !== "unknown")
      .sort((a, b) => b.at - a.at)[0]?.id;
    if (!messageId) throw new DispatchError("unknown_message", "no owner message in this channel", 404);
    return this.inbox.react(agent, channel, { ...query, messageId });
  }

  async react(raw: unknown, demo: boolean) {
    const query = object(raw);
    const agent = name(query.agent);
    const channel = key(query.channel);
    const id = checkRequestId(query.messageId);
    const { emoji, action } = query;
    if (!isValidReactionEmoji(emoji) || (action !== "add" && action !== "remove")) {
      throw new DispatchError("bad_reaction", "expected one emoji and add or remove", 400);
    }
    const target = this.log.reactionTarget(agent, channel, id);
    const result = () => ({ ok: true, message: messageView(this.log.reactionTarget(agent, channel, id)) });
    const reaction = { by: "owner" as const, emoji, at: Date.now() };
    if (action === "remove" || demo) {
      this.log.react(target, reaction, action === "remove");
      return result();
    }
    if (target.reactions?.some(r => r.by === "owner" && r.emoji === emoji)) return result();
    const excerpt = makeChatQuote(target).snippet;
    const base = { id: crypto.randomUUID(), agent, channel, title: target.title, hidden: true, role: "owner" } as const;
    if (target.source === "inbox") {
      const inbox = this.inbox;
      if (!inbox?.lookup(channel)) throw new DispatchError("chat_closed", "channel unavailable", 409);
      const at = Math.max(Date.now(), ...this.log.forChannel(channel).map(r => r.at + 1));
      if (this.log.react(target, reaction, false, { ...base, at, source: "inbox", status: "queued",
        eventEmoji: emoji, replyTo: id, text: excerpt })) inbox.wakeChannel(channel);
      return result();
    }
    const orca = this.orca;
    const route = orca && (await orca.list(agent).catch(() => {
      throw new DispatchError("chat_unavailable", "unable to verify destination", 503);
    })).find(r => r.channel.key === channel);
    if (!orca || !route?.chatId || route.channel.state !== "open") {
      throw new DispatchError("chat_closed", "channel unavailable", 409);
    }
    const who = target.role === "owner" ? QUOTE_OWNER_WIRE_SPEAKER : agent;
    const wireText = [
      REACTION_EVENT_PREFIX + emoji + "]",
      "対象発言 (" + who + " " + formatQuoteHHMM(target.at) + ", id:" + id + "):",
      "> " + excerpt,
      "（オーナーが絵文字リアクションを付けました。文脈から判断して返信・対応・リアクション返し・NO_REPLY を自由に選んでください）",
    ].join("\n");
    const prior = await orca.countPriorMatches(route.chatId, wireText);
    const event: ChatRow = { ...base, at: Date.now(), text: wireText, wireText, source: "orca", status: "sending",
      transport: "agent", priorMatches: prior === undefined ? undefined : this.computePriorMatches(channel, wireText, prior) };
    // Re-check atomically after both async lookups. A racing add can have won the reservation.
    const previous = this.log.reactionTarget(agent, channel, id);
    if (!this.log.react(previous, reaction, false, event)) return result();
    try {
      const mailId = await orca.adapter.message(agent, route.chatId, wireText);
      this.log.save({ ...event, status: "accepted", mailId });
    } catch (err) {
      if (err instanceof DispatchError && err.code === "chat_rejected") {
        // Roll back the reservation and badge together, without undoing a newer write.
        const latest = this.log.find(id);
        const restore = latest?.reactions?.includes(reaction) ? [{ ...latest, reactions: previous.reactions ?? [] }] : [];
        this.log.replace(restore, [event.id], id);
        throw err;
      }
      this.log.save({ ...event, status: "unknown" });
      throw new DispatchError("send_unknown", "reaction delivery unconfirmed", 504);
    }
    return result();
  }

  async send(raw: unknown): Promise<ChatReceipt> {
    const query = object(raw);
    if (query.confirmSend !== true) throw new DispatchError("confirm_required","explicit send required",403);
    const agent = name(query.agent);
    const channel = key(query.channel);
    const attachmentIds = parseAttachmentIds(query.attachmentIds);
    const text = attachmentIds.length > 0 ? optionalMessageText(query.text) : messageText(query.text);
    const id = checkRequestId(query.requestId);
    const quoteId = parseQuoteRef(query.quote);
    const existing = () => {
      const previous = this.log.find(id);
      if (!previous) return;
      if (
        previous.hidden || previous.agent !== agent ||
        previous.channel !== channel ||
        previous.role !== "owner" ||
        previous.text !== text ||
        !sameAttachmentIds(previous.attachments, attachmentIds) ||
        (previous.quote?.messageId ?? null) !== (quoteId ?? null)
      ) {
        throw new DispatchError("request_id_conflict","message id already used",409);
      }
      return receipt(previous);
    };
    const replay = existing();
    if (replay) return replay;

    // Refused before any save, Orca call or attachment reference: a rejected quote has no side effect.
    const quote = quoteId === undefined ? undefined : this.resolveQuote(agent, channel, quoteId);
    const resolvedAttachments = resolveAttachmentIds(attachmentIds, this.attachments);
    const publicAttachments = resolvedAttachments.length ? resolvedAttachments.map((a) => attachmentView(a)) : undefined;
    const body = resolvedAttachments.length ? buildWireText(text, resolvedAttachments) : text;
    const wireText = quote
      ? buildQuoteWireText({
          quote,
          speaker: quote.role === "owner" ? QUOTE_OWNER_WIRE_SPEAKER : agent,
          hhmm: formatQuoteHHMM(quote.at),
          body,
        })
      : body;

    let target: Destination | undefined = this.inbox?.list(agent).find(r => r.channel.key === channel);
    let usedCachedDestination = false;
    if (!target && this.orca) {
      const cached = this.orca.peekCachedDestination(agent, channel);
      if (cached && cached.channel.state === "open") {
        target = cached;
        usedCachedDestination = true;
      } else {
        const bypassCache = this.orca.hasFreshCache(agent);
        try { target = (await this.orca.list(agent, undefined, { bypassCache })).find(r => r.channel.key === channel); }
        catch { throw new DispatchError("chat_unavailable","unable to verify destination",503); }
      }
    }
    const afterLookup = existing();
    if (afterLookup) return afterLookup;
    if (!target || target.channel.state !== "open") throw new DispatchError("chat_closed","conversation no longer available",409);
    const journalMatches = target.chatId && this.orca ? await this.orca.countPriorMatches(target.chatId, wireText) : undefined;
    const afterAnchor = existing();
    if (afterAnchor) return afterAnchor;
    const priorMatches = target.chatId && journalMatches !== undefined
      ? this.computePriorMatches(channel, wireText, journalMatches)
      : undefined;
    const at = target.chatId
      ? Date.now()
      : Math.max(Date.now(), this.log.forChannel(channel).reduce((m, r) => Math.max(m, r.at), 0) + 1);
    const row: ChatRow = {
      id,agent,channel,text,at,role:"owner",title:target.channel.title,
      source:target.channel.source,status:target.chatId ? "sending" : "queued",
      ...(publicAttachments ? { attachments: publicAttachments } : {}),
      ...(quote ? { quote } : {}),
      ...(publicAttachments || quote ? { wireText } : {}),
    };
    if (target.chatId) {
      row.transport = "agent";
      if (priorMatches !== undefined) row.priorMatches = priorMatches;
    }
    this.log.save(row);
    if (attachmentIds.length > 0) this.attachments?.markReferenced(attachmentIds);
    if (!target.chatId) {
      this.inbox?.notifyOwnerMessage(row);
      return receipt(row);
    }
    try {
      const mailId = await this.orca!.adapter.message(agent,target.chatId,wireText);
      const delivered: ChatRow = {...row,status:"accepted",mailId};
      this.log.save(delivered);
      return receipt(delivered);
    } catch (e) {
      if (e instanceof DispatchError && e.code === "chat_rejected") {
        this.log.reject(id);
        this.orca!.invalidate(agent);
        this.orca!.adapter.invalidateBotsCache();
        if (usedCachedDestination) {
          let freshTarget: Destination | undefined;
          try {
            freshTarget = (await this.orca!.list(agent, undefined, { bypassCache: true })).find(r => r.channel.key === channel);
          } catch {
            throw e;
          }
          if (!freshTarget || freshTarget.channel.state !== "open" || !freshTarget.chatId) {
            throw new DispatchError("chat_closed", "conversation no longer available", 409);
          }
          const retryJournal = await this.orca!.countPriorMatches(freshTarget.chatId, wireText);
          const retryRow: ChatRow = {
            ...row,
            title: freshTarget.channel.title,
            ...(retryJournal !== undefined ? { priorMatches: this.computePriorMatches(channel, wireText, retryJournal) } : {}),
          };
          this.log.save(retryRow);
          try {
            const retryMailId = await this.orca!.adapter.message(agent, freshTarget.chatId, wireText);
            const retryDelivered: ChatRow = { ...retryRow, status: "accepted", mailId: retryMailId };
            this.log.save(retryDelivered);
            return receipt(retryDelivered);
          } catch (retryErr) {
            if (retryErr instanceof DispatchError && retryErr.code === "chat_rejected") {
              this.log.reject(id);
              throw retryErr;
            }
            try { this.log.save({ ...retryRow, status: "unknown" }); } catch { /* durable reservation remains */ }
            throw new DispatchError("send_unknown", "message delivery unconfirmed", 504);
          }
        }
        throw e;
      }
      this.orca!.invalidate(agent);
      try { this.log.save({...row,status:"unknown"}); } catch { /* durable reservation remains */ }
      throw new DispatchError("send_unknown","message delivery unconfirmed",504);
    }
  }

  deleteChannel(raw: unknown): ChatChannelDeleteResponse {
    const query = object(raw);
    const agent = name(query.agent);
    const channel = key(query.channel);
    if (!this.inbox) throw new DispatchError("unknown_channel", "no such channel", 404);
    if (!this.inbox.deleteChannel(agent, channel)) {
      throw new DispatchError("unknown_channel", "no such channel", 404);
    }
    return { ok: true, deleted: true };
  }
}
