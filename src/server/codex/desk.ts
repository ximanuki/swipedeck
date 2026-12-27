// Opt-in development desk. No public route may create or retarget a binding.
// The only source of a target is thread/start in this desk's private directory.
import { randomUUID } from "node:crypto";
import type { CodexReceipt, HistoryRecord } from "../../shared/types";
import { isInboxId, type GenericInbox, type InboxAskView, type InboxResolution } from "../inbox";

export interface Question {
  title: string;
  question: string;
  context: string;
  options: { label: string; detail: string }[];
}
export interface DedicatedThread { id: string; firstTurn: string }
export interface Binding extends DedicatedThread {
  version: 1;
  question: Question;
  key: string;
  preview: boolean;
  askId?: string;
  dispatchId?: string;
  resumedTurn?: string;
  receipt?: CodexReceipt;
}

export interface ResumeHooks {
  /** A durable fence immediately before turn/start. Never resend past it. */
  beforeStart(): string;
  /** Requires a matching turn/started (or a matching completed turn). */
  onStarted(thread: string, turn: string): void;
}
export type Resume = (target: DedicatedThread, answer: InboxResolution, hooks: ResumeHooks) => Promise<string>;

export class ConversationChanged extends Error {}
export const uuid = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

function line(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || [...value].length > max || /[\u0000-\u001f\u007f]/.test(value))
    throw new Error("Invalid question field");
  return value.trim().replace(/\s+/g, " ");
}

/** Select plain text fields only. No links, media paths, commands or routing from the model. */
export function parseQuestion(value: unknown): Question {
  const q = value as Question;
  if (!q || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) throw new Error("Expected 2–4 choices");
  const options = q.options.map(o => ({ label: line(o?.label, 64), detail: line(o?.detail, 35) }));
  if (new Set(options.map(o => o.label.normalize("NFKC"))).size !== options.length) throw new Error("Duplicate labels");
  return { title: line(q.title, 80), question: line(q.question, 160), context: line(q.context, 400), options };
}

export function bind(thread: DedicatedThread, question: Question, preview = false): Binding {
  if (!uuid(thread.id) || !uuid(thread.firstTurn)) throw new Error("Invalid conversation");
  return { version: 1, id: thread.id, firstTurn: thread.firstTurn, key: randomUUID(), preview, question: parseQuestion(question) };
}

export function loadBinding(raw: unknown): Binding {
  const b = raw as Binding;
  const receipt = b?.receipt, issue = receipt?.issue;
  const timestamps = [receipt?.savedAt, receipt?.receivedAt, receipt?.resumedAt, receipt?.completedAt];
  if (timestamps.some(ms => ms !== undefined && (!Number.isSafeInteger(ms) || ms <= 0 || ms > 8.64e15)) ||
      (receipt?.response !== undefined && (typeof receipt.response !== "string" || !receipt.completedAt)) ||
      (receipt?.completedAt && (!receipt.response || issue)) ||
      (issue !== undefined && !["unavailable", "changed", "uncertain", "interrupted", "storage"].includes(issue)) ||
      (issue === "uncertain" && !b?.dispatchId) || (issue === "interrupted" && !b?.resumedTurn) ||
      ((issue === "changed" || issue === "unavailable") && b?.dispatchId))
    throw new Error("Invalid receipt state");
  if (!b || b.version !== 1 || !uuid(b.id) || !uuid(b.firstTurn) || !uuid(b.key) || typeof b.preview !== "boolean" ||
      (b.askId !== undefined && !isInboxId(b.askId)) || (b.dispatchId !== undefined && !uuid(b.dispatchId)) ||
      (b.resumedTurn !== undefined && !uuid(b.resumedTurn)) || (b.receipt && !Number.isFinite(b.receipt.savedAt)) ||
      (b.receipt && !b.askId) || (b.dispatchId && !b.receipt?.receivedAt) || (b.resumedTurn && !b.dispatchId) ||
      (b.receipt?.resumedAt && !b.resumedTurn) || (b.receipt?.completedAt && !b.receipt.resumedAt))
    throw new Error("Invalid desk state");
  return { ...b, question: parseQuestion(b.question) };
}

export interface DeskOptions {
  inbox: GenericInbox;
  binding: Binding;
  save(value: Binding): void;
  publish(): void;
  resume: Resume;
  now?: () => number;
}

export class CodexDesk {
  private binding: Binding;
  private unsubscribe?: () => void;
  private running?: Promise<void>;
  private disposed = false;
  private storageFailed = false;

  constructor(private options: DeskOptions) {
    this.binding = loadBinding(options.binding);
  }

  private get now() { return (this.options.now ?? Date.now)(); }
  private get session() { return this.binding.preview ? "動作見本" : "SwipeDuck 専用"; }

  private commit(patch: Partial<Binding>): void {
    const next = { ...this.binding, ...patch };
    try {
      this.options.save(next);
    } catch {
      this.storageFailed = true;
      throw new Error("Receipt storage unavailable");
    }
    this.binding = next;
  }

