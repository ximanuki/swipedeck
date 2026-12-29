// Memory-only SWR (Stale-While-Revalidate) cache for AgentThread responses.
// Strictly in-memory (never persisted to localStorage/sessionStorage), LRU-bounded,
// card-target isolated, and guarded against stale out-of-order writes.

import type { AgentThread, ChatAttachment, ChatChannel, ChatMessage, ChatQuery } from "../shared/agent-chat";

export type AgentViewMode = "live" | "sample";

export const DEFAULT_THREAD_CACHE_MAX_ENTRIES = 24;
export const DEFAULT_THREAD_CACHE_MAX_AGE_MS = 5 * 60_000;

export interface AgentThreadCacheOptions {
  maxEntries?: number;
  maxAgeMs?: number;
  now?: () => number;
}

interface CacheRecord {
  thread: AgentThread;
  storedAt: number;
  seq: number;
}

function cloneAttachment(a: ChatAttachment): ChatAttachment {
  return { ...a };
}

function cloneMessage(m: ChatMessage): ChatMessage {
  return {
    ...m,
    ...(m.attachments ? { attachments: m.attachments.map(cloneAttachment) } : {}),
    ...(m.reactions ? { reactions: m.reactions.map(r => ({ ...r })) } : {}),
    ...(m.quote ? { quote: { ...m.quote } } : {}),
  };
}

function cloneChannel(c: ChatChannel): ChatChannel {
  return { ...c };
}

export function cloneAgentThread(thread: AgentThread): AgentThread {
  return {
    ok: true,
    agent: thread.agent,
    channels: thread.channels.map(cloneChannel),
    ...(thread.selected !== undefined ? { selected: thread.selected } : {}),
    messages: thread.messages.map(cloneMessage),
    history: thread.history.map((h) => ({ ...h })),
    ...(thread.recent ? { recent: { ...thread.recent } } : {}),
    ...(thread.lastActiveAt !== undefined ? { lastActiveAt: thread.lastActiveAt } : {}),
    ...(thread.working !== undefined ? { working: thread.working } : {}),
    ...(thread.unavailable !== undefined ? { unavailable: thread.unavailable } : {}),
  };
}

function channelCacheKey(mode: AgentViewMode, agent: string, channel: string): string {
  return JSON.stringify(["channel", mode, agent, channel]);
}

function cardCacheKey(mode: AgentViewMode, agent: string, cardId: string, eventId?: string): string {
  return JSON.stringify(["card", mode, agent, cardId, eventId ?? ""]);
}

function defaultCacheKey(mode: AgentViewMode, agent: string): string {
  return JSON.stringify(["default", mode, agent]);
}

export function threadCacheKeyFor(mode: AgentViewMode, query: Pick<ChatQuery, "agent" | "cardId" | "eventId" | "channel">): string {
  if (query.channel) return channelCacheKey(mode, query.agent, query.channel);
  if (query.cardId) return cardCacheKey(mode, query.agent, query.cardId, query.eventId);
  return defaultCacheKey(mode, query.agent);
}

export class AgentThreadCache {
  private readonly entries = new Map<string, CacheRecord>();
  private readonly maxEntries: number;
  private readonly maxAgeMs: number;
  private readonly now: () => number;

  constructor(opts: AgentThreadCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries ?? DEFAULT_THREAD_CACHE_MAX_ENTRIES));
    this.maxAgeMs = Math.max(0, opts.maxAgeMs ?? DEFAULT_THREAD_CACHE_MAX_AGE_MS);
    this.now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  private putKey(key: string, thread: AgentThread, seq: number): boolean {
    const prev = this.entries.get(key);
    if (prev && seq < prev.seq) return false;
    if (prev) this.entries.delete(key);
    this.entries.set(key, {
      thread: cloneAgentThread(thread),
      storedAt: this.now(),
      seq: prev ? Math.max(prev.seq, seq) : seq,
    });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return true;
  }

  private readKey(key: string): AgentThread | undefined {
    const rec = this.entries.get(key);
    if (!rec) return undefined;
    if (this.maxAgeMs > 0 && this.now() - rec.storedAt >= this.maxAgeMs) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh LRU order.
    this.entries.delete(key);
    this.entries.set(key, rec);
    return cloneAgentThread(rec.thread);
  }

  /**
   * Reads a matching cached thread for instant SWR display.
   * Strict isolation:
   * - Card opens NEVER fall back to generic agent default cache (preserves card target verification).
   * - Explicit channel opens require exact agent + selected channel match.
   */
  get(mode: AgentViewMode, query: Pick<ChatQuery, "agent" | "cardId" | "eventId" | "channel">): AgentThread | undefined {
    if (!query.agent) return undefined;
    const key = threadCacheKeyFor(mode, query);
    const hit = this.readKey(key);
    if (!hit) return undefined;
    if (hit.agent !== query.agent) {
      this.entries.delete(key);
      return undefined;
    }
    if (query.channel && hit.selected !== query.channel) {
      this.entries.delete(key);
      return undefined;
    }
    return hit;
  }

  /**
   * Stores a verified server/demo AgentThread snapshot.
   * Rejects mismatched agent/channel payloads and older out-of-order sequences.
   */
  set(
    mode: AgentViewMode,
    query: Pick<ChatQuery, "agent" | "cardId" | "eventId" | "channel">,
    thread: AgentThread,
    seq = 0,
  ): void {
    if (!thread || thread.ok !== true || thread.agent !== query.agent) return;
    if (query.channel && thread.selected && thread.selected !== query.channel) return;
    const primaryKey = threadCacheKeyFor(mode, query);
    if (!this.putKey(primaryKey, thread, seq)) return;
    // Also index by exact selected channel so session switches & unread jumps hit 0ms SWR.
    if (thread.selected) {
      const chKey = channelCacheKey(mode, query.agent, thread.selected);
      if (chKey !== primaryKey) {
        this.putKey(chKey, thread, seq);
      }
    }
  }

  /** Updates cached threads currently showing `(mode, agent, channel)` with a confirmed message. */
  upsertMessage(
    mode: AgentViewMode,
    agent: string,
    channel: string,
    message: ChatMessage,
    seq?: number,
  ): void {
    for (const [key, rec] of this.entries) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed) || parsed[1] !== mode || parsed[2] !== agent) continue;
      if (rec.thread.selected !== channel) continue;
      const idx = rec.thread.messages.findIndex((m) => m.id === message.id);
      const cloned = cloneMessage(message);
      if (idx >= 0) {
        rec.thread.messages[idx] = cloned;
      } else {
        rec.thread.messages = [...rec.thread.messages, cloned].slice(-100);
      }
      if (seq !== undefined) rec.seq = Math.max(rec.seq, seq);
      rec.storedAt = this.now();
    }
  }

  /** Drops cached entries for a specific agent or all entries. */
  invalidate(agent?: string): void {
    if (!agent) {
      this.entries.clear();
      return;
    }
    for (const key of [...this.entries.keys()]) {
      try {
        const parsed = JSON.parse(key) as unknown[];
        if (Array.isArray(parsed) && parsed[2] === agent) this.entries.delete(key);
      } catch {
        /* ignore */
      }
    }
  }
}
