// Optimistic owner-send state manager for Agent Chat.
// Pure in-memory state machine (zero DOM dependencies):
// - Immediate owner bubble insertion (`sending`) with monotonic timestamps for rapid sends
// - Seamless 1:1 reconciliation by `requestId` (zero duplicate bubbles on server receipt / poll)
// - Strict false-failure prevention: `uncertain` (504 send_unknown / network drop) NEVER becomes `failed`
// - Clear `failed` state with safe draft/attachment recovery and explicit resend support
// - Deterministic ObjectURL cleanup (zero leaks)

import type { ChatAttachment, ChatMessage, ChatQuote, ChatSend, ChatStatus } from "../shared/agent-chat";

const cloneQuote = (q: ChatQuote): ChatQuote => ({ messageId: q.messageId, role: q.role, at: q.at, snippet: q.snippet });

export type OptimisticStatus = "sending" | "uncertain" | "failed";
export type RenderChatStatus = ChatStatus | "failed";

export interface OptimisticEntry {
  id: string;
  channelKey: string;
  agent: string;
  channel: string;
  text: string;
  at: number;
  status: OptimisticStatus;
  attachments?: ChatAttachment[];
  /** Canonical server-backed attachments (never `blob:` URLs in live mode) for Resend / Restore Draft. */
  serverAttachments?: ChatAttachment[];
  ownedObjectUrls?: string[];
  payload: ChatSend;
  errorCode?: string;
}

/** Normalizes any local `blob:` preview URL back to its canonical server attachment URL in live mode. */
export function canonicalAttachment(att: ChatAttachment, isLive: boolean): ChatAttachment {
  if (isLive && (!att.url || att.url.startsWith("blob:"))) {
    return { ...att, url: `/api/agent/attachment/${att.id}` };
  }
  return { ...att };
}

export interface RenderChatMessage extends Omit<ChatMessage, "status"> {
  status: RenderChatStatus;
  optimistic?: boolean;
  errorCode?: string;
  payload?: ChatSend;
}

export interface OptimisticStoreOptions {
  now?: () => number;
  revokeObjectUrl?: (url: string) => void;
}

const CONFIRMED_SERVER_STATUSES = new Set<ChatStatus>(["accepted", "queued", "received", "demo"]);

function sameAttachmentIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

export class OptimisticChatStore {
  private readonly byChannel = new Map<string, OptimisticEntry[]>();
  private readonly now: () => number;
  private readonly revokeObjectUrl: (url: string) => void;

  constructor(opts: OptimisticStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.revokeObjectUrl =
      opts.revokeObjectUrl ??
      ((url: string) => {
        try {
          if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
        } catch {
          /* ignore */
        }
      });
  }

  private releaseUrls(entry: OptimisticEntry): void {
    if (!entry.ownedObjectUrls?.length) return;
    for (const url of entry.ownedObjectUrls) {
      this.revokeObjectUrl(url);
    }
    entry.ownedObjectUrls = undefined;
  }

  private listFor(channelKey: string): OptimisticEntry[] {
    let list = this.byChannel.get(channelKey);
    if (!list) {
      list = [];
      this.byChannel.set(channelKey, list);
    }
    return list;
  }

  /** Adds a new optimistic owner bubble in `sending` state with monotonic timestamp ordering. */
  addSending(
    input: {
      channelKey: string;
      payload: ChatSend;
      attachments?: ChatAttachment[];
      serverAttachments?: ChatAttachment[];
      ownedObjectUrls?: string[];
      lastKnownAt?: number;
    },
  ): OptimisticEntry {
    const list = this.listFor(input.channelKey);
    const prevListAt = list.length ? list[list.length - 1]!.at : 0;
    const at = Math.max(this.now(), (input.lastKnownAt ?? 0) + 1, prevListAt + 1);
    const entry: OptimisticEntry = {
      id: input.payload.requestId,
      channelKey: input.channelKey,
      agent: input.payload.agent,
      channel: input.payload.channel,
      text: input.payload.text,
      at,
      status: "sending",
      ...(input.attachments?.length ? { attachments: input.attachments.map((a) => ({ ...a })) } : {}),
      ...(input.serverAttachments?.length
        ? { serverAttachments: input.serverAttachments.map((a) => ({ ...a })) }
        : {}),
      ...(input.ownedObjectUrls?.length ? { ownedObjectUrls: [...input.ownedObjectUrls] } : {}),
      payload: {
        ...input.payload,
        ...(input.payload.attachmentIds ? { attachmentIds: [...input.payload.attachmentIds] } : {}),
        ...(input.payload.quote ? { quote: cloneQuote(input.payload.quote) } : {}),
      },
    };
    list.push(entry);
    return entry;
  }

  /**
   * Returns safe attachment descriptors for Resend or Restore Draft.
   * In live mode, NEVER returns a `blob:` ObjectURL that will be revoked on entry removal.
   */
  getRecoveryAttachments(channelKey: string, id: string, isLive: boolean): ChatAttachment[] {
    const entry = this.getEntry(channelKey, id);
    if (!entry) return [];
    const source = entry.serverAttachments?.length ? entry.serverAttachments : (entry.attachments ?? []);
    return source.map((a) => canonicalAttachment(a, isLive));
  }

  /** Removes the optimistic entry once the server confirms delivery (`accepted`/`queued`/`received`/`demo`). */
  confirm(channelKey: string, id: string): boolean {
    return this.remove(channelKey, id);
  }

  /** Marks an entry as uncertain (`504 send_unknown` / network drop) — NEVER failed. */
  markUncertain(channelKey: string, id: string): OptimisticEntry | undefined {
    const entry = this.byChannel.get(channelKey)?.find((e) => e.id === id);
    if (!entry) return undefined;
    entry.status = "uncertain";
    entry.errorCode = undefined;
    return entry;
  }

