// Client-side outbox journal for crash recovery.
// Persists lightweight metadata ONLY (never free-text notes, comments, clarify text, or attachments)
// in localStorage so an ungraceful tab/WebView kill during the 8-second undo window or mid-send can
// be reconciled honestly on the next visit without ever auto-resending.

import { REQUEST_ID_RE, type Card } from "../shared/types";

export const UNSENT_STORAGE_KEY = "swipedeck.unsent.v1";
export const UNSENT_CHANNEL_NAME = "swipedeck:unsent-v1";
export const UNSENT_TTL_MS = 24 * 60 * 60 * 1000;
export const UNSENT_MAX_ITEMS = 20;
export const UNSENT_TITLE_MAX = 60;
export const UNSENT_LABEL_MAX = 40;
export const UNSENT_PING_WAIT_MS = 150;
export const UNSENT_NO_BC_GRACE_MS = 1000;

export type UnsentPhase = "pending" | "sending" | "verifying";
export type UnsentKind = "decide" | "comment" | "clarify";
export type UnsentSource = "orca" | "inbox";

export interface UnsentRecord {
  v: 1;
  requestId: string;
  tabId: string;
  cardId: string;
  source: UnsentSource;
  bot: string;
  itemNumber: number;
  askId?: string;
  askEventId?: string;
  title: string;
  kind: UnsentKind;
  summaryLabel: string;
  phase: UnsentPhase;
  createdAt: number;
  deadline: number;
  expiresAt?: number;
  hadFreeText: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface JournalOptions {
  tabId: string;
  storage?: StorageLike | null;
  now?: () => number;
  onStorageError?: (err: unknown) => void;
}

export interface RecordPendingInput {
  requestId: string;
  card: Pick<Card, "id" | "source" | "botName" | "itemNumber" | "title" | "eventId" | "expiresAt" | "practice">;
  kind: UnsentKind;
  /** Short non-free-text label (option label or clarify reason). Never pass user-typed free text. */
  summaryLabel: string;
  createdAt: number;
  deadline: number;
  hadFreeText: boolean;
  demoMode?: boolean;
}

const VALID_PHASES: readonly UnsentPhase[] = ["pending", "sending", "verifying"];
const VALID_KINDS: readonly UnsentKind[] = ["decide", "comment", "clarify"];
const VALID_SOURCES: readonly UnsentSource[] = ["orca", "inbox"];

function clipText(raw: unknown, maxChars: number): string {
  const clean = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join("")}…`;
}

export function cardSourceOf(cardId: string): UnsentSource {
  return cardId.startsWith("inbox:") ? "inbox" : "orca";
}

export function askIdOf(cardId: string): string | undefined {
  return cardId.startsWith("inbox:") && cardId.length > "inbox:".length ? cardId.slice("inbox:".length) : undefined;
}

export function shouldRecordCard(card: Pick<Card, "source" | "practice">, demoMode = false): boolean {
  if (demoMode) return false;
  if (card.source === "sandbox") return false;
  if (card.practice === true) return false;
  return true;
}

function sanitizeRecord(raw: unknown, now: number): UnsentRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  if (typeof r.requestId !== "string" || !REQUEST_ID_RE.test(r.requestId)) return null;
  if (typeof r.tabId !== "string" || r.tabId.length < 1 || r.tabId.length > 128) return null;
  if (typeof r.cardId !== "string" || r.cardId.length < 1 || r.cardId.length > 256) return null;
  if (!VALID_SOURCES.includes(r.source as UnsentSource)) return null;
  if (typeof r.bot !== "string" || r.bot.length < 1 || r.bot.length > 128) return null;
  if (typeof r.itemNumber !== "number" || !Number.isInteger(r.itemNumber) || r.itemNumber < 0) return null;
  if (!VALID_KINDS.includes(r.kind as UnsentKind)) return null;
  if (!VALID_PHASES.includes(r.phase as UnsentPhase)) return null;
  if (typeof r.createdAt !== "number" || !Number.isFinite(r.createdAt)) return null;
  if (typeof r.deadline !== "number" || !Number.isFinite(r.deadline)) return null;
  if (now - r.createdAt > UNSENT_TTL_MS) return null;
  const askId = typeof r.askId === "string" && r.askId.length > 0 && r.askId.length <= 128 ? r.askId : undefined;
  const askEventId = typeof r.askEventId === "string" && r.askEventId.length > 0 && r.askEventId.length <= 128 ? r.askEventId : undefined;
  const expiresAt = typeof r.expiresAt === "number" && Number.isFinite(r.expiresAt) ? r.expiresAt : undefined;
  // Strictly construct a clean object with only allowlisted metadata fields (never carry unknown keys).
  return {
    v: 1,
    requestId: r.requestId,
    tabId: r.tabId,
    cardId: r.cardId,
    source: r.source as UnsentSource,
    bot: r.bot,
    itemNumber: r.itemNumber,
    ...(askId ? { askId } : {}),
    ...(askEventId ? { askEventId } : {}),
    title: clipText(r.title, UNSENT_TITLE_MAX),
    kind: r.kind as UnsentKind,
    summaryLabel: clipText(r.summaryLabel, UNSENT_LABEL_MAX),
    phase: r.phase as UnsentPhase,
    createdAt: r.createdAt,
    deadline: r.deadline,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    hadFreeText: r.hadFreeText === true,
  };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export class UnsentJournal {
  readonly tabId: string;
  private readonly getStorage: () => StorageLike | null;
  private readonly now: () => number;
  private readonly onStorageError?: (err: unknown) => void;
  private storageErrorNotified = false;

  constructor(opts: JournalOptions) {
    this.tabId = opts.tabId;
    this.getStorage = opts.storage !== undefined ? () => opts.storage ?? null : defaultStorage;
    this.now = opts.now ?? Date.now;
    this.onStorageError = opts.onStorageError;
  }

  private reportError(err: unknown): void {
    if (this.storageErrorNotified) return;
    this.storageErrorNotified = true;
    try {
      this.onStorageError?.(err);
    } catch {
      /* isolate caller */
    }
  }

  /** Reads valid, non-expired entries (newest first). Never throws on corrupt JSON or blocked storage. */
  list(): UnsentRecord[] {
    const storage = this.getStorage();
    if (!storage) return [];
    let raw: string | null = null;
    try {
      raw = storage.getItem(UNSENT_STORAGE_KEY);
    } catch (e) {
      this.reportError(e);
      return [];
    }
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const now = this.now();
    const seen = new Set<string>();
    const out: UnsentRecord[] = [];
    for (const item of parsed) {
      const clean = sanitizeRecord(item, now);
      if (!clean || seen.has(clean.requestId)) continue;
      seen.add(clean.requestId);
      out.push(clean);
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out.slice(0, UNSENT_MAX_ITEMS);
  }

  private write(records: UnsentRecord[]): boolean {
    const storage = this.getStorage();
    if (!storage) return false;
    const now = this.now();
    const trimmed = records
      .filter((r) => now - r.createdAt <= UNSENT_TTL_MS)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, UNSENT_MAX_ITEMS);
    try {
      if (trimmed.length === 0) storage.removeItem(UNSENT_STORAGE_KEY);
      else storage.setItem(UNSENT_STORAGE_KEY, JSON.stringify(trimmed));
      return true;
    } catch (e) {
      this.reportError(e);
      return false;
    }
  }

  /** Synchronously records a newly scheduled action entering the undo window. */
  recordPending(input: RecordPendingInput): boolean {
    if (!shouldRecordCard(input.card, input.demoMode)) return false;
    if (!REQUEST_ID_RE.test(input.requestId)) return false;
    const askId = askIdOf(input.card.id);
    const askEventId = typeof input.card.eventId === "string" && input.card.eventId ? input.card.eventId : undefined;
    const rec: UnsentRecord = {
      v: 1,
      requestId: input.requestId,
      tabId: this.tabId,
      cardId: input.card.id,
      source: cardSourceOf(input.card.id),
      bot: input.card.botName,
      itemNumber: input.card.itemNumber,
      ...(askId ? { askId } : {}),
      ...(askEventId ? { askEventId } : {}),
      title: clipText(input.card.title, UNSENT_TITLE_MAX),
      kind: input.kind,
      summaryLabel: clipText(input.summaryLabel, UNSENT_LABEL_MAX),
      phase: "pending",
      createdAt: input.createdAt,
      deadline: input.deadline,
      ...(typeof input.card.expiresAt === "number" && Number.isFinite(input.card.expiresAt) ? { expiresAt: input.card.expiresAt } : {}),
      hadFreeText: input.hadFreeText === true,
    };
    const next = [rec, ...this.list().filter((x) => x.requestId !== rec.requestId)];
    return this.write(next);
  }

  /** Synchronously advances an entry's phase to sending or verifying. */
  markPhase(requestId: string, phase: Exclude<UnsentPhase, "pending">): boolean {
    if (!REQUEST_ID_RE.test(requestId)) return false;
    const existing = this.list();
    let found = false;
    const next = existing.map((r) => {
      if (r.requestId !== requestId) return r;
      found = true;
      return { ...r, phase };
    });
    if (!found) return false;
    return this.write(next);
  }

  /** Removes a single entry by requestId (on sent confirmation, undo, definitive failure, or user dismiss). */
  remove(requestId: string): boolean {
    const existing = this.list();
    const next = existing.filter((r) => r.requestId !== requestId);
    if (next.length === existing.length) return false;
    return this.write(next);
  }

  /** Removes entries targeting the same (cardId, askEventId/askId) after a manual re-answer is confirmed sent. */
  removeForTarget(cardId: string, askEventId?: string, askId?: string): number {
    const existing = this.list();
    const next = existing.filter((r) => {
      if (r.cardId !== cardId) return true;
      if (r.askEventId !== undefined || askEventId !== undefined) {
        return (r.askEventId ?? null) !== (askEventId ?? null);
      }
      if (r.askId !== undefined || askId !== undefined) {
        return (r.askId ?? null) !== (askId ?? null);
      }
      return false;
    });
    const removed = existing.length - next.length;
    if (removed > 0) this.write(next);
    return removed;
  }

  /** Clears all journal entries (user "Dismiss all"). */
  clear(): boolean {
    return this.write([]);
  }
}

export interface PeerTabMonitor {
  probeActiveTabs(): Promise<{ supported: boolean; aliveTabs: Set<string>; activeRequestIds: Set<string> }>;
  close(): void;
}

/**
 * Coordinates live tabs via BroadcastChannel so a second tab opening never flags an entry whose
 * 8-second undo timer is still running in another open tab. Falls back cleanly when unavailable.
 */
export function createPeerTabMonitor(opts: {
  tabId: string;
  getActiveRequestIds: () => string[];
  channelName?: string;
  waitMs?: number;
}): PeerTabMonitor {
  const name = opts.channelName ?? UNSENT_CHANNEL_NAME;
  const waitMs = opts.waitMs ?? UNSENT_PING_WAIT_MS;
  let ch: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel === "function") ch = new BroadcastChannel(name);
  } catch {
    ch = null;
  }
  const waiters = new Set<(msg: { tabId: string; activeRequestIds: string[] }) => void>();

  if (ch) {
    ch.addEventListener("message", (ev: MessageEvent) => {
      const data = ev.data as { type?: string; from?: string; tabId?: string; activeRequestIds?: unknown } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "ping" && data.from && data.from !== opts.tabId) {
        try {
          ch?.postMessage({ type: "alive", tabId: opts.tabId, activeRequestIds: opts.getActiveRequestIds() });
        } catch {
          /* ignore channel post error */
        }
      } else if (data.type === "alive" && typeof data.tabId === "string" && data.tabId !== opts.tabId) {
        const ids = Array.isArray(data.activeRequestIds)
          ? data.activeRequestIds.filter((x): x is string => typeof x === "string")
          : [];
        for (const fn of waiters) fn({ tabId: data.tabId, activeRequestIds: ids });
      }
    });
  }

  return {
    async probeActiveTabs() {
      if (!ch) return { supported: false, aliveTabs: new Set<string>(), activeRequestIds: new Set<string>() };
      const aliveTabs = new Set<string>();
      const activeRequestIds = new Set<string>();
      const onReply = (msg: { tabId: string; activeRequestIds: string[] }) => {
        aliveTabs.add(msg.tabId);
        for (const id of msg.activeRequestIds) activeRequestIds.add(id);
      };
      waiters.add(onReply);
      try {
        ch.postMessage({ type: "ping", from: opts.tabId });
        await new Promise((r) => setTimeout(r, waitMs));
      } catch {
        /* channel closed */
      } finally {
        waiters.delete(onReply);
      }
      return { supported: true, aliveTabs, activeRequestIds };
    },
    close() {
      waiters.clear();
      try {
        ch?.close();
      } catch {
        /* ignore */
      }
      ch = null;
    },
  };
}