  private notify() {
    try { this.options.publish(); } catch { /* A disconnected screen cannot break delivery. */ }
  }

  private receipt(update: Partial<CodexReceipt>, extra: Partial<Binding> = {}) {
    this.commit({ ...extra, receipt: { ...this.binding.receipt!, ...update } });
    this.notify();
  }

  /** The answer is durable even if the connector has not yet read it. */
  forHistory(row: HistoryRecord): CodexReceipt | undefined {
    const b = this.binding;
    if (!b.askId || row.source !== "inbox" || row.agent !== "Codex" || row.kind === "cancelled" || row.cardId !== "inbox:" + b.askId) return;
    const r = b.receipt ?? { savedAt: row.answeredAt };
    if (r.savedAt !== row.answeredAt) return;
    return { ...r, ...(b.preview ? { preview: true } : {}), ...(this.storageFailed ? { issue: "storage" as const } : {}) };
  }

  /** Subscribe, then check the durable record. This closes the restart/event race. */
  connect(): InboxAskView {
    if (this.disposed || this.unsubscribe) throw new Error("Already connected or closed");
    const { inbox } = this.options;
    const b = this.binding;
    const q = b.question;
    const ask = b.askId ? inbox.get(b.askId) : inbox.create({
      agent: "Codex", session: this.session, title: q.title,
      idempotencyKey: b.key, context: q.context,
      erabo: { question: {
        id: "owner-decision", title: q.question, requireExplicit: true, preselect: false,
        subtitle: [...q.context].length <= 140 ? q.context : [...q.context].slice(0, 132).join("") + "…",
        options: q.options.map((o, i) => ({ id: String(i + 1), title: o.label, desc: o.detail })),
      } },
    }).ask;
    if (!ask || !this.matches(ask)) throw new Error("Question binding mismatch");
    if (!b.askId) this.commit({ askId: ask.id });
    this.unsubscribe = inbox.onChange(e => {
      if (e.type === "ask_resolved" && e.askId === ask.id) this.pickUp();
    });
    this.pickUp();
    return ask;
  }

  private matches(a: InboxAskView) {
    const b = this.binding;
    const sameSession = a.session === this.session || (!b.preview && a.session === "SwipeDeck 専用");
    return a.agent === "Codex" && a.idempotencyKey === b.key && sameSession &&
      (!b.askId || a.id === b.askId) && a.title === b.question.title && a.questions.length === 1 &&
      a.questions[0]?.prompt === b.question.question && a.questions[0].options.length === b.question.options.length &&
      a.questions[0].options.every((o, i) => o.label === b.question.options[i]!.label);
  }

  close() { this.disposed = true; this.unsubscribe?.(); }
  async settled() { await this.running; }

  private pickUp() {
    if (this.running || this.disposed || this.storageFailed) return;
    const b = this.binding;
    const a = this.options.inbox.get(b.askId!);
    if (!a?.resolution || a.status === "cancelled" || a.status === "pending" || !this.matches(a)) return;
    // One dispatch per desk. A crash beyond the fence is ambiguous, even if
    // the app server never sent a turn id. Replaying might execute it twice.
    const r = b.receipt;
    if (r && (r.savedAt !== a.resolution.answeredAt || r.completedAt || r.issue === "changed")) return;
    if (b.dispatchId) {
      if (!r?.issue) {
        try { this.receipt({ issue: r?.resumedAt ? "interrupted" : "uncertain" }); } catch { this.notify(); }
      }
      return;
    }
    const answer = structuredClone(a.resolution);
    this.running = Promise.resolve().then(() => this.deliver(answer)).catch(() => this.notify());
  }

  private async deliver(answer: InboxResolution) {
    if (this.disposed) return;
    const b = this.binding;
    this.commit({ receipt: { savedAt: answer.answeredAt, receivedAt: b.receipt?.receivedAt ?? this.now } });
    this.notify();
    try {
      const result = await this.options.resume({ id: b.id, firstTurn: b.firstTurn }, answer, {
        beforeStart: () => {
          if (this.disposed) throw new Error("Desk closed before dispatch");
          if (this.binding.dispatchId) throw new ConversationChanged();
          const dispatchId = randomUUID();
          this.commit({ dispatchId });
          return dispatchId;
        },
        onStarted: (thread, turn) => {
          if (!this.binding.dispatchId || thread !== b.id || !uuid(turn) || turn === b.firstTurn || this.binding.resumedTurn)
            throw new ConversationChanged();
          this.receipt({ resumedAt: this.now }, { resumedTurn: turn });
        },
      });
      if (!this.binding.resumedTurn || !result.trim()) throw new Error("No matching reply");
      this.receipt({ completedAt: this.now, response: result.trim().slice(0, 1000) });
    } catch (error) {
      if (this.storageFailed) { this.notify(); return; }
      const current = this.binding;
      const issue = current.resumedTurn ? "interrupted" : current.dispatchId ? "uncertain" :
        error instanceof ConversationChanged ? "changed" : "unavailable";
      this.receipt({ issue });
    }
  }
}
