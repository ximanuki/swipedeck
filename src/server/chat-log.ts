// The direct-message ledger is deliberately separate from answer history and pending cards.
// Reserve a request before external I/O. A crash leaves an uncertain send, never an automatic retry.
import { existsSync, lstatSync, readFileSync } from "node:fs";
import {
  CHAT_ATTACH_ID_RE,
  CHAT_ATTACH_MAX_COUNT,
  CHAT_ATTACH_MIME_MAX_LEN,
  CHAT_TEXT_MAX,
  isChatAttachmentKind,
  type ChatAttachment,
  type ChatMessage,
  type ChatSource,
} from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import { copyChatQuote, isChatQuote } from "../shared/chat-quote";
import { REQUEST_ID_RE } from "../shared/types";
import { DispatchError } from "./card-core";
import { writeFileAtomic } from "./inbox";
import { checkStatePath } from "./security";

export type ChatTransport = "agent" | "orchestration";
export const CHAT_WIRE_TEXT_MAX = CHAT_TEXT_MAX + 4096;

export interface ChatRow extends ChatMessage {
  agent: string;
  channel: string;
  title: string;
  source: ChatSource;
  /** These provider identifiers never leave the server. */
  mailId?: string;
  thread?: string;
  replyTo?: string;
  transport?: ChatTransport;
  priorMatches?: number;
  /** Server-only wire payload sent to Orca (may include local attachment paths). Never exposed by messageView(). */
  wireText?: string;
  /**
   * Server-only. Which of its turn's replies an Orca reply bubble holds: `count` replies from the
   * `from`-th, counted the way `orca agent read` lists them (Orca gives no ID or time per reply).
   * Later syncs place replies by this position, never by comparing texts again.
   */
  replySpan?: ReplySpan;
  /**
   * Server-only. When a reply bubble reached the ledger, set only when that is later than `at` (a
   * reply found after the owner had moved on, dated back to where it belongs). Unread counts use
   * the later of the two, so a reply dated back is still new to the owner.
   */
  placedAt?: number;
}

export interface ReplySpan { from: number; count: number }

const isReplySpan = (s: ReplySpan) =>
  !!s && typeof s === "object" && Number.isInteger(s.from) && s.from >= 0 && Number.isInteger(s.count) && s.count >= 1;

const isAttachmentMeta = (a: ChatAttachment) =>
  !!a &&
  typeof a === "object" &&
  typeof a.id === "string" &&
  CHAT_ATTACH_ID_RE.test(a.id) &&
  typeof a.name === "string" &&
  a.name.length > 0 &&
  a.name.length <= 160 &&
  typeof a.mime === "string" &&
  a.mime.length > 0 &&
  a.mime.length <= CHAT_ATTACH_MIME_MAX_LEN &&
  isChatAttachmentKind(a.kind) &&
  typeof a.size === "number" &&
  Number.isInteger(a.size) &&
  a.size > 0 &&
  (a.url === undefined || (typeof a.url === "string" && a.url === `/api/agent/attachment/${a.id}`));

const LIMIT = 500;
/**
 * Maximum unacknowledged `queued` messages kept per channel (matches the single-poll batch cap of
 * 50). Prevents one offline/stalled conversation from filling the 500-row ledger and blocking other
 * conversations with `chat_full`.
 */
export const CHAT_CHANNEL_QUEUED_MAX = 50;
const isRow = (r: ChatRow) =>
  r && isValidBotName(r.agent) && typeof r.channel === "string" && /^[0-9a-f]{32}$/.test(r.channel) &&
  typeof r.title === "string" && typeof r.id === "string" && REQUEST_ID_RE.test(r.id) &&
  (r.source === "inbox" || r.source === "orca") && (r.role === "owner" || r.role === "agent") &&
  ["sending","queued","accepted","received","unknown"].includes(r.status) &&
  typeof r.text === "string" && r.text.length <= CHAT_TEXT_MAX && Number.isFinite(r.at) &&
  (r.transport === undefined || r.transport === "agent" || r.transport === "orchestration") &&
  (r.priorMatches === undefined || (typeof r.priorMatches === "number" && Number.isInteger(r.priorMatches) && r.priorMatches >= 0)) &&
  (r.wireText === undefined || (typeof r.wireText === "string" && r.wireText.length <= CHAT_WIRE_TEXT_MAX)) &&
  (r.replySpan === undefined || isReplySpan(r.replySpan)) &&
  (r.placedAt === undefined || (typeof r.placedAt === "number" && Number.isFinite(r.placedAt))) &&
  (r.attachments === undefined || (Array.isArray(r.attachments) && r.attachments.length <= CHAT_ATTACH_MAX_COUNT && r.attachments.every(isAttachmentMeta))) &&
  (r.quote === undefined || (r.role === "owner" && isChatQuote(r.quote)));

