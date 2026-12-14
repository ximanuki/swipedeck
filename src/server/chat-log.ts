// The direct-message ledger is deliberately separate from answer history and pending cards.
// Reserve a request before external I/O. A crash leaves an uncertain send, never an automatic retry.
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { CHAT_TEXT_MAX, type ChatMessage, type ChatSource } from "../shared/agent-chat";
import { isValidBotName } from "../shared/bot-name";
import { REQUEST_ID_RE } from "../shared/types";
import { DispatchError } from "./card-core";
import { writeFileAtomic } from "./inbox";
import { checkStatePath } from "./security";

export type ChatTransport = "agent" | "orchestration";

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
}

const LIMIT = 500;
const isRow = (r: ChatRow) =>
  r && isValidBotName(r.agent) && typeof r.channel === "string" && /^[0-9a-f]{32}$/.test(r.channel) &&
  typeof r.title === "string" && typeof r.id === "string" && REQUEST_ID_RE.test(r.id) &&
  (r.source === "inbox" || r.source === "orca") && (r.role === "owner" || r.role === "agent") &&
  ["sending","queued","accepted","received","unknown"].includes(r.status) &&
  typeof r.text === "string" && r.text.length <= CHAT_TEXT_MAX && Number.isFinite(r.at) &&
  (r.transport === undefined || r.transport === "agent" || r.transport === "orchestration") &&
  (r.priorMatches === undefined || (typeof r.priorMatches === "number" && Number.isInteger(r.priorMatches) && r.priorMatches >= 0));

export function messageView({id, text, at, role, status}: ChatRow): ChatMessage {
  return {id, text, at, role, status};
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
    if (!updates.length) return;
    const next = this.rows.slice();
    for (const row of updates) {
      const i = next.findIndex(r => r.id === row.id);
      if (i >= 0) next[i] = row;
      else next.push(row);
    }
    while (next.length > LIMIT) {
      const i = next.findIndex(r => r.status !== "sending" && r.status !== "queued");
      if (i < 0 || updates.some(r => r.id === next[i]!.id)) throw new DispatchError("chat_full", "message queue full", 409);
      next.splice(i, 1);
    }
    this.commit(next);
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