  /** Marks an entry as definitively failed (clear 4xx / 502 server refusal). */
  markFailed(channelKey: string, id: string, errorCode?: string): OptimisticEntry | undefined {
    const entry = this.byChannel.get(channelKey)?.find((e) => e.id === id);
    if (!entry) return undefined;
    entry.status = "failed";
    entry.errorCode = errorCode;
    return entry;
  }

  /** Removes a specific optimistic entry and revokes its owned ObjectURLs. */
  remove(channelKey: string, id: string): boolean {
    const list = this.byChannel.get(channelKey);
    if (!list) return false;
    const idx = list.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    const [removed] = list.splice(idx, 1);
    if (removed) this.releaseUrls(removed);
    if (list.length === 0) this.byChannel.delete(channelKey);
    return true;
  }

  /** Removes any failed optimistic entry matching the same text + attachmentIds + quote (e.g. after user re-sends recovered draft). */
  removeMatchingFailed(channelKey: string, text: string, attachmentIds?: readonly string[], quoteId?: string): void {
    const list = this.byChannel.get(channelKey);
    if (!list) return;
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i]!;
      if (
        e.status === "failed" && e.text === text && sameAttachmentIds(e.payload.attachmentIds, attachmentIds) &&
        (e.payload.quote?.messageId ?? null) === (quoteId ?? null)
      ) {
        list.splice(i, 1);
        this.releaseUrls(e);
      }
    }
    if (list.length === 0) this.byChannel.delete(channelKey);
  }

  /**
   * Reconciles optimistic entries against the latest server message list:
   * - Confirmed server rows (`accepted`/`queued`/`received`/`demo`) remove the optimistic copy and revoke URLs.
   * - Server `unknown` rows remove the local copy ONLY once local status is already `uncertain`.
   * - Server `sending` rows NEVER remove a local optimistic entry (keeps failure handling, ObjectURLs,
   *   `hasSending()`, and `beforeunload` protection intact if a mid-send poll arrives before POST settles).
   */
  reconcile(channelKey: string, serverMessages: readonly ChatMessage[]): { confirmedIds: string[] } {
    const list = this.byChannel.get(channelKey);
    if (!list || !list.length) return { confirmedIds: [] };
    const serverById = new Map<string, ChatMessage>();
    for (const m of serverMessages) serverById.set(m.id, m);

    const confirmedIds: string[] = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i]!;
      const serverMsg = serverById.get(entry.id);
      if (!serverMsg) continue;
      if (CONFIRMED_SERVER_STATUSES.has(serverMsg.status)) {
        confirmedIds.push(entry.id);
        list.splice(i, 1);
        this.releaseUrls(entry);
      } else if (serverMsg.status === "unknown" && entry.status === "uncertain") {
        // Server already persists the unconfirmed row and local state is already `uncertain`: drop local copy.
        list.splice(i, 1);
        this.releaseUrls(entry);
      }
    }
    if (list.length === 0) this.byChannel.delete(channelKey);
    return { confirmedIds };
  }

  /**
   * Produces the deduplicated display list combining server messages and active optimistic entries
   * in stable chronological/insertion order (zero duplicates by `id`).
   * Skips transient server `sending` rows whenever an active local optimistic entry owns that `id`.
   */
  merge(channelKey: string | undefined, serverMessages: readonly ChatMessage[]): RenderChatMessage[] {
    if (!channelKey) {
      return serverMessages.map((m) => ({ ...m }));
    }
    this.reconcile(channelKey, serverMessages);
    const list = this.byChannel.get(channelKey) ?? [];
    const activeLocalIds = new Set(list.map((e) => e.id));
    const out: RenderChatMessage[] = [];
    for (const m of serverMessages) {
      if (activeLocalIds.has(m.id) && (m.status === "sending" || m.status === "unknown")) continue;
      out.push({ ...m });
    }
    const seen = new Set(out.map((m) => m.id));
    for (const entry of list) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push({
        id: entry.id,
        role: "owner",
        text: entry.text,
        at: entry.at,
        status: entry.status === "uncertain" ? "unknown" : entry.status,
        ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
        ...(entry.payload.quote ? { quote: entry.payload.quote } : {}),
        optimistic: true,
        ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
        payload: entry.payload,
      });
    }
    return out;
  }

  getEntry(channelKey: string, id: string): OptimisticEntry | undefined {
    return this.byChannel.get(channelKey)?.find((e) => e.id === id);
  }

  entriesFor(channelKey: string): readonly OptimisticEntry[] {
    return this.byChannel.get(channelKey) ?? [];
  }

  hasSending(channelKey?: string): boolean {
    if (channelKey) {
      return (this.byChannel.get(channelKey) ?? []).some((e) => e.status === "sending");
    }
    for (const list of this.byChannel.values()) {
      if (list.some((e) => e.status === "sending")) return true;
    }
    return false;
  }

  hasUncertain(channelKey?: string): boolean {
    if (channelKey) {
      return (this.byChannel.get(channelKey) ?? []).some((e) => e.status === "uncertain");
    }
    for (const list of this.byChannel.values()) {
      if (list.some((e) => e.status === "uncertain")) return true;
    }
    return false;
  }

  hasAnyUnsent(): boolean {
    for (const list of this.byChannel.values()) {
      if (list.length > 0) return true;
    }
    return false;
  }

  /** Releases all tracked ObjectURLs and clears state. */
  clearAll(): void {
    for (const list of this.byChannel.values()) {
      for (const entry of list) this.releaseUrls(entry);
    }
    this.byChannel.clear();
  }
}