export function messageView(row: ChatRow): ChatMessage {
  const view = baseView(row);
  // A reply dated back to where it belongs says when it really reached the chat.
  return row.role === "agent" && row.placedAt !== undefined && row.placedAt > row.at ? { ...view, arrivedAt: row.placedAt } : view;
}

function baseView({id, text, at, role, status, attachments, quote}: ChatRow): ChatMessage {
  const quoted = quote ? { quote: copyChatQuote(quote) } : {};
  return attachments?.length
    ? {
        id,
        text,
        at,
        role,
        status,
        attachments: attachments.map((a) => ({
          id: a.id,
          name: a.name,
          mime: a.mime,
          kind: a.kind,
          size: a.size,
          url: `/api/agent/attachment/${a.id}`,
        })),
        ...quoted,
      }
    : {id, text, at, role, status, ...quoted};
}

export class ChatLog {
  private rows: ChatRow[] = [];
  private blocked = false;
  constructor(private readonly path: string | null) {
    if (!path) return;
    try {
      checkStatePath(path, "agent messages");
      if (!existsSync(path)) return;
      if (lstatSync(path).isSymbolicLink()) throw Error();
      const data = JSON.parse(readFileSync(path, "utf8"));
      if (data?.v !== 1 || !Array.isArray(data.rows) || !data.rows.every(isRow)) throw Error();
      this.rows = data.rows.slice(-LIMIT).map((r: ChatRow) =>
        r.status === "sending" ? { ...r, status: "unknown" } : r);
    } catch { this.blocked = true; }
  }

  all(): readonly ChatRow[] { return this.rows.slice(); }
  find(id: string) { return this.rows.find(r => r.id === id); }
  forAgent(agent: string) { return this.rows.filter(r => r.agent === agent); }
  forChannel(key: string) { return this.rows.filter(r => r.channel === key); }

  save(...updates: ChatRow[]): void {
    this.replace(updates, []);
  }

  /** Saves `updates` and removes the rows in `remove`, in one write. */
  replace(updates: readonly ChatRow[], remove: Iterable<string>): void {
    const gone = new Set(remove);
    if (!updates.length && !gone.size) return;
    const next = this.rows.filter(r => !gone.has(r.id));
    for (const row of updates) {
      const i = next.findIndex(r => r.id === row.id);
      if (i >= 0) next[i] = row;
      else next.push(row);
    }
    const touchedQueuedChannels = new Set<string>();
    for (const row of updates) {
      if (row.status === "queued") touchedQueuedChannels.add(row.channel);
    }
    for (const ch of touchedQueuedChannels) {
      let queuedCount = 0;
      for (const r of next) {
        if (r.channel === ch && r.status === "queued") queuedCount++;
      }
      if (queuedCount > CHAT_CHANNEL_QUEUED_MAX) {
        throw new DispatchError(
          "channel_queue_full",
          `too many pending messages for this conversation (max ${CHAT_CHANNEL_QUEUED_MAX})`,
          409,
        );
      }
    }
    while (next.length > LIMIT) {
      const i = next.findIndex(r => r.status !== "sending" && r.status !== "queued");
      if (i < 0 || updates.some(r => r.id === next[i]!.id)) throw new DispatchError("chat_full", "message queue full", 409);
      next.splice(i, 1);
    }
    this.commit(next);
  }

  /** Drops undelivered `queued` rows for a single channel (e.g. when its registration is removed). */
  removeQueuedForChannel(channelKey: string): number {
    const ids = this.rows.filter(r => r.channel === channelKey && r.status === "queued").map(r => r.id);
    if (!ids.length) return 0;
    this.replace([], ids);
    return ids.length;
  }

  reject(id: string) {
    this.commit(this.rows.filter(r => r.id !== id));
  }

  private commit(next: ChatRow[]) {
    try {
      if (this.blocked) throw Error();
      if (this.path) writeFileAtomic(this.path, JSON.stringify({v: 1, rows: next}) + "\n");
      this.rows = next;
    } catch { throw new DispatchError("chat_storage", "message storage unavailable", 503); }
  }
}
