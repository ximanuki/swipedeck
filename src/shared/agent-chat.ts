import type { HistoryRecord } from "./types";

/** Messages have their own receipt and never participate in the answer queue. */
export const CHAT_TEXT_MAX = 2000;
export type ChatSource = "orca" | "inbox" | "demo";
export type ChatStatus = "sending" | "queued" | "accepted" | "received" | "unknown" | "demo";
export interface ChatMessage {
  id: string;
  role: "owner" | "agent";
  text: string;
  at: number;
  status: ChatStatus;
}
export interface ChatChannel {
  /** Server-issued opaque key. A display name or chat title is never an address. */
  key: string;
  source: ChatSource;
  title: string;
  state: "open" | "paused" | "offline";
  home?: boolean;
}
export interface ChatQuery {
  agent: string;
  /** Optional origin, used only to find a safe initial destination. */
  cardId?: string;
  eventId?: string;
  channel?: string;
}
export interface AgentThread {
  ok: true;
  agent: string;
  channels: ChatChannel[];
  selected?: string;
  messages: ChatMessage[];
  history: HistoryRecord[];
  /** A preview from the selected chat, not proof that a particular send was read. */
  recent?: { asked?: string; said?: string; at: number };
  unavailable?: boolean;
}
export interface ChatSend {
  agent: string;
  channel: string;
  text: string;
  requestId: string;
  confirmSend: true;
}
export interface ChatReceipt {
  ok: true;
  agent: string;
  channel: string;
  message: ChatMessage;
}
